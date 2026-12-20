/*
 * Factures Fly: read-only verification of an edited invoice against its original (Phase 2, batch 3c-1).
 *
 * Strictly read-only. It reads PDFs with pdf.js only (passed in by the caller), never loads pdf-lib,
 * never writes, repairs or saves a PDF, and uses no network or storage. Its inputs are copied before
 * pdf.js sees them, and the original's SHA-256 is checked before and after every run.
 *
 * Result: PASS (every required check performed and passed, nothing unexplained), FAIL (an unexplained
 * difference or a broken safety rule) or NOT VERIFIED (a check missing, ambiguous, unsupported, incomplete
 * or not yet calibrated). Only PASS may let an invoice edited with the new options reach Final.
 *
 * The permitted areas are computed here, from the original and the approved change list. An area
 * declared by the writer is never trusted: a declared area larger than the computed one is a FAIL.
 * Thresholds are fixed (CLAUDE.md, docs/approvals.md) and can only be changed with the user's approval.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FlyVerify = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const VERSION = '0.3.0';
  const SCHEMA = 'fly-verify-report/1';
  const THRESHOLDS = Object.freeze({ dpi: 150, unchangedPt: 0.01, pageSizePt: 0.01, marginPt: 1.5, marginAcceptPx: 2, pixelsBeyondMargin: 0, alignXPt: 0.5, baselinePt: 0.25, fitPaddingPt: 0.5, leftoverInkPx: 0 });
  // A check whose threshold is not calibrated on real data can FAIL, but never PASS (it gives NOT VERIFIED).
  const CALIBRATED = Object.freeze({ fingerprint: true, structure: true, cells: true, unchangedText: true, unchangedShapes: true, hiddenText: true, pixelsBeyondMargin: true, marginClassification: true, newTextPlacement: true, glyphs: true, leftoverInk: false, annexFormat: false });
  const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
  const E = 0.01; // geometric comparison tolerance (pt) for cells and areas

  // ---------- small helpers ----------
  async function sha256(bytes) {
    const c = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto : (typeof require === 'function' ? require('crypto').webcrypto : null);
    if (!c || !c.subtle) return null;
    const d = await c.subtle.digest('SHA-256', bytes.slice());
    return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const tp = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const boxOf = (it) => ({ x0: it.x, x1: it.x + it.w, y0: it.y - 0.25 * it.size, y1: it.y + 0.95 * it.size });
  const inside = (b, r, tol = E) => b.x0 >= r.x0 - tol && b.x1 <= r.x1 + tol && b.y0 >= r.y0 - tol && b.y1 <= r.y1 + tol;
  const overlaps = (b, r) => b.x0 < r.x1 && b.x1 > r.x0 && b.y0 < r.y1 && b.y1 > r.y0;
  const sameRect = (a, b, tol = E) => ['x0', 'y0', 'x1', 'y1'].every((k) => Math.abs(a[k] - b[k]) <= tol);
  // a straight, axis-aligned stroked line (Fly draws each cell side as one)
  const isLine = (sh) => sh.kind === 'stroke' && !sh.rect && (sh.bbox.y1 - sh.bbox.y0 < E || sh.bbox.x1 - sh.bbox.x0 < E);
  // the lines on the sides of a cell drawn as 4 separate lines, each inset by half its width from the cell's clip
  function sideLines(shapes, C) {
    const near = (a, b) => Math.abs(a - b) <= 0.02;
    return shapes.filter((l) => isLine(l) && (() => { const h = l.lw / 2, r = l.bbox;
      if (r.y1 - r.y0 < E) return (near(r.y0, C.y0 + h) || near(r.y0, C.y1 - h)) && near(r.x0, C.x0 + h) && near(r.x1, C.x1 - h);
      return (near(r.x0, C.x0 + h) || near(r.x0, C.x1 - h)) && near(r.y0, C.y0 + h) && near(r.y1, C.y1 - h); })());
  }
  const area = (r) => (r.x1 - r.x0) * (r.y1 - r.y0);
  const union = (rs) => ({ x0: Math.min(...rs.map((r) => r.x0)), y0: Math.min(...rs.map((r) => r.y0)), x1: Math.max(...rs.map((r) => r.x1)), y1: Math.max(...rs.map((r) => r.y1)) });
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  function formatCents(c, fmt) {
    const f = fmt || { thousands: ',', decimal: '.' }; const neg = c < 0; const a = Math.abs(c);
    return (neg ? '-' : '') + Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, f.thousands || '') + f.decimal + String(a % 100).padStart(2, '0');
  }
  function isWhite(args) {
    if (!args) return false; const a = Array.from(args);
    if (typeof a[0] === 'string') return /^#?f{6}$/i.test(a[0]);
    if (a.length === 3) return a.every((v) => v === 255) || a.every((v) => v === 1);
    if (a.length === 1) return a[0] === 1 || a[0] === 255;
    return false;
  }

  // ---------- reading (pdf.js only) ----------
  async function readDocument(pdfjs, bytes, opts = {}) {
    const N = Object.fromEntries(Object.entries(pdfjs.OPS).map(([k, v]) => [v, k]));
    const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, stopAtErrors: true, fontExtraProperties: true }); // keeps each embedded font program readable (glyph check)
    const doc = await task.promise;
    const out = { pages: [], info: {}, pdfjs: pdfjs.version || '?' };
    try {
      try { const md = await doc.getMetadata(); out.info = md && md.info ? Object.fromEntries(Object.entries(md.info).filter(([, v]) => typeof v !== 'object')) : {}; } catch (e) { out.info = {}; }
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const P = { index: p - 1, view: Array.from(page.view), rotate: page.rotate, items: [], shapes: [], hiddenShows: 0, shapesOk: true, fontsOk: true, pixels: null, renderOk: false };
        let ol = null;
        try { if ((opts.unavailable || []).includes('shapes')) throw new Error('unavailable'); ol = await page.getOperatorList(); } catch (e) { P.shapesOk = false; }
        P.shows = []; // text instructions with their glyphs, as pdf.js decoded them (glyph check)
        if (ol) {
          let ctm = [1, 0, 0, 1, 0, 0]; const stack = []; let pendingClip = false;
          let tm = [1, 0, 0, 1, 0, 0], tlm = tm, tfont = null, tsize = 0, leading = 0;
          let gs = { lw: 1, stroke: null, fill: null, mode: 0, dash: null };
          ol.fnArray.forEach((f, i) => {
            const n = N[f]; const a = ol.argsArray[i];
            if (n === 'save') stack.push({ ctm: ctm.slice(), gs: { ...gs } });
            else if (n === 'restore') { const s = stack.pop(); if (s) { ctm = s.ctm; gs = s.gs; } }
            else if (n === 'transform') ctm = mul(ctm, a);
            else if (n === 'setLineWidth') gs.lw = a[0];
            else if (n === 'setDash') gs.dash = JSON.stringify(a);
            else if (/^setStroke/.test(n)) gs.stroke = JSON.stringify(Array.from(a || []));
            else if (/^setFill/.test(n)) { gs.fill = JSON.stringify(Array.from(a || [])); gs.fillWhite = isWhite(a); }
            else if (n === 'setTextRenderingMode') gs.mode = a[0];
            else if (n === 'clip' || n === 'eoClip') pendingClip = true;
            else if (n === 'beginText') { tm = tlm = [1, 0, 0, 1, 0, 0]; }
            else if (n === 'setFont') { tfont = a[0]; tsize = a[1]; }
            else if (n === 'setLeading') leading = a[0];
            else if (n === 'moveText' || n === 'setLeadingMoveText') { if (n === 'setLeadingMoveText') leading = -a[1]; tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]); tm = tlm; }
            else if (n === 'setTextMatrix') { tlm = Array.from(a).slice(0, 6); tm = tlm; }
            else if (n === 'nextLine') { tlm = mul(tlm, [1, 0, 0, 1, 0, -leading]); tm = tlm; }
            else if (/^showText|^showSpacedText|^nextLineShowText|^nextLineSetSpacingShowText/.test(n)) {
              if (gs.mode === 3 || gs.mode === 7 || gs.fillWhite) P.hiddenShows++;
              if (/^nextLine/.test(n)) { tlm = mul(tlm, [1, 0, 0, 1, 0, -leading]); tm = tlm; }
              const arr = Array.from((n === 'showText' || n === 'showSpacedText' ? a[0] : a[a.length - 1]) || []);
              const glyphs = arr.filter((g) => g && typeof g === 'object').map((g) => ({ code: g.originalCharCode, u: g.unicode, fc: g.fontChar, w: g.width, inFont: !!g.isInFont, space: !!g.isSpace }));
              const o = tm ? tp(mul(ctm, tm), 0, 0) : [NaN, NaN];
              P.shows.push({ loaded: tfont, size: tsize, x: o[0], y: o[1], glyphs });
              tm = null; // position after a show is not tracked: a following show without repositioning is not attributable
            }
            else if (n === 'constructPath') {
              const paint = N[a[0]] || String(a[0]); const mm = a[2]; const data = a[1] && a[1][0] ? Array.from(a[1][0]) : [];
              if (!mm || mm.length !== 4) { pendingClip = false; return; }
              const c = [tp(ctm, mm[0], mm[1]), tp(ctm, mm[2], mm[3]), tp(ctm, mm[0], mm[3]), tp(ctm, mm[2], mm[1])];
              const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
              const bbox = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
              const rect = ctm[1] === 0 && ctm[2] === 0 && isRectPath(data);
              const base = { bbox, rect, lw: gs.lw * Math.hypot(ctm[0], ctm[1]), stroke: gs.stroke, fill: gs.fill, dash: gs.dash };
              if (pendingClip) P.shapes.push({ ...base, kind: 'clip' });
              if (paint !== 'endPath') P.shapes.push({ ...base, kind: paint, white: gs.fillWhite && /fill/i.test(paint) });
              pendingClip = false;
            }
          });
        }
        const fp = new Map();
        for (const sh of P.shows) {
          if (!sh.x && sh.x !== 0) continue;
          if (!fp.has(sh.loaded)) { let v = null; try { const fo = page.commonObjs.get(sh.loaded); v = fo && fo.data && fo.data.length ? { name: fo.name, sha: await sha256(new Uint8Array(fo.data)) } : null; } catch (e) { v = null; } fp.set(sh.loaded, v); }
          const v = fp.get(sh.loaded); sh.font = v ? v.name : null; sh.fp = v ? v.sha : null;
        }
        P.shows = P.shows.filter((sh) => Number.isFinite(sh.x) && Number.isFinite(sh.y));
        const tc = await page.getTextContent();
        for (const it of tc.items) {
          if (!it.str || !it.str.trim()) continue;
          let font = '?'; try { const fo = page.commonObjs.get(it.fontName); font = (fo && fo.name) || '?'; } catch (e) { font = '?'; }
          if (font === '?') P.fontsOk = false;
          P.items.push({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, size: Math.hypot(it.transform[0], it.transform[1]), font, rotated: it.transform[1] !== 0 || it.transform[2] !== 0 });
        }
        if (!(opts.unavailable || []).includes('render')) {
          try {
            const scale = THRESHOLDS.dpi / 72; const vp = page.getViewport({ scale });
            const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : null);
            if (canvas) {
              canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
              const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
              P.pixels = { d: ctx.getImageData(0, 0, canvas.width, canvas.height).data, W: canvas.width, H: canvas.height, scale };
              P.renderOk = true;
            }
          } catch (e) { P.renderOk = false; }
        }
        out.pages.push(P);
      }
    } finally { await task.destroy(); }
    return out;
  }
  function isRectPath(d) { // moveTo + 3 lineTo + closePath, axis-aligned (or moveTo + 4 lineTo back to start)
    const pts = []; let i = 0; let closed = false;
    while (i < d.length) { const op = d[i]; if (op === 0 || op === 1) { pts.push([d[i + 1], d[i + 2]]); i += 3; } else if (op === 4) { closed = true; i += 1; } else return false; }
    if (pts.length === 5 && Math.abs(pts[4][0] - pts[0][0]) < 1e-9 && Math.abs(pts[4][1] - pts[0][1]) < 1e-9) { pts.pop(); closed = true; }
    if (pts.length !== 4 || !closed) return false;
    for (let k = 0; k < 4; k++) { const [a, b] = [pts[k], pts[(k + 1) % 4]]; if (Math.abs(a[0] - b[0]) > 1e-9 && Math.abs(a[1] - b[1]) > 1e-9) return false; }
    return true;
  }

  // ---------- cells: only from a clipping rectangle or a drawn rectangle; never inferred ----------
  function cellOf(page, it) {
    const b = boxOf(it); const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const pageArea = (page.view[2] - page.view[0]) * (page.view[3] - page.view[1]);
    const containsC = (s) => s.rect && s.bbox.x0 <= cx && cx <= s.bbox.x1 && s.bbox.y0 <= cy && cy <= s.bbox.y1 && area(s.bbox) < 0.9 * pageArea;
    let cand = page.shapes.filter((s) => s.kind === 'clip' && containsC(s)); let via = 'clip';
    if (!cand.length) { cand = page.shapes.filter((s) => s.kind !== 'clip' && containsC(s)); via = 'border'; }
    if (!cand.length) return { status: 'none' };
    const nests = (o, i) => o.x0 <= i.x0 + E && o.y0 <= i.y0 + E && o.x1 >= i.x1 - E && o.y1 >= i.y1 - E;
    const minimal = cand.filter((r) => !cand.some((o) => o !== r && nests(r.bbox, o.bbox) && area(o.bbox) < area(r.bbox) - 1e-6));
    const distinct = minimal.filter((r, i) => minimal.findIndex((o) => sameRect(o.bbox, r.bbox)) === i);
    if (distinct.length !== 1) return { status: 'ambiguous', rects: distinct.map((d) => d.bbox) };
    const c = distinct[0].bbox;
    if (!inside(b, c)) return { status: 'crossing', rect: c };
    return { status: 'ok', rect: c, via };
  }

  // ---------- permitted areas, computed from the original and the approved changes ----------
  function locateAreas(orig, input) {
    const page = orig.pages[0]; const A = input.analysis || {}; const fmt = input.format;
    const areas = []; const problems = []; let cur = null; // problems: {result:'nv'|'fail', text}
    const changes = (input.changes || []).filter((c) => c.status === 'accepted' || c.status === undefined);
    const withCell = page.items.map((it) => ({ it, cell: cellOf(page, it) }));
    const find = (text) => withCell.filter((w) => norm(w.it.s) === norm(text));
    const sameRow = (a, b) => Math.abs(a.y0 - b.y0) <= E && Math.abs(a.y1 - b.y1) <= E;
    const rowOf = (cell) => withCell.filter((w) => w.cell.status === 'ok' && sameRow(w.cell.rect, cell));
    const cellArea = (w, what) => {
      if (w.cell.status !== 'ok') { problems.push({ change: cur, result: 'nv', kind: 'suspect-region', item: w.it, cell: w.cell, text: `${what} : cellule ${w.cell.status === 'none' ? 'introuvable' : w.cell.status === 'ambiguous' ? 'ambiguë' : 'traversée par le texte'} — zone non définissable.` }); return null; }
      const others = withCell.filter((o) => o !== w && overlaps(boxOf(o.it), w.cell.rect));
      if (others.length) { problems.push({ change: cur, result: 'fail', kind: 'unsafe-area', text: `${what} : la cellule contient d’autres informations (« ${others[0].it.s.trim()} ») : modification non sûre.` }); return null; }
      return { rect: w.cell.rect, items: [w.it] };
    };
    // a description cell: the texts of one cell, read top to bottom then left to right, give exactly the description
    // (printed on one line or wrapped over several); every such cell is a candidate, and the caller requires exactly one
    const descCells = (desc) => {
      const groups = [];
      for (const w of withCell) { if (w.cell.status !== 'ok') continue; const g = groups.find((x) => sameRect(x.rect, w.cell.rect)); if (g) g.ws.push(w); else groups.push({ rect: w.cell.rect, ws: [w] }); }
      const ro = (a, b) => (Math.abs(a.it.y - b.it.y) <= E ? a.it.x - b.it.x : b.it.y - a.it.y);
      return groups.filter((g) => !!norm(desc) && norm(g.ws.slice().sort(ro).map((w) => w.it.s).join(' ')) === norm(desc));
    };
    // two stacked cells joined: their clips touch, or overlap by exactly the width of a drawn line lying midway between them
    const joined = (upperY0, lowerY1, x0, x1) => Math.abs(upperY0 - lowerY1) <= E || page.shapes.some((sh) => isLine(sh) && sh.bbox.y1 - sh.bbox.y0 < E && Math.abs((lowerY1 - upperY0) - sh.lw) <= 0.02 && Math.abs(sh.bbox.y0 - (upperY0 + lowerY1) / 2) <= 0.02 && sh.bbox.x0 < x1 && sh.bbox.x1 > x0);
    const unique = (list, what) => { if (list.length === 1) return list[0]; problems.push({ change: cur, result: 'nv', kind: list.length ? 'not-unique' : 'not-identified', candidates: list.map((w) => ({ page: 1, x: +w.it.x.toFixed(2), y: +w.it.y.toFixed(2) })), text: `${what} : ${list.length ? 'plusieurs emplacements possibles' : 'introuvable sur l’original'} — zone non définissable.` }); return null; };
    // A ticket row is identified by its printed ticket number, date and amount together. Every occurrence of the
    // ticket number is a candidate if, EITHER through the cells of its table row OR on its baseline, it is accompanied
    // by the row's date and amount; candidates of both kinds are counted together, and exactly one must remain.
    // When that one is found only on its baseline (its cells do not confirm it), the date and the amount must each
    // appear exactly once on that baseline, and the row is identified FOR REPORTING ONLY: no permitted area is ever
    // granted from a baseline identification, even when the edited field's own cell is valid (NOT VERIFIED).
    const ticketRow = (i, what) => {
      const r = A.tickets && A.tickets.rows[i]; if (!r) { problems.push({ change: cur, result: 'nv', kind: 'not-identified', text: `${what} : ligne inconnue.` }); return null; }
      const is = (t) => (o) => norm(o.it.s) === norm(t);
      const lineOf = (w) => withCell.filter((o) => Math.abs(o.it.y - w.it.y) <= E);
      const viaCell = (w) => w.cell.status === 'ok' && rowOf(w.cell.rect).some(is(r.amountText)) && rowOf(w.cell.rect).some(is(r.date));
      const viaLine = (w) => lineOf(w).some(is(r.amountText)) && lineOf(w).some(is(r.date));
      const a = unique(find(r.ticketNumber).filter((w) => viaCell(w) || viaLine(w)), what); if (!a) return null;
      if (viaCell(a)) return { items: rowOf(a.cell.rect), byCells: true };
      const line = lineOf(a);
      if (line.filter(is(r.date)).length !== 1 || line.filter(is(r.amountText)).length !== 1) { problems.push({ change: cur, result: 'nv', kind: 'baseline-ambiguous', baseline: { page: 1, y: +a.it.y.toFixed(2) }, text: `${what} : date ou montant présent plusieurs fois sur la ligne de base du billet — ligne non identifiable.` }); return null; }
      return { items: line, byCells: false };
    };
    // a ticket field identified on its baseline only: reported (its text and cell form the suspect region), never an area
    const baselineOnly = (w, what) => { problems.push({ change: cur, result: 'nv', kind: 'baseline-only', baseline: { page: 1, y: +w.it.y.toFixed(2) }, item: w.it, cell: w.cell, text: `${what} : ligne du billet identifiée par sa ligne de base seulement (cellules non concordantes) — aucune zone autorisée.` }); return null; };
    for (const c of changes) {
      cur = c;
      const id = c.element; const what = c.elementLabel || id; let m;
      if (ARABIC.test(String(c.newValue || ''))) problems.push({ change: cur, result: 'fail', text: `${what} : valeur en arabe : modification interdite tant que la mise en forme arabe n’est pas vérifiée (traitement manuel).` });
      if (c.op === 'annex') { areas.push({ change: c, kind: 'annex', rect: null, items: [] }); continue; }
      let found = null;
      if ((m = /^ticket:(\d+):(amount|passenger|destination|row)$/.exec(id))) {
        const row = ticketRow(+m[1], what); if (!row) continue;
        const r = A.tickets.rows[+m[1]];
        if (!row.byCells) { const t = m[2] === 'amount' ? [r.amountText] : m[2] === 'row' ? [r.date, r.ticketNumber, r.passenger, r.destination, r.amountText] : [r[m[2]]]; const ws = row.items.filter((o) => t.some((x) => norm(o.it.s) === norm(x))); if (!ws.length) problems.push({ change: cur, result: 'nv', kind: 'baseline-only', baseline: { page: 1, y: +row.items[0].it.y.toFixed(2) }, text: `${what} : champ introuvable sur la ligne du billet.` }); for (const w of ws) baselineOnly(w, what); continue; }
        if (m[2] === 'row') { const bad = row.items.find((w) => w.cell.status !== 'ok'); if (bad) cellArea(bad, what); found = bad ? null : { rect: union(row.items.map((w) => w.cell.rect)), items: row.items.map((w) => w.it) }; }
        else { const t = m[2] === 'amount' ? r.amountText : r[m[2]]; const w = unique(row.items.filter((o) => norm(o.it.s) === norm(t)), what); found = w && cellArea(w, what); }
      } else if (id === 'tickets:totaux') {
        const labels = withCell.filter((w) => /^(totaux|totals)\b/i.test(norm(w.it.s)) && w.cell.status === 'ok');
        const cands = labels.flatMap((l) => rowOf(l.cell.rect).filter((o) => o !== l && norm(o.it.s) === norm(c.originalText || formatCents(c.original, fmt))));
        const w = unique(cands, what); found = w && cellArea(w, what);
      } else if ((m = /^summary:([a-z]+):(label|amount|row)$/.exec(id))) {
        const r = A.summary && A.summary.rows[m[1]]; if (!r) { problems.push({ change: cur, result: 'nv', kind: 'not-identified', text: `${what} : ligne inconnue.` }); continue; }
        const lab = unique(find(r.label), what); if (!lab) continue;
        if (lab.cell.status !== 'ok' && m[2] !== 'amount') { cellArea(lab, what); continue; }
        const labRange = lab.cell.status === 'ok' ? lab.cell.rect : boxOf(lab.it);
        // the amount: same printed text, to the right of the label, on the line of the label's cell (its own cell is then checked)
        const amt = r.amountText ? withCell.filter((o) => { const ob = boxOf(o.it); return o.it.x > lab.it.x && norm(o.it.s) === norm(r.amountText) && ob.y0 < labRange.y1 && ob.y1 > labRange.y0; }) : [];
        if (m[2] === 'label') found = cellArea(lab, what);
        else if (m[2] === 'amount') { const w = unique(amt, what); found = w && cellArea(w, what); }
        else { const a = cellArea(lab, what); const w = r.amountText ? unique(amt, what) : null; const b = w && cellArea(w, what); found = a && (b || !r.amountText) ? { rect: union([a.rect, ...(b ? [b.rect] : [])]), items: [lab.it, ...(w ? [w.it] : [])] } : null; }
      } else if ((m = /^service:(\d+):row$/.exec(id)) || id === 'services:table') {
        const rows = (A.services && A.services.rows) || []; const idx = m ? [+m[1]] : rows.map((r, i) => i);
        const rowCells = []; let ok = rows.length > 0;
        for (const i of idx) { const r = rows[i]; const g = r ? descCells(r.description) : []; const a = unique(g.map((x) => x.ws[0]), what); if (!a) { ok = false; break; } const row = rowOf(a.cell.rect); if (row.some((w) => w.cell.status !== 'ok')) { ok = false; break; } rowCells.push(row); }
        if (!ok) { if (!problems.some((pr) => pr.change === c)) problems.push({ change: cur, result: 'nv', kind: 'not-identified', text: `${what} : lignes de services non délimitées.` }); continue; }
        let cells = rowCells.flat();
        if (!m) { // header: the row of cells directly above the first service row, sharing its edge
          const top = Math.max(...rowCells[0].map((w) => w.cell.rect.y1));
          const header = withCell.filter((w) => w.cell.status === 'ok' && joined(w.cell.rect.y0, top, w.cell.rect.x0, w.cell.rect.x1) && w.cell.rect.x0 >= Math.min(...cells.map((x) => x.cell.rect.x0)) - E && w.cell.rect.x1 <= Math.max(...cells.map((x) => x.cell.rect.x1)) + E);
          if (!header.length) { problems.push({ change: cur, result: 'nv', kind: 'not-identified', text: `${what} : en-tête du tableau des services non délimité.` }); continue; }
          cells = cells.concat(header);
        }
        found = { rect: union(cells.map((w) => w.cell.rect)), items: cells.map((w) => w.it) };
      } else if (id === 'words') {
        const w = unique(find(A.amountInWords && A.amountInWords.text), what); found = w && cellArea(w, what);
      } else { problems.push({ change: cur, result: 'nv', kind: 'not-supported', text: `${what} : élément non pris en charge par la vérification.` }); continue; }
      if (!found) continue;
      // any other text of the original inside the area that the change does not cover: unsafe
      const extra = page.items.filter((it) => !found.items.includes(it) && overlaps(boxOf(it), found.rect));
      if (extra.length && c.op !== 'remove') { problems.push({ change: cur, result: 'fail', kind: 'unsafe-area', text: `${what} : la zone contient d’autres informations (« ${extra[0].s.trim()} »).` }); continue; }
      if (extra.length && c.op === 'remove' && !id.startsWith('services:') && !/:row$/.test(id)) { problems.push({ change: cur, result: 'fail', kind: 'unsafe-area', text: `${what} : la zone contient d’autres informations.` }); continue; }
      areas.push({ change: c, kind: c.op, rect: found.rect, items: found.items });
    }
    cur = null;
    // areas must not overlap each other
    const ra = areas.filter((a) => a.rect);
    for (let i = 0; i < ra.length; i++) for (let j = i + 1; j < ra.length; j++) if (overlaps(ra[i].rect, ra[j].rect) && !(inside(ra[i].rect, ra[j].rect) || inside(ra[j].rect, ra[i].rect))) problems.push({ change: cur, result: 'fail', text: `Zones qui se chevauchent : ${ra[i].change.element} et ${ra[j].change.element}.` });
    return { areas, problems };
  }

  // printed values of an element on the original, and the value an approved change gives it (normalised text)
  function elementValues(A, c, fmt) {
    const id = c.element || ''; let m; const orig = [];
    const t = A.tickets && A.tickets.rows; const sv = A.services && A.services.rows; const sm = A.summary && A.summary.rows;
    if ((m = /^ticket:(\d+):(amount|passenger|destination|row)$/.exec(id)) && t && t[+m[1]]) { const r = t[+m[1]]; orig.push(...(m[2] === 'amount' ? [r.amountText] : m[2] === 'row' ? [r.date, r.ticketNumber, r.passenger, r.destination, r.amountText] : [r[m[2]]])); }
    else if (id === 'tickets:totaux' && A.tickets && Number.isSafeInteger(A.tickets.printedTotal)) orig.push(formatCents(A.tickets.printedTotal, fmt));
    else if ((m = /^summary:([a-z]+):(label|amount|row)$/.exec(id)) && sm && sm[m[1]]) { const r = sm[m[1]]; orig.push(...(m[2] === 'label' ? [r.label] : m[2] === 'amount' ? [r.amountText] : [r.label, r.amountText])); }
    else if ((m = /^service:(\d+):row$/.exec(id)) && sv && sv[+m[1]]) { const r = sv[+m[1]]; orig.push(r.date, r.type, r.description, r.amountText); }
    else if (id === 'services:table' && sv) for (const r of sv) orig.push(r.date, r.type, r.description, r.amountText);
    else if (id === 'words' && A.amountInWords) orig.push(A.amountInWords.text);
    if (typeof c.originalText === 'string') orig.push(c.originalText);
    if (typeof c.original === 'string') orig.push(c.original);
    const neu = [];
    if (c.op === 'replace-amount' && Number.isSafeInteger(c.newValue) && fmt && fmt.decimal) neu.push(formatCents(c.newValue, fmt));
    if (c.op === 'replace-text' && typeof c.newValue === 'string') neu.push(c.newValue);
    const clean = (l) => l.filter((v) => typeof v === 'string' && v.trim()).map(norm);
    return { original: clean(orig), approved: clean(neu) };
  }
  // an approved change that could not be located: its suspect region is what the original shows of the element
  // (the text boxes carrying its original value, with their crossed or ambiguous cells). Nothing else is attributed to it.
  // an approved change that could not be located. Its suspect region is built only from the element as identified
  // on the original (its own text box, with its crossed cell or the overlap of its ambiguous candidate clips).
  // If the element itself was not identified, there is no region: other texts carrying the same value are never
  // used to build one (they may belong to another element); text differences carrying its value are reported
  // one by one as "attributed by value only", and its borders and pixels keep their FAIL.
  function suspectsOf(orig, input, problems) {
    const fmt = input.format;
    const changes = [...new Set(problems.filter((p) => p.result === 'nv' && p.change).map((p) => p.change))];
    const regions = [], values = new Set(), owners = new Map(), located = [];
    for (const c of changes) {
      const v = elementValues(input.analysis || {}, c, fmt); v.original.concat(v.approved).forEach((x) => { values.add(x); owners.set(x, (owners.get(x) || []).concat(c.element)); });
      const ids = problems.filter((p) => p.change === c && p.result === 'nv' && p.item);
      for (const p of ids) {
        regions.push(boxOf(p.item)); if (p.cell.rect) regions.push(p.cell.rect);
        // ambiguous: the element's ink can only appear where all its candidate clips overlap, never in a whole candidate
        const cr = p.cell.rects; if (cr) { const x = { x0: Math.max(...cr.map((r) => r.x0)), y0: Math.max(...cr.map((r) => r.y0)), x1: Math.min(...cr.map((r) => r.x1)), y1: Math.min(...cr.map((r) => r.y1)) }; if (x.x1 > x.x0 && x.y1 > x.y0) regions.push(x); }
      }
      located.push({ element: c.element, regionFound: ids.length > 0 });
    }
    return { changes, regions, values, owners, located };
  }
  const grow = (r, d) => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });

  // ---------- comparisons ----------
  function compareText(O, D, rects) {
    const out = (it) => !rects.some((r) => overlaps(boxOf(it), r));
    const a = O.items.filter(out), b = D.items.filter(out).map((x) => ({ ...x, used: false }));
    const miss = [];
    for (const t of a) { const c = b.find((u) => !u.used && u.s === t.s && u.font === t.font && Math.abs(u.size - t.size) < 1e-6 && Math.abs(u.x - t.x) <= THRESHOLDS.unchangedPt && Math.abs(u.y - t.y) <= THRESHOLDS.unchangedPt); if (c) c.used = true; else miss.push(t); }
    const added = b.filter((u) => !u.used);
    // the same characters grouped differently by pdf.js (same line, same font, same span): not a proven difference, but not verifiable either
    const grouping = []; const realMiss = [];
    for (const t of miss) {
      const parts = added.filter((u) => !u.grouped && Math.abs(u.y - t.y) <= THRESHOLDS.unchangedPt && u.font === t.font && Math.abs(u.size - t.size) < 1e-6 && u.x >= t.x - THRESHOLDS.unchangedPt && u.x + u.w <= t.x + t.w + THRESHOLDS.unchangedPt).sort((p, q) => p.x - q.x);
      if (parts.length > 1 && Math.abs(parts[0].x - t.x) <= THRESHOLDS.unchangedPt && norm(parts.map((p) => p.s).join('')).replace(/ /g, '') === norm(t.s).replace(/ /g, '')) { parts.forEach((p) => (p.grouped = true)); grouping.push(t); } else realMiss.push(t);
    }
    return { compared: a.length, missing: realMiss, added: added.filter((u) => !u.grouped), grouping };
  }
  // shapes inside an area may change, except the area's own cell border or clip (a replaced value keeps its cell); a removed area may lose them
  function compareShapes(O, D, areas) {
    const out = (s) => !areas.some((a) => inside(s.bbox, a.rect) && (a.kind === 'remove' || !sameRect(s.bbox, a.rect, THRESHOLDS.unchangedPt)));
    const a = O.shapes.filter(out), b = D.shapes.filter(out).map((x) => ({ ...x, used: false }));
    const miss = [];
    for (const s of a) { const c = b.find((u) => !u.used && u.kind === s.kind && sameRect(u.bbox, s.bbox, THRESHOLDS.unchangedPt) && Math.abs(u.lw - s.lw) <= 1e-6 && u.stroke === s.stroke && u.fill === s.fill && u.dash === s.dash); if (c) c.used = true; else miss.push(s); }
    return { compared: a.length, missing: miss, added: b.filter((u) => !u.used) };
  }
  // pixels: 0 changes beyond the margin; inside the margin each changed pixel is accepted, a separate mark (FAIL) or unclassifiable (NOT VERIFIED)
  function comparePixels(PO, PD, rects, pageH, suspect = []) {
    if (!PO || !PD) return null;
    if (PO.W !== PD.W || PO.H !== PD.H) return { sizeDiff: true };
    const { W, H, scale } = PO; const a = PO.d, b = PD.d;
    const zr = rects.map((r) => ({ x0: Math.floor(r.x0 * scale), x1: Math.ceil(r.x1 * scale), y0: Math.floor((pageH - r.y1) * scale), y1: Math.ceil((pageH - r.y0) * scale) }));
    const m = Math.ceil(THRESHOLDS.marginPt * scale);
    const inZ = (x, y) => zr.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
    const sr = suspect.map((r) => ({ x0: Math.floor(r.x0 * scale), x1: Math.ceil(r.x1 * scale), y0: Math.floor((pageH - r.y1) * scale), y1: Math.ceil((pageH - r.y0) * scale) }));
    const inS = (x, y) => sr.some((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);
    const dist = (x, y) => (zr.length ? Math.min(...zr.map((r) => Math.max(r.x0 - x, 0, x - (r.x1 - 1), r.y0 - y, y - (r.y1 - 1)))) : Infinity);
    const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const changed = new Uint8Array(W * H); let insideN = 0, beyond = 0, suspectN = 0, inkLum = 256; const band = [];
    // diagnostic only: bounding boxes of the unexplained pixels, in points; never read by any decision
    const bb = () => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }); const bxB = bb(), bxS = bb();
    const grow1 = (b, x, y) => { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); };
    const toPt = (b) => (b.x0 === Infinity ? null : { x0: +(b.x0 / scale).toFixed(2), y0: +(pageH - (b.y1 + 1) / scale).toFixed(2), x1: +((b.x1 + 1) / scale).toFixed(2), y1: +(pageH - b.y0 / scale).toFixed(2) });
    for (let p = 0; p < W * H; p++) {
      const i = p * 4; if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
      changed[p] = 1; const x = p % W, y = (p / W) | 0;
      if (inZ(x, y)) { insideN++; inkLum = Math.min(inkLum, lum(b, i), lum(a, i)); } else if (dist(x, y) <= m) band.push(p); else if (inS(x, y)) suspectN++; else { beyond++; grow1(bxB, x, y); } // located margins first: a suspect region never takes a pixel from them
    }
    const reach = new Uint8Array(W * H); const q = [];
    if (band.length) {
      for (let p = 0; p < W * H; p++) if (changed[p] && inZ(p % W, (p / W) | 0)) { reach[p] = 1; q.push(p); }
      while (q.length) { const p = q.pop(); const x = p % W, y = (p / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const n = ny * W + nx; if (changed[n] && !reach[n] && !inZ(nx, ny) && dist(nx, ny) <= m) { reach[n] = 1; q.push(n); } } }
    }
    let accepted = 0, separate = 0, unclassified = 0, maxD = 0;
    for (const p of band) {
      const x = p % W, y = (p / W) | 0, i = p * 4, d = dist(x, y);
      if (d > THRESHOLDS.marginAcceptPx || !reach[p]) { separate++; grow1(bxS, x, y); continue; }
      if (lum(a, i) < 250 || lum(b, i) <= inkLum + 0.5) { unclassified++; continue; }
      accepted++; maxD = Math.max(maxD, d);
    }
    return { inside: insideN, beyond, suspect: suspectN, accepted, separate, unclassified, maxAcceptedPx: maxD, beyondBox: toPt(bxB), separateBox: toPt(bxS) };
  }
  function leftoverInk(PO, PD, rect, pageH) { // removed area: edited pixels must equal the original cell background (sampled inside the area, 2 px from its edge)
    const { W, scale } = PD; const x0 = Math.floor(rect.x0 * scale) + 2, x1 = Math.ceil(rect.x1 * scale) - 2, y0 = Math.floor((pageH - rect.y1) * scale) + 2, y1 = Math.ceil((pageH - rect.y0) * scale) - 2;
    if (x1 <= x0 || y1 <= y0) return null;
    const bgI = (y0 * W + x0) * 4; const bg = [PO.d[bgI], PO.d[bgI + 1], PO.d[bgI + 2]];
    let n = 0; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * W + x) * 4; if (PD.d[i] !== bg[0] || PD.d[i + 1] !== bg[1] || PD.d[i + 2] !== bg[2]) n++; }
    return n;
  }

  // ---------- glyphs of a replaced text (pdf.js only) ----------
  // Every glyph of the new text must be drawn with the SAME embedded font program as the original text of the element
  // (fingerprint of the font as loaded by pdf.js), with a character code that the original page already draws in that
  // font, decoding to the same character, same font glyph and same width, and present in the font. Anything that
  // cannot be attributed with certainty is NOT VERIFIED; any mismatch is a FAIL.
  function glyphCheck(po, pd, old, n) {
    if (!po.shapesOk || !pd.shapesOk) return { result: 'nv', detail: 'liste des opérations indisponible : glyphes non contrôlés.' };
    const at = (P, it) => P.shows.filter((s) => Math.abs(s.x - it.x) <= THRESHOLDS.unchangedPt && Math.abs(s.y - it.y) <= THRESHOLDS.unchangedPt);
    const sn = at(pd, n), so = at(po, old);
    if (sn.length !== 1 || so.length !== 1) return { result: 'nv', detail: 'instruction de texte non attribuable avec certitude : glyphes non contrôlés.' };
    const N = sn[0], O = so[0];
    if (norm(N.glyphs.map((g) => g.u).join('')) !== norm(n.s) || norm(O.glyphs.map((g) => g.u).join('')) !== norm(old.s)) return { result: 'nv', detail: 'glyphes et texte extrait ne concordent pas : glyphes non contrôlés.' };
    if (!N.fp || !O.fp) return { result: 'nv', detail: 'programme de police indisponible dans pdf.js : glyphes non contrôlés.' };
    if (N.fp !== O.fp) return { result: 'fail', detail: `programme de police différent de celui du texte d’origine (${N.font || '?'} / ${O.font || '?'} : empreintes différentes).` };
    if (Math.abs(N.size - O.size) > 1e-6) return { result: 'fail', detail: `taille de police différente (${N.size} au lieu de ${O.size}).` };
    const ev = new Map(); for (const s of po.shows) if (s.fp === O.fp) for (const g of s.glyphs) { if (!ev.has(g.code)) ev.set(g.code, []); ev.get(g.code).push(g); }
    for (const g of N.glyphs) {
      const ch = g.u === ' ' ? 'espace' : `« ${g.u} »`;
      if (!g.inFont && !/^\s$/.test(g.u)) return { result: 'fail', detail: `caractère ${ch} absent du programme de police intégré.` };
      const list = ev.get(g.code);
      if (!list) return { result: 'fail', detail: `caractère ${ch} écrit avec le code ${g.code}, jamais utilisé avec cette police sur l’original.` };
      if (!list.every((e) => e.u === g.u && e.fc === g.fc && Math.abs(e.w - g.w) <= 1e-6 && e.inFont === g.inFont)) return { result: 'fail', detail: `caractère ${ch} (code ${g.code}) : décodage, glyphe ou largeur différents de l’original.` };
    }
    return { result: 'pass', detail: `${N.glyphs.length} glyphe(s), même police intégrée que l’original, chaque code déjà utilisé sur l’original avec le même caractère, le même glyphe et la même largeur.` };
  }

  // ---------- main ----------
  async function verify(input) {
    const checks = []; const technical = []; const valueOnly = [];
    // reporting only (never read by a decision): identification of each approved change, and every unexplained difference
    const elements = []; const unexplained = [];
    const add = (id, title, result, detail, calibrated = true) => checks.push({ id, title, result: result === 'pass' && !calibrated ? 'nv' : result, detail: result === 'pass' && !calibrated ? `${detail} — seuil non encore étalonné sur des données réelles : non vérifié` : detail });
    const opts = { unavailable: Array.isArray(input.unavailable) ? input.unavailable.slice() : [] }; // test-only: can only make checks unavailable (NOT VERIFIED), never pass them
    const pdfjs = input.pdfjs;
    const shaBefore = await sha256(input.original);
    if (!pdfjs || !input.original || !input.edited) { add('input', 'Entrées', 'fail', 'pdf.js, l’original et la version modifiée sont requis.'); return finish(); }
    if (input.originalSha256 && shaBefore !== input.originalSha256) add('fingerprint-import', 'Original identique au fichier importé', 'fail', 'l’empreinte de l’original ne correspond pas au fichier importé.');
    let O, D, X = null;
    try { O = await readDocument(pdfjs, input.original, opts); } catch (e) { add('read-original', 'Lecture de l’original', 'nv', 'original illisible ou chiffré.'); return finish(); }
    try { D = await readDocument(pdfjs, input.edited, opts); } catch (e) { add('read-edited', 'Lecture de la version modifiée', 'fail', 'version modifiée illisible.'); return finish(); }
    const annexOp = (input.changes || []).find((c) => c.op === 'annex' && (c.status === 'accepted' || c.status === undefined));
    if (annexOp && annexOp.newValue === 'separate') { if (!input.annex) add('annex-file', 'Annexe séparée', 'fail', 'annexe séparée attendue mais absente.'); else { try { X = await readDocument(pdfjs, input.annex, opts); } catch (e) { add('annex-file', 'Annexe séparée', 'fail', 'annexe illisible.'); } } }

    // structure
    const nO = O.pages.length; const extra = annexOp && annexOp.newValue === 'page' ? D.pages.length - nO : 0;
    if (D.pages.length < nO || (extra === 0 && D.pages.length !== nO) || (annexOp && annexOp.newValue === 'page' && extra < 1)) add('structure-pages', 'Nombre de pages', 'fail', `original ${nO} page(s), version modifiée ${D.pages.length}${annexOp && annexOp.newValue === 'page' ? ' (annexe attendue en pages supplémentaires)' : ''}.`);
    else add('structure-pages', 'Nombre de pages', 'pass', `${nO} page(s) d’origine${extra ? ` + ${extra} page(s) d’annexe` : ''}.`);
    let sizesOk = true; for (let i = 0; i < Math.min(nO, D.pages.length); i++) { const a = O.pages[i].view, b = D.pages[i].view; if (a.some((v, k) => Math.abs(v - b[k]) > THRESHOLDS.pageSizePt) || O.pages[i].rotate !== D.pages[i].rotate) sizesOk = false; }
    add('structure-size', 'Format et orientation des pages', sizesOk ? 'pass' : 'fail', sizesOk ? 'identiques.' : 'une page a changé de format ou d’orientation.');
    if (nO > 1) add('multipage', 'Facture de plusieurs pages', 'nv', 'chaque page est comparée, mais les factures de plusieurs pages restent en vérification manuelle.');
    if (O.pages.some((p) => p.view[0] !== 0 || p.view[1] !== 0 || p.rotate !== 0)) add('geometry', 'Géométrie de page', 'nv', 'page tournée ou zone visible décalée : non prise en charge.');
    if (O.pages.some((p) => !p.items.length)) add('scanned', 'Couche texte', 'nv', 'page sans texte (facture numérisée ?) : non prise en charge.');

    // permitted areas (page 1 only: multi-page edits are not supported)
    const { areas, problems } = locateAreas(O, input);
    for (const pr of problems) add('areas', 'Zones autorisées', pr.result, pr.text);
    const rects = areas.filter((a) => a.rect).map((a) => a.rect);
    for (const c of (input.changes || []).filter((x) => x.status === 'accepted' || x.status === undefined)) {
      const a = areas.find((x) => x.change === c); const ps = problems.filter((x) => x.change === c); const k = ps.find((x) => x.kind);
      const e = { element: c.element, label: c.elementLabel || c.element };
      if (a && !a.rect) Object.assign(e, { identification: 'annex', areaAuthorized: false, reason: 'annexe : aucune zone sur la page.' });
      else if (a) Object.assign(e, { identification: 'located', areaAuthorized: true, reason: 'zone calculée à partir de l’original et de la modification approuvée.' });
      else Object.assign(e, { identification: k ? k.kind : 'not-identified', areaAuthorized: false, reason: (k || ps[0] || { text: `${e.label} : non identifié.` }).text });
      if (k && k.candidates && k.candidates.length) e.candidates = k.candidates;
      if (k && k.baseline) e.baseline = k.baseline;
      elements.push(e);
    }
    const noArea = elements.filter((e) => !e.areaAuthorized && e.identification !== 'annex');
    const onBaselineOf = (it) => { const e = elements.find((x) => x.baseline && Math.abs(it.y - x.baseline.y) <= THRESHOLDS.unchangedPt + 0.005); return e ? e.element : undefined; };
    const noAreaNote = () => (noArea.length ? ` Aucune zone autorisée pour ${noArea.map((e) => `${e.element} (identification : ${e.identification})`).join(', ')} : ces différences ne peuvent pas lui être attribuées et restent inexpliquées.` : '');
    // an approved change that cannot be located: only the differences found in its own suspect region (or carrying
    // its original or approved value, for text) become NOT VERIFIED; every other difference keeps its FAIL.
    // Safety checks (hidden text, white boxes, structure, Arabic, fingerprint) are never downgraded.
    const SUS = suspectsOf(O, input, problems);
    const inRegion = (it) => SUS.regions.some((r) => overlaps(boxOf(it), r));
    const byValue = (it) => SUS.values.has(norm(it.s));
    // a shape touching a located area's margin keeps the margin rule (FAIL); a suspect region never downgrades it
    const nearLocated = (sh) => rects.some((r) => overlaps(sh.bbox, grow(r, THRESHOLDS.marginPt)));
    const susShape = (sh) => !nearLocated(sh) && SUS.regions.some((r) => inside(sh.bbox, grow(r, THRESHOLDS.marginPt)));
    const susPix = SUS.regions.map((r) => grow(r, THRESHOLDS.marginPt));
    if (SUS.changes.length) add('unlocated', 'Modifications non localisées', 'nv', SUS.located.map((l) => `${l.element} : ${l.regionFound ? 'zone suspecte limitée à l’élément identifié sur l’original' : 'élément non identifié sur l’original : aucune zone ; seuls les textes portant sa valeur lui sont attribués, chacun signalé « attribué par valeur seulement »'}`).join(' ; ') + '.');
    add('areas-count', 'Zones autorisées calculées', 'pass', `${rects.length} zone(s) calculée(s) à partir de l’original et des modifications approuvées.`);
    for (const w of input.writerAreas || []) if (!rects.some((r) => inside({ x0: w.x, y0: w.y, x1: w.x + w.w, y1: w.y + w.h }, r))) add('writer-area', 'Zone déclarée par le générateur', 'fail', `zone déclarée plus grande que la zone autorisée (${w.x.toFixed(2)}, ${w.y.toFixed(2)}, ${w.w.toFixed(2)} × ${w.h.toFixed(2)}).`);

    // text and amounts, shapes, hidden text, pixels — per original page
    for (let i = 0; i < Math.min(nO, D.pages.length); i++) {
      const po = O.pages[i], pd = D.pages[i]; const R = i === 0 ? rects : []; const pg = nO > 1 ? ` (page ${i + 1})` : '';
      if (!po.fontsOk || !pd.fontsOk) add('fonts', 'Identification des polices' + pg, 'nv', 'police non identifiable avec certitude.');
      const AR = i === 0 ? areas.filter((a) => a.rect) : [];
      const T = compareText(po, pd, R);
      const susOn = i === 0 && SUS.changes.length;
      const reg = (it) => susOn && inRegion(it), val = (it) => susOn && !inRegion(it) && byValue(it);
      const tm = T.missing.filter((it) => !reg(it) && !val(it)), ta = T.added.filter((it) => !reg(it) && !val(it));
      const sm = T.missing.filter(reg).length, sa = T.added.filter(reg).length;
      if (sm || sa) add('text-unlocated', 'Texte lié à une modification non localisée' + pg, 'nv', `${sm} texte(s) disparu(s) et ${sa} ajouté(s) dans la zone suspecte de l’élément : non attribuables avec certitude.`);
      // attributed by value only: each one reported on its own, with its text, page and position, and the change(s) carrying that value
      for (const [it, kind] of T.missing.filter(val).map((x) => [x, 'disparu']).concat(T.added.filter(val).map((x) => [x, 'ajouté']))) {
        const who = [...new Set(SUS.owners.get(norm(it.s)) || [])];
        valueOnly.push({ text: norm(it.s), page: i + 1, x: +it.x.toFixed(2), y: +it.y.toFixed(2), kind, changes: who });
        add('text-value-only', 'Texte attribué par valeur seulement' + pg, 'nv', `« ${norm(it.s)} » ${kind} (page ${i + 1}, x = ${it.x.toFixed(2)} pt, y = ${it.y.toFixed(2)} pt) : attribué par valeur seulement à la modification non localisée ${who.join(', ')} ; cette différence peut appartenir à un autre élément portant la même valeur.`);
      }
      for (const [it, kind] of tm.map((x) => [x, 'disparu']).concat(ta.map((x) => [x, 'ajouté']))) { const u = { kind: 'text', change: kind, text: norm(it.s), page: i + 1, x: +it.x.toFixed(2), y: +it.y.toFixed(2) }; const b = i === 0 && onBaselineOf(it); if (b) u.onBaselineOf = b; unexplained.push(u); }
      if (tm.length || ta.length) add('text-outside', 'Texte et montants hors zones' + pg, 'fail', `${tm.length} texte(s) disparu(s) ou déplacé(s)${tm.length ? ` (« ${tm[0].s.trim()} »)` : ''}, ${ta.length} texte(s) ajouté(s)${ta.length ? ` (« ${ta[0].s.trim()} »)` : ''}.${unexplained.some((u) => u.kind === 'text' && u.page === i + 1 && u.onBaselineOf) ? ` Sur la ligne de base d’une ligne identifiée pour signalement seulement : ${unexplained.filter((u) => u.kind === 'text' && u.page === i + 1 && u.onBaselineOf).map((u) => `« ${u.text} » ${u.change} (x = ${u.x.toFixed(2)} pt, y = ${u.y.toFixed(2)} pt, ${u.onBaselineOf})`).join(', ')} — aucune zone autorisée.` : ''}${i === 0 ? noAreaNote() : ''}`);
      else add('text-outside', 'Texte et montants hors zones' + pg, 'pass', `${T.compared} texte(s) identiques (police, taille, position à ${THRESHOLDS.unchangedPt} pt).`);
      if (T.grouping.length) add('text-grouping', 'Découpage du texte' + pg, 'nv', `${T.grouping.length} texte(s) découpé(s) différemment par pdf.js : correspondance non vérifiable.`);
      if (!po.shapesOk || !pd.shapesOk) add('shapes', 'Bordures et formes' + pg, 'nv', 'liste des opérations de dessin indisponible : contrôle des formes non effectué.');
      else { const S = compareShapes(po, pd, AR); const susOn = i === 0 && SUS.changes.length;
        const xm = S.missing.filter((sh) => !(susOn && susShape(sh))), xa = S.added.filter((sh) => !(susOn && susShape(sh)));
        const ys = S.missing.length + S.added.length - xm.length - xa.length;
        if (ys) add('shapes-unlocated', 'Formes liées à une modification non localisée' + pg, 'nv', `${ys} forme(s) modifiée(s) dans la zone suspecte (marge de 1,5 pt comprise) : non attribuables avec certitude.`);
        add('shapes', 'Bordures et formes' + pg, xm.length || xa.length ? 'fail' : 'pass', xm.length || xa.length ? `${xm.length} forme(s) disparue(s) ou modifiée(s), ${xa.length} ajoutée(s) hors des zones autorisées.` : `${S.compared - ys} forme(s) identiques hors zones.`); }
      // a removed area may lose its own borders, but not a line a kept cell still needs (a shared edge drawn once per
      // cell): every such line of the original lying in a removed area must still be painted, identical, on the edited page
      const RM = AR.filter((a) => a.kind === 'remove');
      if (RM.length && po.shapesOk && pd.shapesOk) {
        const kept = po.items.filter((it) => !RM.some((a) => a.items.includes(it))).map((it) => cellOf(po, it)).filter((c) => c.status === 'ok').map((c) => c.rect)
          .filter((r, k, arr) => arr.findIndex((o) => sameRect(o, r)) === k && !RM.some((a) => inside(r, a.rect)));
        // one entry per distinct line (a shared edge drawn twice counts once: at least one copy must remain)
        const same = (u, l) => sameRect(u.bbox, l.bbox, THRESHOLDS.unchangedPt) && Math.abs(u.lw - l.lw) <= 1e-6 && u.stroke === l.stroke && u.dash === l.dash;
        const need = []; for (const K of kept) for (const l of sideLines(po.shapes, K)) if (RM.some((a) => inside(l.bbox, a.rect)) && !need.some((x) => same(x, l))) need.push(l);
        const lost = need.filter((l) => !pd.shapes.some((u) => isLine(u) && same(u, l)));
        for (const l of lost) unexplained.push({ kind: 'shape', change: 'disparu', page: i + 1, x0: +l.bbox.x0.toFixed(2), y0: +l.bbox.y0.toFixed(2), x1: +l.bbox.x1.toFixed(2), y1: +l.bbox.y1.toFixed(2), note: 'bordure d’une cellule conservée' });
        add('neighbour-borders', 'Bordures des cellules voisines conservées' + pg, lost.length ? 'fail' : 'pass', lost.length ? `${lost.length} ligne(s) de bordure d’une cellule conservée absente(s) après suppression (première : y = ${lost[0].bbox.y0.toFixed(2)} pt, x = ${lost[0].bbox.x0.toFixed(2)} à ${lost[0].bbox.x1.toFixed(2)} pt).` : `${need.length} ligne(s) de bordure partagée(s) avec une cellule conservée, toutes présentes à l’identique.`);
      }
      if (po.shapesOk && pd.shapesOk) {
        const outsideW = (P) => P.shapes.filter((s) => s.white && !R.some((r) => inside(s.bbox, r))).length;
        const whiteRects = outsideW(pd) - outsideW(po);
        if (pd.hiddenShows > po.hiddenShows) add('hidden-text', 'Texte invisible ou blanc' + pg, 'fail', `${pd.hiddenShows - po.hiddenShows} texte(s) invisible(s) ou blanc(s) ajouté(s).`);
        else add('hidden-text', 'Texte invisible ou blanc' + pg, 'pass', 'aucun texte invisible ou blanc ajouté.');
        if (whiteRects > 0) add('white-fill', 'Aplats blancs' + pg, 'fail', `${whiteRects} aplat(s) blanc(s) ajouté(s) hors des zones autorisées (texte masqué ?).`);
      }
      if (!po.renderOk || !pd.renderOk) add('pixels', 'Apparence (rendu 150 dpi)' + pg, 'nv', 'rendu indisponible : contrôle visuel non effectué.');
      else {
        const P = comparePixels(po.pixels, pd.pixels, R, po.view[3], i === 0 ? susPix : []);
        if (P.sizeDiff) add('pixels', 'Apparence' + pg, 'fail', 'taille de rendu différente.');
        else {
          const fmtBox = (b) => `x ${b.x0.toFixed(2)}–${b.x1.toFixed(2)} pt, y ${b.y0.toFixed(2)}–${b.y1.toFixed(2)} pt`;
          if (P.beyondBox) unexplained.push({ kind: 'pixels', where: 'hors zones', page: i + 1, count: P.beyond, bbox: P.beyondBox });
          if (P.separateBox) unexplained.push({ kind: 'pixels', where: 'marque séparée dans la marge', page: i + 1, count: P.separate, bbox: P.separateBox });
          if (P.beyond > THRESHOLDS.pixelsBeyondMargin) add('pixels', 'Apparence hors zones' + pg, 'fail', `${P.beyond} pixel(s) modifié(s) au-delà de la marge (page ${i + 1}, ${fmtBox(P.beyondBox)}).${i === 0 ? noAreaNote() : ''}`);
          else add('pixels', 'Apparence hors zones' + pg, 'pass', `0 pixel modifié au-delà de la marge (${P.inside} dans les zones).`);
          if (P.suspect) add('pixels-unlocated', 'Apparence liée à une modification non localisée' + pg, 'nv', `${P.suspect} pixel(s) modifié(s) dans la zone suspecte (marge de 1,5 pt comprise) : non attribuables avec certitude.`);
          if (P.separate) add('margin', 'Marge de garde' + pg, 'fail', (`${P.separate} pixel(s) formant une marque séparée dans la marge (non reliés à la modification ou à plus de ${THRESHOLDS.marginAcceptPx} pixels).`));
          if (P.unclassified) add('margin', 'Marge de garde' + pg, 'nv', `${P.unclassified} pixel(s) de la marge non classables avec certitude (élément voisin ou encre pleine).`);
          if (!P.separate && !P.unclassified) add('margin', 'Marge de garde' + pg, 'pass', `${P.accepted} pixel(s) de bord accepté(s) (≤ ${P.maxAcceptedPx} px).`, CALIBRATED.marginClassification);
        }
      }
    }
    // changed areas: expected content
    const po = O.pages[0], pd = D.pages[0]; const fmt = input.format;
    for (const a of areas) {
      if (!a.rect) continue; const c = a.change; const what = c.elementLabel || c.element;
      const before = po.items.filter((it) => overlaps(boxOf(it), a.rect)); const after = pd.items.filter((it) => overlaps(boxOf(it), a.rect));
      if (after.some((it) => ARABIC.test(it.s)) || before.some((it) => ARABIC.test(it.s))) { add('arabic', 'Texte arabe', 'fail', `${what} : texte arabe dans une zone modifiée : interdit (traitement manuel).`); continue; }
      if (c.op === 'remove') {
        const left = after.filter((it) => inside(boxOf(it), a.rect));
        if (left.length) add('removed', 'Suppression', 'fail', `${what} : texte encore présent (« ${left[0].s.trim()} »), éventuellement seulement masqué.`);
        else add('removed', 'Suppression', 'pass', `${what} : texte supprimé de la couche texte.`);
        if (po.renderOk && pd.renderOk) { const n = leftoverInk(po.pixels, pd.pixels, a.rect, po.view[3]); add('leftover', 'Encre résiduelle', n === null ? 'nv' : n > THRESHOLDS.leftoverInkPx ? 'fail' : 'pass', n === null ? `${what} : zone trop petite pour le contrôle.` : n ? `${what} : ${n} pixel(s) d’encre résiduelle.` : `${what} : aucune encre résiduelle.`, CALIBRATED.leftoverInk); }
        else add('leftover', 'Encre résiduelle', 'nv', `${what} : rendu indisponible.`);
        continue;
      }
      if (c.op === 'replace-text' || c.op === 'replace-amount') {
        const expected = c.op === 'replace-amount' ? formatCents(c.newValue, fmt) : norm(c.newValue);
        const old = a.items[0];
        const stillOld = after.filter((it) => norm(it.s) === norm(old.s) && Math.abs(it.x - old.x) <= THRESHOLDS.unchangedPt && Math.abs(it.y - old.y) <= THRESHOLDS.unchangedPt);
        if (stillOld.length && norm(old.s) !== expected) { add('replaced', 'Remplacement', 'fail', `${what} : l’ancien texte est encore présent (« ${old.s.trim()} »).`); continue; }
        if (c.op === 'replace-amount' && !(fmt && fmt.decimal)) { add('replaced', 'Remplacement', 'nv', `${what} : format des montants non établi : montant attendu non vérifiable.`); continue; }
        const got = after.filter((it) => overlaps(boxOf(it), a.rect));
        const joined = norm(got.sort((p, q) => p.x - q.x).map((it) => it.s).join(''));
        if (got.length !== 1) { add('replaced', 'Remplacement', got.length ? (joined === expected ? 'nv' : 'fail') : 'fail', got.length ? (joined === expected ? `${what} : nouveau texte découpé en ${got.length} morceaux : non vérifiable.` : `${what} : contenu inattendu (« ${joined} »).`) : `${what} : nouveau texte absent.`); continue; }
        const n = got[0];
        if (norm(n.s) !== expected) { add('replaced', 'Remplacement', 'fail', `${what} : « ${norm(n.s)} » au lieu de « ${expected} ».`); continue; }
        add('replaced', 'Remplacement', 'pass', `${what} : « ${expected} » présent, ancien texte absent.`);
        // placement: same font and size, alignment, baseline, fit, no overlap
        const fails = [];
        if (n.font !== old.font || Math.abs(n.size - old.size) > 1e-6) fails.push(`police ou taille différente (${n.font} ${n.size.toFixed(2)} au lieu de ${old.font} ${old.size.toFixed(2)})`);
        const rightAligned = (a.rect.x1 - (old.x + old.w)) < (old.x - a.rect.x0);
        const dx = rightAligned ? Math.abs((n.x + n.w) - (old.x + old.w)) : Math.abs(n.x - old.x);
        if (dx > THRESHOLDS.alignXPt) fails.push(`alignement décalé de ${dx.toFixed(2)} pt`);
        if (Math.abs(n.y - old.y) > THRESHOLDS.baselinePt) fails.push(`ligne de base décalée de ${Math.abs(n.y - old.y).toFixed(2)} pt`);
        const nb = boxOf(n); const pad = THRESHOLDS.fitPaddingPt;
        if (!(nb.x0 >= a.rect.x0 + pad - 1e-9 && nb.x1 <= a.rect.x1 - pad + 1e-9)) fails.push('texte trop long pour sa cellule');
        if (pd.items.some((o) => o !== n && overlaps(boxOf(o), nb))) fails.push('chevauche un autre texte');
        add('placement', 'Police, alignement, place', fails.length ? 'fail' : 'pass', `${what} : ${fails.length ? fails.join(' ; ') : `même police, écart ${dx.toFixed(2)} pt, ligne de base ${Math.abs(n.y - old.y).toFixed(2)} pt`}.`, CALIBRATED.newTextPlacement);
        const G = glyphCheck(po, pd, old, n);
        add('glyphs', 'Caractères présents dans la police', G.result, `${what} : ${G.detail}`, CALIBRATED.glyphs);
      }
    }
    // annex content
    if (annexOp) {
      const pages = X ? X.pages : D.pages.slice(nO);
      const rows = (input.analysis && input.analysis.services && input.analysis.services.rows) || [];
      const items = pages.flatMap((p) => p.items.slice().sort((u, v) => v.y - u.y || u.x - v.x));
      const allowed = new Set(po.items.map((it) => norm(it.s)));
      const AMT = /^-?\d{1,3}([ ,.\u202f\u00a0]\d{3})*[.,]\d{2}$|^-?\d+[.,]\d{2}$/;
      const sum = rows.reduce((s, r) => s + (Number.isSafeInteger(r.amount) ? r.amount : NaN), 0);
      const rowAmounts = new Set(rows.map((r) => norm(r.amountText)));
      const missing = rows.filter((r) => !['date', 'description', 'amountText'].every((k) => items.some((it) => norm(it.s) === norm(r[k]))));
      const amounts = items.filter((it) => AMT.test(norm(it.s)) && !rowAmounts.has(norm(it.s)));
      const wrongTotal = amounts.filter((it) => !(Number.isFinite(sum) && norm(it.s) === formatCents(sum, fmt)));
      const foreign = items.filter((it) => !AMT.test(norm(it.s)) && !allowed.has(norm(it.s)));
      const order = rows.map((r) => items.findIndex((it) => norm(it.s) === norm(r.description))); const ordered = order.every((v, k) => k === 0 || v > order[k - 1]);
      if (!rows.length) add('annex-content', 'Contenu de l’annexe', 'nv', 'aucune ligne de service connue : contenu de l’annexe non vérifiable.');
      else if (ARABIC.test(items.map((it) => it.s).join(''))) add('annex-content', 'Contenu de l’annexe', 'fail', 'texte arabe dans l’annexe : interdit.');
      else if (missing.length || !ordered) add('annex-content', 'Contenu de l’annexe', 'fail', `${missing.length} ligne(s) de service manquante(s) ou incomplète(s)${ordered ? '' : ', ordre des lignes modifié'}.`);
      else add('annex-content', 'Contenu de l’annexe', 'pass', `${rows.length} ligne(s) de service reprises telles qu’imprimées, dans l’ordre.`);
      if (wrongTotal.length) add('annex-total', 'Montants de l’annexe', 'fail', `montant inattendu dans l’annexe (« ${norm(wrongTotal[0].s)} ») : ni une ligne de service, ni leur somme ${Number.isFinite(sum) ? formatCents(sum, fmt) : '(non calculable)'}.`);
      if (foreign.length) add('annex-text', 'Textes de l’annexe', 'nv', `${foreign.length} texte(s) absent(s) de l’original (« ${norm(foreign[0].s)} ») : à valider manuellement.`);
      add('annex-format', 'Format de l’annexe', 'nv', 'format de l’annexe pas encore approuvé : non vérifié.');
      if (annexOp.newValue === 'separate' && D.pages.length !== nO) add('annex-file', 'Annexe séparée', 'fail', 'le PDF principal contient encore des pages d’annexe.');
    }
    // technical differences (not failures)
    for (const k of new Set([...Object.keys(O.info), ...Object.keys(D.info)])) if (String(O.info[k]) !== String(D.info[k])) technical.push({ field: k, note: 'métadonnée du fichier (sans effet sur le contenu de la facture)' });
    return finish();

    async function finish() {
      const shaAfter = await sha256(input.original || new Uint8Array());
      if (!shaBefore || !shaAfter) checks.push({ id: 'fingerprint', title: 'Original inchangé', result: 'nv', detail: 'empreinte SHA-256 indisponible.' });
      else checks.push({ id: 'fingerprint', title: 'Original inchangé', result: shaBefore === shaAfter ? 'pass' : 'fail', detail: shaBefore === shaAfter ? 'empreinte identique avant et après.' : 'l’original a changé pendant la vérification.' });
      const worst = (l) => (l.some((c) => c.result === 'fail') ? 'FAIL' : l.some((c) => c.result === 'nv') ? 'NOT VERIFIED' : 'PASS');
      const result = worst(checks);
      // reporting only: the same checks split in two families; every check belongs to exactly one, so neither can hide the other
      const IDENT = new Set(['areas', 'unlocated', 'areas-count']);
      const statuses = { identification: worst(checks.filter((c) => IDENT.has(c.id))), integrity: worst(checks.filter((c) => !IDENT.has(c.id))) };
      const finalBlockedBy = checks.filter((c) => c.result !== 'pass').map((c) => ({ status: c.result === 'fail' ? 'FAIL' : 'NOT VERIFIED', check: c.id, reason: c.detail }));
      const px = unexplained.filter((u) => u.kind === 'pixels'), tx = unexplained.filter((u) => u.kind === 'text');
      const notLocated = elements.filter((e) => !e.areaAuthorized && e.identification !== 'annex');
      const parts = []; if (tx.length) parts.push(`${tx.length} texte(s) inexpliqué(s)`); for (const u of px) parts.push(`${u.count} pixel(s) ${u.where}, page ${u.page}`);
      const summary = `Identification ${statuses.identification}${notLocated.length ? ` (${notLocated.map((e) => `${e.element} : ${e.identification}, aucune zone autorisée`).join(' ; ')})` : ''} ; intégrité ${statuses.integrity}${parts.length ? ` (${parts.join(' ; ')})` : ''}. ${result === 'PASS' ? 'Final autorisé.' : `Final bloqué : ${finalBlockedBy.filter((b) => b.status === 'FAIL').length} contrôle(s) FAIL, ${finalBlockedBy.filter((b) => b.status === 'NOT VERIFIED').length} NOT VERIFIED.`}`;
      return {
        schema: SCHEMA, verifierVersion: VERSION, renderer: `pdf.js ${pdfjs && pdfjs.version} (lecteur unique)`, result,
        allowsFinal: result === 'PASS', thresholds: THRESHOLDS, calibration: CALIBRATED,
        originalSha256: { before: shaBefore, after: shaAfter }, checks, technical,
        valueOnly, elements, statuses, unexplained, finalBlockedBy, summary,
        failures: checks.filter((c) => c.result === 'fail').map((c) => c.detail), notVerified: checks.filter((c) => c.result === 'nv').map((c) => c.detail),
      };
    }
  }

  return Object.freeze({ VERSION, SCHEMA, THRESHOLDS, CALIBRATED, verify, readDocument, cellOf, formatCents });
});
