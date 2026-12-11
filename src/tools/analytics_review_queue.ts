// Read-only list of the transactions still tagged #review, grouped by payee. The calculation lives
// in src/lib/finance-insights.ts (reviewQueue); this file is the tool surface. One read session
// loads the snapshot, so there is no nested adapter call.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { rowsFromSnapshot, todayLocal } from '../lib/household-analytics.js';
import { reviewQueue } from '../lib/finance-insights.js';

const InputSchema = z.object({
  maxGroups: z.number().int().min(1).max(200).default(30)
    .describe('Most payee groups to return, biggest first (1 to 200). Default 30'),
  maxIdsPerGroup: z.number().int().min(1).max(50).default(25)
    .describe('Most transaction ids to list per group, newest first (1 to 50). Default 25'),
}).strict();

type ReviewQueueInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_review_queue',
  description: [
    'Transactions still tagged #review, grouped by payee (one payee per merchant), biggest groups first.',
    'Each group lists how many, the total and range of amounts, the dates, the categories now on them, the importer\'s suggestion text (from "#review (or Shopping?)") and the transaction ids.',
    'One decision per group clears many transactions: propose a category per group, and apply it with actual_transactions_update_batch only after the user agrees.',
    'Amounts are integer cents (negative is money out); dates are YYYY-MM-DD.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: ReviewQueueInput) => {
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate: '1900-01-01', endDate: todayLocal() });
    return reviewQueue(rowsFromSnapshot(snapshot), { maxGroups: input.maxGroups, maxIds: input.maxIdsPerGroup });
  },
  examples: [
    { description: 'The 10 biggest groups waiting for review', input: { maxGroups: 10, maxIdsPerGroup: 25 } },
  ],
});
