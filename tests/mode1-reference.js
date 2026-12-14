#!/usr/bin/env node
'use strict';
/*
 * Phase 0 — Mode 1 reference test (engine level).
 *
 *   node tests/mode1-reference.js record --private <dir>   # once, from the stable version
 *   node tests/mode1-reference.js check  --private <dir>   # at every later step
 *
 * <dir> (outside the repository) contains:
 *   originals/*.pdf     original Fly exports (never modified)
 *   references/*.pdf    optional references (production outputs, manual models)
 *   manifest.json       optional pairing of originals with references
 *   mode1.golden.json   written by "record" (private: contains invoice-derived data)
 *   reports/            written by "check"
 *
 * Nothing in the application is modified: engine.js and its libraries are only read.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const C = require('./lib/common');

const mode = process.argv[2];
if (mode !== 'record' && mode !== 'check') C.fail('Usage: node tests/mode1-reference.js record|check --private <dir> [--force]');
const PRIV = C.privateDir();
const GOLDEN = path.join(PRIV, 'mode1.golden.json');
const { PDFLib, Engine } = C.loadEngine();

async function runOnce(bytes) {
  try {
    const r = await Engine.processInvoice(bytes.slice());
    return { outcome: 'ok', bytes: r.bytes, plan: r.plan, verifyOk: r.report.ok, verifyErrors: r.report.errors };
  } catch (e) {
    return { outcome: e && e.flag ? 'refused' : 'error', message: e && e.message ? e.message : String(e) };
  }
}

async function observe(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const a = await runOnce(bytes), b = await runOnce(bytes);
  const o = { inputSha256: C.sha256(bytes), inputFingerprint: await C.fingerprint(bytes, PDFLib), outcome: a.outcome };
  o.deterministic = a.outcome === b.outcome && (a.outcome === 'ok' ? C.sha256(a.bytes) === C.sha256(b.bytes) : a.message === b.message);
  if (a.outcome === 'ok') {
    o.outputSha256 = C.sha256(a.bytes);
    o.outputFingerprint = await C.fingerprint(a.bytes, PDFLib);
    o.outputSize = a.bytes.length;
    o.verifyOk = a.verifyOk; o.verifyErrors = a.verifyErrors;
    o.plan = { pageIndex: a.plan.pageIndex, amounts: a.plan.amounts, swaps: a.plan.swaps, removed: a.plan.removed };
    o._bytes = a.bytes;
  } else o.message = a.message;
  return o;
}
const strip = (o) => { const c = { ...o }; delete c._bytes; return c; };

function gitInfo() {
  const g = (...a) => { try { return execFileSync('git', a, { cwd: C.REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch (e) { return null; } };
  return { head: g('rev-parse', 'HEAD'), tag: g('rev-parse', 'backup/stable-v1.0.0^{commit}'), engineAtTag: g('rev-parse', 'backup/stable-v1.0.0:engine.js'), engineInTree: g('hash-object', 'engine.js'), indexAtTag: g('rev-parse', 'backup/stable-v1.0.0:index.html'), indexInTree: g('hash-object', 'index.html') };
}

async function record() {
  if (fs.existsSync(GOLDEN) && !process.argv.includes('--force')) C.fail('A golden reference already exists. It is only re-recorded with --force, after explicit approval.');
  const git = gitInfo();
  if (!git.tag) C.fail('Tag backup/stable-v1.0.0 not found.');
  if (git.engineAtTag !== git.engineInTree || git.indexAtTag !== git.indexInTree) C.fail('engine.js / index.html differ from the stable tag: the reference must be recorded from the stable version.');
  const originals = C.listPdfs(path.join(PRIV, 'originals'));
  if (!originals.length) C.fail('No PDF in originals/.');
  const golden = { createdAt: new Date().toISOString(), stableTag: 'backup/stable-v1.0.0', stableCommit: git.tag, engineVersion: Engine.ENGINE_VERSION, appFiles: C.appFileHashes(), variableFieldsIgnored: ['Info /CreationDate', 'Info /ModDate', 'trailer /ID'], fixtures: {} };
  for (const f of originals) {
    const o = await observe(path.join(PRIV, 'originals', f));
    if (!o.deterministic) C.fail(`${f}: the stable engine is not deterministic, cannot record.`);
    golden.fixtures[f] = strip(o);
    console.log(`recorded  ${f}  →  ${o.outcome}${o.message ? ' : ' + o.message : ''}`);
  }
  fs.writeFileSync(GOLDEN, JSON.stringify(golden, null, 2));
  console.log(`\nGolden reference written (private): ${GOLDEN}`);
}

async function check() {
  if (!fs.existsSync(GOLDEN)) C.fail('No golden reference: run "record" first, from the stable version.');
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const treeBefore = C.hashTree(PRIV);
  const results = []; let failures = 0;
  const add = (group, name, ok, detail = '') => { results.push({ group, name, ok, detail }); if (!ok) failures++; };

  // A. application files unchanged since the reference
  const now = C.appFileHashes();
  for (const f of C.APP_FILES) add('App files', `${f} unchanged since the stable reference`, now[f] === golden.appFiles[f]);

  // B. each original behaves exactly as recorded
  const originals = C.listPdfs(path.join(PRIV, 'originals'));
  for (const f of Object.keys(golden.fixtures)) if (!originals.includes(f)) add('Fixtures', `${f} present`, false, 'missing from originals/');
  const outputs = {};
  for (const f of originals) {
    const g = golden.fixtures[f];
    if (!g) { add(f, 'known to the golden reference', false, 'new file: record it only after approval'); continue; }
    const o = await observe(path.join(PRIV, 'originals', f));
    const sameExport = o.inputSha256 === g.inputSha256;
    add(f, 'same invoice as recorded (normalised fingerprint)', o.inputFingerprint === g.inputFingerprint, sameExport ? 'identical file' : 're-export detected: date/ID differ, content identical');
    add(f, 'deterministic (two runs, identical result)', o.deterministic);
    add(f, `outcome = ${g.outcome}`, o.outcome === g.outcome, o.outcome !== g.outcome ? `got ${o.outcome}` : '');
    if (g.outcome !== 'ok') { add(f, 'same refusal message', o.message === g.message, o.message); continue; }
    if (o.outcome !== 'ok') continue;
    outputs[f] = o._bytes;
    if (sameExport) add(f, 'output byte-identical to reference (SHA-256)', o.outputSha256 === g.outputSha256);
    add(f, 'output identical apart from variable export fields (normalised fingerprint)', o.outputFingerprint === g.outputFingerprint);
    add(f, 'engine self-verification passed', o.verifyOk === true, (o.verifyErrors || []).join('; '));
    add(f, 'same amounts, labels and removed elements', JSON.stringify(o.plan) === JSON.stringify(g.plan));
  }

  // C. variable export fields do not cause false failures; real changes are detected
  for (const f of Object.keys(outputs)) {
    const g = golden.fixtures[f];
    const variant = C.simulateReExport(fs.readFileSync(path.join(PRIV, 'originals', f)));
    if (!variant) { add(f, 'simulated re-export (new date + ID)', false, 'no date/ID field found'); continue; }
    const v = await observe(writeTmp(variant));
    add(f, 'simulated re-export: exact bytes differ (as expected)', v.outputSha256 !== g.outputSha256);
    add(f, 'simulated re-export: no false failure (normalised fingerprint matches)', v.outputFingerprint === g.outputFingerprint);
    const tampered = await C.tamperOneNumber(outputs[f], PDFLib);
    add(f, 'sensitivity: a one-digit change in the page is detected', tampered && (await C.fingerprint(tampered, PDFLib)) !== g.outputFingerprint);
  }

  // D. cross-check with production outputs listed in the manifest
  const manifestFile = path.join(PRIV, 'manifest.json');
  if (fs.existsSync(manifestFile)) {
    const man = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    for (const p of man.pairs || []) {
      if (p.referenceKind !== 'production-mode1-output') continue;
      const orig = path.basename(p.original);
      if (!outputs[orig]) { add(`pair ${p.id}`, 'engine output available', false); continue; }
      const ref = new Uint8Array(fs.readFileSync(path.join(PRIV, p.reference)));
      const same = (await C.fingerprint(ref, PDFLib)) === (await C.fingerprint(outputs[orig], PDFLib));
      const detail = C.sha256(ref) === C.sha256(outputs[orig]) ? 'byte-identical' : same ? 'differs only in variable export fields' : 'content differs';
      add(`pair ${p.id}`, 'engine output = production output (ignoring export date/ID)', same, detail);
    }
  }

  // E. private originals and references untouched by the run
  const treeAfter = C.hashTree(PRIV);
  for (const k of Object.keys(treeBefore)) add('Source files', `${k} unchanged`, treeBefore[k] === treeAfter[k]);
  cleanupTmp();

  // report
  const lines = []; let grp = null;
  for (const r of results) { if (r.group !== grp) { grp = r.group; lines.push(`\n[${grp}]`); } lines.push(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
  const summary = `\nMode 1 reference check: ${results.length - failures}/${results.length} passed, ${failures} failed.`;
  console.log(lines.join('\n') + '\n' + summary);
  fs.mkdirSync(path.join(PRIV, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(PRIV, 'reports', 'mode1-check.json'), JSON.stringify({ at: new Date().toISOString(), git: gitInfo(), results, failures }, null, 2));
  process.exit(failures ? 1 : 0);
}

let tmpFiles = [];
function writeTmp(bytes) { const p = path.join(PRIV, `.tmp-${process.pid}-${tmpFiles.length}.pdf`); fs.writeFileSync(p, bytes); tmpFiles.push(p); return p; }
function cleanupTmp() { for (const p of tmpFiles) try { fs.unlinkSync(p); } catch (e) {} tmpFiles = []; }

(mode === 'record' ? record() : check()).catch((e) => { cleanupTmp(); C.fail(e.stack || e.message); });
