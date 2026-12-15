#!/usr/bin/env node
'use strict';
/*
 * Phase 1 — tests of the read-only analyser (analyzer.js).
 *
 *   node tests/analysis.test.js [--private <dir>]
 *
 * 1. Read-only guarantees: the analyser source contains no PDF-writing call; inputs unchanged.
 * 2. Helper unit tests (amounts, amount in words, dates, traveler names).
 * 3. Synthetic invoices built from scratch (fake data): each must be flagged as expected.
 * 4. With --private: every original is compared with facts read by hand
 *    (<dir>/analysis.expected.json), and every reference must be refused as already edited.
 */
const fs = require('fs');
const path = require('path');
const C = require('./lib/common');
const { buildInvoice, CASES } = require('./lib/synthetic');

const { PDFLib, Engine } = C.loadEngine();
const Analyzer = require(path.join(C.REPO, 'analyzer.js'))(PDFLib, Engine);
const H = Analyzer.helpers;
const results = []; let failures = 0;
const add = (group, name, ok, detail = '') => { results.push({ group, name, ok: !!ok, detail }); if (!ok) failures++; };
const failedIds = (a) => a.checks.filter((c) => c.status === 'fail').map((c) => c.id).sort();

(async () => {
  // 1. read-only guarantees (static)
  const src = fs.readFileSync(path.join(C.REPO, 'analyzer.js'), 'utf8');
  for (const forbidden of ['.save(', 'flateStream', 'context.assign', 'writeFile', '.set(PDFName']) add('Read-only', `analyzer.js contains no « ${forbidden} »`, !src.includes(forbidden));
  const appNow = C.appFileHashes();

  // 2. helper unit tests
  const eq = (name, got, exp) => add('Helpers', name, JSON.stringify(got) === JSON.stringify(exp), `got ${JSON.stringify(got)}`);
  eq('amount 1,234,567.00', H.parseAmount('1,234,567.00'), 123456700);
  eq('negative amount -9,088.00', H.parseAmount('-9,088.00'), -908800);
  eq('amount 0.00', H.parseAmount('0.00'), 0);
  eq('European amount 1.234,56', H.parseAmount('1.234,56'), 123456);
  eq('no decimals is not an amount (12 500)', H.parseAmount('12 500'), null);
  eq('text is not an amount', H.parseAmount('ALG-CDG'), null);
  eq('words: Un Million Deux Cent Quarante Trois Mille Cinq Cent Soixante Dix Sept Dinars', H.parseFrenchWords('Un Million Deux Cent Quarante Trois Mille Cinq Cent Soixante Dix Sept Dinars'), 124357700);
  eq('words: Deux Cent Soixante Et Un Mille Quatre Vingt Dix Sept Dinars', H.parseFrenchWords('Deux Cent Soixante Et Un Mille Quatre Vingt Dix Sept Dinars'), 26109700);
  eq('words: Quatre-Vingt-Dix-Neuf Dinars', H.parseFrenchWords('Quatre-Vingt-Dix-Neuf Dinars'), 9900);
  eq('words: Mille Dinars Et Cinquante Centimes', H.parseFrenchWords('Mille Dinars Et Cinquante Centimes'), 100050);
  eq('words: unknown word → not interpreted', H.parseFrenchWords('Deux Cent Bidule Dinars'), null);
  eq('date 31/12/2026', H.parseDate('31/12/2026') && H.parseDate('31/12/2026').key, 20261231);
  eq('invalid date 32/13/2026', H.parseDate('32/13/2026'), null);
  eq('same traveler across formats', H.sameTraveler('dupont jean', 'DUPONT/JEAN MR'), true);
  eq('same traveler, other word order', H.sameTraveler('jean pierre r martin dupont', 'MARTIN DUPONT/JEAN PIERRE R MR'), true);
  eq('different travelers', H.sameTraveler('durand paul', 'MARTIN DUPONT/JEAN PIERRE R MR'), false);
  eq('one shared word is not enough', H.sameTraveler('martin', 'MARTIN/ANNE MRS'), false);

  // 3. synthetic invoices
  for (const cs of CASES) {
    const bytes = await buildInvoice(cs.spec);
    const copy = bytes.slice(); const a = await Analyzer.analyzeInvoice(bytes);
    const g = `Synthetic: ${cs.id}`; const e = cs.expect;
    add(g, 'input bytes unchanged', Buffer.compare(Buffer.from(copy), Buffer.from(bytes)) === 0);
    if (e.status) add(g, `status = ${e.status}`, a.status === e.status, `got ${a.status}; ${a.warnings.map((w) => w.text).join(' | ')}`);
    if (e.failedChecks) add(g, `failed checks = [${e.failedChecks.join(', ')}]`, JSON.stringify(failedIds(a)) === JSON.stringify(e.failedChecks.slice().sort()), `got [${failedIds(a).join(', ')}]`);
    if (e.refunds !== undefined) add(g, `${e.refunds} refund detected and kept`, a.tickets && a.tickets.counts.refunds === e.refunds);
    if (e.refundLinked) add(g, 'refund linked to its original ticket', a.tickets.rows.some((r) => r.kind === 'refund' && r.refundOf !== null));
    if (e.services) for (const [k, n] of Object.entries(e.services)) add(g, `${n} service(s) of type ${k}`, a.services && a.services.byType[k] === n, a.services ? JSON.stringify(a.services.byType) : 'no service table');
    if (e.confidence) add(g, `overall confidence = ${e.confidence}`, a.confidence === e.confidence, `got ${a.confidence}`);
    if (e.commission !== undefined) add(g, `explicit commission ${e.commission ? 'identified' : 'absent'}`, a.commission.explicit === e.commission);
    if (e.language) add(g, `language = ${e.language}`, a.language.code === e.language, `got ${a.language.code} (${a.language.confidence})`);
    if (e.warningMatches) add(g, `warning raised (${e.warningMatches})`, a.warnings.some((w) => e.warningMatches.test(w.text)));
    if (a.tickets) add(g, 'ticket row dates carry an explicit "unspecified" kind (Phase 2)', a.tickets.rows.every((r) => r.dateKind === 'unspecified'));
    if (a.status === 'ok') add(g, 'recommendation names legacy Mode 1 only when no service is present (Phase 2)', a.recommendation.base === (a.services && a.services.rows.length ? 'new-options' : 'mode1'), a.recommendation.base);
    add(g, 'no edit recommended when review/unsupported', a.status === 'ok' ? a.recommendation.action === 'edit' : a.recommendation.action !== 'edit');
  }

  // 4. private originals and references
  const privIdx = process.argv.indexOf('--private');
  if (privIdx > 0 || process.env.FLY_PRIVATE_DIR) {
    const PRIV = C.privateDir();
    const exp = JSON.parse(fs.readFileSync(path.join(PRIV, 'analysis.expected.json'), 'utf8'));
    const before = C.hashTree(PRIV);
    for (const [file, x] of Object.entries(exp.originals)) {
      const g = `Original: ${file}`; const p = path.join(PRIV, 'originals', file);
      if (!fs.existsSync(p)) { add(g, 'file present', false); continue; }
      const a = await Analyzer.analyzeInvoice(fs.readFileSync(p)); const b = await Analyzer.analyzeInvoice(fs.readFileSync(p));
      add(g, 'deterministic (two runs, identical analysis)', JSON.stringify(a) === JSON.stringify(b));
      // decision C (Phase 2): an airline ticket under "Produits" puts the invoice under manual review
      const manualTicket = !!(x.services && x.services.ticketProduct);
      const expStatus = manualTicket ? 'review' : x.status;
      add(g, `status = ${expStatus}${manualTicket ? ' (ticket under « Produits », decision C)' : ''}`, a.status === expStatus, `got ${a.status}`);
      if (manualTicket) add(g, `${x.services.ticketProduct} « Ticket nécessitant un traitement manuel » warning(s), line kept in the services table`, a.warnings.filter((w) => /^Ticket nécessitant un traitement manuel/.test(w.text)).length === x.services.ticketProduct && a.services.rows.filter((r) => r.type === 'ticketProduct' && r.manualHandling).length === x.services.ticketProduct);
      add(g, `language = ${x.language} (high confidence)`, a.language.code === x.language && a.language.confidence === 'high');
      add(g, 'layout recognised (high confidence)', a.layout.id === 'fly-standard' && a.layout.confidence === 'high');
      add(g, `invoice ${x.invoiceNumber} du ${x.invoiceDate}`, a.document.invoiceNumber === x.invoiceNumber && a.document.invoiceDate === x.invoiceDate);
      add(g, `${x.ticketRows} ticket rows: ${x.tickets} tickets + ${x.refunds} refunds`, a.tickets.counts.rows === x.ticketRows && a.tickets.counts.tickets === x.tickets && a.tickets.counts.refunds === x.refunds, JSON.stringify(a.tickets.counts));
      const links = {}; for (const r of a.tickets.rows) if (r.kind === 'refund' && r.refundOf !== null) links[r.ticketNumber] = r.amount;
      add(g, 'refunds linked to their original ticket, amounts kept', JSON.stringify(links) === JSON.stringify(x.refundLinks), JSON.stringify(links));
      add(g, 'ticket sum and printed Totaux as read by hand', a.tickets.computedTotal === x.ticketSum && a.tickets.printedTotal === x.totaux);
      if (x.services) {
        const bt = a.services ? a.services.byType : null;
        add(g, `services: ${x.services.hotel} hotel, ${x.services.visa} visa, ${x.services.ticketProduct} ticket product, ${x.services.other} other`, bt && bt.hotel === x.services.hotel && bt.visa === x.services.visa && bt.ticketProduct === x.services.ticketProduct && bt.other === x.services.other, JSON.stringify(bt));
        add(g, 'service sum as read by hand', a.services && a.services.computedTotal === x.serviceSum);
        add(g, `${x.guestsNotPassengers} service beneficiary(ies) without a ticket on the invoice`, a.services && a.services.rows.filter((r) => r.travelerOnTickets === false).length === x.guestsNotPassengers);
      } else add(g, 'no service table', a.services === null);
      const sum = {}; for (const k of Object.keys(x.summary)) sum[k] = a.summary.rows[k] ? a.summary.rows[k].amount : null;
      add(g, 'summary amounts as read by hand', JSON.stringify(sum) === JSON.stringify(x.summary), JSON.stringify(sum));
      add(g, 'no unidentified amount', a.summary.unknownRows.length === 0);
      add(g, 'amount in words read and equal to the total', a.amountInWords && a.amountInWords.amount === x.wordsAmount);
      add(g, `payment mode « ${x.paymentMode} »`, a.payment.mode === x.paymentMode, JSON.stringify(a.payment.mode));
      add(g, 'all financial checks pass', a.checks.every((c) => c.status !== 'fail'), failedIds(a).join(', '));
      add(g, `explicit commission: ${x.explicitCommission ? 'yes' : 'none'} (nothing deduced)`, a.commission.explicit === x.explicitCommission);
      add(g, '« Frais de chèque » nature left for confirmation', a.confirmations.some((t) => /non déterminée/.test(t)));
      add(g, `${x.linesAfterInvoiceDate} line(s) dated after the invoice flagged`, a.warnings.filter((w) => /après la (date de la )?facture/.test(w.text)).length === x.linesAfterInvoiceDate);
      if (!manualTicket) add(g, `recommendation base = ${x.services ? 'new-options' : 'mode1'} (Phase 2)`, a.recommendation.base === (x.services ? 'new-options' : 'mode1'), a.recommendation.base);
      add(g, 'every line dated after the invoice is a warning, not a review item (Phase 2)', a.warnings.filter((w) => /après la (date de la )?facture/.test(w.text)).every((w) => w.level === 'warning'));
      if (manualTicket) add(g, 'no automatic edit recommended (manual handling)', a.recommendation.action === 'manual-review', JSON.stringify(a.recommendation));
      else add(g, `recommended options = [${x.recommendedOptions.join(', ')}]`, a.recommendation.action === 'edit' && JSON.stringify(a.recommendation.options) === JSON.stringify(x.recommendedOptions), JSON.stringify(a.recommendation));
    }
    for (const [file, x] of Object.entries(exp.references)) {
      const p = path.join(PRIV, 'references', file);
      const a = await Analyzer.analyzeInvoice(fs.readFileSync(p));
      add(`Reference: ${file}`, `status = ${x.status} (already edited, not an original)`, a.status === x.status && a.recommendation.action === 'none', a.status);
    }
    const after = C.hashTree(PRIV);
    for (const k of Object.keys(before)) add('Source files', `${k} unchanged`, before[k] === after[k]);
  } else add('Private', 'originals skipped (no --private folder given)', true);

  const appAfter = C.appFileHashes();
  add('App files', 'engine.js, index.html and libraries unchanged', JSON.stringify(appNow) === JSON.stringify(appAfter));

  let grp = null;
  for (const r of results) { if (r.group !== grp) { grp = r.group; console.log(`\n[${grp}]`); } console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nAnalysis tests: ${results.length - failures}/${results.length} passed, ${failures} failed.`);
  process.exitCode = failures ? 1 : 0; // let stdout flush completely before exiting (long output through a pipe)
})().catch((e) => C.fail(e.stack || e.message));
