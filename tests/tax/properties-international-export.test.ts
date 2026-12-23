import { describe, expect, it } from "vitest";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040ManualSteps } from "../../src/tax/family-filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (n: number) => n * 100;

function draft(foreignWages: number, selfEmployment: number, accounts: number) {
  return {
    taxYear: 2025 as const,
    filingStatus: "mfj" as const,
    state: "none" as const,
    roundingMode: "cents" as const,
    w2s: [
      { id: "w", employer: "Overseas Employer GmbH", owner: "primary" as const, box1WagesCents: foreignWages, box2FedWithheldCents: 0 },
    ],
    scheduleCNetProfitCents: selfEmployment,
    scheduleCOwner: "spouse" as const,
    foreignEarnedIncome: [
      {
        owner: "primary" as const,
        qualifyingTest: "bona_fide_residence" as const,
        qualifyingDays: 365,
        foreignEarnedWagesCents: foreignWages,
        housingExpensesCents: dollars(40_000),
      },
      {
        owner: "spouse" as const,
        qualifyingTest: "physical_presence" as const,
        qualifyingDays: 365,
        physicalPresenceFullDays: 340,
        foreignSelfEmploymentIncomeCents: selfEmployment,
        housingExpensesCents: dollars(30_000),
      },
    ],
    foreignAssets: {
      assets: [
        {
          id: "Zurich Private Bank 0042",
          owner: "joint" as const,
          countryCode: "CH",
          maxValueCents: accounts,
          yearEndValueCents: accounts,
        },
        { id: "Tokyo Brokerage", owner: "spouse" as const, countryCode: "JP", maxValueCents: dollars(9_000), yearEndValueCents: 0 },
      ],
    },
  };
}

describe("international transfer sheet rows and filing steps", () => {
  it("lists Form 2555, Form 8938 and FinCEN 114 rows that match the engine and pass reconciliation", () => {
    runProperty({
      name: "international transfer rows",
      runs: 25,
      baseSeed: 0x7a11,
      generate: (rng) => ({
        wages: dollars(rng.int(20_000, 250_000)),
        se: dollars(rng.int(5_000, 180_000)),
        accounts: dollars(rng.pick([0, 5_000, 10_001, 450_000, 700_000])),
      }),
      check: ({ wages, se, accounts }) => {
        const result = calculateReturn(draft(wages, se, accounts));
        const lines = buildFilingTransferSheet(result);
        const byKey = new Map(lines.map((l) => [`${l.form}::${l.line}`, l.amountCents]));
        expect(new Set(lines.map((l) => `${l.form}::${l.line}`)).size).toBe(lines.length);
        const [primary, spouse] = result.federal.form2555?.people ?? [];
        expect(byKey.get("Form 2555 (taxpayer)::42")).toBe(primary?.foreignEarnedIncomeExclusionCents || undefined);
        expect(byKey.get("Form 2555 (spouse)::42")).toBe(spouse?.foreignEarnedIncomeExclusionCents || undefined);
        expect(byKey.get("Form 1040::Sch 1 L8d")).toBe(-(result.federal.form2555?.netExclusionCents ?? 0) || undefined);
        expect(byKey.get("Form 1040::Sch 1 L24j")).toBe(result.federal.form2555?.housingDeductionCents || undefined);
        const assets = result.federal.foreignAssets;
        expect(byKey.get("Form 8938::Year end")).toBe(assets?.form8938.required ? assets.form8938.yearEndValueCents : undefined);
        expect(byKey.get("FinCEN 114 (spouse)::Aggregate")).toBe(
          assets?.fbar.spouseRequired ? assets.fbar.spouseAggregateMaxCents : undefined,
        );
        expect(() => reconcileTransferSheet(result, lines)).not.toThrow();
      },
    });
  });

  it("asks for Form 2555, Form 8938, the Schedule B Part III answers and a separate FinCEN 114", () => {
    const result = calculateReturn(draft(dollars(90_000), dollars(60_000), dollars(700_000)));
    const steps = form1040ManualSteps(0, result.federal);
    const codes = steps.map((s) => s.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "FORM_2555_ATTACHMENT_REQUIRED",
        "FORM_8938_ATTACHMENT_REQUIRED",
        "SCHEDULE_B_PART_III_ANSWERS",
        "FINCEN_114_SEPARATE_FILING",
      ]),
    );
    const partThree = steps.find((s) => s.code === "SCHEDULE_B_PART_III_ANSWERS")?.message ?? "";
    expect(partThree).toContain("line 7a foreign account Yes");
    expect(partThree).toContain("FinCEN Form 114 required Yes");
    expect(partThree).toContain("line 7b countries CH, JP");
    expect(partThree).toContain("line 8 foreign trust No");
    const small = calculateReturn(draft(dollars(90_000), dollars(60_000), dollars(500)));
    const smallCodes = form1040ManualSteps(0, small.federal).map((s) => s.code);
    expect(smallCodes).not.toContain("FORM_8938_ATTACHMENT_REQUIRED");
    expect(smallCodes).not.toContain("FINCEN_114_SEPARATE_FILING");
  });

  it("keeps employer, account and institution names out of every MCP export, calculation and readiness output", () => {
    const base = draft(dollars(150_000), dollars(80_000), dollars(500_000));
    const input = TaxReturnInputSchema.parse({
      ...base,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      reviewedWarnings: ["FOREIGN_FORM_8938_REQUIRED"],
      w2s: base.w2s.map((w) => ({ ...w, box2FedWithheldCents: dollars(60_000) })),
    });
    for (const tool of ["taxharness_txf", "taxharness_transfer_sheet", "taxharness_calculate", "taxharness_validate"]) {
      const out = dispatchToolCall(tool, { input });
      expect(out.isError).toBeUndefined();
      const text = JSON.stringify(out);
      for (const secret of ["Overseas Employer", "Zurich Private Bank", "Tokyo Brokerage"]) expect(text).not.toContain(secret);
    }
  });
});
