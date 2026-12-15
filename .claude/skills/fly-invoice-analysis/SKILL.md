---
name: fly-invoice-analysis
description: Read-only analysis of invoices exported by the Fly travel-agency software (PDF). Covers ticket rows, refunds, hotels, visas, other services, the financial summary, the amount in words and consistency checks, and produces a structured report that separates detected facts, warnings, uncertain information and manual-review items. Uses the project analyser and independent local PDF inspection to cross-check each other. Use it when the user asks to analyse, check, review or verify a Fly invoice, or a batch of them, before any editing. Never use it to edit an invoice.
---

# Fly invoice analysis (read-only)

This skill analyses Fly invoices without changing anything. It applies every confirmed rule in the project's `CLAUDE.md`; where this file and `CLAUDE.md` differ, `CLAUDE.md` wins.

## Hard rules (always)

References in brackets point to `CLAUDE.md` (rule numbers, or section names).

1. **Read-only.** [General principles]
   - Never modify, save, annotate, rename or regenerate a PDF.
   - Never create or change application files (`engine.js`, `index.html`, `analyzer.js`, tests).
   - Write analysis output and any temporary extraction only to a private folder **outside the repository**.
2. **No invention.** [6]
   - Report only what is printed.
   - A field that is missing or unreadable is reported as missing. Never fill it in: passenger names, airline codes, routes, dates and amounts are never guessed.
3. **No accounting assumption.** [7, 8, 9, 11, 15]
   - "Frais de chèque" is an **unidentified financial item**. Never present it as VAT, a fee or a commission. A 9% coincidence may be mentioned as an observation only.
   - Commission is reported only when a line **explicitly** labelled as commission (or a wording the user has confirmed as equivalent) is printed. Never infer it from price differences.
   - Never call an amount that includes airline taxes "H.T".
4. **Refunds** (negative rows) are facts. [3] Report each one, keep it visible, and link it to its original ticket when the same ticket number appears; otherwise say it has no original on this invoice.
5. **Services** [4] (hotel, visa, other) are reported line by line and as one total. Never assign them to individual tickets.
6. **Dates:** [10]
   - A date after the invoice date is a **warning to verify**, never an error.
   - Say which kind of date it is when the document shows it (invoice date, ticket issue date, travel or service date). Otherwise say the kind is unknown.
7. **Visa lines:** [16] medium confidence at most, and always listed under manual review, until a real visa sample has been validated.
8. **Privacy:** [Privacy and security]
   - The repository is public. Never put invoice content, client names, report files or client-specific hashes in it.
   - Never send invoice content to an external service: no web search, no publishing (artifacts), no cloud drive, no online PDF or OCR service and no external API, unless the user explicitly approves that specific transfer.
   - Show results only in the conversation or in the private folder.
9. **Ambiguity means manual review.** [General principles] When the structure or an amount is ambiguous, say so and stop short of a conclusion.
10. **Two independent readings.** [confirmed in this skill] `analyzer.js` is one source, not the only one. Every analysis also reads the PDF independently with local tools (Step 4), and the two readings are compared. All processing stays on the local machine.
11. **Multi-page invoices** [confirmed in this skill] are classified **Manual review required**, never as an error and never as "Not supported" for that reason alone, until multi-page support has been validated. Every page is still read and reported.

## Local tools for independent inspection

Use only tools already installed locally. Never install a new tool or library without the user's approval, and never use a network service.

| Tool | Use |
|---|---|
| `pdfinfo` | Page count, page size, producer, encryption |
| `pdftotext -layout` | Text in reading layout, page by page (`-f N -l N`) |
| `pdftotext -bbox-layout` | Text with coordinates, to check which column a value belongs to |
| `pdftoppm -r 100 -png` | Page images for visual checking only; written to the private folder, never shared |
| Python `pdfplumber` | Words with positions, table cells, line and rectangle geometry |
| Python `pypdf` | Page count, metadata, raw text per page |
| PDF.js (`pdf.min.mjs` in the repository, run with Node) | Text items with positions, the same reader the application uses |

Practical rules:
- Open files read-only. Never pass an output path that points to an original PDF.
- Do not save scripts. Use one-off inline commands (`python3 -I -c`, `node -e`), with invoice paths as arguments. Write any output with an absolute path into the private folder outside the repository. If a reusable script would help, propose it and wait for approval (`CLAUDE.md`, "Actions requiring the user's explicit approval").
- Keep inline commands generic (labels, positions, layout rules). Never hard-code a client name, an invoice number or an amount from a real invoice.
- An independent reading is an aid to verification, not a replacement editor: it never produces a modified PDF.

## Workflow

### Step 1: Check the setup
- Analyse only the invoices the user named for this task (`CLAUDE.md`, "Actions requiring the user's explicit approval").
- Confirm the invoice files are in a private folder outside the repository (for example `<private>/originals/`).
- If a file is inside the repository, stop and ask the user to move it.
- Never copy invoices into the repository.

### Step 2: Identify the document
```bash
pdfinfo <private>/originals/<file>.pdf
```
- Record the page count, producer and encryption state.
- If the file has **more than one page**: the status is at least **Manual review required** (hard rule 11). Continue the analysis on every page; do not stop and do not report "Not supported" because of the page count.
- If the file is encrypted or unreadable: status **Not supported**; report the reason and stop.

### Step 3: Run the project's read-only analyser
From the repository root:

```bash
node tools/analyze-report.js --out /absolute/path/to/private/reports/analysis /absolute/path/to/private/originals/<file>.pdf
```

- Always give absolute paths into the private folder.
- This writes `<file>.analysis.md` and `<file>.analysis.json` to the private folder.
- The tool refuses to write inside the repository.
- If the tool is unavailable or fails, say so in the report and continue with Step 4 alone. The report must then state "Analyser not used: independent reading only", and its overall confidence can't be higher than medium.
- If the analyser marks a multi-page invoice as unsupported because the tables or summary continue on another page, report it as **Manual review required** (hard rule 11), with the analyser's message quoted.

### Step 4: Read the PDF independently
Read every page with the local tools above, starting with:

```bash
pdftotext -layout <private>/originals/<file>.pdf -
```

Extract independently, page by page:
- the invoice number and date, and the page counter;
- every ticket row and refund;
- every service line (hotel, visa, other);
- the summary labels and amounts, exactly as printed;
- the amount in words.

When the layout text is ambiguous (merged columns, wrapped lines), check positions with `pdftotext -bbox-layout`, `pdfplumber` or PDF.js before concluding.

### Step 5: Compare the two readings
- Compare every value from Step 3 with Step 4.
- Agreement on a value: it may be a detected fact.
- Disagreement: the value goes to **Manual review required**, with both readings quoted. Never pick one silently.
- A value found by only one reading: **Uncertain**, with the reason.

### Step 6: Preliminary figure checks
These checks are preliminary. The final arithmetic, the amount-format rules and the refund rules belong to `financial-audit`; when the two differ, `financial-audit` decides. The structural checks here (page counter, nights against stay dates) stay with this skill.

Checks use integer cents and the printed amounts only, and never recalculate anything into the invoice:
- Σ ticket rows (refunds included) = printed "Totaux";
- "Totaux" = summary "Billet";
- Σ service lines = "Produits" (and a service table without a "Produits" row, or the reverse, fails);
- "Billet" + "Produits" + "Frais de chèque" = "Total à payer", using only the rows that exist;
- "Total à payer" − "Total Réglement" = "Reste à payer";
- the amount in words = "Total à payer";
- any printed amount not explained by a table or the summary goes to manual review;
- hotel nights against the stay dates;
- the page counter ("Page x / y") against the real number of pages.

For a multi-page invoice, sum the rows across all pages, and report any subtotal or "report" (carried-forward) line as printed, under manual review.

### Step 7: Classify every finding into exactly one category
- **Detected fact:** printed, read unambiguously, and the two readings agree.
- **Warning:** consistent but worth verifying, such as a future date or a guest without a ticket on the invoice.
- **Uncertain:** read, but its meaning or classification isn't certain, or only one reading found it. Examples: visa details, the kind of date, the client name, the nature of "Frais de chèque".
- **Manual review required:** a failed check, a disagreement between the readings, an unreadable or unexplained amount, an unknown service type, an unknown layout, a multi-page invoice (until multi-page support is validated), or an already-edited invoice.

### Step 8: Write the report
Use the format below. Then stop: analysis never leads to editing without the user's explicit approval.

When `invoice-quality-control` reads an edited invoice, it uses Step 4 (independent reading) only. The "already edited" classification then has no effect on quality control.

## Report format

```markdown
# Invoice analysis: <file name>
**Status:** Ready (suggestion to confirm) | Manual review required | Not supported
**Overall confidence:** high | medium | low
**Readings used:** analyser <version> + independent local reading (<tools>) | independent reading only (analyser not used: <reason>)

## 1. Invoice details
| Item | Detected value | Confidence |
| Source | Original Fly export / already edited / unknown | |
| Language, layout | | |
| Pages | N (multi-page: manual review until validated) | |
| Invoice number and date | | |
| Client | | |
| Payment method | (empty if printed empty) | |

## 2. Tickets: N tickets, M refunds
| # | Page | Date (kind if known) | Airline | Ticket no. | Passenger | Route | Amount | Note |
Total of the rows, compared with the printed "Totaux".
Refunds: each one linked to its original ticket, or "no original on this invoice".

## 3. Services: hotels, visas, other
| # | Page | Line date | Type | Beneficiary | Details | Amount | Confidence | Note |
Total of the lines, compared with the printed "Produits". Shown per type.

## 4. Financial summary
| Printed label (exactly as printed) | Printed amount |
Amount in words, and its value.

## 5. Consistency checks
| Result | Check | Calculation |

## 6. Cross-check of the two readings
| Value | Analyser | Independent reading | Result |
"All values agree" | each disagreement, quoted from both readings.

## 7. Findings
### Detected facts
### Warnings (to verify, not errors)
### Uncertain information
### Manual review required

## 8. Commission
"No explicit commission line: nothing deduced" | the explicit line, quoted as printed.

## 9. Suggested approach (suggestion only, needs the user's approval)
- Legacy Mode 1 (unchanged): applicable or not, and why.
- New options to consider (consolidate services, annex): listed as suggestions.
  Labels for new options are not decided: never propose "Total H.T", and keep "Frais de chèque" as printed.
```

"Not supported" is reserved for files that can't be analysed at all (unreadable or encrypted PDF, not a Fly invoice). A page count above one is never, by itself, a reason for it.

## Example of the classification (invented values)
- Detected fact: "Row 3: ticket 000-0000000003, 12,500.00 (analyser and pdftotext agree)."
- Warning: "Row 3 is dated 05/12/2026, after the invoice date of 01/12/2026. The kind of date is unknown: verify."
- Uncertain: "'Frais de chèque' 900.00: its nature isn't stated on the document."
- Manual review: "The sum of the ticket rows (75,000.00) differs from the printed 'Totaux' (76,000.00)."
- Manual review: "The invoice has 2 pages. Multi-page support isn't validated yet; both pages were read and are reported above."
- Manual review: "Row 5 amount: analyser 8,200.00, pdftotext 82,000.00. The two readings disagree."
