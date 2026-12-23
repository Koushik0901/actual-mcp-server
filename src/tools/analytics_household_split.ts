// Read-only shared-cost split for a month. The calculation lives in src/lib/household-analytics.ts
// (householdSplit); this file is the tool surface. One read session loads the month through the
// snapshot, so there is no nested adapter call.

import { z } from 'zod';
import { createTool } from '../lib/toolFactory.js';
import adapter from '../lib/actual-adapter.js';
import { householdSplit, lastDayOfMonth, monthOf, rowsFromSnapshot, shiftMonth, todayLocal } from '../lib/household-analytics.js';

const InputSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').optional()
    .describe('Month as YYYY-MM. Default last month'),
  sharedCategories: z.array(z.string().min(1)).min(1).max(100).default(['Rent', 'Utilities', 'Groceries'])
    .describe('Category names (not ids, case-insensitive) that count as shared costs. Default Rent, Utilities, Groceries'),
  partnerCategory: z.string().min(1).default('Partner Contributions')
    .describe('Name of the category that holds the partner\'s contributions. Default "Partner Contributions"'),
}).strict();

type HouseholdSplitInput = z.infer<typeof InputSchema>;

export default createTool({
  name: 'actual_analytics_household_split',
  description: [
    'Shared living costs for a month (default last month): spending in the shared categories, what a partner contributed (the partner category), and your own share after their contribution.',
    'Categories are matched by name, ignoring case; names that match no category are listed in unmatchedCategories rather than counted as zero silently.',
    'Spending and contribution amounts are positive integer cents. Month is YYYY-MM.',
  ].join(' '),
  schema: InputSchema,
  handler: async (input: HouseholdSplitInput) => {
    const month = input.month ?? shiftMonth(monthOf(todayLocal()), -1);
    const snapshot = await adapter.getFinancialAnalysisSnapshot({ startDate: `${month}-01`, endDate: lastDayOfMonth(month) });
    const known = new Set(snapshot.categories.map((c) => c.name.toLowerCase()));
    const unmatchedCategories = [...input.sharedCategories, input.partnerCategory].filter((c) => !known.has(c.toLowerCase()));
    return {
      amountsIn: 'cents',
      ...householdSplit(rowsFromSnapshot(snapshot), month, input.sharedCategories, input.partnerCategory),
      unmatchedCategories,
    };
  },
  examples: [
    { description: 'Shared costs for last month', input: { sharedCategories: ['Rent', 'Utilities', 'Groceries'], partnerCategory: 'Partner Contributions' } },
  ],
});
