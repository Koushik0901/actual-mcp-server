// tests/unit/compact_analyze_household.test.js
//
// The compact analyze_household tool. A stubbed callOperation records the exact legacy tool name
// and arguments every mode produces (only the fields the caller passed, renamed to the legacy
// camelCase), each refusal is proven to call nothing, and the publication tests prove the tool
// stays published under MCP_READ_ONLY=true (every mode maps to a legacy tool outside WRITE_CAPABLE).
//
// Run: node tests/unit/compact_analyze_household.test.js   (needs `npm run build` first)

import assert from 'assert';

process.env.ACTUAL_SERVER_URL ??= 'http://127.0.0.1:5999';
process.env.ACTUAL_PASSWORD ??= 'dummy';
process.env.ACTUAL_BUDGET_SYNC_ID ??= '00000000-0000-0000-0000-000000000000';
for (const k of ['MCP_TOOLSETS', 'MCP_TOOLS', 'MCP_READ_ONLY', 'MCP_TOOL_SURFACE']) delete process.env[k];

let passed = 0;
let failed = 0;
async function check(label, fn) {
  try { await fn(); console.log(`  ok: ${label}`); passed++; }
  catch (err) { console.error(`  FAIL: ${label} -> ${err.message}`); failed++; }
}
console.log('\n[compact-analyze-household]');

const { z } = await import('zod');
const { COMPACT_TOOLS } = await import('../../dist/src/compact/registry.js');
const { buildCompactTool, legacyPhrases, compactLegacyNames } = await import('../../dist/src/compact/dispatch.js');
const { WRITE_CAPABLE, resolvePublishedToolNames } = await import('../../dist/src/lib/toolsets.js');
const { annotationsFor } = await import('../../dist/src/lib/tool-annotations.js');
const manager = (await import('../../dist/src/actualToolsManager.js')).default;

const spec = COMPACT_TOOLS.find((t) => t.name === 'analyze_household');
assert.ok(spec, 'analyze_household is registered');

const A = '123e4567-e89b-42d3-a456-426614174000';
const seen = [];
const ops = { callOperation: async (n, a) => { seen.push({ n, a }); return { from: n }; } };
const tool = buildCompactTool(spec, ops, legacyPhrases(COMPACT_TOOLS));
const run = async (input) => { seen.length = 0; return tool.call(input); };
const refused = async (input, re) => {
  seen.length = 0;
  let e;
  try { await tool.call(input); } catch (x) { e = x; }
  assert.ok(e, `expected a refusal for ${JSON.stringify(input)}`);
  const text = [e.message, ...(e.issues ?? []).map((i) => `${i.path.join('.')}: ${i.message}`)].join(' | ');
  if (re) assert.ok(re.test(text), `${re} vs ${text}`);
  assert.strictEqual(seen.length, 0, 'a refusal must not call anything');
};
const expectCall = async (input, n, a) => {
  await run(input);
  assert.deepStrictEqual(seen, [{ n, a }], JSON.stringify(input));
};

// ---- one positive per mode, renamed ----

await check('card_forecast forwards accountId and historyMonths', () =>
  expectCall({ mode: 'card_forecast', account_id: A, history_months: 3 }, 'actual_analytics_card_forecast', { accountId: A, historyMonths: 3 }));
await check('card_forecast with only account_id sends no defaults', () =>
  expectCall({ mode: 'card_forecast', account_id: A }, 'actual_analytics_card_forecast', { accountId: A }));
await check('net_worth forwards months', () => expectCall({ mode: 'net_worth', months: 24 }, 'actual_analytics_net_worth', { months: 24 }));
await check('net_worth with nothing sends no arguments', () => expectCall({ mode: 'net_worth' }, 'actual_analytics_net_worth', {}));
await check('household_split forwards every field renamed', () =>
  expectCall({ mode: 'household_split', month: '2026-05', shared_categories: ['Rent', 'Food'], partner_category: 'Partner' },
    'actual_analytics_household_split', { month: '2026-05', sharedCategories: ['Rent', 'Food'], partnerCategory: 'Partner' }));
await check('household_split with nothing sends no arguments', () => expectCall({ mode: 'household_split' }, 'actual_analytics_household_split', {}));
await check('every call makes exactly one legacy call and returns its value unchanged', async () => {
  const r = await run({ mode: 'net_worth' });
  assert.strictEqual(seen.length, 1);
  assert.deepStrictEqual(r, { from: 'actual_analytics_net_worth' });
});

// ---- refusals: nothing is called ----

await check('NEGATIVE: a missing selector is refused naming mode', () => refused({}, /mode/));
await check('NEGATIVE: an unknown mode is refused naming mode', () => refused({ mode: 'frobnicate' }, /mode/));
await check('NEGATIVE: card_forecast without account_id is refused saying it is required', () => refused({ mode: 'card_forecast' }, /account_id.*required for mode: card_forecast/));
await check('NEGATIVE: card_forecast with an account name is refused saying to use an id', () => refused({ mode: 'card_forecast', account_id: 'Amex' }, /account_id.*UUID/));
await check('NEGATIVE: card_forecast with history_months 25 is refused', () => refused({ mode: 'card_forecast', account_id: A, history_months: 25 }, /history_months/));
await check('NEGATIVE: card_forecast with history_months 0 is refused', () => refused({ mode: 'card_forecast', account_id: A, history_months: 0 }, /history_months/));
await check('NEGATIVE: months on card_forecast is refused naming the field and the mode', () => refused({ mode: 'card_forecast', account_id: A, months: 6 }, /months.*not valid for mode: card_forecast/));
await check('NEGATIVE: account_id on net_worth is refused naming the field and the mode', () => refused({ mode: 'net_worth', account_id: A }, /account_id.*not valid for mode: net_worth/));
await check('NEGATIVE: net_worth with months 61 is refused', () => refused({ mode: 'net_worth', months: 61 }, /months/));
await check('NEGATIVE: net_worth with a fractional months is refused', () => refused({ mode: 'net_worth', months: 1.5 }, /months/));
await check('NEGATIVE: month on net_worth is refused', () => refused({ mode: 'net_worth', month: '2026-05' }, /month.*not valid for mode: net_worth/));
await check('NEGATIVE: household_split with month 2026-13 is refused', () => refused({ mode: 'household_split', month: '2026-13' }, /month|YYYY-MM/));
await check('NEGATIVE: household_split with a full date as month is refused', () => refused({ mode: 'household_split', month: '2026-05-01' }, /month|YYYY-MM/));
await check('NEGATIVE: household_split with an empty shared_categories is refused', () => refused({ mode: 'household_split', shared_categories: [] }, /shared_categories/));
await check('NEGATIVE: household_split with an empty partner_category is refused', () => refused({ mode: 'household_split', partner_category: '' }, /partner_category/));
await check('NEGATIVE: camelCase legacy keys are refused', () => refused({ mode: 'card_forecast', accountId: A }, /accountId/));

// ---- published shape and metadata ----

await check('published schema: flat object, mode required, every property described', () => {
  const js = z.toJSONSchema(tool.inputSchema);
  assert.strictEqual(js.type, 'object');
  assert.strictEqual(js.oneOf, undefined);
  assert.strictEqual(js.anyOf, undefined);
  assert.deepStrictEqual(js.required, ['mode']);
  assert.deepStrictEqual(js.properties.mode.enum, ['card_forecast', 'net_worth', 'household_split', 'review_queue', 'compare_periods', 'cashflow_forecast', 'subscription_audit', 'reconcile']);
  for (const [k, v] of Object.entries(js.properties)) {
    if (k === 'mode') continue;
    assert.ok(v.description, `${k} has no description`);
  }
});
await check('description: names every mode, the returns, and no legacy name', () => {
  for (const w of ['card_forecast:', 'net_worth:', 'household_split:', 'Returns', 'summarize_transactions', 'list_entities']) assert.ok(spec.description.includes(w), w);
  assert.ok(!/actual_/.test(spec.description));
  assert.ok(!spec.description.includes('Read-only'), 'does not restate the readOnlyHint annotation');
});
await check('compactLegacyNames covers the eight targets, none write-capable', () => {
  assert.deepStrictEqual([...compactLegacyNames(spec)].sort(), ['actual_analytics_card_forecast', 'actual_analytics_cashflow_forecast', 'actual_analytics_compare_periods', 'actual_analytics_household_split', 'actual_analytics_net_worth', 'actual_analytics_reconcile', 'actual_analytics_review_queue', 'actual_analytics_subscription_audit']);
  for (const n of compactLegacyNames(spec)) assert.ok(!WRITE_CAPABLE.has(n), `${n} must not be write-capable`);
});
await check('annotations: the compact tool is read-only', () => {
  assert.strictEqual(annotationsFor('analyze_household').readOnlyHint, true);
  for (const n of compactLegacyNames(spec)) assert.strictEqual(annotationsFor(n).readOnlyHint, true, n);
});

// ---- publication: read-only keeps it ----

const init = (settings) => manager.initialize({ toolsets: 'all', tools: '', readOnly: false, ...settings });

await check('default compact surface publishes analyze_household', async () => {
  await init({ surface: 'compact' });
  assert.ok(manager.getPublishedToolNames().includes('analyze_household'));
});
await check('MCP_READ_ONLY=true on the compact surface still publishes analyze_household', async () => {
  await init({ surface: 'compact', readOnly: true });
  assert.ok(manager.getPublishedToolNames().includes('analyze_household'));
});
await check('MCP_READ_ONLY=true on the legacy surface still publishes the three analytics tools', async () => {
  await init({ surface: 'legacy', readOnly: true });
  const names = manager.getPublishedToolNames();
  for (const n of ['actual_analytics_card_forecast', 'actual_analytics_net_worth', 'actual_analytics_household_split']) assert.ok(names.includes(n), n);
});
await check('resolvePublishedToolNames: the compact read-only list ends with analyze_household and lists no manage_ tool', async () => {
  await init({ surface: 'compact' });
  const names = manager.getToolNames();
  const meta = COMPACT_TOOLS.map((c) => ({ name: c.name, legacy: [...c.actions.values()].flatMap((r) => [r.legacy, ...(r.routes ?? []).map((x) => x.legacy)]) }));
  const ro = resolvePublishedToolNames(names, { toolsets: 'all', tools: '', readOnly: true, surface: 'compact' }, meta);
  const list = [...ro.published];
  assert.strictEqual(list[list.length - 1], 'analyze_household');
  assert.ok(list.every((n) => !n.startsWith('manage_')), list.join(', '));
});
await check('MCP_TOOLSETS=transactions hides the compact analytics tool whole (its operations are in the analysis toolset)', async () => {
  await init({ surface: 'compact', toolsets: 'transactions' });
  assert.ok(!manager.getPublishedToolNames().includes('analyze_household'));
});
await check('MCP_TOOLSETS=analysis publishes the compact analytics tool', async () => {
  await init({ surface: 'compact', toolsets: 'analysis' });
  assert.ok(manager.getPublishedToolNames().includes('analyze_household'));
});

console.log(`\n[compact-analyze-household] Results: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
