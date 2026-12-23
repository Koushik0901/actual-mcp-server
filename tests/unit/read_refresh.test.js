// A read on a long lived session must see changes made elsewhere: withActualApi pulls from the
// Actual server first, at most once per interval.
//
// Run: node tests/unit/read_refresh.test.js

process.env.ACTUAL_SERVER_URL = process.env.ACTUAL_SERVER_URL || 'http://test-server';
process.env.ACTUAL_PASSWORD = process.env.ACTUAL_PASSWORD || 'dummy';
process.env.ACTUAL_BUDGET_SYNC_ID = 'unit-test-sync-id';

const assert = (await import('node:assert/strict')).default;
const api = (await import('@actual-app/api')).default;
const { withActualApi, _setApiInitializedForTests, _setSkipApiInitForTests } =
  await import('../../dist/src/lib/actual-adapter.js');
const { setLoadedBudgetSyncId } = await import('../../dist/src/lib/apiState.js');
const { connectionPool } = await import('../../dist/src/lib/ActualConnectionPool.js');
const { requestContext } = await import('../../dist/src/lib/requestContext.js');
const { refreshIfStale, noteBudgetPulled, READ_REFRESH_INTERVAL_MS, _resetReadRefreshForTests } =
  await import('../../dist/src/lib/read-refresh.js');

let pulls = 0;
let remote = 'old';
let local = 'old';
api.sync = async () => { pulls++; local = remote; };

_setSkipApiInitForTests(true);
_setApiInitializedForTests(true);
setLoadedBudgetSyncId('unit-test-sync-id');
connectionPool.connections.set('sess-refresh', {
  sessionId: 'sess-refresh', initialized: true, lastActivity: Date.now(), dataDir: '/tmp/test',
});
const read = () => requestContext.run({ sessionId: 'sess-refresh' }, () => withActualApi(async () => local));

// A pooled read sees a change made elsewhere.
_resetReadRefreshForTests();
remote = 'new';
assert.equal(await read(), 'new');
assert.equal(pulls, 1);

// Within the interval there is no second pull.
remote = 'newer';
assert.equal(await read(), 'new');
assert.equal(pulls, 1);

// A read outside a session pulls too.
_resetReadRefreshForTests();
assert.equal(await withActualApi(async () => local), 'newer');
assert.equal(pulls, 2);

// A failed pull is reported, the read still answers, and it is not retried at once.
_resetReadRefreshForTests();
_setApiInitializedForTests(true);
api.sync = async () => { pulls++; throw new Error('server unreachable'); };
assert.equal(await read(), 'newer');
assert.equal(await read(), 'newer');
assert.equal(pulls, 3);

// The interval and the budget id decide.
_resetReadRefreshForTests();
const errors = [];
let calls = 0;
const pull = async () => { calls++; };
const onError = (e) => errors.push(e);
await refreshIfStale('a', pull, onError, 1000);
await refreshIfStale('a', pull, onError, 1000 + READ_REFRESH_INTERVAL_MS - 1);
assert.equal(calls, 1);
await refreshIfStale('a', pull, onError, 1000 + READ_REFRESH_INTERVAL_MS);
assert.equal(calls, 2);
await refreshIfStale('b', pull, onError, 1000 + READ_REFRESH_INTERVAL_MS);
assert.equal(calls, 3);
assert.equal(errors.length, 0);

// A load counts as a pull.
noteBudgetPulled('c', 1000);
await refreshIfStale('c', pull, onError, 1001);
assert.equal(calls, 3);

connectionPool.connections.delete('sess-refresh');
console.log('read_refresh: all assertions passed');
process.exit(0);
