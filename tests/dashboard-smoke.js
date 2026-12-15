#!/usr/bin/env node
'use strict';
/*
 * Phase 2 (batch 4) — dashboard test with the real app.html in Chromium (Playwright).
 *
 *   node tests/dashboard-smoke.js [--private <dir>]
 *
 * Invented invoices: each one is analysed independently and gets its own option; the interface
 * follows the invoice language, a manual FR / EN / AR switch wins; plan blockers appear; mobile
 * layout works; no page error or Content-Security-Policy violation.
 * With --private: every original is imported at once, Mode 1 is applied where its plan is ready,
 * and the downloaded file and ZIP must be byte-identical to the Phase 0 Mode 1 reference
 * (mode1.golden.json). Screenshots go to <dir>/reports/ (private). The repository is only read.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const C = require('./lib/common');
const { buildInvoice, CASES, BASE_TICKETS, STD_SUMMARY } = require('./lib/synthetic');

const ALLOWED = new Set([...C.APP_FILES, 'app.html', 'app.js', 'analyzer.js', 'editplan.js', 'i18n.js']);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript' };
function serve() {
  const srv = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'app.html';
    if (!ALLOWED.has(name)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' });
    fs.createReadStream(path.join(C.REPO, name)).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}
function readZip(buf) {
  const out = {}; let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18), nl = buf.readUInt16LE(p + 26), xl = buf.readUInt16LE(p + 28);
    const name = buf.slice(p + 30, p + 30 + nl).toString('utf8'); const start = p + 30 + nl + xl;
    out[name] = buf.slice(start, start + size); p = start + size;
  }
  return out;
}
const hotel = { date: '05/11/2026', service: 'Hôtel', op: 'Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : 2 nuitées', amount: '20,000.00' };
const SYN = {
  'test-tickets.pdf': { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars', payment: 'Chèque' },
  'test-hotel.pdf': { tickets: BASE_TICKETS, totaux: '75,000.00', services: [hotel], summary: STD_SUMMARY('75,000.00', '95,900.00', [['Produits :', '20,000.00']]), words: 'Quatre Vingt Quinze Mille Neuf Cents Dinars' },
  'test-visa.pdf': { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Visa', op: 'Visa : jean dupont : Pays Test', amount: '15,000.00' }], summary: STD_SUMMARY('75,000.00', '90,900.00', [['Produits :', '15,000.00']]), words: 'Quatre Vingt Dix Mille Neuf Cents Dinars' },
  'test-english.pdf': CASES.find((c) => c.id === 'english-layout').spec,
  'test-ticket-produits.pdf': CASES.find((c) => c.id === 'ticket-under-produits').spec,
};

(async () => {
  const { chromium } = require('playwright');
  const usePrivate = process.argv.includes('--private') || !!process.env.FLY_PRIVATE_DIR;
  const PRIV = usePrivate ? C.privateDir() : null;
  const appBefore = C.appFileHashes();
  const treeBefore = PRIV ? C.hashTree(PRIV) : null;
  const srv = await serve(); const url = `http://127.0.0.1:${srv.address().port}/app.html`;
  const browser = await chromium.launch();
  const results = []; let failures = 0;
  const add = (group, name, ok, detail = '') => { results.push({ group, name, ok: !!ok, detail }); if (!ok) failures++; };
  try {
    const files = []; for (const [name, spec] of Object.entries(SYN)) files.push({ name, mimeType: 'application/pdf', buffer: Buffer.from(await buildInvoice(spec)) });
    const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage(); const errors = []; const csp = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text()); });
    await page.goto(url); await page.waitForFunction(() => window.__pdfjs || window.__pdfjsFailed, null, { timeout: 30000 });
    const g = 'Dashboard (invented invoices)';
    add(g, 'page loads in French by default', (await page.getAttribute('html', 'lang')) === 'fr' && (await page.textContent('#pick')) === 'Choisir des fichiers');
    await page.setInputFiles('#file', files);
    await page.waitForFunction((n) => window.__fly.items.length === n && window.__fly.items.every((i) => i.status !== 'analyzing'), files.length, { timeout: 60000 });
    const items = await page.evaluate(() => window.__fly.items.map((i) => ({ name: i.name, status: i.status, option: i.sel && i.sel.option, plan: i.plan && i.plan.status })));
    const by = Object.fromEntries(items.map((i) => [i.name, i]));
    add(g, 'each invoice analysed independently (5 invoices)', items.length === 5, JSON.stringify(items));
    add(g, 'tickets-only invoice: ready, Mode 1 suggested', by['test-tickets.pdf'].status === 'ok' && by['test-tickets.pdf'].option === 'mode1', JSON.stringify(by['test-tickets.pdf']));
    add(g, 'hotel invoice: new options suggested, decisions needed (labels, layout, annex not assumed)', by['test-hotel.pdf'].option === 'new' && by['test-hotel.pdf'].plan === 'decisions-needed', JSON.stringify(by['test-hotel.pdf']));
    add(g, 'visa invoice: manual review, plan blocked', by['test-visa.pdf'].status === 'review' && by['test-visa.pdf'].plan === 'blocked', JSON.stringify(by['test-visa.pdf']));
    const expReady = items.filter((i) => i.status === 'ok' && i.plan === 'ready').length;
    add(g, 'counters follow the edit plans (ready = plan ready; the rest to check)', (await page.textContent('#s-total')) === '5' && +(await page.textContent('#s-ready')) === expReady && +(await page.textContent('#s-review')) === 5 - expReady, `ready ${await page.textContent('#s-ready')}, to check ${await page.textContent('#s-review')}`);
    add(g, 'hotel invoice badge says decisions are needed, not ready', (await page.textContent('.inv[data-id="2"] .badge')) === 'Décisions à prendre');
    add(g, 'ticket under « Produits »: manual review, plan blocked, badge « À vérifier »', by['test-ticket-produits.pdf'].status === 'review' && by['test-ticket-produits.pdf'].plan === 'blocked' && (await page.textContent('.inv[data-id="5"] .badge')) === 'À vérifier', JSON.stringify(by['test-ticket-produits.pdf']));
    await page.click('.inv[data-id="5"]');
    const tp = await page.textContent('#ws-body');
    add(g, 'its line is shown as « Ticket nécessitant un traitement manuel » and the warning is listed', (await page.textContent('tr.manual')).includes('Ticket nécessitant un traitement manuel') && tp.includes('Ticket nécessitant un traitement manuel : « Billet : jean dupont'));
    await page.click('.inv[data-id="1"]');
    add(g, 'interface stays French while a French invoice is selected', (await page.getAttribute('html', 'lang')) === 'fr');

    // different options per invoice in the same batch: open the hotel invoice and refuse a "Total H.T" label
    await page.click('.inv[data-id="2"]'); await page.click('[data-tab="options"]');
    await page.fill('#opt-label-tickets', 'Total H.T'); await page.dispatchEvent('#opt-label-tickets', 'change');
    add(g, '« Total H.T » label refused in new options', (await page.evaluate(() => window.__fly.items[1].plan.status)) === 'blocked' && (await page.textContent('#ws-body')).includes('Total H.T'));
    await page.fill('#opt-label-tickets', 'Libellé billets (test)'); await page.dispatchEvent('#opt-label-tickets', 'change');
    await page.fill('#opt-label-services', 'Libellé services (test)'); await page.dispatchEvent('#opt-label-services', 'change');
    await page.selectOption('#annex', 'page'); await page.selectOption('#layoutAfterRemoval', 'blank');
    add(g, 'labels, annex and layout chosen → plan ready, Mode 1 button stays disabled for new options', (await page.evaluate(() => window.__fly.items[1].plan.status)) === 'ready' && (await page.isDisabled('#apply-one')));
    add(g, 'tickets-only invoice keeps its own option (Mode 1)', (await page.evaluate(() => window.__fly.items[0].sel.option)) === 'mode1');
    await page.click('[data-tab="validation"]');
    const vtext = await page.textContent('#ws-body');
    add(g, 'validation shows the consolidated row and preserved amounts', vtext.includes('20,000.00') && vtext.includes('-5,000.00') && vtext.includes('95,900.00'));
    add(g, 'commission option shown as pending, not selectable', await (async () => { await page.click('[data-tab="options"]'); return page.isDisabled('.chk.disabled input'); })());

    // language follows the invoice, manual switch wins
    await page.click('.inv[data-id="4"]');
    add(g, 'English invoice selected → interface in English', (await page.getAttribute('html', 'lang')) === 'en' && (await page.textContent('#pick')) === 'Choose files');
    await page.click('[data-lang="ar"]');
    add(g, 'manual switch to Arabic → right-to-left interface', (await page.getAttribute('html', 'lang')) === 'ar' && (await page.getAttribute('html', 'dir')) === 'rtl' && (await page.textContent('#pick')) === 'اختر الملفات');
    await page.click('.inv[data-id="1"]'); await page.click('[data-tab="analysis"]');
    add(g, 'after a manual choice, selecting a French invoice keeps Arabic', (await page.getAttribute('html', 'lang')) === 'ar');
    const invoiceText = await page.textContent('#ws-body');
    add(g, 'invoice content is not translated (French labels shown as printed)', invoiceText.includes('Frais de chèque'));
    await page.click('[data-lang="fr"]');

    // mobile
    const m = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const mp = await m.newPage(); mp.on('pageerror', (e) => errors.push(e.message));
    await mp.goto(url); await mp.setInputFiles('#file', files.slice(0, 2));
    await mp.waitForFunction(() => window.__fly.items.length === 2 && window.__fly.items.every((i) => i.status !== 'analyzing'), null, { timeout: 60000 });
    const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    add(g, 'mobile (390 px): no horizontal overflow', overflow <= 1, `overflow ${overflow}px`);
    add(g, 'mobile: buttons visible', await mp.isVisible('#pick') && await mp.isVisible('[data-tab="options"]'));
    await m.close();

    if (PRIV) {
      const gp = 'Dashboard (private originals)';
      const origDir = path.join(PRIV, 'originals'); const names = C.listPdfs(origDir);
      const p2 = await ctx.newPage(); p2.on('pageerror', (e) => errors.push(e.message));
      await p2.goto(url); await p2.waitForFunction(() => window.__pdfjs || window.__pdfjsFailed, null, { timeout: 30000 });
      await p2.setInputFiles('#file', names.map((n) => path.join(origDir, n)));
      await p2.waitForFunction((n) => window.__fly.items.length === n && window.__fly.items.every((i) => i.status !== 'analyzing'), names.length, { timeout: 120000 });
      const planned = await p2.evaluate(() => window.__fly.items.map((i) => ({ name: i.name, plan: i.plan.status, engine: i.plan.engine })));
      const mode1 = planned.filter((x) => x.plan === 'ready' && x.engine === 'mode1');
      add(gp, `${names.length} originals analysed; Mode 1 ready only for invoices without services (${mode1.length})`, mode1.length >= 1, JSON.stringify(planned.map((x) => `${x.plan}/${x.engine}`)));
      await p2.click('#apply-all');
      await p2.waitForFunction(() => window.__fly.items.every((i) => i.status !== 'busy') && !window.__fly.busy, null, { timeout: 120000 });
      const edited = await p2.evaluate(() => window.__fly.items.filter((i) => i.status === 'edited').map((i) => ({ name: i.name, visual: i.visual })));
      add(gp, 'Mode 1 applied to every ready invoice, visual check passed', edited.length === mode1.length && edited.every((e) => e.visual === 'ok'), JSON.stringify(edited.map((e) => e.visual)));
      const golden = JSON.parse(fs.readFileSync(path.join(PRIV, 'mode1.golden.json'), 'utf8'));
      for (const e of edited) {
        const gold = golden && golden.fixtures[e.name];
        await p2.click(`.inv[data-id="${await p2.evaluate((n) => window.__fly.items.find((i) => i.name === n).id, e.name)}"]`);
        await p2.click('[data-tab="validation"]');
        const [dl] = await Promise.all([p2.waitForEvent('download'), p2.click('#download-one')]);
        const got = fs.readFileSync(await dl.path());
        add(gp, `single download = Phase 0 Mode 1 reference bytes (${e.name.slice(0, 4)}…)`, !!gold && C.sha256(got) === gold.outputSha256, gold ? `sha ${C.sha256(got).slice(0, 12)} vs ${String(gold.outputSha256).slice(0, 12)}` : 'not in the Phase 0 set');
      }
      const [zdl] = await Promise.all([p2.waitForEvent('download'), p2.click('#zip')]);
      const zip = readZip(fs.readFileSync(await zdl.path()));
      add(gp, 'ZIP holds exactly the edited invoices, each equal to the Phase 0 reference bytes', Object.keys(zip).length === edited.length && edited.every((e) => zip[e.name] && C.sha256(zip[e.name]) === golden.fixtures[e.name].outputSha256));
      await p2.click('[data-tab="compare"]'); await p2.waitForSelector('#pv-out canvas', { timeout: 30000 });
      add(gp, 'comparison renders original and edited pages', (await p2.$$('.pv canvas')).length === 2);
      fs.mkdirSync(path.join(PRIV, 'reports'), { recursive: true });
      await p2.screenshot({ path: path.join(PRIV, 'reports', 'dashboard-compare.png'), fullPage: true });
    } else add('Private', 'originals skipped (no --private folder given)', true);

    add('Page', 'no page errors', errors.length === 0, errors.join(' | '));
    add('Page', 'no Content-Security-Policy violation', csp.length === 0, csp.join(' | '));
  } finally { await browser.close(); srv.close(); }

  add('App files', 'engine.js, index.html and libraries unchanged', JSON.stringify(appBefore) === JSON.stringify(C.appFileHashes()));
  if (PRIV) { const after = C.hashTree(PRIV); for (const k of Object.keys(treeBefore)) if (!k.startsWith('reports')) add('Source files', `${k} unchanged`, treeBefore[k] === after[k]); }
  let grp = null;
  for (const r of results) { if (r.group !== grp) { grp = r.group; console.log(`\n[${grp}]`); } console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nDashboard tests: ${results.length - failures}/${results.length} passed, ${failures} failed.`);
  process.exitCode = failures ? 1 : 0;
})().catch((e) => C.fail(e.stack || e.message));
