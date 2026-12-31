import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.ts";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.ts";
import { form8949Box } from "../../src/tax/form-8949-boxes.ts";
import type { CapitalLot, FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.ts";
import { assertCliffCatalogShape, assertTaxCliffReport, sweepTaxCliffsSharded } from "../states/cliff-catalog.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];
const REGIONS = ["contiguous", "alaska", "hawaii"] as const;
type Region = (typeof REGIONS)[number];

const INDEPENDENT_1099_DA_DUPLICATE_TOLERANCE_CENTS = 100;


const STATUTORY_FPL_CENTS: Record<TaxYear, Record<Region, { base: number; inc: number }>> = {
  2022: {
    contiguous: { base: 1_288_000, inc: 454_000 },
    alaska: { base: 1_609_000, inc: 568_000 },
    hawaii: { base: 1_482_000, inc: 522_000 },
  },
  2023: {
    contiguous: { base: 1_359_000, inc: 472_000 },
    alaska: { base: 1_699_000, inc: 590_000 },
    hawaii: { base: 1_563_000, inc: 543_000 },
  },
  2024: {
    contiguous: { base: 1_458_000, inc: 514_000 },
    alaska: { base: 1_821_000, inc: 643_000 },
    hawaii: { base: 1_677_000, inc: 591_000 },
  },
  2025: {
    contiguous: { base: 1_506_000, inc: 538_000 },
    alaska: { base: 1_881_000, inc: 673_000 },
    hawaii: { base: 1_731_000, inc: 619_000 },
  },
  2026: {
    contiguous: { base: 1_565_000, inc: 550_000 },
    alaska: { base: 1_955_000, inc: 688_000 },
    hawaii: { base: 1_799_000, inc: 633_000 },
  },
};


const STATUTORY_CAPS_CENTS: Record<number, { single: readonly [number, number, number]; other: readonly [number, number, number] }> = {
  2022: { single: [32_500, 82_500, 140_000], other: [65_000, 165_000, 280_000] },
  2023: { single: [35_000, 90_000, 150_000], other: [70_000, 180_000, 300_000] },
  2024: { single: [37_500, 95_000, 157_500], other: [75_000, 190_000, 315_000] },
  2025: { single: [37_500, 97_500, 162_500], other: [75_000, 195_000, 325_000] },
};

const ARPA_IRA_TIERS: readonly (readonly [number, number, number, number])[] = [
  [0, 150, 0, 0],
  [150, 200, 0, 200],
  [200, 250, 200, 400],
  [250, 300, 400, 600],
  [300, 400, 600, 850],
];

const REV_PROC_2025_25_TIERS: readonly (readonly [number, number, number, number])[] = [
  [0, 133, 210, 210],
  [133, 150, 314, 419],
  [150, 200, 419, 660],
  [200, 250, 660, 844],
  [250, 300, 844, 996],
  [300, 400, 996, 996],
];

function bigLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents" || cents === 0) return cents;
  const a = BigInt(cents);
  const abs = a < 0n ? -a : a;
  const rounded = ((abs + 50n) / 100n) * 100n;
  return Number(a < 0n && rounded > 0n ? -rounded : rounded);
}

function bigRational(amountCents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const a = BigInt(amountCents);
  if (a === 0n || num === 0n) return 0;
  const neg = (a < 0n) !== (num < 0n);
  const absA = a < 0n ? -a : a;
  const absNum = num < 0n ? -num : num;
  const absDen = den < 0n ? -den : den;
  if (mode === "wholeDollar") {
    const dollars = (absA * absNum + 50n * absDen) / (100n * absDen);
    const out = Number(dollars * 100n);
    return neg && out !== 0 ? -out : out;
  }
  const cents = (2n * absA * absNum + absDen) / (2n * absDen);
  const out = Number(cents);
  return neg && out !== 0 ? -out : out;
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function independentApplicableFigureBps(taxYear: TaxYear, fplPercent: number): number | null {
  const has400Cliff = taxYear >= 2026;
  if (fplPercent > 400) return has400Cliff ? null : 850;
  if (fplPercent === 400) return has400Cliff ? 996 : 850;
  const tiers = has400Cliff ? REV_PROC_2025_25_TIERS : ARPA_IRA_TIERS;
  const clamped = Math.max(0, Math.floor(fplPercent));
  for (const [minPct, maxPct, startBps, endBps] of tiers) {
    if (clamped >= minPct && clamped < maxPct) {
      if (startBps === endBps) return startBps;
      const span = maxPct - minPct;
      const offset = clamped - minPct;
      const delta = endBps - startBps;
      return startBps + Math.floor((2 * delta * offset + span) / (2 * span));
    }
  }
  return has400Cliff ? null : 850;
}

function expectedIndependentCapCents(taxYear: TaxYear, fplPercent: number, status: FilingStatus): number | null {
  if (taxYear >= 2026 || fplPercent >= 400) return null;
  const caps = required(STATUTORY_CAPS_CENTS[taxYear], "repayment caps");
  const [u200, u300, u400] = caps[status === "single" ? "single" : "other"];
  if (fplPercent < 200) return u200;
  if (fplPercent < 300) return u300;
  return u400;
}

function verifyForm8962EndToEnd(): number {
  let checks = 0;
  let cappedRows = 0;
  for (const taxYear of YEARS) {
    const has400Cliff = taxYear >= 2026;
    for (const region of REGIONS) {
      const fplGuide = STATUTORY_FPL_CENTS[taxYear][region];
      let prevFplPct = -1;
      for (const wages of [0, 1_500_000, 2_500_000, 4_000_000, 6_500_000, 10_000_000]) {
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          form8962: {
            familySize: 1,
            region,
            annual: { enrollmentPremiumsCents: 1_200_000, slcspCents: 1_100_000, aptcCents: 500_000 },
          },
        });
        const f = required(res.federal.form8962, "form8962");
        const expectedFplCents = fplGuide.base;
        const expectedFplPct = BigInt(wages) > BigInt(expectedFplCents) * 4n
          ? 401
          : Number((BigInt(wages) * 100n) / BigInt(expectedFplCents));
        assert.equal(f.fplCents, expectedFplCents, `FPL cents mismatch at ${taxYear}/${region}`);
        assert.equal(f.fplPercent, expectedFplPct, `FPL% mismatch at ${taxYear}/${region}/${wages}`);
        assert.ok(f.fplPercent >= prevFplPct, `FPL% decreased at ${taxYear}/${region}/${wages}`);
        prevFplPct = f.fplPercent;

        const expectedBps = independentApplicableFigureBps(taxYear, expectedFplPct);
        assert.equal(f.applicableFigureBps, expectedBps, `applicableFigureBps mismatch at ${taxYear}/${region}/${wages}`);
        if (has400Cliff && expectedFplPct > 400) {
          assert.equal(f.totalPtcCents, 0);
        }

        const expectedAnnualContribution =
          expectedBps !== null && wages > 0
            ? bigRational(wages, BigInt(expectedBps), 10_000n, "cents")
            : 0;
        const expectedMonthlyContribution = bigRational(expectedAnnualContribution, 1n, 12n, "cents");
        assert.equal(f.annualContributionCents, expectedAnnualContribution, `annual contribution mismatch at ${taxYear}/${region}/${wages}`);
        assert.equal(f.monthlyContributionCents, expectedMonthlyContribution, `monthly contribution mismatch at ${taxYear}/${region}/${wages}`);

        const expectedEligible = !(has400Cliff && expectedFplPct > 400);
        const expectedPtc = expectedEligible
          ? Math.min(1_200_000, Math.max(0, 1_100_000 - expectedAnnualContribution))
          : 0;
        assert.equal(f.eligible, expectedEligible, `eligibility mismatch at ${taxYear}/${region}/${wages}`);
        assert.equal(f.totalPtcCents, expectedPtc, `PTC mismatch at ${taxYear}/${region}/${wages}`);

        const expectedRepayCap = expectedIndependentCapCents(taxYear, expectedFplPct, "single");
        assert.equal(f.repaymentCapCents, expectedRepayCap);
        const rawExcessAptc = Math.max(0, 500_000 - expectedPtc);
        assert.equal(f.excessAptcCents, rawExcessAptc);
        if (taxYear >= 2026 || expectedFplPct >= 400) {
          assert.equal(f.repaymentCapCents, null);
          assert.equal(f.excessAptcRepaymentCents, rawExcessAptc);
          assert.equal(
            f.netPremiumTaxCreditCents - f.excessAptcRepaymentCents,
            expectedPtc - 500_000,
          );
        } else {
          if (expectedRepayCap === null) throw new Error("missing repayment cap");
          assert.equal(f.excessAptcRepaymentCents, Math.min(rawExcessAptc, expectedRepayCap));
        }
        assert.equal(res.federal.netPremiumTaxCreditCents, f.netPremiumTaxCreditCents);
        assert.equal(res.federal.excessAptcRepaymentCents, f.excessAptcRepaymentCents);
        checks++;
      }
    }

    for (const filingStatus of STATUSES) {
      const fpl = STATUTORY_FPL_CENTS[taxYear].contiguous.base;
      for (const pct of [199, 200, 299, 300, 399, 400]) {
        const wages = Math.ceil(fpl * pct / 100);
        const result = required(calculateReturn({
          taxYear, filingStatus, state: "none", roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          form8962: { familySize: 1, region: "contiguous", mfsDomesticAbuseOrAbandonmentException: true,
            annual: { enrollmentPremiumsCents: 2_000_000, slcspCents: 1_000_000, aptcCents: 2_000_000 } },
        }).federal.form8962, "form8962");
        assert.equal(result.fplPercent, pct);
        const cap = expectedIndependentCapCents(taxYear, pct, filingStatus);
        const expectedBps = required(independentApplicableFigureBps(taxYear, pct), "applicable figure");
        const expectedAnnualContrib = bigRational(wages, BigInt(expectedBps), 10_000n, "cents");
        const expectedPtc = Math.min(2_000_000, Math.max(0, 1_000_000 - expectedAnnualContrib));
        const raw = 2_000_000 - expectedPtc;
        assert.equal(result.totalPtcCents, expectedPtc);
        assert.equal(result.repaymentCapCents, cap);
        assert.equal(result.excessAptcRepaymentCents, cap === null ? raw : Math.min(raw, cap));
        if (cap !== null && raw > cap) cappedRows++;
        checks++;
      }
    }


    for (const mfsException of [false, true]) {
      const res = calculateReturn({
        taxYear,
        filingStatus: "mfs",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 3_500_000, box2FedWithheldCents: 0 }],
        form8962: {
          familySize: 2,
          region: "contiguous",
          mfsDomesticAbuseOrAbandonmentException: mfsException,
          annual: { enrollmentPremiumsCents: 1_200_000, slcspCents: 1_100_000, aptcCents: 700_000 },
        },
      });
      const f = required(res.federal.form8962, "form8962");
      assert.equal(f.mfsIneligible, !mfsException);
      if (!mfsException) {
        assert.equal(f.totalPtcCents, 0);
        assert.equal(f.netPremiumTaxCreditCents, 0);
        if (taxYear >= 2026) {
          assert.equal(f.repaymentCapCents, null);
          assert.equal(f.excessAptcRepaymentCents, 700_000);
        }
      }
      checks++;
    }
  }

  assert.ok(cappedRows >= 80, `only ${cappedRows} rows exercised a binding cap`);

  const belowFpl = required(calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none",
    form8962: { familySize: 1, region: "contiguous", annual: {
      enrollmentPremiumsCents: 1_000_000, slcspCents: 1_000_000, aptcCents: 0,
    } },
  }).federal.form8962, "form8962");
  assert.equal(belowFpl.eligible, false);
  assert.equal(belowFpl.totalPtcCents, 0);


  for (const mode of MODES) {
    const alaskaFpl = STATUTORY_FPL_CENTS[2026].alaska;
    const expectedFplCents = alaskaFpl.base + 2 * alaskaFpl.inc;
    const wagesCents = 6_000_000;
    const expectedFplPct = Number((BigInt(wagesCents) * 100n) / BigInt(expectedFplCents));
    const expectedBps = required(independentApplicableFigureBps(2026, expectedFplPct), "applicable figure");
    const expectedAnnualContrib = bigRational(wagesCents, BigInt(expectedBps), 10_000n, mode);
    const expectedMonthlyContrib = bigRational(expectedAnnualContrib, 1n, 12n, mode);
    const monRes = required(calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      form8962: {
        familySize: 3,
        region: "alaska",
        months: [
          { enrollmentPremiumsCents: 140_000, slcspCents: 160_000, aptcCents: 80_000 },
          { enrollmentPremiumsCents: 180_000, slcspCents: 150_000, aptcCents: 90_000 },
          { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 },
        ],
      },
    }).federal.form8962, "form8962");
    assert.equal(monRes.fplCents, expectedFplCents);
    assert.equal(monRes.fplPercent, expectedFplPct);
    assert.equal(monRes.applicableFigureBps, expectedBps);
    assert.equal(monRes.annualContributionCents, expectedAnnualContrib);
    assert.equal(monRes.monthlyContributionCents, expectedMonthlyContrib);
    const expectedMonPtc =
      Math.min(140_000, Math.max(0, 160_000 - expectedMonthlyContrib)) +
      Math.min(180_000, Math.max(0, 150_000 - expectedMonthlyContrib));
    assert.equal(monRes.totalPtcCents, expectedMonPtc, `monthly PTC mismatch in ${mode}`);
    checks++;
  }
  return checks;
}

function verifyForm1099DAAndScheduleD(): number {
  let checks = 0;
  const makeLots = (taxYear: TaxYear): CapitalLot[] => [
    { id: "b1", source: "1099-b", broker: "Fidelity", description: "AAPL", symbol: "AAPL", term: "short", covered: true, proceedsCents: 1_500_049, costBasisCents: 1_000_000, dateSold: `${taxYear}-05-01` },
    { id: "b2", source: "1099-b", broker: "Fidelity", description: "MSFT", symbol: "MSFT", term: "short", covered: false, reportedOn1099B: true, proceedsCents: 800_000, costBasisCents: 500_000, dateSold: `${taxYear}-05-02` },
    { id: "b3", source: "1099-b", broker: "Fidelity", description: "NVDA", symbol: "NVDA", term: "long", covered: false, reportedOn1099B: false, proceedsCents: 2_000_051, costBasisCents: 900_000, dateSold: `${taxYear}-06-01` },
    { id: "da1", source: "crypto", broker: "Coinbase", description: "BTC", symbol: "BTC", term: "short", covered: true, proceedsCents: 3_000_000, costBasisCents: 2_100_000, dateSold: `${taxYear}-07-10` },
    { id: "da2", source: "crypto", broker: "Coinbase", description: "ETH", symbol: "ETH", term: "long", covered: false, proceedsCents: 1_200_000, costBasisCents: 0, dateSold: `${taxYear}-08-15` },
    { id: "csv1", source: "crypto", broker: "Coinbase", description: "BTC", symbol: "BTC", term: "short", covered: false, reportedOn1099B: false, proceedsCents: 3_000_050, costBasisCents: 2_100_000, dateSold: `${taxYear}-07-10` },
    { id: "csv2", source: "crypto", broker: "Coinbase", description: "SOL", symbol: "SOL", term: "long", covered: false, reportedOn1099B: false, proceedsCents: 500_000, costBasisCents: 200_000, dateSold: `${taxYear}-09-01` },
    { id: "da3", source: "crypto", broker: "Coinbase", description: "AVAX", symbol: "AVAX", term: "short", covered: true, reportedOn1099B: true, proceedsCents: 1_000_000, costBasisCents: 800_000, dateSold: `${taxYear}-10-05` },
    { id: "csv3", source: "crypto", broker: "Coinbase", description: "AVAX", symbol: "AVAX", term: "short", covered: false, reportedOn1099B: false, proceedsCents: 1_050_000, costBasisCents: 800_000, dateSold: `${taxYear}-10-05` },
  ];

  const baseLots = makeLots(2025);
  const irsBoxes = [
    ["1099-b", "short", true, true, "A"], ["1099-b", "short", true, undefined, "A"], ["1099-b", "short", false, true, "B"],
    ["1099-b", "short", false, undefined, "B"], ["1099-b", "short", false, false, "C"], ["crypto", "short", true, true, "G"],
    ["crypto", "short", true, undefined, "G"], ["crypto", "short", false, true, "H"], ["crypto", "short", false, undefined, "H"],
    ["crypto", "short", false, false, "I"], ["1099-b", "long", true, true, "D"], ["1099-b", "long", false, true, "E"],
    ["1099-b", "long", false, false, "F"], ["crypto", "long", true, true, "J"], ["crypto", "long", true, undefined, "J"],
    ["crypto", "long", false, true, "K"], ["crypto", "long", false, undefined, "K"], ["crypto", "long", false, false, "L"],
  ] as const;
  for (const [source, term, covered, reportedOn1099B, box] of irsBoxes) {
    assert.equal(form8949Box({ ...required(baseLots[0], "base lot"), source, term, covered, ...(reportedOn1099B === undefined ? {} : { reportedOn1099B }) }), box);
  }
  checks++;


  for (const taxYear of [2024, 2025, 2026] as const) {
    const lots = makeLots(taxYear);
    const stMatched = lots.filter((lot) => lot.term === "short");
    const ltMatched = lots.filter((lot) => lot.term === "long");
    const sumProceeds = (arr: CapitalLot[]) => arr.reduce((s, l) => s + l.proceedsCents, 0);
    const sumBasis = (arr: CapitalLot[]) => arr.reduce((s, l) => s + l.costBasisCents, 0);
    for (const filingStatus of STATUSES) {
      for (const mode of MODES) {
        const ret = calculateReturn({
          taxYear,
          filingStatus,
          state: "none",
          roundingMode: mode,
          capitalLots: lots,
        });
        assert.ok(ret.warnings.some((warning) => warning.code === "FORM_1099_DA_DUPLICATE_DISPOSAL"));
        const sd = ret.federal.scheduleD;
        const expectedStProceeds = bigLine(sumProceeds(stMatched), mode);
        const expectedStBasis = bigLine(sumBasis(stMatched), mode);
        const expectedLtProceeds = bigLine(sumProceeds(ltMatched), mode);
        const expectedLtBasis = bigLine(sumBasis(ltMatched), mode);
        assert.equal(sd.shortTermProceedsCents, expectedStProceeds, `ST proceeds ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(sd.shortTermBasisCents, expectedStBasis, `ST basis ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(sd.longTermProceedsCents, expectedLtProceeds, `LT proceeds ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(sd.longTermBasisCents, expectedLtBasis, `LT basis ${taxYear}/${filingStatus}/${mode}`);
        const expectedNetSt = bigLine(sumProceeds(stMatched) - sumBasis(stMatched), mode);
        const expectedNetLt = bigLine(sumProceeds(ltMatched) - sumBasis(ltMatched), mode);
        assert.equal(sd.netShortTermGainLossCents, expectedNetSt, `net ST ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(sd.netLongTermGainLossCents, expectedNetLt, `net LT ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(sd.combinedCapitalGainLossCents, expectedNetSt + expectedNetLt, `combined ${taxYear}/${filingStatus}/${mode}`);
        checks++;
      }
    }
  }


  const rec = reconcileForm1099DA(baseLots);
  assert.equal(rec.duplicateDisposals.length, 1);
  assert.equal(rec.missingBasisLots.length, 1);
  assert.equal(required(rec.missingBasisLots[0], "missing basis lot").lotId, "da2");
  assert.equal(rec.totalDuplicateProceedsCents, 3_000_000);
  assert.equal(rec.totalMissingBasisProceedsCents, 1_200_000);
  for (const d of rec.duplicateDisposals) {
    assert.ok(Math.abs(d.proceedsDiffCents) <= INDEPENDENT_1099_DA_DUPLICATE_TOLERANCE_CENTS);
  }
  assert.equal(rec.proceedsMismatches.length, 1);
  const proceedsMismatch = required(rec.proceedsMismatches[0], "proceeds mismatch");
  assert.equal(proceedsMismatch.reportedLotId, "da3");
  assert.equal(proceedsMismatch.csvLotId, "csv3");
  assert.equal(proceedsMismatch.proceedsDiffCents, -50_000);
  assert.ok(Math.abs(proceedsMismatch.proceedsDiffCents) > INDEPENDENT_1099_DA_DUPLICATE_TOLERANCE_CENTS);


  const boundaryRec = reconcileForm1099DA([
    { id: "r1", source: "crypto", broker: "C", description: "BTC", symbol: "BTC", term: "short", covered: true, reportedOn1099B: true, proceedsCents: 100_000, costBasisCents: 50_000, dateSold: "2025-07-10" },
    { id: "c1", source: "crypto", broker: "C", description: "BTC", symbol: "BTC", term: "short", covered: false, reportedOn1099B: false, proceedsCents: 100_100, costBasisCents: 50_000, dateSold: "2025-07-10" },
    { id: "r2", source: "crypto", broker: "C", description: "ETH", symbol: "ETH", term: "short", covered: true, reportedOn1099B: true, proceedsCents: 100_000, costBasisCents: 50_000, dateSold: "2025-07-11" },
    { id: "c2", source: "crypto", broker: "C", description: "ETH", symbol: "ETH", term: "short", covered: false, reportedOn1099B: false, proceedsCents: 100_101, costBasisCents: 50_000, dateSold: "2025-07-11" },
  ]);
  assert.equal(boundaryRec.duplicateDisposals.length, 1);
  assert.equal(required(boundaryRec.duplicateDisposals[0], "duplicate disposal").reportedLotId, "r1");
  assert.equal(boundaryRec.proceedsMismatches.length, 1);
  assert.equal(required(boundaryRec.proceedsMismatches[0], "proceeds mismatch").reportedLotId, "r2");

  const revRec = reconcileForm1099DA([...baseLots].reverse());
  assert.deepEqual(revRec, rec, "1099-DA reconciliation must be order-invariant");


  const bOnlyRec = reconcileForm1099DA([
    { id: "x1", source: "1099-b", broker: "B", description: "BTC", symbol: "BTC", term: "short", covered: true, reportedOn1099B: true, proceedsCents: 1_000_000, costBasisCents: 500_000, dateSold: "2025-07-10" },
    { id: "x2", source: "1099-b", broker: "B", description: "BTC", symbol: "BTC", term: "short", covered: false, reportedOn1099B: false, proceedsCents: 1_000_000, costBasisCents: 500_000, dateSold: "2025-07-10" },
  ]);
  assert.equal(bOnlyRec.duplicateDisposals.length, 0);
  assert.equal(bOnlyRec.missingBasisLots.length, 0);
  return checks + 3;
}

function independentIrc86TaxableCents(
  filingStatus: FilingStatus,
  mfsLivedApartAllYear: boolean,
  grossSsCents: number,
  magiExSsCents: number,
  taxExemptIntCents: number,
  mode: RoundingMode,
): number {
  const gross = bigLine(grossSsCents, mode);
  if (gross <= 0) return 0;
  const base = filingStatus === "mfj" ? 3_200_000 : filingStatus === "mfs" && !mfsLivedApartAllYear ? 0 : 2_500_000;
  const adjBase = filingStatus === "mfj" ? 4_400_000 : filingStatus === "mfs" && !mfsLivedApartAllYear ? 0 : 3_400_000;
  const halfGross = bigRational(gross, 1n, 2n, mode);
  const provisional = halfGross + bigLine(magiExSsCents, mode) + bigLine(taxExemptIntCents, mode);
  if (provisional <= base) return 0;
  const max85 = bigRational(gross, 85n, 100n, mode);
  if (adjBase === 0) {
    return Math.min(max85, bigRational(provisional, 85n, 100n, mode));
  }
  const tier1 = Math.min(halfGross, bigRational(provisional - base, 1n, 2n, mode));
  if (provisional <= adjBase) return tier1;
  const tier1Cap = bigRational(adjBase - base, 1n, 2n, mode);
  const tier2 = bigRational(provisional - adjBase, 85n, 100n, mode);
  return Math.min(max85, Math.min(tier1, tier1Cap) + tier2);
}

function verifyIrc86SocialSecurityEndToEnd(): number {
  let checks = 0;
  for (const taxYear of [2022, 2024, 2025, 2026] as const) {
    for (const mode of MODES) {
      for (const filingStatus of STATUSES) {
        for (const mfsLivedApartAllYear of filingStatus === "mfs" ? [false, true] : [false]) {
          let prevTaxable = -1;
          for (const wages of [0, 1_000_000, 2_000_000, 3_500_000, 6_000_000, 12_000_000]) {
            const res = calculateReturn({
              taxYear,
              filingStatus,
              state: "none",
              roundingMode: mode,
              mfsLivedApartAllYear,
              w2s: wages > 0 ? [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }] : [],
              ssa1099s: [{ id: "ss", owner: "primary", box5NetBenefitsCents: 2_400_000, box6FederalTaxWithheldCents: 0 }],
              form1099Ints: [{ id: "i", payer: "B", box1InterestCents: 0, box8TaxExemptInterestCents: 200_000 }],
              form8962: {
                familySize: 1,
                region: "contiguous",
                mfsDomesticAbuseOrAbandonmentException: mfsLivedApartAllYear,
                annual: { enrollmentPremiumsCents: 1_000_000, slcspCents: 1_000_000, aptcCents: 0 },
              },
            });
            const gross = res.federal.socialSecurityGrossCents ?? 0;
            const taxable = res.federal.socialSecurityTaxableCents ?? 0;
            const expectedTaxable = independentIrc86TaxableCents(
              filingStatus,
              mfsLivedApartAllYear,
              2_400_000,
              wages,
              200_000,
              mode,
            );
            const max85 = bigRational(gross, 85n, 100n, mode);
            assert.equal(taxable, expectedTaxable, `IRC 86 oracle mismatch for ${taxYear}/${filingStatus}/${mode}/${wages}`);
            assert.ok(taxable >= 0 && taxable <= max85, `IRC 86 85% cap violated for ${taxYear}/${filingStatus}/${mode}/${wages}`);
            assert.ok(taxable >= prevTaxable, `IRC 86 monotonicity violated for ${taxYear}/${filingStatus}/${mode}/${wages}`);
            prevTaxable = taxable;



            assert.equal(
              required(res.federal.form8962, "form8962").householdIncomeCents,
              res.federal.agiCents + 200_000 + (gross - taxable),
            );
            checks++;
          }
        }
      }
    }
  }


  for (const mode of MODES) {
    const step = mode === "wholeDollar" ? 100 : 1;
    const boundarySpecs: readonly (readonly [FilingStatus, boolean, readonly number[]])[] = [
      ["single", false, [2_500_000, 3_400_000]],
      ["hoh", false, [2_500_000, 3_400_000]],
      ["mfj", false, [3_200_000, 4_400_000]],
      ["mfs", false, [0]],
      ["mfs", true, [2_500_000, 3_400_000]],
    ];
    for (const [filingStatus, mfsLivedApartAllYear, boundaries] of boundarySpecs) {
      for (const boundary of boundaries) {
        for (const offset of [-step, 0, step]) {
          const gross = boundary === 0 ? (offset > 0 ? 2 * step : 0) : 2_000_000;
          const wages = boundary === 0 ? 0 : Math.max(0, boundary + offset - gross / 2);
          if (gross === 0) continue;
          const res = calculateReturn({
            taxYear: 2025,
            filingStatus,
            state: "none",
            roundingMode: mode,
            mfsLivedApartAllYear,
            w2s: wages > 0 ? [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }] : [],
            ssa1099s: [{ id: "ss", owner: "primary", box5NetBenefitsCents: gross, box6FederalTaxWithheldCents: 0 }],
          });
          const expected = independentIrc86TaxableCents(filingStatus, mfsLivedApartAllYear, gross, wages, 0, mode);
          assert.equal(
            res.federal.socialSecurityTaxableCents ?? 0,
            expected,
            `IRC 86 boundary ${filingStatus}/${mfsLivedApartAllYear}/${mode}/${boundary}/${offset}`,
          );
          checks++;
        }
      }
    }
  }
  return checks;
}

const STATUTORY_SCH_H_THRESHOLDS_CENTS: Record<TaxYear, number> = {
  2022: 240_000,
  2023: 260_000,
  2024: 270_000,
  2025: 280_000,
  2026: 300_000,
};

const STATUTORY_OASDI_WAGE_BASE_CENTS: Record<TaxYear, number> = {
  2022: 14_700_000,
  2023: 16_020_000,
  2024: 16_860_000,
  2025: 17_610_000,
  2026: 18_450_000,
};

const STATUTORY_8615_PARAMS: Record<TaxYear, { base: number; second: number }> = {
  2022: { base: 115_000, second: 230_000 },
  2023: { base: 125_000, second: 250_000 },
  2024: { base: 130_000, second: 260_000 },
  2025: { base: 135_000, second: 270_000 },
  2026: { base: 135_000, second: 270_000 },
};

function bigProrate(amountCents: number, numeratorCents: number, denominatorCents: number, mode: RoundingMode): number {
  if (amountCents <= 0 || numeratorCents <= 0 || denominatorCents <= 0) return 0;
  const numerator = Math.min(numeratorCents, denominatorCents);
  return bigRational(amountCents, BigInt(numerator), BigInt(denominatorCents), mode);
}

function clampIndependent(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function verifyScheduleHBoundarySweeps(): number {
  let checks = 0;
  const runH = (input: TaxReturnInputDraft) => required(calculateReturn(input).federal.scheduleH, "schedule H");
  const wageBase = (taxYear: TaxYear) => required(calculateReturn({
    taxYear, filingStatus: "single", state: "none", roundingMode: "cents",
    scheduleH: { cashWagesCents: 0 },
  }).federal.scheduleH, "schedule H").wageBaseCents;

  for (const taxYear of YEARS) {
    const threshold = STATUTORY_SCH_H_THRESHOLDS_CENTS[taxYear];
    const base = STATUTORY_OASDI_WAGE_BASE_CENTS[taxYear];
    assert.equal(wageBase(taxYear), base, `OASDI wage base ${taxYear}`);
    for (const mode of MODES) {
      const offsets = mode === "cents" ? [-100, -1, 0, 1, 100] : [-100, 0, 100];
      for (const offset of offsets) {
        const cashWagesCents = threshold + offset;
        const res = calculateReturn({
          taxYear, filingStatus: "single", state: "none", roundingMode: mode,
          scheduleH: { cashWagesCents, futaApplies: true },
        });
        const h = required(res.federal.scheduleH, "schedule H");
        const linedCash = bigLine(cashWagesCents, mode);
        const exempt = linedCash < threshold;
        const expectedSsTaxable = exempt ? 0 : Math.min(linedCash, base);
        const expectedMedTaxable = exempt ? 0 : linedCash;
        const expectedSs = exempt ? 0 : bigRational(expectedSsTaxable, 124n, 1_000n, mode);
        const expectedMed = exempt ? 0 : bigRational(expectedMedTaxable, 29n, 1_000n, mode);
        const expectedFutaTaxable = Math.min(linedCash, 700_000);
        const expectedFuta = bigRational(expectedFutaTaxable, 60n, 10_000n, mode);
        assert.equal(h.thresholdCents, threshold, `Sch H threshold ${taxYear}`);
        assert.equal(h.socialSecurityMedicareExempt, exempt, `Sch H exempt ${taxYear}/${mode}/${offset}`);
        assert.equal(h.ssTaxableWagesCents, expectedSsTaxable, `Sch H SS taxable ${taxYear}/${mode}/${offset}`);
        assert.equal(h.medicareTaxableWagesCents, expectedMedTaxable, `Sch H Medicare taxable ${taxYear}/${mode}/${offset}`);
        assert.equal(h.socialSecurityTaxCents, expectedSs, `Sch H SS tax ${taxYear}/${mode}/${offset}`);
        assert.equal(h.medicareTaxCents, expectedMed, `Sch H Medicare tax ${taxYear}/${mode}/${offset}`);
        assert.equal(h.futaTaxableWagesCents, expectedFutaTaxable, `Sch H FUTA taxable ${taxYear}/${mode}/${offset}`);
        assert.equal(h.futaTaxCents, expectedFuta, `Sch H FUTA tax ${taxYear}/${mode}/${offset}`);
        assert.equal(h.totalTaxCents, expectedSs + expectedMed + expectedFuta, `Sch H total ${taxYear}/${mode}/${offset}`);
        assert.equal(res.federal.otherTaxesCents, h.totalTaxCents, `Sch H Schedule 2 other taxes ${taxYear}/${mode}/${offset}`);
        assert.deepEqual(res.invariants, []);
        checks++;
      }
    }
    const aboveBase = required(calculateReturn({
      taxYear, filingStatus: "single", state: "none", roundingMode: "cents",
      scheduleH: { cashWagesCents: base + 100_000, futaApplies: true },
    }).federal.scheduleH, "schedule H");
    assert.equal(aboveBase.ssTaxableWagesCents, base, `Sch H SS wage-base cap ${taxYear}`);
    assert.equal(aboveBase.medicareTaxableWagesCents, base + 100_000, `Sch H Medicare uncapped ${taxYear}`);
    assert.equal(aboveBase.socialSecurityTaxCents, bigRational(base, 124n, 1_000n, "cents"));
    checks++;
  }

  for (const futaWagesCents of [699_900, 699_999, 700_000, 700_001, 700_100, 2_000_000]) {
    const h = runH({
      taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents",
      scheduleH: { cashWagesCents: 1_000_000, futaWagesCents, futaApplies: true },
    });
    const expectedTaxable = Math.min(futaWagesCents, 700_000);
    assert.equal(h.futaTaxableWagesCents, expectedTaxable, `Sch H FUTA cap ${futaWagesCents}`);
    assert.equal(h.futaTaxCents, bigRational(expectedTaxable, 60n, 10_000n, "cents"), `Sch H FUTA cap tax ${futaWagesCents}`);
    checks++;
  }

  for (const [creditBps, expectedNetBps] of [[0, 600], [270, 330], [539, 61], [540, 60], [600, 60]] as const) {
    const h = runH({
      taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents",
      scheduleH: { cashWagesCents: 500_000, futaWagesCents: 500_000, futaApplies: true, stateUnemploymentCreditRateBps: creditBps },
    });
    assert.equal(h.futaNetRateBps, expectedNetBps, `Sch H FUTA net bps credit ${creditBps}`);
    assert.equal(h.futaTaxCents, bigRational(500_000, BigInt(expectedNetBps), 10_000n, "cents"), `Sch H FUTA net tax credit ${creditBps}`);
    checks++;
  }

  const perEmployeeCases: readonly (readonly [readonly number[], boolean, number, number, number])[] = [
    [[100_000, 100_000, 100_000], true, 0, 0, 300_000],
    [[279_900, 100], true, 0, 0, 280_000],
    [[280_000, 99_900], false, 280_000, 280_000, 379_900],
    [[800_000, 800_000], false, 1_600_000, 1_600_000, 1_400_000],
  ];
  for (const [employeeWages, expectedExempt, expectedSsTaxable, expectedMedTaxable, expectedFutaTaxable] of perEmployeeCases) {
    const h = runH({
      taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents",
      scheduleH: {
        cashWagesCents: employeeWages.reduce((sum, wages) => sum + wages, 0),
        employees: employeeWages.map((cashWagesCents) => ({ cashWagesCents, futaWagesCents: cashWagesCents })),
      },
    });
    const expectedSs = expectedExempt ? 0 : bigRational(expectedSsTaxable, 124n, 1_000n, "cents");
    const expectedMed = expectedExempt ? 0 : bigRational(expectedMedTaxable, 29n, 1_000n, "cents");
    assert.equal(h.socialSecurityMedicareExempt, expectedExempt, `Sch H per-employee exempt ${employeeWages}`);
    assert.equal(h.ssTaxableWagesCents, expectedSsTaxable, `Sch H per-employee SS taxable ${employeeWages}`);
    assert.equal(h.medicareTaxableWagesCents, expectedMedTaxable, `Sch H per-employee Medicare taxable ${employeeWages}`);
    assert.equal(h.socialSecurityTaxCents, expectedSs, `Sch H per-employee SS tax ${employeeWages}`);
    assert.equal(h.medicareTaxCents, expectedMed, `Sch H per-employee Medicare tax ${employeeWages}`);
    assert.equal(h.futaTaxableWagesCents, expectedFutaTaxable, `Sch H per-employee FUTA taxable ${employeeWages}`);
    checks++;
  }

  const withoutH = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" });
  for (const mode of MODES) {
    for (const fitWithheldCents of [0, 1, 10_000]) {
      if (mode === "wholeDollar" && fitWithheldCents === 1) continue;
      const res = calculateReturn({
        taxYear: 2025, filingStatus: "single", state: "none", roundingMode: mode,
        scheduleH: {
          cashWagesCents: 1_000_000,
          futaApplies: true,
          federalIncomeTaxWithheldCents: fitWithheldCents,
          socialSecurityMedicareWithheldCents: 99_900,
        },
      });
      const h = required(res.federal.scheduleH, "schedule H");
      const linedFit = bigLine(fitWithheldCents, mode);
      assert.equal(h.federalIncomeTaxWithheldCents, linedFit, `Sch H FIT withheld ${mode}/${fitWithheldCents}`);
      assert.equal(h.totalTaxCents, h.socialSecurityTaxCents + h.medicareTaxCents + h.futaTaxCents + linedFit, `Sch H total includes FIT withheld ${mode}/${fitWithheldCents}`);
      assert.equal(h.netTaxCents, h.totalTaxCents, `Sch H SS/Medicare withheld never offsets total ${mode}/${fitWithheldCents}`);
      assert.equal(res.federal.totalPaymentsCents, withoutH.federal.totalPaymentsCents, `Sch H FIT withheld never credited to totalPayments ${mode}/${fitWithheldCents}`);
      assert.equal(res.federal.otherTaxesCents, h.totalTaxCents, `Sch H Schedule 2 Line 9 flow ${mode}/${fitWithheldCents}`);
      checks++;
    }
  }
  return checks;
}

interface Q1099Spec {
  gross: number;
  earnings: number;
  qualified: number;
  creditClaimed: number;
  penaltyException: number;
  rollover: number;
  priorRollover: number;
  accountType?: "529" | "coverdell" | "rothRolled529";
}

function expected1099QForm(spec: Q1099Spec, taxYear: TaxYear, mode: RoundingMode, remainingAnnual: number, remainingLifetime: number) {
  const gross = bigLine(spec.gross, mode);
  const earnings = bigLine(spec.earnings, mode);
  const qualifiedNet = Math.max(0, bigLine(spec.qualified, mode) - bigLine(spec.creditClaimed, mode));
  const is529 = spec.accountType === undefined || spec.accountType === "529" || spec.accountType === "rothRolled529";
  const eligible = taxYear >= 2024 && is529
    ? Math.min(bigLine(spec.rollover, mode), remainingAnnual, remainingLifetime)
    : 0;
  const excluded = Math.min(gross, qualifiedNet + eligible);
  const taxable = gross <= 0 || earnings <= 0 ? 0 : bigRational(earnings, BigInt(gross - excluded), BigInt(gross), mode);
  const penaltyBase = Math.max(0, taxable - bigLine(spec.penaltyException, mode));
  const additional = bigRational(penaltyBase, 1n, 10n, mode);
  return { eligible, taxable, additional, qualifiedNet };
}

function verifyForm1099QBoundarySweeps(): number {
  let checks = 0;
  const qSpec = (overrides: Partial<Q1099Spec>): Q1099Spec => ({
    gross: 2_000_000, earnings: 400_000, qualified: 0, creditClaimed: 0,
    penaltyException: 0, rollover: 0, priorRollover: 0, ...overrides,
  });
  const runQ = (taxYear: TaxYear, mode: RoundingMode, specs: readonly Q1099Spec[], filingStatus: FilingStatus = "single") => calculateReturn({
    taxYear, filingStatus, state: "none", roundingMode: mode,
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    form1099Qs: specs.map((spec) => ({
      ...(spec.accountType ? { accountType: spec.accountType } : {}),
      box1GrossDistributionCents: spec.gross,
      box2EarningsCents: spec.earnings,
      qualifiedEducationExpensesCents: spec.qualified,
      educationCreditClaimedExpensesCents: spec.creditClaimed,
      penaltyExceptionAmountCents: spec.penaltyException,
      rothRolloverCents: spec.rollover,
      priorRothRolloverCents: spec.priorRollover,
    })),
  });
  const qFormAt = (res: ReturnType<typeof runQ>, index = 0) => {
    const q = required(res.federal.form1099Q, "form 1099-Q");
    return required(q.forms[index], `1099-Q form ${index}`);
  };

  for (const mode of MODES) {
    const offsets = mode === "cents" ? [-100, -1, 0, 1, 100] : [-100, 0, 100];
    for (const qualifiedOffset of offsets) {
      const spec = qSpec({ qualified: 1_000_000 + qualifiedOffset, creditClaimed: 200_000 });
      const expected = expected1099QForm(spec, 2025, mode, 700_000, 3_500_000);
      const res = runQ(2025, mode, [spec]);
      const form = qFormAt(res);
      assert.equal(form.qualifiedEducationExpensesCents, expected.qualifiedNet, `1099-Q qualified net ${mode}/${qualifiedOffset}`);
      assert.equal(form.taxableEarningsCents, expected.taxable, `1099-Q prorated taxable ${mode}/${qualifiedOffset}`);
      assert.equal(form.additionalTaxCents, expected.additional, `1099-Q 10% additional tax ${mode}/${qualifiedOffset}`);
      assert.equal(required(res.federal.form1099Q, "form 1099-Q").totalTaxableEarningsCents, expected.taxable);
      assert.equal(res.federal.otherTaxesCents, expected.additional, `1099-Q Schedule 2 Line 8 flow ${mode}/${qualifiedOffset}`);
      assert.deepEqual(res.invariants, []);
      checks++;
    }
    for (const penaltyOffset of [-1, 0, 1]) {
      if (mode === "wholeDollar" && penaltyOffset !== 0) continue;
      const base = expected1099QForm(qSpec({ qualified: 800_000 }), 2025, mode, 700_000, 3_500_000);
      const spec = qSpec({ qualified: 800_000, penaltyException: base.taxable + penaltyOffset });
      const expected = expected1099QForm(spec, 2025, mode, 700_000, 3_500_000);
      const form = qFormAt(runQ(2025, mode, [spec]));
      assert.equal(form.taxableEarningsCents, expected.taxable, `1099-Q penalty-base taxable ${mode}/${penaltyOffset}`);
      assert.equal(form.additionalTaxCents, expected.additional, `1099-Q penalty exception boundary ${mode}/${penaltyOffset}`);
      checks++;
    }
    const oddSpec = qSpec({ gross: 1_000_001, earnings: 333_333, qualified: 500_049, creditClaimed: 49, penaltyException: 12_345 });
    const oddExpected = expected1099QForm(oddSpec, 2025, mode, 700_000, 3_500_000);
    const oddForm = qFormAt(runQ(2025, mode, [oddSpec]));
    assert.equal(oddForm.taxableEarningsCents, oddExpected.taxable, `1099-Q odd-cent proration ${mode}`);
    assert.equal(oddForm.additionalTaxCents, oddExpected.additional, `1099-Q odd-cent 10% tax ${mode}`);
    checks++;
  }

  const withoutQ = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents", w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }] });
  const flowSpec = qSpec({ qualified: 800_000, penaltyException: 40_000 });
  const flowExpected = expected1099QForm(flowSpec, 2025, "cents", 700_000, 3_500_000);
  const flowRes = calculateReturn({
    taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    form1099Qs: [{ box1GrossDistributionCents: flowSpec.gross, box2EarningsCents: flowSpec.earnings, qualifiedEducationExpensesCents: flowSpec.qualified, penaltyExceptionAmountCents: flowSpec.penaltyException }],
  });
  assert.equal(flowRes.federal.otherIncomeCents - withoutQ.federal.otherIncomeCents, flowExpected.taxable, "1099-Q taxable earnings flow to other income");
  assert.equal(flowRes.federal.otherTaxesCents - withoutQ.federal.otherTaxesCents, flowExpected.additional, "1099-Q additional tax flow to other taxes");
  checks++;

  const annualSpecs = [qSpec({ gross: 1_000_000, earnings: 500_000, rollover: 500_000 }), qSpec({ gross: 1_000_000, earnings: 500_000, rollover: 500_000, accountType: "rothRolled529" })];
  const annualRes = runQ(2025, "cents", annualSpecs);
  let remainingAnnual = 700_000;
  let remainingLifetime = 3_500_000;
  annualSpecs.forEach((spec, index) => {
    const expected = expected1099QForm(spec, 2025, "cents", remainingAnnual, remainingLifetime);
    const form = qFormAt(annualRes, index);
    assert.equal(form.eligibleRothRolloverCents, expected.eligible, `1099-Q annual Roth cap form ${index}`);
    assert.equal(form.excessRothRolloverCents, (spec.rollover) - expected.eligible, `1099-Q annual Roth excess form ${index}`);
    assert.equal(form.taxableEarningsCents, expected.taxable, `1099-Q annual Roth taxable form ${index}`);
    remainingAnnual -= expected.eligible;
    remainingLifetime -= expected.eligible;
  });
  checks++;

  const lifetimeSpec = qSpec({ rollover: 500_000, priorRollover: 3_499_900 });
  const lifetimeExpected = expected1099QForm(lifetimeSpec, 2025, "cents", 700_000, 100);
  const lifetimeForm = qFormAt(runQ(2025, "cents", [lifetimeSpec]));
  assert.equal(lifetimeForm.eligibleRothRolloverCents, lifetimeExpected.eligible, "1099-Q lifetime Roth $1 remainder boundary");
  assert.equal(lifetimeForm.taxableEarningsCents, lifetimeExpected.taxable, "1099-Q lifetime Roth taxable");
  checks++;

  const seededSpecs = [0, 3_000_000, 3_000_000].map((priorRollover) =>
    qSpec({ gross: 1_000_000, earnings: 500_000, rollover: 500_000, priorRollover }));
  const seededRes = runQ(2025, "cents", seededSpecs);
  assert.equal(qFormAt(seededRes, 0).eligibleRothRolloverCents, 500_000, "1099-Q repeated lifetime prior seeds once before requests");
  assert.equal(qFormAt(seededRes, 1).eligibleRothRolloverCents, 0, "1099-Q prior rollover caps later forms");
  checks++;

  for (const [taxYear, spec, expectedEligible] of [
    [2023, qSpec({ rollover: 500_000 }), 0],
    [2024, qSpec({ rollover: 500_000, accountType: "coverdell" }), 0],
    [2024, qSpec({ rollover: 500_000 }), 500_000],
  ] as const) {
    const form = qFormAt(runQ(taxYear, "cents", [spec]));
    assert.equal(form.eligibleRothRolloverCents, expectedEligible, `1099-Q Roth eligibility ${taxYear}/${spec.accountType ?? "529"}`);
    checks++;
  }

  for (const filingStatus of ["single", "mfs", "hoh"] as const) {
    const res = calculateReturn({
      taxYear: 2025, filingStatus, state: "none", roundingMode: "cents",
      form1099Qs: [{ owner: "spouse", box1GrossDistributionCents: 1_000_000, box2EarningsCents: 500_000 }],
    });
    assert.equal(res.federal.form1099Q, undefined, `1099-Q spouse excluded on ${filingStatus}`);
    checks++;
  }
  for (const filingStatus of ["mfj"] as const) {
    const res = calculateReturn({
      taxYear: 2025, filingStatus, state: "none", roundingMode: "cents",
      form1099Qs: [{ owner: "spouse", box1GrossDistributionCents: 1_000_000, box2EarningsCents: 500_000 }],
    });
    assert.equal(required(res.federal.form1099Q, "form 1099-Q").totalTaxableEarningsCents, 500_000, "1099-Q spouse included on MFJ");
    checks++;
  }
  const mfsPrimary = runQ(2025, "cents", [qSpec({})], "mfs");
  assert.ok(mfsPrimary.federal.form1099Q !== undefined, "1099-Q primary included on MFS");
  checks++;
  return checks;
}

function independent8615WorksheetPref(args: {
  qd: number;
  ncg: number;
  line1: number;
  line2: number;
  line3: number;
  line5: number;
  base: number;
  second: number;
  direct: number;
  agi: number;
  worksheet3Deduction: number;
  mode: RoundingMode;
}): { qdInLine5: number; ncgInLine5: number } {
  const prefTotal = args.qd + args.ncg;
  if (prefTotal <= 0 || args.line5 <= 0) return { qdInLine5: 0, ncgInLine5: 0 };
  if (args.line5 < args.line3) {
    const directQd = bigProrate(args.direct, args.qd, prefTotal, args.mode);
    const qdAfter = Math.max(0, args.qd - directQd);
    const ncgAfter = Math.max(0, args.ncg - args.direct + directQd);
    const line15 = args.agi > 0 ? bigProrate(args.worksheet3Deduction, prefTotal, args.agi, args.mode) : 0;
    const qdShare = bigProrate(line15, args.qd, prefTotal, args.mode);
    const qdInLine5 = clampIndependent(qdAfter - qdShare, 0, args.line5);
    const ncgInLine5 = clampIndependent(ncgAfter - line15 + qdShare, 0, args.line5 - qdInLine5);
    return { qdInLine5, ncgInLine5 };
  }
  if (args.line2 <= args.second) {
    const qdInLine5 = clampIndependent(args.qd - bigProrate(args.second, args.qd, args.line1, args.mode), 0, args.line5);
    const ncgInLine5 = clampIndependent(args.ncg - bigProrate(args.second, args.ncg, args.line1, args.mode), 0, args.line5 - qdInLine5);
    return { qdInLine5, ncgInLine5 };
  }
  const directQd = bigProrate(args.direct, args.qd, prefTotal, args.mode);
  const qdAfter = Math.max(0, args.qd - directQd);
  const ncgAfter = Math.max(0, args.ncg - args.direct + directQd);
  const qdInLine5 = clampIndependent(qdAfter - bigProrate(args.base, args.qd, args.line1, args.mode), 0, args.line5);
  const ncgNumerator = Math.min(args.ncg, Math.max(0, args.line1 - args.qd));
  const ncgInLine5 = clampIndependent(ncgAfter - bigProrate(args.base, ncgNumerator, args.line1, args.mode), 0, args.line5 - qdInLine5);
  return { qdInLine5, ncgInLine5 };
}

function assert8615Algebra(res: ReturnType<typeof calculateReturn>, mode: RoundingMode): void {
  const f = required(res.federal.form8615, "form8615");
  assert.deepEqual(res.invariants, []);
  assert.ok(f.line18FinalTaxCents >= f.line17RegularTaxOnLine4Cents, "8615 Line 18 floors at regular tax");
  if (f.applies && !f.parentInfoMissing) {
    assert.equal(f.line18FinalTaxCents, Math.max(f.line16Line13PlusLine15Cents, f.line17RegularTaxOnLine4Cents), "8615 Line 18 parent max law");
    assert.equal(f.line8ParentPlusChildrenTaxableIncomeCents, f.line5NetUnearnedIncomeCents + f.line6ParentTaxableIncomeCents + f.line7OtherChildrenNetUnearnedIncomeCents, "8615 Line 8 sum");
    assert.equal(f.line11TentativeParentTaxCents, Math.max(0, f.line9TaxOnLine8Cents - f.line10ParentTaxOnLine6Cents), "8615 Line 11 difference");
    assert.equal(f.line12aNetUnearnedPlusOtherChildrenCents, f.line5NetUnearnedIncomeCents + f.line7OtherChildrenNetUnearnedIncomeCents, "8615 Line 12a sum");
    const expected13 = f.line12aNetUnearnedPlusOtherChildrenCents > 0
      ? bigRational(f.line11TentativeParentTaxCents, BigInt(f.line12bChildShareNumeratorCents), BigInt(f.line12bChildShareDenominatorCents), mode)
      : 0;
    assert.equal(f.line13AllocableParentalTaxCents, expected13, "8615 Line 13 BigInt proration");
  } else {
    assert.equal(f.line18FinalTaxCents, f.line17RegularTaxOnLine4Cents, "8615 Line 18 fallback to regular tax");
  }
  assert.equal(f.line14ChildTaxAtChildRateBaseCents, Math.max(0, f.line4ChildTaxableIncomeCents - f.line5NetUnearnedIncomeCents), "8615 Line 14");
  assert.equal(f.line16Line13PlusLine15Cents, f.line13AllocableParentalTaxCents + f.line15TaxOnLine14Cents, "8615 Line 16 sum");
  assert.equal(res.federal.ordinaryTaxCents + res.federal.preferentialTaxCents, res.federal.incomeTaxCents, "8615 ordinary plus preferential conservation");
  assert.equal(res.federal.incomeTaxCents, f.line18FinalTaxCents, "8615 Line 18 flows to income tax");
  assert.ok(f.childPreferentialInNetUnearnedCents >= 0 && f.childPreferentialInNetUnearnedCents <= f.line5NetUnearnedIncomeCents, "8615 preferential-in-line-5 bounds");
  assert.equal(f.childPreferentialInNetUnearnedCents, f.childQualifiedDividendsInNetUnearnedCents + f.childNetCapitalGainInNetUnearnedCents, "8615 preferential split sum");
}

function verifyForm8615BoundarySweeps(): number {
  let checks = 0;
  type Form8615Input = NonNullable<TaxReturnInputDraft["form8615"]>;
  const parentComplete = (extra: Partial<Form8615Input> = {}): Form8615Input => ({
    childSubjectToKiddieTax: true,
    parentFilingStatus: "mfj",
    parentTaxableIncomeCents: 10_000_000,
    ...extra,
  });
  const childInput = (
    taxYear: TaxYear,
    interestCents: number,
    form8615: Form8615Input,
    mode: RoundingMode,
    extra: Partial<TaxReturnInputDraft> = {},
  ): TaxReturnInputDraft => ({
    taxYear,
    filingStatus: "single",
    primaryClaimable: true,
    roundingMode: mode,
    state: "none",
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }],
    form8615,
    ...extra,
  });

  for (const taxYear of YEARS) {
    const { base, second } = STATUTORY_8615_PARAMS[taxYear];
    for (const offset of [-100, -1, 0, 1, 2, 100]) {
      const res = calculateReturn(childInput(taxYear, second + offset, parentComplete(), "cents"));
      const f = required(res.federal.form8615, "form8615");
      assert.equal(f.baseAmountCents, base, `8615 base ${taxYear}`);
      assert.equal(f.secondThresholdCents, second, `8615 second threshold ${taxYear}`);
      const expectedLine1 = second + offset;
      const expectedApplies = expectedLine1 > second;
      assert.equal(f.line1UnearnedIncomeCents, expectedLine1, `8615 Line 1 ${taxYear}/${offset}`);
      assert.equal(f.applies, expectedApplies, `8615 applies boundary ${taxYear}/${offset}`);
      assert.equal(f.line5NetUnearnedIncomeCents, Math.min(Math.max(0, expectedLine1 - second), f.line4ChildTaxableIncomeCents), `8615 Line 5 boundary ${taxYear}/${offset}`);
      assert8615Algebra(res, "cents");
      checks++;
    }
  }

  const worksheetCases: readonly { label: string; input: TaxReturnInputDraft; qd: number; ncg: number; direct: number; agi: number; worksheet3Deduction: number }[] = [
    {
      label: "worksheet1",
      input: childInput(2025, 300_000, parentComplete({ parentQualifiedDividendsAndLtcgCents: 2_000_000 }), "cents", {
        form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 900_000 }],
      }),
      qd: 900_000, ncg: 0, direct: 0, agi: 1_500_000, worksheet3Deduction: 1_350_000,
    },
    {
      label: "worksheet2",
      input: childInput(2025, 400_000, parentComplete({ itemizedDeductionsDirectlyConnectedCents: 200_000 }), "cents", {
        form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 900_000, box2aCapitalGainDistCents: 300_000 }],
        scheduleA: { otherItemizedCents: 200_000 },
      }),
      qd: 900_000, ncg: 300_000, direct: 200_000, agi: 1_600_000, worksheet3Deduction: 0,
    },
    {
      label: "worksheet3",
      input: childInput(2025, 1_000_000, parentComplete(), "cents", {
        form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: 600_000, box1bQualifiedDividendsCents: 600_000, box2aCapitalGainDistCents: 400_000 }],
        scheduleA: { otherItemizedCents: 1_000_000 },
      }),
      qd: 600_000, ncg: 400_000, direct: 0, agi: 2_000_000, worksheet3Deduction: 1_000_000,
    },
  ];
  for (const worksheetCase of worksheetCases) {
    const res = calculateReturn(worksheetCase.input);
    const f = required(res.federal.form8615, "form8615");
    const expected = independent8615WorksheetPref({
      qd: worksheetCase.qd,
      ncg: worksheetCase.ncg,
      line1: f.line1UnearnedIncomeCents,
      line2: f.line2StandardOrItemizedBaseCents,
      line3: f.line3ExcessUnearnedIncomeCents,
      line5: f.line5NetUnearnedIncomeCents,
      base: f.baseAmountCents,
      second: f.secondThresholdCents,
      direct: worksheetCase.direct,
      agi: worksheetCase.agi,
      worksheet3Deduction: worksheetCase.worksheet3Deduction,
      mode: "cents",
    });
    assert.equal(f.childQualifiedDividendsInNetUnearnedCents, expected.qdInLine5, `8615 ${worksheetCase.label} QD proration`);
    assert.equal(f.childNetCapitalGainInNetUnearnedCents, expected.ncgInLine5, `8615 ${worksheetCase.label} NCG proration`);
    assert8615Algebra(res, "cents");
    checks++;
  }

  const fullVsCapped = calculateReturn(childInput(2025, 2_000_000, parentComplete({ parentTaxableIncomeCents: 0, parentQualifiedDividendsAndLtcgCents: 2_000_000 }), "cents"));
  const fullF = required(fullVsCapped.federal.form8615, "form8615");
  assert.equal(fullF.line6ParentTaxableIncomeCents, 0);
  assert.equal(fullF.line8ParentPlusChildrenTaxableIncomeCents, fullF.line5NetUnearnedIncomeCents, "8615 Line 8 with zero parent taxable");
  assert.equal(fullF.parentPlusChildPreferentialOnLine8Cents, Math.min(fullF.line8ParentPlusChildrenTaxableIncomeCents, 2_000_000 + fullF.childPreferentialInNetUnearnedCents), "8615 Line 9 uses full parent preferential income");
  assert.equal(fullF.line10ParentTaxOnLine6Cents, 0, "8615 Line 10 capped at zero parent taxable");
  assert8615Algebra(fullVsCapped, "cents");
  checks++;

  const cappedParent = calculateReturn(childInput(2025, 2_000_000, parentComplete({ parentFilingStatus: "single", parentTaxableIncomeCents: 6_000_000, parentQualifiedDividendsAndLtcgCents: 10_000_000 }), "cents"));
  const cappedF = required(cappedParent.federal.form8615, "form8615");
  assert.equal(cappedF.line6ParentTaxableIncomeCents, 6_000_000);
  assert.equal(cappedF.parentPlusChildPreferentialOnLine8Cents, Math.min(cappedF.line8ParentPlusChildrenTaxableIncomeCents, 10_000_000 + cappedF.childPreferentialInNetUnearnedCents), "8615 Line 9 full parent preferential with capped parent taxable");
  assert.ok(cappedF.line10ParentTaxOnLine6Cents <= cappedF.line9TaxOnLine8Cents, "8615 Line 10 does not exceed Line 9");
  assert8615Algebra(cappedParent, "cents");
  checks++;

  const siblingRes = calculateReturn(childInput(2025, 2_000_000, parentComplete({ parentTaxableIncomeCents: 12_000_000, otherChildrenNetUnearnedIncomeCents: 1_230_000 }), "cents"));
  assert8615Algebra(siblingRes, "cents");
  const siblingF = required(siblingRes.federal.form8615, "form8615");
  assert.equal(siblingF.line12bChildShareNumeratorCents, siblingF.line5NetUnearnedIncomeCents);
  assert.equal(siblingF.line12bChildShareDenominatorCents, siblingF.line5NetUnearnedIncomeCents + 1_230_000);
  checks++;

  for (const mode of MODES) {
    let prevLine18 = -1;
    for (const parentTaxableCents of [0, 5_000_000, 10_000_000, 20_000_000, 30_000_000]) {
      const res = calculateReturn(childInput(2025, mode === "wholeDollar" ? 2_000_049 : 2_000_000, parentComplete({ parentTaxableIncomeCents: mode === "wholeDollar" ? parentTaxableCents + 37 : parentTaxableCents }), mode));
      const f = required(res.federal.form8615, "form8615");
      assert.ok(f.line18FinalTaxCents >= prevLine18, `8615 Line 18 monotone in parent taxable ${mode}`);
      prevLine18 = f.line18FinalTaxCents;
      assert8615Algebra(res, mode);
      if (mode === "wholeDollar") {
        for (const [field, value] of Object.entries(f)) {
          if (field.endsWith("Cents") && typeof value === "number") assert.equal(Math.abs(value) % 100, 0, `8615 whole-dollar integrality ${field}`);
        }
        assert.equal(Math.abs(res.federal.incomeTaxCents) % 100, 0, "8615 whole-dollar income tax integrality");
        assert.equal(Math.abs(res.federal.ordinaryTaxCents) % 100, 0, "8615 whole-dollar ordinary integrality");
        assert.equal(Math.abs(res.federal.preferentialTaxCents) % 100, 0, "8615 whole-dollar preferential integrality");
      }
      checks++;
    }
  }
  return checks;
}

type Tips8919Owner = "primary" | "spouse";

interface Tips4137Spec {
  owner: Tips8919Owner;
  cashCents: number;
  reportedCents: number;
  under20Cents: number;
  allocatedCents: number;
}

interface Wages8919Spec {
  owner: Tips8919Owner;
  amountCents: number;
  reasonCode: "A" | "C" | "G" | "H";
}

interface Tips8919W2Spec {
  owner: Tips8919Owner;
  box1Cents: number;
  box3Cents: number;
  box7Cents: number;
  box5Cents: number;
}

interface Tips8919CaseSpec {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  w2s: readonly Tips8919W2Spec[];
  tips: readonly Tips4137Spec[];
  wages8919: readonly Wages8919Spec[];
  seProfitCents?: Partial<Record<Tips8919Owner, number>>;
  has4137?: boolean;
  has8919?: boolean;
}

const STATUTORY_ADDITIONAL_MEDICARE_THRESHOLDS_CENTS: Record<FilingStatus, number> = {
  single: 20_000_000,
  hoh: 20_000_000,
  mfj: 25_000_000,
  mfs: 12_500_000,
};

function assertTips8919Case(spec: Tips8919CaseSpec): void {
  const { taxYear, filingStatus, mode } = spec;
  const wageBaseCents = STATUTORY_OASDI_WAGE_BASE_CENTS[taxYear];
  const has4137 = spec.has4137 ?? spec.tips.length > 0;
  const has8919 = spec.has8919 ?? spec.wages8919.length > 0;
  const spouseIncluded =
    filingStatus === "mfj" && [...spec.tips, ...spec.wages8919].some((entry) => entry.owner === "spouse");
  const owners: readonly Tips8919Owner[] = spouseIncluded ? ["primary", "spouse"] : ["primary"];
  const line = (cents: number): number => bigLine(cents, mode);
  const sum = (values: readonly number[]): number => values.reduce((acc, value) => acc + value, 0);

  interface OwnerExpected {
    owner: Tips8919Owner;
    line4: number;
    line6Tips: number;
    line8Of4137: number;
    line9Of4137: number;
    line10Of4137: number;
    ss4137: number;
    med4137: number;
    wages8919Line6: number;
    line8Of8919: number;
    line9Of8919: number;
    line10Of8919: number;
    ss8919: number;
    med8919: number;
    seNet: number;
    seTax: number;
  }
  const expectedOwners: OwnerExpected[] = owners.map((owner) => {
    const ownerW2s = spec.w2s.filter((w) => w.owner === owner);
    const linedBox3 = line(sum(ownerW2s.map((w) => w.box3Cents)));
    const linedBox7 = line(sum(ownerW2s.map((w) => w.box7Cents)));
    const line8Of4137 = line(linedBox3 + linedBox7);
    const ownerTips = spec.tips.filter((t) => t.owner === owner);
    const line1 = line(sum(ownerTips.map((t) => t.cashCents)));
    const line2 = line(sum(ownerTips.map((t) => t.reportedCents)));
    const line3 = Math.max(0, line1 - line2);
    const line4 = line(line3 + line(sum(ownerTips.map((t) => t.allocatedCents))));
    const line5 = line(sum(ownerTips.map((t) => t.under20Cents)));
    const line6Tips = Math.max(0, line4 - line5);
    const line9Of4137 = Math.max(0, wageBaseCents - line8Of4137);
    const line10Of4137 = has4137 ? Math.min(line6Tips, line9Of4137) : 0;
    const ss4137 = bigRational(line10Of4137, 62n, 1_000n, mode);
    const med4137 = bigRational(line6Tips, 145n, 10_000n, mode);
    const wages8919Line6 = line(sum(spec.wages8919.filter((w) => w.owner === owner).map((w) => w.amountCents)));
    const line8Of8919 = line(line8Of4137 + line10Of4137);
    const line9Of8919 = Math.max(0, wageBaseCents - line8Of8919);
    const line10Of8919 = has8919 ? Math.min(wages8919Line6, line9Of8919) : 0;
    const ss8919 = bigRational(line10Of8919, 62n, 1_000n, mode);
    const med8919 = bigRational(wages8919Line6, 145n, 10_000n, mode);
    const profitLined = line(spec.seProfitCents?.[owner] ?? 0);
    const rawSeNet = profitLined > 0 ? bigRational(profitLined, 9_235n, 10_000n, mode) : 0;
    const seNet = rawSeNet >= 40_000 ? rawSeNet : 0;
    const priorSsCents = line(sum(ownerW2s.map((w) => w.box3Cents + w.box7Cents)) + line10Of4137 + line10Of8919);
    const seOasdiBase = Math.min(seNet, Math.max(0, wageBaseCents - priorSsCents));
    const seTax = seNet > 0 ? bigRational(seOasdiBase, 124n, 1_000n, mode) + bigRational(seNet, 29n, 1_000n, mode) : 0;
    return {
      owner,
      line4,
      line6Tips,
      line8Of4137,
      line9Of4137,
      line10Of4137,
      ss4137,
      med4137,
      wages8919Line6,
      line8Of8919,
      line9Of8919,
      line10Of8919,
      ss8919,
      med8919,
      seNet,
      seTax,
    };
  });

  const expected4137Total = has4137 ? line(sum(expectedOwners.map((o) => o.ss4137 + o.med4137))) : 0;
  const expected8919Total = has8919 ? line(sum(expectedOwners.map((o) => o.ss8919 + o.med8919))) : 0;
  const expectedOtherTaxes = expected4137Total + expected8919Total;
  const expectedSeNet = sum(expectedOwners.map((o) => o.seNet));
  const expectedSeTax = sum(expectedOwners.map((o) => o.seTax));
  const includedW2s = spec.w2s.filter((w) => owners.includes(w.owner));
  const combinedMedicareWages =
    line(sum(includedW2s.map((w) => w.box5Cents))) +
    (has4137 ? line(sum(expectedOwners.map((o) => o.line6Tips))) : 0) +
    (has8919 ? line(sum(expectedOwners.map((o) => o.wages8919Line6))) : 0);
  const thresholdCents = STATUTORY_ADDITIONAL_MEDICARE_THRESHOLDS_CENTS[filingStatus];
  const expectedAdditionalMedicare =
    bigRational(Math.max(0, combinedMedicareWages - thresholdCents), 9n, 1_000n, mode) +
    bigRational(Math.max(0, expectedSeNet - Math.max(0, thresholdCents - combinedMedicareWages)), 9n, 1_000n, mode);
  const expectedWages =
    line(sum(includedW2s.map((w) => w.box1Cents))) +
    (has4137 ? sum(expectedOwners.map((o) => o.line4)) : 0) +
    (has8919 ? sum(expectedOwners.map((o) => o.wages8919Line6)) : 0);

  const res = calculateReturn({
    taxYear,
    filingStatus,
    state: "none",
    roundingMode: mode,
    w2s: spec.w2s.map((w, index) => ({
      id: `tips8919-w2-${index}`,
      owner: w.owner,
      employer: "Employer",
      box1WagesCents: w.box1Cents,
      box2FedWithheldCents: 0,
      box3SsWagesCents: w.box3Cents,
      box7SocialSecurityTipsCents: w.box7Cents,
      box5MedicareWagesCents: w.box5Cents,
    })),
    ...(spec.seProfitCents
      ? {
          scheduleCNetProfitCents: spec.seProfitCents.primary ?? 0,
          scheduleCOwner: "primary" as const,
          spouseScheduleCNetProfitCents: spec.seProfitCents.spouse ?? 0,
        }
      : {}),
    ...(has4137
      ? {
          form4137: {
            employers: spec.tips.map((t) => ({
              employerName: "Tip Employer",
              owner: t.owner,
              cashTipsReceivedCents: t.cashCents,
              tipsReportedToEmployerCents: t.reportedCents,
              tipsUnder20MonthlyCents: t.under20Cents,
              allocatedTipsCents: t.allocatedCents,
            })),
          },
        }
      : {}),
    ...(has8919
      ? {
          form8919: {
            employers: spec.wages8919.map((w) => ({
              employerName: "Misclassifying Employer",
              reasonCode: w.reasonCode,
              totalWagesCents: w.amountCents,
              owner: w.owner,
            })),
          },
        }
      : {}),
  });
  const fed = res.federal;
  const label = `${taxYear}/${filingStatus}/${mode}`;
  assert.deepEqual(res.invariants, [], `4137/8919 invariants ${label}`);
  if (has4137) {
    const form = required(fed.form4137, "form4137");
    assert.deepEqual(
      form.owners.map((o) => o.owner),
      expectedOwners.map((o) => o.owner),
      `4137 owners ${label}`,
    );
    form.owners.forEach((actual, index) => {
      const expected = required(expectedOwners[index], "expected owner");
      assert.equal(actual.line4TotalTipsCents, expected.line4, `4137 Line 4 ${label}/${expected.owner}`);
      assert.equal(actual.line6MedicareTaxableTipsCents, expected.line6Tips, `4137 Line 6 ${label}/${expected.owner}`);
      assert.equal(actual.line7SocialSecurityWageBaseCents, wageBaseCents, `4137 Line 7 ${label}/${expected.owner}`);
      assert.equal(actual.line8SsWagesAndTipsBeforeCents, expected.line8Of4137, `4137 Line 8 ${label}/${expected.owner}`);
      assert.equal(actual.line9RemainingSocialSecurityWageBaseCents, expected.line9Of4137, `4137 Line 9 ${label}/${expected.owner}`);
      assert.equal(actual.line10SsTaxableTipsCents, expected.line10Of4137, `4137 Line 10 ${label}/${expected.owner}`);
      assert.equal(actual.line11SsTaxCents, expected.ss4137, `4137 Line 11 6.2% ${label}/${expected.owner}`);
      assert.equal(actual.line12MedicareTaxCents, expected.med4137, `4137 Line 12 1.45% ${label}/${expected.owner}`);
      assert.equal(actual.line13TotalTaxCents, expected.ss4137 + expected.med4137, `4137 Line 13 ${label}/${expected.owner}`);
      assert.equal(actual.unreportedTipsIncomeCents, expected.line4, `4137 income Line 4 ${label}/${expected.owner}`);
    });
    assert.equal(form.schedule2Line5Cents, expected4137Total, `4137 Schedule 2 Line 5 ${label}`);
    assert.equal(form.totalTaxCents, expected4137Total, `4137 total tax ${label}`);
    assert.equal(form.ssTaxCents, line(sum(expectedOwners.map((o) => o.ss4137))), `4137 SS total ${label}`);
    assert.equal(form.medicareTaxCents, line(sum(expectedOwners.map((o) => o.med4137))), `4137 Medicare total ${label}`);
    assert.equal(form.unreportedTipsIncomeCents, sum(expectedOwners.map((o) => o.line4)), `4137 income total ${label}`);
  } else {
    assert.equal(fed.form4137, undefined, `4137 omitted ${label}`);
  }
  if (has8919) {
    const form = required(fed.form8919, "form8919");
    assert.deepEqual(
      form.owners.map((o) => o.owner),
      expectedOwners.map((o) => o.owner),
      `8919 owners ${label}`,
    );
    form.owners.forEach((actual, index) => {
      const expected = required(expectedOwners[index], "expected owner");
      assert.equal(actual.line6TotalWagesCents, expected.wages8919Line6, `8919 Line 6 ${label}/${expected.owner}`);
      assert.equal(actual.line7SocialSecurityWageBaseCents, wageBaseCents, `8919 Line 7 ${label}/${expected.owner}`);
      assert.equal(actual.line8SsWagesAndTipsBeforeCents, expected.line8Of8919, `8919 Line 8 after 4137 ${label}/${expected.owner}`);
      assert.equal(actual.line9RemainingSocialSecurityWageBaseCents, expected.line9Of8919, `8919 Line 9 ${label}/${expected.owner}`);
      assert.equal(actual.line10SsTaxableWagesCents, expected.line10Of8919, `8919 Line 10 ${label}/${expected.owner}`);
      assert.equal(actual.line11SsTaxCents, expected.ss8919, `8919 Line 11 6.2% ${label}/${expected.owner}`);
      assert.equal(actual.line12MedicareTaxCents, expected.med8919, `8919 Line 12 1.45% ${label}/${expected.owner}`);
      assert.equal(actual.line13TotalTaxCents, expected.ss8919 + expected.med8919, `8919 Line 13 ${label}/${expected.owner}`);
      assert.equal(actual.wagesIncomeCents, expected.wages8919Line6, `8919 income Line 6 ${label}/${expected.owner}`);
    });
    assert.equal(form.schedule2Line6Cents, expected8919Total, `8919 Schedule 2 Line 6 ${label}`);
    assert.equal(form.totalTaxCents, expected8919Total, `8919 total tax ${label}`);
    assert.equal(form.ssTaxCents, line(sum(expectedOwners.map((o) => o.ss8919))), `8919 SS total ${label}`);
    assert.equal(form.medicareTaxCents, line(sum(expectedOwners.map((o) => o.med8919))), `8919 Medicare total ${label}`);
    assert.equal(form.totalWagesCents, sum(expectedOwners.map((o) => o.wages8919Line6)), `8919 wages total ${label}`);
    assert.equal(form.ssTaxableWagesCents, sum(expectedOwners.map((o) => o.line10Of8919)), `8919 SS taxable total ${label}`);
    assert.deepEqual(
      form.entries.map((e) => [e.owner, e.reasonCode, e.totalWagesCents]),
      spec.wages8919
        .filter((w) => owners.includes(w.owner))
        .map((w) => [w.owner, w.reasonCode, line(w.amountCents)]),
      `8919 entries reason codes A/C/G/H ${label}`,
    );
  } else {
    assert.equal(fed.form8919, undefined, `8919 omitted ${label}`);
  }
  assert.equal(fed.otherTaxesCents, expectedOtherTaxes, `Schedule 2 other taxes 4137+8919 ${label}`);
  assert.equal(fed.wagesCents, expectedWages, `Form 1040 wages Lines 1c/1g flow ${label}`);
  assert.equal(fed.seNetEarningsCents, expectedSeNet, `Schedule SE net earnings ${label}`);
  assert.equal(fed.seTaxCents, expectedSeTax, `Schedule SE OASDI cap after Box 3/Box 7/4137/8919 ${label}`);
  assert.equal(fed.additionalMedicareTaxCents, expectedAdditionalMedicare, `Form 8959 threshold crossing ${label}`);
  assert.equal(
    fed.totalTaxCents,
    fed.incomeTaxCents + expectedSeTax + fed.niitCents + expectedAdditionalMedicare + expectedOtherTaxes,
    `totalTax reconciliation ${label}`,
  );
  if (mode === "wholeDollar") {
    for (const ownerResult of [...(fed.form4137?.owners ?? []), ...(fed.form8919?.owners ?? [])]) {
      for (const value of Object.values(ownerResult)) {
        if (typeof value === "number") assert.equal(value % 100, 0, `4137/8919 whole-dollar integrality ${label}`);
      }
    }
  }
}

function verifyForms4137And8919BoundarySweeps(): number {
  let checks = 0;
  const run = (spec: Tips8919CaseSpec): void => {
    assertTips8919Case(spec);
    checks++;
  };
  const w2 = (overrides: Partial<Tips8919W2Spec> = {}): Tips8919W2Spec => ({
    owner: "primary",
    box1Cents: 0,
    box3Cents: 0,
    box7Cents: 0,
    box5Cents: 0,
    ...overrides,
  });
  const tips = (overrides: Partial<Tips4137Spec> = {}): Tips4137Spec => ({
    owner: "primary",
    cashCents: 0,
    reportedCents: 0,
    under20Cents: 0,
    allocatedCents: 0,
    ...overrides,
  });
  const wages8919 = (overrides: Partial<Wages8919Spec> = {}): Wages8919Spec => ({
    owner: "primary",
    amountCents: 0,
    reasonCode: "A",
    ...overrides,
  });

  for (const taxYear of YEARS) {
    const base = STATUTORY_OASDI_WAGE_BASE_CENTS[taxYear];
    for (const mode of MODES) {
      for (const offset of [-1, 0, 1]) {
        const priorSsCents = base + offset;
        run({
          taxYear,
          filingStatus: "single",
          mode,
          w2s: [w2({ box1Cents: priorSsCents, box3Cents: priorSsCents - 50_000, box7Cents: 50_000, box5Cents: priorSsCents })],
          tips: [tips({ cashCents: 300_000 })],
          wages8919: [],
        });
      }
      for (const offset of [-1, 0, 1]) {
        run({
          taxYear,
          filingStatus: "single",
          mode,
          w2s: [w2({ box1Cents: base - 100_000, box3Cents: base - 100_000, box5Cents: base - 100_000 })],
          tips: [tips({ cashCents: 120_000 + offset, under20Cents: 20_000 })],
          wages8919: [],
        });
      }
      for (const offset of [-1, 0, 1]) {
        run({
          taxYear,
          filingStatus: "single",
          mode,
          w2s: [w2({ box1Cents: base - 150_000, box3Cents: base - 200_000, box7Cents: 50_000, box5Cents: base - 150_000 })],
          tips: [tips({ cashCents: 100_000 })],
          wages8919: [wages8919({ amountCents: 50_000 + offset, reasonCode: "C" })],
        });
      }
    }
  }

  for (const taxYear of YEARS) {
    run({
      taxYear,
      filingStatus: "single",
      mode: "cents",
      w2s: [w2({ box1Cents: 1_000_000, box3Cents: 1_000_000, box5Cents: 1_000_000 })],
      tips: [tips({ cashCents: 200_000, reportedCents: 50_000, under20Cents: 240_000, allocatedCents: 10_000 })],
      wages8919: [],
    });
  }
  for (const mode of MODES) {
    run({
      taxYear: 2025,
      filingStatus: "single",
      mode,
      w2s: [w2({ box1Cents: 1_000_000, box3Cents: 1_000_000, box5Cents: 1_000_000 })],
      tips: [tips({ cashCents: 300_000, under20Cents: 15_000 })],
      wages8919: [],
    });
  }
  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: 1_000_000, box3Cents: 1_000_000, box5Cents: 1_000_000 })],
    tips: [tips({ cashCents: 100_000, under20Cents: 100_000 })],
    wages8919: [],
  });
  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: 1_000_000, box3Cents: 1_000_000, box5Cents: 1_000_000 })],
    tips: [tips({ cashCents: 100_000, under20Cents: 100_001 })],
    wages8919: [],
  });

  for (const mode of MODES) {
    const base = STATUTORY_OASDI_WAGE_BASE_CENTS[2025];
    run({
      taxYear: 2025,
      filingStatus: "mfj",
      mode,
      w2s: [
        w2({ box1Cents: 0, box3Cents: 0, box5Cents: 0 }),
        w2({ owner: "spouse", box1Cents: base, box3Cents: base, box5Cents: base }),
      ],
      tips: [tips({ cashCents: 100_000 }), tips({ owner: "spouse", cashCents: 100_000 })],
      wages8919: [
        wages8919({ amountCents: 50_000, reasonCode: "C" }),
        wages8919({ owner: "spouse", amountCents: 100_000, reasonCode: "G" }),
      ],
    });
  }

  for (const filingStatus of ["single", "hoh", "mfs"] as const) {
    run({
      taxYear: 2025,
      filingStatus,
      mode: "cents",
      w2s: [w2({ box1Cents: 500_000, box3Cents: 500_000, box5Cents: 500_000 })],
      tips: [tips({ cashCents: 100_000 }), tips({ owner: "spouse", cashCents: 500_000 })],
      wages8919: [wages8919({ amountCents: 100_000, reasonCode: "A" }), wages8919({ owner: "spouse", amountCents: 500_000, reasonCode: "H" })],
    });
  }

  for (const mode of MODES) {
    run({
      taxYear: 2025,
      filingStatus: "single",
      mode,
      w2s: [w2({})],
      tips: [],
      wages8919: [
        wages8919({ amountCents: 100_000, reasonCode: "A" }),
        wages8919({ amountCents: 200_000, reasonCode: "C" }),
        wages8919({ amountCents: 300_000, reasonCode: "G" }),
        wages8919({ amountCents: 400_000, reasonCode: "H" }),
      ],
    });
  }

  for (const mode of MODES) {
    const base = STATUTORY_OASDI_WAGE_BASE_CENTS[2025];
    run({
      taxYear: 2025,
      filingStatus: "single",
      mode,
      w2s: [w2({ box1Cents: base - 150_000, box3Cents: base - 150_000, box5Cents: base - 150_000 })],
      tips: [tips({ cashCents: 200_000 })],
      wages8919: [wages8919({ amountCents: 100_000, reasonCode: "H" })],
    });
    run({
      taxYear: 2025,
      filingStatus: "single",
      mode,
      w2s: [w2({ box1Cents: base - 75_000, box3Cents: base - 100_000, box7Cents: 25_000, box5Cents: base - 75_000 })],
      tips: [],
      wages8919: [wages8919({ amountCents: 200_000, reasonCode: "A" })],
    });
  }

  for (const mode of MODES) {
    const offsets = mode === "cents" ? [-1, 0, 1] : [-100, 0, 100];
    for (const offset of offsets) {
      const threshold = STATUTORY_ADDITIONAL_MEDICARE_THRESHOLDS_CENTS.single;
      run({
        taxYear: 2025,
        filingStatus: "single",
        mode,
        w2s: [w2({ box1Cents: threshold - 100_000 + offset, box3Cents: threshold - 100_000 + offset, box5Cents: threshold - 100_000 + offset })],
        tips: [tips({ cashCents: 50_000 })],
        wages8919: [wages8919({ amountCents: 50_000, reasonCode: "C" })],
      });
    }
  }
  run({
    taxYear: 2025,
    filingStatus: "mfj",
    mode: "cents",
    w2s: [w2({ box1Cents: 24_900_000, box3Cents: 24_900_000, box5Cents: 24_900_000 })],
    tips: [tips({ cashCents: 50_000 })],
    wages8919: [wages8919({ amountCents: 50_000, reasonCode: "G" })],
  });
  run({
    taxYear: 2025,
    filingStatus: "mfs",
    mode: "cents",
    w2s: [w2({ box1Cents: 12_400_000, box3Cents: 12_400_000, box5Cents: 12_400_000 })],
    tips: [tips({ cashCents: 50_000 })],
    wages8919: [wages8919({ amountCents: 50_000, reasonCode: "H" })],
  });
  run({
    taxYear: 2025,
    filingStatus: "mfj",
    mode: "cents",
    w2s: [
      w2({ box1Cents: 20_000_000, box3Cents: 20_000_000, box5Cents: 20_000_000 }),
      w2({ owner: "spouse", box1Cents: 4_900_000, box3Cents: 4_900_000, box5Cents: 4_900_000 }),
    ],
    tips: [tips({ owner: "spouse", cashCents: 200_000 })],
    wages8919: [],
  });
  for (const mode of MODES) {
    run({
      taxYear: 2025,
      filingStatus: "single",
      mode,
      w2s: [w2({ box1Cents: 19_000_000, box3Cents: 19_000_000, box5Cents: 19_000_000 })],
      tips: [tips({ cashCents: 100_000 })],
      wages8919: [],
      seProfitCents: { primary: 20_000_000 },
    });
  }

  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 150_000, box3Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 200_000, box7Cents: 50_000, box5Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 150_000 })],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [wages8919({ amountCents: 100_000, reasonCode: "A" })],
    seProfitCents: { primary: 10_000_000 },
  });
  run({
    taxYear: 2026,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2026] - 225_000, box3Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2026] - 250_000, box7Cents: 25_000, box5Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2026] - 225_000 })],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [wages8919({ amountCents: 125_000, reasonCode: "C" })],
    seProfitCents: { primary: 10_000_000 },
  });
  run({
    taxYear: 2024,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: 1_000_000, box3Cents: 900_000, box7Cents: 100_000, box5Cents: 1_000_000 })],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [wages8919({ amountCents: 100_000, reasonCode: "H" })],
    seProfitCents: { primary: 1_000_000 },
  });
  run({
    taxYear: 2025,
    filingStatus: "mfj",
    mode: "cents",
    w2s: [
      w2({ box1Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 100_000, box3Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 100_000, box5Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 100_000 }),
      w2({ owner: "spouse", box1Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 100_000, box3Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 150_000, box7Cents: 50_000, box5Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 100_000 }),
    ],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [wages8919({ owner: "spouse", amountCents: 50_000, reasonCode: "H" })],
    seProfitCents: { primary: 5_000_000, spouse: 5_000_000 },
  });
  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: 5_000_000, box3Cents: 5_000_000, box5Cents: 5_000_000 })],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [],
    seProfitCents: { primary: 43_000 },
  });
  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "wholeDollar",
    w2s: [w2({ box1Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 150_000, box3Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 200_000, box7Cents: 50_000, box5Cents: STATUTORY_OASDI_WAGE_BASE_CENTS[2025] - 150_000 })],
    tips: [tips({ cashCents: 100_000 })],
    wages8919: [wages8919({ amountCents: 100_000, reasonCode: "G" })],
    seProfitCents: { primary: 10_000_000 },
  });

  run({
    taxYear: 2025,
    filingStatus: "single",
    mode: "cents",
    w2s: [w2({ box1Cents: 5_000_000, box3Cents: 5_000_000, box5Cents: 5_000_000 })],
    tips: [],
    wages8919: [],
    has4137: false,
    has8919: false,
  });
  return checks;
}

if ("main" in import.meta && import.meta.main === true) {
  const f8962Checks = verifyForm8962EndToEnd();
  const daChecks = verifyForm1099DAAndScheduleD();
  const ssChecks = verifyIrc86SocialSecurityEndToEnd();
  const schHChecks = verifyScheduleHBoundarySweeps();
  const qChecks = verifyForm1099QBoundarySweeps();
  const kiddieChecks = verifyForm8615BoundarySweeps();
  const tips8919Checks = verifyForms4137And8919BoundarySweeps();
  console.log(`Checked ${f8962Checks} Form 8962 PTC end-to-end laws, ${daChecks} Form 1099-DA/8949/SchD laws, ${ssChecks} IRC § 86 SS laws, ${schHChecks} Schedule H laws, ${qChecks} Form 1099-Q laws, ${kiddieChecks} Form 8615 laws, and ${tips8919Checks} Forms 4137/8919 laws`);
  const cliffs = await sweepTaxCliffsSharded("federal");
  assertTaxCliffReport(cliffs);
  assertCliffCatalogShape("federal", cliffs);
  console.log(`Checked ${cliffs.observed} federal cliffs across ${cliffs.comparisons} income comparisons`);
  console.log("RESULT ok");
}
