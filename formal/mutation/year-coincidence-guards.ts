import { EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { type ReturnTaxParams, taxParamsFor } from "../../src/tax/core/params.ts";
import type { FilingStatus } from "../../src/tax/core/schemas-primitives.ts";
import { TAX_YEARS } from "../../src/tax/core/tax-year.ts";
import { EQUIVALENT_MUTANT_ENTRIES, type EquivalenceEntry } from "./equivalent-mutants.ts";

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

export function allShippedTaxParams(): ReturnTaxParams[] {
  const out: ReturnTaxParams[] = [];
  for (const year of TAX_YEARS) {
    for (const status of FILING_STATUSES) {
      out.push(taxParamsFor(year, status, false));
    }
    out.push(taxParamsFor(year, "mfj", true));
  }
  return out;
}

type CoincidenceGuard = (paramsList: readonly ReturnTaxParams[], eicParams: typeof EIC_YEAR_PARAMS) => string | null;

function describeParams(p: ReturnTaxParams): string {
  return `${p.taxYear}/${p.isQualifyingSurvivingSpouse ? "qss" : p.filingStatus}`;
}

function checkOrdinaryBracketsDefined(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    if (p.federal.ordinaryBrackets.length < 7 || p.federal.ordinaryBrackets[3]?.upToCents === undefined) {
      return `${describeParams(p)} ordinaryBrackets[3] is undefined (length ${p.federal.ordinaryBrackets.length})`;
    }
  }
  return null;
}

function checkTopBracketStartDefined(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    if (p.federal.ordinaryBrackets.length < 2 || p.federal.ordinaryBrackets.at(-2)?.upToCents === undefined) {
      return `${describeParams(p)} ordinaryBrackets.at(-2) is undefined (length ${p.federal.ordinaryBrackets.length})`;
    }
  }
  return null;
}

function checkForm5329CapNotOneCent(
  field: "domesticAbuseCapCents" | "emergencyPersonalExpenseCapCents" | "longTermCareAnnualCapCents",
): CoincidenceGuard {
  return (paramsList) => {
    for (const p of paramsList) {
      const value = p.federal.form5329[field];
      if (value === 1) {
        return `${describeParams(p)} form5329.${field} === 1 (breaks 0->1 equivalence)`;
      }
    }
    return null;
  };
}

function checkRmdRatesEqual(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    const { rmdReducedRateNum, rmdStandardRateNum } = p.federal.form5329;
    if (rmdReducedRateNum !== rmdStandardRateNum) {
      return `${describeParams(p)} rmdReducedRateNum (${rmdReducedRateNum}n) !== rmdStandardRateNum (${rmdStandardRateNum}n)`;
    }
  }
  return null;
}

function checkObbbCapsOkImpliesMaxZero(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    const cfg = p.federal.obbbDeductions?.[p.filingStatus];
    if (!cfg) continue;
    for (const [name, cap] of [
      ["tips", cfg.tips],
      ["overtime", cfg.overtime],
      ["auto", cfg.auto],
    ] as const) {
      if (!cap.ok && cap.max !== 0) {
        return `${describeParams(p)} obbbDeductions.${name} has ok=false with max=${cap.max}`;
      }
    }
  }
  return null;
}

function checkObbbCapMaxNotOneCent(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    const cfg = p.federal.obbbDeductions?.[p.filingStatus];
    if (!cfg) continue;
    for (const [name, cap] of [
      ["tips", cfg.tips],
      ["overtime", cfg.overtime],
      ["auto", cfg.auto],
    ] as const) {
      if (cap.max === 1) {
        return `${describeParams(p)} obbbDeductions.${name}.max === 1 (breaks 0->1 equivalence)`;
      }
    }
  }
  return null;
}

function checkObbbCharityCapNotOneCent(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    const cfg = p.federal.obbbDeductions?.[p.filingStatus];
    if (cfg && cfg.charityCap === 1) {
      return `${describeParams(p)} obbbDeductions.charityCap === 1 (breaks 0->1 equivalence)`;
    }
  }
  return null;
}

function checkForm461ThresholdDivisibleByFour(paramsList: readonly ReturnTaxParams[]): string | null {
  for (const p of paramsList) {
    const threshold = p.federal.excessBusinessLossThresholdCents;
    if (threshold % 4 !== 0) {
      return `${describeParams(p)} excessBusinessLossThresholdCents (${threshold}) is not divisible by 4`;
    }
  }
  return null;
}

function scanEicTableCoincidences(
  eicParams: typeof EIC_YEAR_PARAMS,
  kind: "phaseout-midpoint" | "phasein-midpoint" | "earned-gt" | "band-4901" | "band-4899" | "band-gt" | "net-positive",
): string | null {
  const math = makeLineMath("wholeDollar");
  let phaseoutMidpointDiffs = 0;
  for (const year of TAX_YEARS) {
    const yp = eicParams[year];
    for (let tier = 0; tier < 4; tier += 1) {
      const creditBps = BigInt(yp.creditRateBps[tier] ?? 0);
      const phaseoutBps = BigInt(yp.phaseoutRateBps[tier] ?? 0);
      const earnedIncomeAmount = yp.earnedIncomeAmountCents[tier] ?? 0;
      const maxCredit = yp.maxCreditCents[tier] ?? 0;
      const maxScaled = year >= 2024 ? BigInt(maxCredit) * 10_000n : BigInt(earnedIncomeAmount) * creditBps;
      for (const joint of [false, true]) {
        const phaseoutStart = (joint ? yp.phaseoutStartJointCents[tier] : yp.phaseoutStartOtherCents[tier]) ?? 0;
        const completed = (joint ? yp.completedPhaseoutJointCents[tier] : yp.completedPhaseoutOtherCents[tier]) ?? 0;
        const label = `${year}/tier${tier}/${joint ? "joint" : "other"}`;
        for (let lower = 0; lower < completed; lower += 5_000) {
          const origCond = lower >= earnedIncomeAmount || BigInt(lower + 4_900) * creditBps >= maxScaled;
          if (kind === "earned-gt") {
            const mutCond = lower > earnedIncomeAmount || BigInt(lower + 4_900) * creditBps >= maxScaled;
            if (origCond !== mutCond) return `${label} band ${lower}: >= vs > earnedIncomeAmount disagrees`;
          } else if (kind === "band-4901") {
            const mutCond = lower >= earnedIncomeAmount || BigInt(lower + 4_901) * creditBps >= maxScaled;
            if (origCond !== mutCond) return `${label} band ${lower}: 4_900 vs 4_901 disagrees`;
          } else if (kind === "band-4899") {
            const mutCond = lower >= earnedIncomeAmount || BigInt(lower + 4_899) * creditBps >= maxScaled;
            if (origCond !== mutCond) return `${label} band ${lower}: 4_900 vs 4_899 disagrees`;
          } else if (kind === "band-gt") {
            const mutCond = lower >= earnedIncomeAmount || BigInt(lower + 4_900) * creditBps > maxScaled;
            if (origCond !== mutCond) return `${label} band ${lower}: >= vs > maxScaled disagrees`;
          } else if (kind === "phasein-midpoint") {
            if (!origCond) {
              const a = math.roundRational(BigInt(lower + 2_500) * creditBps, 10_000n);
              const b = math.roundRational(BigInt(lower + 2_501) * creditBps, 10_000n);
              if (a !== b) return `${label} band ${lower}: phase-in midpoint 2500 vs 2501 differs (${a} vs ${b})`;
            }
          } else if (kind === "phaseout-midpoint") {
            if (phaseoutStart <= lower) {
              const mOrig = Math.min(lower + 2_500, (lower + completed) / 2);
              const mMut = Math.min(lower + 2_501, (lower + completed) / 2);
              const a = math.roundRational(maxScaled - BigInt(mOrig - phaseoutStart) * phaseoutBps, 10_000n);
              const b = math.roundRational(maxScaled - BigInt(mMut - phaseoutStart) * phaseoutBps, 10_000n);
              if (a !== b) phaseoutMidpointDiffs += 1;
            }
          } else if (kind === "net-positive") {
            const phaseIn = origCond ? maxScaled : BigInt(lower + 2_500) * creditBps;
            const phaseOut =
              phaseoutStart > lower ? 0n : BigInt(Math.min(lower + 2_500, (lower + completed) / 2) - phaseoutStart) * phaseoutBps;
            if (phaseIn - phaseOut <= 0n || maxScaled - phaseOut <= 0n) {
              return `${label} band ${lower}: netScaled <= 0n below completedPhaseoutCents`;
            }
          }
        }
      }
    }
  }
  if (kind === "phaseout-midpoint" && phaseoutMidpointDiffs > 57) {
    return `EIC phaseout-midpoint 2500 vs 2501 boundary-crossing bands increased to ${phaseoutMidpointDiffs} (baseline 57)`;
  }
  return null;
}

export const YEAR_COINCIDENCE_GUARDS: Readonly<Record<string, CoincidenceGuard>> = {
  "src/tax/brackets.ts|calculateScheduleDTaxWorksheet|const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;|0->1#1":
    (p) => checkOrdinaryBracketsDefined(p),
  "src/tax/brackets.ts|calculateScheduleDTaxWorksheet|const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;|params.federal.ordinaryBrackets[3]?.upToCents ?? 0->params.federal.ordinaryBrackets[3]?.upToCents#1":
    (p) => checkOrdinaryBracketsDefined(p),
  "src/tax/schedule-a.ts|limitItemizedDeductions|const topBracketStartCents = brackets.at(-2)?.upToCents ?? 0;|0->1#1": (p) =>
    checkTopBracketStartDefined(p),
  "src/tax/schedule-a.ts|limitItemizedDeductions|const topBracketStartCents = brackets.at(-2)?.upToCents ?? 0;|brackets.at(-2)?.upToCents ?? 0->brackets.at(-2)?.upToCents#1":
    (p) => checkTopBracketStartDefined(p),
  "src/tax/core/eic.ts|calculateTableEic|const effectiveMidpoint = Math.min(lower + 2_500, (lower + completedPhaseoutCents) / 2);|2_500->2501#1":
    (_p, eic) => scanEicTableCoincidences(eic, "phaseout-midpoint"),
  "src/tax/core/eic.ts|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|>=->>#1":
    (_p, eic) => scanEicTableCoincidences(eic, "earned-gt"),
  "src/tax/core/eic.ts|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|4_900->4901#1":
    (_p, eic) => scanEicTableCoincidences(eic, "band-4901"),
  "src/tax/core/eic.ts|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|>=->>#2":
    (_p, eic) => scanEicTableCoincidences(eic, "band-gt"),
  "src/tax/core/eic.ts|calculateTableEic|: BigInt(eiLower + 2_500) * creditBps;|2_500->2501#1": (_p, eic) =>
    scanEicTableCoincidences(eic, "phasein-midpoint"),
  "src/tax/core/eic.ts|calculateTableEic|creditCents: netScaled <= 0n ? 0 : math.roundRational(netScaled, 10_000n),|0->1#1": (_p, eic) =>
    scanEicTableCoincidences(eic, "net-positive"),
  "src/tax/core/eic.ts|calculateTableEic|roundedEarned >= earnedIncomeAmountCents || BigInt(eiLower + 4_900) * creditBps >= maxScaled|4_900->4899#1":
    (_p, eic) => scanEicTableCoincidences(eic, "band-4899"),
  "src/tax/form-5329-part1.ts|evaluateOwnerPartOne|if (yearParams.domesticAbuseCapCents > 0) {|0->1#1":
    checkForm5329CapNotOneCent("domesticAbuseCapCents"),
  "src/tax/form-5329-part1.ts|evaluateOwnerPartOne|if (yearParams.domesticAbuseCapCents <= 0) {|0->1#1":
    checkForm5329CapNotOneCent("domesticAbuseCapCents"),
  "src/tax/form-5329-part1.ts|evaluateOwnerPartOne|if (yearParams.emergencyPersonalExpenseCapCents <= 0) {|0->1#1":
    checkForm5329CapNotOneCent("emergencyPersonalExpenseCapCents"),
  "src/tax/form-5329-part1.ts|evaluateOwnerPartOne|if (yearParams.longTermCareAnnualCapCents <= 0) {|0->1#1":
    checkForm5329CapNotOneCent("longTermCareAnnualCapCents"),
  "src/tax/form-5329-part9.ts|evaluateOwnerPartNine|const rateNum = useReduced ? yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum;|yearParams.rmdReducedRateNum : yearParams.rmdStandardRateNum->yearParams.rmdStandardRateNum : yearParams.rmdReducedRateNum#1":
    (p) => checkRmdRatesEqual(p),
  "src/tax/obbb-deductions.ts|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|||->&&#1": (p) =>
    checkObbbCapsOkImpliesMaxZero(p),
  "src/tax/obbb-deductions.ts|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|||->&&#2": (p) =>
    checkObbbCapsOkImpliesMaxZero(p),
  "src/tax/obbb-deductions.ts|applyStepPhaseout|if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;|0->1#2": (p) =>
    checkObbbCapMaxNotOneCent(p),
  "src/tax/obbb-deductions.ts|calculateObbbDeductions|if (deductionUsed === \"standard\" && cfg.charityCap > 0) {|0->1#1": (p) =>
    checkObbbCharityCapNotOneCent(p),
  "src/tax/form-461.ts|calculateForm461|? Math.floor(params.federal.excessBusinessLossThresholdCents / 2)|Math.floor(->Math.ceil(#1": (p) =>
    checkForm461ThresholdDivisibleByFour(p),
  "src/tax/form-461.ts|calculateForm461|const oneLineLossCutoffCents = Math.floor(singleThresholdCents / 2);|Math.floor(->Math.ceil(#1": (p) =>
    checkForm461ThresholdDivisibleByFour(p),
};

export function checkYearTableCoincidences(
  paramsList: readonly ReturnTaxParams[] = allShippedTaxParams(),
  entries: Readonly<Record<string, EquivalenceEntry>> = EQUIVALENT_MUTANT_ENTRIES,
  eicParams: typeof EIC_YEAR_PARAMS = EIC_YEAR_PARAMS,
): string[] {
  const errors: string[] = [];
  const yearKeys = Object.entries(entries)
    .filter(([, entry]) => entry.category === "year-table-coincidence")
    .map(([key]) => key);
  for (const key of yearKeys) {
    const guard = YEAR_COINCIDENCE_GUARDS[key];
    if (!guard) {
      errors.push(`MISSING GUARD for year-table-coincidence equivalence: ${key}`);
      continue;
    }
    const failure = guard(paramsList, eicParams);
    if (failure !== null) {
      errors.push(`BROKEN year-table-coincidence (${failure}) — remove equivalence: ${key}`);
    }
  }
  for (const guardKey of Object.keys(YEAR_COINCIDENCE_GUARDS)) {
    const entry = entries[guardKey];
    if (!entry || entry.category !== "year-table-coincidence") {
      errors.push(`STALE year-coincidence guard (not declared as year-table-coincidence): ${guardKey}`);
    }
  }
  return errors;
}
