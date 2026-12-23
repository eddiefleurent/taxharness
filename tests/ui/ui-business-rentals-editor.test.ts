import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { BusinessRentalsEditor } from "../../src/ui/review/BusinessRentalsEditor.js";
import {
  addScheduleCBusiness,
  addScheduleEProperty,
  businessSummary,
  removeScheduleCBusiness,
  removeScheduleEProperty,
  setQbiFlag,
  setQbiMoney,
  setScheduleCNumber,
  setScheduleENumber,
  updateScheduleCBusiness,
  updateScheduleEProperty,
  validateBusinesses,
} from "../../src/ui/review/business-edits.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import {
  JSON_BACKED_REVIEW_ANCHORS,
  QBI_ANCHOR,
  SCHEDULE_C_ANCHOR,
  SCHEDULE_E_ANCHOR,
} from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const SINGLE_2025_STANDARD_CENTS = dollars(15_750);
const SE_EARNINGS_FACTOR = 0.9235;
const SE_TAX_RATE = 0.153;

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [],
};

function withBusinessAndRental(receipts: number, supplies: number, rents: number, interest: number): TaxReturnInputDraft {
  const business = setScheduleCNumber(
    setScheduleCNumber(addScheduleCBusiness(BASE), 0, "grossReceiptsCents", receipts),
    0,
    "suppliesCents",
    supplies,
  );
  return setScheduleENumber(
    setScheduleENumber(addScheduleEProperty(business), 0, "rentsReceivedCents", rents),
    0,
    "mortgageInterestCents",
    interest,
  );
}

function summaryOf(input: TaxReturnInputDraft) {
  const summary = businessSummary(calculateReturn(input));
  if (!summary) throw new Error("expected a business summary");
  return summary;
}

describe("Schedule C, Schedule E and QBI edits", () => {
  it("adds, edits and removes businesses and rentals without leaving empty lists behind", () => {
    const input = withBusinessAndRental(dollars(50_000), dollars(10_000), dollars(12_000), dollars(3_000));
    expect(input.scheduleCBusinesses?.[0]).toMatchObject({ businessName: "Business 1", grossReceiptsCents: dollars(50_000) });
    expect(input.scheduleEProperties?.[0]).toMatchObject({ name: "Rental 1", rentsReceivedCents: dollars(12_000) });
    expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
    const renamed = updateScheduleEProperty(updateScheduleCBusiness(input, 0, { businessName: "Studio" }), 0, { propertyType: "3" });
    expect(renamed.scheduleCBusinesses?.[0]?.businessName).toBe("Studio");
    expect(renamed.scheduleEProperties?.[0]?.propertyType).toBe("3");
    expect(setScheduleCNumber(input, 0, "suppliesCents", undefined).scheduleCBusinesses?.[0]).not.toHaveProperty("suppliesCents");
    const empty = removeScheduleEProperty(removeScheduleCBusiness(input, 0), 0);
    expect("scheduleCBusinesses" in empty).toBe(false);
    expect("scheduleEProperties" in empty).toBe(false);
    const qbi = setQbiMoney(setQbiFlag(input, "qbiIsSstb", true), "qbiUbiaCents", dollars(80_000));
    expect(qbi.qbiIsSstb).toBe(true);
    expect(qbi.qbiUbiaCents).toBe(dollars(80_000));
    expect(setQbiMoney(qbi, "qbiUbiaCents", undefined)).not.toHaveProperty("qbiUbiaCents");
  });

  it("flags negative amounts, an oversized home office and more than a year of rental days", () => {
    const draft: TaxReturnInputDraft = {
      ...BASE,
      scheduleCBusinesses: [{ businessName: "Shop", grossReceiptsCents: -1, homeTotalSquareFeet: 1_000, homeBusinessSquareFeet: 1_200 }],
      scheduleEProperties: [{ name: "Cabin", fairRentalDays: 300, personalUseDays: 90 }],
    };
    expect(validateBusinesses(draft)).toEqual([
      { anchor: "review-record-scheduleCBusinesses-0", message: "Shop: amounts cannot be negative." },
      { anchor: "review-record-scheduleCBusinesses-0", message: "Shop: the business area is larger than the whole home." },
      { anchor: "review-record-scheduleEProperties-0", message: "Cabin: rental and personal-use days add up to more than a year." },
    ]);
    expect(validateBusinesses(withBusinessAndRental(dollars(1_000), 0, dollars(1_000), 0))).toEqual([]);
  });
});

describe("live Schedule C, SE tax, Schedule E and QBI recalculation", () => {
  it("matches independent Schedule SE, Schedule E and 20% QBI oracles", () => {
    const summary = summaryOf(withBusinessAndRental(dollars(50_000), dollars(10_000), dollars(12_000), dollars(3_000)));
    const netProfit = dollars(40_000);
    expect(summary.scheduleCNetProfitCents).toBe(netProfit);
    const seTax = netProfit * SE_EARNINGS_FACTOR * SE_TAX_RATE;
    expect(Math.abs(summary.seTaxCents - seTax)).toBeLessThanOrEqual(2);
    expect(summary.scheduleEIncomeCents).toBe(dollars(9_000));
    const agi = netProfit + dollars(9_000) - seTax / 2;
    const qbiOracle = 0.2 * Math.min(netProfit - seTax / 2, agi - SINGLE_2025_STANDARD_CENTS);
    expect(Math.abs(summary.qbiDeductionCents - qbiOracle)).toBeLessThanOrEqual(2);
  });

  it("Property: more gross receipts never lowers SE tax or the QBI deduction", () => {
    runProperty({
      name: "Schedule C receipts monotonicity",
      runs: 25,
      baseSeed: 0x5c4e_c001,
      generate: (rng) => ({ receipts: rng.int(dollars(1_000), dollars(150_000)), extra: rng.int(0, dollars(20_000)) }),
      check: ({ receipts, extra }) => {
        const lower = summaryOf(withBusinessAndRental(receipts, 0, 0, 0));
        const higher = summaryOf(withBusinessAndRental(receipts + extra, 0, 0, 0));
        expect(higher.scheduleCNetProfitCents - lower.scheduleCNetProfitCents).toBe(extra);
        expect(higher.seTaxCents).toBeGreaterThanOrEqual(lower.seTaxCents);
        expect(higher.qbiDeductionCents).toBeGreaterThanOrEqual(lower.qbiDeductionCents);
      },
    });
  });
});

describe("business and rentals editor rendering and routing", () => {
  it("renders anchored Schedule C, Schedule E and QBI sections and stops routing to the JSON fallback", () => {
    const input = withBusinessAndRental(dollars(50_000), 0, dollars(12_000), 0);
    const result = calculateReturn(input);
    const html = renderToStaticMarkup(createElement(BusinessRentalsEditor, { input, result, onChange: () => undefined }));
    for (const id of [
      "review-section-business-rentals",
      SCHEDULE_C_ANCHOR,
      SCHEDULE_E_ANCHOR,
      QBI_ANCHOR,
      "review-record-scheduleCBusinesses-0",
      "review-record-scheduleEProperties-0",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain("Gross receipts or sales");
    expect(html).toContain("specified service trade or business (SSTB)");
    expect(html).toContain(`data-testid="business-summary-qbi" data-cents="${result.federal.qbiDeductionCents}"`);
    expect(html).not.toContain("Whose business");
    expect(
      renderToStaticMarkup(createElement(BusinessRentalsEditor, { input: { ...input, filingStatus: "mfj" }, onChange: () => undefined })),
    ).toContain("Whose business");
    for (const anchor of ["review-section-business-rentals", SCHEDULE_C_ANCHOR, SCHEDULE_E_ANCHOR, QBI_ANCHOR]) {
      expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain(anchor);
    }
    expect(warningAnchor("FORM_8995_REQUIRED", input)).toBe(QBI_ANCHOR);
    expect(warningAnchor("SCHEDULE_E_REQUIRED", input)).toBe(SCHEDULE_E_ANCHOR);
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    for (const id of ["review-section-business-rentals", "review-record-scheduleCBusinesses-0", "review-record-scheduleEProperties-0"]) {
      expect(inspector.split(`id="${id}"`).length - 1).toBe(1);
    }
  });
});
