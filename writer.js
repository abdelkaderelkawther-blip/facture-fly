/*
 * Factures Fly — minimal PDF writer (Phase 2, batch 3c step 2).
 *
 * Applies the user's approved changes to recognised elements, starting from a COPY of the original PDF:
 *   - replace-text / replace-amount: only the characters of the element's own text instruction change;
 *     same font, size and baseline; each character is written with the code that the same embedded font
 *     already uses for it on this page (no substitute font, no new glyph); the text keeps its right or
 *     left alignment in its cell and must fit inside it (0.5 pt padding) without overlapping other text;
 *   - remove (a ticket row, a service row, the services table, a summary row): the row's text instructions
 *     are deleted and the shapes lying entirely inside the row are no longer painted. A shape crossing the
 *     row without containing it is never cut: the removal is refused. No white box, no redrawing.
 * Every other content instruction is kept byte for byte. After writing, the output is parsed again and
 * compared instruction by instruction with the original: any unexpected difference means no output.
 * Anything that cannot be done safely is REFUSED with its reason (all or nothing); manual handling stays
 * available. The independent verifier (verify.js, pdf.js only) then checks the result.
 * Not handled here: annex, moving the summary, multi-page invoices, Arabic text (always refused).
 *
 * Uses the stable engine's read-only page parser (Engine.analyzePage); engine.js itself is unchanged.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.FlyWriter = factory;
})(typeof self !== 'undefined' ? self : this, function (PDFLib, Engine) {
  'use strict';
  const VERSION = '0.2.0';
  const { PDFDocument, PDFName } = PDFLib;
  const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
  const BASE_TOL = 0.05; // same baseline (pt)
  const PAD = 0.5; // the new text stays 0.5 pt inside its cell (the verifier's fit padding)
  const norm = (s) => String(s == null ? '' : s).replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();
  const num = (n) => { const s = (Math.round(n * 1000) / 1000).toFixed(3); return s.replace(/\.?0+$/, '') || '0'; };
  const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');
  const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return s; };
  const toBytes = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };
  function formatCents(c, fmt) {
    const neg = c < 0; const a = Math.abs(c);
    return (neg ? '-' : '') + Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, fmt.thousands || '') + fmt.decimal + String(a % 100).padStart(2, '0');
  }
  class Refusal extends Error {}
  const refuse = (m) => { throw new Refusal(m); };

  // ---------- element location (writer's own; the verifier recomputes everything independently) ----------
  const box = (t) => ({ x0: t.x, x1: t.xEnd, y0: t.y - 0.25 * t.size, y1: t.y + 0.8 * t.size });
  const rectOf = (c) => ({ x0: c.x, y0: c.y, x1: c.x + c.w, y1: c.y + c.h });
  const overlapArea = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  // per axis: a zero-width line counts when it lies strictly inside the other range
  const axis = (a0, a1, b0, b1) => (a1 - a0 < 0.01 ? (a0 > b0 + 0.01 && a0 < b1 - 0.01 ? 1 : 0) : Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)));
  const crosses = (r, z) => axis(r.x0, r.x1, z.x0, z.x1) > 0.01 && axis(r.y0, r.y1, z.y0, z.y1) > 0.01;
  const inside = (r, z, tol = 0.01) => r.x0 >= z.x0 - tol && r.x1 <= z.x1 + tol && r.y0 >= z.y0 - tol && r.y1 <= z.y1 + tol;
  const union = (rs) => ({ x0: Math.min(...rs.map((r) => r.x0)), y0: Math.min(...rs.map((r) => r.y0)), x1: Math.max(...rs.map((r) => r.x1)), y1: Math.max(...rs.map((r) => r.y1)) });

  // ---------- drawn border lines (Fly draws each cell side as its own 0.75 pt line) ----------
  // the stroke state of a line, read from its own q … Q block: line width and colour must be set there,
  // with no transformation, nested block or graphics-state dictionary in between; otherwise unknown (null)
  function strokeState(pa, s) {
    const found = {}; const KEYS = ['w', 'J', 'j', 'd', 'M', 'RG', 'G', 'K', 'CS', 'SC', 'SCN'];
    for (let i = s.pathOps[0] - 1; i >= 0; i--) {
      const o = pa.ops[i];
      if (o.op === 'q') break;
      if (o.op === 'cm' || o.op === 'gs' || o.op === 'Q' || i === 0) return null;
      if (KEYS.includes(o.op) && !(o.op in found)) found[o.op] = JSON.stringify(o.args);
    }
    const lw = found.w ? Number(JSON.parse(found.w)[0].v) : NaN;
    if (!(lw > 0) || !(found.RG || found.G || found.K || found.SC || found.SCN)) return null;
    return { lw, sig: KEYS.map((k) => `${k}=${found[k] || '-'}`).join(';') };
  }
  function linesOf(pa) {
    if (pa._lines) return pa._lines;
    const L = [];
    for (const s of pa.shapes) {
      if (s.kind !== 'stroke' || s.singleRect || !s.pathOps || s.pathOps.length !== 2) continue;
      if (pa.ops[s.pathOps[0]].op !== 'm' || pa.ops[s.pathOps[1]].op !== 'l') continue;
      const r = rectOf(s.bbox); const horiz = r.y1 - r.y0 < 0.01, vert = r.x1 - r.x0 < 0.01; if (!horiz && !vert) continue;
      const st = strokeState(pa, s); if (!st) continue;
      L.push({ s, r, horiz, lw: st.lw, sig: st.sig });
    }
    return (pa._lines = L);
  }
  const SIDE_TOL = 0.02;
  // the lines on each side of a cell drawn as 4 separate lines, each inset by half its width from the clipping cell
  function sidesOf(pa, clip) {
    const C = rectOf(clip); const near = (a, b) => Math.abs(a - b) <= SIDE_TOL;
    const fit = (l, side) => { const h = l.lw / 2; const r = l.r;
      if (side === 'bottom' || side === 'top') return l.horiz && near(r.y0, side === 'bottom' ? C.y0 + h : C.y1 - h) && near(r.x0, C.x0 + h) && near(r.x1, C.x1 - h);
      return !l.horiz && near(r.x0, side === 'left' ? C.x0 + h : C.x1 - h) && near(r.y0, C.y0 + h) && near(r.y1, C.y1 - h); };
    const out = {}; for (const side of ['bottom', 'top', 'left', 'right']) out[side] = linesOf(pa).filter((l) => fit(l, side));
    return out;
  }
  const geoKey = (l) => [l.r.x0, l.r.y0, l.r.x1, l.r.y1].map((v) => Math.round(v * 50)).join(',') + '|' + l.lw;
  // two stacked rows joined on one drawn line: their clipping cells either touch, or overlap by exactly that line's width
  function sharedEdge(pa, upperY0, lowerY1, x0, x1) {
    if (Math.abs(upperY0 - lowerY1) <= BASE_TOL) return true;
    const d = lowerY1 - upperY0; const mid = (upperY0 + lowerY1) / 2;
    return linesOf(pa).some((l) => l.horiz && Math.abs(d - l.lw) <= SIDE_TOL && Math.abs(l.r.y0 - mid) <= SIDE_TOL && l.r.x0 < x1 && l.r.x1 > x0);
  }

  function locator(pa, A) {
    const texts = pa.texts.filter((t) => norm(t.text));
    const eq = (v) => (t) => !!norm(v) && norm(t.text) === norm(v);
    const lineOf = (t) => texts.filter((o) => Math.abs(o.y - t.y) <= BASE_TOL);
    const one = (list, what) => { if (list.length === 1) return list[0]; refuse(`${what} : ${list.length ? 'plusieurs emplacements possibles' : 'introuvable sur l’original'}.`); };
    const ticketLine = (i, what) => {
      const r = A.tickets && A.tickets.rows[i]; if (!r) refuse(`${what} : ligne inconnue.`);
      const n = one(texts.filter(eq(r.ticketNumber)).filter((t) => { const L = lineOf(t); return L.some(eq(r.date)) && L.some(eq(r.amountText)); }), what);
      const L = lineOf(n);
      if (L.filter(eq(r.date)).length !== 1 || L.filter(eq(r.amountText)).length !== 1) refuse(`${what} : date ou montant présent plusieurs fois sur la ligne du billet.`);
      return { r, L };
    };
    // a service row: its description cell may hold the description on one line or split over several lines.
    // The cell whose texts, read top to bottom then left to right, give exactly the description must be unique;
    // the row is then every text whose cell shares that cell's band, and each of them must be one of the row's own fields.
    const sameClip = (a, b) => Math.abs(a.x - b.x) <= BASE_TOL && Math.abs(a.y - b.y) <= BASE_TOL && Math.abs(a.w - b.w) <= BASE_TOL && Math.abs(a.h - b.h) <= BASE_TOL;
    const readOrder = (a, b) => (Math.abs(a.y - b.y) <= BASE_TOL ? a.x - b.x : b.y - a.y);
    const serviceLine = (i, what) => {
      const r = A.services && A.services.rows[i]; if (!r) refuse(`${what} : ligne de service inconnue.`);
      const desc = norm(r.description); if (!desc) refuse(`${what} : désignation du service absente.`);
      const groups = []; // texts grouped by their clipping cell; a text with no cell stays alone
      for (const t of texts) { const g = t.clip && groups.find((x) => x.clip && sameClip(x.clip, t.clip)); if (g) g.L.push(t); else groups.push({ clip: t.clip || null, L: [t] }); }
      const cand = groups.filter((g) => norm(g.L.slice().sort(readOrder).map((t) => t.text).join(' ')) === desc);
      const cell = one(cand, what);
      if (!cell.clip) refuse(`${what} : cellules de la ligne non délimitées.`);
      const lines = cell.L.slice().sort(readOrder);
      for (let k = 1; k < lines.length; k++) if (Math.abs(lines[k].y - lines[k - 1].y) > BASE_TOL && lines[k].y + 0.8 * lines[k].size > lines[k - 1].y - 0.25 * lines[k - 1].size) refuse(`${what} : lignes de la désignation qui se chevauchent : ordre de lecture ambigu.`);
      const c0 = cell.clip; const L = texts.filter((t) => t.clip && Math.abs(t.clip.y - c0.y) <= BASE_TOL && Math.abs(t.clip.h - c0.h) <= BASE_TOL);
      // every other text of the row must be exactly one of its own fields, each present once at most
      const others = L.filter((t) => !cell.L.includes(t)); const used = new Set();
      for (const t of others) {
        const k = ['date', 'serviceLabel', 'amountText'].find((f) => !used.has(f) && eq(r[f])(t));
        if (!k) refuse(`${what} : contenu de la ligne ambigu (texte non attribuable à ce service dans la bande de la ligne).`);
        used.add(k);
      }
      if (r.amountText && !used.has('amountText')) refuse(`${what} : montant du service absent de la ligne.`);
      return L;
    };
    const summaryRow = (k, what) => {
      const r = A.summary && A.summary.rows[k]; if (!r) refuse(`${what} : ligne inconnue.`);
      const lab = one(texts.filter(eq(r.label)), what);
      // the amount: same printed text, to the right of the label, on the band of the label's cell (as the verifier reads it)
      const band = lab.clip ? { y0: lab.clip.y, y1: lab.clip.y + lab.clip.h } : box(lab);
      const amt = r.amountText ? one(texts.filter((t) => t.x > lab.x && eq(r.amountText)(t) && box(t).y0 < band.y1 && box(t).y1 > band.y0), what) : null;
      return { lab, amt };
    };
    // a row of cells: every text clipped by a cell, all cells on the same band
    const rowRect = (L, what) => {
      if (!L.length || L.some((t) => !t.clip || !(t.clip.w > 0) || !(t.clip.h > 0))) refuse(`${what} : cellules de la ligne non délimitées.`);
      const rs = L.map((t) => rectOf(t.clip)); const u = union(rs);
      // one band: every cell covers most of the row's height (label and amount cells may differ by a point)
      const hmax = Math.max(...rs.map((r) => r.y1 - r.y0));
      if (u.y1 - u.y0 > 1.5 * hmax || rs.some((r) => r.y1 - r.y0 < 0.5 * (u.y1 - u.y0))) refuse(`${what} : cellules sur plusieurs bandes : ligne non délimitée.`);
      return u;
    };
    // returns { kind: 'text', t } or { kind: 'zone', texts, rect }
    return function target(c) {
      const id = c.element || ''; const what = c.elementLabel || id; let m;
      if ((m = /^ticket:(\d+):(amount|passenger|destination|row)$/.exec(id))) {
        const { r, L } = ticketLine(+m[1], what);
        if (m[2] === 'row') return { kind: 'zone', texts: L, rect: rowRect(L, what) };
        return { kind: 'text', t: one(L.filter(eq(m[2] === 'amount' ? r.amountText : r[m[2]])), what) };
      }
      if (id === 'tickets:totaux') {
        const want = typeof c.originalText === 'string' ? c.originalText : (A.tickets && Number.isSafeInteger(A.tickets.printedTotal) && c._fmt ? formatCents(A.tickets.printedTotal, c._fmt) : '');
        const cands = texts.filter((t) => /^(totaux|totals)\b/i.test(norm(t.text))).flatMap((l) => lineOf(l).filter((t) => t.x > l.x && eq(want)(t)));
        return { kind: 'text', t: one(cands, what) };
      }
      if ((m = /^summary:([a-z]+):(label|amount|row)$/.exec(id))) {
        const { lab, amt } = summaryRow(m[1], what);
        if (m[2] === 'label') return { kind: 'text', t: lab };
        if (m[2] === 'amount') { if (!amt) refuse(`${what} : montant absent.`); return { kind: 'text', t: amt }; }
        const L = [lab].concat(amt ? [amt] : []); return { kind: 'zone', texts: L, rect: rowRect(L, what) };
      }
      if ((m = /^service:(\d+):row$/.exec(id))) { const L = serviceLine(+m[1], what); return { kind: 'zone', texts: L, rect: rowRect(L, what) }; }
      if (id === 'services:table') {
        const rows = (A.services && A.services.rows) || []; if (!rows.length) refuse(`${what} : aucune ligne de service.`);
        const bands = rows.map((r, i) => { const L = serviceLine(i, what); return { L, rect: rowRect(L, what) }; });
        // the header: the row of cells directly above the first service row, sharing its edge, within the table's width
        const top = bands[0].rect; const xs = union(bands.map((b) => b.rect));
        // the header's cells sit on the first row: touching it, or sharing its drawn top line (overlap = that line's width)
        const head = texts.filter((t) => t.clip && t.clip.x >= xs.x0 - BASE_TOL && t.clip.x + t.clip.w <= xs.x1 + BASE_TOL && t.clip.y < top.y1 + BASE_TOL && sharedEdge(pa, t.clip.y, top.y1, t.clip.x, t.clip.x + t.clip.w));
        if (!head.length) refuse(`${what} : en-tête du tableau des services non délimité.`);
        bands.unshift({ L: head, rect: rowRect(head, what) });
        const sorted = bands.slice().sort((a, b) => b.rect.y1 - a.rect.y1);
        for (let k = 1; k < sorted.length; k++) if (!sharedEdge(pa, sorted[k - 1].rect.y0, sorted[k].rect.y1, xs.x0, xs.x1)) refuse(`${what} : lignes du tableau non contiguës.`);
        return { kind: 'zone', texts: bands.flatMap((b) => b.L), rect: union(bands.map((b) => b.rect)) };
      }
      if (id === 'words') return { kind: 'text', t: one(texts.filter(eq(A.amountInWords && A.amountInWords.text)), what) };
      refuse(`${what} : élément non pris en charge par le générateur.`);
    };
  }

  // ---------- one text replaced inside its own instruction ----------
  function replaceText(pa, t, newStr, what, edits) {
    if (ARABIC.test(newStr) || ARABIC.test(t.text)) refuse(`${what} : texte arabe : modification interdite tant que la mise en forme arabe n’est pas vérifiée (traitement manuel).`);
    const f = t.font;
    if (!f || !f.twoByte || f.encoding !== '/Identity-H' || !f.toUni) refuse(`${what} : police non prise en charge pour la réécriture (Identity-H avec table ToUnicode requise).`);
    if (t.opName !== 'Tj' && t.opName !== 'TJ') refuse(`${what} : instruction de texte non prise en charge.`);
    if (t.Tz !== 100 || t.Ts !== 0) refuse(`${what} : échelle ou élévation de texte particulière : réécriture non sûre.`);
    const m = t.ctm; if (Math.abs(m[1]) > 1e-9 || Math.abs(m[2]) > 1e-9 || !(m[0] > 0) || !(m[3] > 0)) refuse(`${what} : texte transformé (rotation ou miroir) : réécriture non sûre.`);
    const b = t.bt; if (!b || b.shows.length !== 1 || !b.pos || b.pos.length !== 1) refuse(`${what} : le bloc de texte contient d’autres éléments : élément non séparable.`);
    const posOp = pa.ops[b.pos[0]]; if (posOp.op !== 'Td' && posOp.op !== 'Tm') refuse(`${what} : positionnement du texte non reconnu.`);
    if (!t.clip || !(t.clip.w > 0)) refuse(`${what} : cellule introuvable : alignement et place non vérifiables.`);
    // the codes this same embedded font already uses on the page, by character
    const rev = new Map();
    for (const o of pa.texts) if (o.font === f) for (const code of o.codes) { const u = f.toUni.get(code); if (typeof u === 'string' && u.length) { if (!rev.has(u)) rev.set(u, new Set()); rev.get(u).add(code); } }
    const codes = [];
    for (const ch of newStr) {
      const set = rev.get(ch);
      if (!set) refuse(`${what} : caractère « ${ch} » absent de la police intégrée de cet élément : impossible de l’écrire avec la même police (traitement manuel).`);
      if (set.size !== 1) refuse(`${what} : caractère « ${ch} » codé de plusieurs façons dans la police : codage ambigu.`);
      const code = [...set][0]; if (!f.widths.has(code)) refuse(`${what} : largeur du caractère « ${ch} » inconnue.`);
      codes.push(code);
    }
    const raw = (cs) => cs.reduce((s, c) => s + (f.widths.get(c) !== undefined ? f.widths.get(c) : f.dw) / 1000 * t.size + t.Tc, 0);
    const rawOld = raw(t.codes); if (!(rawOld > 0)) refuse(`${what} : largeur du texte d’origine nulle.`);
    const k = (t.xEnd - t.x) / rawOld; const newW = raw(codes) * k;
    const x0 = t.clip.x, x1 = t.clip.x + t.clip.w;
    const right = (x1 - t.xEnd) < (t.x - x0);
    const newL = right ? t.xEnd - newW : t.x;
    if (newL < x0 + PAD - 1e-9 || newL + newW > x1 - PAD + 1e-9) refuse(`${what} : « ${newStr} » est trop long pour sa cellule (la police n’est jamais réduite et la cellule jamais élargie).`);
    const nb = { x0: newL, x1: newL + newW, y0: t.y - 0.25 * t.size, y1: t.y + 0.8 * t.size };
    const hit = pa.texts.find((o) => o !== t && norm(o.text) && overlapArea(box(o), nb) > 0);
    if (hit) refuse(`${what} : le nouveau texte chevaucherait « ${norm(hit.text)} ».`);
    const so = pa.ops[t.op];
    edits.push({ op: t.op, start: so.start, end: so.end, text: `<${codes.map(hex4).join('')}> Tj` });
    const dx = newL - t.x;
    if (Math.abs(dx) > 1e-9) {
      const a = posOp.args.map((x) => x.v);
      const d = dx / m[0];
      const text = posOp.op === 'Td' ? `${num(a[0] + d)} ${num(a[1])} Td` : `${a.slice(0, 4).map(num).join(' ')} ${num(a[4] + d)} ${num(a[5])} Tm`;
      edits.push({ op: b.pos[0], start: posOp.start, end: posOp.end, text });
    }
    return { from: norm(t.text), to: newStr, x: +newL.toFixed(2), width: +newW.toFixed(2), align: right ? 'droite' : 'gauche' };
  }

  // ---------- a row (or the services table) removed ----------
  function removeZone(pa, z, what, edits) {
    const targets = new Set(z.texts);
    const zr = z.rect;
    const intruder = pa.texts.find((t) => !targets.has(t) && norm(t.text) && overlapArea(box(t), zr) > 0.01);
    if (intruder) refuse(`${what} : la zone contient d’autres informations (« ${norm(intruder.text)} »).`);
    for (const t of targets) {
      if (ARABIC.test(t.text)) refuse(`${what} : texte arabe : suppression non autorisée sans vérification (traitement manuel).`);
      const b = t.bt; if (!b) refuse(`${what} : structure de texte non reconnue.`);
      const pos = b.shows.indexOf(t.idx);
      for (const j of b.shows.slice(pos + 1)) if (!targets.has(pa.texts[j])) refuse(`${what} : un bloc de texte mêle cette ligne et d’autres informations.`);
      const o = pa.ops[t.op]; edits.push({ op: t.op, start: o.start, end: o.end, text: '' });
    }
    // cells drawn as 4 separate lines: each side's lines are found on the original; a side shared with a kept cell
    // (the same line drawn twice, once per cell) keeps its last-painted copy, so the kept cell's border stays as painted
    const cellsOf = (L) => L.filter((t) => t.clip).map((t) => t.clip).filter((c, i, a) => a.findIndex((o) => Math.abs(o.x - c.x) <= BASE_TOL && Math.abs(o.y - c.y) <= BASE_TOL && Math.abs(o.w - c.w) <= BASE_TOL && Math.abs(o.h - c.h) <= BASE_TOL) === i);
    const tcells = cellsOf([...targets]);
    const kcells = cellsOf(pa.texts.filter((t) => !targets.has(t) && norm(t.text))).filter((c) => !tcells.some((o) => Math.abs(o.x - c.x) <= BASE_TOL && Math.abs(o.y - c.y) <= BASE_TOL && Math.abs(o.w - c.w) <= BASE_TOL && Math.abs(o.h - c.h) <= BASE_TOL));
    const groups = new Map(); let lwMax = 0;
    for (const c of tcells) {
      const sd = sidesOf(pa, c); const n = Object.values(sd).filter((x) => x.length).length;
      if (n === 0) continue; // a cell without separate side lines (frame drawn otherwise): handled as before
      if (n !== 4) refuse(`${what} : bordures d’une cellule incomplètes ou non reconnues : suppression non sûre.`);
      for (const list of Object.values(sd)) for (const l of list) { lwMax = Math.max(lwMax, l.lw); const k = geoKey(l); if (!groups.has(k)) groups.set(k, new Set()); groups.get(k).add(l); }
    }
    const remove = new Set(); const keep = new Set();
    for (const g of groups.values()) {
      const list = [...g].sort((a, b) => a.s.paintOp - b.s.paintOp);
      if (list.some((l) => l.sig !== list[0].sig)) refuse(`${what} : ligne de bordure tracée plusieurs fois avec des styles différents : suppression non sûre.`);
      const needed = kcells.some((c) => Object.values(sidesOf(pa, c)).some((ls) => ls.some((l) => g.has(l))));
      if (needed) { list.slice(0, -1).forEach((l) => remove.add(l.s)); keep.add(list[list.length - 1].s); } else list.forEach((l) => remove.add(l.s));
    }
    // a kept shape may reach into the zone only as far as the ink of the row's drawn edge line (the clipping cell overhangs
    // the line's centre by half its width; the line's ink reaches half a width further): never into the row's interior
    const band = lwMax ? lwMax + SIDE_TOL : 0;
    const edgeOnly = (r) => { const o = { x0: Math.max(r.x0, zr.x0), x1: Math.min(r.x1, zr.x1), y0: Math.max(r.y0, zr.y0), y1: Math.min(r.y1, zr.y1) };
      return band > 0 && ((o.y1 - o.y0 <= band && (Math.abs(o.y0 - zr.y0) <= 0.01 || Math.abs(o.y1 - zr.y1) <= 0.01)) || (o.x1 - o.x0 <= band && (Math.abs(o.x0 - zr.x0) <= 0.01 || Math.abs(o.x1 - zr.x1) <= 0.01))); };
    let shapes = 0;
    for (const s of pa.shapes) {
      const r = rectOf(s.bbox);
      if (keep.has(s)) continue;
      // a line inside the zone that is not a recognised cell side but lies on a kept line (the same edge drawn in another style): refused
      if (!remove.has(s) && keep.size && inside(r, zr) && s.kind === 'stroke' && (r.x1 - r.x0 < 0.01 || r.y1 - r.y0 < 0.01)) {
        const g2 = (q, d) => ({ x0: q.x0 - d, y0: q.y0 - d, x1: q.x1 + d, y1: q.y1 + d });
        if ([...keep].some((k) => overlapArea(g2(rectOf(k.bbox), lwMax / 2), g2(r, lwMax / 2)) > 1e-4)) refuse(`${what} : ligne de bordure tracée plusieurs fois avec des styles différents : suppression non sûre.`);
      }
      if (remove.has(s) || inside(r, zr)) { const o = pa.ops[s.paintOp]; edits.push({ op: s.paintOp, start: o.opStart, end: o.end, text: 'n' }); shapes++; continue; }
      if (!crosses(r, zr)) continue; // only touching the row's edge
      if (edgeOnly(r)) continue; // a neighbour's line or frame on the row's drawn edge: kept untouched
      const m = 1.5; // a background or frame wholly around the row, its edges 1.5 pt away or more, is kept untouched
      if (r.x0 <= zr.x0 - m && r.x1 >= zr.x1 + m && r.y0 <= zr.y0 - m && r.y1 >= zr.y1 + m) continue;
      refuse(`${what} : un tracé dépasse de la ligne (bordure ou grille partagée) : il ne peut pas être coupé.`);
    }
    return { texts: [...targets].map((t) => norm(t.text)), shapes, sharedKept: keep.size };
  }

  // ---------- main ----------
  async function write(originalBytes, input) {
    const refusals = []; const applied = [];
    const A = (input && input.analysis) || {}; const fmt = input && input.format;
    const changes = ((input && input.changes) || []).filter((c) => c.status === 'accepted' || c.status === undefined);
    if (!changes.length) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'aucune modification approuvée.' }], applied };
    const copy = new Uint8Array(originalBytes).slice(); // the original is never touched
    let doc;
    try { doc = await PDFDocument.load(copy, { updateMetadata: false }); } catch (e) { return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'PDF illisible ou protégé.' }], applied }; }
    if (doc.isEncrypted) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'PDF chiffré.' }], applied };
    const pages = doc.getPages();
    if (pages.length !== 1) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'facture de plusieurs pages : non prise en charge (traitement manuel).' }], applied };
    let pa;
    try { pa = Engine.analyzePage(doc, pages[0]); } catch (e) { return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'contenu de la page non lisible : ' + (e && e.message) }], applied }; }
    const target = locator(pa, A);
    const edits = [];
    for (const c of changes) {
      const what = c.elementLabel || c.element;
      try {
        if (c.op === 'annex') refuse(`${what} : annexe non prise en charge (format pas encore approuvé).`);
        const x = target(Object.assign({}, c, { _fmt: fmt }));
        const mine = [];
        if (c.op === 'replace-amount' || c.op === 'replace-text') {
          if (x.kind !== 'text') refuse(`${what} : opération « ${c.op} » impossible sur une ligne.`);
          let s;
          if (c.op === 'replace-amount') { if (!Number.isSafeInteger(c.newValue)) refuse(`${what} : montant invalide.`); if (!fmt || !fmt.decimal) refuse(`${what} : format des montants non établi : montant non écrit.`); s = formatCents(c.newValue, fmt); }
          else { if (typeof c.newValue !== 'string' || !norm(c.newValue)) refuse(`${what} : texte vide.`); s = c.newValue; }
          applied.push({ element: c.element, op: c.op, ...replaceText(pa, x.t, s, what, mine) });
        } else if (c.op === 'remove') {
          if (x.kind !== 'zone') refuse(`${what} : suppression possible seulement pour une ligne ou un tableau.`);
          applied.push({ element: c.element, op: c.op, ...removeZone(pa, x, what, mine) });
        } else refuse(`${what} : opération « ${c.op} » non prise en charge.`);
        edits.push(...mine);
      } catch (e) { if (!(e instanceof Refusal)) throw e; refusals.push({ element: c.element, reason: e.message }); }
    }
    if (refusals.length) return { ok: false, writerVersion: VERSION, refusals, applied: [] };
    // the same instruction touched twice, or overlapping edits: unsafe
    const byOp = new Map(); for (const e of edits) { if (byOp.has(e.op)) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'deux modifications touchent la même instruction : abandon par sécurité.' }], applied: [] }; byOp.set(e.op, e); }
    const sorted = edits.slice().sort((a, b) => b.start - a.start);
    for (let j = 1; j < sorted.length; j++) if (sorted[j].end > sorted[j - 1].start) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'modifications qui se chevauchent : abandon par sécurité.' }], applied: [] };
    let out = pa.src; for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    pages[0].node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(toBytes(out))));
    const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });

    // self-check: parse the output and compare it with the original, instruction by instruction
    const self = await selfCheck(pa, byOp, bytes);
    if (!self.ok) return { ok: false, writerVersion: VERSION, refusals: [{ element: null, reason: 'contrôle interne après écriture échoué : ' + self.reason }], applied: [] };
    return { ok: true, writerVersion: VERSION, bytes, applied, refusals: [], selfCheck: self };
  }

  async function selfCheck(pa, byOp, bytes) {
    let pb;
    try { const d = await PDFDocument.load(bytes, { updateMetadata: false }); if (d.getPageCount() !== 1) return { ok: false, reason: 'nombre de pages modifié.' }; pb = Engine.analyzePage(d, d.getPages()[0]); }
    catch (e) { return { ok: false, reason: 'sortie illisible.' }; }
    const srcA = (o) => pa.src.slice(o.start, o.end), srcB = (o) => pb.src.slice(o.start, o.end);
    const expected = [];
    pa.ops.forEach((o, i) => {
      const e = byOp.get(i);
      if (!e) expected.push({ s: srcA(o), exact: true });
      else if (e.text === 'n') expected.push({ s: pa.src.slice(o.start, o.opStart) + 'n' });
      else if (e.text !== '') expected.push({ s: e.text });
    });
    const got = pb.ops.map(srcB);
    const ws = (x) => x.replace(/\s+/g, ' ').trim();
    if (got.length !== expected.length) return { ok: false, reason: `${got.length} instructions au lieu de ${expected.length}.` };
    // unchanged instructions: byte for byte; rewritten ones: same tokens
    for (let i = 0; i < got.length; i++) if (expected[i].exact ? got[i] !== expected[i].s : ws(got[i]) !== ws(expected[i].s)) return { ok: false, reason: `instruction ${i + 1} inattendue.` };
    return { ok: true, instructions: got.length, changed: byOp.size };
  }

  return Object.freeze({ VERSION, write, formatCents });
});
