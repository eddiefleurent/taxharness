# TaxHarness Formal Verification

TaxHarness uses bounded Z3 proofs, TS-side mutation fidelity, exhaustive decision-table checks, and independent BigInt oracles to verify selected tax-engine, export, and state-tax modules against real `src/` code.

## Integer-Cent Worksheet Proofs & Export Gates

- **Z3 worksheets (`z3/check-tax.py` & `z3/`):** Machine-checked integer-cent proofs for Schedules A, D, EIC, SE, 1-A (OBBB deductions), and 8812 (including Part II-B), Forms 1116, 2210, 2441, 6251/8801, 8582 (aggregate and activity-level), 8606 (plus `calculateRetirementDistributions`), 8839, 8863, 8880, 8889/5329, 8949 (ESPP and wash-sale adjustments), 8959, 8960, 8962, and 8995-A (single-trade and multi-trade, including 2026 `$400` minimum QBI), IRC § 86 Social Security taxability, QDCG, the federal nonrefundable credit waterfall, taper combinators (`src/tax/core/tapers.ts`), and printed-tariff combinator (`src/tax/core/printed-tariff.ts`). Run via `make verify-formal-z3` or see [TAX_PROOFS.md](TAX_PROOFS.md). The anchor table has its own `z3/anchors.py --self-test`.
- **Exhaustive TS decision-table verifiers:** `formal/export/check-export-gate.ts` (route × year × unread-pages × W-2-owner × scope-fence combinations plus `SUPPORTING_FORMS`, reviewed-warning, provisional-2026, and amendment scenarios) and `formal/federal/check-readiness-matrix.ts` (readiness precedence and blocking-reason combinations).

## TS-Side Mutation Fidelity

Run `make verify-formal-mutation`. It closes the model-to-TS drift gap: a Z3 theorem says nothing about `src/tax/` unless a wrong operator in the TypeScript fails a semantic replay check. The command runs the shrink-only coverage manifest (`formal/mutation/coverage-manifest.ts`), mutates real code on isolated temp copies (`formal/mutation/check-mutation-fidelity.ts`), and checks federal conservation (`formal/mutation/federal-conservation.ts`).

- **Tiered CI & nightly gate:** PRs touching `src/tax/` or `formal/` run `coverage-manifest.ts`, diff-scoped `check-mutation-fidelity.ts --changed-from <base>` (mutating changed targets plus direct `src/tax/` dependents), and `federal-conservation.ts` inside the `pr-check` lanes (`.github/workflows/ci.yml`; `--shard <i>/<n>` splits the mutants across the mutation lanes), while `formal-verify` and the sharded `formal-mutation` job run the same checks on non-PR events. The nightly workflow (`.github/workflows/formal-nightly.yml`) runs the full `make verify-formal-mutation` sweep across every target, split over its own `formal-mutation` shards.
- **What it mutates (`mutation/mutants.ts`, `mutation/ast-mutants.ts`):** TypeScript AST discovery across **136 modules** (`136/136` anchored modules in `formal/z3/anchor_definitions.py`), automatically targeting all top-level function declarations, arrow/expression functions (including function default parameter initializers), and top-level computational constants unless explicitly justified in `excludeFunctions` or `excludeConstants`. Both the anchored allowlist and its frozen ceiling are empty. Every new anchor must have a mutation target. AST operators cover `<`↔`<=`, `>`↔`>=`, `===`↔`!==`, `&&`↔`||`, `+`↔`-`, `*`→`/`, `/`→`*`, `%`→`/`, `+=`↔`-=`, ternary branch swaps, `??` fallback removal, unary `!` removal, unary `-` removal on non-literal operands, boolean flips, `Math.max`↔`Math.min`, `Math.floor`/`Math.ceil`/`Math.round` swaps, `Math.abs`/`Math.trunc` unwrapping, integer/bigint literal `+1` and `-1`, decimal float literal `±step` perturbation, rounding-mode swaps (`floor`↔`ceil`, `halfUp`↔`wholeDollar`), and `if` branch flips. Type annotations, imports, comments, and `if (…) throw` guards are skipped directly via AST checks, yielding 0 unparsable mutants.
- **How it kills (`mutation/oracles.ts`):** `check-tax.py --only minimal_drop_and_bun_check,federal_gaps_sweep,federal_worksheets,deduction_election_calculators` certifies engine output against the single Z3 AST and captures the replay payload and sidecar runner vectors. Each mutant is written into an isolated temp copy of `src/` and `formal/z3/` (never modifying `src/`) and replayed against certified rows. Any mismatch or crash kills the mutant. Explicit AST contract probes run as a separate `ast-check` oracle only after the certified replay chain matches, so hard-coded probes never earn `z3-replay` credit. `z3/anchor_mutants.py` reports anchor hits diagnostically, but **0 anchor-only kills are accepted**: an anchor-only match with no oracle kill counts as `SURVIVED` and exits non-zero.
- **Gate:** `RESULT ok` requires every live mutant to be semantically killed by certified Z3 replay, killed by an isolated `ast-check` contract probe, or listed in `mutation/equivalent-mutants.ts` with a written mathematical justification (stale entries fail as `STALE`). Per-module `ast-check` kill ceilings (`AST_CHECK_KILL_CEILINGS`) and global Z3-replay / `ast-check` ratchets (`minZ3CertifiedKills`, `maxAstCheckKills`) ensure probe reliance can only shrink. Target files in `src/` are byte-compared before and after, symlinked targets are rejected, and temp copies are cleaned up on exit or signal. Supports `--verbose`, `--only <path[,path...]>`, `--changed-from <ref>`, `--categories <cat[,cat...]>`, and `--skip-categories <cat[,cat...]>`.
- **Coverage baseline:** **16,993/16,993** killable live mutants across **136 modules** (**16,363** by certified Z3 replay and **630** by isolated `ast-check` contract probes; **97/136** modules at a zero `ast-check` ceiling, `18,261` live total across the current branch, **1,268 equivalent** mutants declared with written mathematical justifications and typed equivalence tiers, **0 unparsable**, **0 anchor-only** kills, **0 survived**; `136/136` anchored modules covered, an empty allowlist with `maxAllowlistedCount: 0`). `coverage-manifest.ts` verifies these separate Z3 vs `ast-check` counts, the per-module probe ceiling table, the allowlist ceiling ratchet, equivalence tier ceilings, year-table coincidence guards, and the `0 anchor-only` policy against `formal/README.md` and `formal/TAX_PROOFS.md`.
- **Probe retirement for the core primitives.** `taxBrackets`, `statutoryParams`, and `centArithmetic` replay 1,834 rows against Z3 models of the IRC 1 rate schedules and Tax Table, the Schedule D Tax Worksheet, the filing-status limits in IRC 22, 24, 121, 163(h), 469(i), 1211(b), 1411, and 3101(b), and exact cent rounding and allocation. They replace 249 probe-ceiling kills, so `brackets.ts`, `core/params.ts`, and `core/money.ts` now have a ceiling of zero. The worker reload graph now follows runtime imports outside `src/tax/`, because a mutant that crashed `core/params.ts` at import could reach later mutants through `src/ai/index.ts` and count them as killed.
- **Probe retirement for the foreign tax credit, Form 2555 and foreign assets.** `foreignCreditInputs` and `foreignIncomeReturn` replay 1,239 rows against Z3 models of IRC 904(b)(2), 904(d), 904(j), and 911(c)-(f), and `foreignAssets` gains 32 rows at every Form 8938 threshold. They replace 154 probe-ceiling kills, so all three modules now have a ceiling of zero. The new rows also killed one mutant previously declared equivalent, and that declaration was removed.
- **Probe retirement for Schedule D and capital gains.** `scheduleDNetting` replays 234 rows against a Z3 model of the Schedule D printed lines, IRC 1231(a) and (c), 1211(b), 1212(b), and owner-split wash sales. New `form8949`, `form8949Allocation`, `section1244`, and Rev. Proc. 2005-14 rows cover the other four modules, including Form 8949 page breaks. They replace 129 probe-ceiling kills, so all five modules now have a ceiling of zero. Hard-coded assertions for these modules inside the replay runner were replaced with certified rows too.
- **Probe retirement for Form 4562 and special adjustments.** `macrsSection179` and `specialAdjustments` replay 587 rows against Z3 models of IRC 168, 179(b), 62(a)(2), 62(b), 217(g), 62(a)(20)-(21), and 501(c)(18)(D). The recovery model is proved against the Rev. Proc. 87-57 and Pub. 946 percentage tables. They replace 323 probe-ceiling kills, so both modules now have a ceiling of zero. The new rows also killed five mutants previously declared equivalent, and those declarations were removed.
- **Probe retirement for IRA deductions and elective deferrals.** `iraContributions` and `workplaceDeferrals` replay 708 rows against Z3 models of IRC 219, 408A, 402(g), 408(p), and 414(v). They replace 277 probe-ceiling kills, so both modules now have a ceiling of zero. The new rows also killed five mutants previously declared equivalent, and those declarations were removed.
- **Final seven modules.** The targeted run adds 890 certified kills and 93 documented equivalents to the previous 129-module baseline. The native PDF and pipeline cases use synthetic normalized records. The federal cases exercise the engine directly. All seven have zero probe ceilings. The aggregate counts combine these runs, with the full sweep left to sharded CI.

## Selective Lean 4 Scope (Future)

Z3 remains primary because it is fast, runs offline in CI, and is tied to `src/tax/` via anchors, Bun replay, and mutation testing. Lean 4 is reserved for **unbounded-loop / inductive conservation** laws that Z3 only checks for fixed `N` (Hamilton weight allocation in `qbi-shared-deductions.ts`, wash-sale chain termination/basis conservation in `wash-sale-chains.ts`, per-wallet FIFO/SpecID conservation in `crypto-1099da-lots.ts`, and 10-year FTC vintage conservation in `form-1116-vintages.ts`). No Lean 4 toolchain or proof directory is checked into this repository; any future Lean 4 proof must be paired with a Bun differential test replaying the real TypeScript function.

## Source-Record Conservation

Run `bun formal/conservation/check-conservation.ts` (also included in `make verify-formal-z3`). It checks 342 document-order scenarios of up to 3 W-2, 1099-INT, 1099-DIV, or 1099-B observations from up to 2 accounts against `ingestDocuments` offline, comparing the multiset of payer labels and integer-cent amounts against an independent oracle:

- Agreeing duplicate observations of one source collapse to one record; distinct accounts or distinct payers with identical amounts both survive regardless of upload order.
- Conflicting amounts for the same source both survive with review warnings; a missing expected record fails even if total tax happens to match.
- Overlapping PDF and TXF imports of the same record both survive (because they share no account identifier) and emit the `Possible duplicate` import warning.

| Output | Meaning | Action |
| :--- | :--- | :--- |
| `RESULT ok` | Conserving scenarios match the oracle and known overlap warnings reproduce. | Done. |
| Unexpected counterexample (exit 1) | A scenario missed, doubled, or reordered tax outside known boundaries. | Replay the printed document order on `ingestDocuments`. |
| `CHANGED finding` (exit 4) | A known overlap boundary changed behavior. | Verify whether conservation improved and update the checker. |

## Form 8949, Schedule D & Form 1040 Line 7a Reconciliation

Run `bun formal/export/check-export-reconciliation.ts` (included in `make verify-export-gates` and `make verify-all`; requires the 2025 templates from `make fetch-forms`).

Checks boundary cent-residue pairs across all Form 8949 boxes (A–L) in both `cents` and `wholeDollar` modes, randomized full returns, supporting-schedule packets, and real 2025 AcroForm fill-and-readback vectors. Verifies `column (h) = (d) − (e) + (g)`, exact box-to-Schedule-D rounding, Form 1040 line sums, and distinct field names across continuation pages.

## State Schedules, Federal Form Invariants & TXF v042 Export

Run `make verify-formal-states-txf` to run all three offline verifiers (`RESULT ok` on pass, non-zero on counterexample):

- **`formal/states/check-state-tax.ts`** sweeps calculated state schedules, no-income-tax returns, exact-rational rate/bracket shapes, state boundary probes, apportionment/OSTC BigInt oracles (`state-apportionment-oracle.ts`, `state-apportionment-great-lakes-southwest-oracle.ts`, `state-apportionment-coastal-interior-oracle.ts`, `state-apportionment-plains-mountain-oracle.ts`, `state-apportionment-northeast-plains-mountain-oracle.ts`), and statutory cliffs (`cliff-catalog.ts`).
- **`formal/federal/check-federal-forms-invariants.ts`** verifies end-to-end laws for Form 8962 PTC, Form 1099-DA/8949/Schedule D, IRC §86 Social Security, Schedule H, Form 1099-Q, Form 8615, Forms 4137/8919, and federal statutory cliffs.
- **`formal/export/check-txf-export.ts`** independently checks TXF v042 wire formatting, supported income boxes, signed capital lots, transferable wash sales, sanitized labels, engine round-trips, and multi-file upload deduplication.

## Workspace Protocol Model

See [workspace/README.md](workspace/README.md) for the bounded state-graph model covering concurrent stdio/UI-bridge workspace edits, versioned confirmations, and staged batch finalization.

## Auditing for Fake-Proof Smells

Proof value is **Code Surface × Reachable Execution States**, not theorem or mutant count. Structural invariants in `tests/infra/structural-invariants.test.ts` and periodic audits guard against:

1. Duplicate Python concrete mirrors (`*_py()`), algebraic truisms, or unanchored model-only mutants in `formal/z3/`.
2. Self-tautological `src/` oracle imports or post-hoc mock-object mutation theater in TS checkers.
3. Formula-mirror tests, `vi.mock`, `readFileSync("src/...")`, or weak matchers (`.toBeDefined()`, `.toBeTruthy()`) in `tests/`.
