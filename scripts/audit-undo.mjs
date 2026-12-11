#!/usr/bin/env node
// Turn entries of the write audit log (MCP_WRITE_AUDIT_DIR) into the updates that put the old
// values back. Nothing is written to Actual: the output is the `updates` argument for
// actual_transactions_update_batch, which you or an agent can review and then send.
//
//   node scripts/audit-undo.mjs --dir <audit folder> [--since <ISO time>] [--until <ISO time>] [--id <transaction id>]...
//
// When one transaction was changed several times in the window, the undo restores the values it
// had before the FIRST change in the window.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export function parseArgs(argv) {
  const out = { dir: '', since: '', until: '', ids: [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--dir') out.dir = value ?? '';
    else if (flag === '--since') out.since = value ?? '';
    else if (flag === '--until') out.until = value ?? '';
    else if (flag === '--id') out.ids.push(value ?? '');
    else throw new Error(`Unknown option ${flag}`);
    i++;
  }
  if (!out.dir) throw new Error('--dir is required');
  for (const [name, v] of [['--since', out.since], ['--until', out.until]]) {
    if (v && Number.isNaN(Date.parse(v))) throw new Error(`${name} must be an ISO time, got ${v}`);
  }
  return out;
}

/** Parse audit lines; a line that is not JSON is skipped and counted. */
export function parseEntries(text) {
  const entries = [];
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

/** Build the undo updates: the oldest `before` per id inside the window, newest id order last. */
export function buildUndo(entries, { since = '', until = '', ids = [] } = {}) {
  const from = since ? Date.parse(since) : -Infinity;
  const to = until ? Date.parse(until) : Infinity;
  const wanted = new Set(ids);
  const first = new Map();
  const sorted = entries
    .filter((e) => e && typeof e.id === 'string' && e.before && typeof e.before === 'object')
    .filter((e) => {
      const at = Date.parse(e.at);
      return at >= from && at <= to && (wanted.size === 0 || wanted.has(e.id));
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const e of sorted) {
    if (!first.has(e.id)) first.set(e.id, { id: e.id, fields: { ...e.before }, changedAt: e.at });
  }
  return [...first.values()].map(({ id, fields }) => ({ id, fields }));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const files = readdirSync(args.dir).filter((f) => /^writes-\d{4}-\d{2}\.jsonl$/.test(f)).sort();
  let skipped = 0;
  const all = [];
  for (const f of files) {
    const parsed = parseEntries(readFileSync(path.join(args.dir, f), 'utf8'));
    skipped += parsed.skipped;
    all.push(...parsed.entries);
  }
  const updates = buildUndo(all, args);
  if (skipped > 0) process.stderr.write(`Skipped ${skipped} unreadable line(s).\n`);
  process.stderr.write(`${updates.length} transaction(s) to restore from ${files.length} file(s).\n`);
  process.stdout.write(JSON.stringify({ updates }, null, 2) + '\n');
}

if (import.meta.url === new URL(process.argv[1] ?? '', 'file://').href || process.argv[1]?.endsWith('audit-undo.mjs')) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
