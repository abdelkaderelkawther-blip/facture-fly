'use strict';
/*
 * Builds SYNTHETIC invoices from scratch (fake data only, never derived from a real invoice)
 * with a Fly-like layout: cells drawn inside clipping rectangles, a ticket table, an optional
 * service table, a summary box and the amount in words. Used to test that the analyser flags
 * inconsistencies instead of guessing. Nothing is written to disk.
 */
const { loadPdfLib } = require('./common');

async function buildInvoice(spec) {
  const P = loadPdfLib();
  const doc = await P.PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const reg = await doc.embedFont(P.StandardFonts.Helvetica), bold = await doc.embedFont(P.StandardFonts.HelveticaBold);
  const cell = (x, y, w, h, text, { size = 7.9, align = 'left', font = reg, border = false } = {}) => {
    if (border) page.drawRectangle({ x, y, width: w, height: h, borderColor: P.rgb(0, 0, 0), borderWidth: 0.5 });
    if (text === undefined || text === null || text === '') return;
    page.pushOperators(P.pushGraphicsState(), P.rectangle(x, y, w, h), P.clip(), P.endPath());
    const tw = font.widthOfTextAtSize(String(text), size);
    const tx = align === 'right' ? x + w - 3 - tw : align === 'center' ? x + (w - tw) / 2 : x + 3;
    page.drawText(String(text), { x: tx, y: y + h / 2 - size / 3, size, font });
    page.pushOperators(P.popGraphicsState());
  };
  const L = spec.labels || {};
  // header
  cell(195, 781, 383, 45, 'SYNTHETIC TRAVEL AGENCY', { size: 19.9, font: bold });
  cell(104, 613, 130, 36, L.title || 'FACTURE', { size: 17.9, font: bold });
  cell(20, 588, 296, 14, `${L.number || 'N°'} *${spec.number || '9999/2026'} ${L.dated || 'du'} ${spec.date || '01/12/2026'}`, { size: 10.9, font: bold });
  cell(315, 693, 249, 31, 'SYNTHETIC CLIENT SARL', { size: 13.9, font: bold });
  cell(315, 621, 249, 71, 'NIF : 000000000000000', { size: 6.9 });
  cell(17, 566, 96, 11, spec.pageLabel || 'Page 1 / 1', { size: 6.9 });
  cell(14, 14, 567, 60, 'SYNTHETIC ADDRESS - NIF. :000000000000000', { size: 7.9 });

  // ticket table
  const TC = [[14, 55], [69, 22], [91, 86], [177, 175], [352, 156], [508, 73]];
  const th = spec.ticketHeader || ['DATE', 'TRP', 'N° BILLET', 'PASSAGER', 'DESTINATION', 'TTC'];
  let y = 529; TC.forEach(([x, w], i) => cell(x, y, w, 26, th[i], { font: bold, align: 'center', border: true }));
  for (const t of spec.tickets) {
    y -= 17; const v = [t.date, t.trp, t.num, t.pax, t.dest, t.amount];
    TC.forEach(([x, w], i) => cell(x, y, w, 17, v[i], { align: i === 5 ? 'right' : 'left', border: true }));
  }
  y -= 17; cell(411, y, 94, 17, spec.totalsLabel || 'Totaux :', { font: bold, align: 'right' }); cell(508, y, 73, 17, spec.totaux, { font: bold, align: 'right', border: true });

  // service table
  if (spec.services) {
    y -= 40; const SC = [[14, 60], [74, 74], [148, 360], [508, 73]];
    const sh = spec.serviceHeader || ['Date', 'Service', 'Opération', 'Montant'];
    SC.forEach(([x, w], i) => cell(x, y, w, 26, sh[i], { font: bold, align: 'center', border: true }));
    for (const s of spec.services) { y -= 17; const v = [s.date, s.service, s.op, s.amount]; SC.forEach(([x, w], i) => cell(x, y, w, 17, v[i], { align: i === 3 ? 'right' : 'left', border: true })); }
  }

  // summary
  y -= 40; const top = y;
  for (const [label, amount] of spec.summary) { y -= 20; cell(401, y, 84, 14, label, { size: 9.9, font: bold, align: 'right' }); cell(488, y + 1, 91, 13, amount, { size: 9.9, font: bold, align: 'right' }); }
  if (spec.words !== null) {
    cell(20, top - 16, 276, 16, L.wordsLabel || 'Arrêté la présente facture à la somme :', { size: 9.9, font: bold });
    cell(20, top - 42, 276, 26, spec.words, { size: 9.9, font: bold });
  }
  if (spec.payment !== undefined) cell(20, top - 58, 276, 14, `Mode de paiement : ${spec.payment}`, { size: 9.9, font: bold });
  return doc.save();
}

const T = (date, num, pax, dest, amount, trp = 'XX') => ({ date, trp, num, pax, dest, amount });
const BASE_TICKETS = [T('02/11/2026', '000-0000000001', 'DUPONT/JEAN MR', 'AAA-BBB-AAA', '50,000.00'), T('03/11/2026', '000-0000000002', 'MARTIN/ANNE MRS', 'AAA-CCC', '30,000.00'), T('10/11/2026', '000-0000000002', 'MARTIN/ANNE MRS', 'AAA-CCC', '-5,000.00')];
const STD_SUMMARY = (billet, total, extra = []) => [['Billet :', billet], ...extra, ['Frais de chèque :', '900.00'], ['Total à payer :', total], ['Total Réglement :', '0.00'], ['Reste à payer :', total]];

// each case: spec + what the analyser must conclude
const CASES = [
  { id: 'consistent-tickets-with-refund', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars', payment: 'Chèque' },
    expect: { status: 'ok', refunds: 1, refundLinked: true, failedChecks: [] } },
  { id: 'ticket-sum-differs-from-totaux', spec: { tickets: BASE_TICKETS, totaux: '76,000.00', summary: STD_SUMMARY('76,000.00', '76,900.00'), words: 'Soixante Seize Mille Neuf Cents Dinars' },
    expect: { status: 'review', failedChecks: ['tickets-sum'] } },
  { id: 'summary-does-not-add-up', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '76,000.00'), words: 'Soixante Seize Mille Dinars' },
    expect: { status: 'review', failedChecks: ['summary-total'] } },
  { id: 'amount-in-words-differs', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Dinars' },
    expect: { status: 'review', failedChecks: ['words'] } },
  { id: 'unknown-service-type', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Hôtel', op: 'Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : 2 nuitées', amount: '20,000.00' }, { date: '05/11/2026', service: 'Location', op: 'Location voiture : jean dupont', amount: '10,000.00' }], summary: STD_SUMMARY('75,000.00', '105,900.00', [['Produits :', '30,000.00']]), words: 'Cent Cinq Mille Neuf Cents Dinars' },
    expect: { status: 'review', services: { hotel: 1, other: 1 }, failedChecks: [] } },
  { id: 'visa-line', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Visa', op: 'Visa : jean dupont : Pays Test', amount: '15,000.00' }], summary: STD_SUMMARY('75,000.00', '90,900.00', [['Produits :', '15,000.00']]), words: 'Quatre Vingt Dix Mille Neuf Cents Dinars' },
    expect: { status: 'review', services: { visa: 1 }, confidence: 'medium', failedChecks: [], warningMatches: /visa.*validation manuelle requise/i } },
  { id: 'ticket-under-produits', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Billet', op: 'Billet : jean dupont : Compagnie Alpha : REF-0001', amount: '12,000.00' }], summary: STD_SUMMARY('75,000.00', '87,900.00', [['Produits :', '12,000.00']]), words: 'Quatre Vingt Sept Mille Neuf Cents Dinars' },
    expect: { status: 'review', services: { ticketProduct: 1 }, failedChecks: [], warningMatches: /^Ticket nécessitant un traitement manuel/ } },
  { id: 'ticket-under-produits-other-airline', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '06/11/2026', service: 'Ticket', op: 'Ticket : anne martin : Airline Beta : REF-0002', amount: '9,000.00' }], summary: STD_SUMMARY('75,000.00', '84,900.00', [['Produits :', '9,000.00']]), words: 'Quatre Vingt Quatre Mille Neuf Cents Dinars' },
    expect: { status: 'review', services: { ticketProduct: 1 }, failedChecks: [], warningMatches: /^Ticket nécessitant un traitement manuel/ } },
  { id: 'hotel-nights-inconsistent', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Hôtel', op: 'Hôtel : jean dupont : Hotel Test : du 05/11/2026 au 07/11/2026 : 3 nuitées', amount: '20,000.00' }], summary: STD_SUMMARY('75,000.00', '95,900.00', [['Produits :', '20,000.00']]), words: 'Quatre Vingt Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'ok', warningMatches: /nuitée/, failedChecks: [] } },
  { id: 'services-without-produits-row', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', services: [{ date: '05/11/2026', service: 'Visa', op: 'Visa : jean dupont : Pays Test', amount: '15,000.00' }], summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'review', failedChecks: ['services-sum'] } },
  { id: 'explicit-commission-row', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00', [['Commission agence :', '5,000.00']]), words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'review', commission: true } },
  { id: 'duplicate-summary-label', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: [['Billet :', '75,000.00'], ['Billet :', '75,000.00'], ['Frais de chèque :', '900.00'], ['Total à payer :', '75,900.00']], words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'review' } },
  { id: 'unreadable-ticket-amount', spec: { tickets: [T('02/11/2026', '000-0000000001', 'DUPONT/JEAN MR', 'AAA-BBB', '50 000')], totaux: '50,000.00', summary: STD_SUMMARY('50,000.00', '50,900.00'), words: 'Cinquante Mille Neuf Cents Dinars' },
    expect: { status: 'review' } },
  { id: 'page-count-mismatch', spec: { pageLabel: 'Page 1 / 2', tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'review' } },
  { id: 'already-edited', spec: { tickets: BASE_TICKETS, totaux: '75,000.00', summary: [['Total H.T :', '75,000.00'], ['TVA sur frais 9% :', '900.00'], ['Total à payer :', '75,900.00']], words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'unsupported' } },
  { id: 'english-layout', spec: { labels: { title: 'INVOICE', number: 'No.', dated: 'dated', wordsLabel: 'Amount in words:' }, ticketHeader: ['DATE', 'AIRLINE', 'TICKET NO', 'PASSENGER', 'ROUTING', 'AMOUNT'], totalsLabel: 'Totals :', tickets: BASE_TICKETS.slice(0, 2), totaux: '80,000.00', summary: [['Tickets :', '80,000.00'], ['Total due :', '80,000.00']], words: null },
    expect: { language: 'en' } },
  { id: 'no-ticket-table', spec: { ticketHeader: ['A', 'B', 'C', 'D', 'E', 'F'], tickets: BASE_TICKETS, totaux: '75,000.00', summary: STD_SUMMARY('75,000.00', '75,900.00'), words: 'Soixante Quinze Mille Neuf Cents Dinars' },
    expect: { status: 'unsupported' } },
];

module.exports = { buildInvoice, CASES, T, BASE_TICKETS, STD_SUMMARY };
