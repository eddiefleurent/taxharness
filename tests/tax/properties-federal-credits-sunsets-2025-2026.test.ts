import { describe, expect, it } from "vitest";
import { calculateEarnedIncomeCredit } from "../../src/tax/core/eic.js";
import { computeForm2441RatePercent } from "../../src/tax/core/form-2441.js";
import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.js";
import { applicableFigureBpsFor } from "../../src/tax/core/form-8962-params.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { AdoptionCreditInputSchema, Form5695InputSchema } from "../../src/tax/core/schemas-individual-breaks.js";
import { calculateDependentCredits } from "../../src/tax/dependent-credits.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm5695PartI, calculateForm5695PartII } from "../../src/tax/form-5695.js";
import { calculateTentativeForm6251 } from "../../src/tax/form-6251.js";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.js";
import { calculateAdoptionCredit, calculateSaversCredit } from "../../src/tax/individual-credits.js";

const d = (dollars: number): number => dollars * 100;
const math = makeLineMath("cents");

describe("Form 5695: 2025 IRA caps vs 2026 OBBBA repeal of sections 25C and 25D", () => {
  it("applies the 2025 section 25C caps: $1,200 general bucket and separate $2,000 heat pump cap", () => {
    const input = Form5695InputSchema.parse({ insulationAndAirSealingCostCents: d(10_000), heatPumpCostCents: d(10_000) });
    const result = calculateForm5695PartII(input, taxParamsFor(2025, "single"), d(100_000), math)!;
    expect(result.result.insulationCreditCents).toBe(d(1_200));
    expect(result.result.generalBucketCappedCents).toBe(d(1_200));
    expect(result.result.heatPumpAndBiomassCreditCents).toBe(d(2_000));
    expect(result.result.creditCents).toBe(d(3_200));
  });

  it("applies the 30 percent section 25D credit in 2025", () => {
    const input = Form5695InputSchema.parse({ solarElectricCostCents: d(20_000) });
    const result = calculateForm5695PartI(input, taxParamsFor(2025, "single"), d(100_000), math)!;
    expect(result.result.cleanEnergyCreditCents).toBe(d(6_000));
    expect(result.result.creditCents).toBe(d(6_000));
    expect(result.result.carryforwardToNextYearCents).toBe(0);
  });

  it("zeroes new 2026 section 25C and 25D property under P.L. 119-21 but preserves the section 25D carryforward", () => {
    const partIInput = Form5695InputSchema.parse({ solarElectricCostCents: d(20_000), priorYearCarryforwardCents: d(3_000) });
    const partI = calculateForm5695PartI(partIInput, taxParamsFor(2026, "single"), d(10_000), math)!;
    expect(partI.result.cleanEnergyCreditCents).toBe(0);
    expect(partI.result.creditCents).toBe(d(3_000));
    expect(partI.result.carryforwardToNextYearCents).toBe(0);
    expect(partI.warnings.some((w) => w.code === "FORM_5695_PART_I_REPEALED_2026")).toBe(true);
    const partIIInput = Form5695InputSchema.parse({ insulationAndAirSealingCostCents: d(10_000), heatPumpCostCents: d(10_000) });
    const partII = calculateForm5695PartII(partIIInput, taxParamsFor(2026, "single"), d(10_000), math)!;
    expect(partII.result.creditCents).toBe(0);
    expect(partII.result.tentativeCreditCents).toBe(0);
    expect(partII.warnings.some((w) => w.code === "FORM_5695_PART_II_REPEALED_2026")).toBe(true);
    const repealMessage = partI.warnings.find((w) => w.code === "FORM_5695_PART_I_REPEALED_2026")!.message;
    expect(repealMessage).toContain("terminated");
    expect(repealMessage).toContain("not allowed for expenditures made after December 31, 2025");
    expect(repealMessage).toContain("P.L. 119-21 section 70506");
    expect(repealMessage).toContain("original installation");
    expect(repealMessage).toContain("section 25D(e)(8)(A)");
    expect(repealMessage).toContain("section 25D(e)(8)(B)");
    expect(repealMessage).toContain("construction or reconstruction");
    expect(repealMessage).toContain("when original use begins");
    expect(repealMessage).not.toContain("repealed for property placed in service after");
  });

  it("carries forward only the portion of a 2026 section 25D prior-year carryforward above the tax limit", () => {
    const input = Form5695InputSchema.parse({ priorYearCarryforwardCents: d(3_000) });
    const result = calculateForm5695PartI(input, taxParamsFor(2026, "single"), d(1_000), math)!;
    expect(result.result.priorYearCarryforwardCents).toBe(d(3_000));
    expect(result.result.totalAvailableCents).toBe(d(3_000));
    expect(result.result.creditCents).toBe(d(1_000));
    expect(result.result.carryforwardToNextYearCents).toBe(d(2_000));
    expect(result.warnings.some((w) => w.code === "FORM_5695_PART_I_CARRYFORWARD")).toBe(true);
  });
});

describe("Form 8962: 2026 return of the 400 percent cliff, statutory table, and uncapped repayment", () => {
  const annual = (enrollment: number, slcsp: number, aptc: number) => ({
    enrollmentPremiumsCents: d(enrollment),
    slcspCents: d(slcsp),
    aptcCents: d(aptc),
  });

  it("matches the Rev. Proc. 2025-25 statutory applicable-figure anchors for 2026", () => {
    expect(applicableFigureBpsFor(2026, 100)).toBe(210);
    expect(applicableFigureBpsFor(2026, 132)).toBe(210);
    expect(applicableFigureBpsFor(2026, 133)).toBe(314);
    expect(applicableFigureBpsFor(2026, 150)).toBe(419);
    expect(applicableFigureBpsFor(2026, 200)).toBe(660);
    expect(applicableFigureBpsFor(2026, 250)).toBe(844);
    expect(applicableFigureBpsFor(2026, 300)).toBe(996);
    expect(applicableFigureBpsFor(2026, 400)).toBe(996);
    expect(applicableFigureBpsFor(2026, 401)).toBeNull();
  });

  it("allows the credit at exactly 400 percent of FPL in 2026 and denies it one dollar above", () => {
    const input = Form8962InputSchema.parse({ familySize: 1, annual: annual(12_000, 12_000, 0) });
    const atCliff = calculateForm8962(input, taxParamsFor(2026, "single"), d(62_600), 0, math).result;
    expect(atCliff.fplPercent).toBe(400);
    expect(atCliff.eligible).toBe(true);
    expect(atCliff.cliffIneligible).toBe(false);
    expect(atCliff.annualContributionCents).toBe(623_496);
    expect(atCliff.totalPtcCents).toBe(d(12_000) - 623_496);
    const above = calculateForm8962(input, taxParamsFor(2026, "single"), d(62_601), 0, math).result;
    expect(above.eligible).toBe(false);
    expect(above.cliffIneligible).toBe(true);
    expect(above.totalPtcCents).toBe(0);
  });

  it("repays excess APTC in full in 2026 but applies the Table 5 cap in 2025 at the same 200 percent of FPL", () => {
    const input2026 = Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) });
    const r2026 = calculateForm8962(input2026, taxParamsFor(2026, "single"), d(31_300), 0, math).result;
    expect(r2026.annualContributionCents).toBe(206_580);
    expect(r2026.totalPtcCents).toBe(d(6_000));
    expect(r2026.excessAptcCents).toBe(d(6_000));
    expect(r2026.repaymentCapCents).toBeNull();
    expect(r2026.excessAptcRepaymentCents).toBe(d(6_000));
    const input2025 = Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) });
    const r2025 = calculateForm8962(input2025, taxParamsFor(2025, "single"), d(30_120), 0, math).result;
    expect(r2025.annualContributionCents).toBe(60_240);
    expect(r2025.excessAptcCents).toBe(d(6_000));
    expect(r2025.repaymentCapCents).toBe(d(975));
    expect(r2025.excessAptcRepaymentCents).toBe(d(975));
  });

  it("applies the 2025 Table 5 other-filer caps to HoH and MFS, and full 2026 repayment to MFS", () => {
    const hoh200 = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) }),
      taxParamsFor(2025, "hoh"),
      d(30_120),
      0,
      math,
    ).result;
    expect(hoh200.fplPercent).toBe(200);
    expect(hoh200.repaymentCapCents).toBe(d(1_950));
    expect(hoh200.excessAptcRepaymentCents).toBe(d(1_950));
    const hoh150 = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) }),
      taxParamsFor(2025, "hoh"),
      d(22_590),
      0,
      math,
    ).result;
    expect(hoh150.fplPercent).toBe(150);
    expect(hoh150.repaymentCapCents).toBe(d(750));
    const hoh350 = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) }),
      taxParamsFor(2025, "hoh"),
      d(52_710),
      0,
      math,
    ).result;
    expect(hoh350.fplPercent).toBe(350);
    expect(hoh350.repaymentCapCents).toBe(d(3_250));
    expect(hoh350.excessAptcRepaymentCents).toBe(d(3_250));
    const mfsInput = Form8962InputSchema.parse({ familySize: 1, annual: annual(6_000, 12_000, 12_000) });
    const mfsFull = (year: 2025 | 2026, agi: number) => calculateForm8962(mfsInput, taxParamsFor(year, "mfs"), agi, 0, math);
    const mfs2025Full = mfsFull(2025, d(30_120));
    const { mfsIneligible: i25, totalPtcCents: p25, repaymentCapCents: c25, excessAptcRepaymentCents: e25 } = mfs2025Full.result;
    expect([i25, p25, c25, e25]).toEqual([true, 0, d(1_950), d(1_950)]);
    expect(mfs2025Full.warnings.find((w) => w.code === "FORM_8962_MFS_INELIGIBLE")?.message).toContain("Table 5 repayment limitation");
    const mfs2026Full = mfsFull(2026, d(31_300));
    const { mfsIneligible: i26, fplPercent: f26, repaymentCapCents: c26, excessAptcRepaymentCents: e26 } = mfs2026Full.result;
    expect([i26, f26, c26, e26]).toEqual([true, 200, null, d(12_000)]);
    const mfs2026Warning = mfs2026Full.warnings.find((w) => w.code === "FORM_8962_MFS_INELIGIBLE")?.message ?? "";
    expect(mfs2026Warning.includes("repaid in full")).toBe(true);
    expect(mfs2026Warning.includes("subject to the Table 5 repayment limitation")).toBe(false);
  });

  it("keeps the 2025 IRA enhanced 8.5 percent figure above 400 percent of FPL", () => {
    expect(applicableFigureBpsFor(2025, 450)).toBe(850);
    const input = Form8962InputSchema.parse({ familySize: 1, annual: annual(12_000, 12_000, 0) });
    const r2025 = calculateForm8962(input, taxParamsFor(2025, "single"), d(67_770), 0, math).result;
    expect(r2025.cliffIneligible).toBe(false);
    expect(r2025.eligible).toBe(true);
  });
});

describe("Form 2441: 2025 legacy rate vs 2026 OBBBA 50 percent two-stage phase-down", () => {
  it("applies the pre-2026 single phase-down from 35 percent by 1 point per $2,000 over $15,000 to the 20 percent floor", () => {
    const cfg = taxParamsFor(2025, "single").federal.form2441.single;
    expect(computeForm2441RatePercent(d(15_000), cfg)).toBe(35);
    expect(computeForm2441RatePercent(d(15_001), cfg)).toBe(34);
    expect(computeForm2441RatePercent(d(43_000), cfg)).toBe(21);
    expect(computeForm2441RatePercent(d(43_001), cfg)).toBe(20);
    expect(computeForm2441RatePercent(d(500_000), cfg)).toBe(20);
  });

  it("applies the 2026 two-stage schedule for non-joint filers: 50 to 35 plateau to $75,000, then to 20 percent", () => {
    const cfg = taxParamsFor(2026, "single").federal.form2441.single;
    expect(computeForm2441RatePercent(d(15_000), cfg)).toBe(50);
    expect(computeForm2441RatePercent(d(17_000), cfg)).toBe(49);
    expect(computeForm2441RatePercent(d(43_000), cfg)).toBe(36);
    expect(computeForm2441RatePercent(d(45_000), cfg)).toBe(35);
    expect(computeForm2441RatePercent(d(75_000), cfg)).toBe(35);
    expect(computeForm2441RatePercent(d(77_000), cfg)).toBe(34);
    expect(computeForm2441RatePercent(d(103_000), cfg)).toBe(21);
    expect(computeForm2441RatePercent(d(103_001), cfg)).toBe(20);
  });

  it("uses the $150,000 joint plateau start and $4,000 joint steps in the second 2026 stage", () => {
    const cfg = taxParamsFor(2026, "mfj").federal.form2441.mfj;
    expect(computeForm2441RatePercent(d(15_000), cfg)).toBe(50);
    expect(computeForm2441RatePercent(d(90_000), cfg)).toBe(35);
    expect(computeForm2441RatePercent(d(150_000), cfg)).toBe(35);
    expect(computeForm2441RatePercent(d(154_000), cfg)).toBe(34);
    expect(computeForm2441RatePercent(d(206_000), cfg)).toBe(21);
    expect(computeForm2441RatePercent(d(206_001), cfg)).toBe(20);
  });

  it("applies the 2026 non-joint schedule to QSS, HoH, and MFS ($75,000 plateau, $2,000 steps)", () => {
    const qssCfg = taxParamsFor(2026, "mfj", true).federal.form2441.mfj;
    expect(computeForm2441RatePercent(d(75_000), qssCfg)).toBe(35);
    expect(computeForm2441RatePercent(d(100_000), qssCfg)).toBe(22);
    expect(computeForm2441RatePercent(d(103_001), qssCfg)).toBe(20);
    expect(qssCfg.exclLimit).toBe(d(7_500));
    const hohCfg = taxParamsFor(2026, "hoh").federal.form2441.hoh;
    expect(computeForm2441RatePercent(d(100_000), hohCfg)).toBe(22);
    const mfsCfg = taxParamsFor(2026, "mfs").federal.form2441.mfs;
    expect(computeForm2441RatePercent(d(100_000), mfsCfg)).toBe(22);
  });

  it("applies the full 2026 non-joint schedule separately to HoH and MFS", () => {
    const hohCfg = taxParamsFor(2026, "hoh").federal.form2441.hoh;
    const mfsCfg = taxParamsFor(2026, "mfs").federal.form2441.mfs;
    for (const cfg of [hohCfg, mfsCfg]) {
      expect(computeForm2441RatePercent(d(0), cfg)).toBe(50);
      expect(computeForm2441RatePercent(d(15_000), cfg)).toBe(50);
      expect(computeForm2441RatePercent(d(17_000), cfg)).toBe(49);
      expect(computeForm2441RatePercent(d(45_000), cfg)).toBe(35);
      expect(computeForm2441RatePercent(d(75_000), cfg)).toBe(35);
      expect(computeForm2441RatePercent(d(77_000), cfg)).toBe(34);
      expect(computeForm2441RatePercent(d(103_000), cfg)).toBe(21);
      expect(computeForm2441RatePercent(d(103_001), cfg)).toBe(20);
    }
    expect(hohCfg.exclLimit).toBe(d(7_500));
    expect(mfsCfg.exclLimit).toBe(d(3_750));
  });

  it("raises the section 129 exclusion limit to $7,500 ($3,750 MFS) in 2026", () => {
    expect(taxParamsFor(2025, "single").federal.form2441.single.exclLimit).toBe(d(5_000));
    expect(taxParamsFor(2026, "single").federal.form2441.single.exclLimit).toBe(d(7_500));
    expect(taxParamsFor(2026, "mfj").federal.form2441.mfj.exclLimit).toBe(d(7_500));
    expect(taxParamsFor(2026, "mfs").federal.form2441.mfs.exclLimit).toBe(d(3_750));
  });
});

describe("CTC, ACTC, and ODC for 2025 and 2026", () => {
  const facts = (under17: boolean) =>
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: under17, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
      },
    });

  const credits = (year: 2025 | 2026, status: "single" | "mfj", under17: boolean, agi: number, tax: number, wages: number) => {
    const input = facts(under17);
    return calculateDependentCredits({ ...input, taxYear: year, filingStatus: status }, taxParamsFor(year, status), math, {
      agiCents: d(agi),
      taxAfterForeignCreditCents: d(tax),
      foreignTaxCreditRequiresForm1116: false,
      wagesCents: d(wages),
      scheduleCNetProfitCents: 0,
      deductibleHalfSeTaxCents: 0,
    });
  };

  it("allows $2,200 per qualifying child in both 2025 and 2026 per Rev. Proc. 2025-32", () => {
    expect(credits(2025, "single", true, 50_000, 10_000, 50_000).childTaxCreditAndOdcCents).toBe(d(2_200));
    expect(credits(2026, "single", true, 50_000, 10_000, 50_000).childTaxCreditAndOdcCents).toBe(d(2_200));
    expect(credits(2026, "mfj", false, 50_000, 10_000, 50_000).childTaxCreditAndOdcCents).toBe(d(500));
  });

  it("caps the refundable ACTC at $1,700 per child and 15 percent of earned income over $2,500", () => {
    const result = credits(2026, "single", true, 50_000, 0, 50_000);
    expect(result.childTaxCreditAndOdcCents).toBe(0);
    expect(result.additionalChildTaxCreditCents).toBe(d(1_700));
    const lowEarned = credits(2026, "single", true, 50_000, 0, 7_500);
    expect(lowEarned.additionalChildTaxCreditCents).toBe(d(750));
  });

  it("phases out $50 per started $1,000 over $200,000 ($400,000 joint)", () => {
    expect(credits(2026, "single", true, 201_000, 100_000, 201_000).childTaxCreditAndOdcCents).toBe(d(2_150));
    expect(credits(2026, "mfj", true, 401_001, 100_000, 401_001).childTaxCreditAndOdcCents).toBe(d(2_100));
  });
});

describe("Adoption credit refundable split, EITC limits, and Savers tiers", () => {
  it("splits the adoption credit into the refundable portion: $5,000 in 2025 and $5,120 in 2026", () => {
    const input = AdoptionCreditInputSchema.parse({ children: [{ id: "c1", qualifiedExpensesCents: d(40_000) }] });
    const r2025 = calculateAdoptionCredit(input, taxParamsFor(2025, "single"), d(100_000), d(100_000), math)!;
    expect(r2025.children[0]!.maxCreditCents).toBe(d(17_280));
    expect(r2025.refundableCreditCents).toBe(d(5_000));
    expect(r2025.children[0]!.nonrefundableCreditCents).toBe(d(12_280));
    const r2026 = calculateAdoptionCredit(input, taxParamsFor(2026, "single"), d(100_000), d(100_000), math)!;
    expect(r2026.children[0]!.maxCreditCents).toBe(d(17_670));
    expect(r2026.refundableCreditCents).toBe(d(5_120));
    expect(r2026.children[0]!.nonrefundableCreditCents).toBe(d(12_550));
    const r2024 = calculateAdoptionCredit(input, taxParamsFor(2024, "single"), d(100_000), d(100_000), math)!;
    expect(r2024.refundableCreditCents).toBe(0);
    expect(r2024.children[0]!.nonrefundableCreditCents).toBe(d(16_810));
  });

  it("phases the 2026 adoption credit out linearly between $265,080 and $305,080 of MAGI", () => {
    const input = AdoptionCreditInputSchema.parse({ children: [{ id: "c1", qualifiedExpensesCents: d(40_000) }] });
    const mid = calculateAdoptionCredit(input, taxParamsFor(2026, "single"), d(285_080), d(100_000), math)!;
    expect(mid.children[0]!.creditAfterPhaseoutCents).toBe(d(8_835));
    expect(mid.refundableCreditCents).toBe(d(5_120));
    expect(mid.children[0]!.nonrefundableCreditCents).toBe(d(3_715));
    const done = calculateAdoptionCredit(input, taxParamsFor(2026, "single"), d(305_080), d(100_000), math)!;
    expect(done.children[0]!.creditAfterPhaseoutCents).toBe(0);
  });

  it("enforces the EITC investment income limits of $11,950 in 2025 and $12,200 in 2026", () => {
    const run = (year: 2025 | 2026, investment: number) =>
      calculateEarnedIncomeCredit(
        {
          qualifyingChildrenCount: 3,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
          electNontaxableCombatPay: false,
          canBeClaimedAsDependent: false,
          isQualifyingChildOfAnother: false,
        },
        taxParamsFor(year, "single"),
        { earnedIncomeCents: d(15_000), combatPayCents: 0, agiCents: d(15_000), investmentIncomeCents: investment },
        math,
      ).result;
    expect(run(2025, d(11_950)).creditCents).toBe(d(6_750));
    expect(run(2025, d(11_950) + 1).disqualifiedReason).toBe("investment_income_limit");
    expect(run(2026, d(12_200)).creditCents).toBe(d(6_750));
    expect(run(2026, d(12_200) + 1).disqualifiedReason).toBe("investment_income_limit");
  });

  it("applies the 2026 Savers credit AGI tier boundaries", () => {
    const input = { primary: { contributionsCents: d(2_000), distributionsCents: 0, ineligible: false }, spouse: undefined };
    const at50 = calculateSaversCredit(input, taxParamsFor(2026, "single"), d(24_250), d(10_000), math)!;
    expect(at50.ratePercent).toBe(50);
    expect(at50.creditCents).toBe(d(1_000));
    const at20 = calculateSaversCredit(input, taxParamsFor(2026, "single"), d(24_251), d(10_000), math)!;
    expect(at20.ratePercent).toBe(20);
    expect(at20.creditCents).toBe(d(400));
  });
});

describe("AMT Form 6251: 2025 indexed exemption vs 2026 OBBBA 50 percent phaseout", () => {
  const amt = (year: 2025 | 2026, status: "single" | "mfj", amti: number) =>
    calculateTentativeForm6251(
      {
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: d(amti),
        taxableIncomeCents: d(amti),
        netCapitalGainCents: 0,
        deductionUsed: "standard",
        deductionCents: 0,
        saltCappedCents: 0,
        taxAfterForeignCreditCents: 0,
        appliedForeignTaxCreditCents: 0,
      },
      taxParamsFor(year, status),
      "cents",
      math,
    )!;

  it("phases out the 2025 single exemption at 25 percent over $626,350", () => {
    const result = amt(2025, "single", 726_350);
    expect(result.baseExemptionCents).toBe(d(88_100));
    expect(result.exemptionReductionCents).toBe(d(25_000));
    expect(result.exemptionCents).toBe(d(63_100));
    expect(result.tentativeMinimumTaxCents).toBe(d(180_928));
  });

  it("phases out the 2026 single exemption at 50 percent over the reverted $500,000 threshold", () => {
    const at = amt(2026, "single", 500_000);
    expect(at.exemptionReductionCents).toBe(0);
    expect(at.exemptionCents).toBe(d(90_100));
    const result = amt(2026, "single", 600_000);
    expect(result.baseExemptionCents).toBe(d(90_100));
    expect(result.exemptionReductionCents).toBe(d(50_000));
    expect(result.exemptionCents).toBe(d(40_100));
    expect(result.tentativeMinimumTaxCents).toBe(d(151_882));
    const done = amt(2026, "single", 680_200);
    expect(done.exemptionCents).toBe(0);
  });

  it("phases out the 2026 joint exemption at 50 percent over the reverted $1,000,000 threshold", () => {
    const result = amt(2026, "mfj", 1_140_200);
    expect(result.baseExemptionCents).toBe(d(140_200));
    expect(result.exemptionReductionCents).toBe(d(70_100));
    expect(result.exemptionCents).toBe(d(70_100));
    expect(result.tentativeMinimumTaxCents).toBe(d(294_738));
  });

  it("applies the 2026 MFS $500,000 threshold, $640,200 full phase-out, and $780,400 separate-return addback cap", () => {
    const mfsAmt = (amti: number) =>
      calculateTentativeForm6251(
        {
          isoBargainElementCents: 0,
          priorYearAmtCreditCents: 0,
          taxableIncomeBeforeFloorCents: d(amti),
          taxableIncomeCents: d(amti),
          netCapitalGainCents: 0,
          deductionUsed: "standard",
          deductionCents: 0,
          saltCappedCents: 0,
          taxAfterForeignCreditCents: 0,
          appliedForeignTaxCreditCents: 0,
        },
        taxParamsFor(2026, "mfs"),
        "cents",
        math,
      )!;
    const atThreshold = mfsAmt(500_000);
    expect(atThreshold.baseExemptionCents).toBe(d(70_100));
    expect(atThreshold.mfsHighIncomeAdjustmentCents).toBe(0);
    expect(atThreshold.exemptionReductionCents).toBe(0);
    expect(atThreshold.exemptionCents).toBe(d(70_100));
    const fullyPhased = mfsAmt(640_200);
    expect(fullyPhased.mfsHighIncomeAdjustmentCents).toBe(0);
    expect(fullyPhased.exemptionReductionCents).toBe(d(70_100));
    expect(fullyPhased.exemptionCents).toBe(0);
    const cappedAddback = mfsAmt(780_400);
    expect(cappedAddback.mfsHighIncomeAdjustmentCents).toBe(d(70_100));
    expect(cappedAddback.amtiCents).toBe(d(780_400) + d(70_100));
    expect(cappedAddback.exemptionCents).toBe(0);
  });
});

describe("QBI Form 8995-A: expanded 2026 phase-in range and $400 minimum deduction", () => {
  const baseInput = TaxReturnInputSchema.parse({
    taxYear: 2026,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 0, box2FedWithheldCents: 0 }],
  });

  const qbi = (year: 2025 | 2026, overrides: Record<string, unknown>, q: Record<string, number>) =>
    calculateQbiDeduction(
      TaxReturnInputSchema.parse({ ...baseInput, taxYear: year, ...overrides }),
      taxParamsFor(year, "single"),
      {
        taxableIncomeBeforeQbiCents: d(10_000),
        netCapitalGainCents: 0,
        scheduleCNetProfitCents: 0,
        deductibleHalfSeTaxCents: 0,
        section199aDividendsCents: 0,
        ...q,
      } as never,
      math,
    );

  it("expands the single phase-in range to $75,000 in 2026 so $60,000 over the threshold is still partially phased in", () => {
    const q = { scheduleCNetProfitCents: d(100_000), taxableIncomeBeforeQbiCents: d(201_750 + 60_000) };
    expect(qbi(2026, { qbiMaterialParticipation: false }, q).qbiDeductionCents).toBe(d(4_000));
    const q2025 = { scheduleCNetProfitCents: d(100_000), taxableIncomeBeforeQbiCents: d(197_300 + 60_000) };
    expect(qbi(2025, { qbiMaterialParticipation: false }, q2025).qbiDeductionCents).toBe(0);
  });

  it("grants the $400 minimum deduction in 2026 for at least $1,000 of active QBI even when wage limits reduce the component to zero", () => {
    const high = { scheduleCNetProfitCents: d(1_500), taxableIncomeBeforeQbiCents: d(1_000_000) };
    expect(qbi(2026, { qbiMaterialParticipation: true }, high).qbiDeductionCents).toBe(d(400));
    expect(qbi(2025, { qbiMaterialParticipation: true }, high).qbiDeductionCents).toBe(0);
    expect(qbi(2026, { qbiMaterialParticipation: false }, high).qbiDeductionCents).toBe(0);
  });

  it("requires at least $1,000 of active QBI for the minimum and does not exceed it when the regular component is larger", () => {
    const boundary = (profitCents: number) =>
      qbi(
        2026,
        { qbiMaterialParticipation: true },
        { scheduleCNetProfitCents: profitCents, taxableIncomeBeforeQbiCents: d(10_000), netCapitalGainCents: d(10_000) },
      ).qbiDeductionCents;
    expect(boundary(99_999)).toBe(0);
    expect(boundary(d(1_000))).toBe(d(400));
    const larger = qbi(
      2026,
      { qbiMaterialParticipation: true },
      { scheduleCNetProfitCents: d(100_000), taxableIncomeBeforeQbiCents: d(100_000) },
    );
    expect(larger.qbiDeductionCents).toBe(d(20_000));
  });

  it("applies the $400 minimum in the multi-trade path based on aggregate active QBI", () => {
    const result = qbi(
      2026,
      {
        qbiMaterialParticipation: true,
        qbiTrades: [
          { id: "t1", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
          { id: "t2", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        ],
      },
      { scheduleCNetProfitCents: 0, taxableIncomeBeforeQbiCents: d(1_000_000) },
    );
    expect(result.qbiDeductionCents).toBe(d(400));
  });

  it("does not cap the $400 minimum at taxable income before QBI when that income is only $250", () => {
    const single250 = qbi(
      2026,
      { qbiMaterialParticipation: true },
      { scheduleCNetProfitCents: d(1_500), taxableIncomeBeforeQbiCents: d(250) },
    ).qbiDeductionCents;
    expect(single250).toBe(d(400));
    expect(Math.max(0, d(250) - single250)).toBe(0);
    const multi250 = qbi(
      2026,
      {
        qbiMaterialParticipation: true,
        qbiTrades: [
          { id: "t1", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
          { id: "t2", qbiCents: d(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        ],
      },
      { scheduleCNetProfitCents: 0, taxableIncomeBeforeQbiCents: d(250) },
    ).qbiDeductionCents;
    expect(multi250).toBe(d(400));
  });

  it("phases in the MFJ wage limit over the $150,000 range above the $403,500 threshold in 2026", () => {
    const mfjQbi = (taxableBeforeQbiDollars: number) =>
      calculateQbiDeduction(
        TaxReturnInputSchema.parse({ ...baseInput, filingStatus: "mfj", qbiMaterialParticipation: false }),
        taxParamsFor(2026, "mfj"),
        {
          taxableIncomeBeforeQbiCents: d(taxableBeforeQbiDollars),
          netCapitalGainCents: 0,
          scheduleCNetProfitCents: d(100_000),
          deductibleHalfSeTaxCents: 0,
          section199aDividendsCents: 0,
        },
        math,
      ).qbiDeductionCents;
    expect(mfjQbi(403_500)).toBe(d(20_000));
    expect(mfjQbi(478_500)).toBe(d(10_000));
    expect(mfjQbi(553_500)).toBe(0);
  });
});

describe("2026 $400 QBI minimum: Montana/Idaho base and negative before-floor income", () => {
  it("does not overstate Montana or Idaho taxable income when pre-QBI income is below $400", () => {
    const draft = (state: "MT" | "ID") => ({
      taxYear: 2026 as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      state,
      scheduleCNetProfitCents: d(1_500),
      qbiMaterialParticipation: true,
    });
    const mt = calculateReturn(draft("MT"));
    const id = calculateReturn(draft("ID"));
    expect([mt.federal.qbiDeductionCents, id.federal.qbiDeductionCents]).toEqual([d(400), d(400)]);
    expect([mt.state.taxableIncomeCents, id.state.taxableIncomeCents]).toEqual([0, 0]);
    expect(mt.state.lines?.find((line) => line.line === "1")?.amountCents).toBe(0);
  });

  it("keeps capital-loss carryforward and Form 6251 AMTI coherent when before-floor income is negative from the $400 minimum", () => {
    const lossLot = {
      id: "loss-1",
      source: "1099-b" as const,
      broker: "Broker",
      description: "LOSS",
      term: "short" as const,
      proceedsCents: 0,
      costBasisCents: d(10_000),
    };
    const build = (wagesCents: number) =>
      calculateReturn({
        taxYear: 2026,
        filingStatus: "single",
        state: "MT",
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        scheduleCNetProfitCents: d(1_500),
        qbiMaterialParticipation: true,
        isoBargainElementCents: d(200_000),
        capitalLots: [lossLot],
      });
    const outcome = (r: ReturnType<typeof calculateReturn>) => [
      r.federal.agiCents - r.federal.deductionCents - r.federal.obbbDeductionsCents,
      r.federal.qbiDeductionCents,
      r.federal.scheduleD.capitalLossCarryforwardCents,
      r.federal.form6251?.amtiCents,
      r.state.lines?.find((line) => line.line === "1")?.amountCents,
      r.state.taxableIncomeCents,
    ];
    expect(outcome(build(1_795_597))).toEqual([d(250), d(400), d(7_000), d(216_100), d(250), d(250)]);
    expect(outcome(build(1_570_597))).toEqual([-d(2_000), d(400), d(9_000), d(214_100), 0, 0]);
  });
});
