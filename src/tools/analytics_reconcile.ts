// Read-only comparison of an account's balance in Actual with a statement's closing balance. The
// calculation lives in src/lib/finance-insights.ts (reconcileStatement); this file is the tool
// surface plus the #388 account id resolution. One read session loads the snapshot.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { rowsFromSnapshot } from '../lib/household-analytics.js';
import { reconcileStatement } from '../lib/finance-insights.js';

const InputSchema = z.object({
  accountId: z.string().min(1).describe('Account id from actual_accounts_list; a name is refused with the id it matches'),
  asOf: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use YYYY-MM-DD').describe('Statement closing date, YYYY-MM-DD'),
  statementBalance: z.number().int().describe('Closing balance on the statement in integer cents (a card balance owed is negative)'),
}).strict();

type ReconcileInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_reconcile',
  description: [
    "Compare an account's balance in Actual on a date with the closing balance on its statement.",
    'Returns Actual\'s balance, the difference (statement minus Actual) and, when they differ, hints: a row equal to the difference, possible duplicates near the date, and the size of a missing transaction.',
    'Amounts are integer cents; a credit card balance owed is negative.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: ReconcileInput) => {
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate: '1900-01-01', endDate: input.asOf });
    const accountId = await adapter.resolveFilterId('account', input.accountId, { verifyExists: true, rows: snapshot.accounts });
    const account = snapshot.accounts.find((a) => a.id === accountId);
    return { account: account?.name ?? accountId, ...reconcileStatement(rowsFromSnapshot(snapshot), accountId, input.asOf, input.statementBalance) };
  },
  examples: [
    { description: 'Check a card against its November statement', input: { accountId: '<account-uuid>', asOf: '2026-11-30', statementBalance: -123456 } },
  ],
});
