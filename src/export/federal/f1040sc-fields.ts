import { type LineMath, makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, ScheduleCBusiness, ScheduleCOtherExpense, TaxReturnInput } from "../../tax/core/schemas.js";
import { summarizeNecAndMisc } from "../../tax/core/self-employment.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type OilGasPropertyResult, resolveScheduleCBusinessForYear, type ScheduleCBusinessBreakResult } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { fillOilGasScheduleCCopy, fillScalarScheduleCCopy, scheduleCFieldsForYear, writePartVExpenses } from "./f1040sc-copies.js";
import { divergence, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

export { scheduleCFieldsForYear, scheduleCPartVRowsForYear } from "./f1040sc-copies.js";
export { SCHEDULE_C_FIELDS, SCHEDULE_C_PART_V_ROWS } from "./f1040sc-field-defs.js";

function fillItemizedScheduleCCopy(
  biz: ScheduleCBusiness,
  resolved: ScheduleCBusinessBreakResult,
  attachedOilGas: OilGasPropertyResult | undefined,
  extraDepCents: number,
  extraHomeOfficeCents: number,
  extraHomeOfficeSqFt: number,
  mode: RoundingMode,
  taxYear: TaxReturnInput["taxYear"],
  math: LineMath,
): { values: FormFieldValues; netProfitCents: number; hasUnitemizedOther: boolean } {
  const { line } = math;
  const out = supportingFieldWriter(mode);
  const F = scheduleCFieldsForYear(taxYear);
  const calc = resolved.amounts;
  const oilGasDepletionCents = attachedOilGas?.allowedDepletionCents ?? 0;
  const oilGasIdcCents = attachedOilGas?.idcDeductionCents ?? 0;
  const depletionCents = sumSafeCents([line(biz.depletionCents), oilGasDepletionCents]);
  const depCents = sumSafeCents([line(biz.depreciationCents), extraDepCents]);
  const partVItems: ScheduleCOtherExpense[] = [
    ...resolved.partVExpenses,
    ...(oilGasIdcCents > 0 ? [{ description: "Intangible drilling costs (IRC 263(c))", amountCents: oilGasIdcCents }] : []),
  ];
  const otherExpensesTotalCents = sumSafeCents([calc.otherExpensesTotalCents, oilGasIdcCents]);
  const totalExpensesCents = sumSafeCents([calc.totalExpensesCents, extraDepCents, oilGasDepletionCents, oilGasIdcCents]);
  const tentativeProfitCents = sumSafeCents([calc.grossIncomeCents, -totalExpensesCents]);
  const homeOfficeCents = sumSafeCents([calc.homeOfficeCents, extraHomeOfficeCents]);
  const netProfitCents = sumSafeCents([tentativeProfitCents, -homeOfficeCents]);

  if (biz.principalBusiness) out.note(F.lineAPrincipalBusiness, biz.principalBusiness);
  if (biz.businessCode) out.note(F.lineBBusinessCode, biz.businessCode.replace(/\D/g, "").slice(0, 6));
  if (biz.businessName) out.note(F.lineCBusinessName, biz.businessName);
  if (biz.ein) out.note(F.lineDEin, biz.ein.replace(/\D/g, "").slice(0, 9));
  if (biz.businessAddress) out.note(F.lineEAddress, biz.businessAddress);
  if (biz.businessCityStateZip) {
    if ("lineEState" in F && "lineEZip" in F && typeof F.lineEState === "string" && typeof F.lineEZip === "string") {
      const m = biz.businessCityStateZip.trim().match(/^(.+?),\s*([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
      if (m) {
        out.note(F.lineECityStateZip, m[1] ?? biz.businessCityStateZip);
        out.note(F.lineEState, (m[2] ?? "").toUpperCase());
        out.note(F.lineEZip, m[3] ?? "");
      } else {
        out.note(F.lineECityStateZip, biz.businessCityStateZip);
      }
    } else {
      out.note(F.lineECityStateZip, biz.businessCityStateZip);
    }
  }

  if (biz.accountingMethod === "accrual") out.check(F.accountingAccrual);
  else if (biz.accountingMethod === "other") {
    out.check(F.accountingOther);
    if (biz.accountingMethodOther) out.note(F.accountingOtherText, biz.accountingMethodOther);
  } else out.check(F.accountingCash);

  out.check(biz.materialParticipation ? F.materialParticipationYes : F.materialParticipationNo);
  if (biz.startedOrAcquiredInYear) out.check(F.lineHStartedInYear);
  if (biz.requiredToFile1099 === true) out.check(F.lineI1099Yes);
  else if (biz.requiredToFile1099 === false) out.check(F.lineI1099No);
  if (biz.filed1099 === true) out.check(F.lineJ1099Yes);
  else if (biz.filed1099 === false) out.check(F.lineJ1099No);
  if (biz.statutoryEmployee) out.check(F.line1StatutoryEmployee);

  out.amount(F.line1GrossReceipts, calc.grossReceiptsCents);
  out.nonZero(F.line2ReturnsAllowances, calc.returnsAndAllowancesCents);
  out.amount(F.line3SubtotalIncome, calc.line3SubtotalCents);
  out.nonZero(F.line4CostOfGoodsSold, calc.costOfGoodsSoldCents);
  out.amount(F.line5GrossProfit, calc.grossProfitCents);
  out.nonZero(F.line6OtherIncome, calc.otherIncomeCents);
  out.amount(F.line7GrossIncome, calc.grossIncomeCents);

  out.nonZero(F.line8Advertising, line(biz.advertisingCents));
  out.nonZero(F.line9CarAndTruck, resolved.carAndTruckCents);
  out.nonZero(F.line10CommissionsFees, line(biz.commissionsAndFeesCents));
  out.nonZero(F.line11ContractLabor, line(biz.contractLaborCents));
  out.nonZero(F.line12Depletion, depletionCents);
  out.nonZero(F.line13Depreciation, depCents);
  out.nonZero(F.line14EmployeeBenefits, line(biz.employeeBenefitProgramsCents));
  out.nonZero(F.line15Insurance, line(biz.insuranceCents));
  out.nonZero(F.line16aInterestMortgage, line(biz.interestMortgageCents));
  out.nonZero(F.line16bInterestOther, line(biz.interestOtherCents));
  out.nonZero(F.line17LegalProfessional, line(biz.legalAndProfessionalCents));
  out.nonZero(F.line18OfficeExpense, line(biz.officeExpenseCents));
  out.nonZero(F.line19PensionProfitSharing, line(biz.pensionAndProfitSharingCents));
  out.nonZero(F.line20aRentVehicles, line(biz.rentVehiclesMachineryCents));
  out.nonZero(F.line20bRentOtherProperty, resolved.rentOtherPropertyCents);
  out.nonZero(F.line21RepairsMaintenance, line(biz.repairsAndMaintenanceCents));
  out.nonZero(F.line22Supplies, line(biz.suppliesCents));
  out.nonZero(F.line23TaxesLicenses, line(biz.taxesAndLicensesCents));
  out.nonZero(F.line24aTravel, resolved.travelCents);
  out.nonZero(F.line24bDeductibleMeals, resolved.deductibleMealsCents);
  out.nonZero(F.line25Utilities, resolved.utilitiesCents);
  out.nonZero(F.line26Wages, line(biz.wagesCents));
  out.nonZero(F.line27aEnergyEfficient, line(biz.energyEfficientBuildingsCents));

  writePartVExpenses(
    out,
    partVItems,
    otherExpensesTotalCents,
    biz.businessName ?? biz.principalBusiness ?? "Overflow Part V expenses summarized on row 9",
    taxYear,
    mode,
  );

  out.nonZero(F.line28TotalExpenses, totalExpensesCents);
  out.amount(F.line29TentativeProfit, tentativeProfitCents);
  if (homeOfficeCents > 0) {
    if ((biz.homeTotalSquareFeet ?? 0) > 0) out.note(F.line30aTotalSqFt, String(biz.homeTotalSquareFeet));
    const bizSqFt = biz.homeBusinessSquareFeet ?? extraHomeOfficeSqFt;
    if (bizSqFt > 0) out.note(F.line30bBusinessSqFt, String(bizSqFt));
    out.amount(F.line30HomeOffice, homeOfficeCents);
  }
  out.amount(F.line31NetProfit, netProfitCents);
  if (netProfitCents < 0) out.check(biz.allInvestmentAtRisk ? F.line32aAllAtRisk : F.line32bSomeNotAtRisk);
  const { text, checkboxes, warnings, continuations } = out.done();
  return { values: { text, checkboxes, warnings, ...(continuations && { continuations }) }, netProfitCents, hasUnitemizedOther: false };
}

export function scheduleCTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.scheduleCNetProfitCents !== 0 || result.federal.hasScheduleCActivity === true;
}

export function mapScheduleCFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  if (!scheduleCTriggered(input, result)) return out.done();

  const params = returnParams(input);
  const math = makeLineMath(mode);
  const necMisc = summarizeNecAndMisc(input, params, math);
  const homeOffice = federal.individualBreaks?.form8829;
  const sqFt = homeOffice?.method === "simplified" ? (input.homeOffice?.squareFeet ?? 0) : 0;

  const allBusinesses = input.scheduleCBusinesses ?? [];
  const includedBusinesses = params.includesSpouseWages ? allBusinesses : allBusinesses.filter((b) => b.owner !== "spouse");
  const attachedOilGasByBusinessIndex = new Map<number, OilGasPropertyResult>();
  const standaloneWorkingWells: OilGasPropertyResult[] = [];
  for (const prop of federal.oilGasBreaks?.properties ?? []) {
    if (prop.source === "schedule_c" && prop.businessIndex !== undefined) {
      attachedOilGasByBusinessIndex.set(prop.businessIndex, prop);
    } else if (prop.source === "standalone" && prop.nonpassiveWorkingInterest) {
      standaloneWorkingWells.push(prop);
    }
  }
  const copies: Array<{ suffix: string; label: string; values: FormFieldValues; netProfitCents: number; hasUnitemizedOther: boolean }> = [];

  let hasWellLoss = false;
  const appendOwner = (owner: "primary" | "spouse") => {
    if (owner === "spouse" && !params.includesSpouseWages) return;
    const ownerBusinesses = includedBusinesses
      .map((biz, includedIndex) => ({ biz, includedIndex }))
      .filter((entry) => entry.biz.owner === owner);
    const ownerWells = standaloneWorkingWells.filter((well) => well.owner === owner);
    const ownerScalarRaw = owner === "primary" ? necMisc.primaryScalarSeProfitCents : necMisc.spouseScalarSeProfitCents;
    const ownerHasScalar = owner === "primary" ? necMisc.primaryHasScalarActivity : necMisc.spouseHasScalarActivity;
    const ownerExpenses = owner === "primary" ? necMisc.primaryExpensesCents : necMisc.spouseExpensesCents;
    const ownerDep =
      owner === "primary"
        ? (federal.form4562?.primaryScheduleCDepreciationCents ?? 0)
        : (federal.form4562?.spouseScheduleCDepreciationCents ?? 0);
    const ownerHome = homeOffice?.owner === owner ? homeOffice.deductionCents : 0;
    const ownerSqFt = homeOffice?.owner === owner ? sqFt : 0;
    const hasScalarActivity =
      ownerHasScalar || (ownerBusinesses.length === 0 && ownerWells.length === 0 && (ownerDep > 0 || ownerHome > 0));

    let extraDepLeft = ownerDep;
    let extraHomeLeft = ownerHome;
    let extraSqFtLeft = ownerSqFt;

    if (hasScalarActivity) {
      const scalarNet = sumSafeCents([ownerScalarRaw, -extraDepLeft, -extraHomeLeft]);
      const values = fillScalarScheduleCCopy(
        {
          owner,
          rawProfitCents: ownerScalarRaw,
          expensesCents: ownerExpenses,
          depreciationCents: extraDepLeft,
          homeOfficeCents: extraHomeLeft,
          homeOfficeSqFt: extraSqFtLeft,
          netProfitCents: scalarNet,
        },
        mode,
        input.taxYear,
      );
      const hasUnitemized = sumSafeCents([ownerExpenses, Math.max(-sumSafeCents([ownerScalarRaw, ownerExpenses]), 0)]) > 0;
      copies.push({
        suffix: owner,
        label: owner === "spouse" ? "Schedule C (Spouse)" : "Schedule C",
        values,
        netProfitCents: scalarNet,
        hasUnitemizedOther: hasUnitemized,
      });
      extraDepLeft = 0;
      extraHomeLeft = 0;
      extraSqFtLeft = 0;
    }

    ownerBusinesses.forEach(({ biz, includedIndex }, idx) => {
      const resolved =
        federal.scheduleCBreaks?.businesses[includedIndex] ??
        resolveScheduleCBusinessForYear(biz, input.taxYear, math, includedIndex, input.scheduleEProperties);
      const attachedOilGas = attachedOilGasByBusinessIndex.get(includedIndex);
      const filled = fillItemizedScheduleCCopy(
        biz,
        resolved,
        attachedOilGas,
        extraDepLeft,
        extraHomeLeft,
        extraSqFtLeft,
        mode,
        input.taxYear,
        math,
      );
      extraDepLeft = 0;
      extraHomeLeft = 0;
      extraSqFtLeft = 0;
      const nameLabel = biz.businessName ?? biz.principalBusiness ?? `Business ${idx + 1}`;
      copies.push({
        suffix: `${owner}_biz${idx + 1}`,
        label: `Schedule C (${owner === "spouse" ? `Spouse - ${nameLabel}` : nameLabel})`,
        values: filled.values,
        netProfitCents: filled.netProfitCents,
        hasUnitemizedOther: filled.hasUnitemizedOther,
      });
    });

    ownerWells.forEach((well, idx) => {
      const filled = fillOilGasScheduleCCopy(well, extraDepLeft, extraHomeLeft, extraSqFtLeft, mode, input.taxYear);
      if (filled.netProfitCents < 0) hasWellLoss = true;
      extraDepLeft = 0;
      extraHomeLeft = 0;
      extraSqFtLeft = 0;
      const nameLabel = well.propertyName || `Oil & Gas Working Interest ${idx + 1}`;
      copies.push({
        suffix: `${owner}_oilgas${idx + 1}`,
        label: `Schedule C (${owner === "spouse" ? `Spouse - ${nameLabel}` : nameLabel})`,
        values: filled.values,
        netProfitCents: filled.netProfitCents,
        hasUnitemizedOther: filled.hasUnitemizedOther,
      });
    });
  };

  appendOwner("primary");
  appendOwner("spouse");

  if (copies.length === 0) return out.done();
  const [first, ...rest] = copies;
  if (!first) return out.done();
  const extraCopies = rest.map((copy) => ({ suffix: copy.suffix, label: copy.label, values: copy.values }));
  const hasOtherExpenses = copies.some((copy) => copy.hasUnitemizedOther);
  const combinedNet = sumSafeCents(copies.map((copy) => copy.netProfitCents));
  const done: SupportingFormFields = {
    ...first.values,
    manualSteps: [
      {
        code: "SCHEDULE_C_BUSINESS_DETAILS",
        message:
          "Schedule C: enter principal business code, business name/address (lines A–E), and review accounting/1099 checkboxes (lines F–J) before filing.",
      },
      ...(hasWellLoss
        ? [
            {
              code: "SCHEDULE_C_OIL_GAS_AT_RISK",
              message: "Schedule C oil and gas losses: verify amounts at risk, complete line 32, and attach Form 6198 if 32b applies.",
            },
          ]
        : []),
      ...(hasOtherExpenses
        ? [
            {
              code: "SCHEDULE_C_PART_V_ITEMIZATION",
              message: "Schedule C Part V: itemize other business expenses (line 27b / line 48) by expense category before filing.",
            },
          ]
        : []),
    ],
    ...(extraCopies.length > 0 && { extraCopies }),
  };
  if (combinedNet !== federal.scheduleCNetProfitCents) {
    done.divergence = divergence(
      "SCHEDULE_C_MISMATCH",
      "Schedule C",
      "line 31 does not equal the business profit or loss on Schedule 1, line 3.",
    );
  }
  return done;
}
