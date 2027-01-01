import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { DeferralPropertyType, DeferralTerm, Form8824Input } from "./core/schemas-individual-breaks.js";
import { applyRevProc200514Coordination } from "./form-8824-section121.js";
import type { EngineWarning } from "./guards.js";

export interface Form8824Result {
  propertyType?: DeferralPropertyType;
  term: DeferralTerm;
  isRealProperty: boolean;
  relinquishedBasisCents: number;
  likeKindFmvReceivedCents: number;
  cashBootReceivedCents: number;
  bootPaidCents: number;
  liabilitiesRelievedCents: number;
  liabilitiesAssumedCents: number;
  exchangeExpensesCents: number;
  netMortgageBootReceivedCents: number;
  netBootReceivedCents: number;
  realizedGainOrLossCents: number;
  section121ExcludedGainCents: number;
  recognizedGainCents: number;
  deferredGainCents: number;
  deferredLossCents: number;
  newBasisCents: number;
  ordinaryRecaptureCents: number;
  recognizedShortTermGainCents: number;
  recognizedLongTermGainCents: number;
  recognizedUnrecaptured1250GainCents: number;
}

interface Form8824Evaluation {
  result: Form8824Result;
  warnings: EngineWarning[];
}

interface Form8824Section121Context {
  applicableCapCents: number;
}

export function calculateForm8824(
  input: Form8824Input | undefined,
  math: LineMath,
  section121Context?: Form8824Section121Context,
): Form8824Evaluation | undefined {
  if (!input) return undefined;
  const { line } = math;
  const warnings: EngineWarning[] = [];

  const relinquishedBasisCents = line(input.relinquishedBasisCents);
  const likeKindFmvReceivedCents = line(input.likeKindFmvReceivedCents);
  const cashBootReceivedCents = line(input.cashBootReceivedCents);
  const bootPaidCents = line(input.bootPaidCents);
  const liabilitiesRelievedCents = line(input.liabilitiesRelievedCents);
  const liabilitiesAssumedCents = line(input.liabilitiesAssumedCents);
  const exchangeExpensesCents = line(input.exchangeExpensesCents);
  const requestedRecaptureCents = line(input.depreciationRecaptureCents);
  const totalUnrecaptured1250Cents = line(input.unrecapturedSection1250GainCents);

  if (!input.isRealProperty) {
    warnings.push({
      code: "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE",
      message:
        "Post-TCJA IRC section 1031 like-kind deferral applies only to real property held for trade, business, or investment use; verify non-real-property exchanges are reported as taxable dispositions.",
    });
  }
  if (input.relatedParty) {
    warnings.push({
      code: "FORM_8824_RELATED_PARTY_EXCHANGE",
      message:
        "Related-party like-kind exchange flagged: complete Form 8824, Part II and observe the 2-year holding period under IRC section 1031(f).",
    });
  }
  if (input.combinedSection121Exclusion) {
    warnings.push({
      code: "FORM_8824_SECTION_121_COMBINED_EXCHANGE",
      message:
        "Combined IRC section 121 principal residence exclusion and section 1031 exchange flagged: apply section 121 before section 1031 per Rev. Proc. 2005-14.",
    });
  }

  const netMortgageBootReceivedCents = Math.max(0, sumSafeCents([liabilitiesRelievedCents, -liabilitiesAssumedCents, -bootPaidCents]));
  const netBootReceivedCents = Math.max(0, sumSafeCents([cashBootReceivedCents, netMortgageBootReceivedCents, -exchangeExpensesCents]));

  const realizedGainOrLossCents = sumSafeCents([
    likeKindFmvReceivedCents,
    cashBootReceivedCents,
    liabilitiesRelievedCents,
    -relinquishedBasisCents,
    -bootPaidCents,
    -liabilitiesAssumedCents,
    -exchangeExpensesCents,
  ]);

  const applicableSection121CapCents = input.combinedSection121Exclusion
    ? input.section121ExclusionCapCents !== undefined
      ? line(input.section121ExclusionCapCents)
      : (section121Context?.applicableCapCents ?? 0)
    : 0;
  const coordinated =
    input.combinedSection121Exclusion && applicableSection121CapCents > 0 && realizedGainOrLossCents > 0
      ? applyRevProc200514Coordination({
          realizedGainOrLossCents,
          netBootReceivedCents,
          isRealProperty: input.isRealProperty,
          requestedRecaptureCents,
          totalUnrecaptured1250Cents,
          applicableSection121CapCents,
          relinquishedBasisCents,
          bootPaidCents,
          liabilitiesAssumedCents,
          exchangeExpensesCents,
          cashBootReceivedCents,
          liabilitiesRelievedCents,
        })
      : undefined;

  const section121ExcludedGainCents = coordinated?.section121ExcludedGainCents ?? 0;
  const { recognizedGainCents, deferredGainCents, deferredLossCents, ordinaryRecaptureCents } = recognizeExchangeGain(
    input,
    coordinated ? sumSafeCents([realizedGainOrLossCents, -section121ExcludedGainCents]) : realizedGainOrLossCents,
    coordinated ? Math.max(0, sumSafeCents([netBootReceivedCents, -section121ExcludedGainCents])) : netBootReceivedCents,
    requestedRecaptureCents,
  );

  if (deferredLossCents > 0) {
    warnings.push({
      code: "FORM_8824_LOSS_NOT_RECOGNIZED",
      message: `Realized loss of ${formatUsd(deferredLossCents)} is not recognized under IRC section 1031(c) and is preserved in the replacement property basis.`,
    });
  }

  const newBasisCents = coordinated
    ? coordinated.newBasisCents
    : sumSafeCents([
        relinquishedBasisCents,
        bootPaidCents,
        liabilitiesAssumedCents,
        exchangeExpensesCents,
        recognizedGainCents,
        -cashBootReceivedCents,
        -liabilitiesRelievedCents,
      ]);

  const recognizedCapitalGainCents = sumSafeCents([recognizedGainCents, -ordinaryRecaptureCents]);
  const recognizedShortTermGainCents = input.term === "short" ? recognizedCapitalGainCents : 0;
  const recognizedLongTermGainCents = input.term === "long" ? recognizedCapitalGainCents : 0;
  const recognizedUnrecaptured1250GainCents = input.term === "long" ? Math.min(recognizedLongTermGainCents, totalUnrecaptured1250Cents) : 0;

  return {
    result: {
      ...(input.propertyType !== undefined && { propertyType: input.propertyType }),
      term: input.term,
      isRealProperty: input.isRealProperty,
      relinquishedBasisCents,
      likeKindFmvReceivedCents,
      cashBootReceivedCents,
      bootPaidCents,
      liabilitiesRelievedCents,
      liabilitiesAssumedCents,
      exchangeExpensesCents,
      netMortgageBootReceivedCents,
      netBootReceivedCents,
      realizedGainOrLossCents,
      section121ExcludedGainCents,
      recognizedGainCents,
      deferredGainCents,
      deferredLossCents,
      newBasisCents,
      ordinaryRecaptureCents,
      recognizedShortTermGainCents,
      recognizedLongTermGainCents,
      recognizedUnrecaptured1250GainCents,
    },
    warnings,
  };
}

function recognizeExchangeGain(
  input: Pick<Form8824Input, "isRealProperty">,
  realizedGainOrLossCents: number,
  netBootReceivedCents: number,
  requestedRecaptureCents: number,
): { recognizedGainCents: number; deferredGainCents: number; deferredLossCents: number; ordinaryRecaptureCents: number } {
  const recognizedGainCents = input.isRealProperty
    ? Math.max(0, Math.min(realizedGainOrLossCents, netBootReceivedCents))
    : Math.max(0, realizedGainOrLossCents);
  const deferredGainCents = sumSafeCents([Math.max(0, realizedGainOrLossCents), -recognizedGainCents]);
  const deferredLossCents = Math.max(0, -realizedGainOrLossCents);
  const ordinaryRecaptureCents = Math.min(recognizedGainCents, requestedRecaptureCents);
  return { recognizedGainCents, deferredGainCents, deferredLossCents, ordinaryRecaptureCents };
}
