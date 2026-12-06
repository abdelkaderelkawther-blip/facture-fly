/*
 * Fly invoice engine — surgical edit of the bottom financial summary of
 * invoices exported by the Fly travel-agency software.
 *
 * Principle: the original PDF content stream is parsed operator by operator.
 * Only the operators that belong to the targeted elements are changed:
 *   - "Billet :" label            -> "Total H.T :"           (glyphs swapped, same font)
 *   - "Frais de chèque :" label   -> "TVA sur frais 9% :"    (glyphs swapped, same font)
 *   - "Total Réglement" row, "Reste à payer" row, "Mode de paiement", "Réf. Paiement"
 *                                 -> no longer painted / shown
 * Amount glyphs are never touched, so amounts are transferred byte-for-byte.
 * Every other byte of the page content is kept as is.
 *
 * Works in the browser (global PDFLib) and in Node (require('pdf-lib')).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.FlyEngine = factory;
})(typeof self !== 'undefined' ? self : this, function (PDFLib, FALLBACK) {
  'use strict';
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFNumber, PDFRawStream, decodePDFRawStream } = PDFLib;

  const ENGINE_VERSION = '1.0.0';
  const NEW_LABELS = { billet: 'Total H.T :', frais: 'TVA sur frais 9% :' };

  class FlagError extends Error { constructor(msg) { super(msg); this.flag = true; } }
  const flag = (m) => { throw new FlagError(m); };

  // ---------- small helpers ----------
  const latin1 = (bytes) => { let s = ''; const C = 0x8000; for (let i = 0; i < bytes.length; i += C) s += String.fromCharCode.apply(null, bytes.subarray(i, i + C)); return s; };
  const toBytes = (str) => { const b = new Uint8Array(str.length); for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 255; return b; };
  const norm = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ /g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
  const fmt = (n) => { const s = (Math.round(n * 1000) / 1000).toFixed(3); return s.replace(/\.?0+$/, '') || '0'; };
  const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');
  const mul = (a, b) => [a[0]*b[0]+a[1]*b[2], a[0]*b[1]+a[1]*b[3], a[2]*b[0]+a[3]*b[2], a[2]*b[1]+a[3]*b[3], a[4]*b[0]+a[5]*b[2]+b[4], a[4]*b[1]+a[5]*b[3]+b[5]];
  const apply = (m, x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
  const ID = [1, 0, 0, 1, 0, 0];
  const NUM_RE = /^-?\d{1,3}(?:[ ,. ]\d{3})*(?:[.,]\d{1,3})?$|^-?\d+(?:[.,]\d{1,3})?$/;

  function streamBytes(doc, obj) {
    const o = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
    if (o instanceof PDFRawStream) return decodePDFRawStream(o).decode();
    if (o && typeof o.getContents === 'function') return o.getContents();
    flag('Flux PDF illisible.');
  }
  const lk = (doc, o) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const num = (o) => (o instanceof PDFNumber ? o.asNumber() : (o && o.numberValue !== undefined ? o.numberValue : Number(o)));

  // ---------- content stream tokenizer ----------
  const WS = new Set([0, 9, 10, 12, 13, 32]);
  const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));
  function tokenize(s) {
    const ops = []; let operands = []; let opStart = -1; const n = s.length; let i = 0;
    const stack = [];
    const push = (tok, start) => {
      if (stack.length) { stack[stack.length - 1].push(tok); return; }
      if (opStart < 0) opStart = start; operands.push(tok);
    };
    while (i < n) {
      const c = s.charCodeAt(i);
      if (WS.has(c)) { i++; continue; }
      if (c === 37) { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
      const start = i;
      if (c === 40) { // literal string
        let depth = 1; i++; const out = [];
        while (i < n && depth > 0) {
          let ch = s[i];
          if (ch === '\\') {
            i++; ch = s[i];
            const map = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
            if (ch in map) { out.push(map[ch]); i++; }
            else if (/[0-7]/.test(ch)) { let o = ''; while (o.length < 3 && /[0-7]/.test(s[i])) o += s[i++]; out.push(parseInt(o, 8) & 255); }
            else if (ch === '\r') { i++; if (s[i] === '\n') i++; }
            else if (ch === '\n') { i++; }
            else { out.push(s.charCodeAt(i)); i++; }
            continue;
          }
          if (ch === '(') depth++;
          if (ch === ')') { depth--; if (depth === 0) { i++; break; } }
          out.push(s.charCodeAt(i)); i++;
        }
        push({ t: 'str', bytes: out }, start); continue;
      }
      if (c === 60 && s[i + 1] === '<') { i += 2; stack.push([]); stack[stack.length - 1].dictStart = start; continue; }
      if (c === 62 && s[i + 1] === '>') { i += 2; const d = stack.pop(); push({ t: 'dict', items: d }, d.dictStart); continue; }
      if (c === 60) { // hex string
        i++; let h = ''; while (i < n && s[i] !== '>') { if (!WS.has(s.charCodeAt(i))) h += s[i]; i++; } i++;
        if (h.length % 2) h += '0'; const out = []; for (let k = 0; k < h.length; k += 2) out.push(parseInt(h.substr(k, 2), 16));
        push({ t: 'str', bytes: out, hex: true }, start); continue;
      }
      if (c === 91) { i++; stack.push([]); stack[stack.length - 1].arrStart = start; continue; }
      if (c === 93) { i++; const a = stack.pop(); push({ t: 'arr', items: a }, a.arrStart); continue; }
      if (c === 47) { i++; let nm = ''; while (i < n && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) nm += s[i++]; push({ t: 'name', v: nm }, start); continue; }
      // regular token
      let w = ''; while (i < n && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) w += s[i++];
      if (w === '') { i++; continue; }
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) { push({ t: 'num', v: parseFloat(w) }, start); continue; }
      if (w === 'true' || w === 'false' || w === 'null') { push({ t: 'kw', v: w }, start); continue; }
      if (stack.length) flag('Flux de contenu mal formé.');
      ops.push({ op: w, args: operands, start: opStart < 0 ? start : opStart, opStart: start, end: i });
      operands = []; opStart = -1;
      if (w === 'ID') { // inline image: skip binary data up to EI
        let j = i + 1; while (j < n - 1) { if (s[j] === 'E' && s[j + 1] === 'I' && WS.has(s.charCodeAt(j - 1)) && (j + 2 >= n || WS.has(s.charCodeAt(j + 2)))) break; j++; }
        i = j + 2; ops.push({ op: 'EI', args: [], start: j, opStart: j, end: i });
      }
    }
    return ops;
  }

  // ---------- fonts ----------
  function parseToUnicode(bytes) {
    const s = latin1(bytes); const map = new Map();
    const hexToStr = (h) => { let out = ''; for (let k = 0; k + 4 <= h.length; k += 4) out += String.fromCharCode(parseInt(h.substr(k, 4), 16)); if (h.length === 2) out = String.fromCharCode(parseInt(h, 16)); return out; };
    for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
    for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
        const a = parseInt(m[1], 16), b = parseInt(m[2], 16);
        if (m[3][0] === '<') { const base = m[3].slice(1, -1); const first = hexToStr(base); for (let c = a; c <= b && c - a < 65536; c++) map.set(c, first.slice(0, -1) + String.fromCharCode(first.charCodeAt(first.length - 1) + (c - a))); }
        else { const list = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexToStr(x[1])); list.forEach((u, k) => map.set(a + k, u)); }
      }
    }
    return map;
  }

  function parseTrueType(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const numTables = dv.getUint16(4); const tables = {};
    for (let i = 0; i < numTables; i++) { const o = 12 + i * 16; const tag = String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]); tables[tag] = { off: dv.getUint32(o + 8), len: dv.getUint32(o + 12) }; }
    if (!tables.cmap || !tables.hmtx || !tables.hhea || !tables.head) return null;
    const upem = dv.getUint16(tables.head.off + 18);
    const nHM = dv.getUint16(tables.hhea.off + 34);
    const adv = (g) => dv.getUint16(tables.hmtx.off + 4 * Math.min(g, nHM - 1));
    const c0 = tables.cmap.off; const nSub = dv.getUint16(c0 + 2); let best = null;
    for (let i = 0; i < nSub; i++) {
      const pid = dv.getUint16(c0 + 4 + i * 8), eid = dv.getUint16(c0 + 6 + i * 8), off = dv.getUint32(c0 + 8 + i * 8);
      const fmtN = dv.getUint16(c0 + off);
      const score = (pid === 3 && eid === 10 && fmtN === 12) ? 4 : (pid === 3 && eid === 1 && fmtN === 4) ? 3 : (pid === 0 && (fmtN === 4 || fmtN === 12)) ? 2 : 0;
      if (score && (!best || score > best.score)) best = { score, off: c0 + off, fmt: fmtN };
    }
    if (!best) return null;
    let hasOutline = () => true;
    if (tables.loca && tables.glyf) {
      const longLoca = dv.getInt16(tables.head.off + 50) === 1;
      const nG = tables.maxp ? dv.getUint16(tables.maxp.off + 4) : 65535;
      const loca = (g) => (longLoca ? dv.getUint32(tables.loca.off + 4 * g) : dv.getUint16(tables.loca.off + 2 * g) * 2);
      hasOutline = (g) => {
        if (g <= 0 || g >= nG) return false;
        const a = loca(g), b = loca(g + 1); if (b - a < 10) return false;
        return dv.getInt16(tables.glyf.off + a) > 0; // simple glyph with contours (composites treated as unavailable)
      };
    }
    const lookup = (u) => {
      const o = best.off;
      if (best.fmt === 4) {
        const segX2 = dv.getUint16(o + 6); const ends = o + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
        for (let k = 0; k < segX2; k += 2) {
          const end = dv.getUint16(ends + k); if (u > end) continue;
          const st = dv.getUint16(starts + k); if (u < st) return 0;
          const delta = dv.getInt16(deltas + k), ro = dv.getUint16(ranges + k);
          if (!ro) return (u + delta) & 0xffff;
          const g = dv.getUint16(ranges + k + ro + 2 * (u - st)); return g ? (g + delta) & 0xffff : 0;
        }
        return 0;
      }
      const nG = dv.getUint32(o + 12);
      for (let k = 0; k < nG; k++) { const b = o + 16 + k * 12; const s0 = dv.getUint32(b), e0 = dv.getUint32(b + 4); if (u >= s0 && u <= e0) return dv.getUint32(b + 8) + (u - s0); }
      return 0;
    };
    return { upem, adv, lookup, hasOutline };
  }

  function loadFont(doc, fontObj) {
    const fd = lk(doc, fontObj); if (!(fd instanceof PDFDict)) return null;
    const sub = fd.get(PDFName.of('Subtype'))?.toString();
    const base = fd.get(PDFName.of('BaseFont'))?.toString() || '?';
    const f = { dict: fd, ref: fontObj instanceof PDFRef ? fontObj : null, base, sub, twoByte: false, widths: new Map(), dw: 1000, toUni: null, toUniRef: null };
    const tu = fd.get(PDFName.of('ToUnicode'));
    if (tu) { try { f.toUni = parseToUnicode(streamBytes(doc, tu)); f.toUniRef = tu instanceof PDFRef ? tu : null; } catch (e) { f.toUni = null; } }
    if (sub === '/Type0') {
      f.twoByte = true;
      f.encoding = fd.get(PDFName.of('Encoding'))?.toString();
      const desc = lk(doc, lk(doc, fd.get(PDFName.of('DescendantFonts'))).get(0));
      f.cid = desc;
      f.cidToGid = desc.get(PDFName.of('CIDToGIDMap'))?.toString() || '/Identity';
      if (desc.get(PDFName.of('DW'))) f.dw = num(lk(doc, desc.get(PDFName.of('DW'))));
      const W = lk(doc, desc.get(PDFName.of('W')));
      if (W instanceof PDFArray) {
        f.W = W; let k = 0; const arr = W.asArray().map((x) => lk(doc, x));
        while (k < arr.length) {
          const a = num(arr[k]);
          if (arr[k + 1] instanceof PDFArray) { arr[k + 1].asArray().forEach((w, j) => f.widths.set(a + j, num(lk(doc, w)))); k += 2; }
          else { const b = num(arr[k + 1]), w = num(arr[k + 2]); for (let c = a; c <= b; c++) f.widths.set(c, w); k += 3; }
        }
      }
      const fdesc = lk(doc, desc.get(PDFName.of('FontDescriptor')));
      f.fontFile2 = fdesc ? fdesc.get(PDFName.of('FontFile2')) : null;
    } else {
      const fc = fd.get(PDFName.of('FirstChar')); const ws = lk(doc, fd.get(PDFName.of('Widths')));
      if (fc && ws instanceof PDFArray) { const first = num(fc); ws.asArray().forEach((w, j) => f.widths.set(first + j, num(lk(doc, w)))); }
      f.dw = 0;
    }
    return f;
  }
  const codesOf = (f, bytes) => { const out = []; if (f.twoByte) { for (let k = 0; k + 1 < bytes.length; k += 2) out.push((bytes[k] << 8) | bytes[k + 1]); } else out.push(...bytes); return out; };
  const uniOf = (f, codes) => codes.map((c) => (f.toUni && f.toUni.has(c) ? f.toUni.get(c) : f.twoByte ? '�' : String.fromCharCode(c))).join('');
  const widthOf = (f, c) => (f.widths.has(c) ? f.widths.get(c) : f.dw);

  // ---------- page interpreter ----------
  function getResources(doc, pageNode) {
    let node = pageNode;
    while (node) { const r = node.get(PDFName.of('Resources')); if (r) return lk(doc, r); const p = node.get(PDFName.of('Parent')); node = p ? lk(doc, p) : null; }
    return null;
  }

  function analyzePage(doc, page) {
    const node = page.node;
    const contents = node.get(PDFName.of('Contents'));
    let parts = [];
    if (!contents) parts = [];
    else { const c = lk(doc, contents); if (c instanceof PDFArray) parts = c.asArray(); else parts = [contents]; }
    const src = parts.map((p) => latin1(streamBytes(doc, p))).join('\n');
    const ops = tokenize(src);
    const res = getResources(doc, node);
    const fontDict = res ? lk(doc, res.get(PDFName.of('Font'))) : null;
    const fontCache = {};
    const getFont = (name) => {
      if (fontCache[name] !== undefined) return fontCache[name];
      const fo = fontDict && fontDict.get(PDFName.of(name));
      return (fontCache[name] = fo ? loadFont(doc, fo) : null);
    };

    const texts = [], shapes = [];
    let gs = { ctm: ID.slice(), clip: null, font: null, fontName: null, size: 0, Tc: 0, Tw: 0, Tz: 100, TL: 0, Ts: 0 };
    const gstack = []; let qDepth = 0;
    let path = []; let pathOps = []; let pendingClip = false;
    let tm = ID, tlm = ID, bt = null; let cmSeen = false;

    for (let i = 0; i < ops.length; i++) {
      const o = ops[i]; const a = o.args.map((x) => (x.t === 'num' ? x.v : x));
      switch (o.op) {
        case 'q': gstack.push({ ...gs, ctm: gs.ctm.slice() }); qDepth++; break;
        case 'Q': if (gstack.length) gs = gstack.pop(); qDepth--; break;
        case 'cm': gs.ctm = mul(a.slice(0, 6), gs.ctm); cmSeen = true; break;
        case 're': { const [x, y, w, h] = a; path.push({ x, y, w, h }); pathOps.push(i); break; }
        case 'm': case 'l': case 'c': case 'v': case 'y': case 'h': {
          const nums = a.filter((v) => typeof v === 'number');
          for (let k = 0; k + 1 < nums.length; k += 2) path.push({ x: nums[k], y: nums[k + 1], w: 0, h: 0, line: true });
          pathOps.push(i); break;
        }
        case 'W': case 'W*': pendingClip = true; break;
        case 'f': case 'F': case 'f*': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*': case 'n': {
          const bb = bboxOf(path, gs.ctm);
          if (pendingClip && bb) { gs.clip = gs.clip ? intersect(gs.clip, bb) : bb; gs.clipRectOp = pathOps.length === 1 && path.length === 1 && !path[0].line ? pathOps[0] : null; }
          if (o.op !== 'n' && bb) {
            const kind = /^[fF]/.test(o.op) ? 'fill' : /^[sS]$/.test(o.op) ? 'stroke' : 'both';
            shapes.push({ idx: shapes.length, kind, bbox: bb, pathOps: pathOps.slice(), paintOp: i, singleRect: path.length === 1 && !path[0].line ? pathOps[0] : null, qDepth });
          }
          path = []; pathOps = []; pendingClip = false; break;
        }
        case 'BT': tm = ID; tlm = ID; bt = { open: i, shows: [] }; break;
        case 'ET': if (bt) bt.close = i; bt = null; break;
        case 'Tf': gs.fontName = a[0].v; gs.size = a[1]; gs.font = getFont(a[0].v); break;
        case 'Tc': gs.Tc = a[0]; break; case 'Tw': gs.Tw = a[0]; break; case 'Tz': gs.Tz = a[0]; break;
        case 'TL': gs.TL = a[0]; break; case 'Ts': gs.Ts = a[0]; break;
        case 'Td': tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); tm = tlm; if (bt) (bt.pos = bt.pos || []).push(i); break;
        case 'TD': gs.TL = -a[1]; tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); tm = tlm; if (bt) (bt.pos = bt.pos || []).push(i); break;
        case 'Tm': tlm = a.slice(0, 6); tm = tlm; if (bt) (bt.pos = bt.pos || []).push(i); break;
        case 'T*': tlm = mul([1, 0, 0, 1, 0, -gs.TL], tlm); tm = tlm; if (bt) (bt.pos = bt.pos || []).push(i); break;
        case 'Tj': case 'TJ': case "'": case '"': {
          if (o.op === "'" || o.op === '"') { tlm = mul([1, 0, 0, 1, 0, -gs.TL], tlm); tm = tlm; }
          const f = gs.font; const items = o.op === 'TJ' ? (a[0] && a[0].items) || [] : [a[a.length - 1]];
          const start = apply(mul(tm, gs.ctm), 0, gs.Ts);
          let codesAll = []; let adv = 0;
          for (const it of items) {
            if (it.t === 'num') { adv -= it.v / 1000 * gs.size * gs.Tz / 100; continue; }
            if (it.t !== 'str' || !f) continue;
            const codes = codesOf(f, it.bytes); codesAll = codesAll.concat(codes);
            for (const c of codes) adv += ((widthOf(f, c) / 1000) * gs.size + gs.Tc + (!f.twoByte && c === 32 ? gs.Tw : 0)) * gs.Tz / 100;
          }
          tm = mul([1, 0, 0, 1, adv, 0], tm);
          const end = apply(mul(tm, gs.ctm), 0, gs.Ts);
          const el = { idx: texts.length, op: i, opName: o.op, font: f, fontName: gs.fontName, size: gs.size, x: start[0], y: start[1], xEnd: end[0], codes: codesAll, text: f ? uniOf(f, codesAll) : '', clip: gs.clip, clipRectOp: gs.clipRectOp ?? null, bt, ctm: gs.ctm.slice(), Tc: gs.Tc, Tw: gs.Tw, Tz: gs.Tz, Ts: gs.Ts, qDepth };
          el.norm = norm(el.text);
          if (bt) bt.shows.push(el.idx);
          texts.push(el); break;
        }
        default: break;
      }
    }
    return { src, ops, texts, shapes, cmSeen, parts, getFont, pageNode: node };
  }

  function bboxOf(path, ctm) {
    if (!path.length) return null; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of path) for (const [px, py] of [[p.x, p.y], [p.x + p.w, p.y + p.h]]) { const [X, Y] = apply(ctm, px, py); x0 = Math.min(x0, X); y0 = Math.min(y0, Y); x1 = Math.max(x1, X); y1 = Math.max(y1, Y); }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const intersect = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y); return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) }; };
  const contains = (outer, inner, tol = 0.6) => inner.x >= outer.x - tol && inner.y >= outer.y - tol && inner.x + inner.w <= outer.x + outer.w + tol && inner.y + inner.h <= outer.y + outer.h + tol;
  const ptIn = (r, x, y, tol = 0.6) => x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol;
  const overlapArea = (a, b) => { const r = intersect(a, b); return r.w * r.h; };
  const sameRect = (a, b, tol = 0.6) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;

  // ---------- locate the summary ----------
  const PATTERNS = {
    billet: /^billet ?:?$/,
    frais: /^frais de cheque ?:?$/,
    total: /^total a payer ?:?$/,
    reglement: /^total reglement ?:?$/,
    reste: /^reste a payer ?:?$/,
  };
  const ORDER = ['billet', 'frais', 'total', 'reglement', 'reste'];

  function locate(pages) {
    const hits = {}; for (const k of ORDER) hits[k] = [];
    const mode = [], ref = [], already = [];
    pages.forEach((pa, pi) => pa.texts.forEach((t) => {
      for (const k of ORDER) if (PATTERNS[k].test(t.norm)) hits[k].push({ pi, t });
      if (/^mode de paiement\b/.test(t.norm)) mode.push({ pi, t });
      if (/^ref\.? ?paiement\b/.test(t.norm)) ref.push({ pi, t });
      if (/^total h\.?t\b/.test(t.norm) || /^tva sur frais/.test(t.norm)) already.push(t);
    }));
    if (already.length && !hits.billet.length) flag('Cette facture semble déjà modifiée (« Total H.T » / « TVA sur frais » présents).');
    for (const k of ORDER) {
      const label = { billet: 'Billet', frais: 'Frais de chèque', total: 'Total à payer', reglement: 'Total Réglement', reste: 'Reste à payer' }[k];
      if (hits[k].length === 0) flag(`Ligne « ${label} » introuvable : mise en page non reconnue.`);
      if (hits[k].length > 1) flag(`Ligne « ${label} » présente ${hits[k].length} fois : traitement ambigu.`);
    }
    const pi = hits.billet[0].pi;
    if (ORDER.some((k) => hits[k][0].pi !== pi)) flag('Le récapitulatif financier est réparti sur plusieurs pages.');
    if (mode.length > 1 || ref.length > 1) flag('« Mode de paiement » ou « Réf. Paiement » apparaît plusieurs fois.');
    if ((mode[0] && mode[0].pi !== pi) || (ref[0] && ref[0].pi !== pi)) flag('« Mode de paiement » / « Réf. Paiement » ne sont pas sur la page du récapitulatif.');
    const pa = pages[pi];

    const rows = {};
    for (const k of ORDER) {
      const L = hits[k][0].t;
      const cands = pa.texts.filter((t) => t !== L && Math.abs(t.y - L.y) <= 1 && t.x > L.x && NUM_RE.test(t.text.trim()));
      if (!cands.length) flag(`Montant introuvable pour la ligne « ${L.text.trim()} ».`);
      cands.sort((a, b) => a.x - b.x); const V = cands[0];
      // row rectangle: smallest painted rect containing label start and value end
      const rects = pa.shapes.filter((s) => s.singleRect !== null && ptIn(s.bbox, L.x, L.y + 1) && ptIn(s.bbox, V.xEnd - 0.5, V.y + 1) && s.bbox.h < 40);
      if (!rects.length) flag(`Cadre de la ligne « ${L.text.trim()} » introuvable.`);
      rects.sort((a, b) => a.bbox.w * a.bbox.h - b.bbox.w * b.bbox.h);
      rows[k] = { label: L, value: V, rect: rects[0].bbox };
    }
    // geometry checks: one aligned column of adjacent rows, in the expected order
    const r0 = rows.billet.rect;
    for (let k = 0; k < ORDER.length; k++) {
      const r = rows[ORDER[k]].rect;
      if (Math.abs(r.x - r0.x) > 1 || Math.abs(r.w - r0.w) > 1 || Math.abs(r.h - r0.h) > 1) flag('Les lignes du récapitulatif ne sont pas alignées comme prévu.');
      if (k > 0) { const up = rows[ORDER[k - 1]].rect; if (Math.abs(up.y - (r.y + r.h)) > 1.2) flag('Les lignes du récapitulatif ne se suivent pas dans l’ordre attendu.'); }
    }
    return { pi, pa, rows, mode: mode[0] ? mode[0].t : null, ref: ref[0] ? ref[0].t : null };
  }

  const parseAmount = (s) => { const t = s.trim().replace(/[\s ]/g, ''); let d = t; if (/,\d{1,3}$/.test(t) && !/\.\d/.test(t)) d = t.replace(/\./g, '').replace(',', '.'); else d = t.replace(/,/g, ''); const v = Math.round(parseFloat(d) * 100); return Number.isFinite(v) ? v : NaN; };

  // ---------- fallback font (embedded once per document, only if needed) ----------
  const b64 = (str) => { if (typeof atob === 'function') { const bin = atob(str); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; } return new Uint8Array(Buffer.from(str, 'base64')); };
  function getFallback(doc, pa, style) {
    doc._fb = doc._fb || {}; if (doc._fb[style]) return doc._fb[style];
    if (!FALLBACK || !FALLBACK[style]) flag('Police de secours indisponible.');
    const { meta, b64: data } = FALLBACK[style]; const ttf = b64(data); const tt = parseTrueType(ttf);
    const ctx = doc.context; const sc = 1000 / meta.upem;
    const ff = ctx.flateStream(ttf, { Length1: ttf.length });
    const fontName = 'FLYFBK+' + meta.name;
    const desc = ctx.obj({ Type: 'FontDescriptor', FontName: fontName, Flags: 32, FontBBox: meta.bbox.map((v) => Math.round(v * sc)), ItalicAngle: 0, Ascent: Math.round(meta.asc * sc), Descent: Math.round(meta.desc * sc), CapHeight: Math.round(meta.cap * sc), StemV: style === 'bold' ? 120 : 80, FontFile2: ctx.register(ff) });
    const widths = [], uni = [];
    const chars = []; for (let c = 32; c < 127; c++) chars.push(c); for (const ch of 'éèêëàâçîïôûùÉÈÀÇ°') chars.push(ch.codePointAt(0));
    for (const c of chars) { const g = tt.lookup(c); if (g) { widths.push(g, [Math.round(tt.adv(g) * sc)]); uni.push(`<${hex4(g)}> <${hex4(c)}>`); } }
    let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n';
    for (let i = 0; i < uni.length; i += 100) { const part = uni.slice(i, i + 100); cmap += `${part.length} beginbfchar\n${part.join('\n')}\nendbfchar\n`; }
    cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
    const cid = ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: fontName, CIDSystemInfo: { Registry: PDFLib.PDFString.of('Adobe'), Ordering: PDFLib.PDFString.of('Identity'), Supplement: 0 }, FontDescriptor: ctx.register(desc), CIDToGIDMap: 'Identity', DW: 1000, W: widths });
    const t0 = ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: fontName, Encoding: 'Identity-H', DescendantFonts: [ctx.register(cid)], ToUnicode: ctx.register(ctx.flateStream(toBytes(cmap))) });
    const t0ref = ctx.register(t0);
    // add to the page font resources under an unused name
    const res = getResources(doc, pa.pageNode); if (!res) flag('Ressources de page introuvables.');
    let fonts = lk(doc, res.get(PDFName.of('Font'))); if (!fonts) { fonts = ctx.obj({}); res.set(PDFName.of('Font'), fonts); }
    let name = 'FlyFB' + (style === 'bold' ? 'B' : 'R'); let n = 0; while (fonts.get(PDFName.of(name))) name = 'FlyFB' + (style === 'bold' ? 'B' : 'R') + (++n);
    fonts.set(PDFName.of(name), t0ref);
    return (doc._fb[style] = { name, tt });
  }

  // ---------- main: process one PDF ----------
  async function processInvoice(inputBytes, opts = {}) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
    let doc;
    try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (e) { if (/encrypt/i.test(e.message)) flag('PDF protégé par mot de passe.'); flag('Fichier PDF illisible ou endommagé.'); }
    if (doc.isEncrypted) flag('PDF chiffré : traitement impossible sans risque.');
    const pagesObj = doc.getPages();
    if (!pagesObj.length) flag('PDF sans page.');
    const pages = pagesObj.map((p) => analyzePage(doc, p));
    const loc = locate(pages);
    const { pa, rows } = loc;

    // amounts as written (never recomputed); a consistency check only
    const amounts = { billet: rows.billet.value.text.trim(), frais: rows.frais.value.text.trim(), total: rows.total.value.text.trim(), reglement: rows.reglement.value.text.trim(), reste: rows.reste.value.text.trim() };
    const sum = parseAmount(amounts.billet) + parseAmount(amounts.frais);
    if (!(sum === parseAmount(amounts.total))) flag(`Incohérence : Billet (${amounts.billet}) + Frais (${amounts.frais}) ≠ Total à payer (${amounts.total}). Facture laissée intacte pour vérification.`);

    // unexpected content inside the summary box?
    const box = { x: rows.billet.rect.x, y: rows.reste.rect.y, w: rows.billet.rect.w, h: rows.billet.rect.y + rows.billet.rect.h - rows.reste.rect.y };
    const known = new Set(ORDER.flatMap((k) => [rows[k].label, rows[k].value]));
    for (const t of pa.texts) if (!known.has(t) && t.text.trim() && ptIn(box, t.x + 0.5, t.y + 1, -0.5)) flag(`Contenu inattendu dans le récapitulatif : « ${t.text.trim()} ».`);

    const edits = []; // {start, end, text}
    const removeText = new Set();
    const removeShape = new Set();
    const removedZones = [rows.reglement.rect, rows.reste.rect];
    for (const k of ['reglement', 'reste']) { removeText.add(rows[k].label); removeText.add(rows[k].value); }

    const leftLimit = box.x - 1;
    for (const t of [loc.mode, loc.ref]) {
      if (!t) continue;
      if (t.x >= leftLimit) flag('« Mode de paiement » / « Réf. Paiement » ne sont pas à l’emplacement attendu.');
      removeText.add(t);
      for (const o of pa.texts) if (o !== t && Math.abs(o.y - t.y) <= 1 && o.x > t.x && o.x < leftLimit) removeText.add(o);
      if (t.clip && t.clip.h < 40 && t.clip.w < box.x) {
        const zone = t.clip;
        const others = pa.texts.filter((o) => !removeText.has(o) && o.text.trim() && ptIn(zone, o.x + 0.5, o.y + 1, -0.5));
        if (others.length) flag(`La zone « ${t.text.trim()} » contient d’autres informations : « ${others[0].text.trim()} ».`);
        removedZones.push(zone);
      }
    }
    // shapes to hide: entirely inside a removed zone. Shapes partly overlapping → unsafe
    for (const s of pa.shapes) {
      const inZone = removedZones.some((z) => contains(z, s.bbox));
      if (inZone) { removeShape.add(s); continue; }
      for (const z of removedZones) {
        const ov = overlapArea(z, s.bbox);
        if (ov > 2 && !contains(s.bbox, box, 1)) flag('Un élément graphique chevauche la zone à supprimer : modification non sûre.');
      }
    }
    // text that falls inside a removed zone must be one we remove
    for (const t of pa.texts) if (!removeText.has(t) && t.text.trim() && removedZones.some((z) => ptIn(z, t.x + 0.5, t.y + 1, -0.5))) flag(`Texte inattendu dans la zone à supprimer : « ${t.text.trim()} ».`);

    // text removal: show op must be the last show of its BT
    for (const t of removeText) {
      const b = t.bt; if (!b) flag('Structure de texte non reconnue.');
      const pos = b.shows.indexOf(t.idx);
      if (pos !== b.shows.length - 1) {
        // all later shows in this BT must also be removed
        for (const j of b.shows.slice(pos + 1)) if (!removeText.has(pa.texts[j])) flag('Structure de texte non reconnue (plusieurs textes dans le même bloc).');
      }
      const o = pa.ops[t.op]; edits.push({ start: o.start, end: o.end, text: '' });
    }
    for (const s of removeShape) { const o = pa.ops[s.paintOp]; edits.push({ start: o.opStart, end: o.end, text: 'n' }); }

    // label swaps
    const fontChanges = new Map(); // font -> Set(gid)
    const swaps = {};
    for (const k of ['billet', 'frais']) {
      const L = rows[k].label; const f = L.font; const newText = NEW_LABELS[k];
      if (!f || !f.twoByte || f.encoding !== '/Identity-H' || f.cidToGid !== '/Identity') flag('Police du libellé non prise en charge pour la réécriture.');
      if (L.Tc || L.Tw || L.Tz !== 100 || L.Ts) flag('Espacement de texte particulier : réécriture non sûre.');
      if (L.opName !== 'Tj' && L.opName !== 'TJ') flag('Opérateur de texte non pris en charge.');
      const m = L.ctm; if (Math.abs(m[1]) > 1e-6 || Math.abs(m[2]) > 1e-6 || m[0] <= 0 || m[3] <= 0) flag('Texte transformé (rotation) : réécriture non sûre.');
      if (!f._tt) {
        if (!f.fontFile2) flag('Police non intégrée : impossible d’écrire le nouveau libellé avec la même police.');
        f._tt = parseTrueType(streamBytes(doc, f.fontFile2));
        if (!f._tt) flag('Police intégrée illisible.');
        // sanity: embedded font program must agree with the PDF widths
        for (const [g, w] of f.widths) { const ww = Math.round(f._tt.adv(g) * 1000 / f._tt.upem); if (Math.abs(ww - w) > 2) flag('Largeurs de police incohérentes : réécriture non sûre.'); }
      }
      // pick, per character, the invoice's own glyph when its outline exists, else the metric-compatible fallback
      const useOwn = (ch) => { const g = f._tt.lookup(ch.codePointAt(0)); if (!g) return 0; if (ch === ' ') return f._tt.adv(g) > 0 ? g : 0; return f._tt.hasOutline(g) ? g : 0; };
      const gw = (g) => (f.widths.has(g) ? f.widths.get(g) : Math.round(f._tt.adv(g) * 1000 / f._tt.upem));
      const segs = [];
      for (const ch of newText) {
        let g = useOwn(ch), fb = null;
        if (!g) {
          fb = getFallback(doc, pa, /bold/i.test(f.base) ? 'bold' : 'regular');
          g = fb.tt.lookup(ch.codePointAt(0)); if (!g || (ch !== ' ' && !fb.tt.hasOutline(g))) flag(`Caractère « ${ch} » indisponible.`);
        }
        const w = fb ? Math.round(fb.tt.adv(g) * 1000 / fb.tt.upem) : gw(g);
        const last = segs[segs.length - 1];
        if (last && last.fb === fb) { last.gids.push(g); last.w += w; last.chars.push(ch); } else segs.push({ fb, gids: [g], w, chars: [ch] });
      }
      const scaleX = m[0];
      const oldW = L.codes.reduce((s, c) => s + widthOf(f, c), 0) * L.size / 1000;
      const newW = segs.reduce((s, sg) => s + sg.w, 0) * L.size / 1000;
      const b = L.bt; if (!b || b.shows.length !== 1 || !b.pos || b.pos.length !== 1 || pa.ops[b.pos[0]].op !== 'Td') flag('Positionnement du libellé non reconnu.');
      const tdOp = pa.ops[b.pos[0]]; const [tdx, tdy] = tdOp.args.map((x) => x.v);
      const newTdx = tdx + (oldW - newW);
      const newLeftUser = L.xEnd - newW * scaleX;
      if (newLeftUser < rows[k].rect.x + 3) flag('Le nouveau libellé ne tient pas dans la ligne.');
      edits.push({ start: tdOp.start, end: tdOp.end, text: `${fmt(newTdx)} ${fmt(tdy)} Td` });
      const so = pa.ops[L.op];
      const showText = segs.map((sg) => sg.fb
        ? `/${sg.fb.name} ${fmt(L.size)} Tf <${sg.gids.map(hex4).join('')}> Tj /${L.fontName} ${fmt(L.size)} Tf`
        : `<${sg.gids.map(hex4).join('')}> Tj`).join(' ');
      edits.push({ start: so.start, end: so.end, text: showText });
      // widen the label clip (and its matching background) if needed, keeping its right edge
      if (L.clip && newLeftUser < L.clip.x + 2) {
        const newClipX = newLeftUser - 4;
        if (L.clipRectOp === null) flag('Zone de découpe du libellé non reconnue.');
        const cop = pa.ops[L.clipRectOp]; const [cx, cy, cw, ch] = cop.args.map((x) => x.v);
        const dx = (L.clip.x - newClipX) / scaleX;
        edits.push({ start: cop.start, end: cop.end, text: `${fmt(cx - dx)} ${fmt(cy)} ${fmt(cw + dx)} ${fmt(ch)} re` });
        for (const s of pa.shapes) if (s.kind === 'fill' && s.singleRect !== null && sameRect(s.bbox, L.clip) && !removeShape.has(s)) {
          const rop = pa.ops[s.singleRect]; const [rx, ry, rw, rh] = rop.args.map((x) => x.v);
          edits.push({ start: rop.start, end: rop.end, text: `${fmt(rx - dx)} ${fmt(ry)} ${fmt(rw + dx)} ${fmt(rh)} re` });
        }
      }
      if (!fontChanges.has(f)) fontChanges.set(f, new Map());
      for (const sg of segs) if (!sg.fb) sg.gids.forEach((g, j) => fontChanges.get(f).set(g, { w: gw(g), ch: sg.chars[j] }));
      if (segs.some((sg) => sg.fb)) swaps.fallbackChars = (swaps.fallbackChars || '') + segs.filter((sg) => sg.fb).map((sg) => sg.chars.join('')).join('');
      swaps[k] = { from: L.text.trim(), to: newText };
    }

    // apply edits (non-overlapping, from the end)
    edits.sort((a, b) => b.start - a.start);
    for (let j = 1; j < edits.length; j++) if (edits[j].end > edits[j - 1].start) flag('Modifications qui se chevauchent : abandon par sécurité.');
    let out = pa.src;
    for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);

    // font: add missing widths + ToUnicode entries for the new glyphs
    for (const [f, gmap] of fontChanges) {
      const addW = [], addU = [];
      for (const [g, { w, ch }] of gmap) {
        if (!f.widths.has(g)) { addW.push([g, w]); f.widths.set(g, w); }
        if (!f.toUni || !f.toUni.has(g)) addU.push([g, ch]);
      }
      if (addW.length) {
        if (!f.W) { f.W = doc.context.obj([]); f.cid.set(PDFName.of('W'), f.W); }
        for (const [g, w] of addW) { f.W.push(PDFNumber.of(g)); f.W.push(doc.context.obj([w])); }
      }
      if (addU.length && f.toUni) {
        const tuObj = f.dict.get(PDFName.of('ToUnicode'));
        let cm = latin1(streamBytes(doc, tuObj));
        const block = `${addU.length} beginbfchar\n${addU.map(([g, ch]) => `<${hex4(g)}> <${hex4(ch.charCodeAt(0))}>`).join('\n')}\nendbfchar\n`;
        const at = cm.lastIndexOf('endcmap'); if (at < 0) flag('Table de caractères (ToUnicode) non reconnue.');
        cm = cm.slice(0, at) + block + cm.slice(at);
        const ns = doc.context.flateStream(toBytes(cm));
        if (tuObj instanceof PDFRef) doc.context.assign(tuObj, ns); else f.dict.set(PDFName.of('ToUnicode'), doc.context.register(ns));
      }
    }

    // write the new content stream for that page only
    const pageNode = pagesObj[loc.pi].node;
    const newStream = doc.context.flateStream(toBytes(out));
    pageNode.set(PDFName.of('Contents'), doc.context.register(newStream));
    const outBytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });

    const plan = {
      pageIndex: loc.pi,
      amounts, swaps,
      removed: [...removeText].map((t) => t.text.trim()),
      zone: unionRect([box, ...removedZones, rows.billet.label.clip || rows.billet.rect, rows.frais.label.clip || rows.frais.rect]),
    };
    const report = await verify(bytes, outBytes, plan);
    if (!report.ok) flag('Contrôle après modification échoué : ' + report.errors.join(' ; '));
    return { bytes: outBytes, plan, report };
  }

  const unionRect = (rs) => { const x0 = Math.min(...rs.map((r) => r.x)), y0 = Math.min(...rs.map((r) => r.y)), x1 = Math.max(...rs.map((r) => r.x + r.w)), y1 = Math.max(...rs.map((r) => r.y + r.h)); return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; };

  // group the text runs drawn inside one BT…ET block into one logical line
  function linesOf(an) {
    const out = []; const byBt = new Map();
    for (const t of an.texts) {
      if (t.bt && byBt.has(t.bt)) { const l = byBt.get(t.bt); l.text += t.text; l.xEnd = t.xEnd; l.els.push(t); continue; }
      const l = { text: t.text, x: t.x, y: t.y, xEnd: t.xEnd, els: [t] }; out.push(l); if (t.bt) byBt.set(t.bt, l);
    }
    out.forEach((l) => (l.norm = norm(l.text)));
    return out;
  }

  // ---------- independent verification of the output ----------
  async function verify(origBytes, outBytes, plan) {
    const errors = [];
    const A = await PDFDocument.load(origBytes, { updateMetadata: false });
    const B = await PDFDocument.load(outBytes, { updateMetadata: false });
    const pa = A.getPages(), pb = B.getPages();
    if (pa.length !== pb.length) errors.push('nombre de pages différent');
    pa.forEach((p, i) => { const s1 = p.getSize(), s2 = pb[i] && pb[i].getSize(); if (!s2 || Math.abs(s1.width - s2.width) > 0.01 || Math.abs(s1.height - s2.height) > 0.01) errors.push(`dimensions de la page ${i + 1} modifiées`); });
    const key = (t) => `${t.fontName}|${t.size}|${t.x.toFixed(2)}|${t.y.toFixed(2)}|${t.text}`;
    const skey = (s) => `${s.kind}|${s.bbox.x.toFixed(2)}|${s.bbox.y.toFixed(2)}|${s.bbox.w.toFixed(2)}|${s.bbox.h.toFixed(2)}`;
    let changedTexts = 0;
    for (let i = 0; i < pa.length && i < pb.length; i++) {
      const a = analyzePage(A, pa[i]), b = analyzePage(B, pb[i]);
      const bag = new Map(); for (const t of b.texts) bag.set(key(t), (bag.get(key(t)) || 0) + 1);
      const missing = [];
      for (const t of a.texts) { const k = key(t); if (bag.get(k)) bag.set(k, bag.get(k) - 1); else missing.push(t); }
      const added = []; for (const t of b.texts) { const k = key(t); if (bag.get(k) > 0) { added.push(t); bag.set(k, bag.get(k) - 1); } }
      if (i !== plan.pageIndex) { if (missing.length || added.length) errors.push(`page ${i + 1} modifiée alors qu’elle ne devait pas l’être`); continue; }
      // texts allowed to disappear: the removed ones and the two old labels
      const allowedGone = [...plan.removed, plan.swaps.billet.from, plan.swaps.frais.from];
      const gone = missing.map((t) => t.text.trim());
      for (const g of gone) { const ix = allowedGone.indexOf(g); if (ix < 0) errors.push(`texte modifié par erreur : « ${g} »`); else allowedGone.splice(ix, 1); }
      if (allowedGone.length) errors.push('élément attendu non supprimé : ' + allowedGone.join(', '));
      const addedLines = []; const seen = new Set();
      const bLines = linesOf(b);
      for (const t of added) { const l = bLines.find((x) => x.els.includes(t)); if (l && !seen.has(l)) { seen.add(l); addedLines.push(l); } }
      for (const l of addedLines) for (const e of l.els) if (!added.includes(e)) errors.push('ligne modifiée partiellement');
      const nw = addedLines.map((l) => l.text.trim()).sort(); const exp = [plan.swaps.billet.to, plan.swaps.frais.to].sort();
      if (JSON.stringify(nw) !== JSON.stringify(exp)) errors.push('texte ajouté inattendu : ' + nw.join(', '));
      changedTexts = missing.length + added.length;
      // shapes outside the zone must be identical
      const out = (s) => !contains(plan.zone, s.bbox, 0.8);
      const sa = a.shapes.filter(out).map(skey).sort(), sb = b.shapes.filter(out).map(skey).sort();
      if (JSON.stringify(sa) !== JSON.stringify(sb)) errors.push('éléments graphiques modifiés hors de la zone ciblée');
      // amounts in the new summary
      const bl = linesOf(b);
      const rowVal = (re) => { const L = bl.filter((t) => re.test(t.norm)); if (L.length !== 1) return null; const v = bl.filter((t) => t !== L[0] && Math.abs(t.y - L[0].y) <= 1 && t.x > L[0].x && NUM_RE.test(t.text.trim())).sort((p, q) => p.x - q.x)[0]; return v ? v.text.trim() : null; };
      if (rowVal(/^total h\.t ?:?$/) !== plan.amounts.billet) errors.push('montant Total H.T différent du Billet');
      if (rowVal(/^tva sur frais 9% ?:?$/) !== plan.amounts.frais) errors.push('montant TVA différent des Frais de chèque');
      if (rowVal(/^total a payer ?:?$/) !== plan.amounts.total) errors.push('Total à payer modifié');
      for (const re of [/^billet ?:?$/, /^frais de cheque/, /^total reglement/, /^reste a payer/, /^mode de paiement/, /^ref\.? ?paiement/]) if (bl.some((t) => re.test(t.norm))) errors.push('une ligne à supprimer est encore présente');
    }
    return { ok: errors.length === 0, errors, changedTexts, zone: plan.zone };
  }

  return { processInvoice, verify, analyzePage, ENGINE_VERSION, FlagError };
});
