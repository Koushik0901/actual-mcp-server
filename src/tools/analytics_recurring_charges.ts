import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import { detectRecurring, monthsEnding } from '../lib/analytics.js';
import { loadAnalyticsRows, todayLocal } from '../lib/analyticsData.js';

export default createTool({
  name: 'actual_analytics_recurring_charges',
  description:
    'Find recurring charges and subscriptions: payees charged at a steady interval (weekly, biweekly, monthly, yearly) ' +
    'with a similar amount, plus anything tagged #subscription. Returns cadence, typical amount, monthly cost, ' +
    'last charge, next expected date and whether it still looks active, sorted by monthly cost. ' +
    'Amounts are positive integer cents. Use it for "what subscriptions am I paying for".',
  schema: z.object({
    months: z.number().int().min(3).max(36).optional().default(12).describe('Months of history to scan (default 12)'),
    minOccurrences: z.number().int().min(2).max(12).optional().default(3).describe('Charges needed before something counts as recurring (default 3)'),
    activeOnly: z.boolean().optional().default(true).describe('Only charges that still look active (default true)'),
  }),
  handler: async (input) => {
    const today = todayLocal();
    const rows = await loadAnalyticsRows(`${monthsEnding(today, input.months)[0]}-01`, today);
    const all = detectRecurring(rows, today, input.minOccurrences);
    const charges = input.activeOnly ? all.filter((c) => c.active) : all;
    return {
      amountsIn: 'cents',
      count: charges.length,
      totalMonthlyCost: charges.reduce((s, c) => s + c.monthlyCost, 0),
      charges,
    };
  },
  examples: [{ description: 'Active subscriptions over the last year', input: { months: 12, minOccurrences: 3, activeOnly: true } }],
});
