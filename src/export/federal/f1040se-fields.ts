import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import {
  computeScheduleEPropertyAmounts,
  isScheduleERoyaltyProperty,
  isScheduleESection280aApplicable,
  isScheduleEUnderMastersExclusion,
  type RoundingMode,
  type ScheduleEPropertyInput,
  type TaxReturnInput,
} from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { applyScheduleEDepreciation, makeLineMath, standaloneOilGasRoyaltiesFor } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import {
  type RenderedScheduleEK1,
  type RenderedScheduleEProperty,
  SCHEDULE_E_FIELDS,
  SCHEDULE_E_PART_II_ROWS,
  SCHEDULE_E_PROPERTY_COLUMNS,
  scheduleEFieldsForYear,
  scheduleEPartIIRowsForYear,
  scheduleEPropertyColumnsForYear,
} from "./f1040se-field-defs.js";
import { divergence, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

export { SCHEDULE_E_FIELDS, SCHEDULE_E_PART_II_ROWS, SCHEDULE_E_PROPERTY_COLUMNS };

function makeSimpleProperty(label: string, isRoyalty: boolean, rawNetCents: number, allowedNetCents: number): RenderedScheduleEProperty {
  const otherExpensesCents = rawNetCents < 0 ? -rawNetCents : 0;
  return {
    label,
    propertyType: isRoyalty ? "6" : "1",
    isRoyalty,
    rentsCents: !isRoyalty && rawNetCents > 0 ? rawNetCents : 0,
    royaltiesCents: isRoyalty && rawNetCents > 0 ? rawNetCents : 0,
    advertisingCents: 0,
    autoAndTravelCents: 0,
    cleaningAndMaintenanceCents: 0,
    commissionsCents: 0,
    insuranceCents: 0,
    legalAndProfessionalCents: 0,
    managementFeesCents: 0,
    mortgageInterestCents: 0,
    otherInterestCents: 0,
    repairsCents: 0,
    suppliesCents: 0,
    taxesCents: 0,
    utilitiesCents: 0,
    depreciationCents: 0,
    otherExpensesCents,
    totalExpensesCents: otherExpensesCents,
    line21Cents: rawNetCents,
    line22DeductibleLossCents: !isRoyalty && allowedNetCents < 0 ? -allowedNetCents : 0,
    netScheduleECents: allowedNetCents,
  };
}

function makeDetailedProperty(
  prop: ScheduleEPropertyInput,
  allowedNetCents: number,
  line: (cents: number) => number,
): RenderedScheduleEProperty {
  const isRoyalty = isScheduleERoyaltyProperty(prop);
  const a = computeScheduleEPropertyAmounts(prop, line);
  const excluded = a.mastersExcluded || (a.section280aApplicable && prop.fairRentalDays === 0);
  return {
    label: prop.address ?? prop.name ?? "Rental property",
    propertyType: isRoyalty ? "6" : prop.propertyType,
    isRoyalty,
    ...(prop.fairRentalDays !== undefined && { fairRentalDays: prop.fairRentalDays }),
    ...(prop.personalUseDays !== undefined && { personalUseDays: prop.personalUseDays }),
    qjv: prop.qjv,
    rentsCents: a.rentsCents,
    royaltiesCents: a.royaltiesCents,
    advertisingCents: a.advertisingCents,
    autoAndTravelCents: a.autoAndTravelCents,
    cleaningAndMaintenanceCents: a.cleaningAndMaintenanceCents,
    commissionsCents: a.commissionsCents,
    insuranceCents: a.insuranceCents,
    legalAndProfessionalCents: a.legalAndProfessionalCents,
    managementFeesCents: a.managementFeesCents,
    mortgageInterestCents: a.mortgageInterestCents,
    otherInterestCents: a.otherInterestCents,
    repairsCents: a.repairsCents,
    suppliesCents: a.suppliesCents,
    taxesCents: a.taxesCents,
    utilitiesCents: a.utilitiesCents,
    depreciationCents: a.depreciationCents,
    otherExpensesCents: a.otherExpensesCents,
    ...(prop.otherExpenseDescription !== undefined && { otherExpenseDescription: prop.otherExpenseDescription }),
    totalExpensesCents: a.totalExpensesCents,
    line21Cents: a.netCents,
    line22DeductibleLossCents: !isRoyalty && !excluded && allowedNetCents < 0 ? -allowedNetCents : 0,
    netScheduleECents: excluded ? 0 : allowedNetCents,
  };
}

function fillSheet(
  properties: readonly RenderedScheduleEProperty[],
  k1s: readonly RenderedScheduleEK1[],
  mode: RoundingMode,
  taxYear: number,
): FormFieldValues {
  const out = supportingFieldWriter(mode);
  const F = scheduleEFieldsForYear(taxYear);
  const propCols = scheduleEPropertyColumnsForYear(taxYear);
  const k1Rows = scheduleEPartIIRowsForYear(taxYear);
  const otherDescriptions = properties
    .slice(0, propCols.length)
    .map((p) => p.otherExpenseDescription)
    .filter((d): d is string => Boolean(d));
  if (otherDescriptions.length > 0) {
    out.note(F.line19OtherDescription, [...new Set(otherDescriptions)].join("; "));
  }
  properties.slice(0, propCols.length).forEach((prop, index) => {
    const col = propCols[index];
    if (!col) return;
    out.note(col.address, prop.label);
    out.note(col.type, prop.propertyType);
    if (prop.fairRentalDays !== undefined) out.note(col.fairRentalDays, String(prop.fairRentalDays));
    if (prop.personalUseDays !== undefined) out.note(col.personalUseDays, String(prop.personalUseDays));
    if (prop.qjv) out.check(col.qjv);
    out.nonZero(col.line3Rents, prop.rentsCents);
    out.nonZero(col.line4Royalties, prop.royaltiesCents);
    out.nonZero(col.line5Advertising, prop.advertisingCents);
    out.nonZero(col.line6AutoTravel, prop.autoAndTravelCents);
    out.nonZero(col.line7Cleaning, prop.cleaningAndMaintenanceCents);
    out.nonZero(col.line8Commissions, prop.commissionsCents);
    out.nonZero(col.line9Insurance, prop.insuranceCents);
    out.nonZero(col.line10LegalProfessional, prop.legalAndProfessionalCents);
    out.nonZero(col.line11ManagementFees, prop.managementFeesCents);
    out.nonZero(col.line12MortgageInterest, prop.mortgageInterestCents);
    out.nonZero(col.line13OtherInterest, prop.otherInterestCents);
    out.nonZero(col.line14Repairs, prop.repairsCents);
    out.nonZero(col.line15Supplies, prop.suppliesCents);
    out.nonZero(col.line16Taxes, prop.taxesCents);
    out.nonZero(col.line17Utilities, prop.utilitiesCents);
    out.nonZero(col.line18Depreciation, prop.depreciationCents);
    out.nonZero(col.line19OtherExpenses, prop.otherExpensesCents);
    out.nonZero(col.line20TotalExpenses, prop.totalExpensesCents);
    out.amount(col.line21Net, prop.line21Cents);
    out.nonZero(col.line22DeductibleLoss, prop.line22DeductibleLossCents);
  });
  k1s.slice(0, k1Rows.length).forEach((k1, index) => {
    const row = k1Rows[index];
    if (!row) return;
    out.note(row.name, k1.entityName);
    out.note(row.code, k1.entityType);
    if (k1.foreignPartnership) out.check(row.foreign);
    if (k1.ein) out.note(row.ein, k1.ein);
    if (k1.basisComputationRequired) out.check(row.basisRequired);
    if (k1.someNotAtRisk) out.check(row.notAtRisk);
    out.nonZero(row.passiveLoss, k1.passiveLossAllowedCents);
    out.nonZero(row.passiveIncome, k1.passiveIncomeCents);
    out.nonZero(row.nonpassiveLoss, k1.nonpassiveLossAllowedCents);
    out.nonZero(row.section179, k1.section179Cents);
    out.nonZero(row.nonpassiveIncome, k1.nonpassiveIncomeCents);
  });
  const { text, checkboxes, warnings } = out.done();
  return { text, checkboxes, warnings };
}

export function scheduleETriggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (
    result.federal.scheduleEOrdinaryIncomeCents !== 0 ||
    result.federal.passiveLossDisallowedCents > 0 ||
    Boolean(result.federal.form8582?.activities.some((a) => a.sourceKind === "oil_gas_working_interest")) ||
    (input.scheduleEProperties?.length ?? 0) > 0 ||
    (returnParams(input).includesSpouseWages ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse")).length > 0
  );
}

export function mapScheduleEFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  if (!scheduleETriggered(input, result)) return out.done();

  const params = returnParams(input);
  const { line } = makeLineMath(mode);
  const passiveMiscs = (
    params.includesSpouseWages ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse")
  ).filter((f) => !f.subjectToSeTax);
  const miscRentsCents = line(sumSafeCents(passiveMiscs.map((f) => f.box1RentsCents)));
  const miscRoyaltiesCents = line(sumSafeCents(passiveMiscs.map((f) => f.box2RoyaltiesCents)));
  const oilGasRoyalties = standaloneOilGasRoyaltiesFor(federal.oilGasBreaks?.properties ?? [], input, line);

  const properties: RenderedScheduleEProperty[] = [];
  const k1Rows: RenderedScheduleEK1[] = [];
  const form8582Activities = federal.form8582?.activities ?? [];
  const { passiveInput: appliedInput, additionalRentalCents: unroutedCents } = applyScheduleEDepreciation(input, federal.form4562, 0);
  const inputProps = appliedInput.scheduleEProperties ?? [];
  const inputK1s = params.includesSpouseWages ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const oilGasWorkingActivities = form8582Activities.filter((a) => a.sourceKind === "oil_gas_working_interest");
  const hasStructured = inputProps.length > 0 || inputK1s.length > 0 || oilGasWorkingActivities.length > 0;

  if (hasStructured || form8582Activities.length > 0) {
    const activityBySource = new Map<string, (typeof form8582Activities)[number]>();
    form8582Activities.forEach((act) => {
      if (act.sourceKind && act.sourceIndex !== undefined) {
        activityBySource.set(`${act.sourceKind}:${act.sourceIndex}`, act);
      }
    });

    const inputPassiveActs = input.passiveActivities ?? [];
    inputPassiveActs.forEach((pa, index) => {
      const act = hasStructured ? activityBySource.get(`passive_activity:${index}`) : form8582Activities[index];
      if (!act) return;
      if (pa.activityKind === "k1_partnership" || pa.activityKind === "k1_scorp") {
        const net = act.netScheduleECents;
        const isNonPassive = act.treatedAsNonPassive;
        k1Rows.push({
          entityName: pa.name ?? `K-1 Entity ${index + 1}`,
          entityType: pa.activityKind === "k1_scorp" ? "S" : "P",
          ...(pa.ein !== undefined && { ein: pa.ein }),
          foreignPartnership: false,
          basisComputationRequired: false,
          someNotAtRisk: false,
          passiveLossAllowedCents: !isNonPassive && net < 0 ? -net : 0,
          passiveIncomeCents: !isNonPassive && net > 0 ? net : 0,
          nonpassiveLossAllowedCents: isNonPassive && net < 0 ? -net : 0,
          section179Cents: 0,
          nonpassiveIncomeCents: isNonPassive && net > 0 ? net : 0,
          hasPriorUnallowedLoss: act.priorSuspendedLossCents > 0,
        });
      } else {
        const rawNet = sumSafeCents([act.currentIncomeOrLossCents, -act.priorSuspendedLossCents]);
        properties.push(
          makeSimpleProperty(act.name ?? `Rental property ${index + 1}`, pa.activityKind === "royalty", rawNet, act.netScheduleECents),
        );
      }
    });

    inputProps.forEach((prop, index) => {
      const isRoyalty = isScheduleERoyaltyProperty(prop);
      const act = activityBySource.get(`schedule_e_property:${index}`);
      const allowedNet = isRoyalty ? computeScheduleEPropertyAmounts(prop, line).netCents : (act?.netScheduleECents ?? 0);
      properties.push(makeDetailedProperty(prop, allowedNet, line));
    });

    inputK1s.forEach((k1, index) => {
      const act = activityBySource.get(`k1:${index}`);
      const passiveIncomeCents = line(k1.passiveIncomeCents);
      const passiveLossAllowedCents = act ? Math.max(0, sumSafeCents([passiveIncomeCents, -act.netScheduleECents])) : 0;
      const rawSection179Cents = line(k1.section179Cents);
      const allowed179ByIndex = federal.form4562?.k1Section179AllowedByIndexCents;
      const section179Cents = rawSection179Cents > 0 && allowed179ByIndex ? (allowed179ByIndex[index] ?? 0) : rawSection179Cents;
      k1Rows.push({
        entityName: k1.entityName,
        entityType: k1.entityType,
        ...(k1.ein !== undefined && { ein: k1.ein }),
        foreignPartnership: k1.foreignPartnership,
        basisComputationRequired: k1.basisComputationRequired,
        someNotAtRisk: k1.someNotAtRisk,
        passiveLossAllowedCents,
        passiveIncomeCents,
        nonpassiveLossAllowedCents: line(k1.nonpassiveLossCents),
        section179Cents,
        nonpassiveIncomeCents: line(k1.nonpassiveIncomeCents),
        hasPriorUnallowedLoss: line(k1.priorSuspendedLossCents) > 0,
      });
    });

    oilGasWorkingActivities.forEach((act, index) => {
      properties.push(
        makeSimpleProperty(
          act.name ?? `Oil & Gas Working Interest ${index + 1}`,
          false,
          act.currentIncomeOrLossCents,
          act.netScheduleECents,
        ),
      );
    });

    if (inputPassiveActs.length === 0 && line(input.scheduleEOrdinaryIncomeCents) !== 0) {
      const scalarCents = line(input.scheduleEOrdinaryIncomeCents);
      properties.push(makeSimpleProperty("Rental real estate", false, scalarCents, scalarCents));
    }
    if (miscRentsCents !== 0) properties.push(makeSimpleProperty("1099-MISC rental income", false, miscRentsCents, miscRentsCents));
    if (unroutedCents !== 0) properties.push(makeSimpleProperty("Form 4562 Schedule E depreciation", false, unroutedCents, unroutedCents));
  } else {
    const rentalCents = line(sumSafeCents([input.scheduleEOrdinaryIncomeCents, miscRentsCents, unroutedCents]));
    const allowedRentalCents = sumSafeCents([
      federal.scheduleEOrdinaryIncomeCents,
      -miscRoyaltiesCents,
      ...oilGasRoyalties.map((p) => -p.netOilGasIncomeCents),
    ]);
    if (rentalCents !== 0 || allowedRentalCents !== 0)
      properties.push(makeSimpleProperty("Rental real estate", false, rentalCents, allowedRentalCents));
  }
  for (const p of oilGasRoyalties)
    properties.push(makeSimpleProperty(p.propertyName, true, p.netOilGasIncomeCents, p.netOilGasIncomeCents));
  if (miscRoyaltiesCents !== 0) properties.push(makeSimpleProperty("1099-MISC royalties", true, miscRoyaltiesCents, miscRoyaltiesCents));

  const propPages = Math.max(1, Math.ceil(properties.length / SCHEDULE_E_PROPERTY_COLUMNS.length));
  const k1Pages = Math.max(1, Math.ceil(k1Rows.length / SCHEDULE_E_PART_II_ROWS.length));
  const totalPages = Math.max(propPages, k1Pages);
  const firstSheet = fillSheet(
    properties.slice(0, SCHEDULE_E_PROPERTY_COLUMNS.length),
    k1Rows.slice(0, SCHEDULE_E_PART_II_ROWS.length),
    mode,
    federal.taxYear,
  );
  const extraCopies: NonNullable<SupportingFormFields["extraCopies"]> = [];
  for (let page = 1; page < totalPages; page++) {
    const propSlice = properties.slice(page * SCHEDULE_E_PROPERTY_COLUMNS.length, (page + 1) * SCHEDULE_E_PROPERTY_COLUMNS.length);
    const k1Slice = k1Rows.slice(page * SCHEDULE_E_PART_II_ROWS.length, (page + 1) * SCHEDULE_E_PART_II_ROWS.length);
    const pageIndices = [...(propSlice.length > 0 ? [0] : []), ...(k1Slice.length > 0 ? [1] : [])];
    extraCopies.push({
      suffix: `p${page + 1}`,
      label: `Schedule E (Continuation ${page + 1})`,
      pageIndices,
      values: fillSheet(propSlice, k1Slice, mode, federal.taxYear),
    });
  }

  const totalIncome = sumSafeCents(properties.map((p) => positive(p.netScheduleECents)));
  const totalLosses = sumSafeCents(properties.map((p) => positive(-p.netScheduleECents)));
  const partOneTotal = sumSafeCents([totalIncome, -totalLosses]);
  const k1PassiveIncome = sumSafeCents(k1Rows.map((k) => k.passiveIncomeCents));
  const k1NonpassiveIncome = sumSafeCents(k1Rows.map((k) => k.nonpassiveIncomeCents));
  const k1PassiveLoss = sumSafeCents(k1Rows.map((k) => k.passiveLossAllowedCents));
  const k1NonpassiveLoss = sumSafeCents(k1Rows.map((k) => k.nonpassiveLossAllowedCents));
  const k1Section179 = sumSafeCents(k1Rows.map((k) => k.section179Cents));
  const line30Total = sumSafeCents([k1PassiveIncome, k1NonpassiveIncome]);
  const line31Total = sumSafeCents([k1PassiveLoss, k1NonpassiveLoss, k1Section179]);
  const partTwoTotal = sumSafeCents([line30Total, -line31Total]);
  const line41Total = sumSafeCents([partOneTotal, partTwoTotal]);
  const F = scheduleEFieldsForYear(federal.taxYear);
  const summary = supportingFieldWriter(mode);
  if (properties.length > 0) {
    summary.nonZero(F.line23aTotalRents, sumSafeCents(properties.map((p) => p.rentsCents)));
    summary.nonZero(F.line23bTotalRoyalties, sumSafeCents(properties.map((p) => p.royaltiesCents)));
    summary.nonZero(F.line23cTotalMortgageInterest, sumSafeCents(properties.map((p) => p.mortgageInterestCents)));
    summary.nonZero(F.line23dTotalDepreciation, sumSafeCents(properties.map((p) => p.depreciationCents)));
    summary.nonZero(F.line23eTotalExpenses, sumSafeCents(properties.map((p) => p.totalExpensesCents)));
    summary.nonZero(F.line24TotalIncome, totalIncome);
    summary.nonZero(F.line25TotalLosses, totalLosses);
    summary.amount(F.line26PartOneTotal, partOneTotal);
  }
  if (k1Rows.length > 0) {
    summary.check(k1Rows.some((k) => k.hasPriorUnallowedLoss) ? F.line27PriorUnallowedYes : F.line27PriorUnallowedNo);
    summary.nonZero(F.line29aPassiveIncomeTotal, k1PassiveIncome);
    summary.nonZero(F.line29aNonpassiveIncomeTotal, k1NonpassiveIncome);
    summary.nonZero(F.line29bPassiveLossTotal, k1PassiveLoss);
    summary.nonZero(F.line29bNonpassiveLossTotal, k1NonpassiveLoss);
    summary.nonZero(F.line29bSection179Total, k1Section179);
    summary.nonZero(F.line30TotalK1Income, line30Total);
    summary.nonZero(F.line31TotalK1Losses, line31Total);
    summary.amount(F.line32PartTwoTotal, partTwoTotal);
  }
  summary.amount(F.line41TotalIncomeOrLoss, line41Total);
  if (input.realEstateProfessional && federal.form8582) {
    const reProTotal = sumSafeCents(federal.form8582.activities.map((a) => (a.treatedAsNonPassive ? a.netScheduleECents : 0)));
    summary.nonZero(F.line43ReProReconciliation, reProTotal);
  }
  const summaryValues = summary.done();
  const advisoryWarnings: string[] = [];
  for (const [i, p] of inputProps.entries()) {
    if (isScheduleEUnderMastersExclusion(p))
      advisoryWarnings.push(`Schedule E property ${i + 1}: IRC 280A(g) Masters excluded; reported as $0.`);
    else if (isScheduleESection280aApplicable(p) && p.fairRentalDays === 0)
      advisoryWarnings.push(`Schedule E property ${i + 1}: pure-personal residence (0 fair rental days) under IRC 280A; reported as $0.`);
    else if (isScheduleESection280aApplicable(p))
      advisoryWarnings.push(`Schedule E property ${i + 1}: IRC 280A(c)(5) prorated/capped expenses.`);
  }
  const done: SupportingFormFields = {
    text: { ...firstSheet.text, ...summaryValues.text },
    checkboxes: { ...firstSheet.checkboxes, ...summaryValues.checkboxes },
    warnings: advisoryWarnings,
    manualSteps:
      properties.length === 0
        ? []
        : [
            {
              code: "SCHEDULE_E_PROPERTY_DETAILS",
              message: properties.some((p) => !p.isRoyalty)
                ? "Schedule E: enter physical property addresses (line 1a), fair rental/personal use days (line 2), and 1099 checkboxes (lines A–B)."
                : "Schedule E: complete the Form 1099 checkboxes (lines A–B).",
            },
          ],
    ...(extraCopies.length > 0 && { extraCopies }),
  };
  if (line41Total !== federal.scheduleEOrdinaryIncomeCents) {
    done.divergence = divergence(
      "SCHEDULE_E_MISMATCH",
      "Schedule E",
      "line 41 does not equal the supplemental income or loss on Schedule 1, line 5.",
    );
  }
  return done;
}
