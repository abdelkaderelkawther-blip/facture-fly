#!/usr/bin/env node
'use strict';
/*
 * Runs the whole test suite and prints one summary.
 *   node tests/run-all.js --private <dir>
 * Phase 0 (Mode 1 reference: engine + interface) must always stay fully green.
 */
const { spawnSync } = require('child_process');
const path = require('path');
const C = require('./lib/common');
const PRIV = C.privateDir();

const suites = [
  { name: 'Phase 0: Mode 1 reference (engine)', file: 'mode1-reference.js', args: ['check'], phase0: true },
  { name: 'Phase 0: interface smoke test', file: 'ui-smoke.js', args: [], phase0: true },
  { name: 'Phase 1: read-only analysis', file: 'analysis.test.js', args: [] },
  { name: 'Phase 2: edit plan (read-only)', file: 'editplan.test.js', args: [] },
  { name: 'Phase 2: change model (read-only)', file: 'changes.test.js', args: [] },
  { name: 'Phase 2: dashboard (app.html)', file: 'dashboard-smoke.js', args: [] },
  { name: 'Phase 2: read-only verifier (invented PDFs only)', file: 'verify.test.js', args: [] },
];
let total = 0, passed = 0, p0total = 0, p0passed = 0, bad = false;
for (const s of suites) {
  const r = spawnSync(process.execPath, [path.join(__dirname, s.file), ...s.args, '--private', PRIV], { encoding: 'utf8', timeout: 600000 });
  const m = /(\d+)\/(\d+) passed, (\d+) failed/.exec(r.stdout || '');
  const ok = r.status === 0 && m && m[3] === '0';
  if (m) { passed += +m[1]; total += +m[2]; if (s.phase0) { p0passed += +m[1]; p0total += +m[2]; } }
  if (!ok) { bad = true; process.stdout.write((r.stdout || '').split('\n').filter((l) => /FAIL|ERROR/.test(l)).join('\n') + '\n' + (r.stderr || '')); }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.name}: ${m ? `${m[1]}/${m[2]}` : 'did not complete'}`);
}
console.log(`\nPhase 0 tests: ${p0passed}/${p0total}${p0total === 55 && p0passed === 55 ? ' (all 55 preserved)' : '  ← Phase 0 baseline NOT preserved'}`);
console.log(`Full suite: ${passed}/${total} passed.`);
process.exit(bad || p0passed !== 55 || p0total !== 55 ? 1 : 0);
