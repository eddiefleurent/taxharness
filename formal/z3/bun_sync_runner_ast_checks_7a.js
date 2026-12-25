import {
  catchUpLimitForAge,
  evaluateElectiveDeferrals,
  ownerW2ElectiveDeferralsCents,
} from "../../src/tax/core/elective-deferrals.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function electiveDeferralsChecks() {
  const math = makeLineMath("cents");
  const wdMath = makeLineMath("wholeDollar");
  const p25s = taxParamsFor(2025, "single");
  const p25mfj = taxParamsFor(2025, "mfj");
  const p26s = taxParamsFor(2026, "single");

  assertEq(catchUpLimitForAge(undefined, 750_000, 1_125_000), 0, "catchUp undefined");
  assertEq(catchUpLimitForAge(49, 750_000, 1_125_000), 0, "catchUp 49");
  assertEq(catchUpLimitForAge(50, 750_000, 1_125_000), 750_000, "catchUp 50");
  assertEq(catchUpLimitForAge(59, 750_000, 1_125_000), 750_000, "catchUp 59");
  assertEq(catchUpLimitForAge(60, 750_000, 1_125_000), 1_125_000, "catchUp 60");
  assertEq(catchUpLimitForAge(63, 750_000, 1_125_000), 1_125_000, "catchUp 63");
  assertEq(catchUpLimitForAge(64, 750_000, 1_125_000), 750_000, "catchUp 64");
  assertEq(catchUpLimitForAge(61, 750_000, 0), 750_000, "catchUp 61 zero super");
  assertEq(catchUpLimitForAge(61, 750_000, 1), 1, "catchUp 61 super=1");

  const w2 = (owner, employer, box12, extra = {}) => ({
    id: `${owner}-${employer}`,
    owner,
    employer,
    box1WagesCents: 10_000_000,
    box2FedWithheldCents: 0,
    ...(box12 !== undefined && { box12 }),
    ...extra,
  });

  assertEq(
    ownerW2ElectiveDeferralsCents(
      [
        w2("primary", "NoBox12", undefined),
        w2("primary", "A", [{ code: "D", amountCents: 100_000 }, { code: "H", amountCents: 50_000 }, { code: "DD", amountCents: 99_000 }]),
        w2("spouse", "B", [{ code: "D", amountCents: 200_000 }]),
      ],
      "primary",
    ),
    150_000,
    "ownerW2ElectiveDeferralsCents primary with undef box12",
  );

  const noneEv = evaluateElectiveDeferrals(
    { w2s: [w2("primary", "NoBox", undefined), w2("primary", "A", [{ code: "D", amountCents: 0 }])] },
    p25s,
  );
  assertEq(noneEv.result, undefined, "elective none returns undefined");

  const oneCent = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 1 }])] },
    p25s,
    math,
  );
  assertEq(oneCent.result?.totalDeferralsCents, 1, "elective 1c deferral");
  assertEq(oneCent.result?.primary?.excessCents, 0, "elective 1c no excess");
  assertEq(oneCent.result?.primary?.taxableExcessAddBackCents, 0, "elective 1c no addback");
  assertEq(oneCent.result?.primary?.suppressedAddBackCents, 0, "elective 1c no suppressed");
  assertEq(oneCent.result?.primary?.ownerUncertainSuppressed, false, "elective 1c not uncertain");
  assertEq(oneCent.result?.primary?.ageUnconfirmedSuppressed, false, "elective 1c not age suppressed");
  assertEq(oneCent.warnings.length, 0, "elective 1c no warnings");

  const atBaseNoAge = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_350_000 }])] },
    p25s,
    math,
  );
  assertEq(atBaseNoAge.result?.primary?.ageUnconfirmedSuppressed, false, "elective at base limit no age warning");
  assertEq(atBaseNoAge.warnings.length, 0, "elective at base limit 0 warnings");

  const atSimpleBaseNoAge = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "S", amountCents: 1_650_000 }])] },
    p25s,
    math,
  );
  assertEq(atSimpleBaseNoAge.result?.primary?.ageUnconfirmedSuppressed, false, "elective at simple base no age warning");
  assertEq(atSimpleBaseNoAge.warnings.length, 0, "elective at simple base 0 warnings");

  const ageBandAtMax = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "D", amountCents: 3_475_000 }])] },
    p25s,
    math,
  );
  assertEq(ageBandAtMax.result?.primary?.ageUnconfirmedSuppressed, true, "elective at max possible combined suppressed");
  assertEq(ageBandAtMax.result?.primary?.suppressedAddBackCents, 1_125_000, "elective at max suppressed addback");

  const ageBandSimpleAtMax = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "S", amountCents: 2_175_000 }])] },
    p25s,
    math,
  );
  assertEq(ageBandSimpleAtMax.result?.primary?.ageUnconfirmedSuppressed, true, "elective at max possible simple suppressed");
  assertEq(ageBandSimpleAtMax.warnings[0]?.message.includes("SIMPLE"), true, "elective simple-only message");

  const ageBandCombined = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "Zero", undefined), w2("primary", "A", [{ code: "D", amountCents: 2_500_050 }])] },
    p25s,
    wdMath,
  );
  assertEq(ageBandCombined.result?.primary?.ageUnconfirmedSuppressed, true, "elective age missing in band");
  assertEq(ageBandCombined.result?.primary?.suppressedAddBackCents, 150_100, "elective age missing suppressed addback wd");
  assertEq(ageBandCombined.warnings[0]?.target?.index, 1, "elective firstIndex picks contributing index 1");

  const ageOverSimple = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "S", amountCents: 2_300_000 }])] },
    p25s,
    math,
  );
  assertEq(ageOverSimple.result?.primary?.ageUnconfirmedSuppressed, false, "elective simple over ceiling not suppressed");
  assertEq(ageOverSimple.result?.primary?.simpleExcessCents, 125_000, "elective simple over max ceiling excess");
  assertEq(ageOverSimple.warnings.some((w) => w.code === "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED" && w.message.includes("SIMPLE")), true, "elective simple over ceiling warning");

  const ageOverCombined = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "D", amountCents: 3_600_000 }])] },
    p25s,
    math,
  );
  assertEq(ageOverCombined.result?.primary?.excessCents, 125_000, "elective combined over max ceiling");
  assertEq(ageOverCombined.warnings.some((w) => w.code === "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED" && !w.message.includes("SIMPLE")), true, "elective combined over ceiling warning");

  const ageOverBoth = evaluateElectiveDeferrals(
    { primaryAge: undefined, w2s: [w2("primary", "A", [{ code: "S", amountCents: 2_200_000 }]), w2("primary", "B", [{ code: "D", amountCents: 1_400_000 }])] },
    p25s,
    math,
  );
  assertEq(ageOverBoth.warnings.some((w) => w.code === "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED" && !w.message.includes("SIMPLE")), true, "elective over both uses combined wording");

  const singleEmp401k = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_400_000 }])] },
    p25s,
    math,
  );
  assertEq(singleEmp401k.warnings.length, 1, "elective single emp 401k 1 warning");
  assertEq(singleEmp401k.warnings[0]?.code, "EXCESS_402G_SINGLE_EMPLOYER", "elective single emp code");
  assertEq(singleEmp401k.warnings[0]?.message.includes("403(b)"), false, "elective 401k no 403b note");
  assertEq(singleEmp401k.warnings[0]?.message.includes("SEP or SIMPLE"), false, "elective 401k no sep/simple note");
  assertEq(singleEmp401k.warnings[0]?.message.includes("April 15, 2026"), true, "elective excess deadline 2026");

  const sepNote = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "F", amountCents: 2_400_000 }])] },
    p25s,
    math,
  );
  assertEq(sepNote.warnings[0]?.message.includes("SEP or SIMPLE"), true, "elective code F sets hasSepOrSimple");

  const bb403bNote = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "BB", amountCents: 2_400_000 }])] },
    p25s,
    math,
  );
  assertEq(bb403bNote.warnings[0]?.message.includes("403(b)"), true, "elective code BB sets has403b");
  assertEq(bb403bNote.warnings[0]?.message.includes("SEP or SIMPLE"), false, "elective code BB not sep/simple");

  const simpleTie = evaluateElectiveDeferrals(
    {
      primaryAge: 45,
      w2s: [
        w2("primary", "A", [{ code: "S", amountCents: 1_750_000 }]),
        w2("primary", "B", [{ code: "D", amountCents: 700_000 }]),
      ],
    },
    p25s,
    math,
  );
  assertEq(simpleTie.result?.primary?.simpleExcessCents, 100_000, "elective simple tie simpleExcess");
  assertEq(simpleTie.result?.primary?.excessCents, 100_000, "elective simple tie combinedExcess");
  assertEq(simpleTie.warnings[0]?.code, "EXCESS_SIMPLE_IRA_CROSS_EMPLOYER", "elective simple tie chooses SIMPLE cross-employer");

  const multiEmp = evaluateElectiveDeferrals(
    {
      primaryAge: 45,
      spouseAge: 55,
      w2s: [
        w2("primary", "Acme  Inc", [{ code: "E", amountCents: 1_500_000 }, { code: "H", amountCents: 500_000 }]),
        w2("primary", "Beta LLC", [{ code: "BB", amountCents: 600_000 }, { code: "F", amountCents: 200_000 }]),
        w2("spouse", "Gamma0", [{ code: "S", amountCents: 100_000 }]),
        w2("spouse", "Gamma", [{ code: "S", amountCents: 2_100_000 }], { ownerUncertain: true }),
      ],
    },
    p25mfj,
    math,
  );
  assertEq(multiEmp.result?.primary?.employerCount, 2, "elective multi employer count");
  assertEq(multiEmp.result?.primary?.section501c18dExcessCents, 450_000, "elective code H excess");
  assertEq(multiEmp.result?.primary?.pretaxExcessCents, 0, "elective code H absorbs excess before pretax");
  assertEq(multiEmp.result?.spouse?.ownerUncertainSuppressed, true, "elective spouse uncertain simple suppressed");
  assertEq(multiEmp.result?.spouse?.excessCents, 0, "elective uncertain excess=0");
  assertEq(multiEmp.result?.spouse?.pretaxExcessCents, 0, "elective uncertain pretaxExcess=0");
  assertEq(multiEmp.result?.spouse?.rothExcessCents, 0, "elective uncertain rothExcess=0");
  assertEq(multiEmp.result?.spouse?.section501c18dExcessCents, 0, "elective uncertain 501c18dExcess=0");
  const simpleUnc = multiEmp.warnings.find((w) => w.code === "EXCESS_SIMPLE_IRA_OWNER_UNCONFIRMED");
  assertEq(simpleUnc?.target?.index, 3, "elective uncertainIndex picks index 3");
  assertEq(simpleUnc?.message.includes("SIMPLE IRA"), true, "elective simple uncertain message");
  assertEq(multiEmp.warnings.some((w) => w.message.includes("403(b)")), true, "elective 403b note");
  assertEq(multiEmp.result?.totalSection501c18dDeferralsCents, 500_000, "elective total 501c18d");

  const uncertainCombined = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_500_000 }], { ownerUncertain: true })] },
    p25s,
    math,
  );
  assertEq(uncertainCombined.warnings[0]?.code, "EXCESS_402G_OWNER_UNCONFIRMED", "elective 402g uncertain warning");
  assertEq(uncertainCombined.warnings[0]?.message.includes("IRC §402(g)"), true, "elective 402g uncertain message");

  const uncertainNoExcess = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 1_000_000 }], { ownerUncertain: true })] },
    p25s,
    math,
  );
  assertEq(uncertainNoExcess.result?.primary?.ownerUncertainSuppressed, false, "elective uncertain no excess not suppressed");
  assertEq(uncertainNoExcess.warnings.length, 0, "elective uncertain no excess 0 warnings");

  const spouseOnlyMfj = evaluateElectiveDeferrals(
    { primaryAge: 45, spouseAge: 45, w2s: [w2("spouse", "A", [{ code: "H", amountCents: 500_000 }, { code: "D", amountCents: 2_000_000 }])] },
    p25mfj,
    math,
  );
  assertEq(spouseOnlyMfj.result?.primary, undefined, "elective spouse-only primary undef");
  assertEq(spouseOnlyMfj.result?.totalDeferralsCents, 2_500_000, "elective spouse-only totalDeferrals");
  assertEq(spouseOnlyMfj.result?.totalSection501c18dDeferralsCents, 500_000, "elective spouse-only total501c18d");
  assertEq(spouseOnlyMfj.result?.totalExcessCents, 150_000, "elective spouse-only totalExcess");
  assertEq(spouseOnlyMfj.result?.totalTaxableExcessAddBackCents, 0, "elective spouse-only addback=0 (H absorbs)");
  assertEq(spouseOnlyMfj.result?.totalSuppressedAddBackCents, 0, "elective spouse-only suppressed=0");

  const nonMfjSpouseIgnored = evaluateElectiveDeferrals(
    { primaryAge: 45, spouseAge: 45, w2s: [w2("spouse", "A", [{ code: "D", amountCents: 3_000_000 }])] },
    p25s,
    math,
  );
  assertEq(nonMfjSpouseIgnored.result, undefined, "elective non-mfj ignores spouse w2");

  const roth2026 = evaluateElectiveDeferrals(
    { primaryAge: 50, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_500_000 }])] },
    p26s,
    math,
  );
  const roth2026Warn = roth2026.warnings.find((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW");
  assertEq(roth2026Warn !== undefined, true, "elective 2026 mandatory roth review");
  assertEq(roth2026Warn?.message.includes("2025 FICA wages"), true, "elective 2026 roth review taxYear-1");

  const roth2025NoThreshold = evaluateElectiveDeferrals(
    { primaryAge: 50, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_500_000 }])] },
    p25s,
    math,
  );
  assertEq(roth2025NoThreshold.warnings.some((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW"), false, "elective 2025 threshold=0 no roth review");

  const roth2026AtBase = evaluateElectiveDeferrals(
    { primaryAge: 50, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_450_000 }])] },
    p26s,
    math,
  );
  assertEq(roth2026AtBase.warnings.some((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW"), false, "elective 2026 at base limit no roth review");

  const roth2026ZeroCodeD = evaluateElectiveDeferrals(
    { primaryAge: 50, w2s: [w2("primary", "A", [{ code: "D", amountCents: 0 }, { code: "S", amountCents: 2_500_000 }])] },
    p26s,
    math,
  );
  assertEq(roth2026ZeroCodeD.warnings.some((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW"), false, "elective 2026 code D=0 no roth review");

  const simpleOneCent = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "S", amountCents: 1_650_001 }])] },
    p25s,
    math,
  );
  assertEq(simpleOneCent.warnings[0]?.code, "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER", "elective 1c simple excess");

  const combinedOneCent = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_350_001 }])] },
    p25s,
    math,
  );
  assertEq(combinedOneCent.warnings[0]?.code, "EXCESS_402G_SINGLE_EMPLOYER", "elective 1c combined excess");

  const uncertainOneCent = evaluateElectiveDeferrals(
    { primaryAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_350_001 }], { ownerUncertain: true })] },
    p25s,
    math,
  );
  assertEq(uncertainOneCent.warnings[0]?.code, "EXCESS_402G_OWNER_UNCONFIRMED", "elective 1c uncertain excess");

  const ageBandBothInBand = evaluateElectiveDeferrals(
    {
      primaryAge: undefined,
      w2s: [w2("primary", "A", [{ code: "S", amountCents: 1_800_000 }]), w2("primary", "B", [{ code: "D", amountCents: 1_000_000 }])],
    },
    p25s,
    math,
  );
  assertEq(ageBandBothInBand.warnings[0]?.message.includes("SIMPLE"), false, "elective both in band not simpleOnly");
  assertEq(ageBandSimpleAtMax.result?.primary?.suppressedAddBackCents, 525_000, "elective simple at max suppressedAddBack");

  const ageOverSimpleAtCombinedMax = evaluateElectiveDeferrals(
    {
      primaryAge: undefined,
      w2s: [w2("primary", "A", [{ code: "S", amountCents: 2_175_001 }]), w2("primary", "B", [{ code: "D", amountCents: 1_299_999 }])],
    },
    p25s,
    math,
  );
  assertEq(ageOverSimpleAtCombinedMax.warnings.some((w) => w.code === "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED" && w.message.includes("SIMPLE")), true, "elective over simple at exact combined max");

  const ageAtSimpleMaxOverCombined = evaluateElectiveDeferrals(
    {
      primaryAge: undefined,
      w2s: [w2("primary", "A", [{ code: "S", amountCents: 2_175_000 }]), w2("primary", "B", [{ code: "D", amountCents: 1_300_001 }])],
    },
    p25s,
    math,
  );
  assertEq(ageAtSimpleMaxOverCombined.warnings.some((w) => w.code === "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED" && !w.message.includes("SIMPLE")), true, "elective at simple max over combined");

  const primaryOnlyMfj = evaluateElectiveDeferrals(
    { primaryAge: 45, spouseAge: 45, w2s: [w2("primary", "A", [{ code: "D", amountCents: 100_000 }])] },
    p25mfj,
    math,
  );
  assertEq(primaryOnlyMfj.result?.totalSection501c18dDeferralsCents, 0, "elective primary-only mfj 501c18d=0");
  assertEq(primaryOnlyMfj.result?.totalExcessCents, 0, "elective primary-only mfj excess=0");
  assertEq(primaryOnlyMfj.result?.totalTaxableExcessAddBackCents, 0, "elective primary-only mfj addback=0");
  assertEq(primaryOnlyMfj.result?.totalSuppressedAddBackCents, 0, "elective primary-only mfj suppressed=0");

  const roth2026OneCentCodeD = evaluateElectiveDeferrals(
    { primaryAge: 50, w2s: [w2("primary", "A", [{ code: "D", amountCents: 1 }, { code: "S", amountCents: 2_500_000 }])] },
    p26s,
    math,
  );
  assertEq(roth2026OneCentCodeD.warnings.some((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW"), true, "elective 2026 code D=1 triggers roth review");

  const combinedBeatsSimple = evaluateElectiveDeferrals(
    {
      primaryAge: 45,
      w2s: [w2("primary", "A", [{ code: "S", amountCents: 1_700_000 }]), w2("primary", "B", [{ code: "D", amountCents: 800_000 }])],
    },
    p25s,
    math,
  );
  assertEq(combinedBeatsSimple.warnings[0]?.code, "EXCESS_402G_CROSS_EMPLOYER", "elective combined excess > simple excess uses 402g");

  const roth2026Under50 = evaluateElectiveDeferrals(
    { primaryAge: 49, w2s: [w2("primary", "A", [{ code: "D", amountCents: 2_500_000 }])] },
    p26s,
    math,
  );
  assertEq(roth2026Under50.warnings.some((w) => w.code === "MANDATORY_ROTH_CATCHUP_414V7_REVIEW"), false, "elective 2026 age 49 no roth review");

  const simpleAnd501c18dExcess = evaluateElectiveDeferrals(
    {
      primaryAge: 45,
      w2s: [
        w2("primary", "A", [
          { code: "S", amountCents: 1_750_000 },
          { code: "D", amountCents: 500_000 },
          { code: "H", amountCents: 300_000 },
        ]),
      ],
    },
    p25s,
    math,
  );
  assertEq(simpleAnd501c18dExcess.result?.primary?.section501c18dExcessCents, 100_000, "elective -rawSimpleExcessCents");
  assertEq(simpleAnd501c18dExcess.result?.primary?.pretaxExcessCents, 100_000, "elective pretax excess after 501c18d");
  assertEq(simpleAnd501c18dExcess.result?.primary?.rothExcessCents, 0, "elective -rawPretaxExcessCents -rawSection501c18dExcessCents");
}
