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
- **Status:** created, not committed.

## 2026-12-15: Consistency corrections
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** the five files above, and this file, `docs/approvals.md`.
- **Permitted changes:** the corrections of the consistency review (critical, important and minor), with decisions D1 (financial-audit Option A), D2 (this file), D3 (edit plans in `<private>/plans/`), D4 (no `.gitignore` change) and D5 (new wording of `CLAUDE.md` rules 1 and 4).
- **Excluded:** application code, tests, stable files, `.gitignore`, verification scripts; any rule on commission presentation or changes to ticket amounts (pending).
- **Status:** applied, not committed.

## 2026-12-15: Final instruction-file corrections
- **Date:** verified approval date (the user's approval in the conversation).
- **Approved files:** `docs/approvals.md`, `.claude/skills/pdf-editing-integrity/SKILL.md`, `.claude/skills/invoice-quality-control/SKILL.md`.
- **Permitted changes:** verification labels on the older approval dates; separate reporting of pre-existing issues; private recording of invoice-specific manual-review decisions.
- **Excluded:** all application code, tests, scripts, invoice processing, installations and Git operations.
- **Status:** applied, not committed.

## Not approved
- Phase 2.
