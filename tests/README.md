# Phase 0: Mode 1 reference tests

These tests freeze the current behaviour of the standard edit (Mode 1) and fail on any change,
down to a single byte of the output PDF. They never modify the application (`engine.js`,
`index.html` and the libraries are only read) and never modify the source invoices.

## Privacy: test data stays outside this repository

This repository is public. Invoice PDFs, the golden reference (`mode1.golden.json`, which
contains data derived from the invoices) and the reports or screenshots are kept in a
**private folder outside the repository**. The scripts refuse to run if that folder is inside
the repository, and `.gitignore` blocks `*.pdf`, `*.zip` and `*.golden.json`.

Private folder layout:

```
<private>/
  originals/          original Fly exports, never modified
  references/         optional: production outputs or manual models
  manifest.json       optional: pairs an original with its reference
  mode1.golden.json   written by "record"
  reports/            written by "check" and the interface test
```

`manifest.json` example (`referenceKind` = `production-mode1-output` enables the production cross-check):

```json
{ "pairs": [ { "id": "A", "original": "originals/A.pdf", "reference": "references/A-production.pdf", "referenceKind": "production-mode1-output" } ] }
```

## Commands

Requirements: Node 18+. The interface test also needs Playwright with Chromium.

```bash
node tests/mode1-reference.js record --private /path/to/private   # once, from the stable version
```

```bash
node tests/mode1-reference.js check --private /path/to/private    # at every step
```

```bash
node tests/ui-smoke.js --private /path/to/private                 # real interface in Chromium
```

`record` only runs when `engine.js` and `index.html` match the tag `backup/stable-v1.0.0`. It refuses
to overwrite an existing reference unless given `--force`, which needs explicit approval.

## What is checked

1. The application files are unchanged since the reference (SHA-256).
2. For each original:
   - it is the same invoice as recorded;
   - two runs give identical results;
   - same outcome (edited or refused), and for a refusal the same message;
   - for an edited invoice: output byte-identical, engine self-verification passed, same amounts, labels and removed elements.
3. **Variable export fields:**
   - Fly writes a new creation date and file ID each time an invoice is exported. They are ignored by the *normalised fingerprint*: every PDF object, streams decoded, except Info `/CreationDate`, `/ModDate` and the trailer `/ID`.
   - A simulated re-export (new date and ID) must not fail the test.
   - A one-digit change in the page content must be detected.
4. **Production cross-check:** the engine's output equals the production output, ignoring date and ID.
5. The originals and references are byte-identical before and after the run.
6. **Interface test:**
   - batch import of all originals, then « Appliquer les modifications »;
   - statuses and messages as recorded;
   - the pixel check passes;
   - download and ZIP contain exactly the reference bytes;
   - the preview renders;
   - no page errors;
   - mobile layout works.

Exit code 0 means everything passed. Any other value means at least one difference: do not continue until it is explained.

# Phase 1: read-only analysis tests

`analyzer.js` reads an invoice and describes it:
- language and layout;
- ticket rows and refunds;
- hotel, visa and other services;
- summary labels and amounts, and the amount in words;
- explicit commission lines only.

Each finding has a confidence level, and every inconsistency becomes a warning or a manual-review flag.
It never writes or regenerates a PDF.

```bash
node tests/analysis.test.js --private /path/to/private      # analyser tests
```

```bash
node tests/run-all.js --private /path/to/private            # whole suite; fails if Phase 0 is not 55/55
```

```bash
node tools/analyze-report.js --out /path/outside/repo invoice.pdf ...   # readable analysis sheets
```

The analysis tests include:
- **Read-only guard:** the analyser contains no PDF-writing call, and its inputs are unchanged.
- **Helper unit tests:** amounts, the amount in words, dates, traveler names.
- **Synthetic invoices:** built from scratch with fake data (`tests/lib/synthetic.js`). Each has a deliberate defect, such as a wrong sum, an unknown service, an explicit commission, a duplicate label or a page-count mismatch, and must be flagged rather than guessed.
- **With `--private`:** each original is compared with facts read by hand (`<private>/analysis.expected.json`, kept private). Each already-edited reference must be refused.

# Phase 2: edit plan tests

`editplan.js` turns an analysis and the user's selection for one invoice into an edit plan. It never
reads or writes a PDF. `tests/editplan.test.js` checks, on invented invoices and (with `--private`) on
the originals, that:
- Mode 1 stays a separate option and is refused for invoices with services or with a new option;
- ticket and refund amounts are preserved exactly, and no service amount goes to a ticket;
- the consolidated services row equals the printed "Produits";
- "Frais de chèque", "Total à payer" and the amount in words are preserved;
- "Total H.T", "hors taxes" and "TVA" labels are refused in new options;
- labels, layout, annex, visa lines, refunds needing review and commission block the plan or ask
  for a decision instead of being guessed.

```bash
node tests/editplan.test.js --private /path/to/private
```

# Phase 2: dashboard test

`tests/dashboard-smoke.js` opens the real `app.html` in Chromium (Playwright). With invented invoices it
checks that each invoice is analysed on its own and keeps its own option, that the counters and badges
follow the edit plans, that a "Total H.T" label is refused, that the commission option stays pending,
that the interface follows the invoice language while a manual FR / EN / AR choice wins (Arabic is
right-to-left), that the invoice content is not translated, the mobile layout, and that there is no page
error or Content-Security-Policy violation. With `--private`, every original is imported at once and
Mode 1 is applied where its plan is ready: the single download and the ZIP must be byte-identical to
the Phase 0 reference (`mode1.golden.json`). A screenshot goes to `<private>/reports/`.

Batch 3b adds, with invented invoices: a blocked invoice explains why automatic editing is unavailable
and opens manual editing ("Traiter manuellement"); manual changes are added, refused when ambiguous,
withdrawn and edited again with their history kept; an Arabic value is a safety refusal; a business finding
needs a reason to become a user-approved deviation; Draft → Preview → Approved; Final is not offered for
manual changes until the PDF writer exists (batch 3c); the change record downloads as JSON; each invoice
keeps its own session; no browser storage is used; the mobile Changes tab does not overflow. With
`--private`, Mode 1 downloads are locked at Preview and Approved, enabled at Final, and the bytes are
unchanged by the approval steps and equal to the Phase 0 reference; a blocked original opens for manual editing.

```bash
node tests/dashboard-smoke.js --private /path/to/private
```

# Phase 2: read-only verifier tests (batch 3c, step 1)

`verify.js` compares an edited PDF with its original and returns PASS, FAIL or NOT VERIFIED; only PASS may
let an invoice edited with the new options reach Final. It reads with pdf.js only, never loads pdf-lib,
writes nothing, uses no network or storage, checks the original's SHA-256 before and after, and computes the
permitted areas itself (a larger area declared by the writer is a FAIL). Its thresholds are fixed and pinned
by the tests; a check whose threshold is not calibrated on real data (new-text placement, glyphs, leftover
ink, annex format) can FAIL but never PASS.

`tests/verify.test.js` runs the verifier in Chromium on **invented PDFs built in memory** (nothing written to
disk; every request outside the test page is refused and counted):
- A: safety and independence (no pdf-lib, no network, storage or write function, thresholds pinned, fingerprint);
- B: readings: pdf.js against the engine's own parser, and against poppler (`pdftotext -bbox-layout`, tests
  only, never at runtime): start and end within 0.01 pt, vertical offset constant per font and size; a font
  and size seen once stays NOT VERIFIED; readers disagreeing or text grouped differently → NOT VERIFIED;
- C: detection sensitivity (0.02 pt moves, one pixel, one digit, alignment 0.6 / 0.4 pt, baseline);
- D: cells only from clipping rectangles or drawn borders; none, ambiguous or crossing (like 0520's heading)
  → NOT VERIFIED; a cell holding other information → FAIL;
- the 1.5 pt margin (decision b): a separate mark → FAIL; a pixel on another element's ink → NOT VERIFIED;
  any vector shape touching the margin → FAIL; shape check unavailable → NOT VERIFIED;
- E: edits that must FAIL (refund row deleted, white box, white or invisible text, border deleted or thickened,
  font or size changed, overflow, missing character, one centime, unapproved text, page added or resized, Arabic);
- F: NOT VERIFIED (correct edit today, rendering unavailable, multi-page, scanned, format not established);
- G: annex content (missing line or wrong total → FAIL; complete → NOT VERIFIED, format not approved);
- H: metadata-only differences → PASS, listed as technical;
- U: an approved change that cannot be located (cell missing, crossed or ambiguous; unknown element) makes only its
  own suspect region NOT VERIFIED: the element as identified on the original (its text box, with its crossed cell or
  the overlap of its candidate clips), plus the 1.5 pt margin for borders and pixels. An element that is not
  identified has no region. A text difference elsewhere carrying the element's original or approved value is
  reported on its own, with its text, page and position, as "attributed by value only" (it may belong to another
  element with the same value), and stays NOT VERIFIED. The margin rules of located areas apply before any
  suspect region: a separate mark there stays FAIL, an unclassifiable pixel stays NOT VERIFIED. Unrelated differences (a digit, a border, another amount) stay FAIL; hidden
  text, white boxes, page structure, Arabic and a fingerprint mismatch stay FAIL even inside the region; an
  unknown element has no region, so only texts carrying its value are downgraded. SHA-256 unavailable (a page
  without a secure context) → NOT VERIFIED;
- T: ticket rows: a row is identified only by its ticket number, date and amount together; candidates confirmed by
  their cells and candidates found on a shared baseline are counted together and exactly one must remain (identical
  rows, or an identical row whose number cell is crossed → NOT VERIFIED, no area); a refund row sharing its number
  with the original ticket, and rows with the same date and amount but different numbers, are told apart; a row
  found on its baseline only needs its date and amount exactly once on that line, and never gets a permitted area,
  even when the edited field's own cell is valid;
- R: reporting only (verifier 0.2.0): each approved change has an identification (`located`, `baseline-only`,
  `not-unique`, `baseline-ambiguous`, `suspect-region`, `not-identified`…) and says whether an area was authorised;
  identification and integrity statuses are reported separately; every unexplained text is listed with its page and
  position (a text on the baseline of a row identified for reporting only, such as the TRP code, is linked to it and
  stays FAIL); unexplained pixels get a box in points (diagnostic only); `finalBlockedBy` and a summary sentence say
  why Final is blocked. A consistency test checks, on every report of the run, that these fields agree with the
  checks and that `result` and `allowsFinal` are still derived from the checks alone;
- I: real originals: skipped unless `--verify-private` is given, which needs the user's separate approval
  (`run-all.js` never passes it). `--private` is accepted, but no private file is read.

```bash
node tests/verify.test.js
```

# Phase 2: change model tests (batch 3a)

`changes.js` holds, for one invoice, the list of changes to apply to the original: proposals from a ready
edit plan and changes typed by the user. It never reads or writes a PDF and stores nothing.
`tests/changes.test.js` checks, on invented invoices and (with `--private`) on the originals:
- typed amounts in centimes, following the invoice's own number format; ambiguous input is refused;
- the recognised elements (ticket rows, amounts, passengers, destinations, services, summary, amount in words);
- proposals only from a ready plan, never for Mode 1 or a blocked invoice, each accepted or rejected by the user;
- manual editing stays available on an invoice whose automatic processing is blocked;
- a change edited again keeps every earlier version ("replaced", linked to its successor) with its original value;
- safety refusals that can never be overridden (unknown element, wrong operation, invalid value, Arabic text,
  conflicting changes, change inside a removed row, unreadable invoice);
- business and financial findings that a user change may override only with a reason, kept as
  user-approved deviations, and invalidated when the values change;
- the amount in words typed by the user and checked, never generated;
- the Draft → Preview → Approved → Final states, back to Draft after any change;
- the exported record (element, original, new value, source, reason, status, time, deviations).

```bash
node tests/changes.test.js --private /path/to/private
```
