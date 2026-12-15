#!/usr/bin/env node
'use strict';
/*
 * Phase 0 — interface smoke test with the real index.html in Chromium (Playwright).
 *
 *   node tests/ui-smoke.js --private <dir>
 *
 * Imports every original at once, clicks « Appliquer les modifications », then checks:
 * statuses and messages = golden reference; the single-file download and the ZIP contain
 * exactly the bytes of the reference; preview renders; no page errors.
 * Screenshots go to <dir>/reports/ (private: they show invoice content).
 * The application files are served read-only from the repository and never modified.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const C = require('./lib/common');

const PRIV = C.privateDir();
const GOLDEN = path.join(PRIV, 'mode1.golden.json');
if (!fs.existsSync(GOLDEN)) C.fail('No golden reference: run tests/mode1-reference.js record first.');
const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
const REPORTS = path.join(PRIV, 'reports'); fs.mkdirSync(REPORTS, { recursive: true });
const ALLOWED = new Set(C.APP_FILES);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript' };

function serve() {
  const srv = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    if (!ALLOWED.has(name)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' });
    fs.createReadStream(path.join(C.REPO, name)).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// stored (uncompressed) ZIP as written by index.html
function readZip(buf) {
  const out = {}; let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18), nl = buf.readUInt16LE(p + 26), xl = buf.readUInt16LE(p + 28);
    const name = buf.slice(p + 30, p + 30 + nl).toString('utf8'); const start = p + 30 + nl + xl;
    out[name] = buf.slice(start, start + size); p = start + size;
  }
  return out;
}

(async () => {
  const { chromium } = require('playwright');
  const treeBefore = C.hashTree(PRIV);
  const appBefore = C.appFileHashes();
  const srv = await serve(); const url = `http://127.0.0.1:${srv.address().port}/index.html`;
  const browser = await chromium.launch();
  const results = []; let failures = 0;
  const add = (name, ok, detail = '') => { results.push({ name, ok, detail }); if (!ok) failures++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
  try {
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage(); const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(url); await page.waitForFunction(() => window.__pdfjs || window.__pdfjsFailed, null, { timeout: 30000 });
    add('PDF.js loaded (preview and pixel check available)', await page.evaluate(() => !!window.__pdfjs));

    const files = C.listPdfs(path.join(PRIV, 'originals')).map((f) => path.join(PRIV, 'originals', f));
    await page.setInputFiles('#file', files);
    await page.waitForFunction((n) => document.querySelectorAll('#list .row').length === n, files.length);
    add(`batch import of ${files.length} invoices`, true);
    await page.click('#apply');
    await page.waitForFunction(() => !document.querySelector('#list .s-busy, #list .s-pending'), null, { timeout: 120000 });
    const rows = await page.$$eval('#list .row', (els) => els.map((li) => ({ name: li.querySelector('.name').textContent, status: li.querySelector('.status').className.replace('status s-', ''), reason: (li.querySelector('.reason') || {}).textContent || '' })));
    await page.screenshot({ path: path.join(REPORTS, 'ui-desktop-batch.png'), fullPage: true });

    for (const r of rows) {
      const g = golden.fixtures[r.name];
      if (!g) { add(`${r.name}: in golden reference`, false); continue; }
      const expected = g.outcome === 'ok' ? 'ok' : 'flag';
      add(`${r.name}: status = ${expected === 'ok' ? 'Modifiée ✓' : 'À vérifier'}`, r.status === expected, r.status !== expected ? `got ${r.status} ${r.reason}` : '');
      if (g.outcome !== 'ok') { add(`${r.name}: same message as the engine`, r.reason === g.message, r.reason); continue; }
      add(`${r.name}: visual pixel check passed (no warning)`, r.reason === '', r.reason);
      const li = page.locator('#list .row', { hasText: r.name });
      const [dl] = await Promise.all([page.waitForEvent('download'), li.locator('[data-act=dl]').click()]);
      const bytes = fs.readFileSync(await dl.path());
      add(`${r.name}: downloaded PDF = reference bytes`, C.sha256(bytes) === g.outputSha256, dl.suggestedFilename());
      await li.locator('[data-act=preview]').click();
      await page.waitForSelector('#pv-content .sheet canvas', { timeout: 30000 });
      add(`${r.name}: before/after preview rendered`, (await page.locator('#pv-content .sheet canvas').count()) === 2);
      await page.screenshot({ path: path.join(REPORTS, `ui-desktop-preview-${r.name.replace(/[^\w.-]+/g, '_')}.png`), fullPage: false });
    }
    const okNames = Object.keys(golden.fixtures).filter((f) => golden.fixtures[f].outcome === 'ok');
    const [zdl] = await Promise.all([page.waitForEvent('download'), page.click('#zip')]);
    const zip = readZip(fs.readFileSync(await zdl.path()));
    add('ZIP contains exactly the edited invoices', JSON.stringify(Object.keys(zip).sort()) === JSON.stringify(okNames.slice().sort()), Object.keys(zip).join(', '));
    for (const n of okNames) add(`ZIP: ${n} = reference bytes`, !!zip[n] && C.sha256(zip[n]) === golden.fixtures[n].outputSha256);
    add('no JavaScript error in the page', pageErrors.length === 0, pageErrors.join(' | '));

    // mobile layout still usable
    const m = await browser.newContext({ ...require('playwright').devices['iPhone 13'], acceptDownloads: true });
    const mp = await m.newPage(); await mp.goto(url);
    await mp.setInputFiles('#file', files); await mp.click('#apply');
    await mp.waitForFunction(() => !document.querySelector('#list .s-busy, #list .s-pending'), null, { timeout: 120000 });
    const mobileOk = await mp.$$eval('#list .s-ok', (e) => e.length);
    add('mobile (iPhone 13): same number of edited invoices', mobileOk === okNames.length, `${mobileOk}`);
    await mp.screenshot({ path: path.join(REPORTS, 'ui-mobile-batch.png'), fullPage: true });
    await m.close(); await ctx.close();
  } finally { await browser.close(); srv.close(); }

  const treeAfter = C.hashTree(PRIV), appAfter = C.appFileHashes();
  add('private originals and references unchanged', JSON.stringify(treeBefore) === JSON.stringify(treeAfter));
  add('application files unchanged', JSON.stringify(appBefore) === JSON.stringify(appAfter));
  console.log(`\nInterface smoke test: ${results.length - failures}/${results.length} passed, ${failures} failed. Screenshots: ${REPORTS}`);
  fs.writeFileSync(path.join(REPORTS, 'ui-smoke.json'), JSON.stringify({ at: new Date().toISOString(), results, failures }, null, 2));
  process.exit(failures ? 1 : 0);
})().catch((e) => C.fail(e.stack || e.message));
