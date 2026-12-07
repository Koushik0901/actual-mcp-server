import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import { comparePeriods, shiftMonth, monthOf, lastDayOfMonth } from '../lib/analytics.js';
import { loadAnalyticsRows, todayLocal } from '../lib/analyticsData.js';

const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const Period = z.object({ startDate: DateStr, endDate: DateStr });

export default createTool({
  name: 'actual_analytics_compare_periods',
  description:
    'Compare spending between two periods (default: the month before last vs last month), grouped by category, ' +
    'category group, payee or account. Returns both totals, the overall change, and the groups that changed most. ' +
    'Amounts are positive integer cents of spending. Use it for "what changed since last month".',
  schema: z.object({
    periodA: Period.optional().describe('Earlier period {startDate, endDate}; default the month before last'),
    periodB: Period.optional().describe('Later period {startDate, endDate}; default last month'),
    groupBy: z.enum(['category', 'group', 'payee', 'account']).optional().default('category').describe('How to group spending (default category)'),
    top: z.number().int().min(1).max(50).optional().default(15).describe('How many of the biggest changes to list (default 15)'),
  }),
  handler: async (input) => {
    const last = shiftMonth(monthOf(todayLocal()), -1);
    const before = shiftMonth(last, -1);
    const a = input.periodA ?? { startDate: `${before}-01`, endDate: lastDayOfMonth(before) };
    const b = input.periodB ?? { startDate: `${last}-01`, endDate: lastDayOfMonth(last) };
    const start = a.startDate < b.startDate ? a.startDate : b.startDate;
    const end = a.endDate > b.endDate ? a.endDate : b.endDate;
    const rows = await loadAnalyticsRows(start, end);
    return { amountsIn: 'cents', groupBy: input.groupBy, ...comparePeriods(rows, a, b, input.groupBy, input.top) };
  },
  examples: [
    { description: 'Last month vs the month before, by category', input: { groupBy: 'category', top: 15 } },
    { description: 'Two custom periods by payee', input: { periodA: { startDate: '2026-09-01', endDate: '2026-09-30' }, periodB: { startDate: '2026-10-01', endDate: '2026-10-31' }, groupBy: 'payee', top: 15 } },
  ],
});
