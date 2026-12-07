// tests/unit/analytics.test.js
// Unit tests for the pure analytics functions in src/lib/analytics.ts.
// Synthetic data only; every call that depends on "now" gets an explicit `today`.

let failures = 0;
const pass = (label) => console.log(`  ok: ${label}`);
const fail = (label, d = '') => { console.error(`  FAIL: ${label}${d ? ' (' + d + ')' : ''}`); failures++; };
const check = (cond, label, d = '') => cond ? pass(label) : fail(label, d);
const eq = (actual, expected, label) =>
  check(JSON.stringify(actual) === JSON.stringify(expected), label, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);

(async () => {
  const A = await import('../../dist/src/lib/analytics.js');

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
    categoryGroup: 'Usual',
    isIncome: false,
    isTransfer: false,
    notes: null,
    ...over,
  });

  console.log('\n[helpers] month math');
  eq(A.monthOf('2026-03-15'), '2026-03', 'monthOf');
  eq(A.lastDayOfMonth('2026-02'), '2026-02-28', 'lastDayOfMonth non-leap February');
  eq(A.lastDayOfMonth('2028-02'), '2028-02-29', 'lastDayOfMonth leap February');
  eq(A.monthsEnding('2026-02-10', 3), ['2025-12', '2026-01', '2026-02'], 'monthsEnding crosses year boundary');
  eq(A.shiftMonth('2026-01', -1), '2025-12', 'shiftMonth back over year');
  eq(A.shiftMonth('2025-12', 2), '2026-02', 'shiftMonth forward over year');

  console.log('\n[isSpending]');
  check(A.isSpending(row('2026-01-05', -1000)) === true, 'plain expense counts');
  check(A.isSpending(row('2026-01-05', 500000, { category: 'Salary', isIncome: true })) === false, 'income excluded');
  check(A.isSpending(row('2026-01-05', -20000, { category: null, isTransfer: true, payee: 'Transfer: Savings' })) === false, 'transfer between budget accounts excluded');
  check(A.isSpending(row('2026-01-05', 20000, { category: null, isTransfer: true })) === false, 'incoming transfer excluded');
  check(A.isSpending(row('2026-01-05', 1500)) === true, 'refund in an expense category still counted (nets against spending)');
  check(A.isSpending(row('2026-01-05', 1500, { category: null })) === false, 'uncategorized positive amount excluded');
  check(A.isSpending(row('2026-01-05', -1000, { category: null })) === true, 'uncategorized expense counted');
  check(A.isSpending(row('2026-01-05', -1000, { offbudget: true })) === false, 'off-budget excluded');

  console.log('\n[groupKey]');
  eq(A.groupKey(row('2026-01-01', -1, { category: null }), 'category'), 'Uncategorized', 'null category');
  eq(A.groupKey(row('2026-01-01', -1, { payee: null }), 'payee'), '(no payee)', 'null payee');
  eq(A.groupKey(row('2026-01-01', -1), 'account'), 'Checking', 'account name');
  eq(A.groupKey(row('2026-01-01', -1), 'group'), 'Usual', 'category group');

  console.log('\n[spendingTrend] top N plus Other, month totals');
  {
    const months = ['2026-01', '2026-02'];
    const rows = [
      row('2026-01-10', -50000, { category: 'Rent' }),
      row('2026-02-10', -50000, { category: 'Rent' }),
      row('2026-01-12', -20000, { category: 'Food' }),
      row('2026-02-12', -30000, { category: 'Food' }),
      row('2026-01-15', -3000, { category: 'Fun' }),
      row('2026-02-15', -2000, { category: 'Gifts' }),
      row('2026-01-20', 900000, { category: 'Salary', isIncome: true }),
      row('2026-01-21', -9999, { category: 'Fun', offbudget: true }),
      row('2025-12-31', -7777, { category: 'Rent' }), // outside the months
    ];
    const t = A.spendingTrend(rows, months, 'category', 2);
    eq(t.groups.map((g) => g.name), ['Rent', 'Food', 'Other'], 'top 2 plus Other, ranked by total');
    const other = t.groups.find((g) => g.name === 'Other');
    eq(other.byMonth, { '2026-01': 3000, '2026-02': 2000 }, 'Other folds Fun and Gifts per month');
    eq(other.total, 5000, 'Other total');
    eq(t.groups[0].total, 100000, 'Rent total excludes out-of-range month');
    eq(t.groups[0].averagePerMonth, 50000, 'average per month');
    eq(t.monthTotals, { '2026-01': 73000, '2026-02': 82000 }, 'month totals exclude income and off-budget');
  }

  console.log('\n[comparePeriods]');
  {
    const a = { startDate: '2026-01-01', endDate: '2026-01-31' };
    const b = { startDate: '2026-02-01', endDate: '2026-02-28' };
    const rows = [
      row('2026-01-05', -10000, { category: 'Food' }),
      row('2026-02-05', -15000, { category: 'Food' }),
      row('2026-01-06', -5000, { category: 'Fun' }),
      row('2026-02-06', -2000, { category: 'Fun' }),
      row('2026-02-07', -4000, { category: 'Travel' }), // new in B, zero in A
    ];
    const c = A.comparePeriods(rows, a, b, 'category');
    eq(c.periodA.total, 15000, 'period A total');
    eq(c.periodB.total, 21000, 'period B total');
    eq(c.change, 6000, 'overall change');
    eq(c.changePercent, 40, 'overall change percent');
    const food = c.biggestChanges.find((x) => x.name === 'Food');
    eq([food.periodA, food.periodB, food.change, food.changePercent], [10000, 15000, 5000, 50], 'Food row');
    const travel = c.biggestChanges.find((x) => x.name === 'Travel');
    eq([travel.periodA, travel.change, travel.changePercent], [0, 4000, null], 'percent is null when period A is 0');
    eq(c.biggestChanges[0].name, 'Food', 'sorted by absolute change');
    const empty = A.comparePeriods([], a, b, 'category');
    eq([empty.change, empty.changePercent], [0, null], 'empty data: zero change, null percent');
  }

  console.log('\n[detectRecurring]');
  {
    const today = '2026-06-20';
    const rows = [
      // steady monthly: Netflix, 4 charges around the 5th
      row('2026-03-05', -1599, { payee: 'Netflix' }),
      row('2026-04-05', -1599, { payee: 'Netflix' }),
      row('2026-05-05', -1599, { payee: 'Netflix' }),
      row('2026-06-05', -1599, { payee: 'Netflix' }),
      // weekly: Bus pass, 5 consecutive weeks
      ...['2026-05-18', '2026-05-25', '2026-06-01', '2026-06-08', '2026-06-15'].map((d) => row(d, -2500, { payee: 'Bus' })),
      // tagged subscription with only 1 charge
      row('2026-06-02', -999, { payee: 'Cloud Notes', notes: 'plan #subscription' }),
      // irregular amounts, monthly-ish dates
      row('2026-03-03', -500, { payee: 'Cafe' }),
      row('2026-04-04', -9000, { payee: 'Cafe' }),
      row('2026-05-03', -150, { payee: 'Cafe' }),
      row('2026-06-04', -12000, { payee: 'Cafe' }),
      // steady amounts, irregular intervals
      row('2026-03-01', -3000, { payee: 'Random' }),
      row('2026-03-04', -3000, { payee: 'Random' }),
      row('2026-04-20', -3000, { payee: 'Random' }),
      row('2026-06-18', -3000, { payee: 'Random' }),
      // old monthly charge that stopped long ago
      row('2025-08-10', -2000, { payee: 'Old Gym' }),
      row('2025-09-10', -2000, { payee: 'Old Gym' }),
      row('2025-10-10', -2000, { payee: 'Old Gym' }),
      // income and transfers never count
      row('2026-04-01', 300000, { payee: 'Employer', category: 'Salary', isIncome: true }),
      row('2026-05-01', 300000, { payee: 'Employer', category: 'Salary', isIncome: true }),
      row('2026-06-01', 300000, { payee: 'Employer', category: 'Salary', isIncome: true }),
    ];
    const found = A.detectRecurring(rows, today);
    const byPayee = Object.fromEntries(found.map((c) => [c.payee, c]));

    check(!!byPayee.Netflix, 'monthly charge found');
    eq([byPayee.Netflix?.cadence, byPayee.Netflix?.typicalAmount, byPayee.Netflix?.monthlyCost], ['monthly', 1599, 1599], 'Netflix cadence, typical amount, monthlyCost');
    eq(byPayee.Netflix?.occurrences, 4, 'Netflix occurrences');
    eq(byPayee.Netflix?.active, true, 'Netflix active');
    eq(byPayee.Netflix?.nextExpected, '2026-07-06', 'Netflix next expected (median gap of 31 days)');

    check(!!byPayee.Bus, 'weekly charge found');
    eq(byPayee.Bus?.cadence, 'weekly', 'Bus cadence weekly');
    eq(byPayee.Bus?.monthlyCost, Math.round(2500 * 52 / 12), 'Bus monthlyCost = amount x 52 / 12');

    check(!!byPayee['Cloud Notes'], '#subscription tagged charge found with a single occurrence');
    eq(byPayee['Cloud Notes']?.taggedSubscription, true, 'tagged flag set');
    eq(byPayee['Cloud Notes']?.active, true, 'recently charged tagged subscription is active');

    check(!byPayee.Cafe, 'irregular amounts not recurring');
    check(!byPayee.Random, 'irregular intervals not recurring');
    check(!byPayee.Employer, 'income never recurring spending');

    check(!!byPayee['Old Gym'], 'old monthly charge still detected');
    eq(byPayee['Old Gym']?.active, false, 'but marked inactive when last charge is long past');
    eq(found[found.length - 1].payee, 'Old Gym', 'inactive sorted last');

    const few = A.detectRecurring([row('2026-05-05', -1599, { payee: 'Netflix' }), row('2026-06-05', -1599, { payee: 'Netflix' })], today);
    eq(few.length, 0, 'two charges below default minOccurrences are not recurring');
    const fewOk = A.detectRecurring([row('2026-05-05', -1599, { payee: 'Netflix' }), row('2026-06-05', -1599, { payee: 'Netflix' })], today, 2);
    eq(fewOk.length, 1, 'two charges recur when minOccurrences is 2');
  }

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
    const f = A.forecastAccount(rows, 'card', today);
    eq(f.month, '2026-06', 'month');
    eq(f.daysLeft, 20, 'days left (June has 30 days, today is the 10th)');
    eq(f.spentSoFar, 15000, 'spent so far ignores future-dated rows and other accounts');
    eq(f.recurringStillDue, 1500, 'Netflix still due this month');
    eq(f.recurringStillDueItems.map((i) => [i.payee, i.expected]), [['Netflix', '2026-06-15']], 'recurring item detail');
    check(f.low <= f.projected && f.projected <= f.high, 'low <= projected <= high', `${f.low} / ${f.projected} / ${f.high}`);
    check(f.projected > f.spentSoFar + f.recurringStillDue, 'projection adds discretionary spending for the days left');
    check(f.low < f.high, 'range is non-degenerate with varied history');
    eq(f.pastMonths.map((m) => m.month).includes('2026-05'), true, 'past months listed');
    check(typeof f.pastAverage === 'number', 'past average present');

    const none = A.forecastAccount([], 'card', today);
    eq([none.spentSoFar, none.projected, none.low, none.high, none.pastAverage], [0, 0, 0, 0, null], 'no history: zeros and null average');

    const lastDay = A.forecastAccount(rows, 'card', '2026-06-30');
    eq(lastDay.daysLeft, 0, 'no days left on the last day');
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
    const n = A.netWorth(nets, accounts, months);
    const chk = n.accounts.find((a) => a.account === 'Checking');
    eq(chk.balances, { '2026-01': 80000, '2026-02': 85000, '2026-03': 85000 }, 'cumulative month-end balances include earlier history and carry forward');
    eq(n.accounts.find((a) => a.account === 'Savings').balances, { '2026-01': 0, '2026-02': 50000, '2026-03': 50000 }, 'savings starts at zero');
    eq(n.budgetAccounts, { '2026-01': 80000, '2026-02': 135000, '2026-03': 135000 }, 'budget total');
    eq(n.trackingAccounts, { '2026-01': 30000, '2026-02': 30000, '2026-03': 30000 }, 'tracking total');
    eq(n.total, { '2026-01': 110000, '2026-02': 165000, '2026-03': 165000 }, 'grand total');
    check(!n.accounts.some((a) => a.account === 'Old Account'), 'closed accounts excluded');
    check(typeof n.note === 'string' && n.note.length > 0, 'note about tracking accounts present');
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
    const h = A.householdSplit(rows, '2026-05', ['Rent', 'Utilities', 'Groceries'], 'Partner Contributions');
    eq(h.sharedSpending, 200000, 'shared total');
    eq(h.sharedByCategory, { Rent: 120000, Utilities: 30000, Groceries: 50000 }, 'shared by category');
    eq(h.partnerContributions, 100000, 'partner contributions summed');
    eq(h.yourShare, 100000, 'your share = shared minus partner');
    eq(h.partnerSharePercent, 50, 'partner percent');

    const ci = A.householdSplit(rows, '2026-05', ['rent'], 'partner contributions');
    eq([ci.sharedSpending, ci.partnerContributions], [120000, 100000], 'category names match case-insensitively');

    const none = A.householdSplit([], '2026-05', ['Rent'], 'Partner Contributions');
    eq([none.sharedSpending, none.partnerSharePercent], [0, null], 'no shared spending: null percent');
  }

  console.log('');
  if (failures > 0) {
    console.error(`${failures} analytics test(s) FAILED`);
    process.exit(1);
  }
  console.log('All analytics tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
