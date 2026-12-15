/*
 * Fly invoice analyser (Phase 1): READ-ONLY.
 *
 * Reads an invoice PDF and describes what it contains: language, layout, ticket lines,
 * refunds, non-ticket services (hotel, visa, other), the financial summary, the amount
 * in words and possible commission lines. Every finding carries a confidence level, and
 * every inconsistency or ambiguity becomes a warning or a reason for manual review.
 *
 * It never modifies, saves or re-generates a PDF, never invents missing data and never
 * makes financial assumptions: amounts are read as printed and only compared.
 * Amounts are handled as integer cents.
 *
 * Works in the browser (global PDFLib + FlyEngine) and in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.FlyAnalyzer = factory;
})(typeof self !== 'undefined' ? self : this, function (PDFLib, Engine) {
  'use strict';
  const VERSION = '0.3.0';
  const { PDFDocument } = PDFLib;

  // ---------- text helpers ----------
  const norm = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ /g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();
  const hnorm = (t) => norm(t).replace(/[^a-z0-9.%؀-ۿ]+/g, ' ').trim(); // header form: "N° BILLET" -> "n billet"
  const AMOUNT_RE = /^-?\d{1,3}(?:,\d{3})*\.\d{2}$|^-?\d+\.\d{2}$|^-?\d{1,3}(?:[ . ]\d{3})*,\d{2}$/;
  function parseAmount(s) {
    const t = String(s).trim();
    if (!AMOUNT_RE.test(t)) return null;
    const neg = t.startsWith('-'); const u = neg ? t.slice(1) : t;
    let digits;
    if (/,\d{2}$/.test(u) && !/\.\d{2}$/.test(u)) digits = u.replace(/[ . ]/g, '').replace(',', '.'); else digits = u.replace(/,/g, '');
    const [i, d] = digits.split('.');
    const cents = Number(i) * 100 + Number(d);
    return Number.isSafeInteger(cents) ? (neg ? -cents : cents) : null;
  }
  const fmtAmount = (c) => { if (c === null || c === undefined) return '—'; const neg = c < 0; const a = Math.abs(c); const i = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); return (neg ? '-' : '') + i + '.' + String(a % 100).padStart(2, '0'); };
  const DATE_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
  const parseDate = (s) => { const m = DATE_RE.exec(String(s).trim()); if (!m) return null; const [d, mo, y] = [+m[1], +m[2], +m[3]]; if (mo < 1 || mo > 12 || d < 1 || d > 31) return null; return { d, m: mo, y, key: y * 10000 + mo * 100 + d, text: s.trim() }; };
  const dayNumber = (dt) => Math.round(Date.UTC(dt.y, dt.m - 1, dt.d) / 86400000);

  // French amount in words -> cents (returns null if any word is not understood)
  const FR_UNITS = { zero: 0, un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15, seize: 16, vingt: 20, vingts: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60 };
  function parseFrenchWords(text) {
    const words = norm(text).replace(/[-,.]/g, ' ').split(' ').filter(Boolean);
    let total = 0, cur = 0, seen = false, prev = null, cents = null, inCents = false, cTotal = 0, cCur = 0;
    const flush = () => total + cur;
    for (const w of words) {
      if (w === 'et') continue;
      if (/^dinars?$|^da$/.test(w)) { inCents = true; continue; }
      if (/^centimes?$/.test(w)) { cents = cCur + cTotal; continue; }
      if (inCents) {
        if (w in FR_UNITS) { cCur += (w.startsWith('vingt') && prev === 'quatre') ? 76 : FR_UNITS[w]; prev = w; continue; }
        return null;
      }
      if (w in FR_UNITS) { cur += (w.startsWith('vingt') && prev === 'quatre') ? 76 : FR_UNITS[w]; seen = true; }
      else if (w === 'cent' || w === 'cents') { cur = (cur || 1) * 100; seen = true; }
      else if (w === 'mille') { total += (cur || 1) * 1000; cur = 0; seen = true; }
      else if (/^millions?$/.test(w)) { total += (cur || 1) * 1e6; cur = 0; seen = true; }
      else if (/^milliards?$/.test(w)) { total += (cur || 1) * 1e9; cur = 0; seen = true; }
      else return null;
      prev = w;
    }
    if (!seen) return null;
    return flush() * 100 + (cents || 0);
  }

  const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mme', 'mlle', 'mstr', 'chd', 'inf', 'dr', 'm']);
  const nameTokens = (s) => norm(s).replace(/\(.*?\)/g, ' ').replace(/[^a-z؀-ۿ]+/g, ' ').split(' ').filter((w) => w && !TITLES.has(w));
  function sameTraveler(a, b) {
    const A = new Set(nameTokens(a)), B = new Set(nameTokens(b));
    if (!A.size || !B.size) return false;
    const [small, big] = A.size <= B.size ? [A, B] : [B, A];
    for (const w of small) if (!big.has(w)) return false;
    return small.size >= 2 || small.size === big.size;
  }

  // ---------- dictionaries (labels, by language; no customer-specific rule) ----------
  const TICKET_HEADER = {
    date: ['date'], carrier: ['trp', 'cie', 'compagnie', 'airline', 'carrier', 'transporteur'],
    ticket: ['n billet', 'no billet', 'num billet', 'billet', 'ticket', 'ticket no', 'n ticket', 'ticket number'],
    passenger: ['passager', 'passagers', 'passenger', 'nom', 'name'],
    destination: ['destination', 'trajet', 'itineraire', 'routing', 'route'],
    amount: ['ttc', 'montant', 'amount', 'h.t', 'ht', 'prix', 'total'],
  };
  const SERVICE_HEADER = { date: ['date'], service: ['service', 'type', 'prestation'], operation: ['operation', 'description', 'designation', 'libelle'], amount: ['montant', 'amount', 'ttc', 'prix'] };
  const SUMMARY = [
    ['billet', /^billets? ?:?$|^tickets? ?:?$/],
    ['produits', /^produits? ?:?$|^products? ?:?$/],
    ['frais', /^frais de cheque ?:?$/],
    ['total', /^total a payer ?:?$|^total due ?:?$|^amount due ?:?$/],
    ['reglement', /^total reglement ?:?$|^total paid ?:?$/],
    ['reste', /^reste a payer ?:?$|^balance due ?:?$/],
  ];
  const EDITED_LABELS = /^total h\.?t\.? ?:?$|^tva sur frais|^total ttc ?:?$|^montant des prestations/;
  const COMMISSION_RE = /\bcommissions?\b|\bfrais de service\b|\bhonoraires?\b|\bservice fees?\b|\bfrais d.agence\b|\bagency fees?\b|عمولة/;
  const TOTALS_RE = /^totaux ?:?$|^totals? ?:?$/;
  const SERVICE_TYPES = [['hotel', /^hotel|^hebergement|^accommodation/], ['visa', /^visa/], ['ticketProduct', /^billet|^ticket/], ['insurance', /^assurance|^insurance/], ['transfer', /^transfert|^transfer/]];
  const LANG_WORDS = {
    fr: ['facture', 'billet', 'passager', 'destination', 'montant', 'arrete', 'presente', 'somme', 'total a payer', 'frais', 'reste a payer', 'reglement', 'mode de paiement', 'page', 'nuitees', 'dinars', 'produits', 'operation', 'agence', 'voyages'],
    en: ['invoice', 'ticket', 'passenger', 'amount', 'total due', 'payment', 'balance', 'fees', 'nights', 'travel', 'agency', 'products', 'operation', 'date'],
  };

  // ---------- cells: texts grouped by their clipping rectangle ----------
  function buildCells(an, pageIndex) {
    const groups = new Map();
    for (const t of an.texts) {
      if (!t.text || !t.text.trim()) continue;
      const box = t.clip && t.clip.w > 0 && t.clip.h > 0 ? t.clip : { x: t.x, y: t.y - (t.size || 8) * 0.25, w: Math.max(1, t.xEnd - t.x), h: (t.size || 8) * 1.2 };
      const key = t.clip ? `${box.x.toFixed(1)}|${box.y.toFixed(1)}|${box.w.toFixed(1)}|${box.h.toFixed(1)}` : `t${t.idx}`;
      if (!groups.has(key)) groups.set(key, { page: pageIndex, x: box.x, y: box.y, w: box.w, h: box.h, texts: [], clipped: !!t.clip });
      groups.get(key).texts.push(t);
    }
    const cells = [];
    for (const c of groups.values()) {
      c.texts.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = []; for (const t of c.texts) { const l = lines.find((L) => Math.abs(L.y - t.y) < 1); if (l) { l.parts.push(t); } else lines.push({ y: t.y, parts: [t] }); }
      c.lines = lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((t) => t.text).join('').trim()).filter(Boolean);
      c.text = c.lines.join(' ').replace(/\s+/g, ' ').trim();
      c.norm = norm(c.text); c.hnorm = hnorm(c.text);
      c.size = Math.max(...c.texts.map((t) => t.size || 0));
      c.top = c.y + c.h; c.cx = c.x + c.w / 2; c.cy = c.y + c.h / 2;
      cells.push(c);
    }
    return cells;
  }

  // ---------- tables ----------
  function findHeader(cells, dict, minKeys) {
    const rows = groupRows(cells);
    let best = null;
    for (const r of rows) {
      const cols = []; const used = new Set();
      for (const c of r.cells) for (const [k, syn] of Object.entries(dict)) if (!used.has(k) && syn.includes(c.hnorm)) { cols.push({ key: k, x0: c.x, x1: c.x + c.w, label: c.text, cell: c }); used.add(k); break; }
      if (used.size >= minKeys && (!best || used.size > best.cols.length)) best = { row: r, cols: cols.sort((a, b) => a.x0 - b.x0) };
    }
    return best;
  }
  function groupRows(cells) {
    const rows = [];
    for (const c of [...cells].sort((a, b) => b.y - a.y)) {
      const r = rows.find((R) => R.page === c.page && Math.abs(R.y - c.y) <= 1.2);
      if (r) { r.cells.push(c); r.top = Math.max(r.top, c.top); } else rows.push({ page: c.page, y: c.y, top: c.top, cells: [c] });
    }
    return rows.sort((a, b) => a.page - b.page || b.y - a.y);
  }
  const colOf = (cols, c) => cols.find((k) => c.x >= k.x0 - 1.5 && c.x + c.w <= k.x1 + 1.5);

  // walks the rows directly under a header while they stay contiguous and aligned on its columns
  function readTable(cells, header, consumed) {
    const cols = header.cols; const x0 = cols[0].x0, x1 = cols[cols.length - 1].x1;
    const below = cells.filter((c) => c.page === header.row.page && !consumed.has(c) && c.top <= header.row.y + 1.5 && c.x >= x0 - 1.5 && c.x + c.w <= x1 + 1.5);
    const rows = groupRows(below);
    const out = { rows: [], totalsRow: null, stopReason: 'end of page', anomalies: [] };
    let expectTop = header.row.y;
    for (const r of rows) {
      if (Math.abs(r.top - expectTop) > 1.6) { out.stopReason = 'gap after last row'; break; }
      const totals = r.cells.find((c) => TOTALS_RE.test(c.norm));
      if (totals) { out.totalsRow = r; out.stopReason = 'totals row'; break; }
      const mapped = {}; let misaligned = null;
      for (const c of r.cells) { const k = colOf(cols, c); if (!k) { misaligned = c; break; } (mapped[k.key] = mapped[k.key] || []).push(c); }
      if (misaligned) { out.stopReason = 'row not aligned with the columns'; break; }
      out.rows.push({ row: r, mapped });
      expectTop = r.y;
    }
    return out;
  }

  // ---------- main ----------
  async function analyzeInvoice(inputBytes, opts = {}) {
    const bytes = inputBytes instanceof Uint8Array ? inputBytes.slice() : new Uint8Array(inputBytes); // private copy: the caller's bytes are never touched
    const A = { analyzerVersion: VERSION, file: {}, source: {}, language: {}, layout: {}, document: {}, tickets: null, services: null, summary: null, amountInWords: null, payment: {}, commission: {}, checks: [], warnings: [], confirmations: [], status: 'ok', recommendation: null };
    const check = (id, label, status, detail, values) => A.checks.push({ id, label, status, detail: detail || '', values: values || null });
    const warn = (level, text) => A.warnings.push({ level, text }); // level: review | warning | info

    let doc;
    try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (e) { A.status = 'unsupported'; warn('review', /encrypt/i.test(e.message) ? 'PDF protégé : analyse impossible.' : 'PDF illisible ou endommagé.'); return finish(A); }
    const pages = doc.getPages();
    A.file = { pages: pages.length, producer: safe(() => doc.getProducer()), creator: safe(() => doc.getCreator()) };
    if (!pages.length) { A.status = 'unsupported'; warn('review', 'PDF sans page.'); return finish(A); }

    const cells = [];
    pages.forEach((p, i) => { try { cells.push(...buildCells(Engine.analyzePage(doc, p), i)); } catch (e) { warn('review', `Page ${i + 1} illisible : ${e.message}`); } });
    const allText = cells.map((c) => c.norm).join(' \n ');
    const undecoded = (allText.match(/�/g) || []).length;

    // language
    const arabic = (allText.match(/[؀-ۿ]/g) || []).length, letters = (allText.match(/[a-z؀-ۿ]/g) || []).length || 1;
    const score = {}; for (const [lg, ws] of Object.entries(LANG_WORDS)) score[lg] = ws.reduce((s, w) => s + (new RegExp(`(^|[^a-z])${w.replace(/\./g, '\\.')}([^a-z]|$)`).test(allText) ? 1 : 0), 0);
    score.ar = arabic / letters > 0.3 ? 99 : 0;
    const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
    const [lang, top] = ranked[0], second = ranked[1][1];
    A.language = { code: top > 0 ? lang : 'unknown', confidence: undecoded > 5 ? 'low' : top >= 8 && top >= 3 * Math.max(1, second) ? 'high' : top >= 3 && top > second ? 'medium' : 'low', evidence: { keywordHits: score, arabicShare: +(arabic / letters).toFixed(3), undecodedChars: undecoded } };
    if (A.language.confidence === 'low') warn('review', 'Langue de la facture incertaine : choisir la langue manuellement.');

    // already-edited / not an original export
    const edited = cells.filter((c) => EDITED_LABELS.test(c.norm));
    const consumed = new Set();
    const tHead = findHeader(cells, TICKET_HEADER, 4);
    const sHead = findHeader(cells.filter((c) => !tHead || !tHead.row.cells.includes(c)), SERVICE_HEADER, 3);

    // summary labels (cells not in a table)
    const tTable = tHead ? readTable(cells, tHead, consumed) : null;
    if (tTable) for (const r of tTable.rows) for (const c of r.row.cells) consumed.add(c);
    if (tTable && tTable.totalsRow) for (const c of tTable.totalsRow.cells) consumed.add(c);
    const sTable = sHead ? readTable(cells, sHead, consumed) : null;
    if (sTable) for (const r of sTable.rows) for (const c of r.row.cells) consumed.add(c);
    if (tHead) tHead.row.cells.forEach((c) => consumed.add(c));
    if (sHead) sHead.row.cells.forEach((c) => consumed.add(c));

    const summaryHits = {};
    for (const c of cells) { if (consumed.has(c)) continue; for (const [k, re] of SUMMARY) if (re.test(c.norm)) (summaryHits[k] = summaryHits[k] || []).push(c); }

    A.source = {
      kind: edited.length && !summaryHits.billet ? 'already-edited' : 'fly-export',
      evidence: [`créateur : ${A.file.creator || '—'}`, `producteur : ${A.file.producer || '—'}`].concat(edited.length ? [`libellés déjà modifiés : ${edited.map((c) => '« ' + c.text + ' »').join(', ')}`] : []),
    };
    if (A.source.kind === 'already-edited') {
      A.status = 'unsupported';
      warn('review', 'Cette facture semble déjà modifiée (libellés « Total H.T », « TVA sur frais » ou similaires). Utiliser l’export Fly d’origine.');
      A.layout = { id: 'not-an-original', confidence: 'high' };
      return finish(A);
    }

    // layout
    const evidence = { ticketHeader: !!tHead, serviceHeader: !!sHead, summaryLabels: Object.keys(summaryHits), totalsRow: !!(tTable && tTable.totalsRow), amountInWordsLabel: cells.some((c) => /^arrete la presente facture/.test(c.norm)), generatorMark: cells.some((c) => /flyapp/.test(c.norm)) };
    const layoutOk = evidence.ticketHeader && summaryHits.billet && summaryHits.total;
    A.layout = { id: layoutOk ? 'fly-standard' : 'unknown', confidence: layoutOk && evidence.totalsRow && evidence.amountInWordsLabel ? 'high' : layoutOk ? 'medium' : 'low', evidence, pages: pages.length };
    if (!layoutOk) { A.status = 'unsupported'; warn('review', 'Mise en page non reconnue (tableau des billets ou récapitulatif introuvable).'); return finish(A); }
    if (pages.length > 1) warn('review', `Facture de ${pages.length} pages : la lecture multi-pages n’est pas encore validée.`);

    // document header
    const numCells = cells.map((c) => /(?:n[°o]\.?|no\.|invoice no\.?)\s*(\*?[\w/-]+)\s+(?:du|dated|of)\s+(\d{2}\/\d{2}\/\d{4})/i.exec(c.text)).filter(Boolean);
    const nums = [...new Set(numCells.map((m) => m[1] + ' du ' + m[2]))];
    if (numCells.length) A.document.invoiceNumber = numCells[0][1], A.document.invoiceDate = numCells[0][2];
    A.document.numberConfidence = nums.length === 1 ? (numCells.length > 1 ? 'high' : 'medium') : 'low';
    if (nums.length > 1) warn('review', `Numéros de facture différents sur la page : ${nums.join(' / ')}.`);
    if (!numCells.length) warn('warning', 'Numéro / date de facture introuvables.');
    const invDate = A.document.invoiceDate ? parseDate(A.document.invoiceDate) : null;
    A.document.dateKinds = { invoice: 'date de facture (en-tête)', ticketRows: 'non précisé (émission ou voyage)', serviceRows: 'non précisé (vente ou prestation)', hotelPeriod: 'dates de prestation (séjour)' };
    const nifCells = cells.filter((c) => /\bnif\b/.test(c.norm) && tHead && c.y > tHead.row.top).sort((a, b) => b.y - a.y);
    if (nifCells[0]) { const blk = nifCells[0]; const above = cells.filter((c) => c !== blk && Math.abs(c.x - blk.x) < 2 && c.y >= blk.top - 1).sort((a, b) => a.y - b.y)[0]; if (above) A.document.client = { name: above.text, confidence: 'medium' }; }
    const pg = cells.map((c) => /^page (\d+) ?\/ ?(\d+)$/.exec(c.norm)).find(Boolean);
    if (pg && +pg[2] !== pages.length) warn('review', `La page indique « ${pg[0]} » mais le PDF contient ${pages.length} page(s) : facture peut-être incomplète.`);

    // ---------- tickets ----------
    const T = { columns: tHead.cols.map((c) => ({ key: c.key, label: c.label })), amountBasis: null, rows: [], printedTotal: null, computedTotal: 0, confidence: 'high', stopReason: tTable.stopReason };
    const amountCol = tHead.cols.find((c) => c.key === 'amount');
    T.amountBasis = amountCol ? amountCol.label : null;
    if (!amountCol) { T.confidence = 'low'; warn('review', 'Colonne des montants du tableau des billets introuvable.'); }
    for (const { row, mapped } of tTable.rows) {
      const get = (k) => (mapped[k] || []).map((c) => c.text).join(' ').trim();
      const amtText = get('amount'); const amount = parseAmount(amtText);
      const r = { date: get('date'), dateKind: 'unspecified', carrier: get('carrier'), ticketNumber: get('ticket'), passenger: get('passenger'), destination: get('destination'), amountText: amtText, amount, kind: amount !== null && amount < 0 ? 'refund' : 'ticket', notes: [] };
      if (amount === null) { T.confidence = 'low'; warn('review', `Montant illisible sur une ligne billet (« ${amtText || 'vide'} »).`); }
      if (!parseDate(r.date)) { r.notes.push('date illisible'); if (T.confidence === 'high') T.confidence = 'medium'; warn('warning', `Date illisible sur la ligne ${r.ticketNumber || '?'} (« ${r.date} »).`); }
      else if (invDate && parseDate(r.date).key > invDate.key) { r.notes.push('datée après la facture'); warn('warning', `La ligne ${r.ticketNumber} est datée du ${r.date}, après la date de la facture (${A.document.invoiceDate}). Type de date non précisé par la facture (émission ou voyage) : à vérifier, ce n’est pas une erreur en soi.`); }
      if (!r.ticketNumber) r.notes.push('numéro de billet absent');
      if (!r.passenger) r.notes.push('passager absent');
      T.rows.push(r); if (amount !== null) T.computedTotal += amount;
    }
    // refunds and duplicates
    T.rows.forEach((r, i) => {
      if (r.kind === 'refund') {
        const orig = T.rows.findIndex((o, j) => j !== i && o.kind === 'ticket' && o.ticketNumber && o.ticketNumber === r.ticketNumber);
        r.refundOf = orig >= 0 ? orig : null;
        r.notes.push(orig >= 0 ? `remboursement du billet de la ligne ${orig + 1}` : 'remboursement sans billet d’origine sur cette facture');
      } else if (r.ticketNumber && T.rows.some((o, j) => j < i && o.kind === 'ticket' && o.ticketNumber === r.ticketNumber)) { r.notes.push('numéro de billet en double'); warn('warning', `Billet ${r.ticketNumber} présent deux fois avec un montant positif.`); }
    });
    if (T.rows.some((r) => r.amount === null)) T.computedTotal = null; // never show a partial sum
    if (tTable.totalsRow) { const v = tTable.totalsRow.cells.map((c) => parseAmount(c.text)).find((x) => x !== null); T.printedTotal = v === undefined ? null : v; }
    T.counts = { rows: T.rows.length, tickets: T.rows.filter((r) => r.kind === 'ticket').length, refunds: T.rows.filter((r) => r.kind === 'refund').length };
    A.tickets = T;
    if (!T.rows.length) { warn('review', 'Aucune ligne billet lue.'); T.confidence = 'low'; }

    // ---------- services ----------
    if (sHead) {
      const S = { columns: sHead.cols.map((c) => ({ key: c.key, label: c.label })), rows: [], computedTotal: 0, byType: { hotel: 0, visa: 0, ticketProduct: 0, insurance: 0, transfer: 0, other: 0 }, confidence: 'high', stopReason: sTable.stopReason };
      for (const { mapped } of sTable.rows) {
        const get = (k) => (mapped[k] || []).map((c) => c.text).join(' ').trim();
        const amtText = get('amount'); const amount = parseAmount(amtText);
        const label = get('service'); const desc = get('operation');
        const type = (SERVICE_TYPES.find(([, re]) => re.test(norm(label))) || ['other'])[0];
        const parts = desc.split(/\s+:\s+/).map((s) => s.trim()).filter(Boolean);
        const r = { date: get('date'), dateKind: 'unspecified', serviceLabel: label, type, description: desc, amountText: amtText, amount, traveler: null, details: {}, confidence: 'high', notes: [] };
        if (type === 'hotel') {
          r.traveler = parts[1] || null; r.details.hotel = parts[2] || null;
          const per = /du\s+(\d{2}\/\d{2}\/\d{4})\s+au\s+(\d{2}\/\d{2}\/\d{4})/.exec(desc); const nn = /(\d+)\s*nuit/.exec(norm(desc));
          if (per) { r.details.checkIn = per[1]; r.details.checkOut = per[2]; r.details.periodKind = 'service'; }
          if (nn) r.details.nights = +nn[1];
          if (per && nn) { const n = dayNumber(parseDate(per[2])) - dayNumber(parseDate(per[1])); if (n !== +nn[1]) { r.notes.push(`nuitées (${nn[1]}) ≠ période (${n})`); warn('warning', `Hôtel « ${r.details.hotel} » : ${nn[1]} nuitée(s) indiquée(s) pour une période de ${n} nuit(s).`); } }
          if (!r.traveler || !per) { r.confidence = 'medium'; r.notes.push('détail hôtel incomplet'); }
        } else if (type === 'ticketProduct') {
          r.traveler = parts[1] || null; r.details.carrierName = parts[2] || null; r.details.reference = parts[3] || null;
          r.notes.push('billet vendu comme produit (hors tableau des billets)'); r.manualHandling = true;
          // decision C: flagged for the user's manual handling, never moved, merged or reclassified, for any airline
          warn('review', `Ticket nécessitant un traitement manuel : « ${desc || label} » figure sous « Produits » (billet émis hors du tableau des billets). Il n’est ni déplacé, ni regroupé, ni reclassé automatiquement.`);
        } else if (type === 'visa') {
          r.traveler = parts[1] || null; r.confidence = 'medium'; r.notes.push('format visa pas encore observé sur un échantillon : détail à confirmer'); warn('review', `Ligne visa (« ${label || desc} ») : reconnaissance de confiance moyenne, validation manuelle requise avant toute modification automatique.`);
        } else {
          r.confidence = 'low'; r.notes.push(`type de service non reconnu (« ${label} »)`); warn('review', `Service non reconnu : « ${label || desc} ». Vérifier sa nature.`);
        }
        if (r.traveler) { r.travelerOnTickets = T.rows.some((t) => t.passenger && sameTraveler(r.traveler, t.passenger)); if (!r.travelerOnTickets) r.notes.push('bénéficiaire absent du tableau des billets'); }
        if (amount === null) { r.confidence = 'low'; S.confidence = 'low'; S.unreadable = true; warn('review', `Montant illisible sur une ligne de service (« ${amtText || 'vide'} »).`); } else S.computedTotal += amount;
        if (amount !== null && amount < 0) { r.notes.push('montant négatif'); warn('warning', `Service avec montant négatif : ${fmtAmount(amount)}.`); }
        if (!parseDate(r.date)) { r.notes.push('date illisible'); warn('warning', `Date de service illisible (« ${r.date} »).`); }
        else if (invDate && parseDate(r.date).key > invDate.key) { r.notes.push('datée après la facture'); warn('warning', `Service daté du ${r.date}, après la date de la facture. Type de date non précisé (vente ou prestation) : à vérifier, ce n’est pas une erreur en soi.`); }
        S.byType[type]++; S.rows.push(r);
      }
      if (!S.rows.length) { S.confidence = 'low'; warn('review', 'Tableau des services présent mais aucune ligne lue.'); }
      else if (S.confidence === 'high' && S.rows.some((r) => r.confidence !== 'high')) S.confidence = S.rows.some((r) => r.confidence === 'low') ? 'low' : 'medium';
      const absent = S.rows.filter((r) => r.traveler && r.travelerOnTickets === false);
      if (absent.length) warn('info', `${absent.length} bénéficiaire(s) de service sans billet sur cette facture : ${absent.map((r) => r.traveler).join(', ')}.`);
      if (S.unreadable) S.computedTotal = null;
      delete S.unreadable;
      A.services = S;
    }

    // ---------- summary ----------
    const SUM = { rows: {}, unknownRows: [], confidence: 'high' };
    for (const [k] of SUMMARY) {
      const hits = summaryHits[k] || [];
      if (hits.length > 1) { SUM.confidence = 'low'; warn('review', `Libellé « ${hits[0].text} » présent ${hits.length} fois dans le récapitulatif.`); }
      if (!hits.length) continue;
      const L = hits[0];
      const v = cells.filter((c) => c !== L && c.page === L.page && c.x > L.x && Math.abs(c.cy - L.cy) <= 3 && parseAmount(c.text) !== null).sort((a, b) => a.x - b.x)[0];
      SUM.rows[k] = { label: L.text, amountText: v ? v.text : null, amount: v ? parseAmount(v.text) : null };
      if (v) consumed.add(v); consumed.add(L);
      if (!v) { SUM.confidence = 'low'; warn('review', `Montant introuvable pour « ${L.text} ».`); }
    }
    // any other printed amount not explained by a table or the summary
    for (const c of cells) {
      if (consumed.has(c) || parseAmount(c.text) === null) continue;
      const lab = cells.filter((o) => o !== c && o.page === c.page && o.x < c.x && Math.abs(o.cy - c.cy) <= 3 && !consumed.has(o)).sort((a, b) => b.x - a.x)[0];
      SUM.unknownRows.push({ label: lab ? lab.text : null, amountText: c.text, amount: parseAmount(c.text) });
      SUM.confidence = 'low'; warn('review', `Montant non identifié : ${lab ? '« ' + lab.text + ' » ' : ''}${c.text}.`);
      if (lab && COMMISSION_RE.test(lab.norm)) A.commission.explicitLine = { label: lab.text, amount: parseAmount(c.text) };
    }
    A.summary = SUM;

    // amount in words, payment fields
    const wordsLabel = cells.find((c) => /^arrete la presente facture/.test(c.norm));
    if (wordsLabel) {
      const w = cells.filter((c) => c !== wordsLabel && c.page === wordsLabel.page && Math.abs(c.x - wordsLabel.x) < 2 && c.top <= wordsLabel.y + 2).sort((a, b) => b.y - a.y)[0];
      if (w) A.amountInWords = { text: w.text, amount: parseFrenchWords(w.text) };
    }
    const modeCell = cells.find((c) => /^mode de paiement\b/.test(c.norm));
    A.payment.mode = modeCell ? modeCell.text.replace(/^[^:]*:\s*/, '').trim() : null;
    const refCell = cells.find((c) => /^ref\.? ?paiement\b/.test(c.norm));
    A.payment.reference = refCell ? refCell.text.replace(/^[^:]*:\s*/, '').trim() : null;

    // commission: only explicit, labelled lines
    const comm = cells.filter((c) => COMMISSION_RE.test(c.norm));
    A.commission.explicit = comm.length > 0;
    A.commission.mentions = comm.map((c) => c.text);
    if (!A.commission.explicit) A.commission.note = 'Aucune ligne de commission explicite dans la facture : rien n’est déduit.';
    if (SUM.rows.frais && SUM.rows.frais.amount !== null) {
      const f = SUM.rows.frais.amount;
      A.confirmations.push(`Nature de « ${SUM.rows.frais.label.replace(/\s*:\s*$/, '')} » (${fmtAmount(f)}) non déterminée par le document. Observation seulement, non utilisée : ce montant ${f * 100 % 9 === 0 ? 'correspond exactement' : 'ne correspond pas exactement'} à 9 % de ${fmtAmount(Math.round(f * 100 / 9))}. Validation comptable requise avant tout usage.`);
    }

    // ---------- financial checks (printed amounts only, nothing recomputed into the invoice) ----------
    const sr = (k) => (SUM.rows[k] ? SUM.rows[k].amount : null);
    const eq = (id, label, a, b, detailFn) => {
      if (a === null || a === undefined || b === null || b === undefined) { check(id, label, 'fail', 'montant manquant ou illisible : contrôle impossible', { a, b }); return false; }
      const ok = a === b; check(id, label, ok ? 'pass' : 'fail', detailFn(ok), { a, b, diff: a - b }); return ok;
    };
    eq('tickets-sum', 'Somme des lignes billets = « Totaux »', T.computedTotal, T.printedTotal, (ok) => `${T.rows.length} ligne(s) : ${fmtAmount(T.computedTotal)} ${ok ? '=' : '≠'} ${fmtAmount(T.printedTotal)}`);
    eq('totaux-billet', '« Totaux » = « Billet » du récapitulatif', T.printedTotal, sr('billet'), (ok) => `${fmtAmount(T.printedTotal)} ${ok ? '=' : '≠'} ${fmtAmount(sr('billet'))}`);
    if (A.services || SUM.rows.produits) {
      if (!A.services) check('services-sum', 'Somme des services = « Produits »', 'fail', 'ligne « Produits » sans tableau de services');
      else if (!SUM.rows.produits) check('services-sum', 'Somme des services = « Produits »', 'fail', 'tableau de services sans ligne « Produits »');
      else eq('services-sum', 'Somme des services = « Produits »', A.services.computedTotal, sr('produits'), (ok) => `${A.services.rows.length} ligne(s) : ${fmtAmount(A.services.computedTotal)} ${ok ? '=' : '≠'} ${fmtAmount(sr('produits'))}`);
    }
    const parts = [['billet', 'Billet'], ['produits', 'Produits'], ['frais', 'Frais de chèque']].filter(([k]) => SUM.rows[k]);
    const sumParts = parts.every(([k]) => sr(k) !== null) ? parts.reduce((s, [k]) => s + sr(k), 0) : null;
    eq('summary-total', `${parts.map((p) => p[1]).join(' + ')} = « Total à payer »`, sumParts, sr('total'), (ok) => `${parts.map(([k]) => fmtAmount(sr(k))).join(' + ')} = ${fmtAmount(sumParts)} ${ok ? '=' : '≠'} ${fmtAmount(sr('total'))}`);
    if (SUM.rows.reglement || SUM.rows.reste) eq('balance', '« Total à payer » − « Total Réglement » = « Reste à payer »', sr('total') !== null && sr('reglement') !== null ? sr('total') - sr('reglement') : null, sr('reste'), (ok) => `${fmtAmount(sr('total'))} − ${fmtAmount(sr('reglement'))} ${ok ? '=' : '≠'} ${fmtAmount(sr('reste'))}`);
    if (!A.amountInWords) check('words', 'Montant en lettres = « Total à payer »', 'warn', 'montant en lettres introuvable');
    else if (A.amountInWords.amount === null) check('words', 'Montant en lettres = « Total à payer »', 'warn', `texte non interprété : « ${A.amountInWords.text} »`);
    else eq('words', 'Montant en lettres = « Total à payer »', A.amountInWords.amount, sr('total'), (ok) => `« ${A.amountInWords.text} » = ${fmtAmount(A.amountInWords.amount)} ${ok ? '=' : '≠'} ${fmtAmount(sr('total'))}`);
    if (T.counts.refunds) check('refunds', 'Remboursements conservés et comptés', 'info', `${T.counts.refunds} ligne(s) négative(s), total ${fmtAmount(T.rows.filter((r) => r.kind === 'refund').reduce((s, r) => s + (r.amount || 0), 0))}, incluse(s) dans « Totaux »`);

    return finish(A);
  }

  function finish(A) {
    const fails = A.checks.filter((c) => c.status === 'fail');
    for (const f of fails) A.warnings.push({ level: 'review', text: `Contrôle échoué : ${f.label} (${f.detail}).` });
    if (A.status === 'ok' && A.warnings.some((w) => w.level === 'review')) A.status = 'review';
    const conf = [A.language.confidence, A.layout.confidence, A.tickets && A.tickets.confidence, A.services && A.services.confidence, A.summary && A.summary.confidence].filter(Boolean);
    A.confidence = conf.includes('low') ? 'low' : conf.includes('medium') ? 'medium' : conf.length ? 'high' : 'low';
    if (A.status === 'ok' && A.confidence === 'low') A.status = 'review';
    // recommendation: a suggestion only, to be accepted or changed by the user
    if (A.status === 'unsupported') A.recommendation = { action: 'none', options: [], reason: 'Facture non prise en charge en l’état.' };
    else if (A.status === 'review') A.recommendation = { action: 'manual-review', options: [], reason: 'Vérification manuelle nécessaire avant toute modification (voir les avertissements).' };
    else {
      const opts = []; const why = [];
      if (A.services && A.services.rows.length) { opts.push('consolidateServices'); why.push(`Services hors billetterie présents (${A.services.rows.length} ligne(s), ${fmtAmount(A.services.computedTotal)}) : regroupement proposé ; conservation du détail en annexe (page ajoutée ou PDF séparé) à choisir.`); }
      if (A.commission.explicit) { opts.push('showCommission'); why.push('Commission explicitement indiquée : affichage séparé possible, à confirmer.'); }
      else why.push('Commission : aucune ligne explicite, option non proposée.');
      const legacy = !opts.length && !(A.services && A.services.rows.length);
      if (legacy) why.unshift('Mode 1 (historique, inchangé) applicable : aucun service à regrouper.');
      else why.unshift('Nouvelles options d’édition (Mode 1 historique non applicable : il refuse les factures avec services).');
      A.recommendation = { action: 'edit', base: legacy ? 'mode1' : 'new-options', options: opts, reason: why.join(' ') };
    }
    return A;
  }
  const safe = (f) => { try { return f() || null; } catch (e) { return null; } };

  return { analyzeInvoice, VERSION, helpers: { parseAmount, fmtAmount, parseFrenchWords, parseDate, sameTraveler, nameTokens, norm } };
});
