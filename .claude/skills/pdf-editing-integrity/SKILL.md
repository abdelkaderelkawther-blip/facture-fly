---
name: pdf-editing-integrity
description: Protects the original invoice and verifies every edited Fly invoice PDF. Covers the edit plan (only explicitly selected zones may change), safe editing techniques, and six validation areas (original unchanged, structure, text, figures, visual, internal objects and metadata), with a PASS / FAIL / NOT VERIFIED report. Also runs read-only regression checks on legacy Mode 1 output without changing Mode 1. Use it before, while designing or reviewing, and after any change to an invoice PDF or to code that edits PDFs. It never edits a PDF itself.
---

# PDF editing integrity

This skill guards edits to Fly invoices. It does not edit anything itself: editing stays in the application code, and changes to that code need the user's approval. It applies every confirmed rule in the project's `CLAUDE.md`; where this file and `CLAUDE.md` differ, `CLAUDE.md` wins. Its results (PASS, FAIL, NOT VERIFIED) are turned into final statuses by `invoice-quality-control` section H.

Use it at three moments:
1. **Before an edit:** protect the original and write the edit plan.
2. **While designing or reviewing code that edits PDFs:** check that the technique preserves the original.
3. **After an edit:** validate the result in the six areas below and write the report.

## Hard rules (always)

References in brackets point to `CLAUDE.md` (rule numbers, or section names).

1. **The original is never touched.** [General principles]
   - Record its SHA-256 before any work, and check it again at the end.
   - Work only on private copies: in memory, or in a private folder **outside the repository**.
   - No output path may point to an original file, and no output, image or report goes into the repository.
2. **An edit plan comes first.** Before an edit, list every intended change:
   - the zone: page, area (coordinates), and the drawing instructions or objects affected;
   - the printed value before, and the value after;
   - the confirmed rule or user approval that allows it.

   Anything not in the plan must stay identical in content, figures, layout and appearance.
3. **Only approved operations.** [9, 11, 14]
   - A new editing option (consolidated services, annex, commission line…) is used only once the user has approved its rules and wording.
   - Never invent a label that is still awaiting confirmation.
   - Never use "Total H.T" when the amount includes airline taxes.
   - Keep "Frais de chèque" with its original label and amount until its accounting nature is confirmed.
4. **Editing technique** (for the code that edits):
   - change only the targeted drawing instructions or objects;
   - reuse the invoice's own fonts;
   - never rasterise, flatten or redraw a whole page;
   - selectable text must remain selectable.
5. **Amounts:** [2, 3, 6]
   - integer cents;
   - copied from the printed value, or calculated only with a formula the user approved, shown line by line in the report;
   - refund rows stay visible, negative, and linked to their original ticket;
   - nothing is invented: no passenger names, airline codes, routes, dates or amounts.
6. **Mode 1 is legacy and frozen.** [1, 14]
   - `engine.js`, `index.html`, Mode 1's labels, calculations and behaviour are never changed by this skill.
   - How Mode 1 is protected (file identity, regression evidence, tests) is defined once, in `invoice-quality-control` sections D2 and D3, under `CLAUDE.md` rule 1.
   - Mode 1 is covered by **read-only regression checks** only (see "Mode 1 regression checks").
   - Mode 1's own labels ("Total H.T", "TVA sur frais 9%") are its confirmed legacy behaviour: report them as such, never as a rule violation, and never "correct" them.
7. **Zero unexplained differences** outside approved edit zones is the target.
   - Renderer limits and anti-aliasing are documented when they occur, with their location and size.
   - Never loosen a threshold, widen a zone or add a tolerance automatically to obtain PASS. Any tolerance needs the user's explicit approval and is written in the report.
8. **Three results only, and PASS is earned:** [General principles]
   - **PASS:** every required check was performed and passed.
   - **FAIL:** at least one check found an unexplained or unapproved change.
   - **NOT VERIFIED:** at least one required check could not be performed (tool missing, file unreadable, check not run). Never report PASS when a required check was skipped.
   - A FAIL means no edited file is delivered as final; the original is left as it was and the reason is explained.
9. **Local tools only.** [Actions requiring the user's explicit approval]
   - Use only tools already installed. Never install a tool or library (for example qpdf, PyMuPDF or Ghostscript) without the user's approval.
   - Do not create scripts. Run existing commands directly in the shell. If a check genuinely needs a new script, propose it separately and wait for approval; until then that check is NOT VERIFIED.
10. **Privacy.** [Privacy and security]
    - The repository is public: never put invoice content, client names, renders, difference images, reports or client-specific hashes in it.
    - Never send invoice content to an external service (no upload, no web service, no publishing or artifacts, no cloud drive) unless the user explicitly approves that specific transfer.

## Available local tools

| Tool | Used for |
|---|---|
| `sha256sum` | Original unchanged |
| `pdfinfo`, `pdffonts`, `pdfimages -list` | Page count and size, fonts, images, producer, encryption |
| pdf-lib (`pdf-lib.min.js`), PDF.js (`pdf.min.mjs`), Poppler | Three independent readers: each must open the file without error |
| `pdftotext -layout`, `pdftotext -bbox-layout`, PDF.js text items, `pdfplumber` | Text with positions, page by page |
| `pdftoppm -r <dpi> -png` | Rendering both files with the same renderer and resolution |
| ImageMagick `compare -metric AE`, Pillow + numpy | Pixel differences, with edit zones masked |
| `tests/lib/common.js`: `fingerprint`, `appFileHashes` | Normalised object fingerprint (ignores Fly's export date and file ID), app checksums |
| `node tests/run-all.js --private <dir>` | Full suite, including the 55 Phase 0 checks (run only with the user's approval) |

**Not installed** (never claimed as done): qpdf (structural check), PyMuPDF and Ghostscript (second and third renderers), veraPDF. When a check would need one of them, report "not available" for that part.

## Workflow

### Step 1: Protect the original
- Confirm the original is in a private folder outside the repository.
- Record `sha256sum <original>`.
- Confirm the original was not already edited (the analyser refuses edited invoices; see the `fly-invoice-analysis` skill).

### Step 2: Write the edit plan
For each zone: page, area, objects or drawing instructions, before → after, and the rule or approval. List the zones that will **not** change as "must remain identical". Every new-option plan is approved by the user before editing begins. For Mode 1, choosing Mode 1 for the invoice counts as approval of its fixed legacy change list.

### Step 3: Check the editing technique (when code is designed or reviewed)
Apply hard rule 4. Any technique that rasterises, flattens, replaces a font or redraws a page is rejected.

### Step 4: Validate the result: six areas
Every area ends with PASS, FAIL or NOT VERIFIED, plus the evidence.

#### 1. Original unchanged
- `sha256sum` of the original before and after: identical → PASS.

#### 2. Structure
- `pdfinfo` on both files: same page count and page sizes (unless the plan adds an annex page).
- `pdffonts` on both: same fonts; a new font only if the plan says so.
- Opened without error by pdf-lib, PDF.js and Poppler.
- qpdf is an optional check and is not installed: report "optional structural check (qpdf) not available". An optional check never prevents PASS.

#### 3. Text
- Extract text with positions from both files, page by page (`pdftotext -bbox-layout` and PDF.js).
- Every difference must match a plan entry.
- No text missing, added or moved outside the planned zones.
- Unexplained difference → FAIL.
- Until the user decides on a verification script (pending in `CLAUDE.md`), this comparison is done by hand. If it can't be done reliably, the area is NOT VERIFIED.

#### 4. Figures
From the printed values of the result, in integer cents:
- ticket rows (refunds included) → "Totaux";
- summary lines → "Total à payer";
- the amount in words still equals "Total à payer";
- every changed amount equals its plan value, and its calculation is shown line by line;
- refund rows are present and linked to their original tickets.

"Total à payer" and the amount in words stay unchanged unless an approved rule says otherwise.

A difference already present in the original is reported as **pre-existing**, never as an edit failure. Its origin is classified by `invoice-quality-control` D1 from `financial-audit` stages 1–3. This area is FAIL only for a difference introduced by editing. A pre-existing difference is listed here, and quality control still marks the invoice NOT PASSED.

#### 5. Visual
- Render the original and the result with **the same renderer and resolution**: `pdftoppm -r 100 -png`, outputs written with absolute paths into the private folder.
- Compare with `compare -metric AE` (or Pillow + numpy), with the planned zones masked.
- Outside the zones: target 0 changed pixels.
- Inside each zone: report the changed area.
- If pixels change outside the zones, locate them. Report anti-aliasing at a zone edge or a renderer limit as such, with position and pixel count. It stays a **difference for the user to review**, never an automatic PASS.
- Save side-by-side and difference images in the private folder only.
- Until the user decides on a verification script (pending in `CLAUDE.md`), this comparison is done by hand. If it can't be done reliably, the area is NOT VERIFIED.

#### 6. Internal objects and metadata
- Compare the normalised fingerprints (`fingerprint` in `tests/lib/common.js`, called with `node -e`, no new file).
- A difference here is **not automatically a failure**. Classify each one:
  - **Technical:** export date, file ID, producer, object numbering, stream compression, cross-reference layout. Explain it; it does not change what the invoice shows.
  - **Content:** text, figures, layout or appearance. It must match a plan entry, or it's a FAIL.
- When a difference can't be classified with confidence, the area is NOT VERIFIED and goes to manual review.

### Step 5: Mode 1 protection and tests
- Defined once, in `invoice-quality-control` D2 (Mode 1 protection) and D3 (tests), under `CLAUDE.md` rule 1 and its Tests section.
- Tests run only with the user's approval. A required test that didn't run is NOT VERIFIED in this report.
- An approved new behaviour needs its own regression test before the report says PASS.

### Step 6: Write the report and stop
Use the format below. Never deliver an edited file as final after a FAIL or NOT VERIFIED without the user's decision.

## Mode 1 regression checks (read-only)

Purpose: prove that legacy Mode 1 still behaves exactly as before. Nothing in Mode 1 is changed.

- **Mode 1's files and regression evidence:** as defined in `invoice-quality-control` D2 (byte-identical to the approved baseline unless an authorised change touches them; otherwise regression evidence).
- **Reference tests:** `node tests/mode1-reference.js check --private <dir>` and `node tests/ui-smoke.js --private <dir>` (or `run-all.js`), run only with the user's approval.
- **Output inspection:** a Mode 1 output obtained from the application's normal download, or a production output kept in `<private>/references/`, may be checked with areas 1–6. The planned zones are Mode 1's summary block. The expected changes are Mode 1's legacy ones: the two renamed labels, and the removal of "Total Réglement", "Reste à payer", "Mode de paiement" and "Réf. Paiement".
- Never run `node tests/mode1-reference.js record --force` without the user's approval.
- A Mode 1 regression is reported to the user; it is never fixed by changing Mode 1 without separate approval.

## Report format

```markdown
# Edit integrity check: <file name>
**Overall result:** PASS | FAIL | NOT VERIFIED
**Edit type:** legacy Mode 1 (regression check) | <approved new option>
**Original SHA-256 (private, never committed):** before = after ✅/❌

## Edit plan
| # | Page | Zone (area / objects) | Before | After | Rule or approval |
Zones that must stay identical: …

## Validation
| # | Area | Result | Evidence |
| 1 | Original unchanged | PASS/FAIL/NOT VERIFIED | |
| 2 | Structure | | pages, sizes, fonts, readers; qpdf not available |
| 3 | Text | | differences explained N/N, unexplained N |
| 4 | Figures | | calculations line by line |
| 5 | Visual | | renderer, dpi; changed pixels outside zones = N; images (private) |
| 6 | Objects and metadata | | technical differences (explained) / content differences |

## Pre-existing issues (reported separately; not edit failures)
Issues already present in the original, each with its figures. Their effect on the final invoice status is determined by `invoice-quality-control` (section D1), not by this report.
## Technical differences (explained, no change to the invoice's content)
## Renderer limits and anti-aliasing (if any: position, pixel count)
## Mode 1 protection
App checksums: OK / changed · Phase 0: 55/55 · Full suite: N/N
## Not verified (and why)
## Points for the user to decide
```

## Example (invented values)
- PASS evidence: "Area 5: pdftoppm 100 dpi, 0 changed pixels outside the 2 planned zones; 1,240 pixels changed inside zone 1."
- Technical difference: "Area 6: the file ID and the export date differ; these change on every export and don't affect the invoice."
- FAIL: "Area 3: the line 'Row 4, 12,500.00' is missing from the result and isn't in the plan."
- NOT VERIFIED: "Area 5 not performed: the page could not be rendered. Overall result: NOT VERIFIED, not PASS."
