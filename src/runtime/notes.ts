/**
 * SQLite-backed note store — the local read/write half of the tool set.
 *
 * `save` is the only side-effecting tool in the app, which makes it the one
 * place where a retry can do real damage. Deduplication by idempotency key
 * happens a layer up (FR-3.7); this store just does what it is told, so the
 * guarantee lives in exactly one place instead of being half-implemented twice.
 */

import { createId } from '@/core/ids';
import { AgentError } from '@/core/taxonomy';
import type { Note, NoteStore } from '@/core/agent/tools';

import { getDatabase } from './db';

export class SqliteNoteStore implements NoteStore {
  async search(query: string, limit: number): Promise<Note[]> {
    const db = await getDatabase();
    try {
      // LIKE with escaped wildcards: a note titled "100%" must not turn into a
      // match-everything query.
      const needle = `%${query.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
      return await db.getAllAsync<Note>(
        `SELECT id, title, body, createdAt FROM notes
         WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
         ORDER BY createdAt DESC LIMIT ?`,
        needle,
        needle,
        limit,
      );
    } catch (err) {
      throw new AgentError('tool_error', `Note search failed: ${String(err)}`, { cause: err });
    }
  }

  async save(note: { title: string; body: string }): Promise<Note> {
    const db = await getDatabase();
    const saved: Note = {
      id: createId('note'),
      title: note.title,
      body: note.body,
      createdAt: Date.now(),
    };

    try {
      await db.runAsync(
        'INSERT INTO notes (id, title, body, createdAt) VALUES (?, ?, ?, ?)',
        saved.id,
        saved.title,
        saved.body,
        saved.createdAt,
      );
    } catch (err) {
      throw new AgentError('tool_error', `Could not save note: ${String(err)}`, { cause: err });
    }

    return saved;
  }

  async all(limit = 100): Promise<Note[]> {
    const db = await getDatabase();
    return db.getAllAsync<Note>(
      'SELECT id, title, body, createdAt FROM notes ORDER BY createdAt DESC LIMIT ?',
      limit,
    );
  }

  async clear(): Promise<void> {
    const db = await getDatabase();
    await db.runAsync('DELETE FROM notes');
  }
}
