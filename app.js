/*
 * Factures Fly dashboard (Phase 2, batch 4).
 *
 * Everything runs in this browser: files are never uploaded. Each invoice is analysed on its own
 * (analyzer.js), gets its own editing option, and its edit plan is validated (editplan.js) before
 * anything is applied. Mode 1 is applied by the unchanged legacy engine (engine.js), called exactly
 * as index.html calls it. The new options' PDF writer is not part of this batch.
 * The original bytes are never modified: every operation works on a copy.
 */
import('./pdf.min.mjs').then((pdfjs) => {
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).href;
  window.__pdfjs = pdfjs; window.dispatchEvent(new Event('pdfjs-ready'));
}).catch(() => { window.__pdfjsFailed = true; window.dispatchEvent(new Event('pdfjs-ready')); });

const Engine = window.FlyEngine(window.PDFLib, window.FlyFallbackFonts);
const Analyzer = window.FlyAnalyzer(window.PDFLib, Engine);
const Plan = window.FlyEditPlan;
const I18N = window.FlyI18n.strings;
const $ = (id) => document.getElementById(id);
const pdfjsReady = new Promise((res) => { if (window.__pdfjs || window.__pdfjsFailed) res(); else window.addEventListener('pdfjs-ready', res, { once: true }); });

const state = { items: [], selId: null, tab: 'analysis', lang: 'fr', langManual: false, seq: 0, busy: false };
window.__fly = state; // read-only view for the automated interface test
let downloads = null;
if (window.claude && typeof window.claude.use === 'function') window.claude.use('downloads').then((d) => { downloads = d; }).catch(() => {});

const t = (k) => (I18N[state.lang] && I18N[state.lang][k]) || I18N.fr[k] || k;
const fmt = (c) => { if (c === null || c === undefined) return '—'; const n = c < 0; const a = Math.abs(c); return (n ? '-' : '') + Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(a % 100).padStart(2, '0'); };
const outName = (n) => (/\.pdf$/i.test(n) ? n : n + '.pdf');
// DOM builder: text is always set with textContent, never parsed as HTML (invoice text is untrusted)
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}
const toast = (msg) => { const el = $('toast'); el.textContent = msg; el.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => (el.hidden = true), 4200); };

// ---------- language ----------
function setLang(code, manual) {
  if (!I18N[code]) return;
  state.lang = code; if (manual) state.langManual = true;
  document.documentElement.lang = code; document.documentElement.dir = I18N[code].dir;
  render();
}
function followInvoiceLanguage(it) {
  if (state.langManual || !it || !it.analysis) return;
  const c = it.analysis.language && it.analysis.language.code;
  if (I18N[c] && c !== state.lang) setLang(c, false);
}

// ---------- files in ----------
async function addFiles(list) {
  let n = 0;
  for (const f of [...list]) {
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { toast(`${f.name} ${t('notPdf')}`); continue; }
    if (state.items.some((it) => it.name === f.name && it.size === f.size)) continue;
    const it = { id: ++state.seq, name: f.name, size: f.size, bytes: new Uint8Array(await f.arrayBuffer()), status: 'analyzing', analysis: null, sel: null, plan: null, out: null, outPlan: null, msg: '', visual: null };
    state.items.push(it); n++;
  }
  if (n) toast(`${n} ${t('filesAdded')}`);
  render();
  for (const it of state.items.filter((x) => x.status === 'analyzing')) {
    try { it.analysis = await Analyzer.analyzeInvoice(it.bytes.slice()); it.status = it.analysis.status; }
    catch (e) { it.status = 'error'; it.msg = String(e && e.message || e); }
    it.sel = defaultSelection(it.analysis);
    refreshPlan(it);
    if (!state.selId) { state.selId = it.id; followInvoiceLanguage(it); }
    render();
  }
}
function defaultSelection(A) {
  // the analyser's recommendation is only a starting point: the user can change everything
  const rec = A && A.recommendation;
  if (rec && rec.base === 'mode1') return { option: 'mode1' };
  if (rec && rec.base === 'new-options') return { option: 'new', consolidateServices: true, labels: { services: '', tickets: '' }, annex: undefined, layoutAfterRemoval: undefined, reviewValidated: false };
  return { option: null, labels: { services: '', tickets: '' } };
}
function refreshPlan(it) { it.plan = it.analysis ? Plan.buildPlan(it.analysis, it.sel || {}) : null; }

// ---------- Mode 1 (unchanged legacy engine) ----------
async function renderPage(bytes, pageIndex, scale) {
  const task = window.__pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(pageIndex + 1); const vp = page.getViewport({ scale });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    return { c, vp };
  } finally { task.destroy(); }
}
// same pixel comparison as the legacy interface: nothing may change outside the edited zone
async function pixelCheck(orig, out, plan) {
  await pdfjsReady; if (!window.__pdfjs) return { skipped: true };
  const pi = plan.pageIndex, z = plan.zone, pad = 4, scale = 1.25;
  const A = await renderPage(orig, pi, scale), B = await renderPage(out, pi, scale);
  if (A.c.width !== B.c.width || A.c.height !== B.c.height) return { ok: false, n: -1 };
  const [x0, y0] = A.vp.convertToViewportPoint(z.x - pad, z.y + z.h + pad), [x1, y1] = A.vp.convertToViewportPoint(z.x + z.w + pad, z.y - pad);
  const da = A.c.getContext('2d').getImageData(0, 0, A.c.width, A.c.height).data, db = B.c.getContext('2d').getImageData(0, 0, B.c.width, B.c.height).data;
  const W = A.c.width; let n = 0;
  for (let i = 0; i < da.length; i += 4) {
    const p = i / 4, x = p % W, y = (p / W) | 0;
    if (x >= Math.min(x0, x1) && x <= Math.max(x0, x1) && y >= Math.min(y0, y1) && y <= Math.max(y0, y1)) continue;
    if (Math.abs(da[i] - db[i]) > 40 || Math.abs(da[i + 1] - db[i + 1]) > 40 || Math.abs(da[i + 2] - db[i + 2]) > 40) n++;
  }
  return { ok: n <= 4, n };
}
async function applyItem(it) {
  if (!it.plan || it.plan.status !== 'ready' || it.plan.engine !== 'mode1') return;
  it.status = 'busy'; it.msg = ''; render();
  await new Promise((r) => setTimeout(r, 0));
  try {
    const r = await Engine.processInvoice(it.bytes.slice());
    const px = await pixelCheck(it.bytes, r.bytes, r.plan);
    if (!px.skipped && !px.ok) { it.status = 'flag'; it.out = null; it.visual = 'fail'; it.msg = t('visualFail'); }
    else { it.out = r.bytes; it.outPlan = r.plan; it.status = 'edited'; it.visual = px.skipped ? 'skip' : 'ok'; }
  } catch (e) {
    it.status = e && e.flag ? 'flag' : 'error'; it.out = null;
    it.msg = e && e.message ? e.message : String(e);
  }
  render();
}
async function applyAll() {
  if (state.busy) return; state.busy = true; render();
  for (const it of state.items) if (it.status !== 'edited' && it.plan && it.plan.status === 'ready' && it.plan.engine === 'mode1') await applyItem(it);
  state.busy = false; render();
}

// ---------- downloads ----------
async function save(filename, data) {
  const blob = new Blob([data], { type: filename.endsWith('.zip') ? 'application/zip' : 'application/pdf' });
  if (downloads) {
    try { await downloads.save({ filename, data: blob }); return true; }
    catch (e) { if (e && (e.code === 'declined' || e.code === 'rate_limited' || e.code === 'host_unavailable')) return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); return true;
}
const CRC = (() => { const tb = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; tb[n] = c >>> 0; } return tb; })();
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function makeZip(files) { // stored ZIP, UTF-8 names
  const enc = new TextEncoder(); const parts = [], central = []; let off = 0;
  const d = new Date(); const dt = ((d.getFullYear() - 1980) << 25) | ((d.getMonth() + 1) << 21) | (d.getDate() << 16) | (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const used = new Set();
  for (const f of files) {
    let nm = f.name; let k = 2; while (used.has(nm)) nm = f.name.replace(/\.pdf$/i, '') + ` (${k++}).pdf`; used.add(nm);
    const name = enc.encode(nm), crc = crc32(f.data), sz = f.data.length;
    const hd = new DataView(new ArrayBuffer(30)); hd.setUint32(0, 0x04034b50, true); hd.setUint16(4, 20, true); hd.setUint16(6, 0x0800, true); hd.setUint32(10, dt, true); hd.setUint32(14, crc, true); hd.setUint32(18, sz, true); hd.setUint32(22, sz, true); hd.setUint16(26, name.length, true);
    parts.push(new Uint8Array(hd.buffer), name, f.data);
    const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint32(12, dt, true); c.setUint32(16, crc, true); c.setUint32(20, sz, true); c.setUint32(24, sz, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), name); off += 30 + name.length + sz;
  }
  const cs = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cs, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
async function downloadZip() {
  const done = state.items.filter((i) => i.status === 'edited' && i.out);
  if (!done.length) return;
  const zip = new Uint8Array(await makeZip(done.map((i) => ({ name: outName(i.name), data: i.out }))).arrayBuffer());
  const d = new Date(); await save(`Factures_modifiees_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.zip`, zip);
}

// ---------- rendering ----------
// the badge follows the plan: an invoice is "ready" only when its edit plan is ready
const shownStatus = (it) => (it.status === 'ok' && it.plan && it.plan.status !== 'ready' ? (it.plan.status === 'blocked' ? 'review' : 'decide') : it.status);
const badge = (st) => h('span', { class: `badge b-${st}`, text: t('st_' + st) });
function render() {
  document.title = `${t('title')} — ${t('subtitle')}`;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === state.lang));
  $('lang-mode').textContent = state.langManual ? t('langManual') : t('langAuto');
  const I = state.items;
  $('s-total').textContent = I.length; $('s-ready').textContent = I.filter((i) => shownStatus(i) === 'ok').length;
  $('s-review').textContent = I.filter((i) => !['ok', 'edited', 'analyzing', 'busy'].includes(shownStatus(i))).length; $('s-edited').textContent = I.filter((i) => i.status === 'edited').length;
  $('zip').disabled = state.busy || !I.some((i) => i.status === 'edited');
  $('apply-all').disabled = state.busy || !I.some((i) => i.status !== 'edited' && i.plan && i.plan.status === 'ready' && i.plan.engine === 'mode1');
  $('clear').disabled = state.busy || !I.length;
  const list = $('list'); list.replaceChildren();
  if (!I.length) list.append(h('p', { class: 'muted', text: t('empty') }));
  for (const it of I) {
    const A = it.analysis; const doc = A && A.document;
    list.append(h('button', { class: 'inv' + (it.id === state.selId ? ' sel' : ''), type: 'button', 'data-id': it.id, onclick: () => { state.selId = it.id; followInvoiceLanguage(it); render(); } },
      h('span', { class: 'inv-name', text: it.name }),
      h('span', { class: 'inv-meta', text: doc && doc.invoiceNumber ? `${t('invoiceNo')} ${doc.invoiceNumber} · ${doc.invoiceDate || ''}` : '' }),
      badge(shownStatus(it))));
  }
  renderWorkspace();
}
function renderWorkspace() {
  const ws = $('ws-body'); ws.replaceChildren();
  const it = state.items.find((i) => i.id === state.selId);
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === state.tab));
  if (!it) { ws.append(h('p', { class: 'muted', text: t('selectInvoice') })); return; }
  ws.append(h('div', { class: 'ws-head' }, h('strong', { text: it.name }), badge(shownStatus(it))));
  if (it.msg) ws.append(h('p', { class: 'alert', text: it.msg }));
  if (!it.analysis) return;
  ({ analysis: viewAnalysis, options: viewOptions, validation: viewValidation, compare: viewCompare })[state.tab](ws, it);
}
const table = (heads, rows) => h('div', { class: 'tw' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', { text: x })))), h('tbody', {}, rows.map((r) => h('tr', { class: r.cls || null }, r.cells.map((c, i) => h('td', { class: typeof c === 'number' || (i === r.cells.length - 1 && r.num) ? 'num' : null, text: c })))))));
const section = (title, ...kids) => h('section', { class: 'card' }, h('h3', { text: title }), ...kids);
function viewAnalysis(ws, it) {
  const A = it.analysis; const d = A.document || {};
  ws.append(section(t('recommendation'), h('p', { text: A.recommendation ? A.recommendation.reason : '—' }), h('p', { class: 'muted small', text: t('analysisLangNote') })));
  ws.append(h('div', { class: 'facts' }, [
    [t('invoiceNo'), d.invoiceNumber || '—'], [t('date'), d.invoiceDate || '—'], [t('client'), d.client ? d.client.name : '—'],
    [t('lang'), `${(A.language.code || '—').toUpperCase()} (${t('conf_' + A.language.confidence)})`], [t('layout'), `${A.layout.id || '—'}`], [t('pages'), A.file.pages || '—'], [t('confidence'), A.confidence ? t('conf_' + A.confidence) : '—'],
  ].map(([k, v]) => h('div', { class: 'fact' }, h('span', { text: k }), h('strong', { text: String(v) })))));
  if (A.tickets) {
    const T = A.tickets;
    ws.append(section(`${t('tickets')} (${T.counts.tickets}) · ${t('refunds')} (${T.counts.refunds})`,
      table([t('colDate'), t('colTicket'), t('colPassenger'), t('colRoute'), t('colAmount')], T.rows.map((r) => ({ cls: r.kind === 'refund' ? 'refund' : null, num: true, cells: [r.date, r.ticketNumber, r.passenger, r.destination, r.amountText] }))),
      h('p', { class: 'small', text: `${t('computed')} : ${fmt(T.computedTotal)} · ${t('printed')} : ${fmt(T.printedTotal)}` })));
  }
  if (A.services) {
    ws.append(section(t('services'), table([t('colDate'), t('colType'), t('colDetail'), t('colAmount')], A.services.rows.map((r) => ({ num: true, cls: r.manualHandling ? 'manual' : null, cells: [r.date, r.manualHandling ? `⚠ ${t('ticketManual')}` : r.type, r.description, r.amountText] }))),
      h('p', { class: 'small', text: `${t('computed')} : ${fmt(A.services.computedTotal)}` })));
  }
  if (A.summary) ws.append(section(t('summary'), table([t('colLabel'), t('colAmount')], Object.values(A.summary.rows).map((r) => ({ num: true, cells: [r.label, r.amountText || '—'] }))),
    A.amountInWords ? h('p', { class: 'small', text: `${t('words')} : ${A.amountInWords.text}` }) : null));
  ws.append(section(t('checks'), h('ul', { class: 'checks' }, A.checks.map((c) => h('li', { class: 'c-' + c.status }, h('span', { class: 'pill', text: t('check_' + c.status) }), ` ${c.label} — ${c.detail}`)))));
  if (A.warnings.length) ws.append(section(t('warnings'), h('ul', { class: 'warns' }, A.warnings.map((w) => h('li', { class: 'w-' + w.level, text: w.text })))));
  if (A.confirmations.length) ws.append(section(t('confirmations'), h('ul', {}, A.confirmations.map((c) => h('li', { text: c })))));
}
function viewOptions(ws, it) {
  const s = it.sel; const upd = (f) => { f(s); refreshPlan(it); render(); };
  const radio = (val, label, hint) => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'opt', value: val, checked: s.option === val, onchange: () => upd((x) => { x.option = val; }) }), h('span', {}, h('strong', { text: label }), hint ? h('small', { text: hint }) : null));
  const sel = (id, label, cur, values) => h('label', { class: 'field' }, h('span', { text: label }), h('select', { id, onchange: (e) => upd((x) => { x[id] = e.target.value || undefined; }) }, values.map(([v, l]) => h('option', { value: v, selected: (cur || '') === v, text: l }))));
  const newOn = s.option === 'new';
  ws.append(section(t('optTitle'),
    radio('mode1', t('optMode1'), t('optMode1Hint')),
    radio('new', t('optNew')),
    h('fieldset', { class: 'sub', disabled: !newOn },
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'opt-consolidate', checked: !!s.consolidateServices, onchange: (e) => upd((x) => { x.consolidateServices = e.target.checked; }) }), t('optConsolidate')),
      h('label', { class: 'field' }, h('span', { text: t('optLabelServices') }), h('input', { type: 'text', id: 'opt-label-services', value: (s.labels && s.labels.services) || '', onchange: (e) => upd((x) => { x.labels = { ...x.labels, services: e.target.value }; }) })),
      h('label', { class: 'field' }, h('span', { text: t('optLabelTickets') }), h('input', { type: 'text', id: 'opt-label-tickets', value: (s.labels && s.labels.tickets) || '', onchange: (e) => upd((x) => { x.labels = { ...x.labels, tickets: e.target.value }; }) })),
      h('p', { class: 'small muted', text: t('optLabelHint') }),
      sel('annex', t('optAnnex'), s.annex, [['', t('annex_unset')], ['none', t('annex_none')], ['page', t('annex_page')], ['separate', t('annex_separate')]]),
      sel('layoutAfterRemoval', t('optLayout'), s.layoutAfterRemoval, [['', t('layout_unset')], ['blank', t('layout_blank')], ['move-up', t('layout_moveup')]]),
      h('label', { class: 'chk disabled' }, h('input', { type: 'checkbox', disabled: true }), h('span', {}, t('optCommission'), h('small', { text: t('optCommissionPending') })))),
    h('label', { class: 'chk' }, h('input', { type: 'checkbox', id: 'opt-review', checked: !!s.reviewValidated, onchange: (e) => upd((x) => { x.reviewValidated = e.target.checked; }) }), t('optReview'))));
  ws.append(planCard(it));
}
function planCard(it) {
  const P = it.plan; if (!P) return null;
  const mode1Ready = P.status === 'ready' && P.engine === 'mode1';
  return section(`${t('planStatus')} : ${t('plan_' + P.status)}`,
    P.blockers.length ? h('div', {}, h('h4', { text: t('blockers') }), h('ul', { class: 'warns' }, P.blockers.map((b) => h('li', { class: 'w-review', text: b })))) : null,
    P.decisionsNeeded.length ? h('div', {}, h('h4', { text: t('decisions') }), h('ul', { class: 'warns' }, P.decisionsNeeded.map((b) => h('li', { class: 'w-warning', text: b })))) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', type: 'button', id: 'apply-one', disabled: !mode1Ready || state.busy || it.status === 'edited', onclick: () => applyItem(it), text: t('applyMode1') }),
      P.engine === 'new-options' ? h('p', { class: 'small muted', text: t('applyNewPending') }) : null,
      it.out ? h('button', { class: 'btn', type: 'button', id: 'download-one', onclick: () => save(outName(it.name), it.out), text: t('download') }) : null));
}
function viewValidation(ws, it) {
  const P = it.plan; if (!P) return;
  ws.append(planCard(it));
  if (P.changes.length) ws.append(section(t('changes'), h('ul', {}, P.changes.map((c) => h('li', { text: `${c.what}${c.label ? ' : « ' + c.label + ' »' : ''}${c.amount !== undefined ? ' — ' + fmt(c.amount) : ''}${c.detail ? ' (' + c.detail + ')' : ''}` })))));
  if (P.preserved.length) ws.append(section(t('preserved'), h('ul', { class: 'cols' }, P.preserved.map((p) => h('li', { text: `${p.what} — ${fmt(p.amount)}` })))));
  if (P.checks.length) ws.append(section(t('planChecks'), h('ul', { class: 'checks' }, P.checks.map((c) => h('li', { class: 'c-' + c.status }, h('span', { class: 'pill', text: t('check_' + c.status) }), ` ${c.label} — ${c.detail}`)))));
  if (P.warnings.length) ws.append(section(t('warnings'), h('ul', { class: 'warns' }, P.warnings.map((w) => h('li', { class: 'w-warning', text: w })))));
  if (it.visual) ws.append(h('p', { class: 'small', text: t(it.visual === 'ok' ? 'visualOk' : it.visual === 'fail' ? 'visualFail' : 'visualSkip') }));
}
function viewCompare(ws, it) {
  const grid = h('div', { class: 'compare' }, h('figure', {}, h('figcaption', { text: t('original') }), h('div', { class: 'pv', id: 'pv-orig' })), h('figure', {}, h('figcaption', { text: t('edited') }), h('div', { class: 'pv', id: 'pv-out' })));
  ws.append(grid);
  const token = (viewCompare.token = {});
  (async () => {
    await pdfjsReady;
    if (!window.__pdfjs) { $('pv-orig').textContent = t('renderOff'); return; }
    const put = async (id, bytes) => { const r = await renderPage(bytes, 0, 1.4); if (viewCompare.token === token && $(id)) $(id).replaceChildren(r.c); };
    await put('pv-orig', it.bytes);
    if (it.out) await put('pv-out', it.out); else if ($('pv-out')) $('pv-out').textContent = t('noEdited');
  })().catch(() => { if ($('pv-orig')) $('pv-orig').textContent = t('renderOff'); });
}

// ---------- wiring ----------
$('pick').onclick = () => $('file').click();
$('file').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
const dz = $('drop');
['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
dz.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); });
for (const b of document.querySelectorAll('[data-lang]')) b.onclick = () => setLang(b.dataset.lang, true);
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => { state.tab = b.dataset.tab; render(); };
$('apply-all').onclick = applyAll;
$('zip').onclick = downloadZip;
$('clear').onclick = () => { for (const it of state.items) { it.bytes = null; it.out = null; } state.items.length = 0; state.selId = null; render(); toast(t('cleared')); };
$('ver').textContent = `engine ${Engine.ENGINE_VERSION} · analyser ${Analyzer.VERSION} · plan ${Plan.VERSION}`;
setLang('fr', false);
