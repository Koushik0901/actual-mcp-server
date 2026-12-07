import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import { householdSplit, monthOf, shiftMonth, lastDayOfMonth } from '../lib/analytics.js';
import { loadAnalyticsRows, todayLocal } from '../lib/analyticsData.js';

export default createTool({
  name: 'actual_analytics_household_split',
  description:
    'Shared living costs for a month (default last month): spending in the shared categories, what a partner ' +
    'contributed (an income category, default "Partner Contributions"), and your own share after their contribution. ' +
    'Amounts are positive integer cents.',
  schema: z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM').optional().describe('Month as YYYY-MM (default last month)'),
    sharedCategories: z.array(z.string().min(1)).min(1).optional().default(['Rent', 'Utilities', 'Groceries']).describe('Category names that count as shared costs'),
    partnerCategory: z.string().min(1).optional().default('Partner Contributions').describe('Income category that holds the partner\'s contributions'),
  }),
  handler: async (input) => {
    const month = input.month ?? shiftMonth(monthOf(todayLocal()), -1);
    const rows = await loadAnalyticsRows(`${month}-01`, lastDayOfMonth(month));
    return { amountsIn: 'cents', ...householdSplit(rows, month, input.sharedCategories, input.partnerCategory) };
  },
  examples: [{ description: 'Shared costs last month', input: { sharedCategories: ['Rent', 'Utilities', 'Groceries'], partnerCategory: 'Partner Contributions' } }],
});
