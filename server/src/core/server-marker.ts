/**
 * Marker for a database that a real server has used.
 *
 * applyCoreSchema() (app.ts) writes it in linux mode: the panel service, and the CLI tools run with KP_ENV_FILE. The
 * demo seed (core/seed.ts) refuses a marked database even when the process running the seed is in sim mode, for
 * example `KP_DATA_DIR=/var/lib/krevia npm run seed` on a server: --reset would delete real customers, and the demo
 * users have passwords published in the code.
 *
 * The check fails closed: a database it cannot read (locked while the panel stops or recovers after a crash, corrupt,
 * not a SQLite file) counts as a server database, because nothing proves that no server wrote to it. Only a database
 * without the panel's settings table (an empty file, a fresh development database) is known to be unused.
 *
 * No import of db.ts here: the seed checks before it opens (or deletes) the database.
 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Row key in `settings`. The settings export skips it (modules/settings/config.ts), so it never moves to another panel. */
export const SERVER_DB_MARKER = 'core_server_database';

export type ServerDatabaseCheck =
  | { server: false }
  | { server: true; reason: 'marker' }
  | { server: true; reason: 'unreadable'; error: string };

export function checkServerDatabase(path: string): ServerDatabaseCheck {
  if (!existsSync(path)) return { server: false };
  let db: DatabaseSync | undefined;
  try {
    // read-write handle, read-only use: a readOnly handle can fail to open a WAL database whose -shm file is gone
    db = new DatabaseSync(path);
    // wait for the panel's locks the way db.ts does (a checkpoint while it stops, WAL recovery after a crash)
    db.exec('PRAGMA busy_timeout = 5000');
    const marked = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(SERVER_DB_MARKER) !== undefined;
    return marked ? { server: true, reason: 'marker' } : { server: false };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (/no such table: settings\b/.test(error)) return { server: false };
    return { server: true, reason: 'unreadable', error };
  } finally {
    db?.close();
  }
}

export const isServerDatabase = (path: string): boolean => checkServerDatabase(path).server;
