import { describe, expect, it } from "vitest";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance } from "../../src/tax/engine.js";
import { form1040LineLabels } from "../../src/tax/index.js";
import { buildTraceIndex, mirrorGroups, traceForRow } from "../../src/ui/shared/form-preview-model.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2024, 2025, 2026];

function checkDag(lines: readonly LineProvenance[]): void {
  const known = new Set<string>();
  for (const line of lines) {
    for (const id of [...line.given.map((g) => g.id), ...line.assumed.map((a) => a.id)]) {
      expect(known.has(id), `duplicate id ${id}`).toBe(false);
      known.add(id);
    }
    for (const step of line.steps) {
      if (step === line.steps[line.steps.length - 1]) {
        expect(step.from.length, `${line.form} ${line.line}/${step.id} final step has no inputs`).toBeGreaterThan(0);
      }
      for (const ref of step.from) {
        expect(known.has(ref), `${line.form} ${line.line}/${step.id} dangling ref ${ref}`).toBe(true);
      }
      expect(known.has(step.id), `duplicate id ${step.id}`).toBe(false);
      known.add(step.id);
    }
    expect(line.steps[line.steps.length - 1]!.amountCents).toBe(line.amountCents);
  }
}

function findLine(lines: readonly LineProvenance[], form: string, line: string): LineProvenance | undefined {
  return lines.find((entry) => entry.form === form && entry.line === line);
}

function requireLine(lines: readonly LineProvenance[], form: string, line: string): LineProvenance {
  const found = findLine(lines, form, line);
  if (!found) throw new Error(`missing ${form} line ${line}`);
  return found;
}

function makeInput(draft: Partial<TaxReturnInputDraft> & { taxYear: TaxYear }): TaxReturnInput {
  return TaxReturnInputSchema.parse({
    filingStatus: "single",
    stateCode: "TX",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 120_000_00, box2FedWithheldCents: 18_000_00 }],
    ...draft,
  });
}

describe("IRC 1341 Schedule 3 and Form 1040 payment provenance", () => {
  it("traces standalone IRC 1341 credit on Schedule 3 line 15 and Form 1040 lines 31, 32, and 33 with exact Glassbox row matching", () => {
    runProperty({
      name: "irc1341-standalone-schedule3-provenance",
      runs: 40,
      baseSeed: 0x134101,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const creditCents = rng.int(4_000, 15_000) * 100;
        const repaidAmountCents = creditCents + rng.int(5_000, 15_000) * 100;
        return { taxYear, creditCents, repaidAmountCents };
      },
      check: ({ taxYear, creditCents, repaidAmountCents }) => {
        const input = makeInput({ taxYear, irc1341Repayment: { repaidAmountCents, priorYearTaxReductionCents: creditCents } });
        const result = calculateReturn(structuredClone(input));
        expect(result.federal.irc1341?.method).toBe("credit");
        expect(result.federal.irc1341?.schedule3Line13zCreditCents).toBe(creditCents);

        const prov = buildReturnProvenance(input, result);
        checkDag(prov.federal);

        const s3Line15 = requireLine(prov.federal, "Schedule 3", "15");
        expect(s3Line15.amountCents).toBe(creditCents);
        const s3Fact = s3Line15.given.find((g) => g.source === "input.irc1341Repayment");
        expect(s3Fact?.amountCents).toBe(creditCents);
        const s3Final = s3Line15.steps[s3Line15.steps.length - 1]!;
        expect(s3Final.citation).toContain("Schedule 3 line 13b");
        expect(s3Final.citation).toContain("IRC §1341");

        const line31 = requireLine(prov.federal, "Form 1040", "31");
        expect(line31.amountCents).toBe(creditCents);
        expect(line31.given.some((g) => g.source === "input.irc1341Repayment")).toBe(true);

        const otherPaymentsLine = form1040LineLabels(taxYear).otherPayments;
        const line32 = requireLine(prov.federal, "Form 1040", otherPaymentsLine);
        expect(line32.amountCents).toBe(creditCents);
        expect(line32.given.some((g) => g.source === "input.irc1341Repayment")).toBe(true);

        const line33 = requireLine(prov.federal, "Form 1040", "33");
        expect(line33.amountCents).toBe(result.federal.totalPaymentsCents);
        const ircStep = line33.steps.find((s) => s.ruleId === "1040.33.irc1341");
        expect(ircStep?.amountCents).toBe(creditCents);
        expect(ircStep?.citation).toBe("Schedule 3 line 13b; IRC §1341");
        expect(line33.given.some((g) => g.source === "input.irc1341Repayment" && g.amountCents === creditCents)).toBe(true);
        expect(line33.steps.some((s) => s.ruleId === "1040.33.other")).toBe(false);
        expect(line33.assumed.some((a) => a.id.endsWith(":a:other-refundable") && a.amountCents === 0)).toBe(true);

        const groups = mirrorGroups(result, input);
        const s3Row = groups.find((g) => g.form === "Schedule 3")?.entries.find((e) => e.line === "15");
        expect(s3Row?.amountCents).toBe(creditCents);

        const index = buildTraceIndex([...prov.federal, ...Object.values(prov.states).flat()]);
        const matched = traceForRow(s3Row!, index);
        expect(matched?.form).toBe("Schedule 3");
        expect(matched?.line).toBe("15");
        expect(matched?.amountCents).toBe(creditCents);
      },
    });
  });

  it("combines excess Social Security and IRC 1341 on Schedule 3 line 15 and line 33 without residual overflow", () => {
    runProperty({
      name: "irc1341-combined-excess-ss-provenance",
      runs: 40,
      baseSeed: 0x134102,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const creditCents = rng.int(4_000, 12_000) * 100;
        const repaidAmountCents = creditCents + rng.int(5_000, 10_000) * 100;
        const extraSsCents = rng.int(500, 3_000) * 100;
        return { taxYear, creditCents, repaidAmountCents, extraSsCents };
      },
      check: ({ taxYear, creditCents, repaidAmountCents, extraSsCents }) => {
        const input = makeInput({
          taxYear,
          w2s: [
            {
              id: "w2-a",
              owner: "primary",
              employer: "Employer A",
              box1WagesCents: 130_000_00,
              box2FedWithheldCents: 18_000_00,
              box3SsWagesCents: 130_000_00,
              socialSecurityTaxWithheldCents: 8_060_00,
            },
            {
              id: "w2-b",
              owner: "primary",
              employer: "Employer B",
              box1WagesCents: 90_000_00,
              box2FedWithheldCents: 12_000_00,
              box3SsWagesCents: 90_000_00,
              socialSecurityTaxWithheldCents: 5_580_00 + extraSsCents,
            },
          ],
          irc1341Repayment: { repaidAmountCents, priorYearTaxReductionCents: creditCents },
        });
        const result = calculateReturn(structuredClone(input));
        const excessSsCents = result.federal.excessSocialSecurityCreditCents;
        expect(excessSsCents).toBeGreaterThan(0);
        expect(result.federal.irc1341?.schedule3Line13zCreditCents).toBe(creditCents);
        const expectedLine15 = excessSsCents + creditCents;

        const prov = buildReturnProvenance(input, result);
        checkDag(prov.federal);

        const s3Line15 = requireLine(prov.federal, "Schedule 3", "15");
        expect(s3Line15.amountCents).toBe(expectedLine15);
        expect(s3Line15.given.some((g) => g.source === "input.w2s" && g.amountCents === excessSsCents)).toBe(true);
        expect(s3Line15.given.some((g) => g.source === "input.irc1341Repayment" && g.amountCents === creditCents)).toBe(true);

        const line31 = requireLine(prov.federal, "Form 1040", "31");
        expect(line31.amountCents).toBe(expectedLine15);
        expect(line31.given.some((g) => g.source === "input.w2s")).toBe(true);

        const line33 = requireLine(prov.federal, "Form 1040", "33");
        expect(line33.steps.some((s) => s.ruleId === "1040.33.excess-ss" && s.amountCents === excessSsCents)).toBe(true);
        expect(line33.steps.some((s) => s.ruleId === "1040.33.irc1341" && s.amountCents === creditCents)).toBe(true);
        expect(line33.steps.some((s) => s.ruleId === "1040.33.other")).toBe(false);

        const groups = mirrorGroups(result, input);
        const s3Row = groups.find((g) => g.form === "Schedule 3")?.entries.find((e) => e.line === "15");
        expect(s3Row?.amountCents).toBe(expectedLine15);
        const index = buildTraceIndex([...prov.federal, ...Object.values(prov.states).flat()]);
        const matched = traceForRow(s3Row!, index);
        expect(matched?.amountCents).toBe(expectedLine15);
      },
    });
  });

  it("omits IRC 1341 payment facts on Schedule A deduction-path and zero-credit returns", () => {
    runProperty({
      name: "irc1341-zero-credit-and-deduction-provenance",
      runs: 40,
      baseSeed: 0x134103,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const mode = rng.pick(["none", "deduction", "below-threshold"] as const);
        const withExcessSs = rng.bool(0.5);
        const repaidAmountCents = mode === "deduction" ? rng.int(25_000, 40_000) * 100 : 2_000_00;
        return { taxYear, mode, withExcessSs, repaidAmountCents };
      },
      check: ({ taxYear, mode, withExcessSs, repaidAmountCents }) => {
        const w2s = withExcessSs
          ? [
              {
                id: "w2-a",
                owner: "primary" as const,
                employer: "Employer A",
                box1WagesCents: 130_000_00,
                box2FedWithheldCents: 18_000_00,
                box3SsWagesCents: 130_000_00,
                socialSecurityTaxWithheldCents: 8_060_00,
              },
              {
                id: "w2-b",
                owner: "primary" as const,
                employer: "Employer B",
                box1WagesCents: 90_000_00,
                box2FedWithheldCents: 12_000_00,
                box3SsWagesCents: 90_000_00,
                socialSecurityTaxWithheldCents: 6_500_00,
              },
            ]
          : [{ id: "w2-1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: 120_000_00, box2FedWithheldCents: 18_000_00 }];
        const input = makeInput({
          taxYear,
          w2s,
          ...(mode === "none" ? {} : { irc1341Repayment: { repaidAmountCents, priorYearTaxReductionCents: 100_00 } }),
        });
        const result = calculateReturn(structuredClone(input));
        expect(result.federal.irc1341?.schedule3Line13zCreditCents ?? 0).toBe(0);

        const prov = buildReturnProvenance(input, result);
        checkDag(prov.federal);

        const s3Line15 = findLine(prov.federal, "Schedule 3", "15");
        if (result.federal.excessSocialSecurityCreditCents > 0) {
          expect(s3Line15?.amountCents).toBe(result.federal.excessSocialSecurityCreditCents);
          expect(s3Line15?.given.some((g) => g.source === "input.irc1341Repayment")).toBe(false);
        } else {
          expect(s3Line15).toBeUndefined();
        }

        const line33 = requireLine(prov.federal, "Form 1040", "33");
        expect(line33.steps.some((s) => s.ruleId === "1040.33.irc1341")).toBe(false);
        expect(line33.given.some((g) => g.source === "input.irc1341Repayment")).toBe(false);
      },
    });
  });
});
