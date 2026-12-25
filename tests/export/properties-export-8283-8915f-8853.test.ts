import { describe, expect, it } from "vitest";
import {
  FORM_8283_FIELDS,
  FORM_8283_SECTION_A_ROWS,
  FORM_8283_SECTION_B_ROWS,
  mapForm8283Fields,
} from "../../src/export/federal/f8283-fields.js";
import { FORM_8853_FIELDS, mapForm8853Fields } from "../../src/export/federal/f8853-fields.js";
import { FORM_8915F_FIELDS, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { planSupportingForms, type SupportingIrsFormKey } from "../../src/export/federal/supporting-forms.js";
import { generateValidatedFilingPacket } from "../../src/export/index.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  baseDraft,
  dollars,
  fillAndReadback,
  HAS_TEMPLATES,
  loadTemplate,
  parseUsdCents,
} from "../helpers/export-8283-8915f-8853-helpers.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const ALL_SECTION_B_CATEGORY_BOXES = [
  FORM_8283_FIELDS.line2aArt20kPlus,
  FORM_8283_FIELDS.line2bConservation,
  FORM_8283_FIELDS.line2cArtUnder20k,
  FORM_8283_FIELDS.line2dRealEstate,
  FORM_8283_FIELDS.line2lOther,
] as const;

describe.skipIf(!HAS_TEMPLATES)("2025 Federal PDF fill-and-readback properties: Forms 8283, 8915-F, and 8853", () => {
  it("property: Form 8283 Section A & Section B fill-and-readback matches noncash gift oracle", async () => {
    await runAsyncProperty({
      name: "Form 8283 PDF fill-and-readback",
      runs: 12,
      baseSeed: 0x8283_a1b2,
      generate: (rng) => ({
        generalDollars: rng.int(600, 9_500),
        includeConservation: rng.bool(),
        conservationDollars: rng.int(6_000, 25_000),
        includeArt: rng.bool(),
        artDollars: rng.int(2_000, 24_000),
        artRelatedUse: rng.bool(),
      }),
      check: async ({ generalDollars, includeConservation, conservationDollars, includeArt, artDollars, artRelatedUse }) => {
        const artBasisDollars = Math.floor(artDollars / 2);
        const draft = baseDraft({
          scheduleA: {
            stateAndLocalTaxesCents: dollars(10_000),
            mortgageInterestCents: dollars(12_000),
            charitableNonCashCents: dollars(generalDollars),
            ...(includeConservation
              ? {
                  conservationEasement: {
                    fairMarketValueCents: dollars(conservationDollars),
                    qualifiedFarmerOrRancher: false,
                    priorYearCarryforwardCents: 0,
                  },
                }
              : {}),
            ...(includeArt
              ? {
                  museumArtGift: {
                    fairMarketValueCents: dollars(artDollars),
                    adjustedBasisCents: dollars(artBasisDollars),
                    relatedUseCertified: artRelatedUse,
                    heldLongTerm: true,
                  },
                }
              : {}),
          },
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const mapped = mapForm8283Fields(input, result);
        expect(mapped.divergence).toBeUndefined();

        const artDeductionDollars = artRelatedUse ? artDollars : Math.min(artDollars, artBasisDollars);
        const expectedItems = [
          { fmvDollars: generalDollars, deductionDollars: generalDollars, box: FORM_8283_FIELDS.line2lOther },
          ...(includeConservation
            ? [{ fmvDollars: conservationDollars, deductionDollars: conservationDollars, box: FORM_8283_FIELDS.line2bConservation }]
            : []),
          ...(includeArt
            ? [
                {
                  fmvDollars: artDollars,
                  deductionDollars: artDeductionDollars,
                  box: artDeductionDollars >= 20_000 ? FORM_8283_FIELDS.line2aArt20kPlus : FORM_8283_FIELDS.line2cArtUnder20k,
                },
              ]
            : []),
        ];
        const expectedA = expectedItems.filter((item) => item.deductionDollars <= 5_000);
        const expectedB = expectedItems.filter((item) => item.deductionDollars > 5_000);
        const expectedBGroups: { box: string; items: typeof expectedB }[] = [];
        for (const item of expectedB) {
          const existing = expectedBGroups.find((group) => group.box === item.box);
          if (existing) existing.items.push(item);
          else expectedBGroups.push({ box: item.box, items: [item] });
        }

        const extraCopies = mapped.extraCopies ?? [];
        expect(extraCopies.length).toBe(Math.max(0, expectedBGroups.length - 1));

        const primaryRead = await fillAndReadback("f8283", mapped);
        const allReads = [primaryRead, ...(await Promise.all(extraCopies.map((copy) => fillAndReadback("f8283", copy.values))))];

        let actualASum = 0n;
        for (let i = 0; i < expectedA.length; i += 1) {
          const row = FORM_8283_SECTION_A_ROWS[i];
          if (!row) throw new Error(`Missing Section A row ${i}`);
          const fmv = parseUsdCents(primaryRead.text[row.fmv]);
          expect(fmv).toBe(BigInt(expectedA[i]?.fmvDollars ?? 0) * 100n);
          expect(primaryRead.text[row.dateContributed]).toBe("2025");
          actualASum += fmv;
        }
        expect(actualASum).toBe(expectedA.reduce((s, item) => s + BigInt(item.fmvDollars) * 100n, 0n));

        for (let groupIndex = 0; groupIndex < expectedBGroups.length; groupIndex += 1) {
          const group = expectedBGroups[groupIndex];
          const read = allReads[groupIndex];
          if (!group || !read) throw new Error(`Missing Section B copy ${groupIndex}`);
          for (const box of ALL_SECTION_B_CATEGORY_BOXES) {
            expect(read.checkboxes[box] === true).toBe(box === group.box);
          }
          for (let i = 0; i < group.items.length; i += 1) {
            const row = FORM_8283_SECTION_B_ROWS[i];
            if (!row) throw new Error(`Missing Section B row ${i}`);
            expect(parseUsdCents(read.text[row.appraisedFmv])).toBe(BigInt(group.items[i]?.fmvDollars ?? 0) * 100n);
            expect(parseUsdCents(read.text[row.deductionClaimed])).toBe(BigInt(group.items[i]?.deductionDollars ?? 0) * 100n);
          }
        }
        const appraisalSteps = mapped.manualSteps.filter((s) => s.code === "FORM_8283_SECTION_B_APPRAISAL");
        expect(appraisalSteps.length).toBe(expectedBGroups.length > 0 ? 1 : 0);
      },
    });
  }, 20_000);

  it("property: Form 8915-F fill-and-readback matches independent disaster cap & 3-year spread oracle", async () => {
    await runAsyncProperty({
      name: "Form 8915-F PDF fill-and-readback",
      runs: 12,
      baseSeed: 0x8915_f1f2,
      generate: (rng) => ({
        planDollars: rng.int(3_000, 28_000),
        isIra: rng.bool(),
        electOut: rng.bool(),
        priorUsedDollars: rng.bool() ? rng.int(1_000, 5_000) : 0,
      }),
      check: async ({ planDollars, isIra, electOut, priorUsedDollars }) => {
        const draft = baseDraft({
          form1099Rs: [
            {
              id: "r-dis",
              payer: isIra ? "Fidelity IRA" : "Employer 401k",
              box1GrossDistributionCents: dollars(planDollars),
              box2aTaxableAmountCents: dollars(planDollars),
              box7DistributionCode: "1",
              iraSepSimple: isIra,
              qualifiedDisasterRecoveryDistribution: true,
              disasterId: "DR-4827-NC",
              priorDisasterExclusionUsedCents: dollars(priorUsedDollars),
              electOutOfThreeYearDisasterSpread: electOut,
            },
          ],
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const mapped = mapForm8915FFields(input, result);
        expect(mapped.divergence).toBeUndefined();

        const read = await fillAndReadback("f8915f", mapped);
        const F = FORM_8915F_FIELDS;
        expect(read.checkboxes[F.itemA2025]).toBe(true);
        expect(read.checkboxes[F.itemB2025]).toBe(true);
        expect(read.text[F.itemCFema1]).toBe("DR-4827-NC");
        expect(read.text[F.part1Disaster1Fema]).toBe("DR-4827-NC");

        const remainingCap = BigInt(Math.max(0, 22_000 - priorUsedDollars)) * 100n;
        const grossCents = BigInt(planDollars) * 100n;
        const expectedQualified = grossCents < remainingCap ? grossCents : remainingCap;
        const expectedCurrentYear = electOut ? expectedQualified : ((expectedQualified + 150n) / 300n) * 100n;

        expect(parseUsdCents(read.text[F.line1eColB])).toBe(remainingCap);
        expect(parseUsdCents(read.text[F.line6TotalQualified])).toBe(expectedQualified);
        expect(parseUsdCents(read.text[F.line7TaxableExcess])).toBe(grossCents - expectedQualified);

        if (!isIra) {
          expect(read.checkboxes[F.line8Yes]).toBe(true);
          expect(read.checkboxes[F.line16No]).toBe(true);
          expect(parseUsdCents(read.text[F.line10PlanTaxable])).toBe(expectedQualified);
          expect(parseUsdCents(read.text[F.line11PlanCurrentYear])).toBe(expectedCurrentYear);
          expect(parseUsdCents(read.text[F.line15PlanTaxableThisYear])).toBe(expectedCurrentYear);
          expect(Boolean(read.checkboxes[F.line11ElectOut])).toBe(electOut);
        } else {
          expect(read.checkboxes[F.line8No]).toBe(true);
          expect(read.checkboxes[F.line16Yes]).toBe(true);
          expect(read.checkboxes[F.line17No]).toBe(true);
          expect(parseUsdCents(read.text[F.line21IraTaxable])).toBe(expectedQualified);
          expect(parseUsdCents(read.text[F.line22IraCurrentYear])).toBe(expectedCurrentYear);
          expect(parseUsdCents(read.text[F.line26IraTaxableThisYear])).toBe(expectedCurrentYear);
          expect(Boolean(read.checkboxes[F.line22ElectOut])).toBe(electOut);
        }
      },
    });
  }, 20_000);

  it("emits two Form 8915-F copies for MFJ returns when both spouses have disaster distributions", async () => {
    const draft = baseDraft({
      filingStatus: "mfj",
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: dollars(90_000), box2FedWithheldCents: dollars(16_000) },
        { id: "w2", owner: "spouse", employer: "Beta", box1WagesCents: dollars(80_000), box2FedWithheldCents: dollars(14_000) },
      ],
      form1099Rs: [
        {
          id: "r-pri",
          owner: "primary",
          payer: "Primary 401k",
          box1GrossDistributionCents: dollars(15_000),
          box2aTaxableAmountCents: dollars(15_000),
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "DR-4827-NC",
        },
        {
          id: "r-sp",
          owner: "spouse",
          payer: "Spouse IRA",
          box1GrossDistributionCents: dollars(9_000),
          box2aTaxableAmountCents: dollars(9_000),
          box7DistributionCode: "1",
          iraSepSimple: true,
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "DR-4827-NC",
        },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const mapped = mapForm8915FFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.extraCopies).toHaveLength(1);
    const spouseCopy = mapped.extraCopies?.[0];
    if (!spouseCopy) throw new Error("Expected spouse Form 8915-F copy");

    const primaryRead = await fillAndReadback("f8915f", mapped);
    const spouseRead = await fillAndReadback("f8915f", spouseCopy.values);
    expect(parseUsdCents(primaryRead.text[FORM_8915F_FIELDS.line6TotalQualified])).toBe(1_500_000n);
    expect(parseUsdCents(primaryRead.text[FORM_8915F_FIELDS.line15PlanTaxableThisYear])).toBe(500_000n);
    expect(parseUsdCents(spouseRead.text[FORM_8915F_FIELDS.line6TotalQualified])).toBe(900_000n);
    expect(parseUsdCents(spouseRead.text[FORM_8915F_FIELDS.line26IraTaxableThisYear])).toBe(300_000n);
  });

  it("property: Form 8853 Section C fill-and-readback matches $420/day per-diem & reimbursement oracle", async () => {
    await runAsyncProperty({
      name: "Form 8853 Section C PDF fill-and-readback",
      runs: 12,
      baseSeed: 0x8853_c1c2,
      generate: (rng) => ({
        grossDollars: rng.int(10_000, 80_000),
        costsDollars: rng.int(0, 60_000),
        reimburseDollars: rng.int(0, 10_000),
        days: rng.int(10, 200),
        isPerDiem: rng.bool(),
        licensed: rng.int(0, 4) > 0,
      }),
      check: async ({ grossDollars, costsDollars, reimburseDollars, days, isPerDiem, licensed }) => {
        const draft = baseDraft({
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: dollars(grossDollars),
            illnessStatus: "chronically_ill",
            qualifiedLongTermCareCostsCents: dollars(costsDollars),
            reimbursementsCents: dollars(reimburseDollars),
            certifiedDays: days,
            isPerDiem,
            viaticalSettlementProviderLicensed: licensed,
            form1099LtcReceived: true,
          },
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const mapped = mapForm8853Fields(input, result);
        expect(mapped.divergence).toBeUndefined();

        const read = await fillAndReadback("f8853", mapped);
        const F = FORM_8853_FIELDS;
        expect(read.checkboxes[F.line15OtherPayeesNo]).toBe(true);
        expect(read.checkboxes[F.line16TerminallyIllNo]).toBe(true);

        const grossCents = BigInt(grossDollars) * 100n;
        const perDiemCents = BigInt(days) * 42_000n;
        const costsCents = BigInt(costsDollars) * 100n;
        const reimburseCents = BigInt(reimburseDollars) * 100n;
        const baseCap = isPerDiem ? (perDiemCents > costsCents ? perDiemCents : costsCents) : costsCents;
        const expectedLine25 = licensed ? (baseCap > reimburseCents ? baseCap - reimburseCents : 0n) : 0n;
        const expectedLine26 = grossCents > expectedLine25 ? grossCents - expectedLine25 : 0n;

        expect(parseUsdCents(read.text[F.line17GrossLtcPayments])).toBe(0n);
        expect(parseUsdCents(read.text[F.line18QualifiedLtcPayments])).toBe(0n);
        expect(parseUsdCents(read.text[F.line19AcceleratedDeathBenefits])).toBe(grossCents);
        expect(parseUsdCents(read.text[F.line20TotalLtcAndAdb])).toBe(grossCents);
        if (licensed && isPerDiem) expect(parseUsdCents(read.text[F.line21PerDiemLimit])).toBe(perDiemCents);
        expect(parseUsdCents(read.text[F.line25PerDiemLimitation])).toBe(expectedLine25);
        expect(parseUsdCents(read.text[F.line26TaxablePayments])).toBe(expectedLine26);
      },
    });
  });

  it("property: Form 8853 Section C routes Box 1 LTC (lines 17-18) and Box 2 ADB (line 19) independently", async () => {
    await runAsyncProperty({
      name: "Form 8853 Section C Box 1 / Box 2 breakdown PDF fill-and-readback",
      runs: 12,
      baseSeed: 0x8853_b1b2,
      generate: (rng) => {
        const mode = rng.int(0, 2);
        const box1Dollars = mode === 1 ? 0 : rng.int(2_000, 40_000);
        const box2Dollars = mode === 0 ? 0 : rng.int(2_000, 40_000);
        return { box1Dollars, box2Dollars, days: rng.int(10, 120), costsDollars: rng.int(0, 25_000), reimburseDollars: rng.int(0, 5_000) };
      },
      check: async ({ box1Dollars, box2Dollars, days, costsDollars, reimburseDollars }) => {
        const box1Cents = dollars(box1Dollars);
        const box2Cents = dollars(box2Dollars);
        const draft = baseDraft({
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: box1Cents + box2Cents,
            grossLtcPaymentsCents: box1Cents,
            qualifiedLtcPaymentsCents: box1Cents,
            acceleratedDeathBenefitsCents: box2Cents,
            illnessStatus: "chronically_ill",
            qualifiedLongTermCareCostsCents: dollars(costsDollars),
            reimbursementsCents: dollars(reimburseDollars),
            certifiedDays: days,
            isPerDiem: true,
            viaticalSettlementProviderLicensed: true,
            form1099LtcReceived: true,
          },
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const mapped = mapForm8853Fields(input, result);
        expect(mapped.divergence).toBeUndefined();
        reconcileOfficialPdfFields(input, result, { supportingForms: { f8853: [mapped] } });

        const read = await fillAndReadback("f8853", mapped);
        const F = FORM_8853_FIELDS;
        const expectedBox1 = BigInt(box1Dollars) * 100n;
        const expectedBox2 = BigInt(box2Dollars) * 100n;
        const expectedLine20 = expectedBox1 + expectedBox2;
        const perDiemCents = BigInt(days) * 42_000n;
        const costsCents = BigInt(costsDollars) * 100n;
        const reimburseCents = BigInt(reimburseDollars) * 100n;
        const baseCap = perDiemCents > costsCents ? perDiemCents : costsCents;
        const expectedLine25 = baseCap > reimburseCents ? baseCap - reimburseCents : 0n;
        const expectedLine26 = expectedLine20 > expectedLine25 ? expectedLine20 - expectedLine25 : 0n;

        expect(parseUsdCents(read.text[F.line17GrossLtcPayments])).toBe(expectedBox1);
        expect(parseUsdCents(read.text[F.line18QualifiedLtcPayments])).toBe(expectedBox1);
        expect(parseUsdCents(read.text[F.line19AcceleratedDeathBenefits])).toBe(expectedBox2);
        expect(parseUsdCents(read.text[F.line20TotalLtcAndAdb])).toBe(expectedLine20);
        expect(parseUsdCents(read.text[F.line25PerDiemLimitation])).toBe(expectedLine25);
        expect(parseUsdCents(read.text[F.line26TaxablePayments])).toBe(expectedLine26);
        if (box1Dollars === 0) {
          expect(mapped.text[F.line17GrossLtcPayments]).toBeUndefined();
          expect(mapped.text[F.line18QualifiedLtcPayments]).toBeUndefined();
        }
        if (box2Dollars === 0) {
          expect(mapped.text[F.line19AcceleratedDeathBenefits]).toBeUndefined();
        }
      },
    });
  });

  it("populates Form 8853 line 17 without line 18 or line 20 for non-qualified Box 1 LTC contracts", async () => {
    const draft = baseDraft({
      acceleratedDeathBenefits: {
        grossBenefitsReceivedCents: dollars(12_000),
        grossLtcPaymentsCents: dollars(12_000),
        qualifiedLtcPaymentsCents: 0,
        acceleratedDeathBenefitsCents: 0,
        illnessStatus: "chronically_ill",
        qualifiedLongTermCareCostsCents: 0,
        reimbursementsCents: 0,
        certifiedDays: 0,
        isPerDiem: true,
        viaticalSettlementProviderLicensed: true,
        form1099LtcReceived: true,
      },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const mapped = mapForm8853Fields(input, result);
    expect(mapped.divergence?.code).toBe("FORM_8853_MISMATCH");

    const read = await fillAndReadback("f8853", mapped);
    const F = FORM_8853_FIELDS;
    expect(parseUsdCents(read.text[F.line17GrossLtcPayments])).toBe(1_200_000n);
    expect(mapped.text[F.line18QualifiedLtcPayments]).toBeUndefined();
    expect(mapped.text[F.line19AcceleratedDeathBenefits]).toBeUndefined();
    expect(parseUsdCents(read.text[F.line20TotalLtcAndAdb])).toBe(0n);
    expect(parseUsdCents(read.text[F.line26TaxablePayments])).toBe(0n);
  });

  it("attaches official 2025 f8283, f8853, and f8915f in strict filing packets and fails closed when omitted", async () => {
    const draft = baseDraft({
      scheduleA: {
        stateAndLocalTaxesCents: dollars(10_000),
        mortgageInterestCents: dollars(12_000),
        charitableNonCashCents: dollars(2_500),
      },
      acceleratedDeathBenefits: {
        grossBenefitsReceivedCents: dollars(50_000),
        illnessStatus: "chronically_ill",
        qualifiedLongTermCareCostsCents: dollars(30_000),
        reimbursementsCents: dollars(2_000),
        certifiedDays: 100,
        isPerDiem: true,
        viaticalSettlementProviderLicensed: true,
        form1099LtcReceived: true,
      },
      form1099Rs: [
        {
          id: "r-dis-pkt",
          payer: "Employer 401k",
          box1GrossDistributionCents: dollars(18_000),
          box2aTaxableAmountCents: dollars(18_000),
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "DR-4827-NC",
        },
      ],
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const supportingKeys: readonly SupportingIrsFormKey[] = ["f1040s1", "f1040sa", "f8283", "f8853", "f8915f"];
    const supporting = Object.fromEntries(supportingKeys.map((k) => [k, loadTemplate(k)]));

    const plan = planSupportingForms(input, result, supporting);
    expect(plan.attached.has("f8283")).toBe(true);
    expect(plan.attached.has("f8853")).toBe(true);
    expect(plan.attached.has("f8915f")).toBe(true);
    expect(plan.reasons).toEqual([]);

    const packet = await generateValidatedFilingPacket(result, {
      input,
      officialTemplates: { f1040: loadTemplate("f1040") },
      supportingTemplates: supporting,
      strict: true,
    });
    expect(packet.attachedForms).toContain("f8283");
    expect(packet.attachedForms).toContain("f8853");
    expect(packet.attachedForms).toContain("f8915f");
    reconcileOfficialPdfFields(input, result, {
      supportingForms: {
        f8283: [mapForm8283Fields(input, result)],
        f8853: [mapForm8853Fields(input, result)],
        f8915f: [mapForm8915FFields(input, result)],
      },
    });

    for (const omitted of ["f8283", "f8853", "f8915f"] as const) {
      const partial = { ...supporting };
      delete partial[omitted];
      const missingPlan = planSupportingForms(input, result, partial);
      expect(missingPlan.attached.has(omitted)).toBe(false);
      expect(missingPlan.reasons.some((r) => r.code === `SUPPORTING_TEMPLATE_MISSING_${omitted.toUpperCase()}`)).toBe(true);
    }
  });
});

describe("Form 8283 deduction partitioning, category copies, and appraisal warnings", () => {
  it("routes an unrelated-use art gift ($10,000 FMV, $4,000 basis) to Section A without a Section B appraisal warning", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        scheduleA: {
          stateAndLocalTaxesCents: dollars(10_000),
          mortgageInterestCents: dollars(12_000),
          museumArtGift: {
            fairMarketValueCents: dollars(10_000),
            adjustedBasisCents: dollars(4_000),
            relatedUseCertified: false,
            heldLongTerm: true,
          },
        },
      }),
    );
    const result = calculateReturn(input);
    const warningCodes = result.warnings.map((w) => w.code);
    expect(warningCodes).toContain("CHARITABLE_FORM_8283_SECTION_A_REVIEW");
    expect(warningCodes).not.toContain("CHARITABLE_FORM_8283_APPRAISAL_REVIEW");

    const mapped = mapForm8283Fields(input, result);
    expect(mapped.extraCopies).toBeUndefined();
    expect(parseUsdCents(mapped.text[FORM_8283_SECTION_A_ROWS[0].fmv])).toBe(BigInt(dollars(10_000)));
    expect(parseUsdCents(mapped.text[FORM_8283_SECTION_A_ROWS[0].basis])).toBe(BigInt(dollars(4_000)));
    expect(mapped.text[FORM_8283_SECTION_B_ROWS[0].appraisedFmv]).toBeUndefined();
    expect(mapped.manualSteps.some((s) => s.code === "FORM_8283_SECTION_B_APPRAISAL")).toBe(false);
  });

  it("emits separate Form 8283 copies per Section B category and reconciles across all copies", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        scheduleA: {
          stateAndLocalTaxesCents: dollars(10_000),
          mortgageInterestCents: dollars(12_000),
          charitableNonCashCents: dollars(8_000),
          conservationEasement: { fairMarketValueCents: dollars(20_000), qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
          museumArtGift: {
            fairMarketValueCents: dollars(10_000),
            adjustedBasisCents: dollars(4_000),
            relatedUseCertified: false,
            heldLongTerm: true,
          },
        },
      }),
    );
    const result = calculateReturn(input);
    const mapped = mapForm8283Fields(input, result);
    const extraCopies = mapped.extraCopies ?? [];

    expect(parseUsdCents(mapped.text[FORM_8283_SECTION_A_ROWS[0].fmv])).toBe(BigInt(dollars(10_000)));
    expect(mapped.checkboxes[FORM_8283_FIELDS.line2lOther]).toBe(true);
    expect(mapped.checkboxes[FORM_8283_FIELDS.line2bConservation]).toBeUndefined();
    expect(parseUsdCents(mapped.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed])).toBe(BigInt(dollars(8_000)));

    expect(extraCopies.length).toBe(1);
    const conservationCopy = extraCopies[0];
    expect(conservationCopy?.suffix).toBe("conservation");
    expect(conservationCopy?.values.checkboxes[FORM_8283_FIELDS.line2bConservation]).toBe(true);
    expect(conservationCopy?.values.checkboxes[FORM_8283_FIELDS.line2lOther]).toBeUndefined();
    expect(parseUsdCents(conservationCopy?.values.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed])).toBe(BigInt(dollars(20_000)));
    expect(mapped.manualSteps.filter((s) => s.code === "FORM_8283_SECTION_B_APPRAISAL").length).toBe(1);

    reconcileOfficialPdfFields(input, result, { supportingForms: { f8283: [mapped, ...extraCopies.map((copy) => copy.values)] } });
  });

  it("places first Section B category on primary form and remaining categories in extraCopies when Section A is empty", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        scheduleA: {
          stateAndLocalTaxesCents: dollars(10_000),
          mortgageInterestCents: dollars(12_000),
          conservationEasement: { fairMarketValueCents: dollars(20_000), qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
          residenceRemainder: {
            certifiedRemainderValueCents: dollars(15_000),
            propertyFmvCents: dollars(100_000),
            adjustedBasisCents: dollars(60_000),
            heldLongTerm: true,
            qualifiedAppraisalObtained: true,
          },
          museumArtGift: {
            fairMarketValueCents: dollars(25_000),
            adjustedBasisCents: dollars(12_000),
            relatedUseCertified: false,
            heldLongTerm: true,
          },
        },
      }),
    );
    const result = calculateReturn(input);
    const mapped = mapForm8283Fields(input, result);
    const extraCopies = mapped.extraCopies ?? [];

    expect(mapped.text[FORM_8283_SECTION_A_ROWS[0].fmv]).toBeUndefined();
    expect(mapped.checkboxes[FORM_8283_FIELDS.line2bConservation]).toBe(true);
    expect(extraCopies.map((copy) => copy.suffix)).toEqual(["real_estate", "art_under_20k"]);
    expect(extraCopies[0]?.values.checkboxes[FORM_8283_FIELDS.line2dRealEstate]).toBe(true);
    expect(extraCopies[1]?.values.checkboxes[FORM_8283_FIELDS.line2cArtUnder20k]).toBe(true);
    expect(extraCopies[1]?.values.checkboxes[FORM_8283_FIELDS.line2aArt20kPlus]).toBeUndefined();
    expect(mapped.manualSteps.filter((s) => s.code === "FORM_8283_SECTION_B_APPRAISAL").length).toBe(1);

    reconcileOfficialPdfFields(input, result, { supportingForms: { f8283: [mapped, ...extraCopies.map((copy) => copy.values)] } });
  });
});
