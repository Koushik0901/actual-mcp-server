// tests/unit/household_analytics.test.js
//
// The three read-only household analytics operations: the pure functions in
// src/lib/household-analytics.ts (forecastAccount, netWorth, householdSplit and their helpers)
// and the three tool surfaces over a stubbed adapter. Synthetic data only; every calculation
// that depends on "now" gets an explicit `today`.
//
// Run: node tests/unit/household_analytics.test.js   (needs `npm run build` first)

process.env.ACTUAL_SERVER_URL = process.env.ACTUAL_SERVER_URL || 'http://test-server';
process.env.ACTUAL_PASSWORD = process.env.ACTUAL_PASSWORD || 'sentinel-pwd-DO-NOT-LEAK';
process.env.ACTUAL_BUDGET_SYNC_ID = process.env.ACTUAL_BUDGET_SYNC_ID || 'unit-test-sync-id';

import assert from 'assert';

const H = await import('../../dist/src/lib/household-analytics.js');
const forecastTool = (await import('../../dist/src/tools/analytics_card_forecast.js')).default;
const netWorthTool = (await import('../../dist/src/tools/analytics_net_worth.js')).default;
const splitTool = (await import('../../dist/src/tools/analytics_household_split.js')).default;
const adapter = (await import('../../dist/src/lib/actual-adapter.js')).default;

let passed = 0;
let failed = 0;
function check(label, fn) { try { fn(); console.log(`  ok: ${label}`); passed++; } catch (e) { console.error(`  FAIL: ${label} -> ${e.message}`); failed++; } }
async function acheck(label, fn) { try { await fn(); console.log(`  ok: ${label}`); passed++; } catch (e) { console.error(`  FAIL: ${label} -> ${e.message}`); failed++; } }
const eq = (actual, expected) => assert.deepStrictEqual(actual, expected);

let seq = 0;
const row = (date, amount, over = {}) => ({
  id: `r${++seq}`,
  date,
  amount,
  accountId: 'acc1',
  accountName: 'Checking',
  offbudget: false,
  payee: 'Shop',
  category: 'Food',
  isIncome: false,
  isTransfer: false,
  notes: null,
  ...over,
});

console.log('\n[helpers] month math');
check('monthOf', () => eq(H.monthOf('2026-03-15'), '2026-03'));
check('lastDayOfMonth non-leap February', () => eq(H.lastDayOfMonth('2026-02'), '2026-02-28'));
check('lastDayOfMonth leap February', () => eq(H.lastDayOfMonth('2028-02'), '2028-02-29'));
check('monthsEnding crosses a year boundary', () => eq(H.monthsEnding('2026-02-10', 3), ['2025-12', '2026-01', '2026-02']));
check('monthsEnding of 1 is the current month', () => eq(H.monthsEnding('2026-02-10', 1), ['2026-02']));
check('shiftMonth back over a year', () => eq(H.shiftMonth('2026-01', -1), '2025-12'));
check('shiftMonth forward over a year', () => eq(H.shiftMonth('2025-12', 2), '2026-02'));
check('todayLocal is a YYYY-MM-DD string', () => assert.match(H.todayLocal(), /^\d{4}-\d{2}-\d{2}$/));

console.log('\n[forecastAccount]');
{
  const today = '2026-06-10';
  const card = { accountId: 'card', accountName: 'Card' };
  const rows = [
    // recurring Netflix on the 15th (due later this month), last charge 2026-05-15
    row('2026-03-15', -1500, { ...card, payee: 'Netflix', category: 'Subs' }),
    row('2026-04-15', -1500, { ...card, payee: 'Netflix', category: 'Subs' }),
    row('2026-05-15', -1500, { ...card, payee: 'Netflix', category: 'Subs' }),
    // discretionary spending in past months (varying)
    row('2026-03-10', -20000, { ...card, payee: 'Store A' }),
    row('2026-04-10', -80000, { ...card, payee: 'Store A' }),
    row('2026-05-10', -45000, { ...card, payee: 'Store A' }),
    // this month so far
    row('2026-06-03', -10000, { ...card, payee: 'Store B' }),
    row('2026-06-08', -5000, { ...card, payee: 'Store B' }),
    row('2026-06-20', -99999, { ...card, payee: 'Future' }), // after today: not counted
    // another account: ignored
    row('2026-06-04', -77777, { payee: 'Elsewhere' }),
  ];
  const f = H.forecastAccount(rows, 'card', today);
  check('month and days left (June has 30 days, today is the 10th)', () => { eq(f.month, '2026-06'); eq(f.daysLeft, 20); });
  check('spent so far ignores future-dated rows and other accounts', () => eq(f.spentSoFar, 15000));
  check('the Netflix charge still due this month is found', () => {
    eq(f.recurringStillDue, 1500);
    eq(f.recurringStillDueItems.map((i) => [i.payee, i.expected]), [['Netflix', '2026-06-15']]);
  });
  check('low <= projected <= high, and the range is not degenerate with varied history', () => {
    assert.ok(f.low <= f.projected && f.projected <= f.high, `${f.low} / ${f.projected} / ${f.high}`);
    assert.ok(f.low < f.high);
  });
  check('the projection adds discretionary spending for the days left', () => assert.ok(f.projected > f.spentSoFar + f.recurringStillDue));
  check('past months are listed with an average', () => {
    assert.ok(f.pastMonths.map((m) => m.month).includes('2026-05'));
    assert.strictEqual(typeof f.pastAverage, 'number');
  });
  check('no history gives zeros and a null average', () => {
    const none = H.forecastAccount([], 'card', today);
    eq([none.spentSoFar, none.projected, none.low, none.high, none.pastAverage], [0, 0, 0, 0, null]);
  });
  check('no days are left on the last day of the month', () => eq(H.forecastAccount(rows, 'card', '2026-06-30').daysLeft, 0));
  check('NEGATIVE: income and transfers on the account are not spending', () => {
    const noisy = [
      row('2026-06-02', 500000, { ...card, category: 'Salary', isIncome: true }),
      row('2026-06-03', -20000, { ...card, category: null, isTransfer: true, payee: 'Transfer: Savings' }),
    ];
    eq(H.forecastAccount(noisy, 'card', today).spentSoFar, 0);
  });
  check('NEGATIVE: an off-budget account has no spending to forecast', () => {
    eq(H.forecastAccount([row('2026-06-02', -9000, { ...card, offbudget: true })], 'card', today).spentSoFar, 0);
  });
  check('a refund in an expense category nets against spending', () => {
    eq(H.forecastAccount([row('2026-06-02', -9000, card), row('2026-06-03', 2000, card)], 'card', today).spentSoFar, 7000);
  });
  check('a charge tagged #subscription is treated as recurring even once', () => {
    const tagged = [row('2026-05-12', -999, { ...card, payee: 'Cloud Notes', notes: 'plan #subscription' })];
    const t = H.forecastAccount(tagged, 'card', today);
    // One charge has no interval, so nothing is projected as still due, but the tagged payee is
    // excluded from the discretionary rate rather than inflating it.
    eq(t.recurringStillDue, 0);
    eq(t.pastMonths.map((m) => m.month), ['2026-05']);
  });
}

console.log('\n[netWorth]');
{
  const accounts = [
    { id: 'chk', name: 'Checking', offbudget: false },
    { id: 'sav', name: 'Savings', offbudget: false },
    { id: 'brk', name: 'Brokerage', offbudget: true },
    { id: 'old', name: 'Old Account', offbudget: false, closed: true },
  ];
  const nets = [
    { accountId: 'chk', month: '2025-12', net: 100000 }, // before the window: carries in
    { accountId: 'chk', month: '2026-01', net: -20000 },
    { accountId: 'chk', month: '2026-02', net: 5000 },
    { accountId: 'sav', month: '2026-02', net: 50000 },
    { accountId: 'brk', month: '2026-01', net: 30000 },
    { accountId: 'old', month: '2026-01', net: 99999 },
  ];
  const months = ['2026-01', '2026-02', '2026-03'];
  const n = H.netWorth(nets, accounts, months);
  check('balances are cumulative, include earlier history and carry forward', () => {
    eq(n.accounts.find((a) => a.account === 'Checking').balances, { '2026-01': 80000, '2026-02': 85000, '2026-03': 85000 });
    eq(n.accounts.find((a) => a.account === 'Savings').balances, { '2026-01': 0, '2026-02': 50000, '2026-03': 50000 });
  });
  check('budget, tracking and overall totals', () => {
    eq(n.budgetAccounts, { '2026-01': 80000, '2026-02': 135000, '2026-03': 135000 });
    eq(n.trackingAccounts, { '2026-01': 30000, '2026-02': 30000, '2026-03': 30000 });
    eq(n.total, { '2026-01': 110000, '2026-02': 165000, '2026-03': 165000 });
  });
  check('NEGATIVE: a closed account is excluded', () => assert.ok(!n.accounts.some((a) => a.account === 'Old Account')));
  check('the tracking-account note is present', () => assert.ok(n.note.includes('not market value')));
  check('monthlyNets sums rows per account and month', () => {
    const got = H.monthlyNets([
      row('2026-01-05', -100, { accountId: 'a' }), row('2026-01-20', -50, { accountId: 'a' }),
      row('2026-02-01', 70, { accountId: 'a' }), row('2026-01-09', 5, { accountId: 'b' }),
    ]);
    eq(got.find((x) => x.accountId === 'a' && x.month === '2026-01').net, -150);
    eq(got.length, 3);
  });
  check('no accounts gives empty totals per month', () => eq(H.netWorth([], [], months).total, { '2026-01': 0, '2026-02': 0, '2026-03': 0 }));
}

console.log('\n[householdSplit]');
{
  const rows = [
    row('2026-05-01', -120000, { category: 'Rent' }),
    row('2026-05-10', -30000, { category: 'Utilities' }),
    row('2026-05-12', -50000, { category: 'Groceries' }),
    row('2026-05-14', -10000, { category: 'Fun' }), // not shared
    row('2026-05-03', 80000, { category: 'Partner Contributions', isIncome: true, payee: 'Partner' }),
    row('2026-05-20', 20000, { category: 'Partner Contributions', isIncome: true, payee: 'Partner' }),
    row('2026-04-01', -999999, { category: 'Rent' }), // other month
  ];
  const h = H.householdSplit(rows, '2026-05', ['Rent', 'Utilities', 'Groceries'], 'Partner Contributions');
  check('shared total and per category, excluding other months and non-shared categories', () => {
    eq(h.sharedSpending, 200000);
    eq(h.sharedByCategory, { Rent: 120000, Utilities: 30000, Groceries: 50000 });
  });
  check('partner contributions, your share and the partner percent', () => {
    eq(h.partnerContributions, 100000);
    eq(h.yourShare, 100000);
    eq(h.partnerSharePercent, 50);
  });
  check('category names match case-insensitively', () => {
    const ci = H.householdSplit(rows, '2026-05', ['rent'], 'partner contributions');
    eq([ci.sharedSpending, ci.partnerContributions], [120000, 100000]);
  });
  check('no shared spending gives a null percent', () => {
    const none = H.householdSplit([], '2026-05', ['Rent'], 'Partner Contributions');
    eq([none.sharedSpending, none.partnerSharePercent], [0, null]);
  });
  check('NEGATIVE: a transfer between your own accounts is not shared spending', () => {
    const t = H.householdSplit([row('2026-05-02', -40000, { category: null, isTransfer: true })], '2026-05', ['Rent'], 'Partner Contributions');
    eq(t.sharedSpending, 0);
  });
}

console.log('\n[rowsFromSnapshot]');
{
  const snapshot = {
    transactions: [
      { id: 't1', date: '2026-05-01', amount: -5000, account: 'a1', category: 'c1', payee: 'p1', notes: 'hi' },
      // a split parent is replaced by its children, each with its own category
      { id: 't2', date: '2026-05-02', amount: -3000, account: 'a1', is_parent: true, subtransactions: [
        { id: 't2a', amount: -2000, category: 'c1', account: 'a1', date: '2026-05-02' },
        { id: 't2b', amount: -1000, category: 'c2', account: 'a1', date: '2026-05-02' },
      ] },
      { id: 't3', date: '2026-05-03', amount: 9000, account: 'a2', category: 'c3', transfer_id: 'x' },
    ],
    accounts: [{ id: 'a1', name: 'Card', offbudget: false }, { id: 'a2', name: 'Broker', offbudget: 1 }],
    categories: [{ id: 'c1', name: 'Food', group: 'g1' }, { id: 'c2', name: 'Fun', group: 'g1' }, { id: 'c3', name: 'Salary', is_income: true, group: 'g2' }],
    categoryGroups: [], payees: [{ id: 'p1', name: 'Kroger' }],
  };
  const rows = H.rowsFromSnapshot(snapshot);
  check('a split contributes its children and never its parent', () => {
    eq(rows.length, 4);
    eq(rows.filter((r) => r.date === '2026-05-02').map((r) => [r.category, r.amount]), [['Food', -2000], ['Fun', -1000]]);
  });
  check('names, notes, off-budget, income and transfer flags are resolved', () => {
    const t1 = rows.find((r) => r.payee === 'Kroger');
    eq([t1.accountName, t1.category, t1.notes, t1.offbudget], ['Card', 'Food', 'hi', false]);
    const t3 = rows.find((r) => r.accountId === 'a2');
    eq([t3.offbudget, t3.isIncome, t3.isTransfer], [true, true, true]);
  });
}

console.log('\n[tools] over a stubbed adapter');
const originalSnapshot = adapter.getFinancialAnalysisSnapshot;
const originalResolve = adapter.resolveFilterId;
const ACC = '123e4567-e89b-42d3-a456-426614174000';
const calls = [];
adapter.getFinancialAnalysisSnapshot = async (params) => {
  calls.push(params);
  return {
    transactions: [
      { id: 't1', date: `${H.todayLocal().slice(0, 7)}-01`, amount: -4200, account: ACC, category: 'c1', payee: 'p1' },
      { id: 't2', date: `${H.shiftMonth(H.todayLocal().slice(0, 7), -1)}-05`, amount: -120000, account: ACC, category: 'c2' },
      { id: 't3', date: `${H.shiftMonth(H.todayLocal().slice(0, 7), -1)}-06`, amount: 30000, account: ACC, category: 'c3' },
    ],
    accounts: [{ id: ACC, name: 'Amex Card', offbudget: false }, { id: 'closed1', name: 'Gone', closed: true }],
    categories: [{ id: 'c1', name: 'Food' }, { id: 'c2', name: 'Rent' }, { id: 'c3', name: 'Partner Contributions', is_income: true }],
    categoryGroups: [], payees: [{ id: 'p1', name: 'Kroger' }],
  };
};
adapter.resolveFilterId = async (kind, value, opts) => originalResolve(kind, value, opts);

await acheck('card forecast resolves the account against the snapshot it already holds and returns the name', async () => {
  const { result } = await forecastTool.call({ accountId: ACC });
  eq(result.amountsIn, 'cents');
  eq(result.account, 'Amex Card');
  eq(result.spentSoFar, 4200);
  assert.strictEqual(calls.length, 1, 'one snapshot read, no nested session');
  assert.ok(calls[0].endDate >= calls[0].startDate);
});
await acheck('card forecast: the snapshot window reaches back at least a year for recurring detection', async () => {
  calls.length = 0;
  await forecastTool.call({ accountId: ACC, historyMonths: 1 });
  const months = (Number(calls[0].endDate.slice(0, 4)) - Number(calls[0].startDate.slice(0, 4))) * 12 + Number(calls[0].endDate.slice(5, 7)) - Number(calls[0].startDate.slice(5, 7));
  assert.ok(months >= 12, `window is ${months} months`);
});
await acheck('NEGATIVE: card forecast refuses an account name and names the id it matches', async () => {
  await assert.rejects(() => forecastTool.call({ accountId: 'Amex Card' }), (e) => {
    assert.match(String(e.message), new RegExp(ACC));
    return true;
  });
});
await acheck('NEGATIVE: card forecast refuses a well-formed id that is not an account', async () => {
  await assert.rejects(() => forecastTool.call({ accountId: '99999999-9999-4999-8999-999999999999' }), /not found|No account|account/i);
});
await acheck('NEGATIVE: card forecast schema refuses a missing account, history_months out of range and unknown keys', async () => {
  for (const bad of [{}, { accountId: ACC, historyMonths: 0 }, { accountId: ACC, historyMonths: 25 }, { accountId: ACC, extra: 1 }]) {
    assert.throws(() => forecastTool.inputSchema.parse(bad), undefined, JSON.stringify(bad));
  }
});

await acheck('net worth reads the whole history in one snapshot and defaults to 12 months', async () => {
  calls.length = 0;
  const { result } = await netWorthTool.call({});
  eq(result.months.length, 12);
  eq(calls.length, 1);
  eq(calls[0].startDate, '1900-01-01');
  eq(result.accounts.map((a) => a.account), ['Amex Card']);
  eq(result.accounts[0].balances[result.months[11]], -4200 - 120000 + 30000);
  assert.ok(!result.accounts.some((a) => a.account === 'Gone'), 'closed accounts are left out');
});
await acheck('NEGATIVE: net worth schema refuses months 0, 61, a fraction and unknown keys', async () => {
  for (const bad of [{ months: 0 }, { months: 61 }, { months: 2.5 }, { span: 3 }]) {
    assert.throws(() => netWorthTool.inputSchema.parse(bad), undefined, JSON.stringify(bad));
  }
});

await acheck('household split defaults to last month, with the default categories', async () => {
  calls.length = 0;
  const lastMonth = H.shiftMonth(H.todayLocal().slice(0, 7), -1);
  const { result } = await splitTool.call({});
  eq(result.month, lastMonth);
  eq(calls[0], { startDate: `${lastMonth}-01`, endDate: H.lastDayOfMonth(lastMonth) });
  eq(result.sharedSpending, 120000);
  eq(result.partnerContributions, 30000);
  eq(result.yourShare, 90000);
  eq(result.partnerSharePercent, 25);
});
await acheck('household split lists category names that match no category', async () => {
  const { result } = await splitTool.call({ sharedCategories: ['Rent', 'Holidays'], partnerCategory: 'Nobody' });
  eq(result.unmatchedCategories, ['Holidays', 'Nobody']);
});
await acheck('NEGATIVE: household split schema refuses a bad month, empty lists and unknown keys', async () => {
  for (const bad of [{ month: '2026-13' }, { month: '2026-5' }, { month: '2026-05-01' }, { sharedCategories: [] }, { partnerCategory: '' }, { shared: ['Rent'] }]) {
    assert.throws(() => splitTool.inputSchema.parse(bad), undefined, JSON.stringify(bad));
  }
});
await acheck('NEGATIVE: the month schema message is actionable', async () => {
  assert.throws(() => splitTool.inputSchema.parse({ month: '2026-13' }), /YYYY-MM/);
});

adapter.getFinancialAnalysisSnapshot = originalSnapshot;
adapter.resolveFilterId = originalResolve;

console.log(`\n[household-analytics] Results: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
