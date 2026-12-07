// tests/unit/read_only_mode.test.js
// MCP_READ_ONLY=true must register only the explicit allowlist of read-only tools.

process.env.ACTUAL_SERVER_URL     = process.env.ACTUAL_SERVER_URL     ?? 'http://localhost:5006';
process.env.ACTUAL_BUDGET_SYNC_ID = process.env.ACTUAL_BUDGET_SYNC_ID ?? '00000000-0000-0000-0000-000000000000';
process.env.ACTUAL_PASSWORD       = process.env.ACTUAL_PASSWORD       ?? 'stub-password-for-unit-test';

import { readFileSync } from 'node:fs';

let failures = 0;
const pass = (label) => console.log(`  ok: ${label}`);
const fail = (label, d = '') => { console.error(`  FAIL: ${label}${d ? ' (' + d + ')' : ''}`); failures++; };
const check = (cond, label, d = '') => cond ? pass(label) : fail(label, d);

// IMPLEMENTED_TOOLS is module-private, so read it from the source file.
const managerSrc = readFileSync(new URL('../../src/actualToolsManager.ts', import.meta.url), 'utf8');
const block = /const IMPLEMENTED_TOOLS = \[([\s\S]*?)\];/.exec(managerSrc);
const IMPLEMENTED = [...block[1].matchAll(/'(actual_[A-Za-z0-9_]+)'/g)].map((m) => m[1]);

// The manager default export is a singleton, so each scenario imports a fresh
// copy of the module (query string busts the ESM cache) and calls initialize().
let n = 0;
async function registeredWith(envValue) {
  if (envValue === undefined) delete process.env.MCP_READ_ONLY;
  else process.env.MCP_READ_ONLY = envValue;
  const mod = await import(`../../dist/src/actualToolsManager.js?scenario=${++n}`);
  await mod.default.initialize();
  return mod.default.getToolNames();
}

(async () => {
  const { READ_ONLY_TOOLS, isReadOnlyMode } = await import('../../dist/src/lib/readOnlyTools.js');

  console.log('\n[allowlist] consistency');
  check(IMPLEMENTED.length === 77, `IMPLEMENTED_TOOLS has 77 entries (${IMPLEMENTED.length})`);
  const unknown = [...READ_ONLY_TOOLS].filter((t) => !IMPLEMENTED.includes(t));
  check(unknown.length === 0, 'every READ_ONLY_TOOLS entry exists in IMPLEMENTED_TOOLS', unknown.join(', '));
  check(!READ_ONLY_TOOLS.has('actual_budgets_transfer'), 'budgets_transfer (a write) is not allowlisted');

  console.log('\n[isReadOnlyMode] strict parse: only the exact string "true"');
  check(isReadOnlyMode({ MCP_READ_ONLY: 'true' }) === true, '"true" enables');
  for (const v of ['1', 'yes', 'TRUE', 'True', 'false', '', ' true']) {
    check(isReadOnlyMode({ MCP_READ_ONLY: v }) === false, `${JSON.stringify(v)} does not enable`);
  }
  check(isReadOnlyMode({}) === false, 'unset does not enable');

  console.log('\n[manager] MCP_READ_ONLY=true registers only allowlisted tools');
  {
    const names = await registeredWith('true');
    check(names.length > 0, `some tools registered (${names.length})`);
    check(names.length === READ_ONLY_TOOLS.size, `registered count equals allowlist size (${names.length} vs ${READ_ONLY_TOOLS.size})`);
    const outside = names.filter((t) => !READ_ONLY_TOOLS.has(t));
    check(outside.length === 0, 'every registered tool is allowlisted', outside.join(', '));
    const writeWords = ['create', 'update', 'delete', 'import', 'bank_sync', 'setAmount', 'setCarryover', 'transfer', 'merge', 'holdForNextMonth', 'reset', 'batch', 'notes_update'];
    const bad = names.filter((t) => writeWords.some((w) => t.includes(w)));
    check(bad.length === 0, 'no registered tool name contains a write keyword', bad.join(', '));
    check(names.includes('actual_analytics_net_worth'), 'analytics tools are registered');
    check(names.includes('actual_accounts_list'), 'read tools are registered');
    check(!names.includes('actual_budgets_transfer'), 'budgets_transfer is not registered');
  }

  console.log('\n[manager] variable unset registers all tools');
  {
    const names = await registeredWith(undefined);
    check(names.length === 77, `all 77 tools registered (${names.length})`);
    const missing = IMPLEMENTED.filter((t) => !names.includes(t));
    check(missing.length === 0, 'every IMPLEMENTED_TOOLS entry is registered', missing.join(', '));
  }

  console.log('\n[manager] values other than the exact string "true" do not enable read-only');
  for (const v of ['1', 'yes', 'TRUE', 'false', '']) {
    const names = await registeredWith(v);
    check(names.length === 77, `MCP_READ_ONLY=${JSON.stringify(v)} registers all 77 tools (${names.length})`);
  }

  console.log('');
  if (failures > 0) {
    console.error(`${failures} read-only mode test(s) FAILED`);
    process.exit(1);
  }
  console.log('All read-only mode tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
