import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents, formatIrsDollarString, lineRound } from "../field-format.js";
import { FORM_4684_FIELDS, type Form4684FieldMap, sectionACols, sectionBCols } from "./f4684-field-names.js";
import { FORM_4684_OVERRIDES_2026 } from "./f4684-fields-2026.js";
import { divergence, type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

export { FORM_4684_FIELDS };

const FORM_4684_FIELDS_2026 = { ...FORM_4684_FIELDS, ...FORM_4684_OVERRIDES_2026 } as const;

type SectionAEvent = NonNullable<TaxCalculationResult["federal"]["form4684"]>["sectionAEvents"][number];

export function form4684Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form4684;
  if (!form) return false;
  return form.sectionAEvents.length > 0 || form.sectionBEvents.length > 0;
}

function formatFemaCodeParts(code: string | undefined): { prefix: string; digits: string } {
  const clean = (code ?? "").trim().toUpperCase();
  if (!clean) return { prefix: "", digits: "" };
  const match = clean.match(/^([A-Z]{1,4})[- ]?(\d{1,4})/);
  if (match) return { prefix: match[1] ?? "", digits: match[2] ?? "" };
  const digits = clean.replace(/\D/g, "").slice(0, 4);
  const letters = clean.replace(/[^A-Z]/g, "").slice(0, 4);
  return { prefix: letters, digits };
}

function buildPropertyContinuation(params: {
  taxYear: number;
  partLabel: string;
  subtitle: string;
  roundingMode: RoundingMode;
  basisHeader: string;
  insuranceHeader: string;
  gainHeader: string;
  lossHeader: string;
  totalLabel: string;
  parentField: string;
  totalLossCents: number;
  items: readonly { description?: string; basisCents: number; insuranceCents: number; gainCents: number; lossCents: number }[];
}) {
  const rawLosses = params.items.map((item) => item.lossCents);
  const allocated =
    params.roundingMode === "wholeDollar"
      ? allocateWholeDollarsCents(rawLosses, lineRound(params.totalLossCents, params.roundingMode))
      : rawLosses;
  const fmt = (cents: number) => formatIrsDollarString(cents, params.roundingMode);
  return {
    formTitle: "Form 4684",
    taxYear: params.taxYear,
    partLabel: params.partLabel,
    subtitle: params.subtitle,
    roundingMode: params.roundingMode,
    columns: [
      { header: "Description of property", width: 194 },
      { header: params.basisHeader, width: 82, align: "right" as const },
      { header: params.insuranceHeader, width: 82, align: "right" as const },
      { header: params.gainHeader, width: 82, align: "right" as const },
      { header: params.lossHeader, width: 84, align: "right" as const },
    ],
    rows: params.items.map((item, idx) => [
      item.description ?? `Property ${idx + 1}`,
      fmt(item.basisCents),
      fmt(item.insuranceCents),
      fmt(item.gainCents),
      fmt(allocated[idx] ?? item.lossCents),
    ]),
    totalsRow: [params.totalLabel, "", "", "", fmt(params.totalLossCents)],
    totalChecks: [{ parentField: params.parentField, columnIndex: 4 }],
  };
}

function writeSectionAEvent(
  out: SupportingFieldWriter,
  event: SectionAEvent,
  taxYear: number,
  roundingMode: RoundingMode,
  eventIndex: number,
  F: Form4684FieldMap,
): void {
  const colsA = sectionACols(F);
  if (event.federallyDeclaredDisaster || (taxYear >= 2026 && event.stateDeclaredDisaster)) {
    out.check(F.federallyDeclaredCheckbox, true);
  }
  if (event.femaDisasterCode) {
    const { prefix, digits } = formatFemaCodeParts(event.femaDisasterCode);
    if (prefix) out.note(F.femaCodePrefix, prefix);
    if (digits) out.note(F.femaCodeNumber, digits);
  }
  for (let i = 0; i < Math.min(event.properties.length, colsA.length); i += 1) {
    const prop = event.properties[i];
    const col = colsA[i];
    if (!prop || !col) continue;
    if (prop.description) out.note(col.desc, prop.description);
    out.amount(col.l2, prop.line2BasisCents);
    out.nonZero(col.l3, prop.line3InsuranceCents);
    if (prop.line4GainCents > 0) {
      out.amount(col.l4, prop.line4GainCents);
    } else {
      out.amount(col.l5, prop.line5FmvBeforeCents);
      out.amount(col.l6, prop.line6FmvAfterCents);
      out.amount(col.l7, prop.line7FmvDeclineCents);
      out.amount(col.l8, prop.line8SmallerOfBasisOrDeclineCents);
      out.amount(col.l9, prop.line9LossCents);
    }
  }
  out.amount(F.line10TotalLoss, event.line10TotalLossCents);
  out.nonZero(F.line11EventFloor, event.line11EventFloorCents);
  out.amount(F.line12NetEventLoss, event.line12NetEventLossCents);
  if (event.properties.length > colsA.length) {
    out.addContinuation(
      buildPropertyContinuation({
        taxYear,
        partLabel: `Section A - Event ${eventIndex + 1} Properties (Lines 1-10)`,
        subtitle: event.description
          ? `${event.description} — complete property schedule for Line 10`
          : "Complete property schedule for Line 10",
        roundingMode,
        basisHeader: "Basis (L2)",
        insuranceHeader: "Insurance (L3)",
        gainHeader: "Gain (L4)",
        lossHeader: "Loss (L9)",
        totalLabel: "Total loss (Form 4684, Line 10)",
        parentField: F.line10TotalLoss,
        totalLossCents: event.line10TotalLossCents,
        items: event.properties.map((p) => ({
          ...(p.description !== undefined && { description: p.description }),
          basisCents: p.line2BasisCents,
          insuranceCents: p.line3InsuranceCents,
          gainCents: p.line4GainCents,
          lossCents: p.line9LossCents,
        })),
      }),
    );
  }
}

export function mapForm4684Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form4684;
  if (!form || !form4684Triggered(input, result)) return out.done();
  const F: Form4684FieldMap = federal.taxYear >= 2026 ? FORM_4684_FIELDS_2026 : FORM_4684_FIELDS;

  const currentYearSectionA = form.sectionAEvents.filter((ev) => !ev.electPriorYear165i);
  const firstEvent = currentYearSectionA[0];
  if (firstEvent) {
    writeSectionAEvent(out, firstEvent, federal.taxYear, federal.roundingMode, 0, F);
    out.nonZero(F.line13TotalPersonalGains, form.line13TotalPersonalGainsCents);
    out.amount(F.line14TotalPersonalLosses, form.line14TotalPersonalLossesCents);
    const line15Cents = form.line15NetPersonalGainCents > 0 ? form.line15NetPersonalGainCents : form.netQualifiedDisasterLossCents;
    out.nonZero(F.line15QualifiedDisasterOrNetGain, line15Cents);
    out.nonZero(F.line16RemainingPersonalLoss, form.line16RemainingPersonalLossCents);
    out.nonZero(F.line17AgiFloor, form.line17AgiFloorCents);
    out.nonZero(F.line18ScheduleALine15, form.scheduleALine15CasualtyLossCents);
    for (let index = 1; index < currentYearSectionA.length; index += 1) {
      const event = currentYearSectionA[index];
      if (!event) continue;
      const copyOut = supportingFieldWriter(federal.roundingMode);
      writeSectionAEvent(copyOut, event, federal.taxYear, federal.roundingMode, index, F);
      out.addCopy({
        suffix: `event${index + 1}`,
        label: `Form 4684 (Section A — Event ${index + 1})`,
        values: copyOut.done(),
        pageIndices: [0],
      });
    }
  }

  if (form.sectionBEvents.length > 0) {
    const colsB = sectionBCols(F);
    for (let i = 0; i < Math.min(form.sectionBEvents.length, colsB.length); i += 1) {
      const ev = form.sectionBEvents[i];
      const col = colsB[i];
      if (!ev || !col) continue;
      if (ev.description) out.note(col.desc, ev.description);
      out.amount(col.l20, ev.line20BasisCents);
      out.nonZero(col.l21, ev.line21InsuranceCents);
      if (ev.line22GainCents > 0) {
        out.amount(col.l22, ev.line22GainCents);
      } else {
        out.nonZero(col.l23, ev.line23FmvBeforeCents);
        out.nonZero(col.l24, ev.line24FmvAfterCents);
        out.nonZero(col.l25, ev.line25FmvDeclineCents);
        out.amount(col.l26, ev.line26SmallerOrBasisCents);
        out.amount(col.l27, ev.line27LossCents);
      }
    }
    const line28Cents = sumSafeCents(form.sectionBEvents.map((ev) => ev.line27LossCents));
    out.amount(F.line28TotalLoss, line28Cents);
    if (form.sectionBEvents.length > colsB.length) {
      out.addContinuation(
        buildPropertyContinuation({
          taxYear: federal.taxYear,
          partLabel: "Section B - Business and Income-Producing Properties (Lines 19-28)",
          subtitle: "Complete Section B property schedule for Line 28",
          roundingMode: federal.roundingMode,
          basisHeader: "Basis (L20)",
          insuranceHeader: "Insurance (L21)",
          gainHeader: "Gain (L22)",
          lossHeader: "Loss (L27)",
          totalLabel: "Total loss (Form 4684, Line 28)",
          parentField: F.line28TotalLoss,
          totalLossCents: line28Cents,
          items: form.sectionBEvents.map((ev) => ({
            ...(ev.description !== undefined && { description: ev.description }),
            basisCents: ev.line20BasisCents,
            insuranceCents: ev.line21InsuranceCents,
            gainCents: ev.line22GainCents,
            lossCents: ev.line27LossCents,
          })),
        }),
      );
    }
    if (
      form.sectionBShortTermIncomeProducingLossCents > 0 ||
      form.sectionBShortTermBusinessLossCents > 0 ||
      form.sectionBShortTermGainsCents > 0
    ) {
      out.note(F.line29Row1Desc, "Short-term theft or casualty loss");
      out.nonZero(F.line29Row1ColBi, form.sectionBShortTermBusinessLossCents);
      out.nonZero(F.line29Row1ColBii, form.sectionBShortTermIncomeProducingLossCents);
      out.nonZero(F.line29Row1ColC, form.sectionBShortTermGainsCents);
      out.nonZero(F.line30ColBi, form.sectionBShortTermBusinessLossCents);
      out.nonZero(F.line30ColBii, form.sectionBShortTermIncomeProducingLossCents);
      out.nonZero(F.line30ColC, form.sectionBShortTermGainsCents);
      out.nonZero(F.line31NetShortTermBusiness, form.sectionBLine31NetShortTermCents);
      out.nonZero(F.line32ShortTermScheduleALine16, form.sectionBShortTermIncomeProducingLossCents);
    }
    if (
      form.sectionBLongTermIncomeProducingLossCents > 0 ||
      form.sectionBLongTermBusinessLossCents > 0 ||
      form.sectionBLongTermGainsCents > 0
    ) {
      out.note(F.line34Row1Desc, "Long-term investment theft or casualty loss");
      out.nonZero(F.line34Row1ColBi, form.sectionBLongTermBusinessLossCents);
      out.nonZero(F.line34Row1ColBii, form.sectionBLongTermIncomeProducingLossCents);
      out.nonZero(F.line34Row1ColC, form.sectionBLongTermGainsCents);
      out.nonZero(F.line35ColBi, form.sectionBLongTermBusinessLossCents);
      out.nonZero(F.line35ColBii, form.sectionBLongTermIncomeProducingLossCents);
      out.nonZero(F.line36TotalLongTermGains, form.sectionBLine36LongTermGainsCents);
      out.nonZero(F.line37TotalLongTermLosses, form.sectionBLine37LongTermLossesCents);
      out.nonZero(F.line38aLongTermBusiness, form.sectionBLine38aNetLongTermBusinessCents);
      out.nonZero(F.line38bLongTermScheduleALine16, form.sectionBLine38bLongTermScheduleALine16Cents);
      out.nonZero(F.line39LongTermNetGain, form.sectionBLine39LongTermNetGainCents);
    }
  }

  if (
    sumSafeCents([form.sectionBShortTermIncomeProducingLossCents, form.sectionBLine38bLongTermScheduleALine16Cents]) !==
    form.sectionBScheduleALine16LossCents
  ) {
    out.diverge(divergence("FORM_4684_SECTION_B_MISMATCH", "Form 4684", "Section B lines 32 and 38b do not match Schedule A line 16."));
  }

  return out.done();
}
