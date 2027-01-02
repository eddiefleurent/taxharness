import { isSubjectToEarlyDistributionPenalty, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalSaltCapCents,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  optionalScheduleA,
  type ProgressiveBracket,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  seniorCount,
  stateItemizedDeductionCents,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { proratedDeductionApportionment, sourcedIncomeCents } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";

const FORM_NAME = "Mississippi Form 80-105";

const BRACKETS: Record<TaxYear, readonly ProgressiveBracket[]> = {
  2022: bracketTable([5_000, 10_000], [0, 40_000, 50_000]),
  2023: bracketTable([10_000], [0, 50_000]),
  2024: bracketTable([10_000], [0, 47_000]),
  2025: bracketTable([10_000], [0, 44_000]),
  2026: bracketTable([10_000], [0, 40_000]),
};

const STANDARD_DEDUCTION_CENTS: Record<FilingStatus, number> = { single: d(2_300), mfj: d(4_600), hoh: d(3_400), mfs: d(2_300) };

const PERSONAL_EXEMPTION_CENTS: Record<FilingStatus, number> = { single: d(6_000), mfj: d(12_000), hoh: d(8_000), mfs: d(6_000) };

const MS_PART_YEAR_ITEMIZED_WARNING = {
  code: "MS_PART_YEAR_ITEMIZED_ESTIMATE" as const,
  message:
    "Mississippi Form 80-205 allows only qualifying itemized expenses paid during Mississippi residency; this estimate uses the full-year Schedule A. Enter only Mississippi-period expenses before filing.",
};

const MS_SPOUSE_ALLOCATION_WARNING = {
  code: "MS_SPOUSE_INCOME_ALLOCATION_REVIEW" as const,
  message:
    "Review the combined-return spouse income and deduction allocations; this estimate uses attributable earned income (wages, self-employment, and nonemployee compensation).",
};

type W2Input = TaxReturnInput["w2s"][number];

const isMsState = (state: string): boolean => state.trim().toUpperCase() === "MS";
const hasW2StateLabel = (w2: W2Input): boolean =>
  w2.state.trim() !== "" || (w2.additionalStates ?? []).some((row) => row.state.trim() !== "");
const hasUnquantifiedMsRow = (w2: W2Input): boolean =>
  (w2.additionalStates ?? []).some((row) => isMsState(row.state) && row.incomeCents === undefined);

function msWagesByOwnerCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  math: LineMath,
  prorate: (cents: number) => number,
): number {
  return sumSafeCents(
    input.w2s
      .filter((w2) => w2.owner === owner)
      .map((w2) => {
        const box1Cents = math.line(w2.box1WagesCents);
        if (!hasW2StateLabel(w2)) return prorate(box1Cents);
        const additionalCents = sumSafeCents(
          (w2.additionalStates ?? []).filter((row) => isMsState(row.state)).map((row) => math.line(row.incomeCents ?? 0)),
        );
        const primaryRowCents = isMsState(w2.state) ? math.line(w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : box1Cents) : 0;
        const explicitCents = Math.min(box1Cents, sumSafeCents([primaryRowCents, additionalCents]));
        if (!hasUnquantifiedMsRow(w2)) return explicitCents;
        return Math.min(box1Cents, sumSafeCents([explicitCents, prorate(Math.max(0, sumSafeCents([box1Cents, -explicitCents])))]));
      }),
  );
}

function msInterestByOwnerCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  isPartYear: boolean,
  math: LineMath,
  prorate: (cents: number) => number,
): number {
  return sumSafeCents(
    input.form1099Ints
      .filter((form) => form.owner === owner)
      .map((form) => {
        const netCents = Math.max(
          0,
          sumSafeCents([math.line(form.box1InterestCents), -math.line(form.box2EarlyWithdrawalPenaltyCents ?? 0)]),
        );
        if (netCents <= 0) return 0;
        const stateCode = (form.state ?? "").trim();
        if (stateCode !== "") return isMsState(stateCode) ? netCents : 0;
        return isPartYear ? prorate(netCents) : 0;
      }),
  );
}

function msDividendsByOwnerCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  isPartYear: boolean,
  math: LineMath,
  prorate: (cents: number) => number,
): number {
  return sumSafeCents(
    input.form1099Divs
      .filter((form) => form.owner === owner)
      .map((form) => {
        const netCents = Math.max(
          0,
          sumSafeCents([
            math.line(form.box1aOrdinaryDividendsCents),
            math.line(form.box2aCapitalGainDistCents),
            -math.line(form.usTreasuryDividendCents ?? 0),
          ]),
        );
        if (netCents <= 0) return 0;
        const stateCode = (form.state ?? "").trim();
        if (stateCode !== "") return isMsState(stateCode) ? netCents : 0;
        return isPartYear ? prorate(netCents) : 0;
      }),
  );
}

export const MS_STATE_MODULE: StateModule<"MS"> = {
  code: "MS",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const addBacksCents = sumSafeCents([
      Math.max(0, federal.educatorExpenseDeductionCents ?? 0),
      Math.max(0, federal.studentLoanInterestDeductionCents ?? 0),
    ]);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const jointSpouse = isJointSpouseReturn(input);
    const primaryRetirementCents = Math.max(
      0,
      sumSafeCents([math.line(federal.primaryTaxableNonIraPensionCents ?? 0), math.line(federal.primaryTaxableIraDistributionCents ?? 0)]),
    );
    const spouseRetirementCents = jointSpouse
      ? Math.max(
          0,
          sumSafeCents([
            math.line(federal.spouseTaxableNonIraPensionCents ?? 0),
            math.line(federal.spouseTaxableIraDistributionCents ?? 0),
          ]),
        )
      : 0;
    const earlyDistributionCentsFor = (owner: "primary" | "spouse"): number => {
      const recipientAge =
        (owner === "primary" ? input.primaryAge : input.spouseAge) ??
        (owner === "primary"
          ? isPrimaryAtLeastAge(input, 65)
            ? 65
            : isPrimaryAtLeastAge(input, 60)
              ? 60
              : undefined
          : isSpouseAtLeastAge(input, 65)
            ? 65
            : isSpouseAtLeastAge(input, 60)
              ? 60
              : undefined);
      return Math.max(
        0,
        sumSafeCents(
          input.form1099Rs
            .filter((form) => (form.owner ?? "primary") === owner && isSubjectToEarlyDistributionPenalty(form, recipientAge))
            .map((form) => taxableAmountFor1099R(form)),
        ),
      );
    };
    const primaryQualifiedRetirementCents = Math.max(
      0,
      sumSafeCents([primaryRetirementCents, -Math.min(earlyDistributionCentsFor("primary"), primaryRetirementCents)]),
    );
    const spouseQualifiedRetirementCents = Math.max(
      0,
      sumSafeCents([spouseRetirementCents, -Math.min(earlyDistributionCentsFor("spouse"), spouseRetirementCents)]),
    );
    const primaryAtLeast60 = isPrimaryAtLeastAge(input, 60) || isPrimaryAtLeastAge(input, 65);
    const spouseAtLeast60 = jointSpouse && (isSpouseAtLeastAge(input, 60) || isSpouseAtLeastAge(input, 65));
    const retirementSubtractionCents = sumSafeCents([primaryQualifiedRetirementCents, spouseQualifiedRetirementCents]);
    const under60NonEarlyRetirementCents = sumSafeCents([
      primaryAtLeast60 ? 0 : primaryQualifiedRetirementCents,
      spouseAtLeast60 ? 0 : spouseQualifiedRetirementCents,
    ]);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MS", math);
    const muni = stateMuniInterestSummary(input, "MS", math);
    const msAgiCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        addBacksCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -ssSubtractionCents,
        -retirementSubtractionCents,
      ]),
    );
    const msStatus = isQss(input) ? "hoh" : input.filingStatus;
    const standardDeductionCents = STANDARD_DEDUCTION_CENTS[msStatus];
    const scheduleAComponents = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
    const itemizedDeductionCents = optionalScheduleA(input, federal)
      ? stateItemizedDeductionCents(input, federal.agiCents, {
          federal,
          math,
          realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
          includeGamblingLosses: false,
          includeCasualtyAndTheftLosses: true,
        })
      : 0;
    const { deductionCents, usedItemized } = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    const msGamblingCents = scheduleAComponents?.gamblingLossesCents ?? 0;
    const msGamblingChangesDeduction =
      msGamblingCents > 0 &&
      resolveStateDeduction(input, standardDeductionCents, sumSafeCents([itemizedDeductionCents, msGamblingCents])).deductionCents !==
        deductionCents;
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
    const exemptionCents = sumSafeCents([
      PERSONAL_EXEMPTION_CENTS[msStatus],
      d(1_500) * (dependentCount(input) + seniorCount(input) + blindCount),
    ]);
    const taxableIncomeCents = Math.max(0, sumSafeCents([msAgiCents, -deductionCents, -exemptionCents]));
    const w2WagesByOwner = (owner: "primary" | "spouse"): number =>
      sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map((w2) => math.line(w2.box1WagesCents)));
    const seProfitByOwner = (owner: "primary" | "spouse"): number =>
      math.line(owner === "primary" ? (federal.primarySeProfitCents ?? 0) : (federal.spouseSeProfitCents ?? 0));
    const earnedByOwner = (owner: "primary" | "spouse"): number =>
      Math.max(0, sumSafeCents([w2WagesByOwner(owner), seProfitByOwner(owner)]));
    const earned = [earnedByOwner("primary"), earnedByOwner("spouse")];
    const splitTaxOn = (taxableCents: number, primaryShareCents: number, spouseShareCents: number): number => {
      const secondShare = filerCount(input) === 2 ? Math.min(primaryShareCents, spouseShareCents, Math.floor(taxableCents / 2)) : 0;
      return sumSafeCents([
        computeBracketTaxCents(taxableCents - secondShare, BRACKETS[input.taxYear], "perBracket"),
        computeBracketTaxCents(secondShare, BRACKETS[input.taxYear], "perBracket"),
      ]);
    };
    const taxCents = splitTaxOn(taxableIncomeCents, earned[0] ?? 0, earned[1] ?? 0);
    const resident = buildCalculatedStateResult(input, math, {
      code: "MS",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Mississippi PTET add-back", amountCents: ptetAddbackCents }] : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Mississippi taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        ...(retirementSubtractionCents > 0
          ? [{ line: "Ret", label: "Retirement income subtraction", amountCents: retirementSubtractionCents }]
          : []),
        {
          line: "3",
          label: usedItemized ? "Mississippi itemized deductions" : "Mississippi standard deduction",
          amountCents: deductionCents,
        },
        { line: "4", label: "Mississippi personal exemption", amountCents: exemptionCents },
        { line: "5", label: "Mississippi taxable income", amountCents: taxableIncomeCents },
        { line: "6", label: "Mississippi income tax", amountCents: taxCents },
      ],
      warnings: [
        ...(msGamblingChangesDeduction
          ? [
              {
                code: "MS_GAMBLING_LOSSES_REVIEW" as const,
                message:
                  "Mississippi Form 80-108 line 7b disallows Mississippi casino gaming losses while allowing non-Mississippi gambling losses; scheduleA.gamblingLossesCents was excluded pending confirmation of loss source.",
              },
            ]
          : []),
        ...(filerCount(input) === 2 && federal.agiCents !== sumSafeCents(earned) ? [MS_SPOUSE_ALLOCATION_WARNING] : []),
        ...(under60NonEarlyRetirementCents > 0
          ? [
              {
                code: "MS_UNDER60_RETIREMENT_REVIEW" as const,
                message:
                  "Mississippi exempts qualified non-early retirement income once the recipient has met the retirement plan requirements, regardless of age; this estimate exempts non-early retirement income for under-60 filers. Verify plan retirement-age and service requirements before filing.",
              },
            ]
          : []),
        ...muni.muniInterestWarnings,
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
    const hasAmbiguousW2 = input.w2s.some((w2) => !hasW2StateLabel(w2) || hasUnquantifiedMsRow(w2));
    const hasPositiveSeProfit = seProfitByOwner("primary") > 0 || seProfitByOwner("spouse") > 0;
    const msAttributableFor = (isPartYear: boolean, prorate: (cents: number) => number): readonly [number, number] => {
      const byOwner = (owner: "primary" | "spouse"): number =>
        Math.max(
          0,
          sumSafeCents([
            msWagesByOwnerCents(input, owner, math, prorate),
            prorate(seProfitByOwner(owner)),
            msInterestByOwnerCents(input, owner, isPartYear, math, prorate),
            msDividendsByOwnerCents(input, owner, isPartYear, math, prorate),
          ]),
        );
      return [byOwner("primary"), byOwner("spouse")];
    };
    const apportionmentFor = (isPartYear: boolean) =>
      proratedDeductionApportionment(
        {
          code: "MS",
          formName: "Mississippi Form 80-205",
          totalIncomeCents: msAgiCents,
          deductionCents: sumSafeCents([deductionCents, exemptionCents]),
          taxBeforeCredits: (taxableCents, prorate) => {
            const [primaryMsCents, spouseMsCents] = msAttributableFor(isPartYear, prorate);
            return splitTaxOn(taxableCents, primaryMsCents, spouseMsCents);
          },
          credits: { nonrefundableCents: 0, refundableCents: 0 },
          ...(usedItemized && { partYearWarnings: [MS_PART_YEAR_ITEMIZED_WARNING] }),
          lines: { income: "MS AGI", deduction: "Prorated", taxable: "Taxable", tax: "Tax" },
        },
        math,
      );
    const baseApportionment = apportionmentFor(false);
    const hasResidentSpouseWarning = filerCount(input) === 2 && federal.agiCents !== sumSafeCents(earned);
    const hasSoleKnownEarner = (earned[0] === 0 || earned[1] === 0) && msAgiCents === sumSafeCents(earned);
    return {
      ...resident,
      apportionment: {
        ...baseApportionment,
        calculate(entry, ratio) {
          const isPartYear = entry.residency === "part_year";
          const statutory = apportionmentFor(isPartYear).calculate(entry, ratio);
          if (filerCount(input) !== 2) return statutory;
          const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
          const incomeCents = sourcedIncomeCents(entry, msAgiCents, prorate, math);
          const msAttributable = msAttributableFor(isPartYear, prorate);
          const [primaryMsCents, spouseMsCents] = msAttributable;
          const exactAttribution = sumSafeCents(msAttributable) === incomeCents;
          let splitLines: readonly { readonly line: string; readonly label: string; readonly amountCents: number }[] = [];
          if (primaryMsCents > 0 && spouseMsCents > 0 && exactAttribution) {
            const secondShare = Math.min(primaryMsCents, spouseMsCents, Math.floor(statutory.taxableIncomeCents / 2));
            const firstShare = Math.max(0, sumSafeCents([statutory.taxableIncomeCents, -secondShare]));
            const taxpayerTaxableCents = primaryMsCents >= spouseMsCents ? firstShare : secondShare;
            const spouseTaxableCents = primaryMsCents >= spouseMsCents ? secondShare : firstShare;
            splitLines = [
              { line: "MS AGI A", label: "Mississippi-source AGI (Taxpayer)", amountCents: primaryMsCents },
              { line: "MS AGI B", label: "Mississippi-source AGI (Spouse)", amountCents: spouseMsCents },
              { line: "Taxable A", label: "Mississippi taxable income (Taxpayer)", amountCents: taxpayerTaxableCents },
              { line: "Taxable B", label: "Mississippi taxable income (Spouse)", amountCents: spouseTaxableCents },
            ];
          }
          const needsSpouseAllocationReview =
            !hasResidentSpouseWarning && !hasSoleKnownEarner && (hasAmbiguousW2 || hasPositiveSeProfit || !exactAttribution);
          if (splitLines.length === 0 && !needsSpouseAllocationReview) return statutory;
          return {
            ...statutory,
            ...(splitLines.length > 0 ? { lines: [...statutory.lines, ...splitLines] } : {}),
            ...(needsSpouseAllocationReview ? { warnings: [...(statutory.warnings ?? []), MS_SPOUSE_ALLOCATION_WARNING] } : {}),
          };
        },
      },
    };
  },
};
