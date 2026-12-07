import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import { spendingTrend, monthsEnding, lastDayOfMonth } from '../lib/analytics.js';
import { loadAnalyticsRows, todayLocal } from '../lib/analyticsData.js';

export default createTool({
  name: 'actual_analytics_spending_trend',
  description:
    'Monthly spending trend over the last N months, grouped by category, category group, payee or account. ' +
    'Spending excludes income and transfers between your own budget accounts; refunds reduce it. ' +
    'Returns the top groups with a total, average per month and per-month amounts, the rest folded into "Other". ' +
    'Amounts are positive integer cents of spending (e.g. 12345 = $123.45). Use it for questions like ' +
    '"where does my money go" or "is dining going up".',
  schema: z.object({
    months: z.number().int().min(1).max(36).optional().default(6).describe('Number of months ending with the current month (default 6)'),
    groupBy: z.enum(['category', 'group', 'payee', 'account']).optional().default('category').describe('How to group spending (default category)'),
    top: z.number().int().min(1).max(50).optional().default(10).describe('Groups to list before folding the rest into "Other" (default 10)'),
    category: z.string().optional().describe('Optional: only this category name'),
    payee: z.string().optional().describe('Optional: only payees whose name contains this text'),
    account: z.string().optional().describe('Optional: only this account (id or name)'),
  }),
  handler: async (input) => {
    const today = todayLocal();
    const months = monthsEnding(today, input.months);
    let rows = await loadAnalyticsRows(`${months[0]}-01`, lastDayOfMonth(months[months.length - 1]));
    if (input.category) rows = rows.filter((r) => (r.category || '').toLowerCase() === input.category!.toLowerCase());
    if (input.payee) rows = rows.filter((r) => (r.payee || '').toLowerCase().includes(input.payee!.toLowerCase()));
    if (input.account) rows = rows.filter((r) => r.accountId === input.account || r.accountName.toLowerCase() === input.account!.toLowerCase());
    return { amountsIn: 'cents', groupBy: input.groupBy, ...spendingTrend(rows, months, input.groupBy, input.top) };
  },
  examples: [
    { description: 'Spending by category, last 6 months', input: { months: 6, groupBy: 'category', top: 10 } },
    { description: 'Dining trend over a year', input: { months: 12, groupBy: 'category', top: 10, category: 'Dining' } },
  ],
});
