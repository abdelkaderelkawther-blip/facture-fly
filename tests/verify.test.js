#!/usr/bin/env node
'use strict';
/*
 * Phase 2 (batch 3c, step 1) — tests of the read-only verifier (verify.js), in Chromium (Playwright).
 *
 *   node tests/verify.test.js [--private <dir>]
 *
 * Every PDF here is INVENTED and built in memory by this file (pdf-lib, Node side only); nothing is
 * written to disk. The verifier itself runs in the browser page with pdf.js only (pdf-lib is never
 * loaded there), and every request outside the test host is refused and counted.
 * Groups: A safety and independence, B readings (pdf.js vs the engine's parser, pdf.js vs poppler,
 * test-only), C detection sensitivity, D cells and permitted areas, E edits that must FAIL,
 * F checks that must give NOT VERIFIED, G annex, H technical differences,
 * I real originals: SKIPPED unless --verify-private is given (needs the user's separate approval;
 * run-all.js never passes it). --private is accepted for run-all.js but no private file is read.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const C = require('./lib/common');
const { BASE_TICKETS, STD_SUMMARY } = require('./lib/synthetic');

const ALLOWED = new Set(['pdf.min.mjs', 'pdf.worker.min.mjs', 'verify.js']);
const P = C.loadPdfLib();
const FMT = { thousands: ',', decimal: '.' };
const cents = (t) => { const m = /^(-?)([\d,]+)\.(\d{2})$/.exec(t); return m ? (m[1] ? -1 : 1) * (parseInt(m[2].replace(/,/g, ''), 10) * 100 + parseInt(m[3], 10)) : null; };
const HOTEL = { date: '05/11/2026', service: 'Hôtel', op: 'Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : 2 nuitées', amount: '20,000.00' };
const TRANSFER = { date: '06/11/2026', service: 'Transfert', op: 'Transfert : jean dupont : Aéroport Test', amount: '3,000.00' };
const BASE = { tickets: BASE_TICKETS, totaux: '75,000.00', services: [HOTEL, TRANSFER], summary: STD_SUMMARY('75,000.00', '98,900.00', [['Produits :', '23,000.00']]), words: 'Quatre Vingt Dix Huit Mille Neuf Cents Dinars', payment: 'Chèque' };
const KEYS = { 'Billet :': 'billet', 'Produits :': 'produits', 'Frais de chèque :': 'frais', 'Total à payer :': 'total', 'Total Réglement :': 'reglement', 'Reste à payer :': 'reste' };

// ---------- invented invoice builder (same layout as tests/lib/synthetic.js, with controlled variations) ----------
async function build(spec, m = {}) {
  const doc = await P.PDFDocument.create();
  const fixed = new Date(Date.UTC(2026, 0, 1));
  const meta = Object.assign({ producer: 'synthetic', creator: 'synthetic', created: fixed, modified: fixed }, m.meta || {});
  doc.setProducer(meta.producer); doc.setCreator(meta.creator); doc.setCreationDate(meta.created); doc.setModificationDate(meta.modified);
  const page = doc.addPage(m.size || [595, 842]);
  const F = { reg: await doc.embedFont(P.StandardFonts.Helvetica), bold: await doc.embedFont(P.StandardFonts.HelveticaBold), times: await doc.embedFont(P.StandardFonts.TimesRoman) };
  const mode = m.cellMode || 'clip';
  const cell = (key, x, y, w, h, text, { size = 7.9, align = 'left', font = 'reg', border = false } = {}) => {
    const o = (m.cells && m.cells[key]) || {}; const bo = (m.borders && m.borders[key]) || {};
    if (o.skip) return;
    if (o.h !== undefined) h = o.h;
    if (o.w !== undefined) w = o.w;
    if (((border && mode !== 'none') || mode === 'border') && !bo.skip) page.drawRectangle({ x: x + (bo.dx || 0), y, width: w, height: h, borderColor: P.rgb(0, 0, 0), borderWidth: bo.width || 0.5 });
    const t = o.text !== undefined ? o.text : text;
    if (t === undefined || t === null || t === '') return;
    const f = F[o.font || font]; const sz = o.size || size;
    const clip = mode === 'clip' && !o.noClip;
    if (clip) page.pushOperators(P.pushGraphicsState(), P.rectangle(x, y, w, h), P.clip(), P.endPath());
    if (o.extraClip) page.pushOperators(P.pushGraphicsState(), P.rectangle(...o.extraClip), P.clip(), P.endPath());
    const tw = F[font].widthOfTextAtSize(String(text === undefined || text === null ? t : text), size);
    const nw = f.widthOfTextAtSize(String(t), sz);
    // right-aligned text keeps its right edge, left-aligned keeps its left edge (what a careful writer does)
    let tx = align === 'right' ? x + w - 3 - nw : align === 'center' ? x + (w - tw) / 2 : x + 3;
    tx += o.dx || 0;
    const ty = y + h / 2 - size / 3 + (o.dy || 0);
    if (o.hidden === 'invisible') page.pushOperators(P.pushGraphicsState(), P.setTextRenderingMode(P.TextRenderingMode.Invisible));
    // split: the same characters at the same positions, drawn last part first (pdf.js then reads them as separate pieces)
    if (o.split) { const xs = []; let xx = tx; for (const part of o.split) { xs.push(xx); xx += f.widthOfTextAtSize(part, sz); } for (let k = o.split.length - 1; k >= 0; k--) page.drawText(o.split[k], { x: xs[k], y: ty, size: sz, font: f }); }
    else page.drawText(String(t), { x: tx, y: ty, size: sz, font: f, color: o.hidden === 'white' ? P.rgb(1, 1, 1) : o.color || P.rgb(0, 0, 0) });
    if (o.hidden === 'invisible') page.pushOperators(P.popGraphicsState());
    if (o.extraClip) page.pushOperators(P.popGraphicsState());
    if (clip) page.pushOperators(P.popGraphicsState());
  };
  cell('agency', 195, 781, 383, 45, 'SYNTHETIC TRAVEL AGENCY', { size: 19.9, font: 'bold' });
  cell('title', 104, 613, 130, 36, 'FACTURE', { size: 17.9, font: 'bold' });
  cell('number', 20, 588, 296, 14, `N° *${spec.number || '9999/2026'} du ${spec.date || '01/12/2026'}`, { size: 10.9, font: 'bold' });
  cell('client', 315, 693, 249, 31, 'SYNTHETIC CLIENT SARL', { size: 13.9, font: 'bold' });
  cell('nif', 315, 621, 249, 71, 'NIF : 000000000000000', { size: 6.9 });
  cell('pagelabel', 17, 566, 96, 11, spec.pageLabel || 'Page 1 / 1', { size: 6.9 });
  cell('address', 14, 14, 567, 60, 'SYNTHETIC ADDRESS - NIF. :000000000000000', { size: 7.9 });
  const TC = [[14, 55], [69, 22], [91, 86], [177, 175], [352, 156], [508, 73]];
  const th = ['DATE', 'TRP', 'N° BILLET', 'PASSAGER', 'DESTINATION', 'TTC'];
  let y = 529; TC.forEach(([x, w], i) => cell(`th:${i}`, x, y, w, 26, th[i], { font: 'bold', align: 'center', border: true }));
  spec.tickets.forEach((t, r) => { y -= 17; const v = [t.date, t.trp, t.num, t.pax, t.dest, t.amount]; if (m.skipTicket === r) return; TC.forEach(([x, w], i) => cell(`t${r}:${i}`, x, y, w, 17, v[i], { align: i === 5 ? 'right' : 'left', border: true })); });
  y -= 17; cell('totaux-label', 411, y, 94, 17, 'Totaux :', { font: 'bold', align: 'right' }); cell('totaux', 508, y, 73, 17, spec.totaux, { font: 'bold', align: 'right', border: true });
  if (spec.services) {
    y -= 40; const SC = [[14, 60], [74, 74], [148, 360], [508, 73]]; const sh = ['Date', 'Service', 'Opération', 'Montant'];
    if (!m.hideServices) SC.forEach(([x, w], i) => cell(`sh:${i}`, x, y, w, 26, sh[i], { font: 'bold', align: 'center', border: true }));
    spec.services.forEach((s, r) => { y -= 17; if (m.hideServices) return; const v = [s.date, s.service, s.op, s.amount]; SC.forEach(([x, w], i) => cell(`s${r}:${i}`, x, y, w, 17, v[i], { align: i === 3 ? 'right' : 'left', border: true })); });
  }
  y -= 40; const top = y;
  spec.summary.forEach(([label, amount], i) => { y -= 20; cell(`sl:${i}`, 401, y, 84, 14, label, { size: 9.9, font: 'bold', align: 'right' }); cell(`sv:${i}`, 488, y + 1, 91, 13, amount, { size: 9.9, font: 'bold', align: 'right' }); });
  cell('wordslabel', 20, top - 16, 276, 16, 'Arrêté la présente facture à la somme :', { size: 9.9, font: 'bold' });
  cell('words', 20, top - 42, 276, 26, spec.words, { size: 9.9, font: 'bold' });
  if (spec.payment !== undefined) cell('payment', 20, top - 58, 276, 14, `Mode de paiement : ${spec.payment}`, { size: 9.9, font: 'bold' });
  if (m.extra) m.extra(page, F);
  if (m.extraAsync) await m.extraAsync(page, F);
  for (let k = 0; k < (m.addPages || 0); k++) { const p2 = doc.addPage([595, 842]); if (m.onPage) m.onPage(p2, F, k); }
  return Buffer.from(await doc.save());
}
function analysisOf(spec) {
  const rows = {}; spec.summary.forEach(([l, a]) => { rows[KEYS[l] || l] = { label: l, amountText: a, amount: cents(a) }; });
  return {
    tickets: { rows: spec.tickets.map((t) => ({ date: t.date, ticketNumber: t.num, passenger: t.pax, destination: t.dest, amountText: t.amount, amount: cents(t.amount), kind: cents(t.amount) < 0 ? 'refund' : 'ticket' })), printedTotal: cents(spec.totaux) },
    services: { rows: (spec.services || []).map((s) => ({ date: s.date, type: s.service, description: s.op, amountText: s.amount, amount: cents(s.amount) })) },
    summary: { rows }, amountInWords: { text: spec.words },
  };
}
// a tiny opaque grey PNG (1 × 1 pixel), for marks that are images rather than vector shapes
function png(grey) {
  const zlib = require('zlib'); const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(Buffer.from([0, grey]))), chunk('IEND', Buffer.alloc(0))]);
}
const chg = (element, op, newValue) => ({ element, op, newValue, status: 'accepted', elementLabel: element });

// ---------- poppler reading (tests only; never at runtime) ----------
function popplerWords(buf) {
  const r = spawnSync('pdftotext', ['-bbox-layout', '-', '-'], { input: buf, maxBuffer: 64 << 20 });
  if (r.status !== 0) return null;
  const x = r.stdout.toString('utf8'); const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const pm = /<page width="([\d.]+)" height="([\d.]+)"/.exec(x); const lines = [];
  for (const lm of x.matchAll(/<line[^>]*>([\s\S]*?)<\/line>/g)) lines.push([...lm[1].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)<\/word>/g)].map((w) => ({ xMin: +w[1], yMin: +w[2], xMax: +w[3], yMax: +w[4], t: dec(w[5]) })));
  return { W: +pm[1], H: +pm[2], lines };
}
// pdf.js items vs poppler words: start and end within 0.01 pt; vertical offset (H − box bottom − baseline)
// constant within 0.01 pt per font and size; a font-and-size group with one element is NOT VERIFIED.
function crossCheck(page, pop) {
  const out = { geometry: Math.abs(pop.W - page.view[2]) <= 0.01 && Math.abs(pop.H - page.view[3]) <= 0.01, matched: 0, unmatched: [], groups: {} };
  if (!out.geometry) return out;
  for (const it of page.items) {
    const words = it.s.trim().split(/\s+/); let hit = null;
    for (const L of pop.lines) for (let j = 0; j < L.length && !hit; j++) {
      const w = L[j]; if (w.t !== words[0] || Math.abs(w.xMin - it.x) > 0.01 || Math.abs(pop.H - w.yMax - it.y) > it.size) continue;
      const seq = L.slice(j, j + words.length); if (seq.length === words.length && seq.every((s, k) => s.t === words[k]) && Math.abs(seq[seq.length - 1].xMax - (it.x + it.w)) <= 0.01) hit = seq;
    }
    if (!hit) { out.unmatched.push(it.s); continue; }
    out.matched++; const k = `${it.font}|${it.size.toFixed(2)}`; (out.groups[k] = out.groups[k] || []).push(pop.H - hit[0].yMax - it.y);
  }
  out.result = {}; for (const [k, v] of Object.entries(out.groups)) out.result[k] = v.length < 2 ? 'nv' : Math.max(...v) - Math.min(...v) <= 0.01 ? 'pass' : 'nv';
  return out;
}

(async () => {
  const { chromium } = require('playwright');
  const appBefore = C.appFileHashes();
  const results = []; let failures = 0;
  const add = (group, name, ok, detail = '') => { results.push({ group, name, ok: !!ok, detail }); if (!ok) failures++; };
  const browser = await chromium.launch();
  const outside = [];
  try {
  async function openPage(host) {
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.host !== host) { outside.push(u.href); return route.abort(); }
      const name = u.pathname.replace(/^\/+/, '');
      if (name === 'v.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><script src="verify.js"></script><script type="module">import * as pdfjs from "./pdf.min.mjs"; pdfjs.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs"; window.pdfjs = pdfjs; window.ready = true;</script>' });
      if (!ALLOWED.has(name)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(C.REPO, name)) });
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://${host}/v.html`); await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
    await page.evaluate(() => {
      const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      window.run = async (o, e, input) => {
        const original = b64(o); const before = original.slice();
        const r = await window.FlyVerify.verify(Object.assign({ pdfjs: window.pdfjs, original, edited: b64(e) }, input, input.annex ? { annex: b64(input.annex) } : {}));
        r.inputUnchanged = before.length === original.length && before.every((v, i) => v === original[i]);
        return r;
      };
      window.readDoc = async (o) => {
        const d = await window.FlyVerify.readDocument(window.pdfjs, b64(o));
        const pages = [];
        for (const p of d.pages) {
          const h = p.pixels ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', p.pixels.d))).map((x) => x.toString(16).padStart(2, '0')).join('') : null;
          pages.push({ view: p.view, items: p.items, shapes: p.shapes.map((s) => ({ kind: s.kind, bbox: s.bbox, rect: s.rect, white: s.white })), pixelHash: h, cells: p.items.map((it) => window.FlyVerify.cellOf(p, it)) });
        }
        return { pages, info: d.info };
      };
    });
    return page;
  }
    const errors = [];
    // localhost is a secure context (SHA-256 available); a plain host is not, which removes the browser's SHA-256
    const page = await openPage('localhost:5917');
    const B64 = (b) => Buffer.from(b).toString('base64');
    const ALL = []; // every report of this run, for the consistency test of group R
    const run = (o, e, input = {}) => page.evaluate(([a, b, c]) => window.run(a, b, c), [B64(o), B64(e), Object.assign({ analysis: analysisOf(BASE), format: FMT, changes: [] }, input, input.annex ? { annex: B64(input.annex) } : {})]).then((x) => (ALL.push(x), x));
    const readDoc = (o) => page.evaluate((a) => window.readDoc(a), B64(o));
    const check = (r, id) => r.checks.filter((c) => c.id === id);
    const has = (r, id, res) => check(r, id).some((c) => c.result === res);
    const brief = (r) => `${r.result}; fail: ${r.failures.join(' | ').slice(0, 300)}; nv: ${r.notVerified.join(' | ').slice(0, 300)}`;

    const orig = await build(BASE);
    const amountEdit = (text, o = {}) => build(BASE, { cells: { 't0:5': Object.assign({ text }, o) } });
    const AMT0 = [chg('ticket:0:amount', 'replace-amount', 4800000)];

    // ---------------- A. Safety and independence ----------------
    let g = 'A. Safety and independence';
    const src = fs.readFileSync(path.join(C.REPO, 'verify.js'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    add(g, 'verify.js never loads pdf-lib', !/pdf-lib|PDFLib|PDFDocument/.test(code));
    add(g, 'verify.js has no network, storage or file-writing function', !/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|writeFile|\.save\s*\(|import\s*\(/.test(code));
    add(g, 'verify.js requires nothing but Node\'s crypto (fallback for hashing)', [...code.matchAll(/require\(([^)]*)\)/g)].every((m) => m[1] === "'crypto'"));
    const V = require(path.join(C.REPO, 'verify.js'));
    add(g, 'thresholds pinned to the approved values and frozen', Object.isFrozen(V.THRESHOLDS) && JSON.stringify(V.THRESHOLDS) === JSON.stringify({ dpi: 150, unchangedPt: 0.01, pageSizePt: 0.01, marginPt: 1.5, marginAcceptPx: 2, pixelsBeyondMargin: 0, alignXPt: 0.5, baselinePt: 0.25, fitPaddingPt: 0.5, leftoverInkPx: 0 }), JSON.stringify(V.THRESHOLDS));
    add(g, 'calibration table pinned: placement, glyphs, leftover ink and annex format NOT calibrated', Object.isFrozen(V.CALIBRATED) && V.CALIBRATED.newTextPlacement === false && V.CALIBRATED.glyphs === false && V.CALIBRATED.leftoverInk === false && V.CALIBRATED.annexFormat === false && V.CALIBRATED.unchangedText && V.CALIBRATED.pixelsBeyondMargin && V.CALIBRATED.cells, JSON.stringify(V.CALIBRATED));
    let r = await run(orig, orig);
    add(g, 'original SHA-256 identical before and after the run, and reported', r.originalSha256.before && r.originalSha256.before === r.originalSha256.after && r.originalSha256.before === C.sha256(orig) && has(r, 'fingerprint', 'pass'));
    add(g, 'the caller\'s original buffer is unchanged after the run', r.inputUnchanged === true);
    add(g, 'pdf-lib is not present in the verifier page', !(await page.evaluate(() => typeof window.PDFLib !== 'undefined')));
    r = await run(orig, orig, { originalSha256: '0'.repeat(64) });
    add(g, 'original different from the imported file (fingerprint mismatch) → FAIL', r.result === 'FAIL' && has(r, 'fingerprint-import', 'fail'), brief(r));
    add(g, 'only PASS allows Final (report flag)', r.allowsFinal === false && (await run(orig, orig)).allowsFinal === true);
    add(g, 'a declared writer area is never used to widen the permitted area (larger → FAIL)', (await run(orig, await amountEdit('48,000.00'), { changes: AMT0, writerAreas: [{ x: 500, y: 490, w: 90, h: 30 }] })).result === 'FAIL');

    // ---------------- B. Readings ----------------
    g = 'B. Readings (pdf.js at runtime; engine parser and poppler in tests only)';
    const R1 = await readDoc(orig), R2 = await readDoc(orig);
    const { Engine, PDFLib } = C.loadEngine(); const pd = await PDFLib.PDFDocument.load(orig, { updateMetadata: false });
    const eng = Engine.analyzePage(pd, pd.getPages()[0]).texts;
    let worst = 0, matchedE = 0;
    for (const t of eng) { const it = R1.pages[0].items.find((i) => i.s === t.text && Math.abs(i.x - t.x) < 1 && Math.abs(i.y - t.y) < 1); if (it) { matchedE++; worst = Math.max(worst, Math.abs(it.x - t.x), Math.abs(it.y - t.y)); } }
    add(g, 'pdf.js positions equal the engine parser\'s within 0.001 pt (invented invoice)', matchedE === eng.length && matchedE === R1.pages[0].items.length && worst <= 0.001, `${matchedE}/${eng.length} texts, worst ${worst.toExponential(2)} pt`);
    add(g, 'real font names identical over two readings (pdf.js internal ids are not used)', JSON.stringify(R1.pages[0].items) === JSON.stringify(R2.pages[0].items) && R1.pages[0].items.every((i) => /^Helvetica/.test(i.font)), [...new Set(R1.pages[0].items.map((i) => i.font))].join(', '));
    add(g, 'rendering twice gives identical pixels', R1.pages[0].pixelHash && R1.pages[0].pixelHash === R2.pages[0].pixelHash);
    const pop = popplerWords(orig);
    if (!pop) add(g, 'poppler (pdftotext) available for the cross-check', false, 'pdftotext failed');
    else {
      const X = crossCheck(R1.pages[0], pop);
      add(g, 'pdf.js vs poppler: page geometry identical', X.geometry);
      add(g, 'pdf.js vs poppler: every text matched (start and end within 0.01 pt)', X.unmatched.length === 0 && X.matched === R1.pages[0].items.length, `${X.matched} matched; unmatched: ${X.unmatched.slice(0, 3).join(' | ')}`);
      const multi = Object.entries(X.groups).filter(([, v]) => v.length >= 2), single = Object.entries(X.groups).filter(([, v]) => v.length === 1);
      add(g, 'vertical offset constant within 0.01 pt in every font-and-size group with 2+ elements', multi.length > 0 && multi.every(([k]) => X.result[k] === 'pass'), multi.map(([k, v]) => `${k}: n=${v.length}, spread ${(Math.max(...v) - Math.min(...v)).toExponential(1)}`).join('; '));
      add(g, 'one-element font-and-size groups stay NOT VERIFIED (ratio never extrapolated)', single.length > 0 && single.every(([k]) => X.result[k] === 'nv'), single.map(([k]) => k).join('; '));
      const bad = JSON.parse(JSON.stringify(pop)); const victim = bad.lines.flat().find((w) => w.t === '50,000.00'); victim.yMax += 0.05;
      const Xb = crossCheck(R1.pages[0], bad); const gk = Object.keys(Xb.groups).find((k) => k.startsWith('Helvetica|7.90'));
      add(g, 'readers disagreeing (one word moved 0.05 pt) → that group NOT VERIFIED', gk && Xb.result[gk] === 'nv', gk);
    }
    const splitE = await build(BASE, { cells: { 'sl:0': { split: ['Bil', 'let :'] } } });
    const Rs = await readDoc(splitE); const parts = Rs.pages[0].items.filter((i) => i.s === 'Bil' || i.s === 'let :').length;
    r = await run(orig, splitE);
    add(g, 'same characters grouped differently by pdf.js → NOT VERIFIED or FAIL, never PASS', parts === 2 ? (r.result === 'NOT VERIFIED' && has(r, 'text-grouping', 'nv') && !r.failures.length) : r.result !== 'PASS', `pdf.js parts: ${parts}; ${brief(r)}`);

    // ---------------- C. Detection sensitivity ----------------
    g = 'C. Detection sensitivity (self-comparison alone proves nothing about detection)';
    r = await run(orig, orig);
    add(g, 'original vs itself → PASS (reader and renderer stability)', r.result === 'PASS' && !r.notVerified.length, brief(r));
    const resaved = Buffer.from(await (await P.PDFDocument.load(orig, { updateMetadata: false })).save());
    r = await run(orig, resaved);
    add(g, 'original vs a re-saved copy → PASS', r.result === 'PASS', brief(r));
    r = await run(orig, await build(BASE, { cells: { 'client': { dx: 0.02 } } }));
    add(g, 'text moved 0.02 pt → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 'client': { dx: 0.005 } } }));
    add(g, 'text moved 0.005 pt: within the 0.01 pt text tolerance; result documented', has(r, 'text-outside', 'pass'), `documented: ${brief(r)} (pixels: ${check(r, 'pixels').map((c) => c.result).join(',')})`);
    r = await run(orig, await build(BASE, { borders: { 't1:2': { dx: 0.02 } } }));
    add(g, 'a border moved 0.02 pt → FAIL', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { extra: (p) => p.drawRectangle({ x: 300, y: 300, width: 0.48, height: 0.48, color: P.rgb(0.98, 0.98, 0.98) }) }));
    add(g, 'one pixel of nearly white colour added → FAIL', r.result === 'FAIL' && has(r, 'pixels', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 't1:5': { text: '31,000.00' } } }));
    add(g, 'one digit changed outside any approved area → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00', { dx: -0.6 }), { changes: AMT0 });
    add(g, 'new text misaligned by 0.6 pt → FAIL', r.result === 'FAIL' && has(r, 'placement', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00', { dx: -0.4 }), { changes: AMT0 });
    add(g, 'new text misaligned by 0.4 pt: within 0.5 pt at measurement level, still NOT VERIFIED (uncalibrated)', has(r, 'placement', 'nv') && !has(r, 'placement', 'fail') && /0\.40/.test(check(r, 'placement')[0].detail), brief(r));
    r = await run(orig, await amountEdit('48,000.00', { dy: 0.3 }), { changes: AMT0 });
    add(g, 'new text baseline 0.3 pt off → FAIL', r.result === 'FAIL' && has(r, 'placement', 'fail'), brief(r));

    // ---------------- D. Cells and permitted areas ----------------
    g = 'D. Cells and permitted areas (computed from the original, never guessed)';
    const crossesOwn = (Rx) => Rx.pages[0].items.map((it, k) => ({ it, c: Rx.pages[0].cells[k] })).filter(({ it, c }) => c.rect && (it.x < c.rect.x0 - 0.01 || it.x + it.w > c.rect.x1 + 0.01));
    const okCells = (Rx, via) => Rx.pages[0].cells.filter((c) => c.status === 'ok' && c.via === via).length;
    add(g, 'every text has exactly one clip cell, except texts that really overflow their cell (reported as crossing)', okCells(R1, 'clip') + crossesOwn(R1).length === R1.pages[0].items.length && crossesOwn(R1).every(({ c }) => c.status === 'crossing'), `crossing: ${crossesOwn(R1).map(({ it }) => it.s).join(' | ')}`);
    const borderOrig = await build(BASE, { cellMode: 'border' });
    const Rb = await readDoc(borderOrig);
    add(g, 'cells drawn only as closed borders are found (via the border), the same overflowing texts crossing', okCells(Rb, 'border') + crossesOwn(Rb).length === Rb.pages[0].items.length && crossesOwn(Rb).every(({ c }) => c.status === 'crossing'), `border cells ${okCells(Rb, 'border')}/${Rb.pages[0].items.length}`);
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0 });
    add(g, 'a correct value replacement: area found, nothing outside it changed, no failure', !r.failures.length && !check(r, 'areas').length && has(r, 'replaced', 'pass') && has(r, 'text-outside', 'pass') && has(r, 'shapes', 'pass') && has(r, 'pixels', 'pass'), brief(r));
    const noneOrig = await build(BASE, { cellMode: 'none' });
    r = await run(noneOrig, await build(BASE, { cellMode: 'none', cells: { 't0:5': { text: '48,000.00' } } }), { changes: AMT0 });
    add(g, 'no cell around the element → NOT VERIFIED (no area invented)', r.result === 'NOT VERIFIED' && has(r, 'areas', 'nv'), brief(r));
    const ovl = { 'sv:0': { extraClip: [540, 0, 60, 842] } };
    const ovlOrig = await build(BASE, { cells: ovl });
    r = await run(ovlOrig, await build(BASE, { cells: { 'sv:0': { extraClip: [540, 0, 60, 842], text: '74,000.00' } } }), { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    add(g, 'two overlapping clips around the element (ambiguous) → NOT VERIFIED', r.result === 'NOT VERIFIED' && check(r, 'areas').some((c) => c.result === 'nv' && /ambiguë/.test(c.detail)), brief(r));
    const nest = { 'sv:0': { extraClip: [540, 328, 20, 13] } };
    r = await run(await build(BASE, { cells: nest }), await build(BASE, { cells: { 'sv:0': { extraClip: [540, 328, 20, 13], text: '74,000.00' } } }), { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    add(g, 'a nested clip cutting through the text (crossing) → NOT VERIFIED', r.result === 'NOT VERIFIED' && check(r, 'areas').some((c) => c.result === 'nv' && /traversée/.test(c.detail)), brief(r));
    // the amount cell of "Billet" also holding another information: drawn inside the same clipping rectangle
    const sharedOrig = await build(BASE, { extra: (p, F) => { const it = { x: 488, w: 91 }; const yy = 529 - 17 * 4 - 40 - 17 * 2 - 40 - 20 + 1; p.pushOperators(P.pushGraphicsState(), P.rectangle(it.x, yy, it.w, 13), P.clip(), P.endPath()); p.drawText('DZD', { x: 491, y: yy + 3, size: 6, font: F.reg }); p.pushOperators(P.popGraphicsState()); } });
    r = await run(sharedOrig, sharedOrig, { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    add(g, 'a cell that also holds other information → FAIL (unsafe to change)', r.result === 'FAIL' && check(r, 'areas').some((c) => c.result === 'fail'), brief(r));
    const cross = await build(BASE, { cells: { 'sl:0': { h: 8 } } });
    r = await run(cross, await build(BASE, { cells: { 'sl:0': { h: 8, text: 'Billets :' } } }), { changes: [chg('summary:billet:label', 'replace-text', 'Billets :')] });
    add(g, 'heading crossing its own cell (like 0520\'s heading) → NOT VERIFIED', r.result === 'NOT VERIFIED' && check(r, 'areas').some((c) => c.result === 'nv' && /traversée/.test(c.detail)), brief(r));
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0, writerAreas: [{ x: 508, y: 495, w: 73, h: 17 }] });
    const amtCell = R1.pages[0].cells[R1.pages[0].items.findIndex((i) => i.s === '50,000.00')].rect;
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0, writerAreas: [{ x: amtCell.x0, y: amtCell.y0, w: amtCell.x1 - amtCell.x0, h: amtCell.y1 - amtCell.y0 }] });
    add(g, 'writer area equal to the computed cell → accepted', !has(r, 'writer-area', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0, writerAreas: [{ x: amtCell.x0 - 1, y: amtCell.y0, w: amtCell.x1 - amtCell.x0 + 1, h: amtCell.y1 - amtCell.y0 }] });
    add(g, 'writer area 1 pt larger than the computed cell → FAIL', r.result === 'FAIL' && has(r, 'writer-area', 'fail'), brief(r));
    r = await run(orig, orig, { changes: [chg('ticket:7:amount', 'replace-amount', 100)] });
    add(g, 'unknown element → NOT VERIFIED (never located by guess)', r.result === 'NOT VERIFIED' && has(r, 'areas', 'nv'), brief(r));

    // ---------------- Margin cases ----------------
    g = 'Margin (decision b: the 1.5 pt margin is never editing room)';
    // marks drawn as small images (not vector shapes), so that only the pixel rules judge them; a shape touching the margin is a FAIL by itself
    const ax = amtCell; // ticket 0 amount cell (bordered)
    const svCell = R1.pages[0].cells[R1.pages[0].items.findIndex((i) => i.s === '75,000.00' && i.size > 9)].rect; // "Billet" amount cell (no border)
    const img = (x, y, w, h, grey) => async (p) => { p.drawImage(await p.doc.embedPng(png(grey)), { x, y, width: w, height: h }); };
    const AMTB = [chg('summary:billet:amount', 'replace-amount', 7400000)];
    r = await run(orig, await build(BASE, { cells: { 't0:5': { text: '48,000.00' } }, extraAsync: img(ax.x0 - 3.2, ax.y0 + 6, 0.6, 0.6, 0) }), { changes: AMT0 });
    add(g, 'a mark 1.6 pt+ beyond the area → FAIL (pixels beyond the margin)', r.result === 'FAIL' && has(r, 'pixels', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 'sv:0': { text: '74,000.00' } }, extraAsync: img(svCell.x0 - 1.3, svCell.y0 + 5, 0.3, 0.6, 0) }), { changes: AMTB });
    add(g, 'a separate mark inside the margin (more than 2 px from the area) → FAIL', r.result === 'FAIL' && has(r, 'margin', 'fail') && has(r, 'pixels', 'pass'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 'sv:0': { text: '74,000.00' } }, extraAsync: img(svCell.x0 - 0.6, svCell.y0 + 5, 4, 0.6, 150) }), { changes: AMTB });
    add(g, 'grey pixels connected to the change, off other elements, within 2 px → accepted by the margin rule; result still not PASS (uncalibrated placement)', has(r, 'margin', 'pass') && !r.failures.length && r.result === 'NOT VERIFIED', `margin: ${check(r, 'margin').map((c) => c.result + ' ' + c.detail).join(' / ')}; ${brief(r)}`);
    r = await run(orig, await build(BASE, { cells: { 't0:5': { text: '48,000.00' } }, extraAsync: img(ax.x0 - 0.6, ax.y0 + 5, 4, 0.6, 150) }), { changes: AMT0 });
    add(g, 'a changed margin pixel on another element\'s ink (the cell border) → NOT VERIFIED, not PASS, not FAIL', has(r, 'margin', 'nv') && !r.failures.length && r.result === 'NOT VERIFIED', brief(r));
    r = await run(orig, await build(BASE, { cells: { 't0:5': { text: '48,000.00' } }, extraAsync: img(ax.x0 - 0.6, ax.y0 + 5, 4, 0.6, 0) }), { changes: AMT0 });
    add(g, 'a full-ink mark reaching into the margin → never accepted (NOT VERIFIED or FAIL)', has(r, 'margin', 'nv') || has(r, 'margin', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 't0:5': { text: '48,000.00' } }, extra: (p) => p.drawRectangle({ x: ax.x0 - 0.6, y: ax.y0 + 5, width: 4, height: 0.6, color: P.rgb(0.6, 0.6, 0.6) }) }), { changes: AMT0 });
    add(g, 'a vector shape touching the margin → FAIL (shape check), whatever its pixels', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0, unavailable: ['shapes'] });
    add(g, 'shape check unavailable (cells unreadable too) → NOT VERIFIED, never PASS', r.result === 'NOT VERIFIED' && has(r, 'shapes', 'nv'), brief(r));
    r = await run(orig, orig, { unavailable: ['shapes'] });
    add(g, 'shape check unavailable even with no change → NOT VERIFIED', r.result === 'NOT VERIFIED' && has(r, 'shapes', 'nv'), brief(r));

    // ---------------- E. Edits that must FAIL ----------------
    g = 'E. Edits that must FAIL';
    r = await run(orig, await build(BASE, { skipTicket: 2 }));
    add(g, 'refund row deleted without approval → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { extra: (p) => p.drawRectangle({ x: 20, y: 590, width: 60, height: 10, color: P.rgb(1, 1, 1) }) }));
    add(g, 'white box hiding text → FAIL', r.result === 'FAIL' && (has(r, 'white-fill', 'fail') || has(r, 'pixels', 'fail')), brief(r));
    r = await run(orig, await build(BASE, { extra: (p, F) => p.drawText('HIDDEN', { x: 300, y: 300, size: 8, font: F.reg, color: P.rgb(1, 1, 1) }) }));
    add(g, 'white text added → FAIL', r.result === 'FAIL' && has(r, 'hidden-text', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { extra: (p, F) => { p.pushOperators(P.pushGraphicsState(), P.setTextRenderingMode(P.TextRenderingMode.Invisible)); p.drawText('HIDDEN', { x: 300, y: 300, size: 8, font: F.reg }); p.pushOperators(P.popGraphicsState()); } }));
    add(g, 'invisible text added → FAIL', r.result === 'FAIL' && has(r, 'hidden-text', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { borders: { 't1:3': { skip: true } } }));
    add(g, 'a border deleted → FAIL', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { borders: { 't1:3': { width: 1 } } }));
    add(g, 'a border thickened → FAIL', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00', { font: 'times' }), { changes: AMT0 });
    add(g, 'new value in another font → FAIL', r.result === 'FAIL' && has(r, 'placement', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.00', { size: 8.4 }), { changes: AMT0 });
    add(g, 'new value in another size → FAIL', r.result === 'FAIL' && has(r, 'placement', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 't0:4': { text: 'AAA-BBB-AAA-CCC-DDD-EEE-FFF-GGG-HHH' } } }), { changes: [chg('ticket:0:destination', 'replace-text', 'AAA-BBB-AAA-CCC-DDD-EEE-FFF-GGG-HHH')] });
    add(g, 'new text too long for its cell (overflow) → FAIL', r.result === 'FAIL' && has(r, 'placement', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.0'), { changes: AMT0 });
    add(g, 'a character missing from the new value → FAIL', r.result === 'FAIL' && has(r, 'replaced', 'fail'), brief(r));
    r = await run(orig, await amountEdit('48,000.01'), { changes: AMT0 });
    add(g, 'amount differing by one centime from the approved value → FAIL', r.result === 'FAIL' && has(r, 'replaced', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { extra: (p, F) => p.drawText('NOTE', { x: 300, y: 300, size: 8, font: F.reg }) }));
    add(g, 'unapproved text added → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { addPages: 1 }));
    add(g, 'page added without an annex → FAIL', r.result === 'FAIL' && has(r, 'structure-pages', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { size: [595, 841.98] }));
    add(g, 'page resized by 0.02 pt → FAIL', r.result === 'FAIL' && has(r, 'structure-size', 'fail'), brief(r));
    r = await run(orig, orig, { changes: [chg('ticket:0:passenger', 'replace-text', 'مسافر')] });
    add(g, 'Arabic replacement text → FAIL, flagged for manual handling', r.result === 'FAIL' && check(r, 'areas').some((c) => c.result === 'fail' && /arabe/.test(c.detail)), brief(r));
    r = await run(orig, await amountEdit('50,000.00'), { changes: AMT0 });
    add(g, 'approved change not applied (old value still there) → FAIL', r.result === 'FAIL' && has(r, 'replaced', 'fail'), brief(r));

    // ---------------- F. NOT VERIFIED ----------------
    g = 'F. Missing, unsupported or uncalibrated checks → NOT VERIFIED';
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0 });
    add(g, 'a correct edit is NOT VERIFIED today (placement and glyph checks uncalibrated), with no failure', r.result === 'NOT VERIFIED' && !r.failures.length && has(r, 'placement', 'nv') && has(r, 'glyphs', 'nv') && r.allowsFinal === false, brief(r));
    r = await run(orig, orig, { unavailable: ['render'] });
    add(g, 'rendering unavailable → NOT VERIFIED', r.result === 'NOT VERIFIED' && has(r, 'pixels', 'nv'), brief(r));
    const two = await build(BASE, { addPages: 1, onPage: (p, F) => p.drawText('Page 2 / 2', { x: 20, y: 800, size: 6.9, font: F.reg }) });
    r = await run(two, two);
    add(g, 'multi-page invoice → NOT VERIFIED', r.result === 'NOT VERIFIED' && has(r, 'multipage', 'nv'), brief(r));
    const scan = await (async () => { const d = await P.PDFDocument.create(); const p = d.addPage([595, 842]); p.drawRectangle({ x: 50, y: 50, width: 400, height: 600, color: P.rgb(0.8, 0.8, 0.8) }); d.setProducer('synthetic'); d.setCreationDate(new Date(0)); d.setModificationDate(new Date(0)); return Buffer.from(await d.save()); })();
    r = await run(scan, scan, { analysis: {} });
    add(g, 'page without text (scanned) → NOT VERIFIED', r.result === 'NOT VERIFIED' && has(r, 'scanned', 'nv'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 'sv:1': { text: '23 000,00' } } }), { changes: [chg('summary:produits:amount', 'replace-amount', 2300000)], format: null });
    add(g, 'amount format not established → NOT VERIFIED (never guessed)', r.result !== 'PASS' && has(r, 'replaced', 'nv'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 't0:5': { text: '48,000.00' } } }), { changes: [chg('ticket:0:amount', 'remove')] });
    add(g, 'a removed value: leftover-ink check uncalibrated → NOT VERIFIED or FAIL, never PASS', r.result !== 'PASS', brief(r));

    // ---------------- G. Annex ----------------
    g = 'G. Annex (content checked; format not approved → never PASS)';
    const annexRemove = [chg('services:table', 'remove'), chg('services:table', 'annex', 'page')];
    const annexPage = (rows, total) => (p, F) => { let yy = 780; for (const s of rows) { p.drawText(s.date, { x: 20, y: yy, size: 7.9, font: F.reg }); p.drawText(s.service, { x: 80, y: yy, size: 7.9, font: F.reg }); p.drawText(s.op, { x: 150, y: yy, size: 7.9, font: F.reg }); p.drawText(s.amount, { x: 520, y: yy, size: 7.9, font: F.reg }); yy -= 14; } if (total) p.drawText(total, { x: 520, y: yy, size: 7.9, font: F.bold }); };
    r = await run(orig, await build(BASE, { hideServices: true, addPages: 1, onPage: annexPage(BASE.services, '23,000.00') }), { changes: annexRemove });
    add(g, 'complete annex page with the correct total → NOT VERIFIED (format not approved), no failure', r.result === 'NOT VERIFIED' && !r.failures.length && has(r, 'annex-content', 'pass') && has(r, 'annex-format', 'nv') && has(r, 'removed', 'pass'), brief(r));
    r = await run(orig, await build(BASE, { hideServices: true, addPages: 1, onPage: annexPage([HOTEL], null) }), { changes: annexRemove });
    add(g, 'annex missing a service line → FAIL', r.result === 'FAIL' && has(r, 'annex-content', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { hideServices: true, addPages: 1, onPage: annexPage(BASE.services, '24,000.00') }), { changes: annexRemove });
    add(g, 'annex with a wrong total → FAIL', r.result === 'FAIL' && has(r, 'annex-total', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { hideServices: true, addPages: 1, onPage: (p, F) => { annexPage(BASE.services, null)(p, F); p.drawText('Annexe', { x: 20, y: 810, size: 12, font: F.bold }); } }), { changes: annexRemove });
    add(g, 'annex text not taken from the original (e.g. a heading) → NOT VERIFIED, for manual validation', r.result === 'NOT VERIFIED' && has(r, 'annex-text', 'nv'), brief(r));
    const sepAnnex = await (async () => { const d = await P.PDFDocument.create(); d.setProducer('synthetic'); const p = d.addPage([595, 842]); annexPage(BASE.services, null)(p, { reg: await d.embedFont(P.StandardFonts.Helvetica), bold: await d.embedFont(P.StandardFonts.HelveticaBold) }); return Buffer.from(await d.save()); })();
    const sepChanges = [chg('services:table', 'remove'), chg('services:table', 'annex', 'separate')];
    r = await run(orig, await build(BASE, { hideServices: true }), { changes: sepChanges, annex: sepAnnex });
    add(g, 'correct separate annex PDF → NOT VERIFIED (format not approved), no failure', r.result === 'NOT VERIFIED' && !r.failures.length && has(r, 'annex-content', 'pass'), brief(r));
    r = await run(orig, await build(BASE, { hideServices: true, addPages: 1, onPage: annexPage(BASE.services, null) }), { changes: sepChanges, annex: sepAnnex });
    add(g, 'separate annex while the main PDF still has an annex page → FAIL', r.result === 'FAIL' && has(r, 'annex-file', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { hideServices: true }), { changes: sepChanges });
    add(g, 'separate annex expected but not provided → FAIL', r.result === 'FAIL' && has(r, 'annex-file', 'fail'), brief(r));

    // ---------------- H. Technical differences ----------------
    g = 'H. Technical differences';
    r = await run(orig, await build(BASE, { meta: { producer: 'another producer', modified: new Date(Date.UTC(2026, 5, 1)) } }));
    add(g, 'only metadata differ → PASS, the differences listed as technical', r.result === 'PASS' && r.technical.length >= 2 && r.technical.some((t) => /Producer/.test(t.field)), JSON.stringify(r.technical));

    // ---------------- U. A change that cannot be located: uncertainty stays local ----------------
    g = 'U. Unlocated change (only its own suspect region becomes NOT VERIFIED)';
    const crossO = await build(BASE, { cells: { 'sl:0': { h: 8 } } });
    const crossE = (more = {}) => build(BASE, Object.assign({}, more, { cells: Object.assign({ 'sl:0': { h: 8, text: 'Billets :' } }, more.cells || {}) }));
    const LAB = [chg('summary:billet:label', 'replace-text', 'Billets :')];
    r = await run(crossO, await crossE(), { changes: LAB });
    add(g, 'unlocated change alone → NOT VERIFIED, its differences reported as unattributable, no FAIL, Final blocked', r.result === 'NOT VERIFIED' && !r.failures.length && has(r, 'unlocated', 'nv') && has(r, 'text-unlocated', 'nv') && has(r, 'pixels-unlocated', 'nv') && has(r, 'text-outside', 'pass') && has(r, 'pixels', 'pass') && r.allowsFinal === false, brief(r));
    r = await run(crossO, await crossE({ cells: { 't1:5': { text: '31,000.00' } } }), { changes: LAB });
    add(g, '+ an unrelated changed digit → FAIL, the digit reported', r.result === 'FAIL' && has(r, 'text-outside', 'fail') && /30,000\.00|31,000\.00/.test(check(r, 'text-outside').map((c) => c.detail).join(' ')) && has(r, 'pixels', 'fail') && has(r, 'text-unlocated', 'nv'), brief(r));
    r = await run(crossO, await crossE({ borders: { 't1:3': { skip: true } } }), { changes: LAB });
    add(g, '+ an unrelated border removed → FAIL', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(crossO, await crossE({ extra: (p) => p.drawRectangle({ x: 20, y: 590, width: 60, height: 10, color: P.rgb(1, 1, 1) }) }), { changes: LAB });
    add(g, '+ a white box hiding other text → FAIL', r.result === 'FAIL' && has(r, 'white-fill', 'fail'), brief(r));
    const lab0 = R1.pages[0].items.find((i) => i.s === 'Billet :');
    r = await run(crossO, await crossE({ extra: (p) => p.drawRectangle({ x: lab0.x, y: lab0.y - 1, width: 10, height: 3, color: P.rgb(1, 1, 1) }) }), { changes: LAB });
    add(g, '+ a white box inside the suspect region itself → still FAIL (safety check never downgraded)', r.result === 'FAIL' && has(r, 'white-fill', 'fail'), brief(r));
    r = await run(crossO, await crossE({ extra: (p, F) => p.drawText('HIDDEN', { x: 300, y: 300, size: 8, font: F.reg, color: P.rgb(1, 1, 1) }) }), { changes: LAB });
    add(g, '+ hidden (white) text → FAIL', r.result === 'FAIL' && has(r, 'hidden-text', 'fail'), brief(r));
    r = await run(crossO, await crossE({ extra: (p, F) => { p.pushOperators(P.pushGraphicsState(), P.setTextRenderingMode(P.TextRenderingMode.Invisible)); p.drawText('Billets :', { x: lab0.x, y: lab0.y, size: 9.9, font: F.bold }); p.pushOperators(P.popGraphicsState()); } }), { changes: LAB });
    add(g, '+ invisible text carrying the change\'s own value, inside its region → still FAIL', r.result === 'FAIL' && has(r, 'hidden-text', 'fail'), brief(r));
    r = await run(crossO, await crossE(), { changes: LAB.concat([chg('ticket:0:passenger', 'replace-text', 'مسافر')]) });
    add(g, '+ an Arabic modification → FAIL', r.result === 'FAIL' && check(r, 'areas').some((c) => c.result === 'fail' && /arabe/.test(c.detail)), brief(r));
    r = await run(crossO, await crossE({ addPages: 1 }), { changes: LAB });
    add(g, '+ a page added → FAIL (structure)', r.result === 'FAIL' && has(r, 'structure-pages', 'fail'), brief(r));
    r = await run(crossO, await crossE(), { changes: LAB, originalSha256: '0'.repeat(64) });
    add(g, '+ an original fingerprint mismatch → FAIL', r.result === 'FAIL' && has(r, 'fingerprint-import', 'fail'), brief(r));
    const UNK = [chg('ticket:7:amount', 'replace-amount', 100)];
    r = await run(orig, await build(BASE, { extra: (p, F) => p.drawText('1.00', { x: 300, y: 300, size: 7.9, font: F.reg }) }), { changes: UNK });
    add(g, 'unknown element: a text carrying its approved value → NOT VERIFIED, but its pixels elsewhere → FAIL', r.result === 'FAIL' && has(r, 'text-value-only', 'nv') && !has(r, 'text-outside', 'fail') && has(r, 'pixels', 'fail') && !has(r, 'pixels-unlocated', 'nv'), brief(r));
    r = await run(orig, await build(BASE, { cells: { 't1:5': { text: '31,000.00' } } }), { changes: UNK });
    add(g, 'unknown element + an unrelated changed digit → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await run(orig, await build(BASE, { borders: { 't1:3': { skip: true } } }), { changes: UNK });
    add(g, 'unknown element + an unrelated border removed → FAIL (no region: borders never downgraded)', r.result === 'FAIL' && has(r, 'shapes', 'fail'), brief(r));
    r = await run(ovlOrig, await build(BASE, { cells: { 'sv:0': { extraClip: [540, 0, 60, 842], text: '74,000.00' }, 'sv:3': { text: '98,900.01' } } }), { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    add(g, 'ambiguous cell + an unrelated amount changed elsewhere → FAIL', r.result === 'FAIL' && has(r, 'text-outside', 'fail') && has(r, 'text-unlocated', 'nv'), brief(r));
    // Fix A: a value carried by another element is reported on its own, "attributed by value only"
    const totItem = R1.pages[0].items.find((i, k) => i.s === '75,000.00' && R1.pages[0].cells[k].rect && R1.pages[0].cells[k].rect.y1 - R1.pages[0].cells[k].rect.y0 > 16);
    r = await run(ovlOrig, await build(BASE, { cells: { 'sv:0': { extraClip: [540, 0, 60, 842], text: '74,000.00' }, 'totaux': { skip: true } } }), { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    const vo = (r.valueOnly || []).find((v) => v.text === '75,000.00');
    add(g, 'duplicate value: the removed "Totaux" amount (same value as the unlocated "Billet" amount) is reported on its own as attributed by value only', !!vo && vo.page === 1 && Math.abs(vo.x - totItem.x) < 0.01 && Math.abs(vo.y - totItem.y) < 0.01 && vo.kind === 'disparu' && vo.changes.includes('summary:billet:amount') && check(r, 'text-value-only').some((c) => c.result === 'nv' && /attribué par valeur seulement/.test(c.detail) && /autre élément portant la même valeur/.test(c.detail) && /summary:billet:amount/.test(c.detail)), JSON.stringify(r.valueOnly));
    add(g, 'duplicate value: still never PASS; its pixels outside the suspect region keep their FAIL; Final blocked', r.result === 'FAIL' && has(r, 'pixels', 'fail') && r.allowsFinal === false, brief(r));
    r = await run(ovlOrig, await build(BASE, { cells: { 'sv:0': { extraClip: [540, 0, 60, 842], text: '74,000.00' } } }), { changes: [chg('summary:billet:amount', 'replace-amount', 7400000)] });
    add(g, 'no duplicate value involved → no value-only entry', (r.valueOnly || []).length === 0 && !has(r, 'text-value-only', 'nv'), JSON.stringify(r.valueOnly));
    // Fix B: an unlocated label whose crossed cell reaches the margin of the located "Billet" amount
    const wideO = await build(BASE, { cells: { 'sl:0': { h: 8, w: 86.5 } } });
    const wideE = (more = {}) => build(BASE, Object.assign({}, more, { cells: { 'sl:0': { h: 8, w: 86.5, text: 'Billets :' }, 'sv:0': { text: '74,000.00' } } }));
    const BOTH = [chg('summary:billet:label', 'replace-text', 'Billets :'), chg('summary:billet:amount', 'replace-amount', 7400000)];
    r = await run(wideO, await wideE(), { changes: BOTH });
    add(g, 'suspect region overlapping a located area\'s margin: set-up valid (one change located, one not), no failure, Final blocked', check(r, 'areas').some((c) => /traversée/.test(c.detail)) && has(r, 'replaced', 'pass') && !r.failures.length && r.result === 'NOT VERIFIED' && r.allowsFinal === false, brief(r));
    r = await run(wideO, await wideE({ extraAsync: img(svCell.x0 - 2.0, svCell.y0 + 2, 0.4, 0.6, 0) }), { changes: BOTH });
    add(g, 'a separate mark in that overlapping margin → FAIL (the margin rule of the located area wins)', r.result === 'FAIL' && has(r, 'margin', 'fail') && r.allowsFinal === false, brief(r));
    r = await run(wideO, await wideE({ extraAsync: img(svCell.x0 - 0.6, svCell.y0 + 2, 4, 0.6, 0) }), { changes: BOTH });
    add(g, 'a full-ink pixel connected to the located change in that overlapping margin → NOT VERIFIED (unclassifiable), not FAIL, not PASS', has(r, 'margin', 'nv') && !r.failures.length && r.result === 'NOT VERIFIED' && r.allowsFinal === false, brief(r));
    // ---------------- T. Ticket-row identification (duplicates, repeated values, baseline fallback) ----------------
    g = 'T. Ticket-row identification (exactly one row, never an area from a baseline)';
    const T0 = BASE.tickets[0];
    const tSpec = (tickets) => Object.assign({}, BASE, { tickets });
    const tRun = async (spec, mods, changes, edits) => run(await build(spec, mods), await build(spec, Object.assign({}, mods, { cells: Object.assign({}, mods.cells || {}, edits) })), { analysis: analysisOf(spec), changes });
    const noArea = (r) => !r.checks.some((c) => c.id === 'replaced' || c.id === 'placement');
    // a row not identified uniquely: the identification stays NOT VERIFIED, no area, no suspect region; the edit's pixels
    // are then unexplained and keep their FAIL (rule approved for elements not located: borders and pixels stay FAIL)
    const unidentified = (r, re) => check(r, 'areas').some((c) => c.result === 'nv' && re.test(c.detail)) && noArea(r) && r.result === 'FAIL' && r.checks.filter((c) => c.result === 'fail').every((c) => c.id === 'pixels') && r.allowsFinal === false;
    // the ticket-number cell of a row made "crossed" while its text keeps the row's baseline
    const crossNum = (row) => ({ [`t${row}:2`]: { h: 5, dy: 6 } });
    // 1. two identical rows
    const dupSpec = tSpec(BASE.tickets.concat([T0]));
    r = await tRun(dupSpec, {}, AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'two identical rows (same number, date and amount) → identification NOT VERIFIED (several possible locations), no area, unexplained pixels FAIL, Final blocked', unidentified(r, /plusieurs emplacements/), brief(r));
    // 2. refund row sharing the original's ticket number: each one identified on its own
    r = await tRun(BASE, {}, [chg('ticket:1:amount', 'replace-amount', 2900000)], { 't1:5': { text: '29,000.00' } });
    add(g, 'ticket sharing its number with its refund row: the original row (row 2) identified alone, area granted, no failure', !check(r, 'areas').length && has(r, 'replaced', 'pass') && !r.failures.length && r.result === 'NOT VERIFIED', brief(r));
    r = await tRun(BASE, {}, [chg('ticket:2:amount', 'replace-amount', -400000)], { 't2:5': { text: '-4,000.00' } });
    add(g, 'refund row sharing its number with the original ticket: the refund row (row 3) identified alone, area granted, no failure', !check(r, 'areas').length && has(r, 'replaced', 'pass') && !r.failures.length && r.result === 'NOT VERIFIED', brief(r));
    // 3. same date and amount, different ticket numbers
    const sameDA = tSpec(BASE.tickets.concat([Object.assign({}, T0, { num: '000-0000000009' })]));
    r = await tRun(sameDA, {}, AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'two rows with the same date and amount but different numbers: told apart by the number, no failure', !check(r, 'areas').length && has(r, 'replaced', 'pass') && !r.failures.length, brief(r));
    r = await tRun(sameDA, {}, AMT0, { 't3:5': { text: '48,000.00' } });
    add(g, '…and changing the other row\'s amount instead is not accepted as this change → FAIL', r.result === 'FAIL' && has(r, 'replaced', 'fail'), brief(r));
    // 4. identical row whose ticket-number cell is crossed: still counted as a duplicate
    r = await tRun(dupSpec, { cells: crossNum(3) }, AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'identical row whose ticket-number cell is crossed: counted with the cell-confirmed row → identification NOT VERIFIED, no area, Final blocked', unidentified(r, /plusieurs emplacements/), brief(r));
    // 5. baseline fallback while the edited field's own cell is valid: never an area
    r = await tRun(BASE, { cells: crossNum(0) }, AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'row identified only on its baseline (number cell crossed) while the amount cell is valid → reported, NO area, NOT VERIFIED', r.result === 'NOT VERIFIED' && check(r, 'areas').some((c) => c.result === 'nv' && /ligne de base seulement/.test(c.detail) && /aucune zone autorisée/.test(c.detail)) && noArea(r) && /^0 zone/.test(check(r, 'areas-count')[0].detail) && r.allowsFinal === false, brief(r));
    r = await tRun(BASE, { cells: crossNum(0) }, AMT0, { 't0:5': { text: '48,000.00' }, 't1:5': { text: '31,000.00' } });
    add(g, '…and an unrelated digit changed in another row still FAILS', r.result === 'FAIL' && has(r, 'text-outside', 'fail'), brief(r));
    r = await tRun(BASE, { cells: crossNum(0) }, [chg('ticket:0:row', 'remove')], { 't0:0': { skip: true }, 't0:1': { skip: true }, 't0:2': { skip: true, h: 5, dy: 6 }, 't0:3': { skip: true }, 't0:4': { skip: true }, 't0:5': { skip: true } });
    add(g, '…a whole-row removal identified on its baseline only → no area either, FAIL (the TRP text and its pixels stay unexplained)', r.result === 'FAIL' && noArea(r) && /^0 zone/.test(check(r, 'areas-count')[0].detail), brief(r));
    // 6. unrelated text with the same value on the same baseline
    const base0 = R1.pages[0].items.find((i) => i.s === '50,000.00');
    const sameLine = { extra: (p, F) => p.drawText('50,000.00', { x: 2, y: base0.y, size: 5, font: F.reg }) };
    r = await tRun(BASE, Object.assign({ cells: crossNum(0) }, sameLine), AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'same-baseline unrelated text: another "50,000.00" on the baseline → identification NOT VERIFIED, no area, Final blocked', unidentified(r, /plusieurs fois sur la ligne de base/), brief(r));
    const sameDate = { extra: (p, F) => p.drawText(T0.date, { x: 2, y: base0.y, size: 5, font: F.reg }) };
    r = await tRun(BASE, Object.assign({ cells: crossNum(0) }, sameDate), AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'same-baseline unrelated text: the same date repeated on the baseline → identification NOT VERIFIED, no area, Final blocked', unidentified(r, /plusieurs fois sur la ligne de base/), brief(r));
    r = await tRun(BASE, sameLine, AMT0, { 't0:5': { text: '48,000.00' } });
    add(g, 'cell-confirmed row: an unrelated same-value text on its baseline does not disturb it (area from its own cell only)', !check(r, 'areas').length && has(r, 'replaced', 'pass') && !r.failures.length, brief(r));

    // ---------------- R. Reporting (explanations only: never a decision) ----------------
    g = 'R. Reporting: identification and integrity statuses, unexplained differences, why Final is blocked';
    const el = (r, id) => (r.elements || []).find((e) => e.element === id);
    const texts = (r) => (r.unexplained || []).filter((u) => u.kind === 'text');
    const pixBox = (r) => (r.unexplained || []).filter((u) => u.kind === 'pixels' && u.where === 'hors zones');
    const covers = (b, it) => b.x0 <= it.x + it.w && b.x1 >= it.x && b.y0 <= it.y + it.size && b.y1 >= it.y - 0.3 * it.size;
    const blocked = (r, st, id) => r.finalBlockedBy.some((b) => b.status === st && b.check === id);
    const split = (r) => r.statuses.identification === 'NOT VERIFIED' && r.statuses.integrity === 'FAIL' && blocked(r, 'NOT VERIFIED', 'areas') && blocked(r, 'FAIL', 'pixels') && r.result === 'FAIL' && r.allowsFinal === false && /Final bloqué/.test(r.summary);
    const amt0 = R1.pages[0].items.find((i) => i.s === '50,000.00');
    const trp0 = R1.pages[0].items.find((i) => i.s === T0.trp && Math.abs(i.y - amt0.y) <= 0.02);
    add(g, 'verifier version 0.2.0, report schema unchanged', V.VERSION === '0.2.0' && V.SCHEMA === 'fly-verify-report/1', V.VERSION);
    // 1. two identical rows
    r = await tRun(dupSpec, {}, AMT0, { 't0:5': { text: '48,000.00' } });
    let e = el(r, 'ticket:0:amount');
    add(g, 'two identical rows: element "not-unique", no area, both candidate positions listed', e && e.identification === 'not-unique' && e.areaAuthorized === false && e.candidates.length === 2 && e.candidates.every((c) => c.page === 1), JSON.stringify(e));
    add(g, '…identification NOT VERIFIED and integrity FAIL reported separately; Final blocked by both', split(r), `${JSON.stringify(r.statuses)}; ${r.summary}`);
    add(g, '…the unexplained pixels are located (page 1, box in points covering the edited amount) and the pixel FAIL says no area was authorised', pixBox(r).length === 1 && pixBox(r)[0].page === 1 && covers(pixBox(r)[0].bbox, amt0) && /Aucune zone autorisée pour ticket:0:amount/.test(check(r, 'pixels').find((c) => c.result === 'fail').detail), JSON.stringify(pixBox(r)));
    // 2. the amount repeated on the baseline
    r = await tRun(BASE, Object.assign({ cells: crossNum(0) }, sameLine), AMT0, { 't0:5': { text: '48,000.00' } });
    e = el(r, 'ticket:0:amount');
    add(g, 'amount repeated on the baseline: element "baseline-ambiguous" with its baseline, no area; statuses split, Final blocked', e && e.identification === 'baseline-ambiguous' && e.areaAuthorized === false && Math.abs(e.baseline.y - amt0.y) <= 0.01 && split(r), `${JSON.stringify(e)}; ${r.summary}`);
    // 3. identical row whose ticket-number cell is crossed
    r = await tRun(dupSpec, { cells: crossNum(3) }, AMT0, { 't0:5': { text: '48,000.00' } });
    e = el(r, 'ticket:0:amount');
    add(g, 'identical row with a crossed number cell: element "not-unique", no area; statuses split, Final blocked', e && e.identification === 'not-unique' && e.areaAuthorized === false && split(r), `${JSON.stringify(e)}; ${r.summary}`);
    // 4. whole-row removal found on its baseline only: TRP reported precisely, still FAIL
    r = await tRun(BASE, { cells: crossNum(0) }, [chg('ticket:0:row', 'remove')], { 't0:0': { skip: true }, 't0:1': { skip: true }, 't0:2': { skip: true, h: 5, dy: 6 }, 't0:3': { skip: true }, 't0:4': { skip: true }, 't0:5': { skip: true } });
    e = el(r, 'ticket:0:row'); let tx = texts(r);
    add(g, 'whole-row removal on the baseline only: element "baseline-only", no area, reason says no area is authorised', e && e.identification === 'baseline-only' && e.areaAuthorized === false && /aucune zone autorisée/.test(e.reason) && Math.abs(e.baseline.y - amt0.y) <= 0.01, JSON.stringify(e));
    add(g, '…the TRP text disappearance is reported with page and position, linked to that row, and stays FAIL', !!trp0 && tx.length === 1 && tx[0].text === T0.trp && tx[0].change === 'disparu' && tx[0].page === 1 && Math.abs(tx[0].x - trp0.x) <= 0.01 && Math.abs(tx[0].y - trp0.y) <= 0.01 && tx[0].onBaselineOf === 'ticket:0:row' && check(r, 'text-outside').some((c) => c.result === 'fail' && c.detail.includes(`« ${T0.trp} » disparu`) && /aucune zone autorisée/.test(c.detail)), JSON.stringify(tx));
    add(g, '…its unexplained pixels stay FAIL, with a box in points covering the TRP text; Final blocked', has(r, 'pixels', 'fail') && pixBox(r).length === 1 && covers(pixBox(r)[0].bbox, trp0) && r.result === 'FAIL' && r.statuses.integrity === 'FAIL' && r.statuses.identification === 'NOT VERIFIED' && r.allowsFinal === false, `${JSON.stringify(pixBox(r))}; ${r.summary}`);
    // 5. baseline-only row plus an unrelated digit in another row
    r = await tRun(BASE, { cells: crossNum(0) }, AMT0, { 't0:5': { text: '48,000.00' }, 't1:5': { text: '31,000.00' } });
    tx = texts(r);
    add(g, 'baseline-only row plus an unrelated digit: the digit is listed with its own position, not linked to the row, and FAILS', r.result === 'FAIL' && tx.some((u) => u.text === '31,000.00' && u.change === 'ajouté' && u.page === 1 && Math.abs(u.y - amt0.y) > 1) && tx.every((u) => !u.onBaselineOf) && has(r, 'text-outside', 'fail') && r.allowsFinal === false, JSON.stringify(tx));
    // 6. located correct edit
    r = await run(orig, await amountEdit('48,000.00'), { changes: AMT0 });
    e = el(r, 'ticket:0:amount');
    add(g, 'located correct edit: element "located" with its area; identification PASS, integrity NOT VERIFIED (uncalibrated); nothing unexplained; Final blocked', e && e.identification === 'located' && e.areaAuthorized === true && r.statuses.identification === 'PASS' && r.statuses.integrity === 'NOT VERIFIED' && !r.unexplained.length && r.result === 'NOT VERIFIED' && r.allowsFinal === false && /Final bloqué/.test(r.summary), `${JSON.stringify(r.statuses)}; ${r.summary}`);
    // 7. located edit plus an unrelated digit
    r = await tRun(BASE, {}, AMT0, { 't0:5': { text: '48,000.00' }, 't1:5': { text: '31,000.00' } });
    tx = texts(r);
    add(g, 'located edit plus an unrelated digit: identification PASS, integrity FAIL, the digit listed with its position, Final blocked', el(r, 'ticket:0:amount').identification === 'located' && r.statuses.identification === 'PASS' && r.statuses.integrity === 'FAIL' && tx.some((u) => u.text === '31,000.00' && u.change === 'ajouté') && tx.some((u) => u.text === '30,000.00' && u.change === 'disparu') && r.result === 'FAIL' && r.allowsFinal === false, JSON.stringify(tx));
    // 8. consistency over every report produced so far in this run
    const worstOf = (l) => (l.some((c) => c.result === 'fail') ? 'FAIL' : l.some((c) => c.result === 'nv') ? 'NOT VERIFIED' : 'PASS');
    const IDC = new Set(['areas', 'unlocated', 'areas-count']);
    const bad = ALL.filter((x) => {
      const st = x.statuses; const fromChecks = worstOf(x.checks);
      const idS = worstOf(x.checks.filter((c) => IDC.has(c.id))), inS = worstOf(x.checks.filter((c) => !IDC.has(c.id)));
      const worstStatus = [st.identification, st.integrity].includes('FAIL') ? 'FAIL' : [st.identification, st.integrity].includes('NOT VERIFIED') ? 'NOT VERIFIED' : 'PASS';
      const fb = x.finalBlockedBy; const nonPass = x.checks.filter((c) => c.result !== 'pass');
      return !(x.result === fromChecks && x.allowsFinal === (fromChecks === 'PASS') && st.identification === idS && st.integrity === inS && worstStatus === x.result
        && fb.length === nonPass.length && nonPass.every((c, k) => fb[k].check === c.id && fb[k].status === (c.result === 'fail' ? 'FAIL' : 'NOT VERIFIED'))
        && (x.result === 'PASS') === !fb.length && (x.result === 'PASS' ? /Final autorisé/ : /Final bloqué/).test(x.summary)
        && (x.unexplained || []).every((u) => u.kind !== 'pixels' || (u.bbox && u.bbox.x1 > u.bbox.x0 && u.bbox.y1 > u.bbox.y0)));
    });
    add(g, `statuses, finalBlockedBy, summary and allowsFinal agree with the checks in every report of this run (${ALL.length} reports); Final blocked whenever any check is FAIL or NOT VERIFIED`, ALL.length >= 100 && !bad.length, bad.slice(0, 2).map(brief).join(' || '));

    g = 'U. Unlocated change (only its own suspect region becomes NOT VERIFIED)';
    const insecure = await openPage('insecure.test');
    r = await insecure.evaluate(([a, c]) => window.run(a, a, c), [B64(orig), { analysis: analysisOf(BASE), format: FMT, changes: [] }]);
    add(g, 'SHA-256 unavailable (page without a secure context) → NOT VERIFIED, never PASS, Final blocked', r.result === 'NOT VERIFIED' && has(r, 'fingerprint', 'nv') && r.originalSha256.before === null && r.allowsFinal === false, brief(r));
    await insecure.close();

    // ---------------- I. Real originals ----------------
    g = 'I. Real originals';
    if (process.argv.includes('--verify-private')) {
      const PRIV = C.privateDir(); const dir = path.join(PRIV, 'originals');
      for (const f of C.listPdfs(dir)) {
        const b = fs.readFileSync(f); const h0 = C.sha256(b);
        const rr = await run(b, b, { analysis: {} });
        add(g, `${path.basename(f)}: self-comparison PASS, original unchanged`, rr.result === 'PASS' && C.sha256(fs.readFileSync(f)) === h0, rr.result);
      }
    } else console.log('Group I (real originals): SKIPPED — needs the user\'s separate approval (--verify-private). No private file was read.');

    add('Run', 'no request left the test host', outside.length === 0, outside.slice(0, 3).join(' '));
    add('Run', 'no page error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } finally { await browser.close(); }
  const appAfter = C.appFileHashes();
  add('Run', 'Mode 1 files unchanged (engine.js, index.html, libraries)', JSON.stringify(appBefore) === JSON.stringify(appAfter));
  let last = '';
  for (const t of results) { if (t.group !== last) { console.log(`\n${t.group}`); last = t.group; } console.log(`  ${t.ok ? '✓' : '✗'} ${t.name}${t.detail && (!t.ok || /documented/.test(t.detail) || process.env.VERBOSE) ? `\n      ${t.detail}` : ''}`); }
  const passed = results.filter((t) => t.ok).length;
  console.log(`\nVerifier: ${passed}/${results.length} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
