// Household analytics: three deterministic, read-only calculations over transaction rows.
//
//   forecastAccount  projected month-end charges on one account (typically a credit card)
//   netWorth         month-end balance per account, with budget, tracking and overall totals
//   householdSplit   shared living costs for a month, net of a partner's contributions
//
// PURE by design, like financial-analysis.ts: no api session and no module state. A tool loads
// one FinancialAnalysisSnapshot through adapter.getFinancialAnalysisSnapshot, flattens it with
// rowsFromSnapshot, and hands the rows in, so every calculation is unit-testable with plain data.
//
// Ported from a fork's analytics module (forecastAccount, netWorth, householdSplit and the
// helpers they need). All amounts are integer cents (negative is money out).

import type { AnalysisTransaction, FinancialAnalysisSnapshot } from './financial-analysis.js';
import { postingRows } from './financial-analysis.js';

/** One posted transaction, flattened with the names the calculations need. */
export interface AnalyticsRow {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number; // cents
  accountId: string;
  accountName: string;
  offbudget: boolean;
  payee: string | null;
  category: string | null;
  isIncome: boolean;
  isTransfer: boolean;
  notes: string | null;
}

export interface AnalyticsAccount {
  id: string;
  name: string;
  offbudget: boolean;
  closed?: boolean;
}

const DAY = 86400000;

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(d).padStart(2, '0')}`;
}

/** The `count` months ending with the month of `today`, oldest first. */
export function monthsEnding(today: string, count: number): string[] {
  const [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Today as YYYY-MM-DD in the server's local time zone. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const truthy = (v: unknown): boolean => v === true || v === 1;

/**
 * Flatten a snapshot into rows. A split contributes its children and never its parent
 * (postingRows), so a split is counted once and each child keeps its own category.
 */
export function rowsFromSnapshot(snapshot: FinancialAnalysisSnapshot): AnalyticsRow[] {
  const accounts = new Map(snapshot.accounts.map((a) => [a.id, a]));
  const categories = new Map(snapshot.categories.map((c) => [c.id, c]));
  const payees = new Map(snapshot.payees.map((p) => [p.id, p]));
  const rows: AnalyticsRow[] = [];
  for (const t of postingRows(snapshot.transactions) as Array<AnalysisTransaction & { notes?: string | null }>) {
    if (typeof t.date !== 'string' || typeof t.amount !== 'number') continue;
    const account = accounts.get(t.account);
    const category = t.category ? categories.get(t.category) : undefined;
    rows.push({
      id: t.id,
      date: t.date,
      amount: t.amount,
      accountId: t.account,
      accountName: account?.name ?? t.account,
      offbudget: truthy(account?.offbudget),
      payee: (t.payee ? payees.get(t.payee)?.name : undefined) ?? null,
      category: category?.name ?? null,
      isIncome: truthy(category?.is_income),
      isTransfer: t.transfer_id != null,
      notes: t.notes ?? null,
    });
  }
  return rows;
}

/**
 * Spending: money out of an on-budget account that is not income and not a transfer between two
 * of your own budget accounts. Refunds (positive amounts in an expense category) count against
 * spending.
 */
export function isSpending(r: AnalyticsRow): boolean {
  if (r.offbudget || r.isIncome) return false;
  if (r.isTransfer && !r.category) return false;
  if (!r.category && r.amount >= 0) return false;
  return true;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
}

export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

export interface RecurringCharge {
  payee: string;
  cadence: 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'irregular';
  typicalAmount: number;
  nextExpected: string | null;
  active: boolean;
}

/**
 * Charges that repeat at a steady interval with a similar amount, plus anything tagged
 * #subscription. Needs `minOccurrences` charges in distinct months (or weeks for weekly cadence).
 * `direction` 'out' (default) looks at spending, 'in' at money arriving in on-budget accounts
 * (a salary); amounts in the result are positive either way.
 */
export function detectRecurring(rows: AnalyticsRow[], today: string, minOccurrences = 3, direction: 'out' | 'in' = 'out'): RecurringCharge[] {
  const byPayee = new Map<string, AnalyticsRow[]>();
  for (const r of rows) {
    if (!r.payee) continue;
    if (direction === 'out' ? !isSpending(r) || r.amount >= 0 : r.offbudget || r.isTransfer || r.amount <= 0) continue;
    byPayee.set(r.payee, [...(byPayee.get(r.payee) || []), r]);
  }
  const out: Array<RecurringCharge & { monthlyCost: number }> = [];
  for (const [payee, list] of byPayee) {
    list.sort((x, y) => x.date.localeCompare(y.date));
    const tagged = list.some((r) => /#subscription\b/.test(r.notes || ''));
    if (list.length < minOccurrences && !tagged) continue;
    const amounts = list.map((r) => Math.abs(r.amount));
    const typical = median(amounts);
    const steady = amounts.filter((a) => Math.abs(a - typical) <= Math.max(0.35 * typical, 100)).length / amounts.length >= 0.7;
    const gaps = list.slice(1).map((r, i) => daysBetween((list[i] as AnalyticsRow).date, r.date)).filter((g) => g > 0);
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
    const last = list[list.length - 1] as AnalyticsRow;
    const next = gap > 0 ? new Date(Date.parse(last.date) + gap * DAY).toISOString().slice(0, 10) : null;
    out.push({
      payee,
      cadence,
      typicalAmount: typical,
      monthlyCost: Math.round(typical * perMonth),
      nextExpected: next,
      // A tagged charge seen once has no interval yet: treat it as active for 45 days after the charge.
      active: next ? daysBetween(today, next) >= -Math.max(gap * 0.5, 10) : daysBetween(last.date, today) <= 45,
    });
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.monthlyCost - a.monthlyCost);
}

/**
 * Forecast this month's charges on one account (typically a credit card).
 *   projected = spent so far + recurring charges still due this month
 *             + typical non-recurring daily spending times days left
 * The range uses the lowest and highest non-recurring daily rate of the past months.
 */
export function forecastAccount(rows: AnalyticsRow[], accountId: string, today: string, historyMonths = 6) {
  const month = monthOf(today);
  const end = lastDayOfMonth(month);
  const daysLeft = Math.max(0, daysBetween(today, end));
  const accountRows = rows.filter((r) => r.accountId === accountId);
  const charges = accountRows.filter(isSpending);
  const spentSoFar = charges.filter((r) => monthOf(r.date) === month && r.date <= today).reduce((s, r) => s - r.amount, 0);
  const recurring = detectRecurring(accountRows, today).filter((c) => c.active && c.cadence !== 'irregular');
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
  const project = (rate: number): number => Math.round(spentSoFar + recurringDue + rate * daysLeft);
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

/** Per account per month net amounts of every row, the input of netWorth. */
export function monthlyNets(rows: AnalyticsRow[]): Array<{ accountId: string; month: string; net: number }> {
  const nets = new Map<string, { accountId: string; month: string; net: number }>();
  for (const r of rows) {
    const k = `${r.accountId}|${monthOf(r.date)}`;
    const cur = nets.get(k) || { accountId: r.accountId, month: monthOf(r.date), net: 0 };
    cur.net += r.amount;
    nets.set(k, cur);
  }
  return [...nets.values()];
}

/** Month-end balance per account for the given months, from per-month net amounts. */
export function netWorth(monthlyNet: Array<{ accountId: string; month: string; net: number }>, accounts: AnalyticsAccount[], months: string[]) {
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
  const sumWhere = (pred: (r: { offbudget: boolean }) => boolean): Record<string, number> =>
    Object.fromEntries(months.map((m) => [m, rowsOut.filter(pred).reduce((s, r) => s + (r.balances[m] as number), 0)]));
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
