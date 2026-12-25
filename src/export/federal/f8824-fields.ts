import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8824_FIELDS = {
  line7RelatedPartyYes: p1("c1_1[0]"),
  line7RelatedPartyNo: p1("c1_1[1]"),
  line15BootReceived: p2("f2_8[0]"),
  line16LikeKindFmvReceived: p2("f2_11[0]"),
  line17TotalReceived: p2("f2_12[0]"),
  line18BasisGivenUpNetPaid: p2("f2_13[0]"),
  line19RealizedGainOrLoss: p2("f2_16[0]"),
  line20SmallerOfBootOrRealized: p2("f2_17[0]"),
  line21OrdinaryRecapture: p2("f2_18[0]"),
  line22CapitalRecognizedGain: p2("f2_19[0]"),
  line23RecognizedGain: p2("f2_20[0]"),
  line24DeferredGainOrLoss: p2("f2_21[0]"),
  line25BasisReceived: p2("f2_22[0]"),
} as const;

const FORM_8824_FIELDS_2026 = {
  ...FORM_8824_FIELDS,
  line19RealizedGainOrLoss: p2("f2_15[0]"),
  line20SmallerOfBootOrRealized: p2("f2_16[0]"),
  line21OrdinaryRecapture: p2("f2_17[0]"),
  line22CapitalRecognizedGain: p2("f2_18[0]"),
  line23RecognizedGain: p2("f2_19[0]"),
  line24DeferredGainOrLoss: p2("f2_20[0]"),
  line25BasisReceived: p2("f2_21[0]"),
} as const;

export function form8824FieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_8824_FIELDS_2026 : FORM_8824_FIELDS;
}

export function form8824Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form8824;
  return (
    (form?.relinquishedBasisCents ?? 0) > 0 ||
    (form?.likeKindFmvReceivedCents ?? 0) > 0 ||
    (form?.cashBootReceivedCents ?? 0) > 0 ||
    (form?.recognizedGainCents ?? 0) > 0 ||
    (form?.deferredGainCents ?? 0) > 0 ||
    (form?.deferredLossCents ?? 0) > 0
  );
}

export function mapForm8824Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form8824;
  if (!form || !form8824Triggered(input, result)) return out.done();

  const F = federal.taxYear >= 2026 ? FORM_8824_FIELDS_2026 : FORM_8824_FIELDS;
  const relatedParty = input.form8824?.relatedParty ?? false;
  out.check(relatedParty ? F.line7RelatedPartyYes : F.line7RelatedPartyNo, true);

  const line15Cents = form.netBootReceivedCents;
  const line17Cents = sumSafeCents([line15Cents, form.likeKindFmvReceivedCents]);
  const line18Cents = sumSafeCents([line17Cents, -form.realizedGainOrLossCents]);
  const line20Cents =
    form.section121ExcludedGainCents > 0
      ? Math.min(
          positive(sumSafeCents([line15Cents, -form.section121ExcludedGainCents])),
          positive(sumSafeCents([form.realizedGainOrLossCents, -form.section121ExcludedGainCents])),
        )
      : positive(Math.min(line15Cents, form.realizedGainOrLossCents));
  const line22Cents = positive(sumSafeCents([form.recognizedGainCents, -form.ordinaryRecaptureCents]));
  const line24Cents = sumSafeCents([form.deferredGainCents, -form.deferredLossCents]);

  out.amount(F.line15BootReceived, line15Cents);
  out.amount(F.line16LikeKindFmvReceived, form.likeKindFmvReceivedCents);
  out.amount(F.line17TotalReceived, line17Cents);
  out.amount(F.line18BasisGivenUpNetPaid, line18Cents);
  out.amount(F.line19RealizedGainOrLoss, form.realizedGainOrLossCents);
  out.amount(F.line20SmallerOfBootOrRealized, line20Cents);
  out.nonZero(F.line21OrdinaryRecapture, form.ordinaryRecaptureCents);
  out.amount(F.line22CapitalRecognizedGain, line22Cents);
  out.amount(F.line23RecognizedGain, form.recognizedGainCents);
  out.amount(F.line24DeferredGainOrLoss, line24Cents);
  out.amount(F.line25BasisReceived, form.newBasisCents);

  if (form.section121ExcludedGainCents > 0) {
    out.step({
      code: "FORM_8824_SECTION_121_EXCLUSION_NOTE",
      message: `Form 8824: write "Section 121 exclusion under Rev. Proc. 2005-14" and note the ${formatUsd(form.section121ExcludedGainCents)} excluded gain on Form 8824.`,
    });
  }

  if (relatedParty) {
    out.diverge(
      divergence(
        "FORM_8824_RELATED_PARTY_REQUIRED",
        "Form 8824",
        "this exchange involved a related party and Part II disposition information is not modeled.",
      ),
    );
  } else if (!form.isRealProperty) {
    out.diverge(
      divergence(
        "FORM_8824_NON_REAL_PROPERTY_REQUIRED",
        "Form 8824",
        "this exchange is not real property and must be reported as a taxable disposition instead of a like-kind exchange.",
      ),
    );
  } else if (
    line20Cents !== form.recognizedGainCents ||
    sumSafeCents([line22Cents, form.ordinaryRecaptureCents]) !== form.recognizedGainCents ||
    form.recognizedShortTermGainCents + form.recognizedLongTermGainCents !== line22Cents
  ) {
    out.diverge(
      divergence("FORM_8824_MISMATCH", "Form 8824", "line 23 does not match the recognized gain reported on Schedule D or Form 4797."),
    );
  }
  return out.done();
}
