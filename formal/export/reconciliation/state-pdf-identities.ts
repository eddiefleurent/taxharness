import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS } from "../../../src/export/states/co-az-md-in-field-maps.js";
import { MD_502_FIELDS } from "../../../src/export/states/md-502-field-map.js";
import { DE_PIT_RES_FIELDS } from "../../../src/export/states/de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS, MT_FORM2_FIELDS } from "../../../src/export/states/id-dc-mt-field-maps.js";
import { MI_1040_FIELDS, OH_IT1040_FIELDS } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { ME_1040ME_FIELDS } from "../../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS } from "../../../src/export/states/mo-field-map.js";
import { DC_D40B_FIELDS, MI_SCHNR_FIELDS } from "../../../src/export/states/pynr-mi-dc-field-maps.js";
import { MT_FORM2_SCH2_FIELDS } from "../../../src/export/states/pynr-mt-ne-field-maps.js";
import { GA_500_SCH3_FIELDS, OH_ITNRC_FIELDS } from "../../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "../../../src/export/states/pynr-or-field-maps.js";
import { CO_DR0104PN_FIELDS, PA_NRH_FIELDS } from "../../../src/export/states/pynr-pa-co-or-field-maps.js";
import { MN_M1NR_FIELDS, UT_TC40B_FIELDS, WI_1NPR_FIELDS } from "../../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { planStatePdfExports } from "../../../src/export/states/state-acroform-registry.js";
import { isoDateToMmDdDigits, isoDateToMmDdYyyy } from "../../../src/export/states/state-field-map-kit.js";
import { CA_540NR_FIELDS, NJ_1040_DIGIT_BOXES, NY_IT201_FIELDS, NY_IT203_FIELDS, VA_760_FIELDS } from "../../../src/export/states/state-field-maps.js";
import { IL_SCHEDULE_NR_FIELDS } from "../../../src/export/states/state-pynr-field-maps.js";
import { UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";
import type { TaxCalculationResult } from "../../../src/tax/engine.js";
import { requireAmount } from "./form1040-and-8949-checks.js";
import { type FieldBag, assertCents, roundCents } from "./shared.js";
import { STATE_PAYMENT_FIELD_NAMES } from "./state-pdf-payment-fields.js";
import type { StatePdfVector } from "./state-pdf-vectors-a.js";

function njBagCents(bag: FieldBag, key: string, boxes: readonly string[]): bigint {
  const digits = boxes.map((box) => bag[`${key}.${box}`] ?? "").join("");
  return BigInt(digits === "" ? "0" : digits);
}

export function checkStatePdfIdentities(
  vector: StatePdfVector,
  bag: FieldBag,
  plan: ReturnType<typeof planStatePdfExports>[number],
  result: TaxCalculationResult,
): void {
  const s = plan.stateReturn;
  const whole = (cents: number): bigint => roundCents(BigInt(cents), true);
  const payments = whole(s.withholdingCents) + whole(s.estimatedPaymentsCents) + whole(s.refundableCreditsCents ?? 0);
  const tax = whole(s.totalTaxCents);
  const refund = whole(s.refundCents);
  const owed = whole(s.amountOwedCents);
  assertCents(`${vector.label} state payments identity`, payments - tax, refund - owed);
  const lineCents = (line: string): bigint | undefined => {
    const row = s.lines.find((item) => item.line === line);
    return row ? whole(row.amountCents) : undefined;
  };
  const requireLine = (line: string): bigint => {
    const value = lineCents(line);
    if (value === undefined) throw new Error(`${vector.label}: missing engine line ${line}`);
    return value;
  };
  for (const spec of plan.specs) {
    if (spec.key === "nj_1040") {
      assertCents(`${vector.label} nj_1040 total payments`, njBagCents(bag, spec.key, NJ_1040_DIGIT_BOXES.totalPayments), payments);
      assertCents(`${vector.label} nj_1040 tax`, njBagCents(bag, spec.key, NJ_1040_DIGIT_BOXES.tax), tax);
      assertCents(`${vector.label} nj_1040 refund`, njBagCents(bag, spec.key, NJ_1040_DIGIT_BOXES.refund), refund);
      assertCents(`${vector.label} nj_1040 owed`, njBagCents(bag, spec.key, NJ_1040_DIGIT_BOXES.balanceDue), owed);
      assertCents(
        `${vector.label} nj_1040 Line 29 gross income`,
        njBagCents(bag, spec.key, NJ_1040_DIGIT_BOXES.grossIncome),
        lineCents("29") ?? whole(result.federal.agiCents),
      );
      if (plan.residency?.residency === "part_year") {
        const expectedFrom = isoDateToMmDdDigits(plan.residency.startDate)?.join("") ?? "";
        const expectedTo = isoDateToMmDdDigits(plan.residency.endDate)?.join("") ?? "";
        const actualFrom = NJ_1040_DIGIT_BOXES.residencyFrom.map((box) => (bag[`nj_1040.${box}`] ?? "").trim()).join("");
        const actualTo = NJ_1040_DIGIT_BOXES.residencyTo.map((box) => (bag[`nj_1040.${box}`] ?? "").trim()).join("");
        if (actualFrom !== expectedFrom) {
          throw new Error(`${vector.label} nj_1040 residencyFrom: actual "${actualFrom}" !== expected "${expectedFrom}"`);
        }
        if (actualTo !== expectedTo) {
          throw new Error(`${vector.label} nj_1040 residencyTo: actual "${actualTo}" !== expected "${expectedTo}"`);
        }
      }
      continue;
    }
    if (spec.key === "co_dr0104" && plan.specs.some((item) => item.key === "co_dr0104pn")) {
      assertCents(`${vector.label} co_dr0104 total payments`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.totalPayments}`, vector.label), payments);
      assertCents(`${vector.label} co_dr0104 gross tax`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.netTaxAndRepayment}`, vector.label), tax);
      assertCents(`${vector.label} co_dr0104 Line 12 full-year taxable income`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.taxableIncome}`, vector.label), requireLine("PN 12"));
      assertCents(`${vector.label} co_dr0104 Line 11 subtractions`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.subtractions}`, vector.label), requireLine("PN 11"));
      assertCents(`${vector.label} co_dr0104 Line 37 federal AGI`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.modifiedAgi}`, vector.label), whole(result.federal.agiCents));
      assertCents(
        `${vector.label} co_dr0104 Lines 10-11 foot to Line 12`,
        requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.subtotalAdditions}`, vector.label) -
          requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.subtractions}`, vector.label),
        requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.taxableIncome}`, vector.label),
      );
      assertCents(`${vector.label} co_dr0104 refund`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} co_dr0104 owed`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.amountOwed}`, vector.label), owed);
      continue;
    }
    if (spec.key === "co_dr0104") {
      const tabor = lineCents("32b") ?? 0n;
      const excess = whole(s.refundableCreditsCents ?? 0);
      const refundableLines = (lineCents("31") ?? 0n) + (lineCents("CN 4") ?? 0n) + (lineCents("32") ?? 0n) + tabor + (lineCents("DR 0347") ?? 0n);
      const refundableTotal = refundableLines > 0n ? refundableLines : excess;
      const refundable31 = refundableTotal > tabor ? refundableTotal - tabor : 0n;
      assertCents(`${vector.label} co_dr0104 total payments`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.totalPayments}`, vector.label), payments + refundable31 + tabor);
      assertCents(`${vector.label} co_dr0104 gross tax`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.netTaxAndRepayment}`, vector.label), tax + refundableTotal - excess);
      assertCents(
        `${vector.label} co_dr0104 Line 37 foots Lines 34-36`,
        requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.modifiedAgi}`, vector.label),
        requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.federalAgi}`, vector.label) +
          (lineCents("DR 0104 35") ?? 0n) +
          (lineCents("DR 0104 36") ?? 0n),
      );
      assertCents(`${vector.label} co_dr0104 taxable income`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.taxableIncome}`, vector.label), whole(s.taxableIncomeCents));
      assertCents(`${vector.label} co_dr0104 refund`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} co_dr0104 owed`, requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.amountOwed}`, vector.label), owed);
      continue;
    }
    if (spec.key === "id_40") {
      const grocery = lineCents("4b") ?? 0n;
      const taxBeforeGrocery = requireLine("4") - (lineCents("4a") ?? 0n) + (lineCents("29") ?? 0n);
      const idPayments = payments - whole(s.refundableCreditsCents ?? 0) + grocery + whole(s.localWithholdingCents ?? 0);
      assertCents(`${vector.label} id_40 total payments`, requireAmount(bag, `id_40.${ID_40_FIELDS.totalPayments}`, vector.label), idPayments);
      assertCents(`${vector.label} id_40 tax plus donations`, requireAmount(bag, `id_40.${ID_40_FIELDS.totalPlusDonations}`, vector.label), taxBeforeGrocery);
      assertCents(`${vector.label} id_40 refund`, requireAmount(bag, `id_40.${ID_40_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} id_40 owed`, requireAmount(bag, `id_40.${ID_40_FIELDS.totalDue}`, vector.label), owed);
      continue;
    }
    if (spec.key === "dc_d40") {
      const dcTaxLine = lineCents("Tax");
      if (dcTaxLine !== undefined) {
        const dcTaxAfter = dcTaxLine - (lineCents("Credits") ?? 0n) > 0n ? dcTaxLine - (lineCents("Credits") ?? 0n) : 0n;
        const dcExcess = whole(s.refundableCreditsCents ?? 0);
        const dcR = dcExcess + (dcTaxAfter - tax > 0n ? dcTaxAfter - tax : 0n);
        const dcPayments = whole(s.withholdingCents) + whole(s.localWithholdingCents ?? 0) + whole(s.estimatedPaymentsCents) + dcR;
        assertCents(`${vector.label} dc_d40 part-year total payments`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalPayments}`, vector.label), dcPayments);
        assertCents(`${vector.label} dc_d40 part-year tax`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalTax}`, vector.label), dcTaxAfter);
      } else {
        const eitc = lineCents("27") ?? 0n;
        const appliedEitc = eitc - whole(s.refundableCreditsCents ?? 0);
        const dcPayments = whole(s.withholdingCents) + whole(s.localWithholdingCents ?? 0) + whole(s.estimatedPaymentsCents) + eitc;
        assertCents(`${vector.label} dc_d40 total payments`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalPayments}`, vector.label), dcPayments);
        assertCents(`${vector.label} dc_d40 tax`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalTax}`, vector.label), tax + appliedEitc);
      }
      assertCents(
        `${vector.label} dc_d40 payments minus Line 26 tax equals refund minus owed`,
        requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalPayments}`, vector.label) - requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalTax}`, vector.label),
        refund - owed,
      );
      assertCents(`${vector.label} dc_d40 refund`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} dc_d40 owed`, requireAmount(bag, `dc_d40.${DC_D40_FIELDS.totalAmountDue}`, vector.label), owed);
      continue;
    }
    if (spec.key === "mt_form2") {
      const fullEitc = lineCents("15") ?? 0n;
      const grossTax = tax + fullEitc - whole(s.refundableCreditsCents ?? 0);
      const mtPayments = whole(s.withholdingCents) + whole(s.localWithholdingCents ?? 0) + whole(s.estimatedPaymentsCents) + fullEitc;
      assertCents(`${vector.label} mt_form2 total payments`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.totalPayments}`, vector.label), mtPayments);
      assertCents(`${vector.label} mt_form2 gross tax`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.taxBeforeCredits}`, vector.label), grossTax);
      assertCents(`${vector.label} mt_form2 tax after credits`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.taxAfterCredits}`, vector.label), grossTax);
      assertCents(`${vector.label} mt_form2 Line 15 full EITC`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.earnedIncomeCredit}`, vector.label), fullEitc);
      if (plan.residency !== undefined && plan.residency.residency !== "full_year") {
        assertCents(`${vector.label} mt_form2 Schedule II total tax`, requireAmount(bag, `mt_form2.${MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25}`, vector.label), grossTax);
      } else {
        assertCents(`${vector.label} mt_form2 Page 2 resident tax`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.p2ResidentTax}`, vector.label), grossTax);
      }
      assertCents(`${vector.label} mt_form2 refund`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} mt_form2 owed`, requireAmount(bag, `mt_form2.${MT_FORM2_FIELDS.taxDue}`, vector.label), owed);
      continue;
    }
    if (spec.key === "de_pit_res") {
      const fullEitc = lineCents("30") ?? 0n;
      const appliedEitc = fullEitc - whole(s.refundableCreditsCents ?? 0);
      assertCents(`${vector.label} de_pit_res total payments`, requireAmount(bag, `de_pit_res.${DE_PIT_RES_FIELDS.totalRefundableCredits}`, vector.label), payments);
      assertCents(`${vector.label} de_pit_res Line 33 balance`, requireAmount(bag, `de_pit_res.${DE_PIT_RES_FIELDS.balanceAfterCredits}`, vector.label), tax + appliedEitc);
      assertCents(`${vector.label} de_pit_res taxable income`, requireAmount(bag, `de_pit_res.${DE_PIT_RES_FIELDS.taxableIncome}`, vector.label), whole(s.taxableIncomeCents));
      assertCents(`${vector.label} de_pit_res refund`, requireAmount(bag, `de_pit_res.${DE_PIT_RES_FIELDS.netRefund}`, vector.label), refund);
      assertCents(`${vector.label} de_pit_res owed`, requireAmount(bag, `de_pit_res.${DE_PIT_RES_FIELDS.netBalanceDue}`, vector.label), owed);
      continue;
    }
    if (spec.key === "me_1040me") {
      const excess = whole(s.refundableCreditsCents ?? 0);
      const refundableOnForm =
        requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.refundableCredits}`, vector.label) +
        requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.propertyTaxFairnessCredit}`, vector.label) +
        requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.salesTaxFairnessCredit}`, vector.label);
      assertCents(`${vector.label} me_1040me total payments`, requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.totalPayments}`, vector.label), payments - excess + refundableOnForm);
      assertCents(`${vector.label} me_1040me net tax`, requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.netTax}`, vector.label), tax + refundableOnForm - excess);
      assertCents(
        `${vector.label} me_1040me total less credits`,
        requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.totalTax}`, vector.label) - requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.taxCredits}`, vector.label),
        requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.netTax}`, vector.label),
      );
      assertCents(`${vector.label} me_1040me refund`, requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} me_1040me owed`, requireAmount(bag, `me_1040me.${ME_1040ME_FIELDS.amountDue}`, vector.label), owed);
      continue;
    }
    if (spec.key === "mo_1040") {
      const wftc = whole(s.lines.find((item) => item.line === "8" && item.label.includes("Working Family"))?.amountCents ?? 0);
      assertCents(`${vector.label} mo_1040 total payments`, requireAmount(bag, `mo_1040.${MO_MO1040_FIELDS.totalPayments}`, vector.label), payments + wftc);
      assertCents(`${vector.label} mo_1040 total tax`, requireAmount(bag, `mo_1040.${MO_MO1040_FIELDS.totalTax}`, vector.label), tax + wftc);
      assertCents(`${vector.label} mo_1040 refund`, requireAmount(bag, `mo_1040.${MO_MO1040_FIELDS.refund}`, vector.label), refund);
      assertCents(`${vector.label} mo_1040 owed`, requireAmount(bag, `mo_1040.${MO_MO1040_FIELDS.amountDue}`, vector.label), owed);
      continue;
    }
    const isStatePaymentKey = (key: string): key is keyof typeof STATE_PAYMENT_FIELD_NAMES => key in STATE_PAYMENT_FIELD_NAMES;
    const fields = isStatePaymentKey(spec.key) ? STATE_PAYMENT_FIELD_NAMES[spec.key] : undefined;
    if (!fields) continue;
    assertCents(`${vector.label} ${spec.key} total payments`, requireAmount(bag, `${spec.key}.${fields.payments}`, vector.label), payments);
    assertCents(`${vector.label} ${spec.key} tax`, requireAmount(bag, `${spec.key}.${fields.tax}`, vector.label), tax);
    assertCents(`${vector.label} ${spec.key} refund`, requireAmount(bag, `${spec.key}.${fields.refund}`, vector.label), refund);
    assertCents(`${vector.label} ${spec.key} owed`, requireAmount(bag, `${spec.key}.${fields.owed}`, vector.label), owed);
  }
  if (plan.specs.some((spec) => spec.key === "ca_540nr")) {
    assertCents(
      `${vector.label} ca_540nr Line 19 worldwide taxable income`,
      requireAmount(bag, `ca_540nr.${CA_540NR_FIELDS.totalTaxableIncome}`, vector.label),
      lineCents("19") ?? whole(s.taxableIncomeCents),
    );
    assertCents(
      `${vector.label} ca_540nr Line 35 CA taxable income`,
      requireAmount(bag, `ca_540nr.${CA_540NR_FIELDS.caTaxableIncome}`, vector.label),
      whole(s.taxableIncomeCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "ny_it201")) {
    assertCents(
      `${vector.label} ny_it201 Line 33 NY AGI`,
      requireAmount(bag, `ny_it201.${NY_IT201_FIELDS.nyAgi}`, vector.label),
      lineCents("33") ?? whole(result.federal.agiCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "ny_it203")) {
    assertCents(
      `${vector.label} ny_it203 federal Line 31`,
      requireAmount(bag, `ny_it203.${NY_IT203_FIELDS.federalNyAgi}`, vector.label),
      requireLine("31"),
    );
    assertCents(
      `${vector.label} ny_it203 NY Line 31`,
      requireAmount(bag, `ny_it203.${NY_IT203_FIELDS.nysNyAgi}`, vector.label),
      requireLine("31 NY"),
    );
  }
  if (plan.specs.some((spec) => spec.key === "md_502")) {
    assertCents(
      `${vector.label} md_502 Line 28 county local tax`,
      requireAmount(bag, `md_502.${MD_502_FIELDS.localTax}`, vector.label),
      s.localTaxCents !== undefined ? whole(s.localTaxCents) : (lineCents("28") ?? 0n),
    );
    assertCents(
      `${vector.label} md_502 Line 20 taxable income`,
      requireAmount(bag, `md_502.${MD_502_FIELDS.taxableIncome}`, vector.label),
      whole(s.taxableIncomeCents),
    );
    if (plan.residency?.residency === "part_year") {
      const actualP = (bag[`md_502.${MD_502_FIELDS.partYearIndicator}`] ?? "").trim();
      if (actualP !== "P") throw new Error(`${vector.label} md_502 partYearIndicator: actual "${actualP}" !== expected "P"`);
      const expectedFrom = isoDateToMmDdYyyy(plan.residency.startDate) ?? "";
      const expectedTo = isoDateToMmDdYyyy(plan.residency.endDate) ?? "";
      const actualFrom = (bag[`md_502.${MD_502_FIELDS.residenceFrom}`] ?? "").trim();
      const actualTo = (bag[`md_502.${MD_502_FIELDS.residenceTo}`] ?? "").trim();
      if (actualFrom !== expectedFrom) {
        throw new Error(`${vector.label} md_502 residenceFrom: actual "${actualFrom}" !== expected "${expectedFrom}"`);
      }
      if (actualTo !== expectedTo) {
        throw new Error(`${vector.label} md_502 residenceTo: actual "${actualTo}" !== expected "${expectedTo}"`);
      }
      const line12 = requireAmount(bag, `md_502.${MD_502_FIELDS.nonresidenceIncome}`, vector.label);
      const line13 = requireAmount(bag, `md_502.${MD_502_FIELDS.otherSubtractions}`, vector.label);
      const line15 = requireAmount(bag, `md_502.${MD_502_FIELDS.subtractionsTotal}`, vector.label);
      const line16 = requireAmount(bag, `md_502.${MD_502_FIELDS.mdAgi}`, vector.label);
      const line7 = requireAmount(bag, `md_502.${MD_502_FIELDS.additionsAndAgi}`, vector.label);
      const expectedMdAgi = lineCents("16") ?? whole(result.federal.agiCents);
      const expectedNonres = whole(result.federal.agiCents) > expectedMdAgi ? whole(result.federal.agiCents) - expectedMdAgi : 0n;
      assertCents(`${vector.label} md_502 Line 12 nonresidence income`, line12, expectedNonres);
      assertCents(`${vector.label} md_502 Line 13 Form 502SU subtractions`, line13, 0n);
      assertCents(`${vector.label} md_502 Lines 12+13 foot to Line 15`, line12 + line13, line15);
      assertCents(`${vector.label} md_502 Line 7 minus Line 15 equals Line 16`, line7 - line15, line16);
    }
  }
  if (plan.specs.some((spec) => spec.key === "in_it40")) {
    assertCents(
      `${vector.label} in_it40 Line 9 county tax`,
      requireAmount(bag, `in_it40.${IN_IT40_FIELDS.countyTax}`, vector.label),
      s.localTaxCents !== undefined ? whole(s.localTaxCents) : (lineCents("9") ?? 0n),
    );
    assertCents(
      `${vector.label} in_it40 Line 7 taxable income`,
      requireAmount(bag, `in_it40.${IN_IT40_FIELDS.taxableIncome}`, vector.label),
      whole(s.taxableIncomeCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "az_140")) {
    assertCents(
      `${vector.label} az_140 Line 45 taxable income`,
      requireAmount(bag, `az_140.${AZ_140_FIELDS.taxableIncome}`, vector.label),
      whole(s.taxableIncomeCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "va_760")) {
    assertCents(
      `${vector.label} va_760 Line 9 Virginia AGI`,
      requireAmount(bag, `va_760.${VA_760_FIELDS.vaAgi}`, vector.label),
      lineCents("9") ?? lineCents("10") ?? whole(result.federal.agiCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "il_schedule_nr")) {
    assertCents(
      `${vector.label} il_schedule_nr Line 51 IL net income`,
      requireAmount(bag, `il_schedule_nr.${IL_SCHEDULE_NR_FIELDS.ilNetIncome}`, vector.label),
      lineCents("NR 51") ?? whole(s.taxableIncomeCents),
    );
    assertCents(
      `${vector.label} il_schedule_nr Line 52 IL tax`,
      requireAmount(bag, `il_schedule_nr.${IL_SCHEDULE_NR_FIELDS.ilTax}`, vector.label),
      lineCents("IL 13") ?? tax,
    );
  }
  if (plan.specs.some((spec) => spec.key === "wi_form1npr")) {
    assertCents(
      `${vector.label} wi_form1npr Line 37 taxable income`,
      requireAmount(bag, `wi_form1npr.${WI_1NPR_FIELDS.taxableIncome}`, vector.label),
      requireLine("Base"),
    );
    assertCents(
      `${vector.label} wi_form1npr Line 38 tax`,
      requireAmount(bag, `wi_form1npr.${WI_1NPR_FIELDS.tax}`, vector.label),
      requireLine("Gross"),
    );
    assertCents(
      `${vector.label} wi_form1npr Line 39 prorated tax`,
      requireAmount(bag, `wi_form1npr.${WI_1NPR_FIELDS.proratedTax}`, vector.label),
      requireLine("Apportioned"),
    );
  }
  if (plan.specs.some((spec) => spec.key === "mn_m1nr")) {
    assertCents(
      `${vector.label} mn_m1nr Line 29 worldwide AGI`,
      requireAmount(bag, `mn_m1nr.${MN_M1NR_FIELDS.worldwideAgi}`, vector.label),
      requireLine("M1NR 26"),
    );
    assertCents(
      `${vector.label} mn_m1nr Line 32 apportioned tax`,
      requireAmount(bag, `mn_m1nr.${MN_M1NR_FIELDS.apportionedTax}`, vector.label),
      requireLine("M1NR 32"),
    );
    assertCents(
      `${vector.label} mn_m1nr Line 28 MN AGI equals mn_m1 Line 13a`,
      requireAmount(bag, `mn_m1nr.${MN_M1NR_FIELDS.mnAgi}`, vector.label),
      requireAmount(bag, `mn_m1.${MN_M1_FIELDS.apportionedSource}`, vector.label),
    );
    assertCents(
      `${vector.label} mn_m1nr Line 31 equals mn_m1 Line 12`,
      requireAmount(bag, `mn_m1nr.${MN_M1NR_FIELDS.formM1Line12}`, vector.label),
      requireAmount(bag, `mn_m1.${MN_M1_FIELDS.afterAmt}`, vector.label),
    );
  }
  if (plan.specs.some((spec) => spec.key === "pa_nrh")) {
    assertCents(
      `${vector.label} pa_nrh Line 22 net compensation`,
      requireAmount(bag, `pa_nrh.${PA_NRH_FIELDS.netCompensation}`, vector.label),
      whole(s.taxableIncomeCents),
    );
    assertCents(
      `${vector.label} pa_nrh Line 12 apportioned compensation`,
      requireAmount(bag, `pa_nrh.${PA_NRH_FIELDS.apportionedCompensation}`, vector.label),
      whole(s.taxableIncomeCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "co_dr0104pn")) {
    assertCents(
      `${vector.label} co_dr0104pn Line 32 modified federal AGI`,
      requireAmount(bag, `co_dr0104pn.${CO_DR0104PN_FIELDS.modifiedFederal}`, vector.label),
      requireLine("PN 32"),
    );
    assertCents(
      `${vector.label} co_dr0104pn Line 33 modified Colorado AGI`,
      requireAmount(bag, `co_dr0104pn.${CO_DR0104PN_FIELDS.modifiedColorado}`, vector.label),
      requireLine("PN 33"),
    );
    assertCents(
      `${vector.label} co_dr0104pn Line 35 worldwide tax`,
      requireAmount(bag, `co_dr0104pn.${CO_DR0104PN_FIELDS.taxWorldwide}`, vector.label),
      requireLine("PN 35"),
    );
    assertCents(
      `${vector.label} co_dr0104pn Line 36 apportioned tax equals co_dr0104 tax`,
      requireAmount(bag, `co_dr0104pn.${CO_DR0104PN_FIELDS.apportionedTax}`, vector.label),
      requireLine("PN 36"),
    );
    assertCents(
      `${vector.label} co_dr0104pn Line 35 taxes DR 0104 Line 12 full-year income`,
      requireAmount(bag, `co_dr0104.${CO_DR0104_FIELDS.taxableIncome}`, vector.label),
      requireLine("PN 12"),
    );
  }
  if (plan.specs.some((spec) => spec.key === "or_40p")) {
    assertCents(
      `${vector.label} or_40p Line 43 taxable income`,
      requireAmount(bag, `or_40p.${OR_40P_FIELDS.taxableIncome}`, vector.label),
      requireLine("43"),
    );
    assertCents(
      `${vector.label} or_40p Line 45 apportioned tax`,
      requireAmount(bag, `or_40p.${OR_40P_FIELDS.taxApportioned}`, vector.label),
      requireLine("45"),
    );
  }
  if (plan.specs.some((spec) => spec.key === "or_40n")) {
    assertCents(
      `${vector.label} or_40n Line 45 taxable income`,
      requireAmount(bag, `or_40n.${OR_40N_FIELDS.taxableIncome}`, vector.label),
      requireLine("45"),
    );
    assertCents(
      `${vector.label} or_40n Line 34S Oregon income after subtractions`,
      requireAmount(bag, `or_40n.${OR_40N_FIELDS.incomeAfterSubtractionsOregon}`, vector.label),
      requireLine("34S"),
    );
  }
  if (plan.specs.some((spec) => spec.key === "ut_tc40b")) {
    assertCents(
      `${vector.label} ut_tc40b Line 38 column B equals Base taxable income`,
      requireAmount(bag, `ut_tc40b.${UT_TC40B_FIELDS.agiB}`, vector.label),
      requireLine("Base"),
    );
    assertCents(
      `${vector.label} ut_tc40b Line 40 full-year tax`,
      requireAmount(bag, `ut_tc40b.${UT_TC40B_FIELDS.line40}`, vector.label),
      requireLine("Full"),
    );
    assertCents(
      `${vector.label} ut_tc40b Line 41 Utah tax equals ut_tc40 Line 25`,
      requireAmount(bag, `ut_tc40b.${UT_TC40B_FIELDS.line41}`, vector.label),
      requireAmount(bag, `ut_tc40.${UT_TC40_FIELDS.afterNonrefundable}`, vector.label),
    );
  }
  if (plan.specs.some((spec) => spec.key === "oh_itnrc")) {
    const it1040Line3 = requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.ohioAgi}`, vector.label);
    const nrcLine16 = requireAmount(bag, `oh_itnrc.${OH_ITNRC_FIELDS.totalOhioAgi}`, vector.label);
    const nrcLine17 = requireAmount(bag, `oh_itnrc.${OH_ITNRC_FIELDS.ohioSourceAgi}`, vector.label);
    const nrcLine18 = requireAmount(bag, `oh_itnrc.${OH_ITNRC_FIELDS.nonOhioPortion}`, vector.label);
    assertCents(`${vector.label} oh_itnrc Line 16b equals oh_it1040 Line 3`, nrcLine16, it1040Line3);
    assertCents(`${vector.label} oh_itnrc Line 17b plus Line 18b equals Line 16b`, nrcLine17 + nrcLine18, nrcLine16);
    assertCents(
      `${vector.label} oh_itnrc Line 20 nonresident credit`,
      requireAmount(bag, `oh_itnrc.${OH_ITNRC_FIELDS.nonresidentCredit}`, vector.label),
      requireLine("NRC 20"),
    );
    assertCents(
      `${vector.label} oh_it1040 Line 3 minus Line 4 equals Line 5`,
      requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.ohioAgi}`, vector.label) - requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.exemption}`, vector.label),
      requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.taxableIncome}`, vector.label),
    );
    assertCents(
      `${vector.label} oh_it1040 Line 5 minus Line 6 equals Line 7`,
      requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.taxableIncome}`, vector.label) - requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.businessIncome}`, vector.label),
      requireAmount(bag, `oh_it1040.${OH_IT1040_FIELDS.nonbusinessIncome}`, vector.label),
    );
  }
  if (plan.specs.some((spec) => spec.key === "ga_500") && plan.residency && plan.residency.residency !== "full_year") {
    assertCents(
      `${vector.label} ga_500 Schedule 3 Line 8C Georgia AGI`,
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.agiC}`, vector.label),
      requireLine("Sch 3 8C"),
    );
    assertCents(
      `${vector.label} ga_500 Schedule 3 Line 13 equals prorated deductions (engine Sch 3 12)`,
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.taxableIncome}`, vector.label),
      requireLine("Sch 3 12"),
    );
    assertCents(
      `${vector.label} ga_500 Schedule 3 Line 12 equals Schedule 3 Line 10 plus Line 11`,
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.deduction}`, vector.label) + requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.dependentExemption}`, vector.label),
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.proratedTotal}`, vector.label),
    );
    assertCents(
      `${vector.label} ga_500 Schedule 3 Line 14 equals Schedule 3 Line 8C minus Line 13`,
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.agiC}`, vector.label) - requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.taxableIncome}`, vector.label),
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.incomeBeforeNol}`, vector.label),
    );
    assertCents(
      `${vector.label} ga_500 Schedule 3 Line 14 equals Form 500 Line 15c taxable income`,
      requireAmount(bag, `ga_500.${GA_500_SCH3_FIELDS.incomeBeforeNol}`, vector.label),
      whole(s.taxableIncomeCents),
    );
  }
  if (plan.specs.some((spec) => spec.key === "mi_schnr")) {
    assertCents(
      `${vector.label} mi_schnr Line 14B Michigan income`,
      requireAmount(bag, `mi_schnr.${MI_SCHNR_FIELDS.incomeB}`, vector.label),
      requireLine("NR 14A"),
    );
    assertCents(
      `${vector.label} mi_schnr Line 17 total income`,
      requireAmount(bag, `mi_schnr.${MI_SCHNR_FIELDS.totalIncome}`, vector.label),
      requireLine("NR 14B"),
    );
    assertCents(
      `${vector.label} mi_schnr Line 19 prorated allowance equals mi_1040 Line 15`,
      requireAmount(bag, `mi_schnr.${MI_SCHNR_FIELDS.allowanceProrated}`, vector.label),
      requireAmount(bag, `mi_1040.${MI_1040_FIELDS.exemptionAllowance}`, vector.label),
    );
    assertCents(
      `${vector.label} mi_1040 Line 12 minus Line 13 equals Line 14`,
      requireAmount(bag, `mi_1040.${MI_1040_FIELDS.totalIncome}`, vector.label) - requireAmount(bag, `mi_1040.${MI_1040_FIELDS.subtractions}`, vector.label),
      requireAmount(bag, `mi_1040.${MI_1040_FIELDS.incomeSubjectToTax}`, vector.label),
    );
    assertCents(
      `${vector.label} mi_1040 Line 14 minus Line 15 equals Line 16`,
      requireAmount(bag, `mi_1040.${MI_1040_FIELDS.incomeSubjectToTax}`, vector.label) - requireAmount(bag, `mi_1040.${MI_1040_FIELDS.exemptionAllowance}`, vector.label),
      requireAmount(bag, `mi_1040.${MI_1040_FIELDS.taxableIncome}`, vector.label),
    );
  }
  if (plan.specs.some((spec) => spec.key === "dc_d40b")) {
    assertCents(
      `${vector.label} dc_d40b Line 1 DC withholding`,
      requireAmount(bag, `dc_d40b.${DC_D40B_FIELDS.withholding}`, vector.label),
      whole(s.withholdingCents) + whole(s.localWithholdingCents ?? 0),
    );
    assertCents(
      `${vector.label} dc_d40b Line 3 refund request`,
      requireAmount(bag, `dc_d40b.${DC_D40B_FIELDS.refundRequest}`, vector.label),
      refund,
    );
  }
}

