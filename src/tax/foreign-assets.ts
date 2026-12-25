import type { EngineWarning } from "./core/engine-warning.js";
import { d, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { FilingStatus, TaxReturnInput } from "./core/schemas.js";
import { calculateForm2555, form2555Warnings } from "./form-2555.js";
import { type ObbbDeductionsResult, scheduleOneADeductionsCents } from "./obbb-deductions.js";

type ForeignAsset = NonNullable<TaxReturnInput["foreignAssets"]>["assets"][number];

const FORM_8938_THRESHOLDS_CENTS = {
  domestic: { joint: { yearEnd: d(100_000), anyTime: d(150_000) }, other: { yearEnd: d(50_000), anyTime: d(75_000) } },
  abroad: { joint: { yearEnd: d(400_000), anyTime: d(600_000) }, other: { yearEnd: d(200_000), anyTime: d(300_000) } },
} as const;
const FBAR_AGGREGATE_THRESHOLD_CENTS = d(10_000);

export interface ForeignAssetReporting {
  form8938: {
    required: boolean;
    livesAbroad: boolean;
    yearEndValueCents: number;
    maxValueCents: number;
    yearEndThresholdCents: number;
    anyTimeThresholdCents: number;
  };
  fbar: { primaryAggregateMaxCents: number; spouseAggregateMaxCents: number; primaryRequired: boolean; spouseRequired: boolean };
  scheduleB: { line7aAccount: boolean; line7aFbarRequired: boolean; line7bCountryCodes: string[]; line8ForeignTrust: boolean };
  accountIncomeCents: number;
}

const JOINT_ASSET_DIVISOR: Record<FilingStatus, 1 | 2> = { single: 1, hoh: 1, mfj: 1, mfs: 2 };

function form8938Thresholds(joint: boolean, livesAbroad: boolean) {
  const table = livesAbroad ? FORM_8938_THRESHOLDS_CENTS.abroad : FORM_8938_THRESHOLDS_CENTS.domestic;
  return joint ? table.joint : table.other;
}

function form8938Share(asset: ForeignAsset, value: number, filingStatus: FilingStatus): number {
  const divisor = asset.owner === "joint" ? JOINT_ASSET_DIVISOR[filingStatus] : 1;
  return Math.floor((value + divisor - 1) / divisor);
}

function fbarAggregate(assets: readonly ForeignAsset[], owner: "primary" | "spouse"): number {
  return sumSafeCents(assets.filter((a) => a.owner === owner || a.owner === "joint").map((a) => a.maxValueCents));
}

export function foreignAssetReporting(
  input: TaxReturnInput,
  params: Pick<ReturnTaxParams, "includesSpouseWages">,
  qualifiesAbroad: boolean,
): ForeignAssetReporting | undefined {
  const includesSpouse = params.includesSpouseWages;
  const reported = input.foreignAssets;
  if (!reported) return undefined;
  const assets = reported.assets.filter((a) => includesSpouse || a.owner !== "spouse");
  const specified = assets.filter((a) => a.interest === "financial_interest");
  const livesAbroad = reported.livesAbroad ?? qualifiesAbroad;
  const thresholds = form8938Thresholds(includesSpouse, livesAbroad);
  const yearEndValueCents = sumSafeCents(specified.map((a) => form8938Share(a, a.yearEndValueCents, input.filingStatus)));
  const maxValueCents = sumSafeCents(specified.map((a) => form8938Share(a, a.maxValueCents, input.filingStatus)));
  const accounts = assets.filter((a) => a.kind === "financial_account");
  const primaryAggregateMaxCents = fbarAggregate(accounts, "primary");
  const spouseAggregateMaxCents = includesSpouse ? fbarAggregate(accounts, "spouse") : 0;
  const fbarRequired =
    primaryAggregateMaxCents > FBAR_AGGREGATE_THRESHOLD_CENTS || spouseAggregateMaxCents > FBAR_AGGREGATE_THRESHOLD_CENTS;
  return {
    form8938: {
      required: yearEndValueCents > thresholds.yearEnd || maxValueCents > thresholds.anyTime,
      livesAbroad,
      yearEndValueCents,
      maxValueCents,
      yearEndThresholdCents: thresholds.yearEnd,
      anyTimeThresholdCents: thresholds.anyTime,
    },
    fbar: {
      primaryAggregateMaxCents,
      spouseAggregateMaxCents,
      primaryRequired: primaryAggregateMaxCents > FBAR_AGGREGATE_THRESHOLD_CENTS,
      spouseRequired: spouseAggregateMaxCents > FBAR_AGGREGATE_THRESHOLD_CENTS,
    },
    scheduleB: {
      line7aAccount: accounts.length > 0,
      line7aFbarRequired: fbarRequired,
      line7bCountryCodes: fbarRequired ? [...new Set(accounts.flatMap((a) => (a.countryCode ? [a.countryCode] : [])))].sort() : [],
      line8ForeignTrust: reported.foreignTrustGrantorOrDistribution,
    },
    accountIncomeCents: sumSafeCents(specified.map((a) => a.incomeCents)),
  };
}

function foreignAssetWarnings(r: ForeignAssetReporting | undefined, reportedInvestmentIncomeCents: number): EngineWarning[] {
  if (!r) return [];
  const warnings: EngineWarning[] = [];
  const target = { section: "review-section-advanced-forms" } as const;
  if (r.form8938.required)
    warnings.push({
      code: "FOREIGN_FORM_8938_REQUIRED",
      message: `Specified foreign financial assets of ${formatUsd(r.form8938.yearEndValueCents)} at year end and ${formatUsd(r.form8938.maxValueCents)} at their highest exceed the Form 8938 thresholds of ${formatUsd(r.form8938.yearEndThresholdCents)} and ${formatUsd(r.form8938.anyTimeThresholdCents)}. Attach Form 8938 to the return.`,
      target,
    });
  if (r.scheduleB.line7aFbarRequired)
    warnings.push({
      code: "FOREIGN_FBAR_REQUIRED",
      message: `Foreign accounts reached more than ${formatUsd(FBAR_AGGREGATE_THRESHOLD_CENTS)} in total during the year. FinCEN Form 114 is filed separately with FinCEN, not with the tax return, and is due April 15 with an automatic extension to October 15.`,
      target,
    });
  if (r.scheduleB.line7aFbarRequired && r.scheduleB.line7bCountryCodes.length === 0)
    warnings.push({
      code: "FOREIGN_ACCOUNT_COUNTRY_MISSING",
      message: "Schedule B, line 7b needs the country of each foreign account. Add the country to each account.",
      target,
    });
  if (r.accountIncomeCents > Math.max(0, reportedInvestmentIncomeCents))
    warnings.push({
      code: "FOREIGN_ACCOUNT_INCOME_NOT_ON_RETURN",
      message: `Foreign accounts and assets earned ${formatUsd(r.accountIncomeCents)}, more than the ${formatUsd(Math.max(0, reportedInvestmentIncomeCents))} of interest, dividends and capital gains on the return. Report the foreign income on Schedule B or Schedule D.`,
      target,
    });
  if (r.scheduleB.line8ForeignTrust)
    warnings.push({
      code: "FOREIGN_TRUST_FORM_3520_REVIEW",
      message:
        "A foreign trust distribution, grantor or transferor role may require Form 3520 and Form 3520-A, which TaxHarness does not prepare.",
      target,
    });
  return warnings;
}

export function internationalOutcome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  income: readonly number[],
  filed: { schedule8812?: unknown; obbbDeductions?: ObbbDeductionsResult } = {},
) {
  const form2555 = calculateForm2555(input, params, math);
  const foreignAssets = foreignAssetReporting(input, params, form2555?.people.some((p) => p.qualifies) ?? false);
  const territoryMagi = resolveTerritoryExclusionMagiContext(input, math);
  const territoryWarnings: EngineWarning[] = territoryMagi.hasConflict
    ? [
        {
          code: "TERRITORY_EXCLUSION_MAGI_CONFLICT",
          message:
            "Conflicting IRC sections 931/933 territory income exclusion amounts appear across schedules. Reconcile territory exclusion amounts before filing so federal MAGI worksheets are accurate.",
          target: { section: "review-section-advanced-forms" },
        },
      ]
    : [];
  const itemizesTerritoryIncome =
    filed.schedule8812 !== undefined || scheduleOneADeductionsCents({ obbbDeductions: filed.obbbDeductions, obbbDeductionsCents: 0 }) > 0;
  if (itemizesTerritoryIncome && !territoryMagi.hasConflict && territoryMagi.unattributedTerritoryCents > 0)
    territoryWarnings.push({
      code: "TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED",
      message: `${formatUsd(territoryMagi.unattributedTerritoryCents)} of excluded possession income is in modified AGI without a source. Enter it as Puerto Rico income (puertoRicoExcludedIncomeCents) or a Form 4563 exclusion (form4563ExclusionCents).`,
      target: { section: "review-section-advanced-forms" },
    });
  return {
    fields: { ...(form2555 && { form2555 }), ...(foreignAssets && { foreignAssets }) },
    warnings: [
      ...form2555Warnings(input, form2555, math),
      ...territoryWarnings,
      ...foreignAssetWarnings(foreignAssets, sumSafeCents(income.map((v) => Math.max(0, v)))),
    ],
  };
}
