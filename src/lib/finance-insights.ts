// Insight calculations on top of household-analytics rows: a review queue grouped by payee, a
// month-over-month comparison, a cash flow forecast, a subscription audit and a statement
// reconciliation. PURE like household-analytics.ts: a tool loads one snapshot, flattens it with
// rowsFromSnapshot and hands the rows in. All amounts are integer cents (negative is money out).

import {
  type AnalyticsRow,
  daysBetween,
  detectRecurring,
  isSpending,
  lastDayOfMonth,
  median,
  monthOf,
  monthsEnding,
  shiftMonth,
} from './household-analytics.js';

const DAY = 86400000;
const addDays = (date: string, days: number): string => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const pct = (delta: number, base: number): number | null => (base === 0 ? null : Math.round((delta / Math.abs(base)) * 1000) / 10);

// ---------------------------------------------------------------------------------------------
// Review queue
// ---------------------------------------------------------------------------------------------

export interface ReviewGroup {
  payee: string;
  count: number;
  totalCents: number;
  smallestCents: number;
  largestCents: number;
  firstDate: string;
  lastDate: string;
  /** Category names now on these transactions, with counts; "none" for no category. */
  categories: Array<{ category: string; count: number }>;
  /** Text of the form "#review (or Shopping?)": what the importer suggested. */
  hints: string[];
  /** Transaction ids of the group, newest first, at most `maxIds`. */
  ids: string[];
}

/** The `(...)` text after a #review tag, if any. */
export function reviewHint(notes: string | null): string | null {
  const m = /#review\b\s*\(([^)]*)\)/.exec(notes ?? '');
  return m ? (m[1] as string).trim() : null;
}

const hasReview = (notes: string | null): boolean => /#review\b/.test(notes ?? '');

/**
 * Transactions still tagged #review, grouped by payee (the importer keeps one payee per merchant),
 * biggest groups first. One decision per group clears many transactions.
 */
export function reviewQueue(rows: AnalyticsRow[], opts: { maxGroups?: number; maxIds?: number } = {}) {
  const maxGroups = opts.maxGroups ?? 30;
  const maxIds = opts.maxIds ?? 25;
  const pending = rows.filter((r) => hasReview(r.notes));
  const groups = new Map<string, AnalyticsRow[]>();
  for (const r of pending) {
    const key = r.payee ?? '(no payee)';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const all: ReviewGroup[] = [...groups.entries()].map(([payee, list]) => {
    const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date));
    const byCategory = new Map<string, number>();
    for (const r of list) byCategory.set(r.category ?? 'none', (byCategory.get(r.category ?? 'none') ?? 0) + 1);
    const amounts = list.map((r) => r.amount);
    return {
      payee,
      count: list.length,
      totalCents: sum(amounts),
      smallestCents: Math.min(...amounts),
      largestCents: Math.max(...amounts),
      firstDate: (sorted[sorted.length - 1] as AnalyticsRow).date,
      lastDate: (sorted[0] as AnalyticsRow).date,
      categories: [...byCategory.entries()].map(([category, count]) => ({ category, count })).sort((a, b) => b.count - a.count),
      hints: [...new Set(list.map((r) => reviewHint(r.notes)).filter((h): h is string => h !== null))].slice(0, 5),
      ids: sorted.slice(0, maxIds).map((r) => r.id),
    };
  }).sort((a, b) => b.count - a.count || a.payee.localeCompare(b.payee));
  return {
    amountsIn: 'cents',
    pendingTransactions: pending.length,
    payees: all.length,
    shown: Math.min(all.length, maxGroups),
    groups: all.slice(0, maxGroups),
  };
}

// ---------------------------------------------------------------------------------------------
// Compare periods
// ---------------------------------------------------------------------------------------------

function spendingByCategory(rows: AnalyticsRow[], month: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!isSpending(r) || monthOf(r.date) !== month) continue;
    const key = r.category ?? 'Uncategorized';
    out.set(key, (out.get(key) ?? 0) - r.amount);
  }
  return out;
}

/**
 * Spending by category in `month` against the previous month, or against the average of the three
 * months before it. A positive delta means more spending than the baseline.
 */
export function comparePeriods(rows: AnalyticsRow[], month: string, against: 'previous_month' | 'average_3' = 'previous_month', limit = 20) {
  const baselineMonths = against === 'previous_month' ? [shiftMonth(month, -1)] : [shiftMonth(month, -1), shiftMonth(month, -2), shiftMonth(month, -3)];
  const current = spendingByCategory(rows, month);
  const baselines = baselineMonths.map((m) => spendingByCategory(rows, m));
  const names = new Set<string>([...current.keys(), ...baselines.flatMap((b) => [...b.keys()])]);
  const lines = [...names].map((category) => {
    const thisMonth = current.get(category) ?? 0;
    const baseline = Math.round(sum(baselines.map((b) => b.get(category) ?? 0)) / baselineMonths.length);
    return { category, thisMonth, baseline, delta: thisMonth - baseline, deltaPercent: pct(thisMonth - baseline, baseline) };
  }).filter((l) => l.thisMonth !== 0 || l.baseline !== 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.category.localeCompare(b.category));
  const totalThis = sum(lines.map((l) => l.thisMonth));
  const totalBase = sum(lines.map((l) => l.baseline));
  return {
    amountsIn: 'cents',
    month,
    against,
    baselineMonths,
    totalThisMonth: totalThis,
    totalBaseline: totalBase,
    totalDelta: totalThis - totalBase,
    totalDeltaPercent: pct(totalThis - totalBase, totalBase),
    categories: lines.slice(0, limit),
    categoriesNotShown: Math.max(0, lines.length - limit),
    note: 'Spending is money out of budget accounts, net of refunds, excluding income and transfers. Positive delta means more than the baseline.',
  };
}

// ---------------------------------------------------------------------------------------------
// Cash flow forecast
// ---------------------------------------------------------------------------------------------

/**
 * Where the budget accounts are likely to stand at the end of this month: the balance today, plus
 * recurring income still expected, minus recurring charges still due, minus a typical amount of
 * everyday spending for the days left. Recurring items are detected from history, not read from
 * Actual's schedules.
 */
export function cashflowForecast(rows: AnalyticsRow[], today: string, historyMonths = 3) {
  const month = monthOf(today);
  const end = lastDayOfMonth(month);
  const daysLeft = Math.max(0, daysBetween(today, end));
  const budgetRows = rows.filter((r) => !r.offbudget);
  const balanceNow = sum(budgetRows.filter((r) => r.date <= today).map((r) => r.amount));

  const income = detectRecurring(budgetRows, today, 3, 'in').filter((c) => c.active && c.cadence !== 'irregular');
  const outgoing = detectRecurring(budgetRows, today, 3, 'out').filter((c) => c.active && c.cadence !== 'irregular');
  const within = (c: { nextExpected: string | null }): boolean => c.nextExpected !== null && c.nextExpected > today && c.nextExpected <= end;
  const incomeDue = income.filter(within);
  const outgoingDue = outgoing.filter(within);

  const recurringPayees = new Set(outgoing.map((c) => c.payee));
  const past = monthsEnding(today, historyMonths + 1).slice(0, -1);
  const daily = past.map((m) => {
    const spend = budgetRows.filter((r) => isSpending(r) && monthOf(r.date) === m && !recurringPayees.has(r.payee ?? '')).reduce((s, r) => s - r.amount, 0);
    return spend / Number(lastDayOfMonth(m).slice(8));
  }).filter((x) => x > 0);
  const dailyRate = daily.length ? sum(daily) / daily.length : 0;
  const everyday = Math.round(dailyRate * daysLeft);

  const committed = balanceNow + sum(incomeDue.map((c) => c.typicalAmount)) - sum(outgoingDue.map((c) => c.typicalAmount));
  return {
    amountsIn: 'cents',
    today,
    monthEnd: end,
    daysLeft,
    budgetBalanceNow: balanceNow,
    expectedIncome: incomeDue.map((c) => ({ payee: c.payee, amount: c.typicalAmount, expected: c.nextExpected })),
    expectedCharges: outgoingDue.map((c) => ({ payee: c.payee, amount: c.typicalAmount, expected: c.nextExpected })),
    everydaySpendingEstimate: everyday,
    projectedMonthEndAfterCommitted: committed,
    projectedMonthEnd: committed - everyday,
    note: 'Recurring items are detected from past transactions (not from Actual schedules). Credit card balances count as money owed.',
  };
}

// ---------------------------------------------------------------------------------------------
// Subscription audit
// ---------------------------------------------------------------------------------------------

export interface SubscriptionLine {
  payee: string;
  cadence: string;
  typicalAmount: number;
  monthlyCost: number;
  firstSeen: string;
  lastCharged: string;
  lastAmount: number;
  flags: Array<'new' | 'price_changed' | 'possibly_stopped'>;
  previousAmount?: number;
}

/** Recurring charges with flags for new ones, price changes and ones that seem to have stopped. */
export function subscriptionAudit(rows: AnalyticsRow[], today: string) {
  const charges = detectRecurring(rows, today, 3, 'out').filter((c) => c.cadence !== 'irregular');
  const lines: SubscriptionLine[] = charges.map((c) => {
    const history = rows.filter((r) => isSpending(r) && r.amount < 0 && r.payee === c.payee).sort((a, b) => a.date.localeCompare(b.date));
    const first = history[0] as AnalyticsRow;
    const last = history[history.length - 1] as AnalyticsRow;
    const lastAmount = -last.amount;
    const earlier = history.slice(0, -1).map((r) => -r.amount);
    const flags: SubscriptionLine['flags'] = [];
    if (daysBetween(first.date, today) <= 90) flags.push('new');
    let previousAmount: number | undefined;
    if (earlier.length >= 2) {
      previousAmount = median(earlier.slice(-3));
      if (Math.abs(lastAmount - previousAmount) >= 100 && Math.abs(lastAmount - previousAmount) / previousAmount > 0.05) flags.push('price_changed');
    }
    if (!c.active) flags.push('possibly_stopped');
    const perMonth = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, yearly: 1 / 12 }[c.cadence as 'weekly' | 'biweekly' | 'monthly' | 'yearly'] ?? 1;
    return {
      payee: c.payee,
      cadence: c.cadence,
      typicalAmount: c.typicalAmount,
      monthlyCost: Math.round(c.typicalAmount * perMonth),
      firstSeen: first.date,
      lastCharged: last.date,
      lastAmount,
      flags,
      ...(previousAmount !== undefined ? { previousAmount } : {}),
    };
  }).sort((a, b) => b.flags.length - a.flags.length || b.monthlyCost - a.monthlyCost);
  const active = lines.filter((l) => !l.flags.includes('possibly_stopped'));
  return {
    amountsIn: 'cents',
    today,
    subscriptions: lines,
    activeMonthlyTotal: sum(active.map((l) => l.monthlyCost)),
    needAttention: lines.filter((l) => l.flags.length > 0).length,
    note: 'Detected from history: a charge repeating at a steady interval with a similar amount, or tagged #subscription.',
  };
}

// ---------------------------------------------------------------------------------------------
// Statement reconciliation
// ---------------------------------------------------------------------------------------------

export interface ReconcileHint {
  kind: 'possible_duplicate' | 'row_matches_difference' | 'missing_amount';
  detail: string;
  ids?: string[];
}

/**
 * Compare an account's balance in Actual at a date with a statement's closing balance. `difference`
 * is statement minus Actual: positive means Actual is lower than the statement.
 */
export function reconcileStatement(rows: AnalyticsRow[], accountId: string, asOf: string, statementBalance: number) {
  const account = rows.filter((r) => r.accountId === accountId);
  const upTo = account.filter((r) => r.date <= asOf);
  const balance = sum(upTo.map((r) => r.amount));
  const difference = statementBalance - balance;
  const hints: ReconcileHint[] = [];
  if (difference !== 0) {
    const windowStart = addDays(asOf, -45);
    const near = upTo.filter((r) => r.date >= windowStart);
    const equalRows = near.filter((r) => r.amount === -difference);
    if (equalRows.length > 0) {
      hints.push({ kind: 'row_matches_difference', detail: `Actual is off by ${difference}; removing or correcting a row of ${-difference} would make them match. Check whether one of these is a duplicate or belongs to another account.`, ids: equalRows.slice(0, 10).map((r) => r.id) });
    }
    const seen = new Map<string, AnalyticsRow[]>();
    for (const r of near) {
      const key = `${r.date}|${r.amount}|${r.payee ?? ''}`;
      seen.set(key, [...(seen.get(key) ?? []), r]);
    }
    for (const list of seen.values()) {
      if (list.length > 1) hints.push({ kind: 'possible_duplicate', detail: `${list.length} transactions of ${list[0]?.amount} on ${list[0]?.date}${list[0]?.payee ? ` for ${list[0].payee}` : ''}. Two real purchases look the same as a duplicate, so check the statement.`, ids: list.slice(0, 10).map((r) => r.id) });
    }
    hints.push({ kind: 'missing_amount', detail: difference > 0 ? `If a transaction is missing from Actual, it would be a deposit of ${difference} (or a smaller outflow).` : `If a transaction is missing from Actual, it would be a withdrawal of ${-difference}.` });
  }
  return {
    amountsIn: 'cents',
    accountId,
    asOf,
    transactionsCounted: upTo.length,
    actualBalance: balance,
    statementBalance,
    difference,
    status: difference === 0 ? 'matches' : 'differs',
    hints: hints.slice(0, 8),
  };
}
