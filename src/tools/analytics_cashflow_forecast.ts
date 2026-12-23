// Read-only forecast of the budget accounts' balance at the end of this month. The calculation lives
// in src/lib/finance-insights.ts (cashflowForecast); this file is the tool surface. One read session
// loads the snapshot.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { rowsFromSnapshot, todayLocal } from '../lib/household-analytics.js';
import { cashflowForecast } from '../lib/finance-insights.js';

const InputSchema = z.object({
  historyMonths: z.number().int().min(1).max(24).default(3)
    .describe('Past months (1 to 24) that set typical everyday spending. Default 3'),
}).strict();

type CashflowInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_cashflow_forecast',
  description: [
    'Where the budget accounts are likely to stand at the end of this month: the balance today, plus recurring income still expected, minus recurring charges still due, minus a typical amount of everyday spending for the days left.',
    'Recurring items are detected from past transactions (not read from Actual schedules). Credit card balances count as money owed. Amounts are integer cents.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: CashflowInput) => {
    const today = todayLocal();
    // The balance needs every transaction ever, and recurring detection a year of them: one read of the full history.
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate: '1900-01-01', endDate: today });
    return cashflowForecast(rowsFromSnapshot(snapshot), today, input.historyMonths);
  },
  examples: [
    { description: 'Month-end projection', input: { historyMonths: 3 } },
  ],
});
