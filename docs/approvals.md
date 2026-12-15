# Phase approval records

This repository is public. This file records only dates, phases, approved files and permitted changes.
It never contains client names, invoice numbers, amounts, file names of real invoices or any other invoice data.
Only the user approves an entry; Claude records it after the user's message. See `CLAUDE.md`, "Actions requiring the user's explicit approval".

Each entry: date, phase or task, approved files, permitted changes, excluded changes, status.
Each date says what it is. A date is a verified approval date only when it says so.

## 2026-12-14: Phase 0, Mode 1 safety baseline
- **Date:** commit date; approval date not verified.
- **Approved files:** `.gitignore`, `tests/README.md`, `tests/lib/common.js`, `tests/mode1-reference.js`, `tests/ui-smoke.js`.
- **Permitted changes:** add test scripts and their documentation; block invoice files in `.gitignore`; create the local tag `backup/stable-v1.0.0` (never pushed).
- **Excluded:** any change to `engine.js` or `index.html`; invoice files, invoice-derived hashes or golden data in the repository.
- **Status:** committed (`890857b`, 2026-12-14).

## 2026-12-14: Phase 1, read-only invoice analysis
- **Date:** commit date; approval date not verified.
- **Approved files:** `analyzer.js`, `tests/analysis.test.js`, `tests/lib/synthetic.js`, `tests/run-all.js`, `tools/analyze-report.js`, `tests/README.md`.
- **Permitted changes:** a read-only analyser that never writes a PDF, its tests on invented data, and an analysis-sheet tool that writes outside the repository only.
- **Excluded:** any change to `engine.js` or `index.html`; any editing of a PDF; Phase 2.
- **Status:** committed (`a07d75b`, 2026-12-14).

## 2026-12-14: Project instructions and skills
- **Date:** file creation date; approval date not verified.
- **Approved files:** `CLAUDE.md`, `.claude/skills/fly-invoice-analysis/SKILL.md`, `.claude/skills/pdf-editing-integrity/SKILL.md`, `.claude/skills/financial-audit/SKILL.md`, `.claude/skills/invoice-quality-control/SKILL.md`.
- **Permitted changes:** instructions and skills only.
- **Excluded:** application code, tests, tools, other files.
- **Status:** committed (`075fbe6`).

## 2026-12-15: Consistency corrections
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** the five files above, and this file, `docs/approvals.md`.
- **Permitted changes:** the corrections of the consistency review (critical, important and minor), with decisions D1 (financial-audit Option A), D2 (this file), D3 (edit plans in `<private>/plans/`), D4 (no `.gitignore` change) and D5 (new wording of `CLAUDE.md` rules 1 and 4).
- **Excluded:** application code, tests, stable files, `.gitignore`, verification scripts; any rule on commission presentation or changes to ticket amounts (pending).
- **Status:** committed (`075fbe6`).

## 2026-12-15: Final instruction-file corrections
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** `docs/approvals.md`, `.claude/skills/pdf-editing-integrity/SKILL.md`, `.claude/skills/invoice-quality-control/SKILL.md`.
- **Permitted changes:** verification labels on the older approval dates; separate reporting of pre-existing issues; private recording of invoice-specific manual-review decisions.
- **Excluded:** all application code, tests, scripts, invoice processing, installations and Git operations.
- **Status:** committed (`075fbe6`).

## 2026-12-15: Phase 2 (editing options and new interface), in batches
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved:** Phase 2 in small batches, each implemented without a further approval as long as it stays within the user's conditions; the full test suite runs after each batch, and each batch is committed on the development branch.
- **Approved files (so far):** batch 1: `analyzer.js`, `tests/analysis.test.js`, `tests/lib/synthetic.js`, `docs/approvals.md`, `CLAUDE.md` (project state and test counts only). Batch 2: new `editplan.js` and `tests/editplan.test.js`; `tests/run-all.js` (new suite registered); `tests/lib/synthetic.js` (exports); `tests/README.md`; `CLAUDE.md` (structure, tests, state). Batch 4 (approved separately, 2026-12-15, verified): new `app.html`, `app.js`, `i18n.js` and `tests/dashboard-smoke.js`; `tests/run-all.js`; `tests/README.md`; `CLAUDE.md`; this file. Later batches add their files here.
- **Permitted changes:** batch 1: visa lines always require manual validation; date kinds stated (invoice, ticket row, service row, hotel period), with dates after the invoice as warnings only; recommendation wording that keeps legacy Mode 1 separate from the new options. Batch 2: a read-only edit plan per invoice (no PDF written) that keeps ticket and refund amounts, consolidates services into one row from the printed "Produits", keeps "Frais de chèque" and "Total à payer", refuses "Total H.T", "hors taxes" and "TVA" labels, and blocks or asks for a decision on every open point. Batch 4: a separate dashboard (`app.html`) that analyses each uploaded invoice, lets the user choose the option per invoice, shows the analysis, the plan validation and an original/edited comparison, applies Mode 1 through the unchanged engine, offers single and ZIP downloads, and follows the invoice language with a manual FR / EN / AR switch. `index.html` stays the legacy interface. Batches 3 and 5 wait for decisions A to D.
- **Excluded:** `engine.js`, `index.html` and the bundled libraries (Mode 1 is frozen, rule 1); `main`; deployment or publication; pushing without the user's instruction.
- **Pending, not approved as rules:** deducting a commission from ticket amounts (conflicts with rule 2; question asked); labels of the consolidated services row and of the line replacing "Billet"; annex layout; layout after the service table is removed.
- **Status:** batch 1 applied (254/254); batch 2 applied (306/306); batches 1–2 pushed. Batch 4 applied (341/341), pushed.

## 2026-12-15: Phase 2, decision C (airline tickets under "Produits")
- **Date:** verified approval date (the user's approval in the conversation).
- **Decision recorded:** `CLAUDE.md` rule 17. An airline ticket listed under "Produits", for any airline, is flagged "Ticket nécessitant un traitement manuel"; the invoice requires manual review and is not ready; the line is never moved, merged or reclassified, and the user handles it outside the automatic editing process. No choice menu.
- **Approved files:** `analyzer.js`, `editplan.js`, `app.js`, `app.html`, `i18n.js`, `tests/analysis.test.js`, `tests/editplan.test.js`, `tests/dashboard-smoke.js`, `tests/lib/synthetic.js`, `CLAUDE.md`, this file.
- **Excluded:** anything about commission (decision D postponed); PDF writing (batch 3); `engine.js`, `index.html` and the bundled libraries; pushing.
- **Status:** applied, full suite 357/357 (55/55 Phase 0); committed, not pushed.

## 2026-12-15: Phase 2, manual-editing design and batch 3a
- **Date:** verified approval date (the user's approval in the conversation).
- **Decisions recorded:** `CLAUDE.md` rules 17 (updated: manual handling inside the application, automatic processing still blocked) and 18 to 24 (manual editing always available; deviations; approval before final output in the dashboard only; change record in memory with JSON export; smallest currency unit; amount in words typed by the user; Arabic text not modified until verified). `index.html` keeps its download behaviour and Phase 0 checks.
- **Approved in principle:** a read-only PDF verification tool for batch 3c, independent from the writer; its criteria and thresholds are presented for review before batch 3c.
- **Approved files (batch 3a):** new `changes.js` and `tests/changes.test.js`; `tests/run-all.js`; `tests/README.md`; `CLAUDE.md`; this file.
- **Permitted changes (batch 3a):** the change model, its two-level checks, approval states and change record, and the parser for typed amounts. No PDF writing.
- **Excluded:** batches 3b and 3c; commission; `engine.js`, `index.html`, the bundled libraries and production; pushing (including `77ffcc2`).
- **Status:** batch 3a applied, full suite 453/453 (55/55 Phase 0); committed, not pushed.

## 2026-12-15: Phase 2, batch 3b (dashboard: manual editing and approval)
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** `app.js`, `app.html`, `i18n.js`, `changes.js`, `tests/changes.test.js`, `tests/dashboard-smoke.js`, `tests/README.md`, `CLAUDE.md`, this file.
- **Permitted changes:** the Changes tab (automatic proposals, manual changes, edit, withdraw, history), manual handling of blocked invoices, distinct display of proposals, manual changes, warnings, safety refusals and user-approved deviations, the Draft → Preview → Approved → Final workflow with final downloads locked before approval (Mode 1 included, its output unchanged), the JSON record download.
- **Excluded:** batch 3c (PDF writing); commission; `engine.js`, `index.html`, the bundled libraries and production; pushing.
- **Status:** approved by the user; full suite 487/487 (55/55 Phase 0); committed, not pushed.
- **Recorded for later (not implemented):** (1) avoid duplicate warnings for the same issue; (2) translate analysis and validation messages into English and Arabic, not only the interface; (3) test the complete mobile editing workflow with several changes; (4) manual invoices stay unavailable for final download until batch 3c is completed and the edited PDF has passed verification.

## 2026-12-15: Phase 2, batch 3c step 1 (read-only verifier)
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** new `verify.js` and `tests/verify.test.js`; `tests/run-all.js`; `tests/README.md`; `CLAUDE.md`; this file.
- **Permitted changes:** a strictly read-only verifier (pdf.js only, never pdf-lib; no write, network or storage; original SHA-256 before and after; areas computed from the original and the approved changes) and its tests on invented in-memory PDFs.
- **Rules fixed by the user:** results PASS / FAIL / NOT VERIFIED, only PASS allows Final; 150 dpi; unchanged text and shapes within 0.01 pt; 0 changed pixels beyond the 1.5 pt margin; margin (decision b): a separate mark (not connected, or more than 2 px away) is FAIL, an unclassifiable pixel is NOT VERIFIED, the margin is never editing room; new text 0.5 pt horizontally, 0.25 pt baseline, 0.5 pt fit padding; one-element font groups NOT VERIFIED in the cross-check (the −0.210 × size ratio is never used); shape check unavailable → NOT VERIFIED; uncalibrated thresholds (new-text placement, glyphs, leftover ink) and the unapproved annex format give NOT VERIFIED, never PASS; Arabic changes FAIL.
- **Excluded:** the PDF writer; new calibration or opening private invoices; commission; `engine.js`, `index.html`, the bundled libraries, Mode 1 and production; commit and push.
- **Clarification approved by the user (same date, verified):** when an approved change cannot be located reliably, only the text, border and pixel differences of its own suspect region (or, for text, carrying its original or approved value) become NOT VERIFIED; unrelated differences are checked and classified separately and keep their FAIL; an element not found on the original has no region, so only texts carrying its value are downgraded; hidden text, white boxes, page-structure changes, Arabic modifications and a fingerprint mismatch stay FAIL; a SHA-256 check that cannot run gives NOT VERIFIED; FAIL and NOT VERIFIED block Final.
- **Review fixes approved by the user (same date, verified):** (A) every text difference attributed only by its value is reported separately with its text, page, position and the unlocated change concerned, labelled "attributed by value only", NOT VERIFIED, with the note that it may belong to another element carrying the same value; suspect regions come only from the element as identified on the original, never from other texts with the same value. (B) the margin rules of located areas apply before suspect regions: a separate mark stays FAIL, an unclassifiable pixel stays NOT VERIFIED; a shape touching a located area's margin is never downgraded. No threshold changed.
- **Ticket-row identification approved by the user (same date, verified):** ticket-number candidates confirmed by cells and found on a shared baseline are counted together, exactly one must remain; on a baseline-only identification the date and amount must each appear exactly once on the line, and the row is identified for reporting only: no permitted area is ever granted from it, even when the edited field's own cell is valid. A row not identified uniquely has no area and no suspect region (its borders and pixels keep their FAIL).
- **Reporting improvements approved by the user (same date, verified):** verifier 0.2.0 adds, for reporting only, each change's identification and whether an area was authorised, separate identification and integrity statuses, every unexplained text with its page and position (a text on the baseline of a row identified for reporting only, such as TRP, is linked to that row and stays FAIL), the bounding box in points of unexplained pixels (diagnostic only), `finalBlockedBy` and a summary sentence. No verification decision, threshold, permitted area, suspect region or safety rule changed; carrier (TRP) is not an identifying value and gets no permission; `result` and `allowsFinal` are still derived from the checks alone.
- **Status:** implemented with the clarification, the review fixes, the ticket-row identification rules and the reporting improvements, not committed.
