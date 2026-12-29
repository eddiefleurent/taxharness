import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const TEMPLATE = resolve(process.cwd(), "assets/forms/2025/states/md_502.pdf");

async function fillMd(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === "MD");
  if (!plan || !existsSync(TEMPLATE)) throw new Error("Missing Maryland plan or template");
  const filled = await fillStatePlanSpecs(
    plan,
    input,
    result,
    { md_502: readFileSync(TEMPLATE) },
    { includeForms: false, flatten: false, strict: true },
  );
  const entry = filled.entries[0];
  if (!entry) throw new Error("Missing Maryland PDF entry");
  return {
    result,
    unmapped: filled.unmappedFields,
    text: (field: string) => entry.readback.text[field] ?? "",
    checked: (field: string) => Boolean(entry.readback.checkboxes[field]),
    codes: ["Text Field 9", "Text Field 10", "Text Field 11", "Text Field 12"].map((field) => entry.readback.text[field] ?? ""),
    notices: entry.warnings.map((warning) => warning.split(":")[0]).filter((code) => code?.startsWith("MD_FORM_")),
  };
}

function wageDraft(wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 1_500_000,
        state: "MD",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 100_000,
      },
    ],
    ...extra,
  };
}

const itemizedDraft = (wagesDollars: number, stateTaxDollars: number) =>
  wageDraft(wagesDollars * 100, {
    filingStatus: "mfj",
    scheduleA: {
      stateAndLocalTaxesCents: stateTaxDollars * 100,
      realEstateTaxesCents: 800_000,
      mortgageInterestCents: 2_000_000,
      charitableCashCents: 500_000,
    },
  });

describe("Maryland Form 502 PDF completeness", () => {
  test("single Montgomery filer with Treasury interest, a capital gain and a balance due", async () => {
    const md = await fillMd(
      wageDraft(8_800_000, {
        form1099Ints: [{ id: "int1", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 300_000 }],
        capitalLots: [
          {
            id: "lot1",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Synthetic stock",
            dateAcquired: "2020-01-02",
            dateSold: "2025-03-04",
            proceedsCents: 2_000_000,
            costBasisCents: 1_000_000,
            term: "long",
          },
        ],
      }),
    );
    expect(md.unmapped).toEqual([]);
    expect(md.text("Physical Maryland County")).toBe("Montgomery");
    expect(md.text("Enter local tax rate")).toBe("320");
    expect(md.text("Enter 1a")).toBe("88000");
    expect(md.text("Enter 1b")).toBe("88000");
    expect(md.text("Enter 1c")).toBe("10000");
    expect(md.text("Enter 1dEnter 1d")).toBe("0");
    expect(md.text("Enter 13")).toBe("4600");
    expect(md.codes).toEqual(["ab", "hh", "", ""]);
    expect(md.checked("Check Box 15")).toBe(true);
    expect(md.checked("Check Box 18")).toBe(false);
    expect(md.text("Text Field 15")).toBe("1");
    expect(md.text("Enter A $")).toBe("1600");
    expect(md.text("Text Field 17")).toBe("1");
    expect(md.text("D. Enter Dollar Amount Total Exemptions (Add A, B and C.) ")).toBe("1600");
    expect(md.result.state.amountOwedCents).toBeGreaterThan(0);
    expect(md.notices).toEqual(["MD_FORM_502SU_REQUIRED", "MD_FORM_PV_REQUIRED"]);
  });

  test("joint filers with an age-65 spouse and two dependents complete exemption areas A through D", async () => {
    const md = await fillMd(
      wageDraft(12_000_000, {
        filingStatus: "mfj",
        primaryAge: 40,
        spouseAge: 67,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 8 }, { age: 10 }],
        },
      }),
    );
    expect([md.checked("Check Box 15"), md.checked("Check Box 18"), md.checked("Check Box 20"), md.checked("Check Box 21")]).toEqual([
      true,
      true,
      false,
      true,
    ]);
    expect([md.text("Text Field 15"), md.text("Enter A $")]).toEqual(["2", "6400"]);
    expect([md.text("B. Enter number exemptions checked B"), md.text("Enter B $ ")]).toEqual(["1", "1000"]);
    expect([md.text("Text Field 16"), md.text("Enter C $ ")]).toEqual(["2", "6400"]);
    expect([md.text("Text Field 17"), md.text("D. Enter Dollar Amount Total Exemptions (Add A, B and C.) ")]).toEqual(["5", "13800"]);
    expect(md.codes).toEqual(["", "", "", ""]);
    expect(md.notices).not.toContain("MD_FORM_502SU_REQUIRED");
  });

  test("itemizers report lines 17a-17c that reconcile to line 17 across phaseout incomes", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 400_000 }),
        fc.integer({ min: 1_000, max: 20_000 }),
        async (wagesDollars, stateTaxDollars) => {
          const md = await fillMd(itemizedDraft(wagesDollars, stateTaxDollars));
          const phaseout = Math.round(Math.max(0, wagesDollars - 200_000) * 0.075);
          const line17a = Number(md.text("Enter 17a "));
          expect(Number(md.text("Enter 17a  2"))).toBe(stateTaxDollars);
          expect(Number(md.text("Enter 17a  3"))).toBe(phaseout);
          expect(line17a - stateTaxDollars - phaseout).toBe(Number(md.text("Enter 17")));
          expect(Number(md.text("Enter 17"))).toBe(33_000 - phaseout);
        },
      ),
      { numRuns: 8 },
    );
  });

  test("itemizers keep line 17b non-negative and reconcile 17a - 17b - 17c to 17 in cents mode at a half-dollar phaseout", async () => {
    const md = await fillMd(
      wageDraft(20_000_667, {
        filingStatus: "mfj",
        roundingMode: "cents",
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          realEstateTaxesCents: 800_000,
          mortgageInterestCents: 2_000_000,
          charitableCashCents: 500_000,
        },
      }),
    );
    const line17a = Number(md.text("Enter 17a "));
    const line17b = Number(md.text("Enter 17a  2"));
    const line17c = Number(md.text("Enter 17a  3"));
    const line17 = Number(md.text("Enter 17"));
    expect(line17b).toBeGreaterThanOrEqual(0);
    expect(line17a - line17b - line17c).toBe(line17);
  });

  test("Social Security benefits are reported on line 11 and do not call for Form 502SU", async () => {
    const md = await fillMd(wageDraft(5_000_000, { ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }] }));
    expect(md.text("Enter 11")).toBe("17000");
    expect(md.text("Enter 13")).toBe("0");
    expect(md.codes).toEqual(["", "", "", ""]);
    expect(md.notices).not.toContain("MD_FORM_502SU_REQUIRED");
  });

  test("line 28 prints the digits after the decimal for flat county rates and leaves graduated counties blank", async () => {
    const expected = [
      ["Worcester", "225"],
      ["Carroll", "303"],
      ["Dorchester", "330"],
      ["Anne Arundel", ""],
    ] as const;
    for (const [mdCounty, digits] of expected) {
      const md = await fillMd(wageDraft(6_000_000, { mdCounty }));
      expect(md.text("Physical Maryland County")).toBe(mdCounty);
      expect(md.text("Enter local tax rate")).toBe(digits);
    }
  });
});
