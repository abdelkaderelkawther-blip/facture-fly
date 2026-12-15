/*
 * Fly change model (Phase 2, batch 3a): READ-ONLY.
 *
 * One session per invoice holds the list of changes to apply to the ORIGINAL PDF: changes proposed by
 * the application (from a ready edit plan) and changes entered by the user (manual editing, CLAUDE.md
 * rules 18-24). It never reads, writes or repairs a PDF: a separate writer applies an approved session
 * later, always from the original.
 *
 * Two levels of checks:
 *  - safety refusals: never overridable (unknown element, wrong operation, Arabic text, invalid value,
 *    conflicting changes, unreadable invoice);
 *  - business and financial findings: a user change may override them only after an explicit
 *    confirmation with a reason, and stays marked as a user-approved deviation, never as verified.
 * Amounts are integers in the currency's smallest unit (centimes). Nothing is guessed, rounded or
 * generated: in particular the amount in words is typed by the user and only checked.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FlyChanges = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const VERSION = '0.2.0';
  const SCHEMA = 'fly-change-record/1';
  const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
  const INACCURATE_LABEL = /total\s*h\.?\s*t\.?|hors\s*taxes?|\btva\b/i;
  const CONTROL = /[\u0000-\u001F\u007F]/;
  const STATES = ['draft', 'preview', 'approved', 'final'];

  // ---------- number format of the invoice and typed amounts ----------
  // The format is established from the amounts printed on the invoice; it is never assumed.
  function detectFormat(A) {
    const texts = [];
    if (A && A.tickets) for (const r of A.tickets.rows) if (r.amountText) texts.push(r.amountText.replace(/^-/, ''));
    if (A && A.summary) for (const r of Object.values(A.summary.rows)) if (r.amountText) texts.push(r.amountText.replace(/^-/, ''));
    const seen = new Set();
    for (const t of texts) {
      if (/^\d{1,3}(,\d{3})+\.\d{2}$/.test(t)) seen.add(',.');
      else if (/^\d{1,3}( \d{3})+,\d{2}$/.test(t) || /^\d{1,3}( \d{3})+,\d{2}$/.test(t)) seen.add(' ,');
      else if (/^\d{1,3}(\.\d{3})+,\d{2}$/.test(t)) seen.add('.,');
      else if (/^\d+\.\d{2}$/.test(t)) seen.add('?.');
      else if (/^\d+,\d{2}$/.test(t)) seen.add('?,');
    }
    const full = [...seen].filter((k) => k[0] !== '?');
    if (full.length > 1) return null; // contradictory formats on one invoice
    if (full.length === 1) { const k = full[0]; if (seen.has('?' + (k[1] === '.' ? ',' : '.'))) return null; return { thousands: k[0], decimal: k[1], evidence: texts.length }; }
    if (seen.size === 1) return { thousands: null, decimal: [...seen][0][1], evidence: texts.length };
    return null;
  }
  const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // typed amount -> cents, following the invoice's format; anything ambiguous is refused
  function parseUserAmount(text, fmt) {
    const t = String(text === undefined || text === null ? '' : text).trim().replace(/ /g, ' ');
    if (!t) return { ok: false, reason: 'montant vide' };
    if (!fmt || !fmt.decimal) return { ok: false, reason: 'format des montants de la facture non établi : saisie refusée' };
    const neg = t.startsWith('-'); const u = neg ? t.slice(1).trim() : t;
    const D = esc(fmt.decimal), T = fmt.thousands ? esc(fmt.thousands) : null;
    const intPart = T ? `(?:\\d{1,3}(?:${T}\\d{3})+|\\d+)` : '\\d+';
    const m = new RegExp(`^(${intPart})(?:${D}(\\d{1,2}))?$`).exec(u);
    if (!m) return { ok: false, reason: `format non reconnu (« ${t} ») : utiliser ${fmt.thousands ? `« ${fmt.thousands === ' ' ? 'espace' : fmt.thousands} » pour les milliers et ` : ''}« ${fmt.decimal} » pour les centimes` };
    const units = Number(m[1].split(fmt.thousands || '\u0000').join(''));
    const cents = units * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
    if (!Number.isSafeInteger(cents)) return { ok: false, reason: 'montant trop grand' };
    return { ok: true, cents: neg ? -cents : cents };
  }
  function formatCents(c, fmt) {
    if (c === null || c === undefined) return '—';
    const f = fmt || { thousands: ',', decimal: '.' }; const neg = c < 0; const a = Math.abs(c);
    const i = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, f.thousands || '');
    return (neg ? '-' : '') + i + f.decimal + String(a % 100).padStart(2, '0');
  }

  // ---------- recognised elements ----------
  function elementsOf(A) {
    const E = new Map(); const add = (e) => E.set(e.id, { ...e, arabic: ARABIC.test(String(e.text || '')) });
    if (!A || !A.tickets) return E;
    A.tickets.rows.forEach((r, i) => {
      const what = `${r.kind === 'refund' ? 'remboursement' : 'billet'} ${r.ticketNumber || '?'} (ligne ${i + 1})`;
      add({ id: `ticket:${i}:row`, kind: 'row', group: 'tickets', index: i, refund: r.kind === 'refund', label: `Ligne ${what}`, text: r.ticketNumber });
      add({ id: `ticket:${i}:amount`, kind: 'amount', group: 'tickets', index: i, refund: r.kind === 'refund', label: `Montant, ${what}`, original: r.amount, text: r.amountText });
      add({ id: `ticket:${i}:passenger`, kind: 'text', group: 'tickets', index: i, label: `Passager, ${what}`, original: r.passenger, text: r.passenger });
      add({ id: `ticket:${i}:destination`, kind: 'text', group: 'tickets', index: i, label: `Destination, ${what}`, original: r.destination, text: r.destination });
    });
    if (A.tickets.printedTotal !== null) add({ id: 'tickets:totaux', kind: 'amount', group: 'tickets', label: '« Totaux » des billets', original: A.tickets.printedTotal, text: formatCents(A.tickets.printedTotal) });
    if (A.services) {
      add({ id: 'services:table', kind: 'table', group: 'services', label: 'Tableau du détail des services', text: '' });
      A.services.rows.forEach((r, i) => add({ id: `service:${i}:row`, kind: 'row', group: 'services', index: i, manualHandling: !!r.manualHandling, label: `Ligne de service ${i + 1} (${r.type})`, original: r.amount, text: r.description }));
    }
    for (const [k, r] of Object.entries((A.summary && A.summary.rows) || {})) {
      const name = r.label.replace(/\s*:\s*$/, '');
      add({ id: `summary:${k}:label`, kind: 'text', group: 'summary', key: k, label: `Libellé « ${name} »`, original: r.label, text: r.label });
      if (r.amount !== null) add({ id: `summary:${k}:amount`, kind: 'amount', group: 'summary', key: k, label: `Montant « ${name} »`, original: r.amount, text: r.amountText });
      add({ id: `summary:${k}:row`, kind: 'row', group: 'summary', key: k, label: `Ligne « ${name} »`, text: r.label });
    }
    if (A.amountInWords) add({ id: 'words', kind: 'text', group: 'words', label: 'Montant en lettres', original: A.amountInWords.text, text: A.amountInWords.text });
    return E;
  }
  const OPS = { text: ['replace-text'], amount: ['replace-amount'], row: ['remove'], table: ['remove', 'annex'] };

  // ---------- session ----------
  function createSession(A, opts = {}) {
    const now = opts.now || (() => new Date().toISOString());
    const S = {
      schema: SCHEMA, changesVersion: VERSION, analyzerVersion: A && A.analyzerVersion || null,
      invoice: { file: opts.fileName || null, number: A && A.document && A.document.invoiceNumber || null, date: A && A.document && A.document.invoiceDate || null, analysisStatus: A && A.status || null },
      format: detectFormat(A), state: 'draft', changes: [], deviations: {}, log: [], seq: 0,
    };
    Object.defineProperty(S, '_ctx', { value: { A, E: elementsOf(A), now, parseWords: opts.parseWords || null }, enumerable: false });
    log(S, 'session', A && A.status === 'unsupported' ? 'facture non lisible : aucune modification possible' : 'session ouverte depuis le PDF original');
    return S;
  }
  const log = (S, event, detail) => S.log.push({ at: S._ctx.now(), event, detail });
  const active = (S) => S.changes.filter((c) => c.status === 'accepted' || c.status === 'proposed');
  function touch(S, why) { if (S.state !== 'draft') { log(S, 'state', `retour en brouillon (${why})`); S.state = 'draft'; } }

  function pushChange(S, ch, source, status, reason) {
    const E = S._ctx.E; const el = E.get(ch.element);
    const c = { id: `c${++S.seq}`, op: ch.op, element: ch.element, elementLabel: el ? el.label : null, original: el ? (el.original !== undefined ? el.original : el.text) : null, newValue: ch.newValue === undefined ? null : ch.newValue, source, reason: reason || '', status, createdAt: S._ctx.now(), decidedAt: status === 'proposed' ? null : S._ctx.now() };
    S.changes.push(c); touch(S, `modification ${c.id}`);
    log(S, source === 'app' ? 'proposed' : 'user-change', `${c.id} ${c.op} ${c.element}`);
    return c;
  }
  // a change entered by the user (manual editing)
  function addChange(S, ch, reason) { return pushChange(S, ch, 'user', 'accepted', reason); }
  function decide(S, id, status) {
    const c = S.changes.find((x) => x.id === id); if (!c) return null;
    if (status === 'withdrawn' && c.status !== 'accepted') return null; // any accepted change can be withdrawn; it stays in the record
    if ((status === 'accepted' || status === 'rejected') && c.status !== 'proposed') return null;
    c.status = status; c.decidedAt = S._ctx.now(); touch(S, `${status} ${id}`); log(S, status, id); return c;
  }
  const acceptChange = (S, id) => decide(S, id, 'accepted');
  const rejectChange = (S, id) => decide(S, id, 'rejected');
  const withdrawChange = (S, id) => decide(S, id, 'withdrawn');
  // a change modified again: the earlier version stays in the record as "replaced", linked to the new one
  function editChange(S, id, newValue, reason) {
    const old = S.changes.find((x) => x.id === id);
    if (!old || (old.status !== 'accepted' && old.status !== 'proposed')) return null;
    old.status = 'replaced'; old.decidedAt = S._ctx.now();
    const c = pushChange(S, { op: old.op, element: old.element, newValue }, 'user', 'accepted', reason);
    c.replaces = old.id; old.replacedBy = c.id;
    log(S, 'replaced', `${old.id} → ${c.id}`);
    return c;
  }
  // full history of one element: every version, oldest first (rule 21)
  const historyOf = (S, element) => S.changes.filter((c) => c.element === element);

  // proposals from a READY edit plan (editplan.js, new options only); never for Mode 1, never when blocked
  function proposeFromPlan(S, plan, sel) {
    if (!plan || plan.status !== 'ready' || plan.engine !== 'new-options' || !sel || !sel.consolidateServices) return [];
    const out = []; const why = 'proposé par l’application : regroupement des services (plan prêt)';
    out.push(pushChange(S, { op: 'remove', element: 'services:table' }, 'app', 'proposed', why));
    if (sel.annex === 'page' || sel.annex === 'separate') out.push(pushChange(S, { op: 'annex', element: 'services:table', newValue: sel.annex }, 'app', 'proposed', why));
    if (sel.labels && sel.labels.services) out.push(pushChange(S, { op: 'replace-text', element: 'summary:produits:label', newValue: sel.labels.services }, 'app', 'proposed', why));
    if (sel.labels && sel.labels.tickets) out.push(pushChange(S, { op: 'replace-text', element: 'summary:billet:label', newValue: sel.labels.tickets }, 'app', 'proposed', why));
    return out;
  }

  // ---------- checks ----------
  function validate(S) {
    const { A, E } = S._ctx; const refusals = []; const findings = [];
    const refuse = (c, text) => refusals.push({ changeId: c ? c.id : null, text });
    const find = (id, text, changeIds, rule) => findings.push({ id, text, changeIds: changeIds || [], rule: rule || null });
    const act = active(S);
    if (!A || A.status === 'unsupported' || !A.tickets) refuse(null, 'Facture non lisible ou non reconnue : aucun élément identifié, aucune modification possible (traitement entièrement hors application).');

    // safety: never overridable
    const used = new Map(); const removed = new Set();
    for (const c of act) if (c.op === 'remove' && E.has(c.element)) removed.add(c.element);
    for (const c of act) {
      const el = E.get(c.element);
      if (!el) { refuse(c, `${c.id} : élément non reconnu (« ${c.element} ») ; seuls les éléments identifiés peuvent être modifiés.`); continue; }
      if (!OPS[el.kind].includes(c.op)) { refuse(c, `${c.id} : opération « ${c.op} » impossible sur ${el.label}.`); continue; }
      if (el.arabic || (typeof c.newValue === 'string' && ARABIC.test(c.newValue))) { refuse(c, `${c.id} : texte arabe (${el.label}) : modification non prise en charge tant que la mise en forme arabe n’est pas vérifiée ; traitement manuel requis.`); continue; }
      if (c.op === 'replace-amount' && !Number.isSafeInteger(c.newValue)) { refuse(c, `${c.id} : montant invalide pour ${el.label} (entier en centimes attendu).`); continue; }
      if (c.op === 'replace-text' && (typeof c.newValue !== 'string' || !c.newValue.trim() || c.newValue.length > 200 || CONTROL.test(c.newValue))) { refuse(c, `${c.id} : texte invalide pour ${el.label} (vide, trop long ou caractères de contrôle ; pour retirer une ligne, utiliser la suppression).`); continue; }
      if (c.op === 'annex' && !['page', 'separate'].includes(c.newValue)) { refuse(c, `${c.id} : type d’annexe inconnu.`); continue; }
      const key = `${c.element}|${c.op === 'annex' ? 'annex' : 'edit'}`;
      if (used.has(key)) { refuse(c, `${c.id} : ${el.label} est déjà modifié par ${used.get(key)}.`); continue; }
      used.set(key, c.id);
      const inRemoved = (el.group === 'tickets' && el.index !== undefined && c.element !== `ticket:${el.index}:row` && removed.has(`ticket:${el.index}:row`))
        || (el.group === 'services' && c.element !== 'services:table' && removed.has('services:table'))
        || (el.group === 'summary' && el.key && !c.element.endsWith(':row') && removed.has(`summary:${el.key}:row`));
      if (inRemoved) refuse(c, `${c.id} : ${el.label} appartient à une ligne ou un tableau supprimé.`);
    }
    if (refusals.length) return finish(S, refusals, findings, act);

    // business rules on individual changes (overridable with a confirmation)
    for (const c of act) {
      const el = E.get(c.element);
      if (el.group === 'tickets' && el.kind === 'amount' && el.id !== 'tickets:totaux') find(`rule:${c.element}`, el.refund ? `Montant d’un remboursement modifié (${el.label}) : les remboursements restent visibles et inchangés (règle 3).` : `Montant d’un billet modifié (${el.label}) : les montants des billets sont normalement conservés (règle 2).`, [c.id], el.refund ? 3 : 2);
      if (el.group === 'tickets' && el.kind === 'row') find(`rule:${c.element}`, `${el.label} supprimée : ${el.refund ? 'les remboursements restent visibles (règle 3)' : 'les lignes billets sont normalement conservées (règles 2 et 12)'}.`, [c.id], el.refund ? 3 : 2);
      if (el.group === 'tickets' && el.kind === 'text') find(`rule:${c.element}`, `${el.label} modifié : information d’origine normalement conservée ; la nouvelle valeur est fournie par l’utilisateur (règles 6 et 12).`, [c.id], 12);
      if (el.group === 'services' && el.kind === 'row') find(`rule:${c.element}`, `${el.label} supprimée seule : les services sont regroupés, jamais répartis ni retirés un à un (règle 4).`, [c.id], 4);
      if (el.key === 'frais') find(`rule:${c.element}`, `« Frais de chèque » modifié (${el.label}) : libellé et montant conservés tant que sa nature n’est pas confirmée (règles 8, 9 et 14).`, [c.id], 14);
      if (el.key === 'total' && el.kind !== 'amount') find(`rule:${c.element}`, `${el.label} modifié : le libellé « Total à payer » est conservé.`, [c.id], null);
      if (c.op === 'replace-text' && el.group === 'summary' && INACCURATE_LABEL.test(c.newValue)) find(`label:${c.id}`, `Libellé « ${c.newValue} » : « Total H.T », « hors taxes » ou « TVA » ne doivent pas être utilisés quand le montant inclut les taxes aériennes (règles 11 et 15).`, [c.id], 11);
    }

    // financial checks on the edited values (printed values unless changed; nothing recalculated into the invoice)
    const val = (id) => { const c = act.find((x) => x.element === id && x.op === 'replace-amount'); return c ? c.newValue : (E.has(id) ? E.get(id).original : null); };
    const changedIds = (ids) => act.filter((c) => ids.some((i) => c.element === i || c.element.startsWith(i))).map((c) => c.id);
    const fmt = (c) => formatCents(c, S.format);
    const T = A.tickets;
    const rows = T.rows.map((r, i) => i).filter((i) => !removed.has(`ticket:${i}:row`));
    const tSum = rows.every((i) => val(`ticket:${i}:amount`) !== null) ? rows.reduce((s, i) => s + val(`ticket:${i}:amount`), 0) : null;
    const totaux = val('tickets:totaux');
    const eq = (id, label, a, b, ids) => { if (a === null || b === null) return; if (a !== b) find(id, `${label} : ${fmt(a)} ≠ ${fmt(b)} (écart ${fmt(a - b)}).`, changedIds(ids), null); };
    const anyChange = (ids) => changedIds(ids).length > 0;
    if (anyChange(['ticket:', 'tickets:totaux'])) eq('arith:tickets-sum', 'Somme des lignes billets ≠ « Totaux »', tSum, totaux, ['ticket:', 'tickets:totaux']);
    const sr = (k) => (removed.has(`summary:${k}:row`) || !E.has(`summary:${k}:row`) ? null : val(`summary:${k}:amount`));
    if (anyChange(['tickets:totaux', 'summary:billet'])) eq('arith:totaux-billet', '« Totaux » ≠ « Billet » du récapitulatif', totaux, sr('billet'), ['tickets:totaux', 'summary:billet']);
    if (A.services && E.has('summary:produits:amount') && anyChange(['service:', 'services:table', 'summary:produits'])) {
      const sRows = A.services.rows.map((r, i) => i).filter((i) => !removed.has(`service:${i}:row`));
      const sSum = A.services.computedTotal === null ? null : sRows.reduce((s, i) => s + A.services.rows[i].amount, 0);
      eq('arith:services-sum', 'Somme des services ≠ « Produits »', sSum, sr('produits'), ['service:', 'services:table', 'summary:produits']);
    }
    const parts = ['billet', 'produits', 'frais'].map(sr).filter((v) => v !== null);
    const total = sr('total');
    if (anyChange(['summary:', 'tickets:totaux'])) eq('arith:summary-total', 'Billet + Produits + Frais de chèque ≠ « Total à payer »', parts.reduce((s, v) => s + v, 0), total, ['summary:']);
    if (sr('reglement') !== null && sr('reste') !== null && total !== null && anyChange(['summary:'])) eq('arith:balance', '« Total à payer » − « Total Réglement » ≠ « Reste à payer »', total - sr('reglement'), sr('reste'), ['summary:']);
    // amount in words: typed by the user, only checked (rule 23)
    const origTotal = E.has('summary:total:amount') ? E.get('summary:total:amount').original : null;
    const wordsChange = act.find((c) => c.element === 'words');
    if (total !== null && (total !== origTotal || wordsChange)) {
      if (!E.has('words')) { if (total !== origTotal) find('words:absent', `« Total à payer » modifié (${fmt(origTotal)} → ${fmt(total)}) mais aucun montant en lettres n’a été identifié sur la facture.`, changedIds(['summary:total']), 23); }
      else if (!wordsChange) find('words:missing', `« Total à payer » modifié (${fmt(origTotal)} → ${fmt(total)}) : saisir le montant en lettres correspondant (il n’est jamais généré automatiquement).`, changedIds(['summary:total']), 23);
      else {
        const parsed = S._ctx.parseWords ? S._ctx.parseWords(wordsChange.newValue) : null;
        if (!S._ctx.parseWords) find('words:unverifiable', `Montant en lettres saisi (« ${wordsChange.newValue} ») : vérification automatique indisponible.`, [wordsChange.id], 23);
        else if (parsed === null) find('words:unreadable', `Montant en lettres saisi non interprété (« ${wordsChange.newValue} ») : vérifier l’orthographe.`, [wordsChange.id], 23);
        else if (parsed !== total) find('words:mismatch', `Montant en lettres saisi = ${fmt(parsed)} ≠ « Total à payer » ${fmt(total)}.`, [wordsChange.id], 23);
      }
    }
    return finish(S, refusals, findings, act);
  }
  function finish(S, refusals, findings, act) {
    for (const f of findings) { f.signature = f.text; const d = S.deviations[f.id]; f.confirmed = !!(d && d.signature === f.signature); f.confirmation = f.confirmed ? d : null; f.userOnly = f.changeIds.length > 0 && f.changeIds.every((id) => { const c = S.changes.find((x) => x.id === id); return c && c.source === 'user'; }); }
    const pending = S.changes.filter((c) => c.status === 'proposed').map((c) => c.id);
    const open = findings.filter((f) => !f.confirmed);
    const ready = !refusals.length && !open.length && !pending.length && act.some((c) => c.status === 'accepted');
    return { refusals, findings, pending, ready, deviations: findings.filter((f) => f.confirmed), state: S.state };
  }
  // the user confirms a business or financial finding with a reason (never a safety refusal)
  function confirmDeviation(S, findingId, reason) {
    if (!reason || !String(reason).trim()) return { ok: false, reason: 'motif obligatoire' };
    const v = validate(S); const f = v.findings.find((x) => x.id === findingId);
    if (!f) return { ok: false, reason: 'constat introuvable (peut-être déjà résolu)' };
    if (!f.userOnly) return { ok: false, reason: 'seule une modification saisie par l’utilisateur peut faire l’objet d’un écart approuvé ; une proposition de l’application doit respecter les règles' };
    S.deviations[findingId] = { reason: String(reason).trim(), signature: f.signature, at: S._ctx.now(), changeIds: f.changeIds.slice() };
    touch(S, `écart ${findingId}`); log(S, 'deviation-approved', findingId);
    return { ok: true };
  }

  // ---------- approval states (rule 20) ----------
  function setState(S, target) {
    const from = S.state; const i = STATES.indexOf(from), j = STATES.indexOf(target);
    if (j < 0) return { ok: false, reason: 'état inconnu' };
    if (target === 'draft') { S.state = 'draft'; log(S, 'state', `${from} → draft`); return { ok: true }; }
    if (j !== i + 1) return { ok: false, reason: `passage ${from} → ${target} impossible (étapes : brouillon, aperçu, approuvé, final)` };
    if (target === 'preview') { const v = validate(S); if (!v.ready) return { ok: false, reason: 'modifications non prêtes (refus, constats non confirmés ou propositions en attente)', validation: v }; }
    S.state = target; log(S, 'state', `${from} → ${target}`); return { ok: true };
  }

  // ---------- local record (rule 21): exported only by the user ----------
  function exportRecord(S) {
    const v = validate(S);
    return JSON.parse(JSON.stringify({
      schema: S.schema, changesVersion: S.changesVersion, analyzerVersion: S.analyzerVersion, exportedAt: S._ctx.now(), invoice: S.invoice, amountFormat: S.format, state: S.state,
      changes: S.changes, approvedDeviations: v.deviations.map((f) => ({ finding: f.id, text: f.text, reason: f.confirmation.reason, at: f.confirmation.at, changeIds: f.changeIds })),
      openFindings: v.findings.filter((f) => !f.confirmed).map((f) => ({ finding: f.id, text: f.text })), refusals: v.refusals, log: S.log,
    }));
  }

  return { VERSION, SCHEMA, detectFormat, parseUserAmount, formatCents, elementsOf, createSession, addChange, acceptChange, rejectChange, withdrawChange, editChange, historyOf, proposeFromPlan, validate, confirmDeviation, setState, exportRecord };
});
