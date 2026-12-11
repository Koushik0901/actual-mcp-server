// tests/unit/transactions_expected.test.js
// Compare and set on transaction updates: `expected: { category?, notes? }` makes an update fail,
// with nothing written, when the stored transaction no longer holds what the caller read.
// Same stubbing model as write_guard.test.js.
//
// Run: node tests/unit/transactions_expected.test.js   (needs `npm run build` first)

process.env.ACTUAL_SERVER_URL     = process.env.ACTUAL_SERVER_URL     ?? 'http://127.0.0.1:5999';
process.env.ACTUAL_BUDGET_SYNC_ID = process.env.ACTUAL_BUDGET_SYNC_ID ?? '00000000-0000-0000-0000-000000000000';
process.env.ACTUAL_PASSWORD       = process.env.ACTUAL_PASSWORD       ?? 'stub-password-for-unit-test';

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
api.getCategories = async () => ['cat-a', 'cat-b', 'cat-c'].map((id) => ({ id, name: id }));
api.updateTransaction = async (id, payload) => { updates.push([id, payload]); };

const adapterMod = await import('../../dist/src/lib/actual-adapter.js');
adapterMod._setSkipApiInitForTests(true);
const adapter = adapterMod.default;
const update = (await import('../../dist/src/tools/transactions_update.js')).default;
const batch = (await import('../../dist/src/tools/transactions_update_batch.js')).default;
const { isPreflightRefusal } = await import('../../dist/src/lib/errors.js');

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const seed = (list) => { rows = list; updates = []; };
const refused = async (fn) => { try { await fn(); } catch (e) { return e; } return null; };

console.log('\nsingle update: category');
seed([{ id: ID, category: 'cat-a', notes: 'lunch #review' }]);
let e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-c' } }));
check(e !== null && isPreflightRefusal(e), 'a different category is a typed refusal', e && e.message);
check(e && e.message.includes('changed since you read it') && e.message.includes('category is now "cat-a", not "cat-c"') && e.message.includes('Nothing was changed'), 'message says what changed and that nothing was changed', e && e.message);
check(updates.length === 0, 'nothing was written');
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-a' } }));
check(e === null && updates.length === 1 && updates[0][1].category === 'cat-b', 'a matching category is written');

console.log('\nsingle update: no category yet');
seed([{ id: ID, category: null, notes: '' }]);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-a' } }));
check(e !== null && e.message.includes('category is now none, not "cat-a"'), 'expecting a category the row lacks is refused', e && e.message);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: null } }));
check(e === null && updates.length === 1, 'expected null matches no category');
seed([{ id: ID, category: 'cat-a' }]);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: null } }));
check(e !== null && e.message.includes('not none'), 'expected null is refused when a category is set', e && e.message);

console.log('\nsingle update: notes');
seed([{ id: ID, category: 'cat-a', notes: 'dinner #review' }]);
e = await refused(() => update.call({ id: ID, fields: { notes: 'dinner' }, expected: { notes: 'something else' } }));
check(e !== null && e.message.includes('notes are now "dinner #review"'), 'different notes are refused and shown', e && e.message);
check(updates.length === 0, 'nothing was written');
e = await refused(() => update.call({ id: ID, fields: { notes: 'dinner' }, expected: { notes: 'dinner #review' } }));
check(e === null && updates.length === 1, 'matching notes are written');
seed([{ id: ID, category: 'cat-a', notes: null }]);
e = await refused(() => update.call({ id: ID, fields: { notes: 'x' }, expected: { notes: '' } }));
check(e === null, 'empty expected notes match null stored notes');
seed([{ id: ID, category: 'cat-a', notes: 'long ' + 'x'.repeat(200) }]);
e = await refused(() => update.call({ id: ID, fields: { notes: 'y' }, expected: { notes: 'other' } }));
check(e !== null && e.message.includes('...') && e.message.length < 400, 'long notes are shortened in the message', e && String(e.message.length));

console.log('\nsingle update: category and notes together, both must hold');
seed([{ id: ID, category: 'cat-a', notes: 'n' }]);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-a', notes: 'changed' } }));
check(e !== null && updates.length === 0, 'one mismatch is enough to refuse');

console.log('\nwithout expected nothing changes');
seed([{ id: ID, category: 'cat-a', notes: 'n' }]);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' } }));
check(e === null && updates.length === 1, 'an update without expected is written as before');

console.log('\nschema: expected must name category or notes, and nothing else');
seed([{ id: ID, category: 'cat-a' }]);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: {} }));
check(e !== null && /expected needs category or notes/.test(e.message), 'an empty expected is refused', e && e.message);
e = await refused(() => update.call({ id: ID, fields: { category: 'cat-b' }, expected: { amount: 5 } }));
check(e !== null && updates.length === 0, 'an unknown key in expected is refused');

console.log('\nbatch: the item fails alone');
seed([{ id: ID, category: 'cat-a', notes: '' }, { id: ID2, category: 'cat-a', notes: '' }]);
let res = await batch.call({ updates: [
  { id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-c' } },
  { id: ID2, fields: { category: 'cat-b' }, expected: { category: 'cat-a' } },
] });
check(res.failureCount === 1 && res.failed[0].id === ID && res.failed[0].error.includes('changed since you read it') && res.failed[0].error.includes('Nothing was changed'), 'the stale item is in failed with the message', JSON.stringify(res.failed));
check(res.successCount === 1 && res.succeeded[0].id === ID2, 'the other item succeeded');
check(updates.length === 1 && updates[0][0] === ID2, 'only the fresh item reached Actual');

console.log('\nbatch: a repeated id is checked against what the earlier item left');
seed([{ id: ID, category: 'cat-a', notes: 'one' }]);
res = await batch.call({ updates: [
  { id: ID, fields: { category: 'cat-b' }, expected: { category: 'cat-a' } },
  { id: ID, fields: { category: 'cat-c' }, expected: { category: 'cat-b' } },
  { id: ID, fields: { notes: 'z' }, expected: { category: 'cat-a' } },
] });
check(res.successCount === 2 && res.failureCount === 1, 'first two hold in sequence, third is stale', JSON.stringify(res));
check(updates.length === 2, 'two writes reached Actual');

console.log('\nbatch: schema');
e = await refused(() => batch.call({ updates: [{ id: ID, fields: { category: 'cat-b' }, expected: {} }] }));
check(e !== null && /expected needs category or notes/.test(e.message), 'an empty expected is refused for an item', e && e.message);

if (failures > 0) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall transactions_expected checks passed');
process.exit(0);
