import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import { forecastAccount, monthsEnding } from '../lib/analytics.js';
import { loadAnalyticsRows, resolveAccount, todayLocal } from '../lib/analyticsData.js';

export default createTool({
  name: 'actual_analytics_card_forecast',
  description:
    'Forecast this month\'s charges on one account, typically a credit card: spent so far, recurring charges still ' +
    'due this month, and typical non-recurring daily spending for the days left, with a low to high range from past ' +
    'months. Also returns the past months\' totals for comparison. Amounts are positive integer cents of spending. ' +
    'Use it for "what will my Amex bill be".',
  schema: z.object({
    account: z.string().min(1).describe('Account id or name, e.g. "Amex Card"'),
    historyMonths: z.number().int().min(1).max(24).optional().default(6).describe('Past months used for typical spending (default 6)'),
  }),
  handler: async (input) => {
    const acc = await resolveAccount(input.account);
    const today = todayLocal();
    // Recurring detection needs a year of history; the forecast window uses historyMonths.
    const span = Math.max(input.historyMonths + 1, 13);
    const rows = await loadAnalyticsRows(`${monthsEnding(today, span)[0]}-01`, today);
    return { amountsIn: 'cents', account: acc.name, ...forecastAccount(rows, acc.id, today, input.historyMonths) };
  },
  examples: [{ description: 'Forecast the Amex card this month', input: { account: 'Amex Card', historyMonths: 6 } }],
});
