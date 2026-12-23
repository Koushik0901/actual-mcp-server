// tests/unit/finance_insights.test.js
// Pure calculations behind actual_analytics_review_queue, _compare_periods, _cashflow_forecast,
// _subscription_audit and _reconcile (src/lib/finance-insights.ts), and the refusals of their
// tool schemas.
//
// Run: node tests/unit/finance_insights.test.js   (needs `npm run build` first)

process.env.ACTUAL_SERVER_URL     = process.env.ACTUAL_SERVER_URL     ?? 'http://127.0.0.1:5999';
process.env.ACTUAL_BUDGET_SYNC_ID = process.env.ACTUAL_BUDGET_SYNC_ID ?? '00000000-0000-0000-0000-000000000000';
process.env.ACTUAL_PASSWORD       = process.env.ACTUAL_PASSWORD       ?? 'stub-password-for-unit-test';

let failures = 0;
const check = (cond, label, d = '') => {
  if (cond) console.log(`  ok: ${label}`);
  else { console.error(`  FAIL: ${label}${d ? ' (' + d + ')' : ''}`); failures++; }
};

const insights = await import('../../dist/src/lib/finance-insights.js');
const { reviewQueue, reviewHint, comparePeriods, cashflowForecast, subscriptionAudit, reconcileStatement } = insights;

let n = 0;
const row = (o) => ({
  id: `t${++n}`, date: '2026-11-01', amount: -1000, accountId: 'acc', accountName: 'Chequing', offbudget: false,
  payee: null, category: null, isIncome: false, isTransfer: false, notes: null, ...o,
});
const monthly = (payee, amount, dates, extra = {}) => dates.map((date) => row({ payee, amount, date, category: 'Bills', ...extra }));
const refused = async (fn) => { try { await fn(); } catch (e) { return e; } return null; };

console.log('\nreview queue');
const rq = reviewQueue([
  row({ payee: 'Tims', amount: -450, date: '2026-11-03', category: 'Dining', notes: 'coffee #review (or Fast food?)' }),
  row({ payee: 'Tims', amount: -520, date: '2026-11-10', notes: '#review' }),
  row({ payee: 'Tims', amount: -300, date: '2026-11-20', category: 'Dining', notes: 'ok' }),
  row({ payee: 'Costco', amount: -9000, date: '2026-11-05', category: 'Groceries', notes: '#review (or Shopping?)' }),
  row({ payee: null, amount: -100, date: '2026-11-06', notes: 'x #review' }),
]);
check(rq.pendingTransactions === 4 && rq.payees === 3, 'counts only #review rows and groups by payee', JSON.stringify([rq.pendingTransactions, rq.payees]));
check(rq.groups[0].payee === 'Tims' && rq.groups[0].count === 2, 'biggest group first');
const tims = rq.groups[0];
check(tims.totalCents === -970 && tims.smallestCents === -520 && tims.largestCents === -450, 'totals and range', JSON.stringify(tims));
check(tims.firstDate === '2026-11-03' && tims.lastDate === '2026-11-10', 'dates');
check(JSON.stringify(tims.categories) === JSON.stringify([{ category: 'Dining', count: 1 }, { category: 'none', count: 1 }]) || JSON.stringify(tims.categories.map((c) => c.category).sort()) === JSON.stringify(['Dining', 'none']), 'categories now on the group', JSON.stringify(tims.categories));
check(JSON.stringify(tims.hints) === JSON.stringify(['or Fast food?']), 'suggestion text is shown', JSON.stringify(tims.hints));
check(tims.ids.length === 2 && tims.ids[0] !== tims.ids[1], 'ids listed, newest first');
check(rq.groups.some((g) => g.payee === '(no payee)'), 'a row without payee gets a label');
check(reviewQueue([row({ notes: '#review' }), row({ notes: '#review' }), row({ notes: '#review' })], { maxIds: 2 }).groups[0].ids.length === 2, 'maxIds caps the ids');
check(reviewQueue(Array.from({ length: 5 }, (_, i) => row({ payee: `P${i}`, notes: '#review' })), { maxGroups: 2 }).shown === 2, 'maxGroups caps the groups');
check(reviewQueue([row({ notes: 'nothing' })]).groups.length === 0, 'no #review, empty queue');
check(reviewQueue([row({ notes: '#reviewed already' })]).pendingTransactions === 0, '#reviewed is not #review');
check(reviewHint('#review (or Shopping?) more') === 'or Shopping?' && reviewHint('#review') === null && reviewHint(null) === null, 'reviewHint');

console.log('\ncompare periods');
const cp = comparePeriods([
  row({ date: '2026-11-05', amount: -30000, category: 'Groceries' }),
  row({ date: '2026-11-15', amount: -5000, category: 'Dining' }),
  row({ date: '2026-10-05', amount: -20000, category: 'Groceries' }),
  row({ date: '2026-10-09', amount: -9000, category: 'Dining' }),
  row({ date: '2026-11-07', amount: 200000, category: 'Salary', isIncome: true }),
  row({ date: '2026-11-08', amount: -77777, category: null, isTransfer: true }),
  row({ date: '2026-11-09', amount: -1000, category: 'Dining', offbudget: true }),
], '2026-11');
check(cp.totalThisMonth === 35000 && cp.totalBaseline === 29000 && cp.totalDelta === 6000, 'income, transfers and off-budget are left out', JSON.stringify(cp));
check(cp.categories[0].category === 'Groceries' && cp.categories[0].delta === 10000 && cp.categories[0].deltaPercent === 50, 'biggest change first with percent', JSON.stringify(cp.categories[0]));
check(cp.categories[1].category === 'Dining' && cp.categories[1].delta === -4000, 'a drop is negative');
check(comparePeriods([], '2026-11').categories.length === 0 && comparePeriods([], '2026-11').totalDeltaPercent === null, 'empty history is empty, percent is null');
const cp3 = comparePeriods([
  row({ date: '2026-11-05', amount: -9000, category: 'Fun' }),
  row({ date: '2026-10-05', amount: -3000, category: 'Fun' }),
  row({ date: '2026-09-05', amount: -6000, category: 'Fun' }),
  row({ date: '2026-08-05', amount: -9000, category: 'Fun' }),
], '2026-11', 'average_3');
check(cp3.baselineMonths.join() === '2026-10,2026-09,2026-08' && cp3.categories[0].baseline === 6000 && cp3.categories[0].delta === 3000, 'average_3 uses the three months before', JSON.stringify(cp3.categories[0]));
check(comparePeriods(Array.from({ length: 30 }, (_, i) => row({ date: '2026-11-05', amount: -100 - i, category: `C${i}` })), '2026-11', 'previous_month', 5).categoriesNotShown === 25, 'limit counts what is not shown');

console.log('\ncash flow forecast');
const today = '2026-12-10';
const salary = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30'].map((date) => row({ payee: 'Employer', amount: 400000, date, category: 'Salary', isIncome: true }));
const rent = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'].map((date) => row({ payee: 'Landlord', amount: -170000, date, category: 'Rent' }));
const phone = ['2026-07-14', '2026-08-14', '2026-09-14', '2026-10-14', '2026-11-14'].map((date) => row({ payee: 'Phone Co', amount: -6000, date, category: 'Bills' }));
const cf = cashflowForecast([...salary, ...rent, ...phone, row({ date: '2026-11-20', amount: -31000, category: 'Dining', payee: 'Misc' })], today);
check(cf.budgetBalanceNow === 5 * 400000 - 6 * 170000 - 5 * 6000 - 31000, 'balance is the sum of budget rows up to today', String(cf.budgetBalanceNow));
check(cf.expectedCharges.some((c) => c.payee === 'Phone Co' && c.expected === '2026-12-15' && c.amount === 6000), 'the phone bill is still due this month', JSON.stringify(cf.expectedCharges));
check(!cf.expectedCharges.some((c) => c.payee === 'Landlord'), 'rent already paid is not due again');
check(cf.expectedIncome.some((c) => c.payee === 'Employer' && c.expected === '2026-12-31' && c.amount === 400000), 'the salary due on the last day is expected', JSON.stringify(cf.expectedIncome));
check(cf.projectedMonthEndAfterCommitted === cf.budgetBalanceNow + 400000 - 6000, 'committed projection adds income and subtracts charges');
check(cf.projectedMonthEnd <= cf.projectedMonthEndAfterCommitted && cf.everydaySpendingEstimate >= 0, 'everyday spending only lowers it');
check(cashflowForecast([row({ date: '2026-12-01', amount: 5000, offbudget: true })], today).budgetBalanceNow === 0, 'off-budget accounts are not part of the balance');

console.log('\nsubscription audit');
const netflix = monthly('Netflix', -1699, ['2026-06-05', '2026-07-05', '2026-08-05', '2026-09-05', '2026-10-05', '2026-11-05']);
const gym = [...monthly('Gym', -4000, ['2026-03-10', '2026-04-10', '2026-05-10', '2026-06-10', '2026-07-10', '2026-08-10']),];
const raised = [...monthly('Cloud', -500, ['2026-06-20', '2026-07-20', '2026-08-20', '2026-09-20', '2026-10-20']), ...monthly('Cloud', -900, ['2026-11-20'])];
const brandNew = monthly('New App', -1200, ['2026-09-25', '2026-10-25', '2026-11-25']);
const audit = subscriptionAudit([...netflix, ...gym, ...raised, ...brandNew, row({ payee: 'One Off', amount: -9999, date: '2026-11-11', category: 'Fun' })], today);
const by = Object.fromEntries(audit.subscriptions.map((s) => [s.payee, s]));
check(by.Netflix && by.Netflix.cadence === 'monthly' && by.Netflix.flags.length === 0, 'a steady monthly charge has no flags', JSON.stringify(by.Netflix));
check(by.Gym && by.Gym.flags.includes('possibly_stopped'), 'a charge that stopped months ago is flagged', JSON.stringify(by.Gym));
check(by.Cloud && by.Cloud.flags.includes('price_changed') && by.Cloud.previousAmount === 500 && by.Cloud.lastAmount === 900, 'a price rise is flagged with both amounts', JSON.stringify(by.Cloud));
check(by['New App'] && by['New App'].flags.includes('new'), 'a recent first charge is flagged new', JSON.stringify(by['New App']));
check(!by['One Off'], 'a single charge is not a subscription');
check(audit.activeMonthlyTotal === by.Netflix.monthlyCost + by.Cloud.monthlyCost + by['New App'].monthlyCost, 'the monthly total leaves out stopped ones', String(audit.activeMonthlyTotal));
check(audit.subscriptions[0].flags.length >= audit.subscriptions[audit.subscriptions.length - 1].flags.length, 'flagged ones are listed first');
check(subscriptionAudit([], today).subscriptions.length === 0, 'no history, no subscriptions');

console.log('\nreconcile');
const acc = [
  row({ id: 'a1', accountId: 'acc', date: '2026-10-30', amount: 100000 }),
  row({ id: 'a2', accountId: 'acc', date: '2026-11-10', amount: -2500, payee: 'Shop' }),
  row({ id: 'a3', accountId: 'acc', date: '2026-12-05', amount: -9999 }),
  row({ id: 'o1', accountId: 'other', date: '2026-11-10', amount: -777 }),
];
let rc = reconcileStatement(acc, 'acc', '2026-11-30', 97500);
check(rc.status === 'matches' && rc.difference === 0 && rc.actualBalance === 97500 && rc.hints.length === 0, 'matching balance, rows after the date and other accounts ignored', JSON.stringify(rc));
rc = reconcileStatement(acc, 'acc', '2026-11-30', 100000);
check(rc.status === 'differs' && rc.difference === 2500, 'difference is statement minus Actual', JSON.stringify(rc));
check(rc.hints.some((h) => h.kind === 'row_matches_difference' && h.ids.includes('a2')), 'a row equal to the difference is pointed out', JSON.stringify(rc.hints));
check(rc.hints.some((h) => h.kind === 'missing_amount' && /deposit of 2500/.test(h.detail)), 'a missing deposit is described');
rc = reconcileStatement(acc, 'acc', '2026-11-30', 90000);
check(rc.difference === -7500 && rc.hints.some((h) => /withdrawal of 7500/.test(h.detail)), 'a missing withdrawal is described', JSON.stringify(rc.hints));
const dup = [...acc, row({ id: 'a4', accountId: 'acc', date: '2026-11-10', amount: -2500, payee: 'Shop' })];
rc = reconcileStatement(dup, 'acc', '2026-11-30', 97500);
check(rc.hints.some((h) => h.kind === 'possible_duplicate' && h.ids.length === 2), 'two identical rows are a possible duplicate', JSON.stringify(rc.hints));
check(reconcileStatement([], 'acc', '2026-11-30', 0).status === 'matches', 'an empty account at zero matches');

console.log('\ntool schemas refuse bad input');
const reconcileTool = (await import('../../dist/src/tools/analytics_reconcile.js')).default;
const compareTool = (await import('../../dist/src/tools/analytics_compare_periods.js')).default;
const queueTool = (await import('../../dist/src/tools/analytics_review_queue.js')).default;
const auditTool = (await import('../../dist/src/tools/analytics_subscription_audit.js')).default;
let e = await refused(() => reconcileTool.call({ accountId: 'a', asOf: '30-11-2026', statementBalance: 1 }));
check(e !== null && /Use YYYY-MM-DD/.test(e.message), 'reconcile refuses a date in another format', e && e.message);
e = await refused(() => reconcileTool.call({ accountId: 'a', asOf: '2026-11-30', statementBalance: 12.5 }));
check(e !== null, 'reconcile refuses a balance that is not whole cents');
e = await refused(() => reconcileTool.call({ asOf: '2026-11-30', statementBalance: 1 }));
check(e !== null, 'reconcile needs an account');
e = await refused(() => compareTool.call({ month: '2026-13' }));
check(e !== null && /Use YYYY-MM/.test(e.message), 'compare refuses month 13', e && e.message);
e = await refused(() => compareTool.call({ against: 'last_year' }));
check(e !== null, 'compare refuses an unknown baseline');
e = await refused(() => queueTool.call({ maxGroups: 0 }));
check(e !== null, 'review queue refuses maxGroups 0');
e = await refused(() => queueTool.call({ extra: 1 }));
check(e !== null, 'review queue refuses an unknown key');
e = await refused(() => auditTool.call({ months: 3 }));
check(e !== null, 'subscription audit takes no parameters');

if (failures > 0) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
console.log('\nall finance_insights checks passed');
process.exit(0);
