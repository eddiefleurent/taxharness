import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { prorateCentsByIncome } from "../../src/tax/states/ostc-income-share.ts";

function engine(vector, active, paid) {
  const { resident, nonresident, mode, double, explicit } = vector;
  const isWa = nonresident === "WA";
  const source = isWa ? 40_000_000 : 5_500_100;
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: resident,
    roundingMode: mode,
    ...(isWa ? { waCapitalGainsConfirmed: true } : {}),
    w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: resident, box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    ...(isWa
      ? {
          capitalLots: [
            {
              id: "wa-lt",
              source: "1099-b",
              broker: "Broker",
              description: "WA tangible capital asset",
              term: "long",
              proceedsCents: source,
              costBasisCents: 0,
            },
          ],
        }
      : {}),
    partYearStates: [
      { state: resident, residency: "full_year" },
      {
        state: nonresident,
        residency: "nonresident",
        ...(isWa ? { stateSourceLongTermCapitalGainCents: source } : { stateSourceIncomeCents: source }),
        ...(active && vector.defaultPath ? {} : { doubleTaxedIncomeCents: active ? double : 0 }),
        ...(!active || explicit ? { actualOtherStateTaxPaidCents: paid } : {}),
      },
    ],
  });
  const r = result.stateReturns?.find((row) => row.code === resident);
  const n = result.stateReturns?.find((row) => row.code === nonresident);
  if (r?.status !== "calculated" || n?.status !== "calculated") throw new Error(`Uncalculated OSTC pair: ${JSON.stringify(vector)}`);
  if (isWa && n.ostcEligibleTaxCents !== 0) {
    throw new Error(`WA ostcEligibleTaxCents must be 0, got ${n.ostcEligibleTaxCents}`);
  }
  return { r, n, agi: result.federal.agiCents, source };
}

function facts(vector) {
  const { r, n, agi, source } = engine(vector, false, 0);
  const res = r.apportionedTaxBeforeCreditsCents;
  const nr = n.apportionedTaxBeforeCreditsCents;
  if (r.totalTaxCents !== res || n.totalTaxCents !== nr || !res || !nr) {
    throw new Error(`OSTC neutral baseline liabilities drifted: ${JSON.stringify(vector)}`);
  }
  const paid = vector.explicit ? makeLineMath(vector.mode).line(Math.floor(nr / vector.fraction)) : nr;
  return { ...vector, res, nr, paid, income: agi, taxable: r.taxableIncomeCents, source };
}

const request = await Bun.stdin.json();
if (request.op === "facts") {
  console.log(JSON.stringify(request.vectors.map(facts)));
} else if (request.op === "check_share") {
  for (const { amount, double, income, mode, expected } of request.rows) {
    const actual = prorateCentsByIncome(amount, double, income, makeLineMath(mode), 10_000n);
    if (actual !== expected) throw new Error(`OSTC share mismatch: ${JSON.stringify({ amount, double, income, mode, expected, actual })}`);
  }
  console.log(JSON.stringify(request.rows.length));
} else if (request.op === "check") {
  for (const { vector, expected } of request.rows) {
    const base = facts(vector);
    const { r, n } = engine(vector, true, base.paid);
    const item = r.otherStateTaxCredits[0];
    if (
      n.otherStateTaxCredits.length ||
      r.otherStateTaxCredits.length !== (expected.credit > 0 ? 1 : 0) ||
      (item && (item.otherState !== vector.nonresident || item.reverseCredit)) ||
      r.apportionedTaxBeforeCreditsCents !== base.res ||
      n.apportionedTaxBeforeCreditsCents !== base.nr
    ) {
      throw new Error(`OSTC route or pre-credit liability changed: ${JSON.stringify(vector)}`);
    }
    const actual = {
      credit: r.otherStateTaxCreditCents,
      residentNet: r.totalTaxCents,
      nonresidentNet: n.totalTaxCents,
      combined: r.totalTaxCents + n.totalTaxCents,
      residentCap: item?.residentTaxOnOverlapCents,
      otherCap: item?.nonresidentTaxPaidOnOverlapCents,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (actual[key] !== value) throw new Error(`OSTC ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  console.log(request.rows.length);
} else if (request.op === "check_disjoint_wages") {
  for (const roundingMode of request.modes) {
    const wages = [["CA", 6_800_000], ["OR", 7_400_000]];
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode,
      hsa: { coverage: "family", eligibleMonths: 12, directContributionsCents: 530_000 },
      w2s: wages.map(([state, box1WagesCents]) => ({
        id: state, employer: "Synthetic", owner: "primary", state, box1WagesCents, box2FedWithheldCents: 0,
      })),
      partYearStates: wages.map(([state, stateSourceIncomeCents]) => ({ state, residency: "part_year", stateSourceIncomeCents })),
    });
    for (const [state] of wages) {
      const row = result.stateReturns?.find((item) => item.code === state);
      if (row?.status !== "calculated" || row.otherStateTaxCreditCents !== 0) {
        throw new Error(`Disjoint ${state} wages must yield zero OSTC in ${roundingMode}`);
      }
    }
  }
  console.log(request.modes.length);
} else if (request.op === "check_wa_invariance") {
  for (const mode of request.modes) {
    const baseInput = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: mode,
      waCapitalGainsConfirmed: true,
      w2s: [
        { id: "w-ca", employer: "CA Co", owner: "primary", state: "CA", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 },
        { id: "w-ny", employer: "NY Co", owner: "primary", state: "NY", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 },
      ],
      capitalLots: [
        {
          id: "wa-lt",
          source: "1099-b",
          broker: "Broker",
          description: "WA tangible capital asset",
          term: "long",
          proceedsCents: 40_000_000,
          costBasisCents: 0,
        },
      ],
    };
    const withoutWa = calculateReturn({
      ...baseInput,
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 8_000_000 },
      ],
    });
    const withWa = calculateReturn({
      ...baseInput,
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 8_000_000 },
        { state: "WA", residency: "nonresident", stateSourceLongTermCapitalGainCents: 40_000_000 },
      ],
    });
    const caBase = withoutWa.stateReturns?.find((row) => row.code === "CA");
    const caWithWa = withWa.stateReturns?.find((row) => row.code === "CA");
    const waRow = withWa.stateReturns?.find((row) => row.code === "WA");
    if (
      !caBase ||
      !caWithWa ||
      !waRow ||
      caBase.otherStateTaxCreditCents <= 0 ||
      caWithWa.otherStateTaxCreditCents !== caBase.otherStateTaxCreditCents ||
      caWithWa.otherStateTaxCredits.length !== 1 ||
      caWithWa.otherStateTaxCredits[0]?.otherState !== "NY" ||
      waRow.ostcEligibleTaxCents !== 0
    ) {
      throw new Error(`WA nonresident altered CA/NY OSTC in ${mode} mode`);
    }
  }
  console.log(request.modes.length);
} else if (request.op === "check_va_ar_forms") {
  for (const mode of request.modes) {
    const math = makeLineMath(mode);
    const vaRes = calculateReturn({
      taxYear: 2024,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "VA", box1WagesCents: 11_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "Bank", owner: "primary", box1InterestCents: 1_000_000 }],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 2_400_000 },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: 1_200_000 },
      ],
    });
    const vaRow = vaRes.stateReturns?.find((row) => row.code === "VA");
    const vaNy = vaRes.stateReturns?.find((row) => row.code === "NY");
    const vaGa = vaRes.stateReturns?.find((row) => row.code === "GA");
    if (!vaRow || !vaNy || !vaGa) throw new Error(`Missing VA/NY/GA rows in ${mode}`);
    const vaExpectedNyCap = math.applyRationalRate(vaRow.apportionedTaxBeforeCreditsCents, 203n, 1_000n);
    const vaExpectedGaCap = math.applyRationalRate(vaRow.apportionedTaxBeforeCreditsCents, 98n, 1_000n);
    const vaExpected = Math.min(vaExpectedNyCap, vaNy.apportionedTaxBeforeCreditsCents) + Math.min(vaExpectedGaCap, vaGa.apportionedTaxBeforeCreditsCents);
    if (vaRow.otherStateTaxCreditCents !== vaExpected) {
      throw new Error(`VA Schedule OSC mismatch in ${mode}: got ${vaRow.otherStateTaxCreditCents}, expected ${vaExpected}`);
    }

    const arFull = calculateReturn({
      taxYear: 2024,
      filingStatus: "single",
      state: "AR",
      roundingMode: mode,
      w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "AR", box1WagesCents: 11_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "Bank", owner: "primary", box1InterestCents: 1_000_000 }],
      partYearStates: [
        { state: "AR", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 2_400_000 },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: 1_200_000 },
      ],
    });
    const arWithout = calculateReturn({
      taxYear: 2024,
      filingStatus: "single",
      state: "AR",
      roundingMode: mode,
      w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "AR", box1WagesCents: 7_400_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "Bank", owner: "primary", box1InterestCents: 1_000_000 }],
    });
    const arRow = arFull.stateReturns?.find((row) => row.code === "AR");
    const arNy = arFull.stateReturns?.find((row) => row.code === "NY");
    const arGa = arFull.stateReturns?.find((row) => row.code === "GA");
    if (!arRow || !arNy || !arGa) throw new Error(`Missing AR/NY/GA rows in ${mode}`);
    const step1 = arRow.lines.find((line) => line.line === "6")?.amountCents ?? 0;
    const step2 = arWithout.state.lines.find((line) => line.line === "6")?.amountCents ?? 0;
    const arExpected = Math.min(
      arRow.apportionedTaxBeforeCreditsCents,
      step1 - step2,
      arNy.apportionedTaxBeforeCreditsCents + arGa.apportionedTaxBeforeCreditsCents,
    );
    if (arRow.otherStateTaxCreditCents !== arExpected) {
      throw new Error(`AR aggregate AR1000TC mismatch in ${mode}: got ${arRow.otherStateTaxCreditCents}, expected ${arExpected}`);
    }
  }
  console.log(request.modes.length);
} else if (request.op === "check_flat_default_forms") {
  for (const mode of request.modes) {
    const math = makeLineMath(mode);
    for (const [taxYear, rateNum] of [[2025, 300n], [2026, 295n]]) {
      const dependents = Array.from({ length: 3 }, () => ({
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn",
      }));
      const inSingle = calculateReturn({
        taxYear,
        filingStatus: "mfj",
        state: "IN",
        roundingMode: mode,
        dependents,
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "IN", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        partYearStates: [
          { state: "IN", residency: "full_year" },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      });
      const inRow = inSingle.stateReturns?.find((row) => row.code === "IN");
      const nyRow = inSingle.stateReturns?.find((row) => row.code === "NY");
      if (!inRow || !nyRow) throw new Error(`Missing IN/NY rows for ${taxYear} in ${mode}`);
      const expectedSingle = Math.min(
        math.applyRationalRate(Math.min(4_000_000, inRow.taxableIncomeCents), rateNum, 10_000n),
        nyRow.apportionedTaxBeforeCreditsCents,
        inRow.apportionedTaxBeforeCreditsCents,
      );
      if (inRow.otherStateTaxCreditCents !== expectedSingle) {
        throw new Error(`IN ${taxYear} default flat OSTC mismatch in ${mode}: got ${inRow.otherStateTaxCreditCents}, expected ${expectedSingle}`);
      }
      const inMulti = calculateReturn({
        taxYear,
        filingStatus: "mfj",
        state: "IN",
        roundingMode: mode,
        dependents,
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "IN", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
        partYearStates: [
          { state: "IN", residency: "full_year" },
          { state: "CA", residency: "nonresident", stateSourceIncomeCents: 12_000_000 },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: 12_000_000 },
        ],
      });
      const inMultiRow = inMulti.stateReturns?.find((row) => row.code === "IN");
      const inMultiCa = inMulti.stateReturns?.find((row) => row.code === "CA");
      const inMultiNy = inMulti.stateReturns?.find((row) => row.code === "NY");
      if (!inMultiRow || !inMultiCa || !inMultiNy) throw new Error(`Missing IN/CA/NY multi-state rows for ${taxYear} in ${mode}`);
      const totalFlatCap = math.applyRationalRate(inMultiRow.taxableIncomeCents, rateNum, 10_000n);
      const pairCap = math.applyRationalRate(Math.min(12_000_000, inMultiRow.taxableIncomeCents), rateNum, 10_000n);
      const firstCredit = Math.min(pairCap, inMultiCa.apportionedTaxBeforeCreditsCents, totalFlatCap);
      const secondCredit = Math.min(pairCap, inMultiNy.apportionedTaxBeforeCreditsCents, totalFlatCap - firstCredit);
      if (inMultiRow.otherStateTaxCreditCents !== firstCredit + secondCredit || inMultiRow.otherStateTaxCreditCents !== totalFlatCap) {
        throw new Error(`IN ${taxYear} default multi-state flat ledger mismatch in ${mode}: got ${inMultiRow.otherStateTaxCreditCents}, expected ${totalFlatCap}`);
      }
    }
    const paMulti = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", employer: "Synthetic", owner: "primary", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
      ],
    });
    const paRow = paMulti.stateReturns?.find((row) => row.code === "PA");
    if (!paRow) throw new Error(`Missing PA multi-state row in ${mode}`);
    const paFlatCap = math.applyRationalRate(paRow.taxableIncomeCents, 307n, 10_000n);
    if (paRow.otherStateTaxCreditCents !== paFlatCap) {
      throw new Error(`PA 2025 default multi-state flat ledger mismatch in ${mode}: got ${paRow.otherStateTaxCreditCents}, expected ${paFlatCap}`);
    }
    const inCaHsa = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IN",
      roundingMode: mode,
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        { id: "w-in", employer: "IN Co", owner: "primary", state: "IN", box1WagesCents: 7_500_000, box2FedWithheldCents: 0 },
        {
          id: "w-ca",
          employer: "CA Co",
          owner: "primary",
          state: "CA",
          box1WagesCents: 7_100_000,
          box16StateWagesCents: 7_500_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "W", amountCents: 400_000 }],
        },
      ],
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_500_000 },
      ],
    });
    const inCaRow = inCaHsa.stateReturns?.find((row) => row.code === "IN");
    if (inCaRow?.otherStateTaxCreditCents !== 213_000) {
      throw new Error(`IN/CA HSA default flat OSTC mismatch in ${mode}: got ${inCaRow?.otherStateTaxCreditCents}, expected 213000`);
    }
    const inCaFallback = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "IN",
      roundingMode: mode,
      hsa: { coverage: "self", eligibleMonths: 12 },
      w2s: [
        {
          id: "w-all",
          employer: "Multi Co",
          owner: "primary",
          state: "IN",
          box1WagesCents: 14_600_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "W", amountCents: 400_000 }],
        },
      ],
      partYearStates: [
        { state: "IN", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_500_000 },
      ],
    });
    const inCaFallbackRow = inCaFallback.stateReturns?.find((row) => row.code === "IN");
    const expectedFallback = math.applyRationalRate(435_000, 1n, 2n);
    if (
      !inCaFallbackRow ||
      inCaFallbackRow.otherStateTaxCreditCents !== expectedFallback ||
      !inCaFallbackRow.warnings.some((w) => w.code === "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE" && w.message.includes("doubleTaxedIncomeCents"))
    ) {
      throw new Error(`IN/CA unattributable HSA fallback mismatch in ${mode}: got ${inCaFallbackRow?.otherStateTaxCreditCents}`);
    }
  }
  console.log(request.modes.length);
} else if (request.op === "check_wa_resident_ostc") {
  for (const mode of request.modes) {
    for (const [taxYear, gainCents, expectedCredit] of [
      [2025, 50_000_000, 1_554_000],
      [2026, 50_000_000, 1_470_000],
      [2025, 150_000_000, 9_197_800],
      [2026, 150_000_000, 9_079_000],
    ]) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "WA",
        roundingMode: mode,
        waCapitalGainsConfirmed: true,
        capitalLots: [
          {
            id: "or-lt",
            source: "1099-b",
            broker: "Broker",
            description: "OR capital asset",
            term: "long",
            proceedsCents: gainCents,
            costBasisCents: 0,
          },
        ],
        partYearStates: [
          { state: "WA", residency: "full_year" },
          { state: "OR", residency: "nonresident", stateSourceIncomeCents: gainCents, doubleTaxedIncomeCents: gainCents },
        ],
      });
      const waRow = result.stateReturns?.find((row) => row.code === "WA");
      if (
        !waRow ||
        waRow.ostcEligibleTaxCents !== expectedCredit ||
        waRow.otherStateTaxCreditCents !== expectedCredit ||
        waRow.totalTaxCents !== 0 ||
        !waRow.lines.some((l) => l.line === "wa-base") ||
        !waRow.lines.some((l) => l.line === "wa-total") ||
        (gainCents === 150_000_000 && !waRow.lines.some((l) => l.line === "wa-surtax"))
      ) {
        throw new Error(`WA ${taxYear} resident OSTC mismatch in ${mode}: ${JSON.stringify(waRow)}`);
      }
    }
    const math = makeLineMath(mode);
    const dor1 = calculateReturn({
      taxYear: 2022,
      filingStatus: "single",
      state: "WA",
      roundingMode: mode,
      waCapitalGainsConfirmed: true,
      w2s: [{ id: "w-or", employer: "OR Co", owner: "primary", state: "OR", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
      capitalLots: [
        { id: "or-lt", source: "1099-b", broker: "Broker", description: "OR gain", term: "long", proceedsCents: 1_000_000, costBasisCents: 0 },
        { id: "wa-lt", source: "1099-b", broker: "Broker", description: "WA gain", term: "long", proceedsCents: 29_000_000, costBasisCents: 0 },
      ],
      partYearStates: [
        { state: "WA", residency: "full_year", otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: 1_000_000, actualOtherStateTaxPaidCents: 812_715 }] },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const dor1Wa = dor1.stateReturns?.find((row) => row.code === "WA");
    const expectedDor1 = math.applyRationalRate(math.line(812_715), 1_000_000n, 10_000_000n);
    if (!dor1Wa || dor1Wa.otherStateTaxCreditCents !== expectedDor1 || dor1Wa.totalTaxCents !== 350_000 - expectedDor1) {
      throw new Error(`WA DOR Example 1 mismatch in ${mode}: ${JSON.stringify(dor1Wa)}`);
    }
    const mixedGain = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: mode,
      waCapitalGainsConfirmed: true,
      capitalLots: [
        { id: "or-lt", source: "1099-b", broker: "Broker", description: "OR gain", term: "long", proceedsCents: 10_000_000, costBasisCents: 0 },
        { id: "wa-lt", source: "1099-b", broker: "Broker", description: "WA gain", term: "long", proceedsCents: 40_000_000, costBasisCents: 0 },
      ],
      partYearStates: [
        { state: "WA", residency: "full_year", otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 800_000 }] },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const mixedWa = mixedGain.stateReturns?.find((row) => row.code === "WA");
    if (mixedWa?.otherStateTaxCreditCents !== 800_000 || mixedWa.totalTaxCents !== 754_000) {
      throw new Error(`WA mixed-gain cap mismatch in ${mode}: ${JSON.stringify(mixedWa)}`);
    }
    const pyLoss = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: mode,
      waCapitalGainsConfirmed: true,
      w2s: [
        { id: "w-ca", employer: "CA Co", owner: "primary", state: "CA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
        { id: "w-wa", employer: "WA Co", owner: "primary", state: "WA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
      ],
      capitalLots: [
        { id: "ca-loss", source: "1099-b", broker: "Broker", description: "CA loss", term: "long", proceedsCents: 0, costBasisCents: 20_000_000 },
        { id: "wa-gain", source: "1099-b", broker: "Broker", description: "WA gain", term: "long", proceedsCents: 35_000_000, costBasisCents: 0 },
      ],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: 10_000_000 },
        {
          state: "WA",
          residency: "part_year",
          stateSourceLongTermCapitalGainCents: 35_000_000,
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: 35_000_000, actualOtherStateTaxPaidCents: 400_000 }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: 35_000_000 },
      ],
    });
    const pyLossWa = pyLoss.stateReturns?.find((row) => row.code === "WA");
    if (pyLossWa?.status !== "calculated" || pyLossWa.otherStateTaxCreditCents !== 400_000 || pyLossWa.totalTaxCents !== 104_000) {
      throw new Error(`WA part-year loss credit mismatch in ${mode}: ${JSON.stringify(pyLossWa)}`);
    }
  }
  console.log(request.modes.length);
} else {
  throw new Error("Unknown OSTC replay operation");
}
