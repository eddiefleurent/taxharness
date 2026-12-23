import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CASH_MD_ORACLE_CASES, CASH_MD_TRAINING_SOURCES } from "../helpers/cash-md-oracles.js";

describe("CASH MD VITA training sources and oracle scenarios (TY2025 & TY2026 Practice)", () => {
  it("pins official CASH MD training page URLs and SHA-256 digests for all 7 keyed scenarios", () => {
    expect(CASH_MD_TRAINING_SOURCES.trainingPageUrl).toBe("https://cashmd.org/volunteer-resources/training-materials/");
    expect(CASH_MD_TRAINING_SOURCES.scenarios).toHaveLength(7);

    const ids = new Set<string>();
    for (const source of CASH_MD_TRAINING_SOURCES.scenarios) {
      expect(source.scenarioUrl.startsWith("https://cashmd.org/wp-content/uploads/")).toBe(true);
      expect(source.answerKeyUrl.startsWith("https://cashmd.org/wp-content/uploads/")).toBe(true);
      expect(source.scenarioSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(source.answerKeySha256).toMatch(/^[0-9a-f]{64}$/);
      expect(source.formTaxYear).toBe(2025);
      ids.add(source.id);
    }

    expect(ids.size).toBe(7);
    expect(CASH_MD_ORACLE_CASES.map((c) => c.id)).toEqual(CASH_MD_TRAINING_SOURCES.scenarios.map((s) => s.id));
  });

  for (const item of CASH_MD_ORACLE_CASES) {
    it(`evaluates ${item.id} (${item.taxpayer}) with empty invariants, exact federal lines, and MD 502 estimate`, () => {
      const parsed = TaxReturnInputSchema.parse(item.draft);
      const result = calculateReturn(parsed);
      const f = result.federal;

      expect(result.invariants).toEqual([]);
      expect(f.taxYear).toBe(2025);

      const actualFederal = {
        agiCents: f.agiCents,
        deductionCents: f.deductionCents,
        qbiDeductionCents: f.qbiDeductionCents,
        obbbDeductionsCents: f.obbbDeductionsCents,
        taxableIncomeCents: f.taxableIncomeCents,
        incomeTaxCents: f.incomeTaxCents,
        childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
        childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
        educationNonrefundableCreditCents: f.educationNonrefundableCreditCents,
        seTaxCents: f.seTaxCents,
        earlyDistributionPenaltyCents: f.earlyDistributionPenaltyCents,
        form4137TipTaxCents: 0,
        totalTaxCents: f.totalTaxCents,
        totalWithheldCents: f.totalWithheldCents,
        earnedIncomeCreditCents: f.earnedIncomeCreditCents,
        additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
        educationRefundableCreditCents: f.educationRefundableCreditCents,
        netPremiumTaxCreditCents: f.netPremiumTaxCreditCents,
        totalPaymentsCents: f.totalPaymentsCents,
        refundOrOwedCents: f.refundOrOwedCents,
      };

      expect(actualFederal).toEqual(item.expectedEngineFederal);
      expect(f.refundOrOwedCents).toBe(f.totalPaymentsCents - f.totalTaxCents);

      if (item.federalGaps.length === 0) {
        expect(actualFederal).toEqual(item.publishedKeyFederal);
      } else {
        for (const gap of item.federalGaps) {
          expect(gap.reason.length).toBeGreaterThan(10);
          const actualField = actualFederal[gap.field as keyof typeof actualFederal];
          const keyField = item.publishedKeyFederal[gap.field as keyof typeof item.publishedKeyFederal];
          expect(actualField - keyField).toBe(gap.engineMinusKeyCents);
        }
      }

      expect(result.state.code).toBe("MD");
      expect(result.state.status).toBe("calculated");
      expect(result.state.formName).toBe("Form 502");
      expect(result.state.warnings.map((w) => w.code)).toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");

      const mdLine = (lineNum: string) => result.state.lines.find((l) => l.line === lineNum)?.amountCents;
      expect(mdLine("1")).toBe(item.expectedEngineMd502.federalAgiLineCents);
      expect(mdLine("17")).toBe(item.expectedEngineMd502.deductionCents);
      expect(mdLine("19")).toBe(item.expectedEngineMd502.personalExemptionsCents);
      expect(result.state.taxableIncomeCents).toBe(item.expectedEngineMd502.taxableIncomeCents);
      expect(result.state.totalTaxCents).toBe(item.expectedEngineMd502.totalTaxCents);
      expect(result.state.withholdingCents).toBe(item.expectedEngineMd502.withholdingCents);
      expect(result.state.refundCents).toBe(item.expectedEngineMd502.refundCents);
      expect(result.state.amountOwedCents).toBe(item.expectedEngineMd502.amountOwedCents);
      expect(item.mdStateGapReason.length).toBeGreaterThan(10);
      expect(item.publishedKeyMd502.mdWithheldCents).toBe(result.state.withholdingCents);
    });
  }
});
