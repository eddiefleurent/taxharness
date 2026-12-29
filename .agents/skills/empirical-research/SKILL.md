---
name: empirical-research
description: Evaluate a new feature, MCP improvement, tax-engine optimization, or skill edit by running the cheapest experiment that could prove it wrong, comparing against today's baseline, and making a go/no-go call.
---

# Empirical Research Workflow

Use this before building a speculative feature, MCP redesign, performance optimization, or skill edit.

## 1. Gate Against Principles and Goals First
- Read `.agents/skills/design-principles/SKILL.md` and `.agents/skills/project-goals/SKILL.md`.
- **Stop immediately** if the idea violates a hard principle (LLM arithmetic, outbound network calls, silent readiness bypass, cold-entry UI bloat, weakening Z3/mutation ceilings) or moves no metric in `project-goals`.

## 2. Define the Falsifiable Hypothesis & Kill Criteria
Before writing code, write down:
- **Hypothesis:** Changing *X* will improve metric *M* by *Δ* without regressing ceiling *C*.
- **Baseline:** What TaxHarness achieves today. If *M* is flagged `MISSING TARGET` in `project-goals`, measure today's baseline first.
- **Kill criterion:** The exact outcome that disproves the idea and triggers **Drop**.

## 3. Run the Cheapest Disproof Experiment
Choose the smallest test that can prove the idea wrong without building production plumbing:

- **MCP ergonomics / tool-design idea:** Measure serialized schema/response bytes, tool-call count, and error/retry rate on a synthetic fixture (`scripts/dev/test-mcp-live.ts` or `tests/pipeline/properties-household-e2e-benchmark.test.ts`), or run a blind A/B agent session against today's MCP flow.
- **Tax-law / oracle idea:** Test a minimal synthetic property sweep against an independent BigInt, IRS/state booklet, or PolicyEngine-US oracle before wiring full form/export changes.
- **Performance idea:** Keep separate from feature work (separate branch/PR). Benchmark against `main` on realistic synthetic scale (e.g., 4,000–5,000 lots or multi-file ingest) and record both deterministic work counters (e.g., `edgeInspections` in `tests/pipeline/properties-same-amount-scaling.test.ts`) and wall-clock time.
- **Skill or instruction edit:** Define objective scoring criteria first. Run the same realistic task in two fresh independent sessions (with vs. without the edit), shuffle the outputs, and give a fresh blind judge only the task, criteria, and shuffled outputs. Keep the edit **only if** it clearly wins.

## 4. Compare Against Today and Make a Call
Report a short comparison table (`Baseline` vs. `Experiment`, plus `Cost`: LOC, bundle bytes, CI time, proof burden) and commit to one decision:
- **Adopt:** Promote to a clean PR with observable-behavior property tests and required gates.
- **Iterate:** Hypothesis is plausible but inconclusive; change one variable and re-test.
- **Drop:** Disproved or not worth the complexity; record the finding concisely so future sessions do not repeat it.

## 5. Hygiene
- Keep experiments out of `src/` until adopted; never commit scratch outputs or real taxpayer data.
