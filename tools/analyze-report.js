#!/usr/bin/env node
'use strict';
/*
 * Writes a readable analysis sheet (Markdown) and the raw analysis (JSON) for each invoice.
 *   node tools/analyze-report.js --out <folder outside the repository> invoice1.pdf [invoice2.pdf ...]
 * Read-only: the PDFs are only read. The sheets contain client data, so the output folder
 * must be outside this public repository.
 */
const fs = require('fs');
const path = require('path');
const C = require('../tests/lib/common');

const out = C.arg('--out');
if (!out) C.fail('Usage: node tools/analyze-report.js --out <folder> file.pdf ...');
fs.mkdirSync(out, { recursive: true });
const realOut = fs.realpathSync(out), repo = fs.realpathSync(C.REPO);
if (realOut === repo || realOut.startsWith(repo + path.sep)) C.fail('Refusing to write analysis sheets inside the public repository.');
const files = process.argv.slice(2).filter((a, i, all) => a !== '--out' && all[i - 1] !== '--out');

const { PDFLib, Engine } = C.loadEngine();
const Analyzer = require(path.join(C.REPO, 'analyzer.js'))(PDFLib, Engine);
const F = Analyzer.helpers.fmtAmount;
const ICON = { pass: '✅', fail: '⛔', warn: '⚠️', info: 'ℹ️', review: '⛔', warning: '⚠️' };
const STATUS = { ok: '✅ Prête pour l’édition (proposition à confirmer)', review: '⛔ Vérification manuelle requise', unsupported: '⛔ Non prise en charge' };
const STOP = { 'totals row': 'ligne « Totaux »', 'gap after last row': 'espace après la dernière ligne', 'row not aligned with the columns': 'bloc suivant hors colonnes (récapitulatif)', 'end of page': 'fin de page' };
const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/\|/g, '\\|');

function sheet(name, a) {
  const L = [];
  L.push(`# Analyse : ${name}`, '', `**Statut : ${STATUS[a.status]}** · confiance globale : **${a.confidence}** · analyseur ${a.analyzerVersion}`, '');
  L.push('## Informations détectées', '', '| Élément | Valeur | Confiance |', '|---|---|---|');
  L.push(`| Source | ${a.source.kind === 'fly-export' ? 'Export Fly d’origine' : a.source.kind === 'already-edited' ? 'Facture déjà modifiée' : esc(a.source.kind)} (${esc((a.source.evidence || []).join(' ; '))}) | — |`);
  L.push(`| Langue | ${esc(a.language.code)} (mots-clés : ${esc(JSON.stringify(a.language.evidence && a.language.evidence.keywordHits))}) | ${a.language.confidence} |`);
  L.push(`| Mise en page | ${esc(a.layout.id)}, ${a.file.pages} page(s) | ${a.layout.confidence} |`);
  if (a.document.invoiceNumber) L.push(`| Facture | N° ${esc(a.document.invoiceNumber)} du ${esc(a.document.invoiceDate)} | ${a.document.numberConfidence} |`);
  if (a.document.client) L.push(`| Client | ${esc(a.document.client.name)} | ${a.document.client.confidence} |`);
  if (a.payment && a.payment.mode !== undefined) L.push(`| Mode de paiement | ${a.payment.mode === null ? 'introuvable' : a.payment.mode === '' ? '(non renseigné)' : esc(a.payment.mode)} | — |`);
  L.push('');
  if (a.tickets) {
    const T = a.tickets;
    L.push(`## Billets: ${T.counts.tickets} billet(s), ${T.counts.refunds} remboursement(s) (confiance : ${T.confidence})`, '', `Colonne montant : « ${esc(T.amountBasis)} » · fin du tableau : ${STOP[T.stopReason] || esc(T.stopReason)}`, '', '| # | Date | Cie | N° billet | Passager | Destination | Montant | Type | Remarques |', '|---|---|---|---|---|---|---:|---|---|');
    T.rows.forEach((r, i) => L.push(`| ${i + 1} | ${esc(r.date)} | ${esc(r.carrier)} | ${esc(r.ticketNumber)} | ${esc(r.passenger)} | ${esc(r.destination)} | ${esc(r.amountText)} | ${r.kind === 'refund' ? 'remboursement' : 'billet'} | ${esc(r.notes.join(' ; '))} |`));
    L.push(`|  |  |  |  |  | **Somme lue** | **${F(T.computedTotal)}** |  | « Totaux » imprimé : ${F(T.printedTotal)} |`, '');
  }
  if (a.services) {
    const S = a.services; const bt = Object.entries(S.byType).filter(([, n]) => n).map(([k, n]) => `${n} ${{ hotel: 'hôtel', visa: 'visa', ticketProduct: 'billet vendu en produit', insurance: 'assurance', transfer: 'transfert', other: 'autre' }[k]}`).join(', ');
    L.push(`## Services hors billetterie: ${bt} (confiance : ${S.confidence})`, '', '| # | Date | Service | Type détecté | Bénéficiaire | Détail | Montant | Confiance | Remarques |', '|---|---|---|---|---|---|---:|---|---|');
    S.rows.forEach((r, i) => L.push(`| ${i + 1} | ${esc(r.date)} | ${esc(r.serviceLabel)} | ${r.type} | ${esc(r.traveler)}${r.travelerOnTickets === false ? ' (sans billet ici)' : ''} | ${esc(Object.entries(r.details).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join(', '))} | ${esc(r.amountText)} | ${r.confidence} | ${esc(r.notes.join(' ; '))} |`));
    L.push(`|  |  |  |  |  | **Somme lue** | **${F(S.computedTotal)}** |  |  |`, '');
  } else L.push('## Services hors billetterie', '', 'Aucun tableau de services.', '');
  if (a.summary) {
    L.push(`## Récapitulatif financier (confiance : ${a.summary.confidence})`, '', '| Libellé imprimé | Montant |', '|---|---:|');
    for (const [, r] of Object.entries(a.summary.rows)) L.push(`| ${esc(r.label)} | ${esc(r.amountText)} |`);
    for (const r of a.summary.unknownRows) L.push(`| ⛔ non identifié : ${esc(r.label)} | ${esc(r.amountText)} |`);
    if (a.amountInWords) L.push('', `Montant en lettres : « ${esc(a.amountInWords.text)} » → ${a.amountInWords.amount === null ? 'non interprété' : F(a.amountInWords.amount)}`);
    L.push('');
  }
  if (a.commission && a.commission.explicit !== undefined) L.push('## Commission', '', a.commission.explicit ? `Mention(s) explicite(s) : ${a.commission.mentions.map((m) => '« ' + esc(m) + ' »').join(', ')}` : esc(a.commission.note), '');
  if (a.checks.length) { L.push('## Contrôles financiers', '', '| | Contrôle | Détail |', '|---|---|---|'); for (const c of a.checks) L.push(`| ${ICON[c.status]} | ${esc(c.label)} | ${esc(c.detail)} |`); L.push(''); }
  L.push('## Avertissements', '', ...(a.warnings.length ? a.warnings.map((w) => `- ${ICON[w.level]} **${w.level}** : ${w.text}`) : ['Aucun.']), '');
  L.push('## À confirmer manuellement', '', ...(a.confirmations.length ? a.confirmations.map((c) => `- ${c}`) : ['Rien.']), '');
  L.push('## Recommandation (proposition, à accepter ou modifier)', '', `**${{ edit: 'Édition', 'manual-review': 'Vérification manuelle', none: 'Aucune' }[a.recommendation.action]}**${a.recommendation.options && a.recommendation.options.length ? ' · options : ' + a.recommendation.options.join(', ') : ''}`, '', esc(a.recommendation.reason), '');
  return L.join('\n');
}

(async () => {
  for (const f of files) {
    const a = await Analyzer.analyzeInvoice(fs.readFileSync(f));
    const base = path.basename(f).replace(/\.pdf$/i, '');
    fs.writeFileSync(path.join(realOut, base + '.analysis.md'), sheet(path.basename(f), a));
    fs.writeFileSync(path.join(realOut, base + '.analysis.json'), JSON.stringify(a, null, 2));
    console.log(`${a.status.padEnd(11)} ${a.confidence.padEnd(6)} ${path.basename(f)}`);
  }
})().catch((e) => C.fail(e.stack || e.message));
