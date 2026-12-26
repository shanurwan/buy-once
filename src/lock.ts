import { DatabaseSync } from 'node:sqlite';

/**
 * Hold a purchase while working on it. SQLite's file lock is dropped by the operating system
 * when a process dies, so a crash never leaves a purchase locked. Returns null if someone else has it.
 */
export function lock(file: string): (() => void) | null {
  const db = new DatabaseSync(file);
  try { db.exec('BEGIN EXCLUSIVE'); } catch (e) {
    db.close();
    if (/locked|busy/i.test((e as Error).message)) return null;
    throw e;
  }
  return () => db.close();
}
