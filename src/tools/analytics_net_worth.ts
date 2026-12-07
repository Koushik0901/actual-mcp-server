import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { netWorth, monthsEnding, monthOf } from '../lib/analytics.js';
import { loadAnalyticsRows, todayLocal } from '../lib/analyticsData.js';

export default createTool({
  name: 'actual_analytics_net_worth',
  description:
    'Month-end balance of every open account over the last N months, with totals for budget accounts, tracking ' +
    '(off-budget) accounts and overall. Tracking accounts such as TFSA, FHSA or RRSP hold what was put in and taken ' +
    'out, not market value. Amounts are integer cents (credit cards are negative while money is owed).',
  schema: z.object({
    months: z.number().int().min(1).max(60).optional().default(12).describe('Number of month-ends to show (default 12)'),
  }),
  handler: async (input) => {
    const today = todayLocal();
    const months = monthsEnding(today, input.months);
    const rows = await loadAnalyticsRows('1900-01-01', today);
    const nets = new Map<string, { accountId: string; month: string; net: number }>();
    for (const r of rows) {
      const k = `${r.accountId}|${monthOf(r.date)}`;
      const cur = nets.get(k) || { accountId: r.accountId, month: monthOf(r.date), net: 0 };
      cur.net += r.amount;
      nets.set(k, cur);
    }
    const accounts = (await adapter.getAccounts()) as Array<{ id: string; name: string; offbudget?: boolean; closed?: boolean }>;
    return { amountsIn: 'cents', ...netWorth([...nets.values()], accounts.map((a) => ({ id: a.id, name: a.name, offbudget: Boolean(a.offbudget), closed: a.closed })), months) };
  },
  examples: [{ description: 'Net worth over the last year', input: { months: 12 } }],
});
