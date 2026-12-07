/**
 * Pure analytics over transaction rows, used by the actual_analytics_* tools.
 * No Actual API access here: tools fetch rows with one ActualQL query
 * (see loadAnalyticsRows in analyticsData.ts) and pass them in, so every
 * calculation is unit-testable with plain data.
 *
 * All amounts are integer cents (negative = money out), like the rest of the server.
 */

export interface AnalyticsRow {
  id?: string;
  date: string; // YYYY-MM-DD
  amount: number; // cents
  accountId: string;
  accountName: string;
  offbudget: boolean;
  payee: string | null;
  category: string | null;
  categoryGroup: string | null;
  isIncome: boolean;
  isTransfer: boolean;
  notes: string | null;
}

export type GroupBy = 'category' | 'group' | 'payee' | 'account';

const DAY = 86400000;

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(d).padStart(2, '0')}`;
}

/** The `count` months ending with the month of `today`, oldest first. */
export function monthsEnding(today: string, count: number): string[] {
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Spending: money out of an on-budget account that is not income and not a
 * transfer between two of your own budget accounts. Refunds (positive amounts
 * in an expense category) count against spending.
 */
export function isSpending(r: AnalyticsRow): boolean {
  if (r.offbudget || r.isIncome) return false;
  if (r.isTransfer && !r.category) return false;
  if (!r.category && r.amount >= 0) return false;
  return true;
}

export function groupKey(r: AnalyticsRow, by: GroupBy): string {
  if (by === 'category') return r.category || 'Uncategorized';
  if (by === 'group') return r.categoryGroup || 'Uncategorized';
  if (by === 'payee') return r.payee || '(no payee)';
  return r.accountName;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** Spending per month per group, with the top groups by total and the rest folded into "Other". */
export function spendingTrend(rows: AnalyticsRow[], months: string[], by: GroupBy, top = 10) {
  const inRange = new Set(months);
  const totals = new Map<string, number>();
  const cells = new Map<string, number>();
  for (const r of rows) {
    if (!isSpending(r) || !inRange.has(monthOf(r.date))) continue;
    const k = groupKey(r, by);
    const spend = -r.amount;
    totals.set(k, (totals.get(k) || 0) + spend);
    cells.set(`${k}|${monthOf(r.date)}`, (cells.get(`${k}|${monthOf(r.date)}`) || 0) + spend);
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const keep = new Set(ranked.slice(0, top).map(([k]) => k));
  const series: Record<string, Record<string, number>> = {};
  for (const [k] of ranked) {
    const name = keep.has(k) ? k : 'Other';
    series[name] = series[name] || Object.fromEntries(months.map((m) => [m, 0]));
    for (const m of months) series[name][m] += cells.get(`${k}|${m}`) || 0;
  }
  const monthTotals = Object.fromEntries(months.map((m) => [m, Object.values(series).reduce((s, row) => s + row[m], 0)]));
  return {
    months,
    groups: Object.entries(series).map(([name, byMonth]) => {
      const values = months.map((m) => byMonth[m]);
      return { name, total: values.reduce((a, b) => a + b, 0), averagePerMonth: Math.round(values.reduce((a, b) => a + b, 0) / months.length), byMonth };
    }),
    monthTotals,
  };
}

/** Spending per group in two periods, with the change between them. */
export function comparePeriods(rows: AnalyticsRow[], a: { startDate: string; endDate: string }, b: { startDate: string; endDate: string }, by: GroupBy, top = 15) {
  const sum = (p: { startDate: string; endDate: string }) => {
    const m = new Map<string, number>();
    for (const r of rows) if (isSpending(r) && r.date >= p.startDate && r.date <= p.endDate) m.set(groupKey(r, by), (m.get(groupKey(r, by)) || 0) + -r.amount);
    return m;
  };
  const A = sum(a);
  const B = sum(b);
  const keys = new Set([...A.keys(), ...B.keys()]);
  const changes = [...keys].map((k) => {
    const va = A.get(k) || 0;
    const vb = B.get(k) || 0;
    return { name: k, periodA: va, periodB: vb, change: vb - va, changePercent: va ? Math.round((1000 * (vb - va)) / va) / 10 : null };
  }).sort((x, y) => Math.abs(y.change) - Math.abs(x.change)).slice(0, top);
  const totalA = [...A.values()].reduce((s, v) => s + v, 0);
  const totalB = [...B.values()].reduce((s, v) => s + v, 0);
  return { periodA: { ...a, total: totalA }, periodB: { ...b, total: totalB }, change: totalB - totalA, changePercent: totalA ? Math.round((1000 * (totalB - totalA)) / totalA) / 10 : null, biggestChanges: changes };
}

export interface RecurringCharge {
  payee: string;
  category: string | null;
  account: string;
  cadence: 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'irregular';
  typicalAmount: number;
  monthlyCost: number;
  occurrences: number;
  firstDate: string;
  lastDate: string;
  nextExpected: string | null;
  active: boolean;
  taggedSubscription: boolean;
}

/**
 * Charges that repeat at a steady interval with a similar amount, plus anything
 * tagged #subscription. Needs `minOccurrences` charges in distinct months (or
 * weeks for weekly cadence).
 */
export function detectRecurring(rows: AnalyticsRow[], today: string, minOccurrences = 3): RecurringCharge[] {
  const byPayee = new Map<string, AnalyticsRow[]>();
  for (const r of rows) {
    if (!isSpending(r) || r.amount >= 0 || !r.payee) continue;
    byPayee.set(r.payee, [...(byPayee.get(r.payee) || []), r]);
  }
  const out: RecurringCharge[] = [];
  for (const [payee, list] of byPayee) {
    list.sort((x, y) => x.date.localeCompare(y.date));
    const tagged = list.some((r) => /#subscription\b/.test(r.notes || ''));
    if (list.length < minOccurrences && !tagged) continue;
    const amounts = list.map((r) => -r.amount);
    const typical = median(amounts);
    const steady = amounts.filter((a) => Math.abs(a - typical) <= Math.max(0.35 * typical, 100)).length / amounts.length >= 0.7;
    const gaps = list.slice(1).map((r, i) => daysBetween(list[i].date, r.date)).filter((g) => g > 0);
    const gap = median(gaps);
    const regular = gaps.length > 0 && gaps.filter((g) => Math.abs(g - gap) <= Math.max(0.4 * gap, 3)).length / gaps.length >= 0.6;
    let cadence: RecurringCharge['cadence'] = 'irregular';
    if (regular && gap >= 6 && gap <= 8) cadence = 'weekly';
    else if (regular && gap >= 13 && gap <= 16) cadence = 'biweekly';
    else if (regular && gap >= 26 && gap <= 35) cadence = 'monthly';
    else if (regular && gap >= 350 && gap <= 380) cadence = 'yearly';
    const months = new Set(list.map((r) => monthOf(r.date))).size;
    const isRecurring = (cadence !== 'irregular' && steady && (cadence === 'weekly' || cadence === 'biweekly' || months >= Math.min(minOccurrences, cadence === 'yearly' ? 2 : minOccurrences))) || tagged;
    if (!isRecurring) continue;
    const perMonth = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1, yearly: 1 / 12, irregular: months ? list.length / Math.max(1, months) : 0 }[cadence];
    const last = list[list.length - 1];
    const next = gap > 0 ? new Date(Date.parse(last.date) + gap * DAY).toISOString().slice(0, 10) : null;
    out.push({
      payee,
      category: last.category,
      account: last.accountName,
      cadence,
      typicalAmount: typical,
      monthlyCost: Math.round(typical * perMonth),
      occurrences: list.length,
      firstDate: list[0].date,
      lastDate: last.date,
      nextExpected: next,
      // A tagged charge seen once has no interval yet: treat it as active for 45 days after the charge.
      active: next ? daysBetween(today, next) >= -Math.max(gap * 0.5, 10) : daysBetween(last.date, today) <= 45,
      taggedSubscription: tagged,
    });
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.monthlyCost - a.monthlyCost);
}

/**
 * Forecast this month's charges on one account (typically a credit card).
 *   projected = spent so far + recurring charges still due this month
 *             + typical non-recurring daily spending x days left
 * The range uses the lowest and highest non-recurring daily rate of the past months.
 */
export function forecastAccount(rows: AnalyticsRow[], accountId: string, today: string, historyMonths = 6) {
  const month = monthOf(today);
  const end = lastDayOfMonth(month);
  const daysLeft = Math.max(0, daysBetween(today, end));
  const charges = rows.filter((r) => r.accountId === accountId && isSpending(r));
  const spentSoFar = charges.filter((r) => monthOf(r.date) === month && r.date <= today).reduce((s, r) => s - r.amount, 0);
  const recurring = detectRecurring(rows.filter((r) => r.accountId === accountId), today).filter((c) => c.active && c.cadence !== 'irregular');
  const recurringPayees = new Set(recurring.map((c) => c.payee));
  const stillDue = recurring.filter((c) => c.nextExpected && c.nextExpected > today && c.nextExpected <= end);
  const recurringDue = stillDue.reduce((s, c) => s + c.typicalAmount, 0);
  const past = monthsEnding(today, historyMonths + 1).slice(0, -1);
  const monthly = past.map((m) => {
    const inMonth = charges.filter((r) => monthOf(r.date) === m);
    const total = inMonth.reduce((s, r) => s - r.amount, 0);
    const discretionary = inMonth.filter((r) => !recurringPayees.has(r.payee || '')).reduce((s, r) => s - r.amount, 0);
    const days = Number(lastDayOfMonth(m).slice(8));
    return { month: m, total, dailyDiscretionary: discretionary / days };
  }).filter((x) => x.total !== 0);
  const rates = monthly.map((x) => x.dailyDiscretionary).sort((a, b) => a - b);
  const avgRate = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0;
  const project = (rate: number) => Math.round(spentSoFar + recurringDue + rate * daysLeft);
  const totals = monthly.map((x) => x.total);
  return {
    month,
    today,
    daysLeft,
    spentSoFar,
    recurringStillDue: recurringDue,
    recurringStillDueItems: stillDue.map((c) => ({ payee: c.payee, amount: c.typicalAmount, expected: c.nextExpected })),
    projected: project(avgRate),
    low: project(rates[0] ?? 0),
    high: project(rates[rates.length - 1] ?? 0),
    pastMonths: monthly.map(({ month: m, total }) => ({ month: m, total })),
    pastAverage: totals.length ? Math.round(totals.reduce((a, b) => a + b, 0) / totals.length) : null,
  };
}

/** Month-end balance per account for the given months, from per-month net amounts. */
export function netWorth(monthlyNet: Array<{ accountId: string; month: string; net: number }>, accounts: Array<{ id: string; name: string; offbudget: boolean; closed?: boolean }>, months: string[]) {
  const byAccount = new Map<string, Map<string, number>>();
  for (const x of monthlyNet) {
    const m = byAccount.get(x.accountId) || new Map<string, number>();
    m.set(x.month, (m.get(x.month) || 0) + x.net);
    byAccount.set(x.accountId, m);
  }
  const rowsOut = accounts.filter((a) => !a.closed).map((a) => {
    const nets = byAccount.get(a.id) || new Map<string, number>();
    const sorted = [...nets.keys()].sort();
    const balances: Record<string, number> = {};
    for (const month of months) balances[month] = sorted.filter((k) => k <= month).reduce((s, k) => s + (nets.get(k) || 0), 0);
    return { account: a.name, offbudget: a.offbudget, balances };
  });
  const sumWhere = (pred: (r: { offbudget: boolean }) => boolean) => Object.fromEntries(months.map((m) => [m, rowsOut.filter(pred).reduce((s, r) => s + r.balances[m], 0)]));
  return {
    months,
    accounts: rowsOut,
    budgetAccounts: sumWhere((r) => !r.offbudget),
    trackingAccounts: sumWhere((r) => r.offbudget),
    total: sumWhere(() => true),
    note: 'Tracking (off-budget) accounts hold what was put in and taken out, not market value.',
  };
}

/** Shared living costs for a month, minus what the partner contributed. */
export function householdSplit(rows: AnalyticsRow[], month: string, sharedCategories: string[], partnerCategory: string) {
  const inMonth = rows.filter((r) => monthOf(r.date) === month);
  const shared = new Set(sharedCategories.map((c) => c.toLowerCase()));
  const byCategory: Record<string, number> = {};
  for (const r of inMonth) {
    if (!isSpending(r) || !r.category || !shared.has(r.category.toLowerCase())) continue;
    byCategory[r.category] = (byCategory[r.category] || 0) - r.amount;
  }
  const sharedTotal = Object.values(byCategory).reduce((s, v) => s + v, 0);
  const partner = inMonth.filter((r) => (r.category || '').toLowerCase() === partnerCategory.toLowerCase()).reduce((s, r) => s + r.amount, 0);
  return {
    month,
    sharedSpending: sharedTotal,
    sharedByCategory: byCategory,
    partnerContributions: partner,
    yourShare: sharedTotal - partner,
    partnerSharePercent: sharedTotal ? Math.round((1000 * partner) / sharedTotal) / 10 : null,
  };
}
