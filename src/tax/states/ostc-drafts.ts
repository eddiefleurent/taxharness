import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import { normalizeBox12Code, RATIO_ABOVE_ONE_STATES, type TaxReturnInput, type W2 } from "../core/schemas.js";
import { clampUnit, divR, ONE, ZERO } from "./apportionment-ratio.js";
import { runPostOstcAdjustment } from "./apportionment-summary.js";
import { computeStatePtetSummary } from "./ptet-settlement.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

type SettledDraft = Parameters<typeof runPostOstcAdjustment>[0] & {
  worldwideIncomeCents?: number;
  reciprocity?: { readonly exempt: boolean };
};

export interface FlatOstcBaseAdjustment {
  w2AddbackCents: number;
  w2Box1Cents: number;
  unattributable: boolean;
}

interface PreExclusionOstcFields {
  ostcPtetExclusionCents: number;
  ostcPreExclusionRatio: Rational;
  ostcPreExclusionSourceIncomeCents: number;
}

const STATE_W2_BOX12_ADDBACKS: Partial<Record<FilingStateCode, ReadonlySet<string>>> = {
  CA: new Set(["W"]),
  NJ: new Set(["E", "F", "G", "S", "W"]),
  PA: new Set(["D", "E", "F", "G", "S"]),
};
const FLAT_OSTC_CLAIMANTS: readonly FilingStateCode[] = ["IN", "PA"];
const HSA_DISALLOWING_STATES: ReadonlySet<FilingStateCode> = new Set(["CA", "NJ"]);

function sumBox12ByCodes(w2s: readonly W2[], codes: ReadonlySet<string>, includesSpouse: boolean, math: LineMath): number {
  const sumOwner = (isSpouse: boolean) =>
    math.line(
      sumSafeCents(
        w2s
          .filter((w2) => (isSpouse ? w2.owner === "spouse" : w2.owner !== "spouse"))
          .flatMap((w2) =>
            (w2.box12 ?? []).filter((entry) => codes.has(normalizeBox12Code(entry.code))).map((entry) => Math.max(0, entry.amountCents)),
          ),
      ),
    );
  return sumSafeCents([sumOwner(false), includesSpouse ? sumOwner(true) : 0]);
}

function flatOstcBaseFields(
  row: SettledDraft,
  flatClaimants: readonly FilingStateCode[],
  input: TaxReturnInput,
  federal: StateFederalContext | undefined,
  math: LineMath,
): { ostcFlatBaseByClaimant: Partial<Record<FilingStateCode, FlatOstcBaseAdjustment>> } | undefined {
  const otherCode = row.entry.state;
  const otherCodes = STATE_W2_BOX12_ADDBACKS[otherCode];
  if (row.entry.residency !== "nonresident" || row.reciprocity?.exempt === true || !otherCodes || flatClaimants.length === 0) {
    return undefined;
  }
  const includesSpouse = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const includedW2s = includesSpouse ? input.w2s : input.w2s.filter((w2) => w2.owner !== "spouse");
  const otherW2s = includedW2s.filter((w2) => w2.state.trim().toUpperCase() === otherCode);
  const nonOtherW2s = includedW2s.filter((w2) => w2.state.trim().toUpperCase() !== otherCode);
  const w2Box1Cents = math.line(sumSafeCents(otherW2s.map((w2) => w2.box1WagesCents)));
  const directHsaCents = HSA_DISALLOWING_STATES.has(otherCode) ? math.line(federal?.hsaDeductionCents ?? 0) : 0;
  const caLines = row.state.lines ?? [];
  const caAdditionsCents = sumSafeCents([
    caLines.find((item) => item.line === "16")?.amountCents ?? 0,
    -(caLines.find((item) => item.line === "PTET-ADD")?.amountCents ?? 0),
  ]);
  const byClaimant: Partial<Record<FilingStateCode, FlatOstcBaseAdjustment>> = {};
  for (const claimant of flatClaimants) {
    if (claimant === otherCode) continue;
    const claimingCodes = STATE_W2_BOX12_ADDBACKS[claimant];
    const diffCodes = new Set([...otherCodes].filter((code) => !claimingCodes?.has(code)));
    const w2AddbackCents = sumBox12ByCodes(otherW2s, diffCodes, includesSpouse, math);
    const untaggedAddbackCents = sumBox12ByCodes(nonOtherW2s, diffCodes, includesSpouse, math);
    const caExtraCents = otherCode === "CA" ? sumSafeCents([caAdditionsCents, -w2AddbackCents]) : 0;
    const unattributable = untaggedAddbackCents > 0 || directHsaCents > 0 || caExtraCents > 0;
    if (unattributable || w2AddbackCents > 0) {
      byClaimant[claimant] = { w2AddbackCents, w2Box1Cents, unattributable };
    }
  }
  return Object.keys(byClaimant).length > 0 ? { ostcFlatBaseByClaimant: byClaimant } : undefined;
}

function preExclusionOstcFields(row: SettledDraft, input: TaxReturnInput, math: LineMath): PreExclusionOstcFields | undefined {
  if (
    row.entry.residency === "full_year" ||
    row.entry.apportionmentRatio !== undefined ||
    row.reciprocity?.exempt === true ||
    row.entry.stateSourceIncomeCents === undefined ||
    row.worldwideIncomeCents === undefined
  ) {
    return undefined;
  }
  const summary = computeStatePtetSummary(input, row.entry.state, math);
  if (summary.exclusionCents <= 0 || summary.entityPtetPaidCents <= 0) {
    return undefined;
  }
  const preExclusionSourceCents = sumSafeCents([row.entry.stateSourceIncomeCents, summary.exclusionCents]);
  const preExclusionWorldwideCents = sumSafeCents([row.worldwideIncomeCents, summary.exclusionCents]);
  const ostcPreExclusionRatio =
    preExclusionSourceCents <= 0
      ? ZERO
      : preExclusionWorldwideCents <= 0
        ? ONE
        : RATIO_ABOVE_ONE_STATES.has(row.entry.state)
          ? divR({ num: BigInt(preExclusionSourceCents), den: 1n }, { num: BigInt(preExclusionWorldwideCents), den: 1n })
          : clampUnit({ num: BigInt(preExclusionSourceCents), den: BigInt(preExclusionWorldwideCents) });
  return {
    ostcPtetExclusionCents: summary.exclusionCents,
    ostcPreExclusionRatio,
    ostcPreExclusionSourceIncomeCents: Math.max(0, preExclusionSourceCents),
  };
}

export function ostcDraftRows<T extends SettledDraft>(
  drafts: readonly T[],
  input: TaxReturnInput,
  math: LineMath,
  federal?: StateFederalContext,
) {
  const flatClaimants = FLAT_OSTC_CLAIMANTS.filter((code) =>
    drafts.some((draft) => draft.entry.state === code && draft.entry.residency === "full_year"),
  );
  return drafts.map((row) => {
    const { deltaCents } = runPostOstcAdjustment(row, input, row.ostcEligibleTaxCents, math);
    const preExclusion = preExclusionOstcFields(row, input, math);
    const flatBase = flatOstcBaseFields(row, flatClaimants, input, federal, math);
    return {
      ...row,
      ...preExclusion,
      ...flatBase,
      apportionedTaxBeforeCreditsCents: row.ostcEligibleTaxCents,
      taxPaidCents: Math.max(0, sumSafeCents([row.ostcEligibleTaxCents, Math.min(0, deltaCents)])),
    };
  });
}
