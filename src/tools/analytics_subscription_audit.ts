// Read-only audit of recurring charges. The calculation lives in src/lib/finance-insights.ts
// (subscriptionAudit); this file is the tool surface. One read session loads the snapshot.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { monthsEnding, rowsFromSnapshot, todayLocal } from '../lib/household-analytics.js';
import { subscriptionAudit } from '../lib/finance-insights.js';

const InputSchema = z.object({}).strict();

export default createTool({
  name: 'actual_analytics_subscription_audit',
  description: [
    'Recurring charges found in the last two years of spending (a charge repeating at a steady interval with a similar amount, or tagged #subscription), most expensive first.',
    'Each has its cadence, typical amount and monthly cost, first and last charge, and flags: new (first seen within 90 days), price_changed (the last charge differs from the earlier ones by more than 5 percent) and possibly_stopped (the next charge is overdue).',
    'Returns the total monthly cost of the ones still active. Amounts are integer cents.',
  ].join(' '),
  schema: InputSchema,
  handler: async () => {
    const today = todayLocal();
    const startDate = `${monthsEnding(today, 24)[0]}-01`;
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate, endDate: today });
    return subscriptionAudit(rowsFromSnapshot(snapshot), today);
  },
  examples: [
    { description: 'Audit subscriptions', input: {} },
  ],
});
