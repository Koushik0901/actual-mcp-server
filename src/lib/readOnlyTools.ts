/**
 * Tools exposed when MCP_READ_ONLY=true. An explicit allowlist (not a name
 * heuristic), so a new write tool is never exposed in read-only mode by accident:
 * it stays hidden until someone adds it here on purpose.
 *
 * Included: lookups, searches, summaries, the read-only ActualQL runner
 * (actual_query_run rejects writes), the analytics tools, and session/budget
 * selection, which change which budget a session reads, not any budget data.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'actual_accounts_get_balance',
  'actual_accounts_list',
  'actual_analytics_card_forecast',
  'actual_analytics_compare_periods',
  'actual_analytics_household_split',
  'actual_analytics_net_worth',
  'actual_analytics_recurring_charges',
  'actual_analytics_spending_trend',
  'actual_budgets_get_all',
  'actual_budgets_getMonth',
  'actual_budgets_getMonths',
  'actual_budgets_list_available',
  'actual_budgets_switch',
  'actual_categories_get',
  'actual_category_groups_get',
  'actual_entities_search',
  'actual_get_id_by_name',
  'actual_notes_get',
  'actual_payee_rules_get',
  'actual_payees_common_list',
  'actual_payees_get',
  'actual_query_run',
  'actual_rules_get',
  'actual_schedules_get',
  'actual_server_get_version',
  'actual_server_info',
  'actual_session_close',
  'actual_session_list',
  'actual_tags_list',
  'actual_transactions_filter',
  'actual_transactions_get',
  'actual_transactions_search_by_amount',
  'actual_transactions_search_by_category',
  'actual_transactions_search_by_month',
  'actual_transactions_search_by_payee',
  'actual_transactions_summary_by_category',
  'actual_transactions_summary_by_payee',
  'actual_transactions_uncategorized',
]);

export function isReadOnlyMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MCP_READ_ONLY === 'true';
}
