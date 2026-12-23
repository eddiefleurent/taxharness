import { describe, expect, it } from "vitest";
import { FORM_8949_ROWS_PER_PAGE, form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains, reconcileEquityComp } from "../../src/tax/index.js";

function parseInput(draft: Partial<TaxReturnInputDraft>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 180_000_00, box2FedWithheldCents: 30_000_00 }],
    ...draft,
  });
}

function calc(draft: Partial<TaxReturnInputDraft>) {
  return calculateReturn(parseInput(draft));
}

function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  return {
    int(min: number, max: number) {
      return min + Math.floor(next() * (max - min + 1));
    },
  };
}

describe("investor and startup tax breaks independent-oracle property tests", () => {
  it("IRC 1045: defers QSBS gain within 60-day window, reduces replacement basis, and rejects late or short-held lots", () => {
    const rng = makeRng(1045);
    for (let trial = 0; trial < 25; trial++) {
      const basisCents = rng.int(10_000_00, 100_000_00);
      const gainCents = rng.int(5_000_00, 200_000_00);
      const proceedsCents = basisCents + gainCents;
      const rolloverCostCents = rng.int(0, proceedsCents + 50_000_00);
      const res = calc({
        capitalLots: [
          {
            id: `lot-${trial}`,
            source: "1099-b",
            description: "Startup A QSBS",
            broker: "Carta",
            dateAcquired: "2024-01-10",
            dateSold: "2025-05-01",
            proceedsCents,
            costBasisCents: basisCents,
            term: "long",
            covered: true,
            isQsbs: true,
            qsbsIssuer: "Startup A",
            qsbsAcquiredDate: "2024-01-10",
            section1045RolloverCostCents: rolloverCostCents,
            section1045ReplacementDate: "2025-06-15",
            section1045ReplacementIssuer: "Startup B",
          },
        ],
      });
      expect(res.invariants).toEqual([]);
      const recognizedOracle = Math.min(gainCents, Math.max(0, proceedsCents - rolloverCostCents));
      const deferredOracle = gainCents - recognizedOracle;
      const replacementBasisOracle = Math.max(0, rolloverCostCents - deferredOracle);
      expect(res.federal.section1045?.totalDeferredGainCents).toBe(deferredOracle);
      expect(res.federal.section1045?.totalRecognizedGainCents).toBe(recognizedOracle);
      expect(res.federal.section1045?.lots[0]?.replacementAdjustedBasisCents).toBe(replacementBasisOracle);
      expect(res.federal.section1045?.lots[0]?.tackedHoldingStartDate).toBe("2024-01-10");
      expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(recognizedOracle);
    }

    const lateRollover = calc({
      capitalLots: [
        {
          id: "late-1045",
          source: "1099-b",
          description: "Startup A QSBS",
          broker: "Carta",
          dateAcquired: "2024-01-10",
          dateSold: "2025-05-01",
          proceedsCents: 150_000_00,
          costBasisCents: 50_000_00,
          term: "long",
          covered: true,
          isQsbs: true,
          qsbsAcquiredDate: "2024-01-10",
          section1045RolloverCostCents: 150_000_00,
          section1045ReplacementDate: "2025-08-05",
        },
      ],
    });
    expect(lateRollover.invariants).toEqual([]);
    expect(lateRollover.federal.section1045?.totalDeferredGainCents).toBe(0);
    expect(lateRollover.warnings.some((w) => w.code === "SECTION_1045_WINDOW_EXCEEDED")).toBe(true);

    const nonQsbs = calc({
      capitalLots: [
        {
          id: "plain-1045",
          source: "1099-b",
          description: "Public Co",
          broker: "Schwab",
          dateAcquired: "2024-01-10",
          dateSold: "2025-05-01",
          proceedsCents: 150_000_00,
          costBasisCents: 50_000_00,
          term: "long",
          covered: true,
          section1045RolloverCostCents: 150_000_00,
          section1045ReplacementDate: "2025-05-20",
        },
      ],
    });
    expect(nonQsbs.invariants).toEqual([]);
    expect(nonQsbs.federal.section1045?.totalDeferredGainCents).toBe(0);
    expect(nonQsbs.federal.scheduleD.netLongTermGainLossCents).toBe(100_000_00);
    expect(nonQsbs.warnings.some((w) => w.code === "SECTION_1045_NOT_QSBS")).toBe(true);
  });

  it("IRC 83(i): reconciles W-2 Box 12 GG/HH evidence and computes Code B basis fix for sold 83(i) shares", () => {
    const input = parseInput({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "PrivateCo",
          box1WagesCents: 220_000_00,
          box2FedWithheldCents: 45_000_00,
          box12: [
            { code: "GG", amountCents: 60_000_00 },
            { code: "HH", amountCents: 90_000_00 },
          ],
        },
      ],
      capitalLots: [
        {
          id: "lot-83i",
          source: "1099-b",
          description: "PrivateCo Stock",
          broker: "Shareworks",
          dateAcquired: "2021-04-01",
          dateSold: "2025-09-01",
          proceedsCents: 100_000_00,
          costBasisCents: 10_000_00,
          term: "long",
          covered: false,
        },
      ],
      equityCompFacts: [
        {
          id: "eq-83i",
          lotId: "lot-83i",
          plan: "83i",
          grantDate: "2020-01-01",
          acquiredDate: "2021-04-01",
          actualCostCents: 10_000_00,
          acquisitionFmvCents: 70_000_00,
          section83iElectionDate: "2021-04-20",
          section83iInclusionDate: "2025-09-01",
        },
      ],
    });
    const rec = reconcileEquityComp(input);
    expect(rec.w2.box12GGCents).toBe(60_000_00);
    expect(rec.w2.box12HHCents).toBe(90_000_00);
    expect(rec.w2ShortfallCents["83i"]).toBe(0);
    expect(rec.fixes).toHaveLength(1);
    expect(rec.fixes[0]?.correctBasisCents).toBe(70_000_00);
    expect(rec.fixes[0]?.neededAdjustmentCents).toBe(-60_000_00);

    const res = calculateReturn(input);
    expect(res.invariants).toEqual([]);
    expect(res.warnings.some((w) => w.code === "SECTION_83I_DEFERRED_INCOME_TRACKING")).toBe(true);
  });

  it("IRC 1400Z-2 Opportunity Zones: defers gain within 180 days with Code Z and builds Form 8997 Parts I-IV", () => {
    const rng = makeRng(1400);
    for (let trial = 0; trial < 20; trial++) {
      const basis = rng.int(20_000_00, 80_000_00);
      const gain = rng.int(10_000_00, 150_000_00);
      const requestedDeferral = rng.int(5_000_00, gain + 20_000_00);
      const expectedDeferred = Math.min(gain, requestedDeferral);
      const draft: Partial<TaxReturnInputDraft> = {
        capitalLots: [
          {
            id: `oz-${trial}`,
            source: "1099-b",
            description: "Tech ETF",
            broker: "Fidelity",
            dateAcquired: "2022-01-01",
            dateSold: "2025-03-01",
            proceedsCents: basis + gain,
            costBasisCents: basis,
            term: "long",
            covered: true,
            qofDeferredGainCents: requestedDeferral,
            qofEin: "84-1234567",
            qofInvestmentDate: "2025-06-01",
          },
        ],
        opportunityZones: {
          beginningHoldings: [
            {
              qofEin: "84-9999999",
              dateAcquired: "2023-05-01",
              description: "Prior QOF LP",
              shortTermDeferredGainCents: 0,
              longTermDeferredGainCents: 50_000_00,
            },
          ],
          currentYearDeferrals: [],
          inclusionEvents: [],
          endingHoldings: [],
        },
      };
      const input = parseInput(draft);
      const res = calculateReturn(input);
      expect(res.invariants).toEqual([]);
      expect(res.federal.opportunityZones?.totalDeferredLongTermCents).toBe(expectedDeferred);
      expect(res.federal.opportunityZones?.totalEndingLongTermCents).toBe(50_000_00 + expectedDeferred);
      expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(gain - expectedDeferred);

      const printedRows: Array<{
        description: string;
        dateAcquired: string | undefined;
        dateSold: string | undefined;
        code: string | undefined;
        proceeds: string | undefined;
        basis: string | undefined;
        adjustment: string | undefined;
      }> = [];
      for (const sheet of mapForm8949Sheets(input, res).sheets) {
        for (const [part, section] of [
          [1, sheet.part1],
          [2, sheet.part2],
        ] as const) {
          if (!section) continue;
          for (let index = 0; index < FORM_8949_ROWS_PER_PAGE; index++) {
            const fields = form8949RowFields(part, index);
            const description = section.fields.text[fields.description];
            if (description === undefined) continue;
            printedRows.push({
              description,
              dateAcquired: section.fields.text[fields.dateAcquired],
              dateSold: section.fields.text[fields.dateSold],
              code: section.fields.text[fields.code],
              proceeds: section.fields.text[fields.proceeds],
              basis: section.fields.text[fields.basis],
              adjustment: section.fields.text[fields.adjustment],
            });
          }
        }
      }
      expect(printedRows).toHaveLength(2);
      const saleRow = printedRows.find((row) => row.description === "Tech ETF");
      const deferralRow = printedRows.find((row) => row.description === "84-1234567");
      expect(saleRow?.code).toBeUndefined();
      expect(saleRow?.adjustment).toBeUndefined();
      expect(deferralRow?.code).toBe("Z");
      expect(deferralRow?.dateAcquired).toBe("06/01/2025");
      expect(deferralRow?.dateSold).toBeUndefined();
      expect(deferralRow?.proceeds).toBeUndefined();
      expect(deferralRow?.basis).toBeUndefined();
      expect(deferralRow?.adjustment?.startsWith("(")).toBe(true);
    }

    const lateQof = calc({
      capitalLots: [
        {
          id: "oz-late",
          source: "1099-b",
          description: "Late QOF",
          broker: "Fidelity",
          dateAcquired: "2022-01-01",
          dateSold: "2025-01-10",
          proceedsCents: 100_000_00,
          costBasisCents: 40_000_00,
          term: "long",
          covered: true,
          qofDeferredGainCents: 60_000_00,
          qofEin: "84-1234567",
          qofInvestmentDate: "2025-09-01",
        },
      ],
    });
    expect(lateQof.invariants).toEqual([]);
    expect(lateQof.warnings.some((w) => w.code === "QOF_180_DAY_WINDOW_EXCEEDED")).toBe(true);
  });

  it("IRC 165(g) & 166(d): routes worthless securities (Dec 31 deemed sale) and nonbusiness bad debts (short-term) to Schedule D", () => {
    const rng = makeRng(165166);
    for (let trial = 0; trial < 20; trial++) {
      const worthlessLt = rng.int(1_000_00, 40_000_00);
      const worthlessSt = rng.int(1_000_00, 20_000_00);
      const badDebt = rng.int(500_00, 25_000_00);
      const res = calc({
        worthlessSecurities: [
          { description: "Defunct Corp", dateAcquired: "2021-06-01", costBasisCents: worthlessLt, term: "long" },
          { description: "Failed SPAC", dateAcquired: "2025-02-01", costBasisCents: worthlessSt, term: "short" },
        ],
        nonbusinessBadDebts: [{ debtorName: "Friend LLC", description: "Promissory note", basisCents: badDebt }],
      });
      expect(res.invariants).toEqual([]);
      expect(res.federal.capitalLossSpecial?.worthlessSecurities[0]?.deemedSaleDate).toBe("2025-12-31");
      expect(res.federal.capitalLossSpecial?.scheduleDShortTermLossCents).toBe(-(worthlessSt + badDebt));
      expect(res.federal.capitalLossSpecial?.scheduleDLongTermLossCents).toBe(-worthlessLt);
      expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(-(worthlessSt + badDebt));
      expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(-worthlessLt);
      expect(res.federal.scheduleD.allowableCapitalGainLossCents).toBe(-3_000_00);
      expect(res.warnings.some((w) => w.code === "SECTION_166D_BAD_DEBT_STATEMENT")).toBe(true);
    }
  });

  it("IRC 475(f) Trader MTM: routes MTM lots to Form 4797 Part II ordinary income, exempts wash-sale chains, and flags trading as an SSTB for QBI", () => {
    const mtmLots = [
      {
        id: "t1",
        source: "1099-b" as const,
        description: "NVDA",
        broker: "IBKR",
        dateAcquired: "2025-01-05",
        dateSold: "2025-01-10",
        proceedsCents: 40_000_00,
        costBasisCents: 65_000_00,
        term: "short" as const,
        covered: true,
        isMarkToMarket: true,
      },
      {
        id: "t2",
        source: "1099-b" as const,
        description: "NVDA",
        broker: "IBKR",
        dateAcquired: "2025-01-15",
        dateSold: "2025-02-01",
        proceedsCents: 50_000_00,
        costBasisCents: 45_000_00,
        term: "short" as const,
        covered: true,
        isMarkToMarket: true,
      },
    ];
    const parsed = parseInput({
      capitalLots: mtmLots,
      traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
      scheduleCBusinesses: [
        { businessName: "Active Securities Trading", grossReceiptsCents: 80_000_00, suppliesCents: 20_000_00, isTraderBusiness: true },
      ],
    });
    const washResult = applyWashSaleChains(parsed.capitalLots);
    expect(washResult.links).toHaveLength(0);

    const res = calculateReturn(parsed);
    expect(res.invariants).toEqual([]);
    expect(res.federal.traderMtm?.netOrdinaryGainLossCents).toBe(-20_000_00);
    expect(res.federal.traderMtm?.excludedFromWashSalesCount).toBe(2);
    expect(res.federal.form4797OrdinaryLossCents).toBe(-20_000_00);
    expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(0);
    expect(res.warnings.some((w) => w.code === "SECTION_475F_TRADER_QBI_SSTB")).toBe(true);
    expect(res.federal.qbiDeductionCents).toBeGreaterThan(0);
  });

  it("IRC 263(c), 469(c)(3), 613A & 57(a) Oil & Gas: limits percentage depletion and IDC preference by producer status and reports working-interest net income", () => {
    const rng = makeRng(613);
    for (let trial = 0; trial < 20; trial++) {
      const gross = rng.int(50_000_00, 300_000_00);
      const opex = rng.int(5_000_00, 40_000_00);
      const idc = rng.int(10_000_00, 60_000_00);
      const basis = rng.int(0, 10_000_00);
      const isIndependent = trial % 2 === 0;
      const res = calc({
        oilGasBreaks: {
          properties: [
            {
              propertyName: `Well-${trial}`,
              isWorkingInterest: true,
              limitedLiability: false,
              grossIncomeCents: gross,
              operatingExpensesCents: opex,
              intangibleDrillingCostsCents: idc,
              electIdcAmortization60Months: false,
              costDepletionCents: 0,
              adjustedBasisBeforeDepletionCents: basis,
              isIndependentProducer: isIndependent,
              percentageDepletionRatePercent: 15,
              priorDepletionCarryforwardCents: 0,
            },
          ],
          taxableIncomeBeforeDepletionOverrideCents: 200_000_00,
        },
      });
      expect(res.invariants).toEqual([]);
      const tentative15 = isIndependent ? Math.round(gross * 0.15) : 0;
      const propNetCap = Math.max(0, gross - opex - idc);
      const propLimited = Math.min(tentative15, propNetCap);
      const cap65 = Math.round(200_000_00 * 0.65);
      const allowedDep = Math.min(propLimited, cap65);
      const excessDepAmt = 0;
      const excessIdc = idc - Math.round(idc / 10);
      const netIncomeForTest = Math.max(0, gross - opex - idc + excessIdc);
      const idcPrefOracle = isIndependent ? 0 : Math.max(0, excessIdc - Math.round(netIncomeForTest * 0.65));
      expect(Math.abs((res.federal.oilGasBreaks?.totalIdcAmtPreferenceCents ?? 0) - idcPrefOracle)).toBeLessThanOrEqual(1);
      expect(res.federal.scheduleCNetProfitCents).toBe(gross - opex - idc - allowedDep);
      expect(res.federal.oilGasBreaks?.totalIdcDeductionCents).toBe(idc);
      expect(res.federal.oilGasBreaks?.totalAllowedDepletionCents).toBe(allowedDep);
      expect(res.federal.oilGasBreaks?.depletionCarryforwardOutCents).toBe(propLimited - allowedDep);
      expect(res.federal.oilGasBreaks?.totalExcessDepletionAmtPreferenceCents).toBe(excessDepAmt);
    }

    const amortized = calc({
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Well-59e",
            isWorkingInterest: true,
            limitedLiability: false,
            grossIncomeCents: 100_000_00,
            operatingExpensesCents: 10_000_00,
            intangibleDrillingCostsCents: 60_000_00,
            electIdcAmortization60Months: true,
            costDepletionCents: 0,
            adjustedBasisBeforeDepletionCents: 50_000_00,
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
            priorDepletionCarryforwardCents: 0,
          },
        ],
      },
    });
    expect(amortized.invariants).toEqual([]);
    expect(amortized.federal.oilGasBreaks?.totalIdcDeductionCents).toBe(12_000_00);
    expect(amortized.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
  });
  it("IRC 1400Z-2(b)(1)(B): flags the December 31, 2026 inclusion of remaining deferred QOF gain and inclusion events that must be reported on Form 8949", () => {
    const holding = {
      qofEin: "12-3456789",
      dateAcquired: "2021-06-01",
      shortTermDeferredGainCents: 0,
      longTermDeferredGainCents: 40_000_00,
    };
    for (const taxYear of [2025, 2026] as const) {
      const res = calc({
        taxYear,
        opportunityZones: { beginningHoldings: [holding], currentYearDeferrals: [], inclusionEvents: [holding], endingHoldings: [] },
      });
      expect(res.invariants).toEqual([]);
      expect(res.warnings.some((w) => w.code === "QOF_DECEMBER_31_2026_INCLUSION")).toBe(taxYear === 2026);
      expect(res.warnings.some((w) => w.code === "QOF_INCLUSION_REPORT_ON_8949")).toBe(true);
      expect(res.invariants.some((w) => w.code.startsWith("QOF_"))).toBe(false);
    }
  });
});

it("pre-coded QOF sales preserve basis corrections and defer only eligible gain", () => {
  for (const code of ["Z", "BZ"]) {
    for (const late of [false, true]) {
      const combined = code === "BZ";
      const result = calc({
        capitalLots: [
          {
            id: "sale",
            source: "1099-b",
            broker: "Broker",
            description: "Fund",
            term: "long",
            covered: true,
            proceedsCents: 15000,
            costBasisCents: 10000,
            dateSold: "2025-01-01",
            adjustmentCode: code,
            adjustmentCents: combined ? -7000 : -6000,
            ...(combined ? { qofDeferredGainCents: 6000 } : {}),
            qofEin: "84-1234567",
            qofInvestmentDate: late ? "2025-12-01" : "2025-02-01",
          },
        ],
      });
      const eligible = combined ? 4000 : 5000;
      expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(late ? eligible : 0);
      expect(result.federal.opportunityZones?.totalDeferredGainCents ?? 0).toBe(late ? 0 : eligible);
      expect(result.warnings.some((warning) => warning.code === "QOF_180_DAY_WINDOW_EXCEEDED")).toBe(late);
    }
  }
});
