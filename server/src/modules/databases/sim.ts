/**
 * Sim mode: every database is emulated by a SQLite file in the sandbox
 * (/var/lib/krevia/sim-db/<engine>/<name>.sqlite) so the built-in DB manager and backups really work.
 */
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { sys } from '../../core/system.ts';
import type { DbEngine } from './lib.ts';

export const SIM_DIR = '/var/lib/krevia/sim-db';
export const simServerPath = (engine: DbEngine, name: string) => `${SIM_DIR}/${engine}/${name}.sqlite`;
export const simFile = (engine: DbEngine, name: string) => sys.path(simServerPath(engine, name));

export function simCreate(engine: DbEngine, name: string): void {
  const file = simFile(engine, name);
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version = 1');
  db.close();
}

export function simDrop(engine: DbEngine, name: string): void {
  const file = simFile(engine, name);
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(file + suffix, { force: true });
}

export const simExists = (engine: DbEngine, name: string) => {
  try {
    return statSync(simFile(engine, name)).isFile();
  } catch {
    return false;
  }
};

export function simSize(engine: DbEngine, name: string): number {
  try {
    return statSync(simFile(engine, name)).size;
  } catch {
    return 0;
  }
}

export interface SimResult {
  columns: string[];
  rows: unknown[][];
  affected: number | null;
  insert_id: string | null;
  truncated: boolean;
  duration_ms: number;
}
export type SimOutcome = SimResult | { error: string };

/** Trusted, short, internal use only (schema inspection, dump, restore). Runs in-process, no limits. */
export function simOpenInternal(engine: DbEngine, name: string): DatabaseSync {
  return new DatabaseSync(simFile(engine, name));
}

/** Run statements in a worker with a hard time limit. */
export function simExec(
  engine: DbEngine,
  name: string,
  statements: { sql: string; params?: unknown[] }[],
  opts: { maxRows?: number; timeoutMs?: number; trusted?: boolean; stopOnError?: boolean } = {},
): Promise<SimOutcome[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./sim-worker.ts', import.meta.url), {
      workerData: { file: simFile(engine, name), statements, maxRows: opts.maxRows ?? 1000, trusted: !!opts.trusted, stopOnError: opts.stopOnError ?? true },
    });
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => resolve([{ error: 'Query dihentikan karena melebihi batas waktu. / The query was stopped because it exceeded the time limit.' }])), opts.timeoutMs ?? 15_000);
    worker.once('message', (m: any) => finish(() => (m.fatal ? resolve([{ error: m.fatal }]) : resolve(m.results))));
    worker.once('error', (e) => finish(() => reject(e)));
  });
}
