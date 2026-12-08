// Read-only month-end balances for every open account. The calculation lives in
// src/lib/household-analytics.ts (netWorth); this file is the tool surface. One read session loads
// the full transaction history through the snapshot, so there is no nested adapter call.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { monthlyNets, monthsEnding, netWorth, rowsFromSnapshot, todayLocal } from '../lib/household-analytics.js';

const InputSchema = z.object({
  months: z.number().int().min(1).max(60).default(12)
    .describe('Number of month-ends (1 to 60) to show, ending with the current month. Default 12'),
}).strict();

type NetWorthInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_net_worth',
  description: [
    'Month-end balance of every open account over the last N months, with totals for budget accounts, tracking (off-budget) accounts and overall.',
    'Tracking accounts such as a TFSA, FHSA or RRSP hold what was put in and taken out, not market value.',
    'Amounts are integer cents (a credit card is negative while money is owed). Months are YYYY-MM.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: NetWorthInput) => {
    const today = todayLocal();
    const months = monthsEnding(today, input.months);
    // Balances accumulate from the first transaction, so the whole history is read.
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate: '1900-01-01', endDate: today });
    const accounts = snapshot.accounts.map((a) => ({
      id: a.id,
      name: a.name,
      offbudget: a.offbudget === true || a.offbudget === 1,
      closed: a.closed === true || a.closed === 1,
    }));
    return { amountsIn: 'cents', ...netWorth(monthlyNets(rowsFromSnapshot(snapshot)), accounts, months) };
  },
  examples: [
    { description: 'Net worth over the last year', input: { months: 12 } },
  ],
});
