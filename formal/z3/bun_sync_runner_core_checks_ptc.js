import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { expectEq } from "./bun_sync_runner_core_checks_helpers.js";

export function runCorePtcChecks(input, { math, p2025s, p2025mfj, p2025mfs, p2025qss, p2026mfj }) {
  if ((input.extraForms?.form8962?.length ?? 0) > 0) {
    // 1. MFS warning with cap vs uncapped (2026)
    const mfs2025 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 500_000 },
      }),
      p2025mfs,
      3_000_000,
      0,
      math,
    );
    expectEq(mfs2025.warnings.length, 1, "form8962 MFS 2025 warning count");
    expectEq(mfs2025.warnings[0].message.includes("Table 5 repayment limitation"), true, "form8962 MFS 2025 capped msg");
    const mfs2026 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 500_000 },
      }),
      taxParamsFor(2026, "mfs"),
      3_000_000,
      0,
      math,
    );
    expectEq(mfs2026.warnings[0].message.includes("no Table 5 repayment cap"), true, "form8962 MFS 2026 uncapped msg");

    // 2. Eligibility boundaries: fplPercent === 100, fplPercent === 99 with aptc=0 vs aptc=1, negative income, slcsp=1, annual assistanceCents
    const fpl100 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 1, aptcCents: 0 },
      }),
      p2025s,
      1_506_000,
      0,
      math,
    );
    expectEq(fpl100.result.eligible, true, "form8962 fpl=100 eligible");
    expectEq(fpl100.result.totalPtcCents, 1, "form8962 slcsp=1 ptc=1");
    expectEq(fpl100.result.months[0].assistanceCents, 1, "form8962 annual assistanceCents");

    const fpl99NoAptc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 0 },
      }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99NoAptc.result.eligible, false, "form8962 fpl=99 aptc=0 ineligible");

    const fpl99OneAptc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 10_000, slcspCents: 10_000, aptcCents: 1 }],
      }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99OneAptc.result.eligible, true, "form8962 fpl=99 1-month aptc=1 eligible");
    const fpl99HighIncome = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 10_000, slcspCents: 10_000, aptcCents: 10_000 },
      }),
      p2025s,
      20_000_000,
      0,
      math,
    );
    expectEq(fpl99HighIncome.result.months[0].assistanceCents, 0, "form8962 annual assistance clamped at 0");

    const negIncome = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 100_000 },
      }),
      p2025s,
      -500_000,
      0,
      math,
    );
    expectEq(negIncome.result.annualContributionCents, 0, "form8962 negative income annualContribution=0");

    // 3. No annual & no months (exercises initial zero totals & annual?.aptcCents ?? 0)
    const emptyForm = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, region: "contiguous" }),
      p2025s,
      3_000_000,
      0,
      math,
    );
    expectEq(emptyForm.result.totalEnrollmentPremiumsCents, 0, "form8962 empty enrollment");
    expectEq(emptyForm.result.totalSlcspCents, 0, "form8962 empty slcsp");
    expectEq(emptyForm.result.totalPtcCents, 0, "form8962 empty ptc");
    expectEq(emptyForm.result.totalAptcCents, 0, "form8962 empty aptc");

    // 4. Part IV sharedPolicyAllocations + duplicate month warning
    const part4 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [
          { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 50_000 },
          { enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 50_000 },
        ],
        sharedPolicyAllocations: [
          { month: 1, taxpayerAllocationBps: 5_000 },
          { month: 1, taxpayerAllocationBps: 5_000 },
        ],
      }),
      p2025s,
      2_000_000,
      0,
      math,
    );
    expectEq(part4.warnings.some((w) => w.code === "FORM_8962_SHARED_ALLOCATION_DUPLICATE_MONTH"), true, "form8962 dup alloc warn");
    expectEq(part4.result.totalEnrollmentPremiumsCents, 250_000, "form8962 part4 50% month 1 only");
    expectEq(part4.result.sharedPolicyAllocationApplied, true, "form8962 part4 flag");

    // 5. Part V alternativeMarriageYear (MFJ vs QSS vs Single, pre-marriage vs post-marriage, contributionForIncome boundaries)
    const part5Input = Form8962InputSchema.parse({
      familySize: 2,
      region: "contiguous",
      months: [
        { enrollmentPremiumsCents: 60_000, slcspCents: 120_000, aptcCents: 55_000 },
        { enrollmentPremiumsCents: 60_000, slcspCents: 120_000, aptcCents: 55_000 },
      ],
      alternativeMarriageYear: {
        marriageMonth: 2,
        taxpayerPreMarriageMagiCents: 3_000_000,
        taxpayerPreMarriageFamilySize: 2,
        spousePreMarriageMagiCents: 2_000_000,
        spousePreMarriageFamilySize: 1,
      },
    });
    const part5Mfj = calculateForm8962(part5Input, p2025mfj, 12_000_000, 0, math);
    expectEq(part5Mfj.result.alternativeMarriageYearUsed, true, "form8962 part5 MFJ used");
    expectEq(part5Mfj.result.months[0].assistanceCents, 35_000, "form8962 part5 m0 effectivePtc===enroll uses standardAssistance");
    expectEq(part5Mfj.result.months[0].contributionCents, part5Mfj.result.monthlyContributionCents, "form8962 part5 m0 standard contribution");
    expectEq(part5Mfj.result.totalPtcCents, part5Mfj.result.alternativeMarriageYearPtcCents, "form8962 part5 totalPtc");
    const part5Qss = calculateForm8962(part5Input, p2025qss, 12_000_000, 0, math);
    expectEq(part5Qss.result.alternativeMarriageYearUsed, undefined, "form8962 part5 QSS ineligible");
    const part5Single = calculateForm8962(part5Input, p2025s, 12_000_000, 0, math);
    expectEq(part5Single.result.alternativeMarriageYearUsed, undefined, "form8962 part5 Single ineligible");

    const part5LowPtc = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [
          { enrollmentPremiumsCents: 100_000, slcspCents: 120_000, aptcCents: 90_000 },
          { enrollmentPremiumsCents: 100_000, slcspCents: 120_000, aptcCents: 90_000 },
        ],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 10_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5LowPtc.result.alternativeMarriageYearUsed, true, "form8962 part5 lowPtc used");
    expectEq(part5LowPtc.result.alternativeMarriageYearPtcCents, 50_000, "form8962 part5 half-enroll exact");
    expectEq(part5LowPtc.result.months[0].assistanceCents, 50_000, "form8962 part5 m0 assistance=effectivePtc");
    expectEq(part5LowPtc.result.months[0].contributionCents, 70_000, "form8962 part5 m0 contribution=slcsp-assistance");
    expectEq(part5LowPtc.result.months[1].assistanceCents, 0, "form8962 part5 m1 standardAssistance=0");

    // Part V where alternativeMarriageYearPtcCents > totalAptcCents (exercises Math.min(altPtc, totalAptc))
    const part5Capped = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 50_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5Capped.result.totalPtcCents, 50_000, "form8962 part5 capped at totalAptc");

    // Part V contributionForIncome edge cases: 2026 > 400% FPL (bps === null), 99% FPL, 100% FPL, negative income, exact 400% FPL
    const part5Edges = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 6_260_001,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 3_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Edges.result.alternativeMarriageYearUsed, true, "form8962 part5 2026 cliff taxpayer + eligible spouse");
    expectEq(part5Edges.result.alternativeMarriageYearPtcCents, 84_575, "form8962 part5 2026 cliff exact ptc");

    // Empty months array with annual present (kills months.length > 0 -> >= 0), and 99% FPL with no annual/months (kills annual?.aptcCents ?? 0 -> 1)
    const emptyMonthsWithAnnual = calculateForm8962(
      {
        ...Form8962InputSchema.parse({
          familySize: 1,
          region: "contiguous",
          annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 10_000 },
        }),
        months: [],
      },
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(emptyMonthsWithAnnual.result.eligible, true, "form8962 empty months falls back to annual aptc");
    expectEq(emptyMonthsWithAnnual.result.totalPtcCents, 100_000, "form8962 empty months falls back to annual ptc");

    const fpl99NoData = calculateForm8962(
      Form8962InputSchema.parse({ familySize: 1, region: "contiguous" }),
      p2025s,
      1_505_999,
      0,
      math,
    );
    expectEq(fpl99NoData.result.eligible, false, "form8962 99% fpl no annual/months ineligible");

    const nonPartVLowSlcsp = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 1,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 10_000, aptcCents: 0 }],
      }),
      p2025s,
      20_000_000,
      0,
      math,
    );
    expectEq(nonPartVLowSlcsp.result.months[0].assistanceCents, 0, "form8962 non-PartV standardAssistance=0");
    expectEq(nonPartVLowSlcsp.result.months[0].contributionCents, nonPartVLowSlcsp.result.monthlyContributionCents, "form8962 non-PartV contribution");

    const part5EqEnrollLowSlcsp = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 10_000, slcspCents: 50_000, aptcCents: 9_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5EqEnrollLowSlcsp.result.alternativeMarriageYearUsed, true, "form8962 part5 eqEnroll used");
    expectEq(part5EqEnrollLowSlcsp.result.months[0].contributionCents, part5EqEnrollLowSlcsp.result.monthlyContributionCents, "form8962 part5 eqEnroll keeps monthlyContribution");

    const part5ZeroContrib = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 50_000, aptcCents: 40_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 1_506_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 1_506_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      20_000_000,
      0,
      math,
    );
    expectEq(part5ZeroContrib.result.months[0].contributionCents, 0, "form8962 part5 slcsp===assistance gives 0 contribution");

    const part5Sub100Input = Form8962InputSchema.parse({
      familySize: 2,
      region: "contiguous",
      months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 90_000 }],
      alternativeMarriageYear: {
        marriageMonth: 2,
        taxpayerPreMarriageMagiCents: 0,
        taxpayerPreMarriageFamilySize: 1,
        spousePreMarriageMagiCents: 1_564_999,
        spousePreMarriageFamilySize: 1,
      },
    });
    const part5Sub100 = calculateForm8962(
      { ...part5Sub100Input, alternativeMarriageYear: { ...part5Sub100Input.alternativeMarriageYear, taxpayerPreMarriageMagiCents: -100 } },
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Sub100.result.alternativeMarriageYearPtcCents, 0, "form8962 part5 <100% FPL both ineligible");

    const part5Exact400 = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 200_000, slcspCents: 200_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 6_260_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 6_260_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2026mfj,
      15_000_000,
      0,
      math,
    );
    expectEq(part5Exact400.result.alternativeMarriageYearPtcCents > 0, true, "form8962 part5 exact 400% FPL eligible in 2026");

    // Part V where totalPtcCents === totalAptcCents (alternativeMarriageYearUsed must remain false)
    const part5NoExcess = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 15_000 }],
        alternativeMarriageYear: {
          marriageMonth: 2,
          taxpayerPreMarriageMagiCents: 2_000_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 2_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5NoExcess.result.alternativeMarriageYearUsed, false, "form8962 part5 totalPtc===totalAptc");

    // Part V where alternativeMarriageYearPtcCents === totalPtcCents (not strictly greater)
    const part5NotBetter = calculateForm8962(
      Form8962InputSchema.parse({
        familySize: 2,
        region: "contiguous",
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 90_000 }],
        alternativeMarriageYear: {
          marriageMonth: 1,
          taxpayerPreMarriageMagiCents: 2_000_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 2_000_000,
          spousePreMarriageFamilySize: 1,
        },
      }),
      p2025mfj,
      12_000_000,
      0,
      math,
    );
    expectEq(part5NotBetter.result.alternativeMarriageYearUsed, false, "form8962 part5 not better when marriageMonth=1");
  }
}
