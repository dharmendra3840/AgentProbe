/**
 * Local persistence (PRD FR-2.4, FR-3.6, FR-7.4, NFR-3).
 *
 * Everything the app records — traces, suite results, baselines, notes, the
 * offline queue — stays on the device. Nothing is uploaded.
 *
 * Three reliability details worth naming:
 *
 * 1. **Migrations are versioned** via `PRAGMA user_version`, so an OTA update
 *    that changes the schema does not meet a database it cannot read.
 * 2. **A corrupt database falls back to a clean store** instead of throwing on
 *    boot. An app that cannot start because of its own cache is unrecoverable
 *    for a user; losing local history is the far cheaper failure.
 * 3. **Storage is bounded.** History is capped, and suite results are stored
 *    without their span payloads, so the database cannot grow until the phone
 *    complains and a screen cannot stall parsing megabytes on every visit.
 */

import * as SQLite from 'expo-sqlite';

import type { EvalSuite, Run, RunStatus, SuiteResult } from '@/core/types';

const DB_NAME = 'agentprobe.db';
const SCHEMA_VERSION = 1;

/** Newest runs kept. The history list shows 100; the dashboard reads up to 500. */
export const MAX_STORED_RUNS = 500;
/** Newest suite results kept — more than any trend chart plots. */
export const MAX_STORED_SUITE_RESULTS = 50;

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

CREATE TABLE IF NOT EXISTS suites (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  updatedAt INTEGER NOT NULL,
  payload TEXT NOT NULL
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

async function openAndMigrate(): Promise<SQLite.SQLiteDatabase> {
  const db = await SQLite.openDatabaseAsync(DB_NAME);
  try {
    await migrate(db);
    return db;
  } catch (err) {
    // The handle has to be closed before the file can be deleted. Leaving it
    // open makes the delete fail, the reopen return the same unreadable
    // database, and the "recovery" throw the original error a second time.
    await db.closeAsync().catch(() => {});
    throw err;
  }
}

export async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return database;
  if (opening) return opening;

  opening = (async () => {
    try {
      database = await openAndMigrate();
      return database;
    } catch (err) {
      // Boot-loop guard: a database we cannot open or migrate is discarded.
      console.warn('[db] unreadable database, resetting local store', err);
      try {
        await SQLite.deleteDatabaseAsync(DB_NAME);
      } catch {
        // Nothing further to try — fall through to a fresh open.
      }
      database = await openAndMigrate();
      return database;
    } finally {
      opening = null;
    }
  })();

  return opening;
}

/**
 * One unreadable row must not take the whole list down with it. A payload that
 * no longer parses is skipped; the rest of the history still renders.
 */
function parseRows<T>(rows: { payload: string }[]): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    try {
      parsed.push(JSON.parse(row.payload) as T);
    } catch {
      // Skip the damaged row.
    }
  }
  return parsed;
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

  // Trim to the retention cap. Best-effort: failing to prune is not a reason
  // to report the save itself as failed.
  await db
    .runAsync(
      `DELETE FROM runs WHERE id NOT IN
         (SELECT id FROM runs ORDER BY startedAt DESC LIMIT ?)`,
      MAX_STORED_RUNS,
    )
    .catch(() => {});
}

export interface RunFilter {
  status?: RunStatus | null;
  /** Match any of these statuses. Ignored when `status` is set. */
  statuses?: RunStatus[];
  limit?: number;
}

export async function listRuns(filter: RunFilter = {}): Promise<Run[]> {
  const db = await getDatabase();
  const limit = filter.limit ?? 100;
  const statuses = filter.status ? [filter.status] : (filter.statuses ?? []);

  const rows =
    statuses.length > 0
      ? await db.getAllAsync<{ payload: string }>(
          `SELECT payload FROM runs WHERE status IN (${statuses.map(() => '?').join(', ')})
           ORDER BY startedAt DESC LIMIT ?`,
          ...statuses,
          limit,
        )
      : await db.getAllAsync<{ payload: string }>(
          'SELECT payload FROM runs ORDER BY startedAt DESC LIMIT ?',
          limit,
        );

  return parseRows<Run>(rows);
}

/** The columns a chart needs, read without parsing a single trace payload. */
export interface RunMetric {
  status: RunStatus;
  startedAt: number;
  durationMs: number;
  totalCostUsd: number;
}

export async function listRunMetrics(limit = MAX_STORED_RUNS): Promise<RunMetric[]> {
  const db = await getDatabase();
  return db.getAllAsync<RunMetric>(
    `SELECT status, startedAt, durationMs, totalCostUsd FROM runs
     ORDER BY startedAt DESC LIMIT ?`,
    limit,
  );
}

/** Run counts per status, for the history filter chips. */
export async function countRunsByStatus(): Promise<Partial<Record<RunStatus, number>>> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ status: RunStatus; total: number }>(
    'SELECT status, COUNT(*) AS total FROM runs GROUP BY status',
  );
  const counts: Partial<Record<RunStatus, number>> = {};
  for (const row of rows) counts[row.status] = row.total;
  return counts;
}

export async function getRun(id: string): Promise<Run | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM runs WHERE id = ?',
    id,
  );
  return row ? (parseRows<Run>([row])[0] ?? null) : null;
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

/**
 * Suite results are stored for the dashboard, which reads verdicts and timings
 * — never spans. A full result carries every span of every repetition (60 runs
 * for the golden suite), and the dashboard loads twenty of them on each visit;
 * keeping the spans would mean parsing megabytes of JSON on the UI thread to
 * draw three lines. The live result on the Evals screen keeps its full traces
 * in memory.
 */
function withoutSpans(result: SuiteResult): SuiteResult {
  return {
    ...result,
    cases: result.cases.map((entry) => ({
      ...entry,
      runs: entry.runs.map((run) => ({ ...run, spans: [] })),
      assertionResults: [],
    })),
  };
}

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
    JSON.stringify(withoutSpans(result)),
  );

  await db
    .runAsync(
      `DELETE FROM suite_results WHERE id NOT IN
         (SELECT id FROM suite_results ORDER BY startedAt DESC LIMIT ?)`,
      MAX_STORED_SUITE_RESULTS,
    )
    .catch(() => {});
}

export async function listSuiteResults(limit = 30): Promise<SuiteResult[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ payload: string }>(
    'SELECT payload FROM suite_results ORDER BY startedAt DESC LIMIT ?',
    limit,
  );
  return parseRows<SuiteResult>(rows);
}

export async function clearSuiteResults(): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM suite_results');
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
  return row ? (parseRows<SuiteResult>([row])[0] ?? null) : null;
}

export async function clearBaseline(suiteId: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM baselines WHERE suiteId = ?', suiteId);
}

// ---------------------------------------------------------------------------
// Suites the user made (FR-4.1). The golden suite ships in the bundle and is
// never stored; a suite here is validated JSON, the same format eval:ci reads.
// ---------------------------------------------------------------------------

export async function listSuiteDefinitions(): Promise<EvalSuite[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ payload: string }>(
    'SELECT payload FROM suites ORDER BY updatedAt DESC',
  );
  return parseRows<EvalSuite>(rows);
}

export async function saveSuiteDefinition(suite: EvalSuite): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    'INSERT OR REPLACE INTO suites (id, name, updatedAt, payload) VALUES (?, ?, ?, ?)',
    suite.id,
    suite.name,
    Date.now(),
    JSON.stringify(suite),
  );
}

/**
 * Removes a suite with its baseline and past results. Results are keyed by
 * suite id, so keeping them would hand a deleted suite's history to the next
 * suite that gets the same id.
 */
export async function deleteSuiteDefinition(id: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM suites WHERE id = ?', id);
  await db.runAsync('DELETE FROM baselines WHERE suiteId = ?', id);
  await db.runAsync('DELETE FROM suite_results WHERE suiteId = ?', id);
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
// Notes
// ---------------------------------------------------------------------------

export async function countNotes(): Promise<number> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ total: number }>('SELECT COUNT(*) AS total FROM notes');
  return row?.total ?? 0;
}

export async function clearNotes(): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM notes');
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
