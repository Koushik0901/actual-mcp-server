import { z } from 'zod';
import type { CompactActionRow, CompactToolSpec } from '../types.js';

/**
 * analyze_household: the compact front for the three read-only household analytics operations.
 * Selector `mode` is required. Every mode is read-only. Nothing here imports the adapter: the
 * dispatcher reaches Actual only through callOperation (#671).
 *
 * Mapping: card_forecast -> actual_analytics_card_forecast, net_worth -> actual_analytics_net_worth,
 * household_split -> actual_analytics_household_split.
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
  summary: 'Forecast a credit card bill, show month-end net worth and split shared household costs with a partner.',
  examplePrompt: 'What will my credit card bill be this month?',
  description:
    'Household analytics, computed on the server; pick one `mode`. For plain spending totals use summarize_transactions; for ids use list_entities.\n' +
    'A parameter the chosen `mode` does not take is refused by name. Amounts are integer cents; months YYYY-MM.\n' +
    'card_forecast: requires account_id (a card or any account); optional history_months. Projects this month\'s charges: spent so far, recurring charges still due, typical daily spending for the days left, with a low to high range and past months for comparison.\n' +
    'net_worth: optional months. Month-end balance of every open account, with budget, tracking (off-budget) and overall totals; tracking accounts hold what was put in, not market value.\n' +
    'household_split: optional month, shared_categories, partner_category (category names, case-insensitive). Shared costs for the month, the partner\'s contributions and your share after them.\n' +
    'Returns { amountsIn: "cents", ... }: projected, low, high, spentSoFar for card_forecast; accounts with balances by month and totals for net_worth; sharedSpending, partnerContributions, yourShare for household_split.',
  selector: 'mode',
  actions: new Map<string, CompactActionRow>([
    ['card_forecast', row('actual_analytics_card_forecast', { account_id: accountId, history_months: historyMonths }, 'card_forecast', ['account_id'], true)],
    ['net_worth', row('actual_analytics_net_worth', { months }, 'net_worth')],
    ['household_split', row('actual_analytics_household_split', { month, shared_categories: sharedCategories, partner_category: partnerCategory }, 'household_split')],
  ]),
};
