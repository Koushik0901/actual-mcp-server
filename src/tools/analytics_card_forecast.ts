// Read-only month-end forecast for one account (typically a credit card). The calculation lives in
// src/lib/household-analytics.ts (forecastAccount); this file is the tool surface plus the #388
// filter-id resolution. One read session loads the snapshot, so there is no nested adapter call.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { forecastAccount, monthsEnding, rowsFromSnapshot, todayLocal } from '../lib/household-analytics.js';

// Bare-string id (#388): a NAME resolves via adapter.resolveFilterId rather than being rejected.
const InputSchema = z.object({
  accountId: z.string().min(1).describe('Account id of the card or account to forecast, from actual_accounts_list; a name is refused with the id it matches'),
  historyMonths: z.number().int().min(1).max(24).default(6)
    .describe('Past months (1 to 24) that set typical spending. Default 6'),
}).strict();

type CardForecastInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_card_forecast',
  description: [
    "Forecast this month's charges on one account, typically a credit card: spent so far, recurring charges still due this month, and typical non-recurring daily spending for the days left.",
    'Returns projected with a low to high range from the past months, and the past months\' totals for comparison.',
    'Use it for "what will my card bill be this month". Spending amounts are positive integer cents; dates are YYYY-MM-DD.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: CardForecastInput) => {
    const today = todayLocal();
    // Recurring detection needs a year of history; the forecast window uses historyMonths.
    const span = Math.max(input.historyMonths + 1, 13);
    const startDate = `${monthsEnding(today, span)[0]}-01`;
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate, endDate: today });
    const accountId = await adapter.resolveFilterId('account', input.accountId, { verifyExists: true, rows: snapshot.accounts });
    const account = snapshot.accounts.find((a) => a.id === accountId);
    return {
      amountsIn: 'cents',
      account: account?.name ?? accountId,
      ...forecastAccount(rowsFromSnapshot(snapshot), accountId, today, input.historyMonths),
    };
  },
  examples: [
    { description: 'Forecast a credit card for this month', input: { accountId: '<account-uuid>', historyMonths: 6 } },
  ],
});
