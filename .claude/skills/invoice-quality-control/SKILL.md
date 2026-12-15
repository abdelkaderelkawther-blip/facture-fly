---
name: invoice-quality-control
description: Final read-only quality control of edited Fly invoices. Pairs each original with its edited version, coordinates the fly-invoice-analysis, financial-audit and pdf-editing-integrity skills, runs three separate financial stages (original audit, edited audit, original-versus-edited comparison), checks that only approved areas changed and that tickets, refunds, services and required information are preserved, and gives each invoice a final status of PASSED, NOT PASSED or INCOMPLETE with a concise report. Covers new editing options and, through a separate legacy path, Mode 1 outputs. Use it before an edited invoice is considered ready for the user's release decision. It never edits an invoice.
---

# Invoice quality control (read-only)

This skill decides whether an edited Fly invoice can be put forward for the user's release decision. It coordinates three existing skills and does not repeat their methods. It applies every confirmed rule in the project's `CLAUDE.md`; where this file and `CLAUDE.md` differ, `CLAUDE.md` wins.

## A. Scope and relation to the other skills

| Responsibility | Done by | Used here for |
|---|---|---|
| Reading values from a PDF (analyser + independent local reading) | `fly-invoice-analysis` | The original (full method) and the edited file (independent local reading only) |
| Arithmetic and reconciliation (F1–F13) | `financial-audit` | The original audit, the edited audit, and F12 for the comparison |
| Edit plan, structure, text, visual, internal objects | `pdf-editing-integrity` | Which zones changed, and whether the PDF is valid |
| **Pairing, preservation, rule compliance, combining results, final status, report** | **`invoice-quality-control`** | This skill |

This skill contains no extraction method, no formulas and no rendering procedure of its own. When it needs one of them, it uses the skill that owns it.

## B. Hard rules (always)

References in brackets point to `CLAUDE.md` (rule numbers, or section names).

1. **Read-only.** Never edit, repair, re-export or regenerate an invoice or annex. Never change application code, tests, tools, `CLAUDE.md` or another skill.
2. **Mode 1 is unchanged.** [1, 14] Mode 1 outputs follow the separate legacy path (section F). New-option label rules never apply to Mode 1.
3. [6] **Nothing is invented:** no financial value, passenger name, airline code, route, date or reference.
4. **Unconfirmed interpretations are never facts.** [8, 9, 15] The nature of "Frais de chèque", a possible commission or any tax treatment stays an interpretation until the user confirms it, and never changes a status.
5. **An edited PDF is not an error in itself.** The analyser refuses edited files and `fly-invoice-analysis` classes them as already edited; that status is **never** a QC failure. Read edited files with the independent local reading method only.
6. **Each stage counts only if it was actually run.** A missing input, a stage not run or a check not performed makes the invoice INCOMPLETE, never PASSED.
7. **The original audit does not prove the edited invoice.** The edited invoice is read and audited on its own (stage 2), then compared with the original (stage 3).
8. **Local tools only.** [Actions requiring the user's explicit approval] Use tools already installed; never install anything and never create a script.
9. **Privacy.** [Privacy and security] The repository is public. Invoice content, client names, figures, renders, checksums and reports stay in the private folder outside the repository, written with absolute paths. Nothing is sent to an external service without the user's explicit approval of that specific transfer.
10. **QC releases nothing.** [Git safety; Actions requiring the user's explicit approval] It never delivers, publishes or sends a file. PASSED means "ready for the user's release decision".

## C. Inputs required for each invoice

| Input | Notes |
|---|---|
| The original PDF | In the private folder, never modified |
| The edited PDF | Produced by the application, in the private folder |
| The annex, if the option produced one | Same PDF (extra page) or separate PDF |
| The approved edit plan | See below |
| The user's recorded decisions | On manual-review items of the original, if any. Recorded privately, alongside the invoice's edit plan in `<private>/plans/` |

**The edit plan** (new options) is written per invoice and approved by the user **before** editing begins. It states:
- the selected option for this invoice;
- the permitted modification areas (page and area);
- the expected changes: each value or row before → after, and its formula if a figure is calculated;
- the labels to be used, each one approved;
- whether an annex is part of the deliverable.

For **Mode 1**, no separate written plan is required: selecting Mode 1 for an invoice counts as approval of Mode 1's fixed legacy change list (section F). The report records that Mode 1 was the selected option for that invoice.

A missing input, or a plan that isn't approved, makes the invoice INCOMPLETE. An edit carried out against a plan that **was** approved but doesn't match it is NOT PASSED (gate G3).

Edit plans are kept in `<private>/plans/` (`CLAUDE.md`, "Project skills"). The user's invoice-specific decisions on manual-review findings are recorded privately alongside the relevant edit plan in `<private>/plans/`. Neither plans nor decisions, nor any customer or invoice data, are ever stored in the public repository.

## D. Workflow: seven gates per invoice (new editing options)

| Gate | Question | Source |
|---|---|---|
| G1 Identification and integrity | Are the original and the edited file the same invoice (invoice number, date, client)? Is the original's checksum unchanged? Was the original a genuine, unedited Fly export? Is the edited file separate from the original? | This skill; checksum from `pdf-editing-integrity` area 1 |
| G2 Original analysis | Was the original read fully? Are its manual-review items decided by the user? | `fly-invoice-analysis` (full method) |
| G3 Approved areas only | Does every change lie inside a permitted area of the approved plan? Is there no unexplained difference outside it? | `pdf-editing-integrity` areas 3, 5, 6, compared with the plan |
| G4 Preservation | Are ticket rows, original ticket amounts, refunds, services and required information preserved (section E)? | This skill, from the values read in G2 and stage 2 |
| G5 Financial: three separate stages | See below | `financial-audit` |
| G6 PDF validation | Is the edited PDF structurally, textually and visually valid? | `pdf-editing-integrity` areas 2, 3, 5 |
| G7 Rule compliance (new options) | Only approved labels; no "Total H.T" where amounts include airline taxes; "Frais de chèque" keeps its original label and amount; the option used is the one selected for this invoice; nothing invented; code integrity (section D2) | This skill, plus `pdf-editing-integrity` step 5 |

G3 and G6 use some of the same evidence for different questions: G3 asks whether only the approved areas changed, G6 whether the file is valid.

### G5: three separate financial stages

1. **Stage 1: original audit.** `financial-audit` F1–F11 on the values read from the original.
2. **Stage 2: edited audit.** Read the edited invoice independently with the local reading method of `fly-invoice-analysis`, then audit its own printed figures with `financial-audit`:
   - the same method and categories as F1–F11;
   - the formulas follow the edited layout as described in the approved plan (for example a consolidated services row, or a renamed summary line);
   - every reconciliation is made from the edited invoice's printed amounts, not copied from stage 1.
3. **Stage 3: original-versus-edited comparison.** `financial-audit` F12, plus gate G4:
   - every change is explained by an entry of the approved plan, with its formula;
   - every original amount is accounted for (unchanged, moved or consolidated as planned);
   - protected information is preserved;
   - "Total à payer" and the amount in words are unchanged unless an approved rule says otherwise.

Each stage has its own result in the report. A passing stage 1 never stands in for stage 2 or 3.

### D1. Origin of each financial issue

Compare stage 1 (original audit) with stages 2 and 3 (edited audit and comparison). Each issue receives **exactly one** of the outcomes below; the outcomes do not overlap.

| Outcome | Definition | Report entry | Effect on the status |
|---|---|---|---|
| **Pre-existing — resolved by editing** | Found by stage 1; absent from stage 2; the correction is an explicit entry of the approved edit plan, with its formula, and stage 3 confirms it | One entry: "Pre-existing — resolved by editing" | Does not by itself make the invoice NOT PASSED. A correction that is **not** in the approved plan is an unapproved change: NOT PASSED through G3, and the issue is still reported as "Pre-existing — resolved by editing" |
| **Preserved from original** | Found by stage 1; found again by stage 2 with the same figures and the same difference | One entry: "Preserved from original" (pre-existing and unchanged) | NOT PASSED: the final invoice cannot be certified as financially correct |
| **Introduced by editing** | Absent from the original (stage 1 passed on the figures involved); found by stage 2 or stage 3 | One entry: "Introduced by editing" | NOT PASSED |
| **Pre-existing, changed by editing without being resolved** | Found by stage 1; still present in stage 2, but with different figures or a different difference | **Two linked entries:** (1) the original issue, described with the original's figures and labelled "Pre-existing — not resolved"; (2) the additional change, labelled "Introduced by editing", stating what the edit changed and pointing to entry (1) | NOT PASSED |

Rules:
- Never attribute a pre-existing issue to the editing process. Only the **additional change** in the last outcome is attributed to editing.
- No issue appears in two outcomes, and no entry carries two labels.
- When the issue can't be matched between the original and the edited invoice with confidence, its origin is "not established": the item is INCOMPLETE, in addition to any NOT PASSED the issue already causes.
- Resolving a pre-existing error is never done silently. Without an approved plan entry, any change of a figure is an unapproved change.

### D2. Code integrity (protecting Mode 1's behaviour)

The purpose is to protect **what Mode 1 does**: its output, labels, calculations and behaviour. Filenames alone decide nothing. Approved work for new options must not fail QC just because it touches a file Mode 1 also uses; it must instead come with evidence that Mode 1 is unchanged.

This section is the single reference for Mode 1 protection; `pdf-editing-integrity` refers to it.

1. **Approved project baseline.** The reference is the most recent code state the user approved (a commit identified in the report), together with the user's approval record for the current phase: which files and changes were approved. Approval records are kept in `docs/approvals.md` (`CLAUDE.md`, "Project skills"). Without an identifiable baseline or approval record, this check is INCOMPLETE.
2. **Read-only comparison.** Compare the code used to produce the edited invoice with that baseline (for example `git diff <baseline> -- <files>`, reading only).
3. **Mode 1's footprint.** A change is "within Mode 1's footprint" when it touches any file or code path Mode 1 uses: `engine.js`, `index.html`, `pdf-lib.min.js`, `fallback-fonts.js`, `pdf.min.mjs`, `pdf.worker.min.mjs`, or any shared code that Mode 1 calls.
4. **Classify every change** into exactly one category:

   | Category | Meaning | QC effect |
   |---|---|---|
   | **Unapproved change** | Not covered by the user's approval record | NOT PASSED |
   | **Approved change outside Mode 1's footprint** | Covered by the approval, and touching nothing Mode 1 uses | No failure; listed in the report |
   | **Approved change within Mode 1's footprint** | Covered by an approval that explicitly names that file or code path (`CLAUDE.md` rule 1 requires explicit authorisation for any change touching Mode 1) | No automatic failure. Requires **Mode 1 regression evidence** (point 5). Evidence shows no change: listed, no failure. Evidence shows a change in Mode 1's behaviour: Mode 1 regression, NOT PASSED. Evidence missing or incomplete: INCOMPLETE |
   | **Not classifiable with confidence** | Unclear whether it is approved, or whether it touches Mode 1's footprint | INCOMPLETE until the user decides |

5. **Mode 1 regression evidence.** Mode 1's behaviour is shown unchanged when the regression checks defined for the current phase pass (section D3), including at least:
   - the Mode 1 reference outputs still match their recorded stable baseline (normalised fingerprint, ignoring Fly's export date and file ID);
   - the Mode 1 interface checks still pass;
   - for a Mode 1 invoice under QC, its output still matches the stable baseline (section F, L3).

   When no approved change touches Mode 1's footprint, those files must also be byte-identical to the approved baseline; that is the simplest evidence.
6. **A test that checks file identity.** Some current tests check that Mode 1's files are byte-identical to the stable version (the "App files" checks of `tests/mode1-reference.js`). An approved change to one of those files makes that particular check fail by design. Such a failure is recorded as exactly that ("identity check of an approved changed file"), never silently ignored. The behaviour checks must still pass, and the test suite itself is only adapted through a separately approved change (pending in `CLAUDE.md`, "Awaiting"). Until it is, the evidence is incomplete: INCOMPLETE.
7. **A demonstrated Mode 1 regression always fails QC**, whether or not the change was approved. It is reported to the user and is never fixed by changing Mode 1 without separate approval.

### D3. Test execution

1. **Tests run only with the user's approval**, as defined in `CLAUDE.md` ("Actions requiring the user's explicit approval" and "Tests"). QC states which tests are required and asks; until they have run, the gates that depend on them are INCOMPLETE.
2. **The required tests depend on the approved phase and the current suite.** They are the tests the user approved for the current phase, as listed in the project's test documentation (`tests/README.md`) and its entry point (currently `node tests/run-all.js --private <private-folder>`). Today the suite has three parts: the Phase 0 Mode 1 reference checks, the Phase 0 interface checks, and the Phase 1 analysis tests. Later phases add their own approved tests, and the Phase 0 tests are not the only permanent requirement.
3. **Mode 1 regression tests stay required** in every phase (D2, point 5), in whatever form the current approved suite provides them.
4. **Record exactly what was run:** the command, the commit and the uncommitted state of the files tested, the date, each suite with its number of tests passed and failed, and the name and message of every failure. A test not run is listed as "not run" with the reason; it never counts as passed.
5. **Effect on the status:** a required test that fails is NOT PASSED, except for the identity case of D2 point 6, which is INCOMPLETE. A required test that couldn't run, or wasn't approved to run, is INCOMPLETE.

## E. Preservation checklist (G4)

| Item | Must hold in the edited invoice |
|---|---|
| Ticket rows | Same number of rows, same order, same ticket numbers, passengers, dates, airlines and routes as printed in the original |
| Original ticket amounts | Identical, cent for cent |
| Refunds | Present, negative, same amounts, still linked to their original tickets; never removed, netted or redistributed |
| Services | Kept as the plan says: either unchanged, or consolidated into one services row whose amount equals the original services total. Never distributed among tickets |
| Required information | Invoice number and date, client block, NIF and identifiers, agency header, "Total à payer", amount in words, and any other information outside the permitted areas |
| "Frais de chèque" | Original label and amount (new options) |
| Nothing added | No passenger name, airline code, route, date or amount absent from the original |

A missing or altered item that the plan does not allow is a confirmed violation: NOT PASSED.

## F. Mode 1: separate legacy validation path

Mode 1 is the frozen legacy option. QC checks it for **regression only**.

| Step | Check |
|---|---|
| L1 | G1 identification and integrity, as for new options |
| L2 | Code integrity and Mode 1 regression evidence (sections D2 and D3): no unapproved change, and the Mode 1 regression tests of the current approved suite pass, with the run recorded |
| L3 | Comparison with the stable Mode 1 baseline: the output equals the stable engine's output for the same original, compared with the normalised fingerprint of `tests/lib/common.js` (Fly's export date and file ID are ignored). See "The Mode 1 baseline" below. With no baseline available for this invoice: INCOMPLETE |
| L4 | Only Mode 1's legacy changes are present: "Billet" renamed "Total H.T", "Frais de chèque" renamed "TVA sur frais 9%", and the lines "Total Réglement", "Reste à payer", "Mode de paiement" and "Réf. Paiement" removed. Any other difference: NOT PASSED |
| L5 | Financial stages 1–3, with the edited audit reading Mode 1's legacy labels as the same amounts as the original lines ("Total H.T" = original "Billet", "TVA sur frais 9%" = original "Frais de chèque"). This is arithmetic only, not an accounting interpretation |
| L6 | G4 preservation and G6 PDF validation, as for new options |

### The Mode 1 baseline (L3)

- **Invoices in the Phase 0 test set:** the recorded reference in the private folder is the baseline.
- **Any other invoice:** the stable Mode 1 engine may be run **in memory, read-only**, on that original to establish the baseline, **only after the user's explicit approval for that specific invoice**. Until then, L3 is INCOMPLETE.
- Strict conditions for that run:
  - never modify the stable engine or any project file;
  - never overwrite or export the original;
  - never save a generated baseline, fingerprint or comparison into the public repository;
  - keep any temporary output and comparison data in the private folder, outside the repository.
- QC never runs this on its own initiative: it states that the baseline is missing and asks.

Never apply G7's new-option label rules to Mode 1: its "Total H.T" and "TVA sur frais 9%" labels are its confirmed legacy behaviour, not violations. A Mode 1 regression is reported to the user and is never fixed by changing Mode 1.

## G. Annex

While the annex format has not been approved by the user:
- when an annex is part of the deliverable, the overall status is **at best INCOMPLETE** ("annex format not yet approved");
- its layout is never invented, and an unapproved format is never treated as a confirmed violation;
- its **content is still checked** wherever possible:
  - every service line of the original is present, with its printed details and amount;
  - its total equals the original services total and the consolidated services row;
  - nothing is invented or altered;
  - it is consistent with the invoice it belongs to (invoice number, client).

A content error (a missing or changed service line, a wrong total, invented information) is a confirmed violation: NOT PASSED.

## H. Final status

**Decided per invoice, in this order:**

| Status | When |
|---|---|
| **NOT PASSED** | An actual violation or confirmed failure is established: a gate or stage fails, `pdf-editing-integrity` gives FAIL, a stage of `financial-audit` finds an arithmetic mismatch that remains in the final invoice (preserved from original, introduced by editing, or pre-existing and changed without being resolved: section D1), a protected item was altered, a rule was broken, an unapproved change or a demonstrated Mode 1 regression is found (section D2), a required test fails (section D3), or an annex content error exists. If some checks were also not performed, they are listed: "NOT PASSED, and also incomplete (…)" |
| **INCOMPLETE** | No confirmed failure, but something is still open: a missing input or unapproved plan, a gate or stage not run, `pdf-editing-integrity` NOT VERIFIED, a `financial-audit` stage INCOMPLETE, a manual-review item of the original awaiting the user's decision, a manual-review finding that needs a decision rather than showing a failure, an issue whose origin can't be established (D1), missing or incomplete Mode 1 regression evidence or an unclassifiable change (D2), a required test not run or not approved to run (D3), or an annex whose format isn't approved |
| **PASSED** | Every gate and every stage was run and passed, there is no open item, and no annex awaits format approval. Written "PASSED, with N warnings" when warnings exist |

**Mapping the source results:**

| Source result | QC effect |
|---|---|
| `pdf-editing-integrity` FAIL | NOT PASSED |
| `pdf-editing-integrity` NOT VERIFIED | INCOMPLETE |
| `financial-audit` arithmetic issue: preserved from original, introduced by editing, or pre-existing and changed without being resolved | NOT PASSED, with its outcome (section D1) |
| `financial-audit` arithmetic issue: pre-existing, resolved by editing through an approved plan entry | No effect by itself; listed (section D1) |
| Issue whose origin can't be established | INCOMPLETE (section D1) |
| Unapproved code change | NOT PASSED |
| Approved change outside Mode 1's footprint | No effect; listed |
| Approved change within Mode 1's footprint, with regression evidence showing Mode 1 unchanged | No effect; listed |
| Demonstrated Mode 1 regression | NOT PASSED |
| Mode 1 regression evidence missing or incomplete, change not classifiable, or no approved baseline | INCOMPLETE |
| Required test failed | NOT PASSED (except the identity case of D2 point 6: INCOMPLETE) |
| Required test not run or not approved to run | INCOMPLETE |
| `financial-audit` stage NOT PASSED (a confirmed failure) | NOT PASSED, with each issue's origin (D1), except a pre-existing issue resolved by editing through an approved plan entry (row above) |
| `financial-audit` stage INCOMPLETE (a decision needed, for example a refund with no original on the invoice, or a check not performed) | INCOMPLETE until the user decides or the check is performed |
| `fly-invoice-analysis` on the original: Ready | G2 passed |
| `fly-invoice-analysis` on the original: Manual review required | INCOMPLETE until the user decides |
| `fly-invoice-analysis` on the original: Not supported | INCOMPLETE (the original can't be checked) |
| The analyser's "unsupported" or "already edited" status on the edited file | No effect (hard rule 5) |
| Warnings, uncertain meanings, unconfirmed interpretations | No effect on the status; listed separately |

**PASSED with warnings:** allowed. All warnings are shown clearly. Once the user has seen them, the invoice may be considered ready for the user's release decision. No separate acknowledgement of each warning is needed.

**Recorded user decisions:** a manual-review item closed by the user's decision is quoted in the report with that decision, and no longer keeps the invoice INCOMPLETE.

## I. Conditions that prevent release

An invoice is never put forward as ready when any of these holds:
- the original's checksum changed, the pair doesn't match, or the original wasn't a genuine Fly export;
- no approved plan, or the option used differs from the one selected for this invoice;
- a change outside the permitted areas without explanation;
- a ticket row, an original ticket amount, a refund, a services total or a required item of information is missing or altered;
- any financial stage NOT PASSED or INCOMPLETE (sections D1 and H);
- "Total à payer" or the amount in words changed without an approved rule;
- in a new option: an unapproved label, "Total H.T" on amounts that include airline taxes, or "Frais de chèque" renamed or altered;
- for Mode 1: any difference from the stable baseline other than its legacy changes, or no baseline (the user hasn't yet approved establishing it for this invoice);
- an unapproved code change, a demonstrated Mode 1 regression, or missing Mode 1 regression evidence for an approved change within Mode 1's footprint;
- a required test that failed, did not run, or was not approved to run;
- an arithmetic issue that remains in the final invoice, including one preserved unchanged from the original;
- invented information;
- a gate or stage not run, or a manual-review item awaiting the user's decision;
- an annex in the deliverable whose format isn't approved, or with a content error.

## J. Batches

- Each invoice has its own inputs, option, plan, gates, stages and status. Different options in the same batch are allowed.
- Never reuse a value from one invoice in another, and never combine amounts across invoices.
- The batch summary shows counts and statuses only; there is no "batch passed".
- `financial-audit` F13 (the same ticket number on several invoices) is repeated as a warning, with the invoice numbers. It does not prove double billing.

## K. Report format (concise)

Write it in the conversation or in `<private>/reports/qc/`, through an absolute path, never in the repository.

```markdown
# Quality control: <edited file name>
**Status:** PASSED [with N warnings] | NOT PASSED [and also incomplete: …] | INCOMPLETE
**Pair:** <original file> → <edited file> [+ annex <file>] · Invoice <no.> of <date>
**Option:** <new option> (plan approved on <date>) | Mode 1 (legacy path)

| Gate / stage | Result | Source | Evidence (one line) |
| G1 Identification and integrity | | | |
| G2 Original analysis | | | |
| G3 Approved areas only | | | |
| G4 Preservation | | | |
| G5 Stage 1: original audit | | | |
| G5 Stage 2: edited audit | | | |
| G5 Stage 3: original vs edited | | | |
| G6 PDF validation | | | |
| G7 Rule compliance (or L1–L6 for Mode 1) | | | |
| Code integrity (D2) | | baseline <commit> | unapproved / approved outside Mode 1 / approved within Mode 1 + evidence |
| Tests (D3) | | <command> at <commit> | per suite: passed / failed / not run |
| Annex (if any) | | | |

## Financial issues by origin (one outcome per issue)
| # | Issue | Outcome: Pre-existing — resolved by editing / Preserved from original / Introduced by editing / Pre-existing — not resolved (linked to #) | Original figures | Edited figures |

## Tests run (exact record)
| Suite | Command | Commit and file state | Date | Passed | Failed | Failures (name and message) |
Not run: <suite> (reason)

## Reasons it can't be released (if any)
## Open items awaiting the user's decision
## Warnings
## Unconfirmed interpretations (not facts)
```

For a batch, add:

```markdown
# Batch quality control (no amounts combined)
| Edited file | Invoice no. | Option | Status | Main reason |
Totals: N PASSED · N NOT PASSED · N INCOMPLETE
## Ticket numbers on more than one invoice (warning only)
```

## L. Examples (invented values)

- **PASSED, with 1 warning:** "Invoice A-001, consolidated-services option, plan approved. G1–G7 and stages 1–3 passed. Warning: ticket row 2 is dated after the invoice date (the kind of date is unknown). Ready for the user's release decision."
- **NOT PASSED:** "Invoice A-002: the refund row of ticket 000-0000000002 (−5,000.00) is missing from the edited invoice, and the plan doesn't allow it (G4, stage 3)."
- **INCOMPLETE:** "Invoice A-003: stages 1–3 passed, but the annex is part of the deliverable and its format isn't approved yet. Its content was checked: all 3 service lines are present and their total, 30,000.00, equals the consolidated services row."
- **INCOMPLETE:** "Invoice A-004: the original has a refund with no original ticket on the invoice. Awaiting the user's decision (this doesn't prove an error)."
- **NOT PASSED, pre-existing:** "Invoice A-005: in the original, the ticket rows add up to 30,000.00 but 'Totaux' prints 31,000.00. Outcome: **Preserved from original** (pre-existing and unchanged: the edited invoice shows the same figures and the same difference). The editing process did not cause it."
- **NOT PASSED, changed without being resolved:** "Invoice A-007: entry 1, Pre-existing — not resolved: in the original, 'Totaux' differs from the ticket rows by 1,000.00. Entry 2, Introduced by editing (linked to entry 1): the edited invoice shows a difference of 1,500.00; the edit added 500.00 to it."
- **INCOMPLETE, Mode 1 baseline:** "Invoice A-006, Mode 1 selected: L3 not performed. The invoice is outside the Phase 0 test set and the user hasn't yet approved running the stable engine in memory for it."
