import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_2106_FIELDS = {
  occupation: p1("f1_02[0]"),
  line1VehicleColA: p1("Table_Step1[0].Line1[0].f1_06[0]"),
  line2ParkingTollsColA: p1("Table_Step1[0].Line2[0].f1_08[0]"),
  line3TravelColA: p1("Table_Step1[0].Line3[0].f1_10[0]"),
  line4OtherBusinessColA: p1("Table_Step1[0].Line4[0].f1_12[0]"),
  line5MealsColB: p1("Table_Step1[0].Line5[0].f1_16[0]"),
  line6TotalColA: p1("Table_Step1[0].Line6[0].f1_17[0]"),
  line6TotalColB: p1("Table_Step1[0].Line6[0].f1_18[0]"),
  line7ReimbursementsColA: p1("Table_Step2[0].Line7[0].f1_19[0]"),
  line7ReimbursementsColB: p1("Table_Step2[0].Line7[0].f1_20[0]"),
  line8SubtotalColA: p1("Table_Step3[0].Line8[0].f1_21[0]"),
  line8SubtotalColB: p1("Table_Step3[0].Line8[0].f1_22[0]"),
  line9NetColA: p1("Table_Step3[0].Line9[0].f1_23[0]"),
  line9NetColB: p1("Table_Step3[0].Line9[0].f1_24[0]"),
  line10TotalExpenses: p1("f1_25[0]"),
  line11DateMonthColA: p2("Table_SectionA[0].Line11[0].ColA[0].f2_01[0]"),
  line11DateDayColA: p2("Table_SectionA[0].Line11[0].ColA[0].f2_02[0]"),
  line11DateYearColA: p2("Table_SectionA[0].Line11[0].ColA[0].f2_03[0]"),
  line11DateMonthColB: p2("Table_SectionA[0].Line11[0].ColB[0].f2_04[0]"),
  line11DateDayColB: p2("Table_SectionA[0].Line11[0].ColB[0].f2_05[0]"),
  line11DateYearColB: p2("Table_SectionA[0].Line11[0].ColB[0].f2_06[0]"),
  line12TotalMilesColA: p2("Table_SectionA[0].Line12[0].f2_07[0]"),
  line12TotalMilesColB: p2("Table_SectionA[0].Line12[0].f2_08[0]"),
  line13BusinessMilesColA: p2("Table_SectionA[0].Line13[0].f2_09[0]"),
  line13BusinessMilesColB: p2("Table_SectionA[0].Line13[0].f2_10[0]"),
  line14BusinessPercentColA: p2("Table_SectionA[0].Line14[0].f2_11[0]"),
  line14BusinessPercentColB: p2("Table_SectionA[0].Line14[0].f2_12[0]"),
  line15AvgCommuteColA: p2("Table_SectionA[0].Line15[0].f2_13[0]"),
  line15AvgCommuteColB: p2("Table_SectionA[0].Line15[0].f2_14[0]"),
  line16CommutingMilesColA: p2("Table_SectionA[0].Line16[0].f2_15[0]"),
  line16CommutingMilesColB: p2("Table_SectionA[0].Line16[0].f2_16[0]"),
  line17OtherMilesColA: p2("Table_SectionA[0].Line17[0].f2_17[0]"),
  line17OtherMilesColB: p2("Table_SectionA[0].Line17[0].f2_18[0]"),
  line18PersonalOffDutyYes: p2("c2_1[0]"),
  line18PersonalOffDutyNo: p2("c2_1[1]"),
  line19AnotherVehicleYes: p2("c2_2[0]"),
  line19AnotherVehicleNo: p2("c2_2[1]"),
  line20HasEvidenceYes: p2("c2_3[0]"),
  line20HasEvidenceNo: p2("c2_3[1]"),
  line21WrittenEvidenceYes: p2("c2_4[0]"),
  line21WrittenEvidenceNo: p2("c2_4[1]"),
  line22StandardMileage: p2("f2_19[0]"),
  line23GasOilRepairsColA: p2("Table_SectionC[0].Row23[0].ColA[0].f2_20[0]"),
  line23GasOilRepairsColB: p2("Table_SectionC[0].Row23[0].ColB[0].f2_21[0]"),
  line24aRentalsColA: p2("Table_SectionC[0].Line24a[0].ColA[0].f2_22[0]"),
  line24aRentalsColB: p2("Table_SectionC[0].Line24a[0].ColB[0].f2_23[0]"),
  line24bInclusionColA: p2("Table_SectionC[0].Line24b[0].ColA[0].f2_24[0]"),
  line24bInclusionColB: p2("Table_SectionC[0].Line24b[0].ColB[0].f2_25[0]"),
  line24cNetRentalsColA: p2("Table_SectionC[0].Line24c[0].ColA[0].f2_26[0]"),
  line24cNetRentalsColB: p2("Table_SectionC[0].Line24c[0].ColB[0].f2_27[0]"),
  line25EmployerVehicleColA: p2("Table_SectionC[0].Line25[0].ColA[0].f2_28[0]"),
  line25EmployerVehicleColB: p2("Table_SectionC[0].Line25[0].ColB[0].f2_29[0]"),
  line26SubtotalColA: p2("Table_SectionC[0].Line26[0].ColA[0].f2_30[0]"),
  line26SubtotalColB: p2("Table_SectionC[0].Line26[0].ColB[0].f2_31[0]"),
  line27BusinessPortionColA: p2("Table_SectionC[0].Line27[0].ColA[0].f2_32[0]"),
  line27BusinessPortionColB: p2("Table_SectionC[0].Line27[0].ColB[0].f2_33[0]"),
  line28DepreciationColA: p2("Table_SectionC[0].Line28[0].ColA[0].f2_34[0]"),
  line28DepreciationColB: p2("Table_SectionC[0].Line28[0].ColB[0].f2_35[0]"),
  line29TotalActualColA: p2("Table_SectionC[0].Line29[0].ColA[0].f2_36[0]"),
  line29TotalActualColB: p2("Table_SectionC[0].Line29[0].ColB[0].f2_37[0]"),
} as const;

const VEHICLE_COL_FIELDS = [
  {
    month: FORM_2106_FIELDS.line11DateMonthColA,
    day: FORM_2106_FIELDS.line11DateDayColA,
    year: FORM_2106_FIELDS.line11DateYearColA,
    totalMiles: FORM_2106_FIELDS.line12TotalMilesColA,
    businessMiles: FORM_2106_FIELDS.line13BusinessMilesColA,
    businessPct: FORM_2106_FIELDS.line14BusinessPercentColA,
    avgCommute: FORM_2106_FIELDS.line15AvgCommuteColA,
    commuteMiles: FORM_2106_FIELDS.line16CommutingMilesColA,
    otherMiles: FORM_2106_FIELDS.line17OtherMilesColA,
    line23: FORM_2106_FIELDS.line23GasOilRepairsColA,
    line24a: FORM_2106_FIELDS.line24aRentalsColA,
    line24b: FORM_2106_FIELDS.line24bInclusionColA,
    line24c: FORM_2106_FIELDS.line24cNetRentalsColA,
    line25: FORM_2106_FIELDS.line25EmployerVehicleColA,
    line26: FORM_2106_FIELDS.line26SubtotalColA,
    line27: FORM_2106_FIELDS.line27BusinessPortionColA,
    line28: FORM_2106_FIELDS.line28DepreciationColA,
    line29: FORM_2106_FIELDS.line29TotalActualColA,
  },
  {
    month: FORM_2106_FIELDS.line11DateMonthColB,
    day: FORM_2106_FIELDS.line11DateDayColB,
    year: FORM_2106_FIELDS.line11DateYearColB,
    totalMiles: FORM_2106_FIELDS.line12TotalMilesColB,
    businessMiles: FORM_2106_FIELDS.line13BusinessMilesColB,
    businessPct: FORM_2106_FIELDS.line14BusinessPercentColB,
    avgCommute: FORM_2106_FIELDS.line15AvgCommuteColB,
    commuteMiles: FORM_2106_FIELDS.line16CommutingMilesColB,
    otherMiles: FORM_2106_FIELDS.line17OtherMilesColB,
    line23: FORM_2106_FIELDS.line23GasOilRepairsColB,
    line24a: FORM_2106_FIELDS.line24aRentalsColB,
    line24b: FORM_2106_FIELDS.line24bInclusionColB,
    line24c: FORM_2106_FIELDS.line24cNetRentalsColB,
    line25: FORM_2106_FIELDS.line25EmployerVehicleColB,
    line26: FORM_2106_FIELDS.line26SubtotalColB,
    line27: FORM_2106_FIELDS.line27BusinessPortionColB,
    line28: FORM_2106_FIELDS.line28DepreciationColB,
    line29: FORM_2106_FIELDS.line29TotalActualColB,
  },
] as const;

export function form2106Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const f = result.federal.form2106;
  return f?.eligible === true && f.line10TotalCents > 0;
}

export function mapForm2106Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const f = federal.form2106;
  if (!f?.eligible || f.line10TotalCents <= 0) return out.done();

  if (f.line1VehicleCents > 0 && !f.partII) {
    out.diverge(
      divergence(
        "FORM_2106_PART_II_MISSING",
        "Form 2106",
        "vehicle expenses on line 1 require Part II vehicle mileage and substantiation details (lines 11-29).",
      ),
    );
    return out.done();
  }
  if (f.line1VehicleCents > 0 && f.partII?.hasSectionDDepreciation) {
    out.diverge(
      divergence(
        "FORM_2106_SECTION_D_DEPRECIATION",
        "Form 2106",
        "vehicle depreciation in Part II Section D (lines 30-38) requires manual listed-property depreciation schedule completion.",
      ),
    );
    return out.done();
  }

  const F = FORM_2106_FIELDS;
  out.note(F.occupation, f.occupation);
  out.nonZero(F.line1VehicleColA, f.line1VehicleCents);
  out.nonZero(F.line2ParkingTollsColA, f.line2ParkingTollsCents);
  out.nonZero(F.line3TravelColA, f.line3TravelCents);
  out.nonZero(F.line4OtherBusinessColA, f.line4OtherBusinessCents);
  out.nonZero(F.line5MealsColB, f.line5MealsCents);
  out.nonZero(F.line6TotalColA, f.line6ColACents);
  out.nonZero(F.line6TotalColB, f.line6ColBCents);
  out.nonZero(F.line7ReimbursementsColA, f.line7ColACents);
  out.nonZero(F.line7ReimbursementsColB, f.line7ColBCents);
  out.nonZero(F.line8SubtotalColA, f.line8ColACents);
  out.nonZero(F.line8SubtotalColB, f.line8ColBCents);
  out.nonZero(F.line9NetColA, f.line9ColACents);
  out.nonZero(F.line9NetColB, f.line9ColBCents);
  out.amount(F.line10TotalExpenses, f.line10TotalCents);

  if (f.line1VehicleCents > 0 && f.partII) {
    const p2Data = f.partII;
    out.check(p2Data.availableForPersonalUseOffDuty ? F.line18PersonalOffDutyYes : F.line18PersonalOffDutyNo, true);
    out.check(p2Data.anotherVehicleAvailableForPersonalUse ? F.line19AnotherVehicleYes : F.line19AnotherVehicleNo, true);
    out.check(p2Data.hasEvidenceToSupportDeduction ? F.line20HasEvidenceYes : F.line20HasEvidenceNo, true);
    if (p2Data.hasEvidenceToSupportDeduction && p2Data.evidenceIsWritten !== undefined) {
      out.check(p2Data.evidenceIsWritten ? F.line21WrittenEvidenceYes : F.line21WrittenEvidenceNo, true);
    }
    out.nonZero(F.line22StandardMileage, p2Data.line22StandardMileageCents);

    p2Data.vehicles.forEach((vehicle, index) => {
      const col = VEHICLE_COL_FIELDS[index];
      if (!col) return;
      const a = vehicle.sectionA;
      out.note(col.month, a.monthPlacedInService);
      out.note(col.day, a.dayPlacedInService);
      out.note(col.year, a.yearPlacedInService);
      out.note(col.totalMiles, String(a.totalMiles));
      out.note(col.businessMiles, String(a.businessMiles));
      out.note(col.businessPct, a.businessUsePercent.toFixed(2));
      out.note(col.avgCommute, String(a.averageDailyCommutingMiles));
      out.note(col.commuteMiles, String(a.commutingMiles));
      out.note(col.otherMiles, String(a.otherMiles));
      if (vehicle.sectionC) {
        const c = vehicle.sectionC;
        out.nonZero(col.line23, c.line23GasOilRepairsCents);
        out.nonZero(col.line24a, c.line24aRentalsCents);
        out.nonZero(col.line24b, c.line24bInclusionCents);
        out.nonZero(col.line24c, c.line24cNetRentalsCents);
        out.nonZero(col.line25, c.line25EmployerVehicleValueCents);
        out.amount(col.line26, c.line26SubtotalCents);
        out.amount(col.line27, c.line27BusinessPortionCents);
        out.nonZero(col.line28, c.line28DepreciationCents);
        out.amount(col.line29, c.line29TotalActualCents);
      }
    });
  }

  return out.done();
}
