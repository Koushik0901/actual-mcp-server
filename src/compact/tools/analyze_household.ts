import { z } from 'zod';
import type { CompactActionRow, CompactToolSpec } from '../types.js';

/**
 * analyze_household: the compact front for the read-only household analytics operations.
 * Selector `mode` is required. Every mode is read-only. Nothing here imports the adapter: the
 * dispatcher reaches Actual only through callOperation (#671).
 *
 * Mapping: card_forecast -> actual_analytics_card_forecast, net_worth -> actual_analytics_net_worth,
 * household_split -> actual_analytics_household_split, review_queue -> actual_analytics_review_queue,
 * compare_periods -> actual_analytics_compare_periods, cashflow_forecast -> actual_analytics_cashflow_forecast,
 * subscription_audit -> actual_analytics_subscription_audit, reconcile -> actual_analytics_reconcile.
 *
 * Each schema is built once and shared by every mode that uses it. Requiredness is enforced by
 * `guard`, with the same "required for mode: X" wording the dispatcher uses. No schema carries a
 * default: legacy defaults are applied by the legacy tool.
 */

const accountId = z.string().min(1).describe('Account id from list_entities.').optional();
const historyMonths = z.number().int().min(1).max(24).describe('Past months that set typical spending (default 6).').optional();
const months = z.number().int().min(1).max(60).describe('Month-ends to show, ending with this month (default 12).').optional();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').describe('Month as YYYY-MM (default last month).').optional();
const sharedCategories = z.array(z.string().min(1)).min(1).max(100).describe('Category names counted as shared costs (default Rent, Utilities, Groceries).').optional();
const partnerCategory = z.string().min(1).describe('Category name holding the partner contributions (default Partner Contributions).').optional();

const maxGroups = z.number().int().min(1).max(200).describe('Most payee groups to return (default 30).').optional();
const maxIdsPerGroup = z.number().int().min(1).max(50).describe('Most transaction ids per group (default 25).').optional();
const against = z.enum(['previous_month', 'average_3']).describe('Baseline: previous_month (default) or average_3.').optional();
const limit = z.number().int().min(1).max(100).describe('Most categories to list (default 20).').optional();
const asOf = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use YYYY-MM-DD').describe('Statement closing date, YYYY-MM-DD.').optional();
const statementBalance = z.number().int().describe('Statement closing balance in integer cents (a card balance owed is negative).').optional();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cross-field rules the shared optional schemas cannot express. */
const guard = <T extends z.ZodObject>(fields: T, mode: string, required: readonly string[], uuidAccount = false): T =>
  fields.superRefine((value, ctx) => {
    const v = value as Record<string, unknown>;
    const add = (key: string, message: string): void => { ctx.addIssue({ code: 'custom', path: [key], message }); };
    for (const key of required) if (v[key] === undefined) add(key, `required for mode: ${mode}`);
    if (uuidAccount && typeof v.account_id === 'string' && !UUID.test(v.account_id)) {
      add('account_id', 'must be an account id (a UUID) from list_entities with type account, not a name');
    }
  }) as T;

/** Compact snake_case key to the legacy camelCase key. */
const camel = (keys: readonly string[]): Record<string, string> =>
  Object.fromEntries(keys.map((k) => [k, k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())]));

const row = (legacy: string, shape: Record<string, z.ZodType>, mode: string, required: readonly string[] = [], uuidAccount = false): CompactActionRow => ({
  legacy,
  fields: guard(z.object(shape), mode, required, uuidAccount),
  rename: camel(Object.keys(shape)),
});

export const analyzeHousehold: CompactToolSpec = {
  name: 'analyze_household',
  domain: 'Reports',
  summary: 'Forecast a credit card bill or month-end cash, show net worth, split shared costs, list transactions to review, compare months, audit subscriptions and reconcile a statement.',
  examplePrompt: 'What will my credit card bill be this month?',
  description:
    'Household analytics, computed on the server; pick one `mode`. For plain spending totals use summarize_transactions; for ids use list_entities.\n' +
    'A parameter the chosen `mode` does not take is refused by name. Amounts are integer cents; months YYYY-MM.\n' +
    'card_forecast: requires account_id (a card or any account); optional history_months. Projects this month\'s charges: spent so far, recurring charges still due, typical daily spending for the days left, with a low to high range and past months for comparison.\n' +
    'net_worth: optional months. Month-end balance of every open account, with budget, tracking (off-budget) and overall totals; tracking accounts hold what was put in, not market value.\n' +
    'household_split: optional month, shared_categories, partner_category (category names, case-insensitive). Shared costs for the month, the partner\'s contributions and your share after them.\n' +
    'review_queue: optional max_groups, max_ids_per_group. Transactions tagged #review grouped by payee with counts, amounts, suggestion text and ids.\n' +
    'compare_periods: optional month, against, limit. Spending by category against the month before or the average of three.\n' +
    'cashflow_forecast: optional history_months. Budget balance today and projected at month end from recurring income and charges.\n' +
    'subscription_audit: no parameters. Recurring charges flagged new, price_changed or possibly_stopped.\n' +
    'reconcile: requires account_id, as_of, statement_balance. Actual balance against a statement, with hints when they differ.\n' +
    'Returns { amountsIn: "cents", ... } with the figures of the chosen mode.',
  selector: 'mode',
  actions: new Map<string, CompactActionRow>([
    ['card_forecast', row('actual_analytics_card_forecast', { account_id: accountId, history_months: historyMonths }, 'card_forecast', ['account_id'], true)],
    ['net_worth', row('actual_analytics_net_worth', { months }, 'net_worth')],
    ['household_split', row('actual_analytics_household_split', { month, shared_categories: sharedCategories, partner_category: partnerCategory }, 'household_split')],
    ['review_queue', row('actual_analytics_review_queue', { max_groups: maxGroups, max_ids_per_group: maxIdsPerGroup }, 'review_queue')],
    ['compare_periods', row('actual_analytics_compare_periods', { month, against, limit }, 'compare_periods')],
    ['cashflow_forecast', row('actual_analytics_cashflow_forecast', { history_months: historyMonths }, 'cashflow_forecast')],
    ['subscription_audit', row('actual_analytics_subscription_audit', {}, 'subscription_audit')],
    ['reconcile', row('actual_analytics_reconcile', { account_id: accountId, as_of: asOf, statement_balance: statementBalance }, 'reconcile', ['account_id', 'as_of', 'statement_balance'], true)],
  ]),
};
