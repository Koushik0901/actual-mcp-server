// tests/unit/write_guard.test.js
// Agent write guards: a cap on transactions changed per call and per hour, and an audit log of the
// values each update replaced, which scripts/audit-undo.mjs turns back into updates. Same stubbing
// model as adapter_transaction_account_guard.test.js.
//
// Run: node tests/unit/write_guard.test.js   (needs `npm run build` first)

import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const auditDir = mkdtempSync(path.join(tmpdir(), 'write-guard-'));
process.env.ACTUAL_SERVER_URL     = process.env.ACTUAL_SERVER_URL     ?? 'http://127.0.0.1:5999';
process.env.ACTUAL_BUDGET_SYNC_ID = process.env.ACTUAL_BUDGET_SYNC_ID ?? '00000000-0000-0000-0000-000000000000';
process.env.ACTUAL_PASSWORD       = process.env.ACTUAL_PASSWORD       ?? 'stub-password-for-unit-test';
process.env.MCP_WRITE_MAX_PER_CALL = '3';
process.env.MCP_WRITE_MAX_PER_HOUR = '5';
process.env.MCP_WRITE_AUDIT_DIR = auditDir;

let failures = 0;
const check = (cond, label, d = '') => {
  if (cond) console.log(`  ok: ${label}`);
  else { console.error(`  FAIL: ${label}${d ? ' (' + d + ')' : ''}`); failures++; }
};

const apiMod = await import('@actual-app/api');
const api = apiMod.default || apiMod;
let rows = [];
let updates = [];
api.sync = async () => {};
api.runQuery = async () => ({ data: rows });
api.getAccounts = async () => [];
api.getPayees = async () => [];
// The adapter refuses a category id that does not exist, so every id the test uses is listed.
api.getCategories = async () => ['cat-new', 'cat-x', ...Array.from({ length: 10 }, (_, i) => `cat-t-${i}`)].map((id) => ({ id, name: id }));
api.createPayee = async () => 'payee-new';
api.updateTransaction = async (id, payload) => { updates.push([id, payload]); };

const adapterMod = await import('../../dist/src/lib/actual-adapter.js');
adapterMod._setSkipApiInitForTests(true);
const adapter = adapterMod.default;
const { enforceWriteCap, pickBefore, _resetWriteGuardForTests } = await import('../../dist/src/lib/write-guard.js');
const { isPreflightRefusal } = await import('../../dist/src/lib/errors.js');
const { parseArgs, parseEntries, buildUndo } = await import('../../scripts/audit-undo.mjs');

const seed = (ids) => {
  rows = ids.map((id) => ({ id, notes: `old ${id} #review`, category: `cat-${id}`, payee: `payee-${id}` }));
  updates = [];
  _resetWriteGuardForTests();
};
const refused = async (fn) => { try { await fn(); } catch (e) { return e; } return null; };
const auditLines = () => readdirSync(auditDir)
  .filter((f) => f.endsWith('.jsonl')).sort()
  .flatMap((f) => readFileSync(path.join(auditDir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));

console.log('\ncap: per call');
_resetWriteGuardForTests();
let e = await refused(() => enforceWriteCap(4));
check(e !== null && isPreflightRefusal(e), 'four is refused with a typed refusal', e && String(e.message));
check(e && e.message.includes('more than the 3 allowed in one call') && e.message.includes('MCP_WRITE_MAX_PER_CALL') && e.message.includes('Nothing was changed'), 'message names the cap and says nothing changed', e && e.message);
check((await refused(() => enforceWriteCap(3))) === null, 'three is allowed');

console.log('\ncap: per hour, a refused call is not counted, old counts expire');
_resetWriteGuardForTests();
const t0 = Date.parse('2026-12-11T10:00:00Z');
check((await refused(() => enforceWriteCap(3, t0))) === null, '3 allowed at t0');
e = await refused(() => enforceWriteCap(3, t0 + 60_000));
check(e !== null && e.message.includes('3 were already changed in the last hour') && e.message.includes('at most 5'), 'another 3 a minute later is refused with the count', e && e.message);
check((await refused(() => enforceWriteCap(2, t0 + 120_000))) === null, 'the refused call did not use up room: 2 more fit');
e = await refused(() => enforceWriteCap(1, t0 + 180_000));
check(e !== null, 'the hour is then full');
check((await refused(() => enforceWriteCap(3, t0 + 61 * 60_000))) === null, 'after an hour the count has expired');

console.log('\ncap through the adapter: a batch over the per-call cap writes nothing');
seed(['t-1', 't-2', 't-3', 't-4']);
e = await refused(() => adapter.updateTransactionBatch(['t-1', 't-2', 't-3', 't-4'].map((id) => ({ id, fields: { notes: 'x' } }))));
check(e !== null && e.message.includes('4 transactions, more than the 3 allowed'), 'refused with the cap message', e && e.message);
check(updates.length === 0, 'no raw update was sent', JSON.stringify(updates));
check(auditLines().length === 0, 'nothing was logged');

console.log('\ncap through the adapter: the hourly total spans calls and counts only what was allowed');
seed(['t-1', 't-2', 't-3']);
let res = await adapter.updateTransactionBatch(['t-1', 't-2', 't-3'].map((id) => ({ id, fields: { notes: 'a' } })));
check(res.succeeded.length === 3, 'first batch of 3 succeeds');
e = await refused(() => adapter.updateTransactionBatch(['t-1', 't-2', 't-3'].map((id) => ({ id, fields: { notes: 'b' } }))));
check(e !== null && e.message.includes('3 were already changed in the last hour'), 'second batch of 3 is refused', e && e.message);
check(updates.length === 3, 'only the first batch reached Actual', String(updates.length));
e = await refused(() => adapter.updateTransaction('t-1', { notes: 'single' }));
check(e === null, 'a single update still fits (4 of 5)');

console.log('\naudit: single update logs what it replaced');
seed(['t-9']);
await adapter.updateTransaction('t-9', { category: 'cat-new', notes: 'confirmed' });
let lines = auditLines();
let last = lines[lines.length - 1];
check(last && last.op === 'transactions.update' && last.id === 't-9', 'one line for the update', JSON.stringify(last));
check(last && last.before.category === 'cat-t-9' && last.before.notes === 'old t-9 #review', 'before holds the old category and notes', JSON.stringify(last && last.before));
check(last && last.after.category === 'cat-new' && last.after.notes === 'confirmed', 'after holds what was sent', JSON.stringify(last && last.after));
check(last && !Number.isNaN(Date.parse(last.at)), 'has a timestamp');

console.log('\naudit: a payee given by name logs the old payee id');
seed(['t-8']);
await adapter.updateTransaction('t-8', { payee_name: 'Someone New' });
last = auditLines().at(-1);
check(last && last.before.payee === 'payee-t-8' && !('payee_name' in last.before), 'before.payee is the old id', JSON.stringify(last && last.before));

console.log('\naudit: batch logs each item, a repeated id logs the value the earlier item left');
seed(['t-5', 't-6']);
const before = auditLines().length;
res = await adapter.updateTransactionBatch([
  { id: 't-5', fields: { notes: 'first' } },
  { id: 't-5', fields: { notes: 'second' } },
  { id: 't-6', fields: { category: 'cat-x' } },
]);
const added = auditLines().slice(before);
check(res.succeeded.length === 3 && added.length === 3, 'three items, three lines', JSON.stringify(added));
check(added[0].before.notes === 'old t-5 #review' && added[1].before.notes === 'first', 'second item sees the first one\'s value as before', JSON.stringify(added.map((l) => l.before)));
check(added[2].op === 'transactions.update_batch' && added[2].before.category === 'cat-t-6', 'other id keeps its own before');

console.log('\naudit: a failed item is not logged');
seed(['t-7']);
const countBefore = auditLines().length;
res = await adapter.updateTransactionBatch([{ id: 'missing', fields: { notes: 'x' } }, { id: 't-7', fields: { notes: 'ok' } }]);
check(res.failed.length === 1 && res.succeeded.length === 1, 'one failed, one succeeded');
check(auditLines().length === countBefore + 1 && auditLines().at(-1).id === 't-7', 'only the success is logged');

console.log('\npickBefore');
check(JSON.stringify(pickBefore({ notes: 'n' }, { notes: 'x', category: 'c' })) === JSON.stringify({ notes: 'n', category: null }), 'a field the row lacks reads as null');
check(Object.keys(pickBefore({ payee: 'p' }, { subtransactions: [], notes: 'x' })).join() === 'notes', 'subtransactions are left out');

console.log('\nundo: restores the values from before the first change in the window');
const all = [
  { at: '2026-12-11T10:00:00Z', op: 'transactions.update', id: 'a', before: { notes: 'orig-a' }, after: { notes: 'a1' } },
  { at: '2026-12-11T11:00:00Z', op: 'transactions.update', id: 'a', before: { notes: 'a1' }, after: { notes: 'a2' } },
  { at: '2026-12-11T12:00:00Z', op: 'transactions.update', id: 'b', before: { category: 'cb' }, after: { category: 'x' } },
];
check(JSON.stringify(buildUndo(all)) === JSON.stringify([{ id: 'a', fields: { notes: 'orig-a' } }, { id: 'b', fields: { category: 'cb' } }]), 'oldest before per id');
check(JSON.stringify(buildUndo(all, { since: '2026-12-11T10:30:00Z' })) === JSON.stringify([{ id: 'a', fields: { notes: 'a1' } }, { id: 'b', fields: { category: 'cb' } }]), 'since limits the window');
check(JSON.stringify(buildUndo(all, { ids: ['b'] })) === JSON.stringify([{ id: 'b', fields: { category: 'cb' } }]), 'ids limit the transactions');
check(buildUndo(all, { until: '2026-12-11T09:00:00Z' }).length === 0, 'an empty window restores nothing');
const parsed = parseEntries('{"id":"a"}\nnot json\n\n{"id":"b"}\n');
check(parsed.entries.length === 2 && parsed.skipped === 1, 'an unreadable line is skipped and counted');
check((await refused(async () => parseArgs([]))) !== null && (await refused(async () => parseArgs(['--dir', 'd', '--since', 'soon']))) !== null && (await refused(async () => parseArgs(['--dir', 'd', '--nope', '1']))) !== null, 'bad arguments are refused');
const undoFromLog = buildUndo(auditLines(), { ids: ['t-9'] });
check(undoFromLog.length === 1 && undoFromLog[0].fields.category === 'cat-t-9', 'a real log entry round-trips to an undo update', JSON.stringify(undoFromLog));

console.log('\naudit: a log that cannot be written does not undo or fail the write');
const config = (await import('../../dist/src/config.js')).default;
const goodDir = config.MCP_WRITE_AUDIT_DIR;
config.MCP_WRITE_AUDIT_DIR = path.join(auditDir, 'writes-2026-12.jsonl', 'cannot-be-a-folder');
seed(['t-3']);
e = await refused(() => adapter.updateTransaction('t-3', { notes: 'still written' }));
check(e === null && updates.length === 1 && updates[0][1].notes === 'still written', 'the update went through', e && e.message);
config.MCP_WRITE_AUDIT_DIR = goodDir;

rmSync(auditDir, { recursive: true, force: true });
if (failures > 0) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall write_guard checks passed');
process.exit(0);
