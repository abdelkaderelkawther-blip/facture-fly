---
name: financial-audit
description: Read-only financial audit of Fly travel-agency invoices, using the values extracted by the fly-invoice-analysis skill. Verifies ticket totals with refunds, services totals (hotels, visas, other), the reconciliation of line items, printed subtotals and the amount payable, payments and remaining balance, and every unexplained difference, in integer cents with line-by-line formulas. Checks commission only when it is explicitly printed and its basis is confirmed. Keeps mathematical findings separate from accounting or tax interpretation, and audits each invoice of a batch independently. Use it when the user asks to audit, reconcile or verify the figures of one or more Fly invoices, or to reconcile an original with its edited version. It never edits invoices or code.
---

# Financial audit (read-only)

This skill checks the arithmetic of Fly invoices. It changes nothing. It applies every confirmed rule in the project's `CLAUDE.md`; where this file and `CLAUDE.md` differ, `CLAUDE.md` wins.

## A. Scope and links to the other skills

| Task | Skill |
|---|---|
| Reading the PDF and extracting values (analyser + independent local reading) | `fly-invoice-analysis` |
| Calculations, reconciliations, classification of differences | **`financial-audit`** (this skill) |
| Validating an edited PDF (structure, text, visual, objects) | `pdf-editing-integrity`, which can use check F12 below for its "Figures" area |

This skill does not re-extract values from the PDF. It audits the values extracted by `fly-invoice-analysis`, each with its source (page, reading). When a value has to be re-read to settle a doubt, use that skill's method.

## B. Hard rules (always)

References in brackets point to `CLAUDE.md` (rule numbers, or section names).

1. **Read-only.** Never edit a PDF, application code, tests, `CLAUDE.md` or another skill.
2. **Integer cents only.** [General principles] No floating-point arithmetic, no rounding, and no tolerance: a difference of 1 cent is a difference.
3. **Printed amounts only.**
   - A missing or unreadable amount is reported as **missing**, never replaced by 0.
   - An empty payment field is reported as empty.
4. **Nothing is invented:** no amount, rate, basis, date or reference.
5. [3] **Refunds and negative amounts** are kept, counted and shown one by one. They are never netted away, removed or redistributed.
6. **"Frais de chèque" is an unidentified financial item.** [8, 9]
   - Its printed amount is included in the arithmetic reconciliation, exactly as printed.
   - Never classify it as VAT, commission, fee or any other accounting category without the user's confirmation.
   - A ratio observed on it (for example an exact 9%) may only appear under "Interpretations (unconfirmed)", and is never used in a calculation.
7. [7] **Commission** is checked only when a line explicitly labelled as commission (or a wording the user has confirmed as equivalent) is printed **and** the user has confirmed its basis. It is never derived from a price difference. Otherwise it is "not verifiable".
8. [15] **No VAT rate or tax treatment** is assumed or applied without explicit confirmation.
9. **Mathematics and interpretation are kept apart.** Only mathematical findings decide the result. Interpretations are listed separately and change nothing.
10. [13] **Each invoice is audited on its own.** Never combine, net or carry totals or balances between invoices. The only cross-invoice check is F13 (a warning only).
11. **Local tools only.** Use tools already installed; never install anything and never create a script. If a check would need a new script, say so; that check stays unperformed until the user approves one (`CLAUDE.md`, "Actions requiring the user's explicit approval").
12. **Privacy.** [Privacy and security]
    - The repository is public: never put invoice content, client names, figures from real invoices, reports or client-specific hashes in it.
    - Reports go only to the conversation, or to the private folder outside the repository through an absolute path.
    - Never send invoice data to an external service unless the user explicitly approves that specific transfer.

## C. Calculation conventions

### C1. Amount parsing and conversion to cents

1. **Establish the invoice's number format first.** Look at all the financial amounts of the invoice together and determine:
   - the **decimal separator**: the separator followed by the decimal digits at the end of the amount;
   - the **thousands separator**: the separator between groups of exactly three digits (space, non-breaking space, comma or point).

   The separators are established only from amounts that are unambiguous on their own, such as an amount containing both separators (`1 234,56`, `1,234.56`, `1.234,56`) or a space-grouped amount ending in a separator and two digits (`1 234,56`). The separators must be used consistently across the invoice.

   Amounts do **not** all need the same number of decimal digits: an invoice may legitimately contain both whole amounts (`1 234`) and decimal amounts (`1 234,50`).
2. **Supported formats**, when the invoice uses them consistently:

   | Printed (invented values) | Thousands | Decimal | Cents |
   |---|---|---|---|
   | `1 234,56` (space or non-breaking space) | space | comma | 123456 |
   | `1,234.56` | comma | point | 123456 |
   | `1.234,56` | point | comma | 123456 |
   | `1234,56` or `1234.56` | none | as established | 123456 |
   | `1 234` or `1234` (whole amount) | space or none | none printed | 123400 |
   | `-1 234,56` (leading minus or Unicode minus sign) | as established | as established | −123456 |

3. **Convert an amount only when it matches the established separators:**
   - thousands groups of exactly three digits, using the established thousands separator;
   - either **no decimal part** (a whole amount, worth `amount × 100` cents), or a decimal part after the established decimal separator, with the number of decimal digits the invoice uses for its decimal amounts (normally two).
   - A whole amount grouped with a comma or a point (`1,234`, `1.234`, `12.345.678`) is converted only when the invoice's established format makes that character its thousands separator and the other character its decimal separator. Otherwise it is Uncertain (item 4).
4. **Uncertain amounts.** The amount is **Uncertain**, and it is **not used in any calculation**, when:
   - the invoice's separators cannot be established with confidence;
   - the amount conflicts with the established separators (for example a comma where the invoice uses points as decimals);
   - a single comma or point could be either a thousands or a decimal separator, and the invoice's established format doesn't settle it (for example `1,234` or `1.234` on an invoice with no unambiguous amount). Never guess which one it is;
   - the decimal part has an unusual number of digits for the invoice (for example one or three digits where the decimal amounts use two);
   - the negative notation is not a leading minus sign (parentheses, trailing minus, colour only).

   Every check that needs an Uncertain amount is **not performed**, and the audit is Incomplete (see "Overall result").
5. **Never normalise silently.** The report always shows the printed text next to its value in cents, and states the format established for the invoice and the evidence for it. An ambiguous amount is never "corrected" to make a check pass.

### C2. Tools and formulas

- **Tools:**
  - Node with integers (or BigInt), and the analyser's own helpers `parseAmount` and `fmtAmount`, called with `node -e` without creating a file. `parseAmount` reads one amount at a time and does not check the invoice-wide format: use its result only for an amount that C1 has already confirmed matches the established format. It accepts only amounts with two decimal digits, so it returns nothing for a valid whole amount such as `1 234`: convert that one with the C1 rule (`amount × 100`), and never read an empty `parseAmount` result as a missing amount;
  - Python `int` (or `fractions.Fraction` for an exact ratio);
  - `bc` for a quick hand check;
  - `jq` to read the analyser's JSON report in the private folder.
- **Formula layout:** every check is written out in full, with printed amounts:
  `a + b + c = computed (printed d) → difference computed − d`.
- **Percentages and ratios** are observations only. An exact integer test may be shown (for example `amount × 100 mod 9 = 0`), but a percentage is never applied to produce an amount.

## D. Catalogue of checks

Each check states its formula, the data it needs, and its result: **pass**, **fail** (with the difference in cents) or **not performed** (with the reason, such as a missing value).

| # | Check | Formula or rule |
|---|---|---|
| F1 | Ticket rows | Σ every ticket row, refunds included = printed "Totaux" |
| F2 | Refunds | Each negative row is listed with its sign and linked to its original ticket by ticket number (see the refund rules below) |
| F3 | Duplicate ticket numbers on the same invoice | The same ticket number on two non-refund rows → Manual review required |
| F4 | Tickets in the summary | Printed "Totaux" = summary "Billet" |
| F5 | Services | Σ service lines per type (hotel, visa, other) and in total = printed "Produits". A service table without "Produits", or the reverse, fails. Nights × unit price is checked only when a unit price is printed; otherwise not performed |
| F6 | Amount payable | Σ summary lines actually printed ("Billet", "Produits", "Frais de chèque"…) = "Total à payer" |
| F7 | Amount in words | Value of the amount in words = "Total à payer". Required only when an amount in words is printed; if none is printed, F7 is not required and doesn't make the audit incomplete |
| F8 | Payments and balance | "Total à payer" − "Total Réglement" = "Reste à payer". A negative balance (overpayment) → Warning. "Mode de paiement" and "Réf. Paiement" are reported as printed, or as empty |
| F9 | Every financial amount accounted for | Every relevant financial amount is counted exactly once in the reconciliation (see "F9 details" below). An amount left over, or counted twice, → Manual review required |
| F10 | Commission | Only with an explicit commission line and a confirmed basis: the line and its basis are reconciled arithmetically. With no explicit commission line: "No explicit commission line: nothing to verify" (not required). With an explicit line but no confirmed basis: not performed, and the audit is INCOMPLETE |
| F11 | "Frais de chèque" | Its printed amount is included in F6. Its nature stays unidentified (rule B6) |
| F12 | Original vs edited version | Every original amount is accounted for in the edited version (moved, consolidated or unchanged), with each change explained by an approved rule and its formula. "Total à payer" and the amount in words are unchanged unless an approved rule says otherwise. Refund rows are still present and linked |
| F13 | Batch: same ticket number on different invoices | → **Warning only**, giving the invoice numbers. It does not prove double billing; never conclude that without further evidence. No amounts are combined |

### F9 details: every financial amount accounted for
- **In scope:** the financial amounts that take part in the reconciliation: ticket row amounts (refunds included), the printed "Totaux", service line amounts, every summary amount ("Billet", "Produits", "Frais de chèque", "Total à payer", "Total Réglement", "Reste à payer"), the amount in words, and any other printed amount in a financial position (an amount column or the summary block).
- **Not financial amounts, never counted:** ticket numbers, invoice numbers and references, dates, booking or PNR references, payment references ("Réf. Paiement"), NIF or other identifiers, page numbers, numbers of nights, passenger or room counts, and phone numbers. They are reported where relevant, but never added to a sum.
- **Each amount at exactly one level.** Detail rows and the totals that summarise them are two levels of the same money, never added together:
  - ticket rows → "Totaux" → "Billet": the rows are reconciled to "Totaux", "Totaux" to "Billet", and only "Billet" enters the "Total à payer" sum;
  - service lines → "Produits": the lines are reconciled to "Produits", and only "Produits" enters the "Total à payer" sum;
  - "Total à payer" and the amount in words are the same amount, compared, never added;
  - "Total Réglement" and "Reste à payer" are reconciled against "Total à payer" (F8), never added to it.
- **Left over:** a financial amount that fits none of these places → Manual review required.
- **Counted twice:** the same money appearing at two places of the same level (for example an airline ticket listed both as a ticket row and as a service line) → Manual review required, with both places quoted. Only identical source and meaning count as double: two rows with equal amounts are not a duplicate in themselves.

### Refund rules (F2)
- **A refund larger than its original ticket amount** (in absolute value) → **Manual review required**, with both amounts and the difference shown.
- **A refund with no original ticket on the same invoice** → **Manual review required**, stating explicitly: "This does not prove an error: the original ticket may be on another invoice."
- A refund linked to its original and not larger than it → Detected fact.

## E. Classifying differences

For every difference, record:
- the amount in cents and its sign;
- the check that found it (F1…F13);
- its type: **missing value**, **unreadable value**, **arithmetic mismatch**, **duplicate**, **unexplained amount**, or **ambiguous format**.

Neutral mathematical observations may be added, for example "the difference equals the amount of service line 2". They describe; they never conclude about a cause.

## F. Finding categories

Every finding goes into exactly one category, the same as in `fly-invoice-analysis`:
- **Detected fact:** printed, read unambiguously, and the arithmetic holds.
- **Warning:** consistent but worth verifying, such as an overpayment or a ticket number that also appears on another invoice of the batch.
- **Uncertain:** read, but its value or meaning isn't certain, such as an ambiguous amount format, or the nature of "Frais de chèque".
- **Manual review required**, always of one of two kinds:
  - **Confirmed failure:** an arithmetic mismatch (F1, F4, F5, F6, F7, F8), or an amount counted twice (F9).
  - **Decision needed:** a refund without its original on the same invoice, a refund larger than its original (F2), a duplicate ticket number on the same invoice (F3), an unexplained leftover amount (F9), or a missing value needed by a check.

  Every manual-review finding states its kind.

## F bis. Overall result

**Required checks** for an invoice:
- when the invoice has a ticket table: F1, F3 and F4;
- always: F6 and F9;
- F11 when "Frais de chèque" is printed;
- F2 when the invoice has a refund row; F5 when it has a service table or a "Produits" line; F7 when an amount in words is printed; F8 when "Total Réglement" or "Reste à payer" is printed;
- F10 when an explicit commission line is printed;
- F12 when an edited version is audited against its original.

Not required: F13 (batch warning only), and the nights × unit-price sub-check of F5 when no unit price is printed.

**The result is decided in this order:**

| Result | When |
|---|---|
| **NOT PASSED: confirmed failures** | At least one required check **fails**, that is, at least one manual-review finding is a **confirmed failure** (section F). If some required checks were also not performed, they are listed too: "NOT PASSED, and also incomplete (F…, F… not performed)" |
| **INCOMPLETE** | No confirmed failure, but at least one manual-review finding is a **decision needed** (until the user decides), or at least one required check could **not be performed** (missing, unreadable or Uncertain amount, or a commission basis not confirmed) |
| **PASSED: all required checks** | Every required check was performed and passed, and there is no manual-review finding |

Rules:
- An invoice is **never** reported as having passed when a required check failed, a finding requires manual review of either kind, or a required check was not performed.
- A decision-needed item closed by the user's recorded decision is quoted with that decision and no longer keeps the result INCOMPLETE.
- **Warnings** do not change the result, but a PASSED result with warnings is written "PASSED, with N warnings", and the warnings are listed.
- **Uncertain findings about meaning** (for example the nature of "Frais de chèque") do not change the result. **Uncertain amounts** do, through the checks they block (INCOMPLETE).
- **Interpretations (unconfirmed)** never change the result.
- The report always separates arithmetic failures, manual-review findings, checks not performed, warnings and interpretations, so a reader can't mistake one for another.
- For a batch, each invoice has its own result. There is no combined "batch passed".

## G. Two separate layers

1. **Mathematical findings:** checks F1–F13 and the categories above. They alone decide the result.
2. **Interpretations (unconfirmed, for the accountant):** for example an exact ratio observed on "Frais de chèque", or wording that might suggest a commission. Each one is marked "not confirmed". They never change a result, an amount or a category.

## H. Workflow

1. **Inputs:** take the values extracted by `fly-invoice-analysis` for one invoice, with their source. Note any value that is missing, uncertain, or disputed between the two readings.
2. **Conversion:** convert each printed amount to cents and check its format (section C).
3. **Checks:** run F1–F11, then F12 if an edited version is provided. Run F13 only for a batch.
4. **Classification and result:** classify every difference (section E) and every finding (section F), then decide the overall result (section F bis).
5. **Interpretations:** list them in their own section, marked "not confirmed".
6. **Report:** write it in the format below, in the conversation or the private folder. Then stop: an audit never leads to an edit without the user's explicit approval.

## I. Batches

- Audit each file separately, identified by its file name and invoice number. Its checksum, if recorded, stays in the private folder.
- Never reuse a value from one invoice in another.
- The batch summary shows counts and results only. It never adds up totals, balances or amounts across invoices.
- F13 is the only check that compares invoices, and it gives the invoice numbers only.

## J. Report format

```markdown
# Financial audit: <file name>
**Result:** PASSED: all required checks [with N warnings] | NOT PASSED: confirmed failures [and also incomplete: F…] | INCOMPLETE: F… not performed
**Inputs:** values from fly-invoice-analysis (<readings used>)
**Number format established:** thousands <separator>, decimal <separator> (evidence: <amounts>)

## 0. Result breakdown
| Confirmed failures | Decisions needed | Required checks not performed | Warnings | Uncertain | Interpretations |

## 1. Checks
| # | Check | Formula with printed amounts | Result | Difference (cents) |
| F1 | Ticket rows | a + b + … = x (printed y) | pass/fail/not performed | |
… F2 to F12 as applicable

## 2. Refunds
| Row | Ticket no. | Amount | Original row | Original amount | Finding |

## 3. Payments and balance
Total à payer, Total Réglement, Reste à payer, Mode de paiement, Réf. Paiement (as printed, or empty)

## 4. Findings
### Detected facts
### Warnings
### Uncertain
### Manual review required

## 5. Interpretations (not confirmed, for the accountant)
## 6. Questions for the user
```

For a batch, add:

```markdown
# Batch summary (no amounts combined)
| File | Invoice no. | Result (per invoice) | Confirmed failures | Decisions needed | Not performed | Warnings | Uncertain |
## Ticket numbers on more than one invoice (F13, warning only)
| Ticket no. | Invoices | Note: does not prove double billing |
```

## K. Examples (invented values)

- Detected fact: "F1: 10,000.00 + 25,000.00 + (−5,000.00) = 30,000.00 (printed 30,000.00) → difference 0."
- Manual review required (confirmed failure): "F6: 30,000.00 + 900.00 = 30,900.00 (printed 31,900.00) → difference −100,000 cents. The difference equals no printed line."
- Manual review required (decision needed): "F2: the refund on row 4 (−5,000.00) has no original ticket on this invoice. This does not prove an error: the original ticket may be on another invoice."
- Warning: "F13: ticket 000-0000000001 appears on invoices A-001 and A-002. This does not prove double billing."
- Uncertain: "'Frais de chèque' 900.00 is included in F6; its accounting nature is not identified."
- Interpretation (not confirmed): "900.00 is exactly 9% of 10,000.00. This is an observation only, not used anywhere."
