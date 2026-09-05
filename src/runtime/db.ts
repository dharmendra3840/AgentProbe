/**
 * Local persistence (PRD FR-2.4, FR-3.6, FR-7.4, NFR-3).
 *
 * Everything the app records — traces, suite results, baselines, notes, the
 * offline queue — stays on the device. Nothing is uploaded.
 *
 * Two reliability details worth naming:
 *
 * 1. **Migrations are versioned** via `PRAGMA user_version`, so an OTA update
 *    that changes the schema does not meet a database it cannot read.
 * 2. **A corrupt database falls back to a clean store** instead of throwing on
 *    boot. An app that cannot start because of its own cache is unrecoverable
 *    for a user; losing local history is the far cheaper failure.
 */

import * as SQLite from 'expo-sqlite';

import type { Run, SuiteResult } from '@/core/types';

const DB_NAME = 'agentprobe.db';
const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY NOT NULL,
  agentId TEXT NOT NULL,
  agentVersion INTEGER NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL,
  startedAt INTEGER NOT NULL,
  durationMs INTEGER NOT NULL,
  totalCostUsd REAL NOT NULL,
  chaosProfileId TEXT,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_startedAt ON runs (startedAt DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs (status);

CREATE TABLE IF NOT EXISTS suite_results (
  id TEXT PRIMARY KEY NOT NULL,
  suiteId TEXT NOT NULL,
  startedAt INTEGER NOT NULL,
  passRate REAL NOT NULL,
  chaosProfileId TEXT,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suite_results_startedAt ON suite_results (startedAt DESC);

CREATE TABLE IF NOT EXISTS baselines (
  suiteId TEXT PRIMARY KEY NOT NULL,
  recordedAt INTEGER NOT NULL,
  payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queued_runs (
  id TEXT PRIMARY KEY NOT NULL,
  input TEXT NOT NULL,
  chaosProfileId TEXT,
  createdAt INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);
`;

let database: SQLite.SQLiteDatabase | null = null;
let opening: Promise<SQLite.SQLiteDatabase> | null = null;

async function migrate(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL;');
  await db.execAsync(SCHEMA);

  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const current = row?.user_version ?? 0;

  // Future migrations append here, each guarded by its version number, so an
  // OTA update rolling forward or back always lands on a schema it can read.
  if (current < SCHEMA_VERSION) {
    await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
}

export async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;
  if (opening) return opening;

  opening = (async () => {
    try {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await migrate(db);
      database = db;
      return db;
    } catch (err) {
      // Boot-loop guard: a database we cannot open or migrate is discarded.
      console.warn('[db] unreadable database, resetting local store', err);
      try {
        await SQLite.deleteDatabaseAsync(DB_NAME);
      } catch {
        // Nothing further to try — fall through to a fresh open.
      }
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await migrate(db);
      database = db;
      return db;
    } finally {
      opening = null;
    }
  })();

  return opening;
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

/**
 * Traces are stored whole, as JSON, rather than as a spans table. Spans are
 * only ever read as a complete trace, and a relational layout would buy
 * queries nobody runs at the cost of a join on every render.
 */
export async function saveRun(run: Run): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT OR REPLACE INTO runs
      (id, agentId, agentVersion, input, status, startedAt, durationMs, totalCostUsd, chaosProfileId, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    run.id,
    run.agentId,
    run.agentVersion,
    run.input,
    run.status,
    run.startedAt,
    run.durationMs,
    run.totalCostUsd,
    run.chaosProfileId,
    JSON.stringify(run),
  );
}

export interface RunFilter {
  status?: Run['status'] | null;
  limit?: number;
}

export async function listRuns(filter: RunFilter = {}): Promise<Run[]> {
  const db = await getDatabase();
  const limit = filter.limit ?? 100;

  const rows = filter.status
    ? await db.getAllAsync<{ payload: string }>(
        'SELECT payload FROM runs WHERE status = ? ORDER BY startedAt DESC LIMIT ?',
        filter.status,
        limit,
      )
    : await db.getAllAsync<{ payload: string }>(
        'SELECT payload FROM runs ORDER BY startedAt DESC LIMIT ?',
        limit,
      );

  return rows.map((row) => JSON.parse(row.payload) as Run);
}

export async function getRun(id: string): Promise<Run | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM runs WHERE id = ?',
    id,
  );
  return row ? (JSON.parse(row.payload) as Run) : null;
}

export async function deleteRun(id: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM runs WHERE id = ?', id);
}

export async function clearRuns(): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM runs');
}

// ---------------------------------------------------------------------------
// Suite results & baselines
// ---------------------------------------------------------------------------

export async function saveSuiteResult(result: SuiteResult): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT OR REPLACE INTO suite_results
      (id, suiteId, startedAt, passRate, chaosProfileId, payload)
     VALUES (?, ?, ?, ?, ?, ?)`,
    result.id,
    result.suiteId,
    result.startedAt,
    result.passRate,
    result.chaosProfileId,
    JSON.stringify(result),
  );
}

export async function listSuiteResults(limit = 30): Promise<SuiteResult[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ payload: string }>(
    'SELECT payload FROM suite_results ORDER BY startedAt DESC LIMIT ?',
    limit,
  );
  return rows.map((row) => JSON.parse(row.payload) as SuiteResult);
}

/**
 * Baselines drop their traces before storage. A baseline exists to answer "was
 * this case green", and keeping every span would make it megabytes per suite.
 */
export async function saveBaseline(result: SuiteResult): Promise<void> {
  const db = await getDatabase();
  const slim: SuiteResult = {
    ...result,
    cases: result.cases.map((entry) => ({ ...entry, runs: [], assertionResults: [] })),
  };
  await db.runAsync(
    'INSERT OR REPLACE INTO baselines (suiteId, recordedAt, payload) VALUES (?, ?, ?)',
    result.suiteId,
    Date.now(),
    JSON.stringify(slim),
  );
}

export async function getBaseline(suiteId: string): Promise<SuiteResult | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM baselines WHERE suiteId = ?',
    suiteId,
  );
  return row ? (JSON.parse(row.payload) as SuiteResult) : null;
}

export async function clearBaseline(suiteId: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM baselines WHERE suiteId = ?', suiteId);
}

// ---------------------------------------------------------------------------
// Offline queue (FR-3.6)
// ---------------------------------------------------------------------------

export interface QueuedRun {
  id: string;
  input: string;
  chaosProfileId: string | null;
  createdAt: number;
}

export async function enqueueRun(entry: QueuedRun): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    'INSERT OR REPLACE INTO queued_runs (id, input, chaosProfileId, createdAt) VALUES (?, ?, ?, ?)',
    entry.id,
    entry.input,
    entry.chaosProfileId,
    entry.createdAt,
  );
}

export async function listQueuedRuns(): Promise<QueuedRun[]> {
  const db = await getDatabase();
  return db.getAllAsync<QueuedRun>('SELECT * FROM queued_runs ORDER BY createdAt ASC');
}

export async function dequeueRun(id: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM queued_runs WHERE id = ?', id);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getSetting(key: string): Promise<string | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM settings WHERE key = ?',
    key,
  );
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
    key,
    value,
  );
}
