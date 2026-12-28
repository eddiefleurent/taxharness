import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SCHEDULE_A_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import {
  FOREIGN_QDCG_ANCHOR,
  IA_SURTAX_ANCHOR,
  IN_COUNTY_ANCHOR,
  MCTMT_ZONE_ANCHOR,
  MD_COUNTY_ANCHOR,
  SCHEDULE_D_RATE_GAIN_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const dollars = (value: number): number => value * 100;

function base(state: TaxReturnInputDraft["state"], overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: state ?? "NC",
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(25_000),
        box3SsWagesCents: dollars(90_000),
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(3_000),
      },
    ],
    ...overrides,
  };
}

function readiness(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return { result, gate: filingReadiness(input, result) };
}

const reasonCodes = (input: TaxReturnInputDraft) => readiness(input).gate.reasons.map((reason) => reason.code);

describe("state and local tax blockers", () => {
  it("an MD county clears the MD local tax draft blocker to ready", () => {
    const initial = base("MD");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    const after = readiness({ ...initial, mdCounty: "Montgomery" });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    expect(after.gate.status).toBe("ready");
  });

  it("an IN county clears the IN county tax draft blocker to ready", () => {
    const initial = base("IN");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
    const after = readiness({ ...initial, inCounty: "Marion" });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
    expect(after.gate.status).toBe("ready");
  });

  it("an explicit IA surtax rate clears the IA local surtax draft blocker to ready", () => {
    const initial = base("IA");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    const afterZero = readiness({ ...initial, iaSchoolDistrictSurtaxRate: 0 });
    expect(afterZero.gate.reasons.map((reason) => reason.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(afterZero.gate.status).toBe("ready");
    const afterEms = readiness({ ...initial, iaEmsSurtaxRate: 0.01 });
    expect(afterEms.gate.reasons.map((reason) => reason.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(afterEms.gate.status).toBe("ready");
  });

  it("an MCTMT zone clears the NY MCTMT zone review for self-employment income", () => {
    const initial = base("NY", { scheduleCNetProfitCents: dollars(80_000) });
    expect(readiness(initial).result.warnings.map((warning) => warning.code)).toContain("NY_MCTMT_ZONE_REVIEW");
    const after = readiness({ ...initial, mctmtZone: "none" });
    expect(after.result.warnings.map((warning) => warning.code)).not.toContain("NY_MCTMT_ZONE_REVIEW");
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
  });

  it("confirming no Schedule D rate gain clears the Schedule D draft blocker to ready", () => {
    const initial = base("NC", { form4797Section1231GainCents: dollars(50_000) });
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    const after = readiness({ ...initial, scheduleDRateGainConfirmed: true });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    expect(after.gate.status).toBe("ready");
  });

  it("entering foreign qualified dividends clears the Form 1116 QDCG draft blocker to ready", () => {
    const initial = base("NC", {
      form1099Divs: [
        {
          id: "d1",
          payer: "Foreign Fund",
          box1aOrdinaryDividendsCents: dollars(25_000),
          box1bQualifiedDividendsCents: dollars(22_000),
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: dollars(500),
          foreignPassiveIncomeCents: dollars(25_000),
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
    });
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("FTC_FORM_1116_QDCG_ADJUSTMENT");
    const after = readiness({ ...initial, foreignQualifiedDividendsAndLtcgCents: dollars(22_000) });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("FTC_FORM_1116_QDCG_ADJUSTMENT");
    expect(after.gate.status).toBe("ready");
  });

  it("resolves every state-local blocker code to its field anchor", () => {
    const input = base("MD");
    expect(warningAnchor("IA_LOCAL_SURTAX_NOT_INCLUDED", input)).toBe(IA_SURTAX_ANCHOR);
    expect(warningAnchor("MD_LOCAL_INCOME_TAX_NOT_INCLUDED", input)).toBe(MD_COUNTY_ANCHOR);
    expect(warningAnchor("IN_COUNTY_INCOME_TAX_NOT_INCLUDED", input)).toBe(IN_COUNTY_ANCHOR);
    expect(warningAnchor("NY_MCTMT_NOT_CALCULATED", input)).toBe(MCTMT_ZONE_ANCHOR);
    expect(warningAnchor("NY_MCTMT_ZONE_REVIEW", input)).toBe(MCTMT_ZONE_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_QDCG_ADJUSTMENT", input, { section: "review-section-tech" })).toBe(FOREIGN_QDCG_ANCHOR);
    expect(warningAnchor("SCHEDULE_D_RATE_GAIN_REVIEW", input)).toBe(SCHEDULE_D_RATE_GAIN_ANCHOR);
    expect(warningAnchor("ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH", input)).toBe("review-section-tech");
    expect(warningAnchor("ISO_EXERCISES_INCOMPLETE_PRICES", input)).toBe("review-section-tech");
    expect(warningAnchor("FORM_1098_SCHEDULE_A_MISMATCH", input)).toBe(SCHEDULE_A_ANCHOR);
    expect(warningAnchor("FORM_1099C_FORM_982_MISMATCH", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099C_MIXED_BANKRUPTCY_CODES", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_ADB_MISMATCH", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_MIXED_ILLNESS_STATUS", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_MIXED_PAYMENT_TYPE", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_NONQUALIFIED_CONTRACT", input)).toBe("review-section-json-fields");
  });
});
