import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleCBusinessSchema, ScheduleEPropertyInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { applyScheduleEDepreciation, eicScheduleEForActivities } from "../../src/tax/form-8582-depreciation.ts";
import { calculatePublicSafety402l, evaluateClergyTax } from "../../src/tax/occupation-rules.ts";
import {
  evaluateRentalSafeHarbors,
  evaluateSmallLandlordSafeHarbor,
  isShortTermRentalActivity,
  isShortTermRentalNonPassive,
} from "../../src/tax/rental-safe-harbors.ts";
import { calculateSection195StartupCosts, resolveScheduleCBusinessForYear, summarizeScheduleCBreaks } from "../../src/tax/schedule-c-breaks.ts";
import { evaluateScheduleCSafeHarbors } from "../../src/tax/schedule-c-safe-harbors.ts";
import {
  appliedPtcCoordination,
  buildSeEarningsSnapshot,
  calculateSeHealthInsuranceDeduction,
  calculateSeRetirementDeduction,
  form7206DeductionCents,
  seHealthMedicalExpenseReductionCents,
} from "../../src/tax/se-benefits.ts";
import { run as seIncomeByOwner } from "./self_employment_sync.js";

function parseAllUsdCents(message) {
  return [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, d, c]) => Number(`${d.replaceAll(",", "")}${c}`));
}

function evalOccupationRules(c) {
  const math = makeLineMath(c.mode);
  if (c.kind === "402l") {
    const forms = c.forms.map((f) => ({
      id: f.id,
      payer: "Pension",
      owner: f.owner,
      box1GrossDistributionCents: f.base,
      box7DistributionCode: f.code ?? "7",
      iraSepSimple: f.ira ?? false,
      isRothConversion: f.conversion ?? false,
      retiredPublicSafetyOfficer: f.retired,
      ...(f.premiums !== null && f.premiums !== undefined ? { publicSafetyHealthInsurancePremiumsCents: f.premiums } : {}),
    }));
    const ev = calculatePublicSafety402l(forms, c.includesSpouseWages, math, (form) => form.box1GrossDistributionCents);
    const centsIn = (code) => {
      const message = ev.warnings.find((w) => w.code === code)?.message;
      return message ? (parseAllUsdCents(message)[0] ?? -1) : -1;
    };
    return {
      result: ev.result ?? null,
      warningCents: centsIn("IRC_402L_PUBLIC_SAFETY_EXCLUDED"),
      ineligibleCents: centsIn("IRC_402L_IRA_NOT_ELIGIBLE"),
    };
  }
  const ev = evaluateClergyTax(c.input ?? undefined, c.includesSpouseWages, math);
  if (!ev) return { result: null, warningCode: null, warningCents: -1 };
  const w = ev.warnings[0];
  return {
    result: ev.result,
    warningCode: w?.code ?? null,
    warningCents: w?.code === "CLERGY_HOUSING_ALLOWANCE_SE_INCLUDED" ? (parseAllUsdCents(w.message)[0] ?? -1) : -1,
  };
}

function normalizeRentalWarning(w) {
  if (w.code === "SCHEDULE_E_SMALL_LANDLORD_INELIGIBLE") {
    const label = /ineligible for (.+?): building basis/.exec(w.message)?.[1] ?? "";
    return { code: w.code, label };
  }
  if (w.code === "SCHEDULE_E_SMALL_LANDLORD_CAP_EXCEEDED") {
    const label = /did not apply to (.+?): total annual/.exec(w.message)?.[1] ?? "";
    const [firstCents, secondCents] = parseAllUsdCents(w.message);
    return { code: w.code, label, firstCents, secondCents };
  }
  if (w.code === "SCHEDULE_E_SMALL_LANDLORD_ELECTION_STATEMENT") {
    const label = /applied to (.+?) \(\$[\d,]+\.\d\d expensed/.exec(w.message)?.[1] ?? "";
    const [firstCents, secondCents] = parseAllUsdCents(w.message);
    return { code: w.code, label, firstCents, secondCents };
  }
  if (w.code === "SCHEDULE_E_STR_MATERIAL_PARTICIPATION_REQUIRED") {
    const m = /^(.+?) has an average guest stay of (\d+) days/.exec(w.message);
    return { code: w.code, label: m?.[1] ?? "", days: Number(m?.[2] ?? 0) };
  }
  return { code: w.code };
}

function toScheduleEProp(p) {
  return { ...ScheduleEPropertyInputSchema.parse({}), ...p };
}

function evalRentalSafeHarbors(c) {
  if (c.kind === "str") {
    const act = {
      activityKind: c.activityKind,
      materialParticipation: c.materialParticipation,
      ...(c.averageGuestStayDays !== null && c.averageGuestStayDays !== undefined ? { averageGuestStayDays: c.averageGuestStayDays } : {}),
    };
    return { isStr: isShortTermRentalActivity(act), nonPassive: isShortTermRentalNonPassive(act) };
  }
  const math = makeLineMath(c.mode);
  if (c.kind === "smallLandlord") {
    const prop = toScheduleEProp(c.prop);
    const res = evaluateSmallLandlordSafeHarbor(prop, math);
    return { ...res, warnings: res.warnings.map(normalizeRentalWarning) };
  }
  const props = c.properties ? c.properties.map(toScheduleEProp) : undefined;
  return { warnings: evaluateRentalSafeHarbors(props, math).map(normalizeRentalWarning) };
}

function normalizeDepWarning(w) {
  const cents = parseAllUsdCents(w.message)[0] ?? -1;
  const oobProp = /out-of-bounds activityIndex (\d+) \((\d+) Schedule E properties\)/.exec(w.message);
  if (oobProp) return { kind: "oob_prop", cents, index: Number(oobProp[1]), count: Number(oobProp[2]) };
  const oobPass = /out-of-bounds passive activityIndex (\d+) \((\d+) passive activities\)/.exec(w.message);
  if (oobPass) return { kind: "oob_passive", cents, index: Number(oobPass[1]), count: Number(oobPass[2]) };
  if (w.message.includes("every Schedule E property is a royalty property")) return { kind: "all_royalty", cents };
  if (w.message.includes("preferring an eligible property without depreciation")) return { kind: "multi_unlinked", cents };
  return { kind: "other", cents };
}

function evalForm8582Dep(c) {
  if (c.kind === "apply") {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      ...(c.props !== null && c.props !== undefined
        ? { scheduleEProperties: c.props.map((p) => ScheduleEPropertyInputSchema.parse(p)) }
        : {}),
      ...(c.passiveActivities !== null && c.passiveActivities !== undefined
        ? { passiveActivities: c.passiveActivities.map((a, i) => ({ name: `Act ${i}`, activityKind: "rental", currentIncomeOrLossCents: a.currentIncomeOrLossCents })) }
        : {}),
    });
    const res = applyScheduleEDepreciation(input, c.form4562 ?? undefined, c.miscRentsCents);
    return {
      propDepreciations: res.passiveInput.scheduleEProperties ? res.passiveInput.scheduleEProperties.map((p) => p.depreciationCents) : null,
      passiveIncomes: res.passiveInput.passiveActivities ? res.passiveInput.passiveActivities.map((a) => a.currentIncomeOrLossCents) : null,
      additionalRentalCents: res.additionalRentalCents,
      warnings: res.warnings.map(normalizeDepWarning),
    };
  }
  const activities = c.activities.map((a) => ({ activity: a }));
  return { eicCents: eicScheduleEForActivities(activities, c.results, c.isRePro, c.eicBaseCents) };
}

function evalSeBenefits(c) {
  if (c.kind === "snapshot") {
    const snap =
      c.overrideBusinesses !== undefined
        ? buildSeEarningsSnapshot(c.profits, c.se, c.includesSpouseWages, c.overrideBusinesses)
        : buildSeEarningsSnapshot(c.profits, c.se, c.includesSpouseWages);
    return {
      primaryProfitCents: snap.primary.profitCents,
      spouseProfitCents: snap.spouse.profitCents,
      primaryBizCount: snap.primary.businesses?.length ?? 0,
      spouseBizCount: snap.spouse.businesses?.length ?? 0,
      spouseOtherScheduleCProfitCents: snap.spouse.otherScheduleCProfitCents ?? 0,
      spousePositiveProfitCents: snap.spouse.positiveProfitCents ?? 0,
      totalProfitCents: snap.totalProfitCents,
      totalDeductibleHalfSeTaxCents: snap.totalDeductibleHalfSeTaxCents,
    };
  }
  if (c.kind === "ptcHelpers") {
    const h = c.health ?? undefined;
    return {
      appliedStatus: appliedPtcCoordination(h)?.status ?? null,
      form7206Cents: form7206DeductionCents(h),
      medReductionCents: seHealthMedicalExpenseReductionCents(h),
    };
  }
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year, c.status);
  const snap = buildSeEarningsSnapshot(
    { primarySeProfitCents: c.primaryProfit, spouseSeProfitCents: c.spouseProfit ?? 0, scheduleCBusinessProfits: c.businesses },
    { primaryDeductibleHalfSeTaxCents: c.primaryHalfSe, spouseDeductibleHalfSeTaxCents: c.spouseHalfSe ?? 0 },
    params.includesSpouseWages,
  );
  if (c.kind === "retirement") {
    const input = TaxReturnInputSchema.parse({
      taxYear: c.year,
      filingStatus: c.status,
      scheduleCOwner: c.scheduleCOwner,
      ...(c.primaryAge !== undefined ? { primaryAge: c.primaryAge } : {}),
      ...(c.spouseAge !== undefined ? { spouseAge: c.spouseAge } : {}),
      ...(c.w2s
        ? {
            w2s: c.w2s.map((w, i) => ({
              id: `w2-${i}`,
              employer: "Emp",
              owner: w.owner,
              box1WagesCents: 10_000_000,
              box2FedWithheldCents: 0,
              box12: [{ code: w.code, amountCents: w.amount }],
            })),
          }
        : {}),
      ...(c.plan ? { seRetirement: c.plan } : {}),
    });
    return { result: calculateSeRetirementDeduction(input, params, snap, math) ?? null };
  }
  const input = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    scheduleCOwner: c.scheduleCOwner,
    ...(c.primaryAge !== undefined ? { primaryAge: c.primaryAge } : {}),
    ...(c.spouseAge !== undefined ? { spouseAge: c.spouseAge } : {}),
    ...(c.health ? { seHealthInsurance: c.health } : {}),
  });
  return { result: calculateSeHealthInsuranceDeduction(input, params, snap, c.seRetirement, math) ?? null };
}

function normalizeSchCWarning(w) {
  const amounts = parseAllUsdCents(w.message);
  if (w.code === "SCHEDULE_C_TRAVEL_DISALLOWED" || w.code === "SCHEDULE_C_WORK_CLOTHES_EVERYDAY_WEAR") {
    return { code: w.code, cents: amounts[0] ?? -1 };
  }
  if (w.code === "SCHEDULE_C_DE_MINIMIS_ELECTION_STATEMENT" || w.code === "SCHEDULE_C_DE_MINIMIS_OVER_THRESHOLD") {
    return { code: w.code, cents: amounts[0] ?? -1, cap: amounts[1] ?? -1 };
  }
  if (w.code === "AUGUSTA_RULE_SCHEDULE_C_SELF_RENTAL") {
    const days = Number(/for (\d+) days\)/.exec(w.message)?.[1] ?? 0);
    return { code: w.code, cents: amounts[0] ?? -1, days };
  }
  if (w.code === "AUGUSTA_RULE_DOCUMENTATION_MISSING") {
    return {
      code: w.code,
      cents: amounts[0] ?? -1,
      missingFmv: w.message.includes("documented fair-market rental rate"),
      missingMeetings: w.message.includes("bona fide business meeting records"),
    };
  }
  if (w.code === "IRC_263AH_CREATIVE_COSTS_EXPENSED" || w.code === "SECTION_195_AMORTIZATION_FORM_4562") {
    return { code: w.code, cents: amounts[0] ?? -1 };
  }
  if (w.code === "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE") {
    const name = /^(.+?): carAndTruckCents/.exec(w.message)?.[1] ?? "";
    return { code: w.code, name, cents: amounts[0] ?? -1 };
  }
  if (w.code === "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL") {
    const m = /^(.+?): July-December business miles \((\d+)\) exceed total business miles \((\d+)\)/.exec(w.message);
    return { code: w.code, name: m?.[1] ?? "", second: Number(m?.[2] ?? 0), total: Number(m?.[3] ?? 0) };
  }
  return { code: w.code };
}

function evalScheduleCSafeHarbors(c) {
  const math = makeLineMath(c.mode);
  const biz = {
    ...ScheduleCBusinessSchema.parse({ owner: "primary" }),
    ...c.business,
  };
  const props = c.scheduleEProperties ? c.scheduleEProperties.map((p) => ScheduleEPropertyInputSchema.parse(p)) : undefined;
  const ev = evaluateScheduleCSafeHarbors(biz, props, math);
  return { ...ev, warnings: ev.warnings.map(normalizeSchCWarning) };
}

function evalScheduleCBreaks(c) {
  const math = makeLineMath(c.mode);
  if (c.kind === "startupDirect") {
    return { startup: calculateSection195StartupCosts(c.startup ?? undefined, c.year, math) ?? null };
  }
  if (c.kind === "resolveDirect") {
    const biz = ScheduleCBusinessSchema.parse(c.business);
    if (c.omitCreative) delete biz.creativeExpenses263AhCents;
    const row = resolveScheduleCBusinessForYear(biz, c.year, math);
    return {
      row: {
        businessIndex: row.businessIndex,
        businessName: row.businessName,
        creativeExpenses263AhCents: row.creativeExpenses263AhCents,
        netProfitCents: row.amounts.netProfitCents,
      },
    };
  }
  const businesses = c.businesses.map((b) => ScheduleCBusinessSchema.parse(b));
  const summary = summarizeScheduleCBreaks(businesses, c.year, math);
  if (!summary) return { summary: null };
  return {
    summary: {
      businesses: summary.businesses.map((row) => {
        const { amounts, safeHarbors, ...rest } = row;
        return {
          ...rest,
          hasSafeHarbors: safeHarbors !== undefined,
          netProfitCents: amounts.netProfitCents,
          totalExpensesCents: amounts.totalExpensesCents,
        };
      }),
      totalMileageDeductionCents: summary.totalMileageDeductionCents,
      totalMealsDeductionCents: summary.totalMealsDeductionCents,
      totalCreativeExpenses263AhCents: summary.totalCreativeExpenses263AhCents,
      totalStartupImmediateCents: summary.totalStartupImmediateCents,
      totalStartupAmortizationCents: summary.totalStartupAmortizationCents,
      totalStartupDeductionCents: summary.totalStartupDeductionCents,
      totalBusinessTravelDeductionCents: summary.totalBusinessTravelDeductionCents,
      totalDeMinimisDeductionCents: summary.totalDeMinimisDeductionCents,
      totalPhoneInternetDeductionCents: summary.totalPhoneInternetDeductionCents,
      totalWorkClothesDeductionCents: summary.totalWorkClothesDeductionCents,
      totalAugustaRuleDeductionCents: summary.totalAugustaRuleDeductionCents,
      warnings: summary.warnings.map(normalizeSchCWarning),
    },
  };
}

const EVALUATORS = {
  occupationRules: evalOccupationRules,
  rentalSafeHarbors: evalRentalSafeHarbors,
  form8582DepreciationFull: evalForm8582Dep,
  seBenefits: evalSeBenefits,
  scheduleCSafeHarbors: evalScheduleCSafeHarbors,
  scheduleCBreaks: evalScheduleCBreaks,
  seIncomeByOwner,
};

export function runBusinessDeductionsSync(extraForms) {
  return Object.fromEntries(Object.entries(EVALUATORS).map(([key, evaluate]) => [key, (extraForms[key] ?? []).map(evaluate)]));
}
