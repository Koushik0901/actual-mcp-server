// Guards for writes made by an agent: a cap on how many transactions one caller may change, and an
// audit log that keeps what each changed transaction looked like before, so a wrong edit can be
// undone. Both are off unless configured (MCP_WRITE_MAX_PER_CALL, MCP_WRITE_MAX_PER_HOUR,
// MCP_WRITE_AUDIT_DIR), so a server without them behaves as before.
//
// Call both inside the adapter's write queue, never from a tool.

import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import config from '../config.js';
import { OutOfRangeRefusal } from './errors.js';
import { createModuleLogger } from './loggerFactory.js';

const log = createModuleLogger('WRITE_GUARD');

const HOUR_MS = 3_600_000;

/** Counts of transactions changed, newest last, kept for the rolling hour. */
let recent: Array<{ at: number; count: number }> = [];

/**
 * Refuse a write that would change more transactions than the configured caps allow.
 * Nothing has been written when this throws. A refused write is not counted.
 */
export function enforceWriteCap(count: number, now: number = Date.now()): void {
  const perCall = config.MCP_WRITE_MAX_PER_CALL;
  const perHour = config.MCP_WRITE_MAX_PER_HOUR;
  if (perCall > 0 && count > perCall) {
    throw new OutOfRangeRefusal(
      `This call would change ${count} transactions, more than the ${perCall} allowed in one call (MCP_WRITE_MAX_PER_CALL). Nothing was changed. Split it into smaller calls.`,
      String(count),
    );
  }
  if (perHour > 0) {
    recent = recent.filter((r) => now - r.at < HOUR_MS);
    const used = recent.reduce((sum, r) => sum + r.count, 0);
    if (used + count > perHour) {
      throw new OutOfRangeRefusal(
        `This call would change ${count} transactions, but ${used} were already changed in the last hour and at most ${perHour} are allowed (MCP_WRITE_MAX_PER_HOUR). Nothing was changed. Try again later.`,
        String(count),
      );
    }
  }
  if (perHour > 0) recent.push({ at: now, count });
}

export interface WriteAuditEntry {
  /** What was written, for example `transactions.update`. */
  op: string;
  /** The id of the changed row. */
  id: string;
  /** The values the changed fields had before the write. */
  before: Record<string, unknown>;
  /** The fields that were sent. */
  after: Record<string, unknown>;
}

/**
 * The values `fields` is about to change, read from a row fetched before the write. A field the
 * row does not carry reads as `null`.
 */
export function pickBefore(row: Record<string, unknown> | undefined, fields: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields || typeof fields !== 'object') return out;
  const keys = new Set(Object.keys(fields));
  // A payee given by name replaces the payee id, so the id is what an undo has to restore.
  if (keys.has('payee_name')) keys.add('payee');
  keys.delete('payee_name');
  keys.delete('subtransactions');
  for (const key of keys) out[key] = row && key in row ? row[key] : null;
  return out;
}

/**
 * Append one line to the audit log. A failure to write the log is reported and swallowed: the
 * write has already happened, and refusing it now would not undo it.
 */
export async function recordWriteAudit(entry: WriteAuditEntry, now: Date = new Date()): Promise<void> {
  const dir = config.MCP_WRITE_AUDIT_DIR;
  if (!dir) return;
  const month = now.toISOString().slice(0, 7);
  const file = path.join(dir, `writes-${month}.jsonl`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await appendFile(file, JSON.stringify({ at: now.toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch (error) {
    log.error('audit log write failed', error instanceof Error ? error : new Error(String(error)), { file });
  }
}

export function _resetWriteGuardForTests(): void {
  recent = [];
}
