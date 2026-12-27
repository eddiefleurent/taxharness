import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { toolCategory } from "../../src/mcp/tool-discovery.js";
import { rankTools } from "../../src/mcp/tool-search.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { planInterview } from "../../src/tax/interview/plan.js";
import { SCHEDULE_A_ANCHOR, SCHEDULE_E_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";
import { cents, kids, pension, wage } from "../helpers/carolinas-helpers.js";

const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "NC", w2s: [wage("primary", "NC", 80_000, 3_000)] };
const federalCodes = (draft: TaxReturnInputDraft) => calculateReturn(draft).warnings.map(({ code }) => code);
const buildingFrom = (placedInServiceDate: string, activityIndex = 0) => ({
  assets: [
    {
      description: "Building",
      activity: "scheduleE" as const,
      activityIndex,
      costBasisCents: cents(152_000),
      placedInServiceDate,
      recoveryPeriodYears: 27.5 as const,
    },
  ],
});
const rental = (extra: object = {}): TaxReturnInputDraft => ({
  ...base,
  scheduleEProperties: [{ id: "p1", rentsReceivedCents: cents(18_000), repairsCents: cents(700), ...extra }],
});

describe("rental property prompts", () => {
  it("points out a rental with rent and no depreciation, and stops once depreciation is there or cannot apply", () => {
    const unlinked = buildingFrom("1990-06-12");
    for (const asset of unlinked.assets) Reflect.deleteProperty(asset, "activityIndex");
    const yearOnly = {
      assets: buildingFrom("1990-06-12").assets.map(({ placedInServiceDate, ...asset }) => ({
        ...asset,
        placedInServiceYear: Number(placedInServiceDate.slice(0, 4)),
      })),
    };
    for (const missing of [
      rental(),
      rental({ expensesCents: cents(2_400) }),
      rental({ otherExpensesCents: cents(2_400) }),
      { ...rental(), form4562: buildingFrom("2026-03-12") },
      { ...rental(), form4562: unlinked },
    ]) {
      expect(federalCodes(missing)).toContain("RENTAL_DEPRECIATION_NOT_ENTERED");
    }
    const secondOnly = { ...rental(), form4562: buildingFrom("2021-06-12", 1) };
    secondOnly.scheduleEProperties = [...(rental().scheduleEProperties ?? []), { id: "p2", rentsReceivedCents: cents(9_000) }];
    expect(calculateReturn(secondOnly).warnings.filter(({ code }) => code === "RENTAL_DEPRECIATION_NOT_ENTERED")).toHaveLength(1);
    expect(calculateReturn({ ...rental(), form4562: buildingFrom("1990-06-12") }).federal.form4562?.scheduleEDepreciationCents).toBe(0);
    for (const settled of [
      rental({ depreciationCents: cents(5_527) }),
      rental({ propertyType: "5" }),
      rental({ rentsReceivedCents: 0, royaltiesReceivedCents: cents(900), isRoyalty: true }),
      { ...rental(), form4562: buildingFrom("2021-06-12") },
      { ...rental({ expensesCents: cents(2_400) }), form4562: buildingFrom("1990-06-12") },
      { ...rental(), form4562: yearOnly },
      base,
    ]) {
      expect(federalCodes(settled)).not.toContain("RENTAL_DEPRECIATION_NOT_ENTERED");
    }
  });

  it("labels Schedule 1 line 5 as rental income too", () => {
    const row = buildFilingTransferSheet(calculateReturn(rental())).find(({ line }) => line === "Sch 1 L5");
    expect(row?.label).toMatch(/^Rental, royalty, partnership/);
    expect(row?.amountCents).toBe(cents(17_300));
  });

  it("asks about rentals after other income and lists what to enter", () => {
    const answers = { states: "no", household: "no", jobs: "1", banks: "0", other: "yes" };
    expect(planInterview(base, answers).next).toBe("rental");
    expect(planInterview(base, { ...answers, other: "no" }).questions.map(({ id }) => id)).not.toContain("rental");
    expect(planInterview(rental(), { ...answers, rental: "yes" }).review.join(" ")).toContain("scheduleEProperties");
  });
});

describe("review links", () => {
  it.each([
    ["RENTAL_DEPRECIATION_NOT_ENTERED", rental(), SCHEDULE_E_ANCHOR],
    ["SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED", { ...base, scheduleA: { mortgageInterestCents: cents(19_000) } }, SCHEDULE_A_ANCHOR],
  ] as const)("opens the editor that fixes %s", (code, draft, anchor) => {
    const warning = calculateReturn(draft).warnings.find((entry) => entry.code === code);
    expect(warning?.code).toBe(code);
    expect(warningAnchor(code, draft, warning?.target)).toBe(anchor);
  });
});

describe("pension prompt", () => {
  it("asks whether a pension is from the military or government until the 1099-R says so", () => {
    const ids = (draft: TaxReturnInputDraft) => planInterview(draft).questions.map(({ id }) => id);
    expect(ids({ ...base, form1099Rs: [pension(18_000)] })).toContain("governmentPension");
    expect(ids({ ...base, form1099Rs: [pension(18_000, { governmentRetirementType: "other" })] })).not.toContain("governmentPension");
    expect(ids({ ...base, form1099Rs: [pension(18_000, { iraSepSimple: true })] })).not.toContain("governmentPension");
    expect(ids(base)).not.toContain("governmentPension");
  });

  it.each(["military retirement", "rental property", "nonresident state"])("tool search finds something for %s", (query) => {
    expect(rankTools(resolveStdioTools(false), query, toolCategory).length).toBeGreaterThan(0);
  });
});

describe("state tax prompts", () => {
  const itemizer = (extra: object = {}): TaxReturnInputDraft => ({
    ...base,
    scheduleA: { mortgageInterestCents: cents(19_000), ...extra },
  });

  it("suggests W-2 state withholding when Schedule A line 5a is empty", () => {
    const warning = calculateReturn(itemizer()).warnings.find(({ code }) => code === "SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");
    expect(warning?.message).toContain("$3,000");
    for (const draft of [
      itemizer({ stateAndLocalTaxesCents: cents(3_000) }),
      itemizer({ stateAndLocalGeneralSalesTaxCents: cents(1_100) }),
      { ...itemizer(), w2s: [wage("primary", "TX", 80_000)] },
      base,
    ]) {
      expect(federalCodes(draft)).not.toContain("SCHEDULE_A_STATE_WITHHOLDING_NOT_ENTERED");
    }
  });

  it("names the fields to fill when W-2s report two states", () => {
    const draft: TaxReturnInputDraft = {
      ...base,
      state: "SC",
      filingStatus: "mfj",
      w2s: [wage("primary", "NC", 68_000), wage("spouse", "SC", 41_000)],
      ...kids(4),
    };
    const reason = filingReadiness(draft, calculateReturn(draft)).reasons.find(
      ({ code }) => code === "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
    );
    expect(reason?.message).toContain("partYearStates");
    expect(reason?.message).toContain("stateSourceIncomeCents");
  });
});
