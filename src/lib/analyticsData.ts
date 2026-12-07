/**
 * Data loading for the actual_analytics_* tools: one ActualQL query per call,
 * flattened into AnalyticsRow objects for the pure functions in analytics.ts.
 */
import adapter from './actual-adapter.js';
import type { AnalyticsRow } from './analytics.js';

interface RawRow {
  id?: string;
  date: string;
  amount: number;
  account: string;
  'account.name'?: string;
  'account.offbudget'?: boolean | number;
  'payee.name'?: string | null;
  'category.name'?: string | null;
  'category.is_income'?: boolean | number | null;
  'category.group.name'?: string | null;
  notes?: string | null;
  transfer_id?: string | null;
}

export function toAnalyticsRow(r: RawRow): AnalyticsRow {
  return {
    id: r.id,
    date: r.date,
    amount: r.amount,
    accountId: r.account,
    accountName: r['account.name'] || r.account,
    offbudget: Boolean(r['account.offbudget']),
    payee: r['payee.name'] ?? null,
    category: r['category.name'] ?? null,
    categoryGroup: r['category.group.name'] ?? null,
    isIncome: Boolean(r['category.is_income']),
    isTransfer: Boolean(r.transfer_id),
    notes: r.notes ?? null,
  };
}

/** All transactions between two dates (inclusive), across every account. */
export async function loadAnalyticsRows(startDate: string, endDate: string): Promise<AnalyticsRow[]> {
  const api = await import('@actual-app/api');
  const q = (api as unknown as { q: (table: string) => any }).q;
  const query = q('transactions')
    .filter({ $and: [{ date: { $gte: startDate } }, { date: { $lte: endDate } }] })
    .select(['id', 'date', 'amount', 'account', 'account.name', 'account.offbudget', 'payee.name', 'category.name', 'category.is_income', 'category.group.name', 'notes', 'transfer_id']);
  const raw = await adapter.runQuery(query);
  const data = (Array.isArray(raw) ? raw : (raw as { data?: unknown })?.data) as RawRow[] | undefined;
  // Skip anything that is not a dated transaction row.
  return Array.isArray(data) ? data.filter((r) => r && typeof r.date === 'string').map(toAnalyticsRow) : [];
}

/** Find an account by id or by name (case-insensitive). Throws with the valid names when not found. */
export async function resolveAccount(idOrName: string): Promise<{ id: string; name: string; offbudget: boolean }> {
  const accounts = (await adapter.getAccounts()) as Array<{ id: string; name: string; offbudget?: boolean; closed?: boolean }>;
  const hit = accounts.find((a) => a.id === idOrName) || accounts.find((a) => a.name.toLowerCase() === idOrName.toLowerCase());
  if (!hit) {
    const names = accounts.filter((a) => !a.closed).map((a) => a.name).join(', ');
    throw new Error(`Account "${idOrName}" not found. Available accounts: ${names}`);
  }
  return { id: hit.id, name: hit.name, offbudget: Boolean(hit.offbudget) };
}

export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
