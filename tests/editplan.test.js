#!/usr/bin/env node
'use strict';
/*
 * Phase 2 — tests of the read-only edit plan (editplan.js).
 *
 *   node tests/editplan.test.js [--private <dir>]
 *
 * Synthetic invoices (invented data) are analysed, then planned with different selections.
 * With --private, each original is planned too: amounts are compared with the facts read by
 * hand (<dir>/analysis.expected.json). Nothing is edited and no PDF is written.
 */
const fs = require('fs');
const path = require('path');
const C = require('./lib/common');
const { buildInvoice, BASE_TICKETS, STD_SUMMARY } = require('./lib/synthetic');

const { PDFLib, Engine } = C.loadEngine();
const Analyzer = require(path.join(C.REPO, 'analyzer.js'))(PDFLib, Engine);
const Plan = require(path.join(C.REPO, 'editplan.js'));
const results = []; let failures = 0;
const add = (group, name, ok, detail = '') => { results.push({ group, name, ok: !!ok, detail }); if (!ok) failures++; };
const LABELS = { services: 'Libellé services (test)', tickets: 'Libellé billets (test)' };
const NEW = (extra = {}) => ({ option: 'new', consolidateServices: true, labels: LABELS, annex: 'none', layoutAfterRemoval: 'blank', ...extra });
const hotel = (nights = 2) => ({ date: '05/11/2026', service: 'Hôtel', op: `Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : ${nights} nuitées`, amount: '20,000.00' });
const SPECS = {
  ticketsOnly: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars', payment: 'Chèque' },
  withHotel: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [hotel()], summary: STD_SUMMARY('75,000.00', '95,900.00', [['Produits :', '20,000.00']]), words: 'Quatre Vingt Quinze Mille Neuf Cents Dinars' },
  orphanRefund: { tickets: [BASE_TICKETS[0], { date: '10/11/2026', trp: 'XX', num: '000-0000000009', pax: 'MARTIN/ANNE MRS', dest: 'AAA-CCC', amount: '-5,000.00' }], totaux: '45,000.00', services: [hotel()], summary: STD_SUMMARY('45,000.00', '65,900.00', [['Produits :', '20,000.00']]), words: 'Soixante Cinq Mille Neuf Cents Dinars' },
  ticketProduct: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [hotel(), { date: '05/11/2026', service: 'Billet', op: 'Billet : jean dupont : Compagnie Alpha : REF-0001', amount: '12,000.00' }], summary: STD_SUMMARY('75,000.00', '107,900.00', [['Produits :', '32,000.00']]), words: 'Cent Sept Mille Neuf Cents Dinars' },
  withVisa: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Visa', op: 'Visa : jean dupont : Pays Test', amount: '15,000.00' }], summary: STD_SUMMARY('75,000.00', '90,900.00', [['Produits :', '15,000.00']]), words: 'Quatre Vingt Dix Mille Neuf Cents Dinars' },
};

(async () => {
  const src = fs.readFileSync(path.join(C.REPO, 'editplan.js'), 'utf8');
  for (const f of ['PDFDocument', '.save(', 'writeFile', 'require(']) add('Read-only', `editplan.js contains no « ${f} »`, !src.includes(f));
  const appNow = C.appFileHashes();
  const A = {}; for (const [k, spec] of Object.entries(SPECS)) A[k] = await Analyzer.analyzeInvoice(await buildInvoice(spec));
  const g1 = 'Synthetic plans';
  const st = (p) => `${p.status}: ${[...p.blockers, ...p.decisionsNeeded].join(' | ')}`;

  let p = Plan.buildPlan(A.ticketsOnly, { option: 'mode1' });
  add(g1, 'tickets only + Mode 1 → ready, legacy engine', p.status === 'ready' && p.engine === 'mode1', st(p));
  p = Plan.buildPlan(A.ticketsOnly, NEW());
  add(g1, 'tickets only + consolidate services → blocked (no service table)', p.status === 'blocked' && p.blockers.some((b) => /aucun tableau de services/.test(b)), st(p));
  p = Plan.buildPlan(A.withHotel, NEW());
  add(g1, 'hotel + consolidate (labels, layout and annex chosen) → ready', p.status === 'ready', st(p));
  add(g1, 'consolidated services row = printed « Produits » (20,000.00)', p.consolidatedServices && p.consolidatedServices.amount === 2000000);
  add(g1, 'every ticket and refund amount preserved exactly', JSON.stringify(p.preserved.filter((x) => x.zone === 'tickets').map((x) => x.amount)) === JSON.stringify([5000000, 3000000, -500000]));
  add(g1, '« Frais de chèque » and « Total à payer » preserved', p.preserved.some((x) => /Frais de chèque/.test(x.what) && x.amount === 90000) && p.preserved.some((x) => /Total à payer/.test(x.what) && x.amount === 9590000));
  add(g1, 'no service amount distributed to a ticket', !p.changes.some((c) => c.zone === 'tickets'));
  add(g1, 'all plan checks pass', p.checks.every((c) => c.status === 'pass'), JSON.stringify(p.checks));
  p = Plan.buildPlan(A.withHotel, NEW({ labels: {} }));
  add(g1, 'no labels chosen → decisions needed, nothing assumed', p.status === 'decisions-needed' && p.decisionsNeeded.filter((d) => /Libellé/.test(d)).length === 2, st(p));
  p = Plan.buildPlan(A.withHotel, NEW({ layoutAfterRemoval: undefined, annex: undefined }));
  add(g1, 'layout and annex not chosen → decisions needed', p.status === 'decisions-needed' && p.decisionsNeeded.some((d) => /Mise en page/.test(d)) && p.decisionsNeeded.some((d) => /Annexe/.test(d)), st(p));
  for (const bad of ['Total H.T', 'Montant hors taxes', 'TVA sur frais 9%']) {
    p = Plan.buildPlan(A.withHotel, NEW({ labels: { services: LABELS.services, tickets: bad } }));
    add(g1, `label « ${bad} » refused in new options`, p.status === 'blocked', st(p));
  }
  p = Plan.buildPlan(A.withHotel, NEW({ annex: 'page' }));
  add(g1, 'annex as extra page → allowed, flagged as format not yet approved', p.status === 'ready' && p.warnings.some((w) => /annexe/i.test(w)), st(p));
  p = Plan.buildPlan(A.withHotel, { option: 'mode1' });
  add(g1, 'Mode 1 on an invoice with services → blocked', p.status === 'blocked', st(p));
  p = Plan.buildPlan(A.ticketsOnly, { option: 'mode1', consolidateServices: true });
  add(g1, 'Mode 1 combined with a new option → blocked', p.status === 'blocked', st(p));
  p = Plan.buildPlan(A.withHotel, NEW({ commission: { amount: 100000 } }));
  add(g1, 'commission option → blocked (pending decision, nothing deducted)', p.status === 'blocked' && p.blockers.some((b) => /commission/i.test(b)), st(p));
  p = Plan.buildPlan(A.orphanRefund, NEW());
  add(g1, 'refund with no original on the invoice → manual validation needed, refund kept', p.status === 'decisions-needed' && p.decisionsNeeded.some((d) => /sans billet d’origine/.test(d)) && p.preserved.some((x) => x.amount === -500000), st(p));
  p = Plan.buildPlan(A.orphanRefund, NEW({ reviewValidated: true }));
  add(g1, 'same refund after the user’s validation → ready, still visible', p.status === 'ready' && p.preserved.some((x) => x.amount === -500000), st(p));
  for (const [desc, sel] of [['consolidate services', NEW()], ['consolidate services, review validated', NEW({ reviewValidated: true })], ['Mode 1', { option: 'mode1', reviewValidated: true }]]) {
    p = Plan.buildPlan(A.ticketProduct, sel);
    add(g1, `ticket under « Produits » + ${desc} → blocked for manual handling, nothing merged`, p.status === 'blocked' && p.blockers.some((b) => /^Ticket nécessitant un traitement manuel/.test(b)) && !p.consolidatedServices && !p.changes.some((c) => /services/.test(c.what)), st(p));
  }
  p = Plan.buildPlan(A.withVisa, NEW());
  add(g1, 'visa line without manual validation → blocked', p.status === 'blocked' && p.blockers.some((b) => /visa|manuelle/i.test(b)), st(p));
  p = Plan.buildPlan(A.withVisa, NEW({ reviewValidated: true }));
  add(g1, 'visa line after the user’s validation → ready, validation noted', p.status === 'ready' && p.warnings.some((w) => /validés/.test(w)), st(p));
  p = Plan.buildPlan(A.ticketsOnly, {});
  add(g1, 'no option chosen → blocked', p.status === 'blocked', st(p));
  const frozen = JSON.stringify(A.withHotel); Plan.buildPlan(A.withHotel, NEW());
  add(g1, 'the analysis is not modified by planning', JSON.stringify(A.withHotel) === frozen);

  if (process.argv.includes('--private') || process.env.FLY_PRIVATE_DIR) {
    const PRIV = C.privateDir();
    const exp = JSON.parse(fs.readFileSync(path.join(PRIV, 'analysis.expected.json'), 'utf8'));
    const before = C.hashTree(PRIV);
    for (const [file, x] of Object.entries(exp.originals)) {
      const g = `Original: ${file}`; const a = await Analyzer.analyzeInvoice(fs.readFileSync(path.join(PRIV, 'originals', file)));
      if (!x.services) {
        p = Plan.buildPlan(a, { option: 'mode1' });
        add(g, 'no services → Mode 1 plan ready', p.status === 'ready' && p.engine === 'mode1', st(p));
      } else {
        p = Plan.buildPlan(a, NEW());
        if (x.services.ticketProduct) {
          add(g, 'ticket under « Produits » → blocked for manual handling, nothing merged (decision C)', p.status === 'blocked' && p.blockers.some((b) => /^Ticket nécessitant un traitement manuel/.test(b)) && !p.consolidatedServices, st(p));
          add(g, 'Mode 1 refused for this invoice', Plan.buildPlan(a, { option: 'mode1' }).status === 'blocked');
          continue;
        }
        add(g, 'consolidated services = service sum read by hand', p.consolidatedServices && p.consolidatedServices.amount === x.serviceSum);
        add(g, 'all plan checks pass', p.checks.length > 0 && p.checks.every((c) => c.status === 'pass'), JSON.stringify(p.checks.filter((c) => c.status !== 'pass')));
        add(g, 'ticket rows preserved', p.preserved.filter((y) => y.zone === 'tickets').length === x.ticketRows);
        add(g, 'status = ready', p.status === 'ready', st(p));
        add(g, 'Mode 1 refused for this invoice', Plan.buildPlan(a, { option: 'mode1' }).status === 'blocked');
      }
    }
    const after = C.hashTree(PRIV);
    for (const k of Object.keys(before)) add('Source files', `${k} unchanged`, before[k] === after[k]);
  } else add('Private', 'originals skipped (no --private folder given)', true);

  add('App files', 'engine.js, index.html and libraries unchanged', JSON.stringify(appNow) === JSON.stringify(C.appFileHashes()));
  let grp = null;
  for (const r of results) { if (r.group !== grp) { grp = r.group; console.log(`\n[${grp}]`); } console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nEdit plan tests: ${results.length - failures}/${results.length} passed, ${failures} failed.`);
  process.exitCode = failures ? 1 : 0;
})().catch((e) => C.fail(e.stack || e.message));
