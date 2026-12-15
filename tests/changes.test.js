#!/usr/bin/env node
'use strict';
/*
 * Phase 2 (batch 3a) — tests of the read-only change model (changes.js).
 *
 *   node tests/changes.test.js [--private <dir>]
 *
 * Invented invoices are analysed, then edited through sessions: proposals from a ready plan, manual
 * changes, safety refusals, business findings and user-approved deviations, the amount in words,
 * approval states and the exported record. With --private, each original gets a session too. No PDF
 * is written and nothing is saved.
 */
const fs = require('fs');
const path = require('path');
const C = require('./lib/common');
const { buildInvoice, CASES, BASE_TICKETS, STD_SUMMARY } = require('./lib/synthetic');

const { PDFLib, Engine } = C.loadEngine();
const Analyzer = require(path.join(C.REPO, 'analyzer.js'))(PDFLib, Engine);
const Plan = require(path.join(C.REPO, 'editplan.js'));
const X = require(path.join(C.REPO, 'changes.js'));
const results = []; let failures = 0;
const add = (group, name, ok, detail = '') => { results.push({ group, name, ok: !!ok, detail }); if (!ok) failures++; };
let tick = 0; const clock = () => `2026-01-01T00:00:${String(tick++ % 60).padStart(2, '0')}Z`;
const OPTS = { parseWords: Analyzer.helpers.parseFrenchWords, now: clock, fileName: 'test.pdf' };
const hotel = { date: '05/11/2026', service: 'Hôtel', op: 'Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : 2 nuitées', amount: '20,000.00' };
const SPECS = {
  tickets: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars', payment: 'Chèque' },
  hotel: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [hotel], summary: STD_SUMMARY('75,000.00', '95,900.00', [['Produits :', '20,000.00']]), words: 'Quatre Vingt Quinze Mille Neuf Cents Dinars' },
  ticketProduct: CASES.find((c) => c.id === 'ticket-under-produits').spec,
  visa: CASES.find((c) => c.id === 'visa-line').spec,
  edited: CASES.find((c) => c.id === 'already-edited').spec,
};
const SEL = { option: 'new', consolidateServices: true, labels: { services: 'Libellé services (test)', tickets: 'Libellé billets (test)' }, annex: 'page', layoutAfterRemoval: 'blank' };
const ids = (v) => v.findings.map((f) => f.id).sort();

(async () => {
  const src = fs.readFileSync(path.join(C.REPO, 'changes.js'), 'utf8');
  for (const f of ['PDFDocument', '.save(', 'writeFile', 'localStorage', 'indexedDB', 'sessionStorage', 'fetch(', 'XMLHttpRequest', 'require(']) add('Read-only and local', `changes.js contains no « ${f} »`, !src.includes(f));
  const appNow = C.appFileHashes();
  const A = {}; for (const [k, s] of Object.entries(SPECS)) A[k] = await Analyzer.analyzeInvoice(await buildInvoice(s));

  // amounts in centimes, following the invoice format; ambiguous input refused
  const g0 = 'Typed amounts (centimes)';
  const F = X.detectFormat(A.tickets);
  add(g0, 'invoice format established from printed amounts: thousands « , », decimals « . »', F && F.thousands === ',' && F.decimal === '.', JSON.stringify(F));
  const pa = (t, f = F) => X.parseUserAmount(t, f);
  for (const [t, exp] of [['1,234.56', 123456], ['1234.56', 123456], ['1234.5', 123450], ['1234', 123400], ['0.05', 5], ['-5,000.00', -500000], ['12,345,678.90', 1234567890]]) add(g0, `« ${t} » → ${exp} centimes`, pa(t).ok && pa(t).cents === exp, JSON.stringify(pa(t)));
  for (const t of ['1.234,56', '1,23', '12.345', '1 234.56', 'abc', '', '1,234.567']) add(g0, `« ${t} » refused (ambiguous or not in the invoice format)`, !pa(t).ok, JSON.stringify(pa(t)));
  const FR = { thousands: ' ', decimal: ',' };
  add(g0, 'other invoice format « 1 234,56 » → 123456', pa('1 234,56', FR).ok && pa('1 234,56', FR).cents === 123456);
  add(g0, 'other invoice format refuses « 1,234.56 »', !pa('1,234.56', FR).ok);
  add(g0, 'unknown invoice format → every typed amount refused', !X.parseUserAmount('100.00', null).ok);
  add(g0, 'formatting keeps centimes (123405 → 1,234.05)', X.formatCents(123405, F) === '1,234.05');

  // recognised elements
  const g1 = 'Recognised elements';
  const E = X.elementsOf(A.hotel);
  add(g1, 'tickets: row, amount, passenger, destination for each of the 3 rows', [0, 1, 2].every((i) => ['row', 'amount', 'passenger', 'destination'].every((k) => E.has(`ticket:${i}:${k}`))));
  add(g1, 'refund row recognised as a refund', E.get('ticket:2:amount').refund === true && E.get('ticket:2:amount').original === -500000);
  add(g1, 'services table, its rows, summary labels and amounts, amount in words', E.has('services:table') && E.has('service:0:row') && E.has('summary:produits:amount') && E.has('summary:frais:label') && E.has('words'));

  // proposals from a ready plan
  const g2 = 'Automatic proposals';
  let plan = Plan.buildPlan(A.hotel, SEL); let S = X.createSession(A.hotel, OPTS);
  const props = X.proposeFromPlan(S, plan, SEL);
  add(g2, 'ready plan → 4 proposals (remove table, annex page, 2 labels), all marked as proposed by the application', props.length === 4 && props.every((c) => c.source === 'app' && c.status === 'proposed'), JSON.stringify(props.map((c) => c.op)));
  let v = X.validate(S);
  add(g2, 'proposals pending → not ready', !v.ready && v.pending.length === 4);
  add(g2, 'Draft → Preview refused while proposals are pending', !X.setState(S, 'preview').ok);
  props.forEach((c) => X.acceptChange(S, c.id)); v = X.validate(S);
  add(g2, 'all proposals accepted → ready, no finding, no deviation', v.ready && !v.findings.length && !v.deviations.length, JSON.stringify(v));
  add(g2, 'an accepted proposal cannot be accepted again', X.acceptChange(S, props[0].id) === null);
  for (const [k, sel] of [['visa', SEL], ['ticketProduct', SEL]]) { const s2 = X.createSession(A[k], OPTS); add(g2, `blocked plan (${k}) → no automatic proposal`, X.proposeFromPlan(s2, Plan.buildPlan(A[k], sel), sel).length === 0); }
  { const s2 = X.createSession(A.tickets, OPTS); add(g2, 'Mode 1 plan → no proposal (Mode 1 stays fixed, never edited)', X.proposeFromPlan(s2, Plan.buildPlan(A.tickets, { option: 'mode1' }), { option: 'mode1' }).length === 0); }

  // approval states
  const g3 = 'Approval states';
  add(g3, 'Draft → Approved directly refused', !X.setState(S, 'approved').ok);
  add(g3, 'Draft → Preview → Approved → Final', X.setState(S, 'preview').ok && X.setState(S, 'approved').ok && X.setState(S, 'final').ok && S.state === 'final');
  X.addChange(S, { op: 'replace-text', element: 'ticket:0:destination', newValue: 'Destination saisie (test)' }, 'demande du client (test)');
  add(g3, 'any change after approval returns the invoice to Draft', S.state === 'draft');
  add(g3, 'back to Draft is always possible', X.setState(S, 'draft').ok);

  // manual editing on a blocked invoice (rules 17 and 18)
  const g4 = 'Manual editing';
  S = X.createSession(A.ticketProduct, OPTS);
  const tpRow = [...X.elementsOf(A.ticketProduct).values()].find((e) => e.manualHandling);
  add(g4, 'ticket under « Produits » is a recognised element marked for manual handling', !!tpRow, tpRow && tpRow.id);
  const m1 = X.addChange(S, { op: 'replace-text', element: 'summary:produits:label', newValue: 'Billet hors tableau (saisi)' }, 'traitement manuel du billet (test)');
  v = X.validate(S);
  add(g4, 'manual change accepted on an invoice whose automatic processing is blocked', m1.source === 'user' && m1.status === 'accepted' && v.ready, JSON.stringify(v.refusals.concat(v.findings)));
  add(g4, 'the analysis still requires manual review (warning kept)', A.ticketProduct.status === 'review');

  // safety refusals: never overridable
  const g5 = 'Safety refusals';
  const refusedAlone = async (desc, change, analysis = A.hotel) => { const s = X.createSession(analysis, OPTS); X.addChange(s, change, 'test'); const r = X.validate(s); add(g5, desc, r.refusals.length === 1 && !r.ready && X.confirmDeviation(s, 'any', 'motif').ok === false && !X.setState(s, 'preview').ok, JSON.stringify(r.refusals)); };
  await refusedAlone('unknown element refused', { op: 'replace-text', element: 'header:logo', newValue: 'x' });
  await refusedAlone('wrong operation for the element refused (remove an amount)', { op: 'remove', element: 'ticket:0:amount' });
  await refusedAlone('amount not an integer number of centimes refused', { op: 'replace-amount', element: 'ticket:0:amount', newValue: 12.5 });
  await refusedAlone('empty text refused', { op: 'replace-text', element: 'summary:billet:label', newValue: '  ' });
  await refusedAlone('Arabic text typed refused (rule 24)', { op: 'replace-text', element: 'summary:billet:label', newValue: 'المجموع' });
  { const arab = JSON.parse(JSON.stringify(A.hotel)); arab.tickets.rows[0].passenger = 'عمر بن علي'; await refusedAlone('change to an element printed in Arabic refused (rule 24)', { op: 'replace-text', element: 'ticket:0:passenger', newValue: 'X' }, arab); }
  await refusedAlone('unknown annex type refused', { op: 'annex', element: 'services:table', newValue: 'email' });
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'replace-amount', element: 'summary:frais:amount', newValue: 1 }, 'a'); X.addChange(s, { op: 'replace-amount', element: 'summary:frais:amount', newValue: 2 }, 'b'); add(g5, 'two changes on the same element refused', X.validate(s).refusals.length === 1); }
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'remove', element: 'ticket:1:row' }, 'a'); X.addChange(s, { op: 'replace-amount', element: 'ticket:1:amount', newValue: 1 }, 'b'); add(g5, 'change inside a removed row refused', X.validate(s).refusals.some((r) => /supprimé/.test(r.text))); }
  { const s = X.createSession(A.edited, OPTS); add(g5, 'unreadable / already edited invoice → every change refused, explained', X.validate(s).refusals.some((r) => /non lisible/.test(r.text)) && !X.validate(s).ready); }

  // business findings and user-approved deviations (rule 19)
  const g6 = 'Deviations';
  S = X.createSession(A.tickets, OPTS);
  const ch = X.addChange(S, { op: 'replace-amount', element: 'ticket:0:amount', newValue: 4500000 }, 'correction demandée (test)');
  v = X.validate(S);
  add(g6, 'ticket amount changed → rule 2 finding and arithmetic finding, not ready', ids(v).join(',') === 'arith:tickets-sum,rule:ticket:0:amount' && !v.ready, ids(v).join(','));
  add(g6, 'confirmation without a reason refused', !X.confirmDeviation(S, 'rule:ticket:0:amount', '  ').ok);
  add(g6, 'confirmation of a safety refusal impossible', !X.confirmDeviation(S, 'unknown', 'motif').ok);
  X.confirmDeviation(S, 'rule:ticket:0:amount', 'montant corrigé à la demande du client (test)');
  X.confirmDeviation(S, 'arith:tickets-sum', 'écart accepté (test)');
  v = X.validate(S);
  add(g6, 'both confirmed with reasons → ready, listed as user-approved deviations', v.ready && v.deviations.length === 2 && v.deviations.every((d) => d.confirmation.reason));
  X.withdrawChange(S, ch.id); X.addChange(S, { op: 'replace-amount', element: 'ticket:0:amount', newValue: 4000000 }, 'autre valeur (test)');
  v = X.validate(S);
  add(g6, 'changed values → earlier confirmation no longer applies (arithmetic finding open again)', !v.ready && v.findings.some((f) => f.id === 'arith:tickets-sum' && !f.confirmed));
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'replace-text', element: 'summary:billet:label', newValue: 'Total H.T' }, 'test'); add(g6, '« Total H.T » label → rule 11 finding (overridable only with a reason)', X.validate(s).findings.some((f) => f.rule === 11)); }
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'replace-text', element: 'summary:frais:label', newValue: 'Frais' }, 'test'); add(g6, '« Frais de chèque » changed → rule 14 finding', X.validate(s).findings.some((f) => f.rule === 14)); }
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'remove', element: 'ticket:2:row' }, 'test'); add(g6, 'refund row removed → rule 3 finding', X.validate(s).findings.some((f) => f.rule === 3)); }
  { const s = X.createSession(A.hotel, OPTS); X.addChange(s, { op: 'remove', element: 'service:0:row' }, 'test'); const f = ids(X.validate(s)); add(g6, 'single service row removed → rule 4 finding and « Produits » mismatch', f.includes('rule:service:0:row') && f.includes('arith:services-sum'), f.join(',')); }

  // amount in words (rule 23): typed by the user, checked, never generated
  const g7 = 'Amount in words';
  const wordsCase = (words) => { const s = X.createSession(A.tickets, OPTS); X.addChange(s, { op: 'replace-amount', element: 'summary:billet:amount', newValue: 7600000 }, 't'); X.addChange(s, { op: 'replace-amount', element: 'tickets:totaux', newValue: 7600000 }, 't'); X.addChange(s, { op: 'replace-amount', element: 'summary:total:amount', newValue: 7690000 }, 't'); X.addChange(s, { op: 'replace-amount', element: 'summary:reste:amount', newValue: 7690000 }, 't'); if (words) X.addChange(s, { op: 'replace-text', element: 'words', newValue: words }, 't'); return ids(X.validate(s)); };
  add(g7, 'total changed, words not typed → « saisir le montant en lettres »', wordsCase(null).includes('words:missing'), wordsCase(null).join(','));
  add(g7, 'words typed for another amount → mismatch', wordsCase('Soixante Quinze Mille Neuf Cents Dinars').includes('words:mismatch'));
  add(g7, 'words not understood → flagged, nothing guessed', wordsCase('Soixante Bidule Dinars').includes('words:unreadable'));
  add(g7, 'matching words typed → no words finding', !wordsCase('Soixante Seize Mille Neuf Cents Dinars').some((f) => f.startsWith('words:')), wordsCase('Soixante Seize Mille Neuf Cents Dinars').join(','));
  add(g7, 'changes.js contains no number-to-words generator', !/function\s+\w*(toWords|enLettres|numberToWords)/i.test(src));

  // the record (rule 21)
  const g8 = 'Change record';
  tick = 0; S = X.createSession(A.hotel, OPTS); plan = Plan.buildPlan(A.hotel, SEL); X.proposeFromPlan(S, plan, SEL).forEach((c, i) => (i === 1 ? X.rejectChange(S, c.id) : X.acceptChange(S, c.id)));
  X.addChange(S, { op: 'replace-amount', element: 'ticket:0:amount', newValue: 4999999 }, 'saisie test'); X.validate(S).findings.forEach((f) => X.confirmDeviation(S, f.id, 'motif test'));
  { const ed = X.editChange(S, S.changes.find((c) => c.element === 'ticket:0:amount' && c.status === 'accepted').id, 4999998, 'deuxième saisie (test)');
    const hist = X.historyOf(S, 'ticket:0:amount');
    add(g8, 'a change modified again keeps the earlier version (status « replaced », linked to the new one)', hist.length === 2 && hist[0].status === 'replaced' && hist[0].replacedBy === ed.id && ed.replaces === hist[0].id && hist[0].newValue === 4999999 && ed.newValue === 4999998);
    add(g8, 'the original printed value stays on every version', hist.every((c) => c.original === 5000000));
    X.validate(S).findings.filter((f) => !f.confirmed).forEach((f) => X.confirmDeviation(S, f.id, 'motif test'));
    const pa2 = S.changes.find((c) => c.source === 'app' && c.status === 'accepted');
    add(g8, 'an accepted automatic proposal can be withdrawn, and stays in the record', X.withdrawChange(S, pa2.id) && S.changes.find((c) => c.id === pa2.id).status === 'withdrawn');
    add(g8, 'a rejected or replaced change cannot be withdrawn or edited again', X.withdrawChange(S, hist[0].id) === null && X.editChange(S, hist[0].id, 1, 'x') === null); }
  const rec = X.exportRecord(S); const json = JSON.stringify(rec);
  const c0 = rec.changes.find((c) => c.element === 'ticket:0:amount');
  add(g8, 'each change records element, original, new value, source, reason, status and time (first version, now replaced)', c0 && c0.original === 5000000 && c0.newValue === 4999999 && c0.source === 'user' && c0.reason === 'saisie test' && c0.status === 'replaced' && /^2026-/.test(c0.createdAt));
  add(g8, 'rejected proposal kept in the record with its status', rec.changes.some((c) => c.source === 'app' && c.status === 'rejected'));
  add(g8, 'approved deviations exported with their reasons', rec.approvedDeviations.length >= 2 && rec.approvedDeviations.every((d) => d.reason === 'motif test'));
  add(g8, 'the record keeps every version of a modified change', rec.changes.filter((c) => c.element === 'ticket:0:amount').length === 2);
  add(g8, 'record is plain JSON (no PDF bytes) and repeatable with the same clock', !/bytes|Uint8Array/.test(json) && JSON.stringify(JSON.parse(json)) === json);
  add(g8, 'the analysis is never modified by a session', JSON.stringify(A.hotel) === JSON.stringify(await Analyzer.analyzeInvoice(await buildInvoice(SPECS.hotel))));

  if (process.argv.includes('--private') || process.env.FLY_PRIVATE_DIR) {
    const PRIV = C.privateDir(); const exp = JSON.parse(fs.readFileSync(path.join(PRIV, 'analysis.expected.json'), 'utf8')); const before = C.hashTree(PRIV);
    for (const [file, x] of Object.entries(exp.originals)) {
      const g = `Original: ${file}`; const a = await Analyzer.analyzeInvoice(fs.readFileSync(path.join(PRIV, 'originals', file)));
      const s = X.createSession(a, { ...OPTS, fileName: file });
      add(g, 'amount format established (thousands « , », decimals « . »)', s.format && s.format.thousands === ',' && s.format.decimal === '.', JSON.stringify(s.format));
      add(g, `every ticket row recognised (${x.ticketRows})`, [...Array(x.ticketRows).keys()].every((i) => X.elementsOf(a).has(`ticket:${i}:amount`)));
      if (x.services && !x.services.ticketProduct) {
        const sel = { ...SEL, annex: 'none' }; const p = X.proposeFromPlan(s, Plan.buildPlan(a, sel), sel); p.forEach((c) => X.acceptChange(s, c.id));
        add(g, 'proposals accepted → ready with no finding (services consolidated, nothing else changed)', X.validate(s).ready && !X.validate(s).findings.length, JSON.stringify(X.validate(s).findings));
      } else if (x.services && x.services.ticketProduct) {
        add(g, 'ticket under « Produits » → no proposal; manual editing still available', X.proposeFromPlan(s, Plan.buildPlan(a, SEL), SEL).length === 0 && (X.addChange(s, { op: 'replace-text', element: 'summary:produits:label', newValue: 'Libellé saisi (test)' }, 'test'), X.validate(s).ready));
      } else add(g, 'no services → Mode 1 stays the fixed option; no proposal from the change model', X.proposeFromPlan(s, Plan.buildPlan(a, { option: 'mode1' }), { option: 'mode1' }).length === 0);
    }
    const after = C.hashTree(PRIV); for (const k of Object.keys(before)) add('Source files', `${k} unchanged`, before[k] === after[k]);
  } else add('Private', 'originals skipped (no --private folder given)', true);

  add('App files', 'engine.js, index.html and libraries unchanged', JSON.stringify(appNow) === JSON.stringify(C.appFileHashes()));
  let grp = null;
  for (const r of results) { if (r.group !== grp) { grp = r.group; console.log(`\n[${grp}]`); } console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nChange model tests: ${results.length - failures}/${results.length} passed, ${failures} failed.`);
  process.exitCode = failures ? 1 : 0;
})().catch((e) => C.fail(e.stack || e.message));
