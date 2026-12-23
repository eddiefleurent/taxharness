import type { EngineWarning } from "./engine-warning.js";
import { form1099KBusinessCentsForOwner } from "./info-return-totals.js";
import type { LineMath } from "./line-math.js";
import { formatUsd, sumSafeCents } from "./money.js";
import { miscOwner, type ReturnTaxParams } from "./params.js";
import { computeScheduleCBusinessAmounts, type TaxReturnInput, type W2 } from "./schemas.js";

interface SelfEmploymentTax {
  seNetEarningsCents: number;
  seTaxCents: number;
  deductibleHalfSeTaxCents: number;
  primaryDeductibleHalfSeTaxCents: number;
  spouseDeductibleHalfSeTaxCents: number;
}

export function scheduleCProfitForOwner(
  input: Pick<TaxReturnInput, "scheduleCNetProfitCents" | "scheduleCOwner" | "spouseScheduleCNetProfitCents"> &
    Partial<Pick<TaxReturnInput, "scheduleCExpensesCents" | "scheduleCBusinesses" | "form1099Necs" | "form1099Ks" | "form1099Miscs">>,
  owner: "primary" | "spouse",
  includesSpouse: boolean,
): number {
  if (owner === "spouse" && !includesSpouse) return 0;
  const expensesCents = input.scheduleCExpensesCents ?? 0;
  const manualCents =
    owner === "primary"
      ? input.scheduleCOwner === "primary"
        ? sumSafeCents([input.scheduleCNetProfitCents, -expensesCents])
        : 0
      : sumSafeCents([
          input.scheduleCOwner === "spouse" ? sumSafeCents([input.scheduleCNetProfitCents, -expensesCents]) : 0,
          input.spouseScheduleCNetProfitCents,
        ]);
  const businessesCents = sumSafeCents(
    (input.scheduleCBusinesses ?? []).filter((b) => b.owner === owner).map((b) => computeScheduleCBusinessAmounts(b).netProfitCents),
  );
  const necCents = sumSafeCents((input.form1099Necs ?? []).filter((f) => f.owner === owner).map((f) => f.box1NonemployeeCompensationCents));
  const kCents = sumSafeCents(
    (input.form1099Ks ?? []).filter((f) => !f.isPersonalOrNonBusiness && f.owner === owner).map((f) => f.box1aGrossAmountCents),
  );
  const miscCents = sumSafeCents(
    (input.form1099Miscs ?? [])
      .filter((f) => f.subjectToSeTax && miscOwner(f, input) === owner)
      .map((f) => sumSafeCents([f.box1RentsCents, f.box2RoyaltiesCents, f.box3OtherIncomeCents, f.box8SubstitutePaymentsCents])),
  );
  return sumSafeCents([manualCents, businessesCents, necCents, kCents, miscCents]);
}

interface NecAndMiscSummary {
  scheduleCNetProfitCents: number;
  primarySeProfitCents: number;
  spouseSeProfitCents: number;
  primaryScalarSeProfitCents: number;
  spouseScalarSeProfitCents: number;
  primaryExpensesCents: number;
  spouseExpensesCents: number;
  primaryHasScalarActivity: boolean;
  spouseHasScalarActivity: boolean;
  primaryHasActivity: boolean;
  spouseHasActivity: boolean;
  hasScheduleCActivity: boolean;
  miscScheduleECents: number;
  miscRentsCents: number;
  miscRoyaltiesCents: number;
  otherIncomeCents: number;
  necAndMiscFedWithheldCents: number;
}

export function summarizeNecAndMisc(input: TaxReturnInput, params: ReturnTaxParams, { line }: LineMath): NecAndMiscSummary {
  const includedNecs = params.includesSpouseWages ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  const primaryNecCents = line(
    sumSafeCents(includedNecs.filter((f) => f.owner === "primary").map((f) => f.box1NonemployeeCompensationCents)),
  );
  const spouseNecCents = params.includesSpouseWages
    ? line(sumSafeCents(includedNecs.filter((f) => f.owner === "spouse").map((f) => f.box1NonemployeeCompensationCents)))
    : 0;
  const necFedWithheldCents = sumSafeCents(includedNecs.map((f) => f.box4FedWithheldCents));
  const includedMiscs = params.includesSpouseWages
    ? input.form1099Miscs
    : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const seMiscs = includedMiscs.filter((f) => f.subjectToSeTax);
  const seMiscAmountCents = (f: (typeof seMiscs)[number]) =>
    sumSafeCents([f.box1RentsCents, f.box2RoyaltiesCents, f.box3OtherIncomeCents, f.box8SubstitutePaymentsCents]);
  const primaryMiscSeCents = line(sumSafeCents(seMiscs.filter((f) => miscOwner(f, input) === "primary").map(seMiscAmountCents)));
  const spouseMiscSeCents = params.includesSpouseWages
    ? line(sumSafeCents(seMiscs.filter((f) => miscOwner(f, input) === "spouse").map(seMiscAmountCents)))
    : 0;
  const passiveMiscs = includedMiscs.filter((f) => !f.subjectToSeTax);
  const miscRentsCents = line(sumSafeCents(passiveMiscs.map((f) => f.box1RentsCents)));
  const miscRoyaltiesCents = line(sumSafeCents(passiveMiscs.map((f) => f.box2RoyaltiesCents)));
  const miscScheduleECents = sumSafeCents([miscRentsCents, miscRoyaltiesCents]);
  const otherIncomeCents = line(
    sumSafeCents(
      includedMiscs.filter((f) => !f.subjectToSeTax).map((f) => sumSafeCents([f.box3OtherIncomeCents, f.box8SubstitutePaymentsCents])),
    ),
  );
  const miscFedWithheldCents = sumSafeCents(includedMiscs.map((f) => f.box4FedWithheldCents));
  const baseScheduleCCents = line(input.scheduleCNetProfitCents);
  const expensesCents = line(input.scheduleCExpensesCents);
  const primaryExpensesCents = input.scheduleCOwner === "primary" ? expensesCents : 0;
  const spouseExpensesCents = params.includesSpouseWages && input.scheduleCOwner === "spouse" ? expensesCents : 0;
  const primaryBaseCents = sumSafeCents([
    input.scheduleCOwner === "primary" ? baseScheduleCCents : 0,
    primaryMiscSeCents,
    -primaryExpensesCents,
  ]);
  const spouseBaseCents = params.includesSpouseWages
    ? sumSafeCents([
        input.scheduleCOwner === "spouse" ? baseScheduleCCents : 0,
        line(input.spouseScheduleCNetProfitCents),
        spouseMiscSeCents,
        -spouseExpensesCents,
      ])
    : 0;
  const businesses = input.scheduleCBusinesses ?? [];
  const primaryBusinesses = businesses.filter((b) => b.owner === "primary");
  const spouseBusinesses = params.includesSpouseWages ? businesses.filter((b) => b.owner === "spouse") : [];
  const primaryBusinessesNetCents = sumSafeCents(primaryBusinesses.map((b) => computeScheduleCBusinessAmounts(b, line).netProfitCents));
  const spouseBusinessesNetCents = sumSafeCents(spouseBusinesses.map((b) => computeScheduleCBusinessAmounts(b, line).netProfitCents));
  const primaryKcents = line(form1099KBusinessCentsForOwner(input, "primary"));
  const spouseKcents = params.includesSpouseWages ? line(form1099KBusinessCentsForOwner(input, "spouse")) : 0;
  const primaryScalarSeProfitCents = sumSafeCents([primaryBaseCents, primaryNecCents, primaryKcents]);
  const spouseScalarSeProfitCents = sumSafeCents([spouseBaseCents, spouseNecCents, spouseKcents]);
  const primarySeProfitCents = sumSafeCents([primaryScalarSeProfitCents, primaryBusinessesNetCents]);
  const spouseSeProfitCents = sumSafeCents([spouseScalarSeProfitCents, spouseBusinessesNetCents]);
  const scheduleCNetProfitCents = sumSafeCents([primarySeProfitCents, spouseSeProfitCents]);
  const primaryHasScalarActivity =
    primaryScalarSeProfitCents !== 0 ||
    primaryNecCents > 0 ||
    primaryKcents > 0 ||
    primaryMiscSeCents !== 0 ||
    primaryExpensesCents > 0 ||
    (input.scheduleCOwner === "primary" && baseScheduleCCents !== 0);
  const spouseHasScalarActivity =
    params.includesSpouseWages &&
    (spouseScalarSeProfitCents !== 0 ||
      spouseNecCents > 0 ||
      spouseKcents > 0 ||
      spouseMiscSeCents !== 0 ||
      spouseExpensesCents > 0 ||
      (input.scheduleCOwner === "spouse" && baseScheduleCCents !== 0) ||
      line(input.spouseScheduleCNetProfitCents) !== 0);
  const primaryHasActivity = primarySeProfitCents !== 0 || primaryBusinesses.length > 0 || primaryHasScalarActivity;
  const spouseHasActivity =
    params.includesSpouseWages && (spouseSeProfitCents !== 0 || spouseBusinesses.length > 0 || spouseHasScalarActivity);
  const hasScheduleCActivity = primaryHasActivity || spouseHasActivity;
  const necAndMiscFedWithheldCents = sumSafeCents([necFedWithheldCents, miscFedWithheldCents]);
  return {
    scheduleCNetProfitCents,
    primarySeProfitCents,
    spouseSeProfitCents,
    primaryScalarSeProfitCents,
    spouseScalarSeProfitCents,
    primaryExpensesCents,
    spouseExpensesCents,
    primaryHasScalarActivity,
    spouseHasScalarActivity,
    primaryHasActivity,
    spouseHasActivity,
    hasScheduleCActivity,
    miscScheduleECents,
    miscRentsCents,
    miscRoyaltiesCents,
    otherIncomeCents,
    necAndMiscFedWithheldCents,
  };
}

export function w2SsWagesTipsAndRrtaCents(w2s: readonly W2[], owner: "primary" | "spouse"): number {
  return sumSafeCents(
    w2s
      .filter((w) => w.owner === owner)
      .map((w) => sumSafeCents([w.box3SsWagesCents, w.box7SocialSecurityTipsCents ?? 0, w.rrtaCompensationCents ?? 0])),
  );
}

function calculateOwnerSelfEmploymentTax(
  w2s: readonly W2[],
  owner: "primary" | "spouse",
  profitCents: number,
  params: ReturnTaxParams,
  { line, applyRationalRate }: LineMath,
  priorSsWagesCents = 0,
): { seNetEarningsCents: number; seOasdiBaseCents: number; seTaxCents: number; deductibleHalfSeTaxCents: number } {
  const ownerSsWagesCents = line(sumSafeCents([w2SsWagesTipsAndRrtaCents(w2s, owner), priorSsWagesCents]));
  const rawSeNetEarningsCents = profitCents > 0 ? applyRationalRate(profitCents, 9235n, 10000n) : 0;
  const hasSeTax = rawSeNetEarningsCents >= 400_00;
  const seNetEarningsCents = hasSeTax ? rawSeNetEarningsCents : 0;
  const remainingOasdiCapCents = Math.max(0, params.federal.oasdiWageBaseCents - ownerSsWagesCents);
  const seOasdiBaseCents = Math.min(seNetEarningsCents, remainingOasdiCapCents);
  const seOasdiTaxCents = hasSeTax ? applyRationalRate(seOasdiBaseCents, 124n, 1000n) : 0;
  const seMedicareTaxCents = hasSeTax ? applyRationalRate(seNetEarningsCents, 29n, 1000n) : 0;
  const seTaxCents = seOasdiTaxCents + seMedicareTaxCents;
  const deductibleHalfSeTaxCents = hasSeTax ? applyRationalRate(seTaxCents, 1n, 2n) : 0;
  return { seNetEarningsCents, seOasdiBaseCents, seTaxCents, deductibleHalfSeTaxCents };
}

interface SelfEmploymentAdjustments {
  primaryFarmProfitCents?: number;
  spouseFarmProfitCents?: number;
  primaryClergyHousingCents?: number;
  spouseClergyHousingCents?: number;
  primaryClergySeExempt?: boolean;
  spouseClergySeExempt?: boolean;
  primaryExemptProfitCents?: number;
  spouseExemptProfitCents?: number;
}

function adjustedOwnerSeProfitCents(
  baseProfitCents: number,
  farmProfitCents: number,
  clergyHousingCents: number,
  clergySeExempt: boolean,
  exemptProfitCents: number | undefined,
): number {
  const combinedCents = sumSafeCents([baseProfitCents, farmProfitCents]);
  if (clergySeExempt) {
    if (exemptProfitCents !== undefined) {
      return Math.max(0, sumSafeCents([combinedCents, -exemptProfitCents]));
    }
    return 0;
  }
  return sumSafeCents([combinedCents, clergyHousingCents]);
}

export function calculateSelfEmploymentTax(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  primarySeProfitCents: number,
  spouseSeProfitCents: number,
  math: LineMath,
  priorSsWagesByOwner?: Partial<Record<"primary" | "spouse", number>>,
  adjustments?: SelfEmploymentAdjustments,
): SelfEmploymentTax {
  const effectivePrimaryProfitCents = adjustedOwnerSeProfitCents(
    primarySeProfitCents,
    adjustments?.primaryFarmProfitCents ?? 0,
    adjustments?.primaryClergyHousingCents ?? 0,
    adjustments?.primaryClergySeExempt === true,
    adjustments?.primaryExemptProfitCents,
  );
  const effectiveSpouseProfitCents = adjustedOwnerSeProfitCents(
    spouseSeProfitCents,
    adjustments?.spouseFarmProfitCents ?? 0,
    adjustments?.spouseClergyHousingCents ?? 0,
    adjustments?.spouseClergySeExempt === true,
    adjustments?.spouseExemptProfitCents,
  );
  const primary = calculateOwnerSelfEmploymentTax(
    input.w2s,
    "primary",
    effectivePrimaryProfitCents,
    params,
    math,
    priorSsWagesByOwner?.primary ?? 0,
  );
  const spouse = calculateOwnerSelfEmploymentTax(
    input.w2s,
    "spouse",
    effectiveSpouseProfitCents,
    params,
    math,
    priorSsWagesByOwner?.spouse ?? 0,
  );
  return {
    seNetEarningsCents: sumSafeCents([primary.seNetEarningsCents, spouse.seNetEarningsCents]),
    seTaxCents: sumSafeCents([primary.seTaxCents, spouse.seTaxCents]),
    deductibleHalfSeTaxCents: sumSafeCents([primary.deductibleHalfSeTaxCents, spouse.deductibleHalfSeTaxCents]),
    primaryDeductibleHalfSeTaxCents: primary.deductibleHalfSeTaxCents,
    spouseDeductibleHalfSeTaxCents: spouse.deductibleHalfSeTaxCents,
  };
}

export function w2Box3MissingSeWarnings(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  primarySeProfitCents: number,
  spouseSeProfitCents: number,
  math: LineMath,
  priorSsWagesByOwner?: Partial<Record<"primary" | "spouse", number>>,
  adjustments?: SelfEmploymentAdjustments,
): EngineWarning[] {
  const candidates = input.w2s
    .map((w2, index) => ({ w2, index }))
    .filter(
      ({ w2 }) =>
        (w2.owner !== "spouse" || params.includesSpouseWages) &&
        w2.box1WagesCents > 0 &&
        w2.box3SsWagesCents === 0 &&
        (w2.rrtaCompensationCents ?? 0) === 0,
    );
  if (candidates.length === 0) return [];
  const effectivePrimaryProfitCents = adjustedOwnerSeProfitCents(
    primarySeProfitCents,
    adjustments?.primaryFarmProfitCents ?? 0,
    adjustments?.primaryClergyHousingCents ?? 0,
    adjustments?.primaryClergySeExempt === true,
    adjustments?.primaryExemptProfitCents,
  );
  const effectiveSpouseProfitCents = adjustedOwnerSeProfitCents(
    spouseSeProfitCents,
    adjustments?.spouseFarmProfitCents ?? 0,
    adjustments?.spouseClergyHousingCents ?? 0,
    adjustments?.spouseClergySeExempt === true,
    adjustments?.spouseExemptProfitCents,
  );
  const primaryOasdiBaseCents = calculateOwnerSelfEmploymentTax(
    input.w2s,
    "primary",
    effectivePrimaryProfitCents,
    params,
    math,
    priorSsWagesByOwner?.primary ?? 0,
  ).seOasdiBaseCents;
  const spouseOasdiBaseCents = params.includesSpouseWages
    ? calculateOwnerSelfEmploymentTax(input.w2s, "spouse", effectiveSpouseProfitCents, params, math, priorSsWagesByOwner?.spouse ?? 0)
        .seOasdiBaseCents
    : 0;
  return candidates.flatMap(({ w2, index }) => {
    const ownerOasdiBaseCents = w2.owner === "spouse" ? spouseOasdiBaseCents : primaryOasdiBaseCents;
    if (ownerOasdiBaseCents <= 0) return [];
    return [
      {
        code: "W2_BOX3_MISSING_WITH_SE_TAX",
        message: `W-2 record ${index + 1} (${w2.owner}) has Box 1 wages (${formatUsd(w2.box1WagesCents)}) with Box 3 Social Security wages blank or $0, and Schedule SE taxes ${formatUsd(ownerOasdiBaseCents)} of self-employment earnings for Social Security. Enter W-2 Box 3 wages if this job was covered by Social Security so Schedule SE does not overstate Social Security tax.`,
        target: { group: "w2s" as const, index, field: "box3SsWagesCents" },
      },
    ];
  });
}
