// Read-only spending comparison by category. The calculation lives in src/lib/finance-insights.ts
// (comparePeriods); this file is the tool surface. One read session loads the snapshot.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { monthsEnding, rowsFromSnapshot, shiftMonth, todayLocal } from '../lib/household-analytics.js';
import { comparePeriods } from '../lib/finance-insights.js';

const InputSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').optional()
    .describe('Month to examine as YYYY-MM. Default: last month'),
  against: z.enum(['previous_month', 'average_3']).default('previous_month')
    .describe('Baseline: the month before (previous_month) or the average of the three months before (average_3). Default previous_month'),
  limit: z.number().int().min(1).max(100).default(20)
    .describe('Most categories to list, by size of change (1 to 100). Default 20'),
}).strict();

type ComparePeriodsInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_compare_periods',
  description: [
    'Compare spending by category in one month with the month before it, or with the average of the three months before it.',
    'Returns totals and, per category, this month, the baseline, the change and the change in percent; a positive change means more spending.',
    'Spending is money out of budget accounts, net of refunds, excluding income and transfers. Amounts are integer cents.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: ComparePeriodsInput) => {
    const today = todayLocal();
    const month = input.month ?? shiftMonth(monthsEnding(today, 1)[0] as string, -1);
    const startDate = `${shiftMonth(month, -3)}-01`;
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate, endDate: today });
    return comparePeriods(rowsFromSnapshot(snapshot), month, input.against, input.limit);
  },
  examples: [
    { description: 'Last month against the month before', input: { against: 'previous_month', limit: 20 } },
    { description: 'November against the average of August to October', input: { month: '2026-11', against: 'average_3', limit: 20 } },
  ],
});
