/*
 * Fly edit plan (Phase 2): READ-ONLY.
 *
 * Turns an analysis (analyzer.js) and the user's selection for ONE invoice into an edit plan:
 * what may change, what must stay identical, and the financial checks the edited invoice must
 * pass. It never reads or writes a PDF and never edits anything: a writer applies an approved
 * plan later, always starting from the original PDF.
 *
 * Rules applied (CLAUDE.md): Mode 1 stays a separate legacy option; ticket amounts and refunds
 * are kept exactly; services are never distributed among tickets, only consolidated into one
 * row; "Frais de chèque" keeps its label and amount; no "Total H.T" label in new options;
 * "Total à payer" is unchanged; nothing is invented. Every open decision blocks the plan
 * instead of being guessed. Amounts are integer cents.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FlyEditPlan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const VERSION = '0.2.0';
  const FORBIDDEN_LABEL = /total\s*h\.?\s*t\.?|hors\s*taxes?|\btva\b/i;
  const fmt = (c) => { if (c === null || c === undefined) return '—'; const n = c < 0; const a = Math.abs(c); return (n ? '-' : '') + Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(a % 100).padStart(2, '0'); };

  /*
   * selection = {
   *   option: 'mode1' | 'new',
   *   consolidateServices: boolean,           // new option: one row for all non-ticket services
   *   labels: { services: string, tickets: string },  // user-chosen wording (no default is assumed)
   *   annex: 'none' | 'page' | 'separate',
   *   layoutAfterRemoval: 'blank' | 'move-up' | undefined,
   *   commission: null | { ... },             // pending decision: always blocks for now
   *   reviewValidated: boolean,               // the user validated the manual-review items of this invoice
   * }
   */
  function buildPlan(A, sel = {}) {
    const P = { planVersion: VERSION, invoice: A && A.document ? { number: A.document.invoiceNumber || null, date: A.document.invoiceDate || null } : {}, option: sel.option || null, blockers: [], decisionsNeeded: [], warnings: [], changes: [], preserved: [], checks: [], ok: false };
    const block = (t) => P.blockers.push(t); const decide = (t) => P.decisionsNeeded.push(t);
    const check = (id, label, ok, detail) => P.checks.push({ id, label, status: ok ? 'pass' : 'fail', detail });

    if (!A || !A.status) { block('Analyse absente.'); return done(P); }
    if (A.status === 'unsupported') { block('Facture non prise en charge (voir l’analyse).'); return done(P); }
    if (A.status === 'review' && !sel.reviewValidated) block('Vérification manuelle requise : valider les points signalés par l’analyse avant toute modification.');
    if (A.status === 'review' && sel.reviewValidated) P.warnings.push('Points de vérification manuelle validés par l’utilisateur (à consigner dans le plan privé).');
    if (sel.option !== 'mode1' && sel.option !== 'new') { block('Choisir une option : Mode 1 (historique) ou nouvelles options.'); return done(P); }

    const T = A.tickets, S = A.services, SUM = A.summary && A.summary.rows;
    // decision C: an airline ticket under "Produits" leaves the whole invoice to the user's manual handling,
    // whatever the option; the line is never moved, merged or reclassified
    if (S && S.rows.some((r) => r.type === 'ticketProduct')) block('Ticket nécessitant un traitement manuel : un billet figure sous « Produits ». Facture laissée au traitement manuel, hors édition automatique.');
    const sr = (k) => (SUM && SUM[k] ? SUM[k].amount : null);

    // ---- legacy Mode 1: fixed change list, applied by the unchanged engine ----
    if (sel.option === 'mode1') {
      if (sel.consolidateServices || sel.commission || (sel.annex && sel.annex !== 'none')) block('Le Mode 1 ne se combine avec aucune nouvelle option (il reste une option historique séparée).');
      if (S && S.rows.length) block('Le Mode 1 ne traite pas les factures avec services (il les refuse).');
      P.changes.push({ zone: 'summary', what: 'libellés et lignes de paiement selon le Mode 1 historique (liste fixe, moteur inchangé)' });
      P.engine = 'mode1';
      return done(P);
    }

    // ---- new options ----
    P.engine = 'new-options';
    if (sel.commission) block('Affichage de la commission : décision en attente (la déduction des montants billets contredit la règle 2 ; base et source de la commission non confirmées).');
    if (!sel.consolidateServices) block('Aucune nouvelle option sélectionnée.');
    if (!T || !T.rows.length) block('Aucune ligne billet lue.');

    // tickets and refunds: preserved exactly
    if (T) {
      for (const r of T.rows) P.preserved.push({ zone: 'tickets', what: `${r.kind === 'refund' ? 'remboursement' : 'billet'} ${r.ticketNumber || '?'}`, amount: r.amount });
      check('tickets-unchanged', 'Montants des billets et remboursements conservés à l’identique', T.rows.every((r) => r.amount !== null), `${T.rows.length} ligne(s), dont ${T.counts.refunds} remboursement(s)`);
      // rule 3: these need the user's manual review; they do not prove an error, and the refund stays visible as printed
      const refundReview = (t) => (sel.reviewValidated ? P.warnings.push(t + ' Validé par l’utilisateur.') : decide(t + ' Validation manuelle requise.'));
      T.rows.forEach((r) => {
        if (r.kind !== 'refund') return;
        if (r.refundOf === null) refundReview(`Remboursement ${r.ticketNumber || '?'} sans billet d’origine sur cette facture (ce n’est pas une preuve d’erreur : l’original peut être sur une autre facture).`);
        else { const o = T.rows[r.refundOf]; if (o.amount !== null && r.amount !== null && -r.amount > o.amount) refundReview(`Remboursement ${r.ticketNumber} supérieur à son billet d’origine.`); }
      });
    }

    if (sel.consolidateServices) {
      if (!S || !S.rows.length) block('Regroupement des services demandé, mais aucun tableau de services lu.');
      else {
        if (S.computedTotal === null) block('Un montant de service est illisible : regroupement impossible.');
        if (S.rows.some((r) => r.type === 'visa') && !sel.reviewValidated) block('Ligne visa : validation manuelle requise avant toute modification.');
        const lab = (sel.labels && sel.labels.services || '').trim(); const labT = (sel.labels && sel.labels.tickets || '').trim();
        if (!lab) decide('Libellé de la ligne de services regroupés : à choisir (aucun libellé n’est supposé).');
        if (!labT) decide('Libellé de la ligne qui remplace « Billet » : à choisir (aucun libellé n’est supposé).');
        for (const l of [lab, labT]) if (l && FORBIDDEN_LABEL.test(l)) block(`Libellé refusé « ${l} » : pas de « Total H.T », « hors taxes » ni « TVA » dans les nouvelles options.`);
        if (!sel.layoutAfterRemoval) decide('Mise en page après suppression du tableau des services : laisser l’espace vide, ou remonter le récapitulatif ? (non décidé)');
        if (!sel.annex) decide('Annexe du détail des services : aucune, page ajoutée, ou PDF séparé ?');
        else if (sel.annex !== 'none') P.warnings.push('Format de l’annexe pas encore approuvé : le contrôle qualité restera INCOMPLETE pour l’annexe.');

        if (S.rows.some((r) => r.type === 'ticketProduct')) return done(P); // nothing is merged or planned for that line
        const produits = sr('produits');
        check('services-sum', 'Somme des lignes de services = « Produits » imprimé', S.computedTotal !== null && S.computedTotal === produits, `${S.rows.length} ligne(s) : ${fmt(S.computedTotal)} vs ${fmt(produits)}`);
        P.changes.push({ zone: 'services-table', what: 'tableau du détail des services retiré de la page principale', detail: sel.annex === 'page' ? 'détail conservé en page annexe' : sel.annex === 'separate' ? 'détail conservé dans un PDF séparé' : 'détail non conservé' });
        P.changes.push({ zone: 'summary', what: 'ligne de services regroupés', label: lab || null, amount: produits, source: '« Produits » imprimé (aucun montant réparti sur les billets)' });
        if (labT) P.changes.push({ zone: 'summary', what: 'libellé de la ligne « Billet »', label: labT, amount: sr('billet') });
        P.consolidatedServices = { amount: produits, rows: S.rows.length, byType: S.byType };
      }
    }

    // summary lines kept as printed
    if (SUM && SUM.frais) P.preserved.push({ zone: 'summary', what: `« ${SUM.frais.label.replace(/\s*:\s*$/, '')} » (libellé et montant conservés)`, amount: SUM.frais.amount });
    if (SUM && SUM.total) P.preserved.push({ zone: 'summary', what: '« Total à payer » (libellé et montant conservés)', amount: SUM.total.amount });
    if (A.amountInWords) P.preserved.push({ zone: 'words', what: 'montant en lettres (inchangé : le total ne change pas)', amount: A.amountInWords.amount });

    // financial checks of the edited summary (nothing recalculated into the invoice)
    const parts = [sr('billet'), sel.consolidateServices ? sr('produits') : null, sr('frais')].filter((v) => v !== null && v !== undefined);
    const sum = parts.reduce((s, v) => s + v, 0); const total = sr('total');
    check('edited-total', 'Billets + services regroupés + « Frais de chèque » = « Total à payer » (inchangé)', total !== null && sum === total, `${parts.map(fmt).join(' + ')} = ${fmt(sum)} vs ${fmt(total)}`);
    check('tickets-totaux', '« Totaux » des billets = ligne « Billet »', T && T.printedTotal !== null && T.printedTotal === sr('billet'), `${fmt(T && T.printedTotal)} vs ${fmt(sr('billet'))}`);
    if (A.amountInWords && A.amountInWords.amount !== null) check('words', 'Montant en lettres = « Total à payer »', A.amountInWords.amount === total, `${fmt(A.amountInWords.amount)} vs ${fmt(total)}`);
    return done(P);
  }

  function done(P) {
    for (const c of P.checks) if (c.status === 'fail') P.blockers.push(`Contrôle échoué : ${c.label} (${c.detail}).`);
    P.ok = !P.blockers.length && !P.decisionsNeeded.length;
    P.status = P.blockers.length ? 'blocked' : P.decisionsNeeded.length ? 'decisions-needed' : 'ready';
    return P;
  }

  return { buildPlan, VERSION, FORBIDDEN_LABEL };
});
