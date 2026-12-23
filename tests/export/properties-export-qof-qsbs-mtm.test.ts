import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_4797_FIELDS, FORM_4797_PART2_LINE10_ROWS, mapForm4797Fields } from "../../src/export/federal/f4797-fields.js";
import { mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";
import { capitalDetailCodes, expectedTxfCode, loadTemplates, parseDollars, printedForm8949Rows } from "../helpers/qof-export-oracles.js";

function entered(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const magnitude = Math.abs(cents);
  const rounded = Math.floor((magnitude + 50) / 100) * 100;
  return cents < 0 && rounded !== 0 ? -rounded : rounded;
}

function baseDraft(roundingMode: RoundingMode, capitalLots: TaxReturnInputDraft["capitalLots"]): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 180_000_00, box2FedWithheldCents: 25_000_00 }],
    capitalLots,
  };
}

describe("PDF packet and TXF export properties for QOF, QSBS, and MTM lots", () => {
  it("QOF lots reconcile across calculateReturn, PDF packet generation, and TXF export", { timeout: 60_000 }, async (ctx) => {
    const templates = loadTemplates(ctx);
    if (!templates) return;
    await runAsyncProperty({
      name: "QOF lot engine, PDF packet, and TXF export",
      runs: 5,
      baseSeed: 0x1400_0001,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        term: rng.bool() ? ("long" as const) : ("short" as const),
        covered: rng.bool(),
        basisCents: rng.cents(1_000, 100_000, false),
        gainCents: rng.cents(1_000, 80_000, false),
        requestedDeferralCents: rng.cents(500, 120_000, false),
      }),
      check: async (g) => {
        const proceedsCents = g.basisCents + g.gainCents;
        const expectedDeferred = Math.min(g.gainCents, entered(g.requestedDeferralCents, g.roundingMode));
        const expectedAdjustment = -expectedDeferred;
        const expectedScheduleGain =
          entered(proceedsCents, g.roundingMode) - entered(g.basisCents, g.roundingMode) + entered(expectedAdjustment, g.roundingMode);
        const draft = baseDraft(g.roundingMode, [
          {
            id: "qof-lot",
            source: "1099-b",
            broker: "Vanguard",
            description: "Public Index Fund",
            term: g.term,
            covered: g.covered,
            dateAcquired: "2021-01-01",
            dateSold: "2025-03-01",
            proceedsCents,
            costBasisCents: g.basisCents,
            qofDeferredGainCents: g.requestedDeferralCents,
            qofEin: "84-1234567",
            qofInvestmentDate: "2025-06-01",
          },
        ]);
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);

        expect(result.invariants).toEqual([]);
        expect(result.federal.opportunityZones?.totalDeferredGainCents).toBe(expectedDeferred);
        if (g.term === "long") {
          expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedScheduleGain);
          expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(0);
        } else {
          expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(expectedScheduleGain);
          expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(0);
        }

        const mapped = mapForm8949Sheets(input, result);
        const rows = printedForm8949Rows(mapped.sheets);
        expect(rows).toHaveLength(2);
        const originalRow = rows.find((row) => row.description === "Public Index Fund");
        const deferralRow = rows.find((row) => row.description === "84-1234567");
        if (!originalRow || !deferralRow) throw new Error("Missing printed QOF Form 8949 rows");
        const expectedOriginalGain = entered(proceedsCents, g.roundingMode) - entered(g.basisCents, g.roundingMode);
        expect(originalRow.code).toBe("");
        expect(originalRow.dateAcquired).toBe("01/01/2021");
        expect(originalRow.dateSold).toBe("03/01/2025");
        expect(originalRow.proceeds).toBe(entered(proceedsCents, g.roundingMode));
        expect(originalRow.basis).toBe(entered(g.basisCents, g.roundingMode));
        expect(originalRow.adjustment).toBe(0);
        expect(originalRow.gainLoss).toBe(expectedOriginalGain);
        expect(deferralRow.code).toBe("Z");
        expect(deferralRow.dateAcquired).toBe("06/01/2025");
        expect(deferralRow.dateSold).toBeUndefined();
        expect(deferralRow.proceeds).toBe(0);
        expect(deferralRow.basis).toBe(0);
        expect(deferralRow.adjustment).toBe(entered(expectedAdjustment, g.roundingMode));
        expect(deferralRow.gainLoss).toBe(entered(expectedAdjustment, g.roundingMode));
        expect(expectedOriginalGain + deferralRow.gainLoss).toBe(expectedScheduleGain);

        const packet = await generateValidatedFilingPacket(result, { input: draft, officialTemplates: templates, strict: true });
        expect(packet.pdf.byteLength).toBeGreaterThan(1_000);
        expect(packet.fieldCounts.f8949).toBeGreaterThan(0);
        expect(packet.attachedForms).toContain("f8997");

        const txf = exportTxf(input, result);
        const parsedTxf = parseTxf(txf, { exportVerification: true });
        expect(parsedTxf.warnings).toEqual([]);
        expect(parsedTxf.capitalLots).toHaveLength(2);
        const parsedOriginal = parsedTxf.capitalLots[0];
        const parsedDeferral = parsedTxf.capitalLots[1];
        if (!parsedOriginal || !parsedDeferral) throw new Error("Missing parsed QOF TXF lots");
        expect(parsedOriginal.proceedsCents).toBe(proceedsCents);
        expect(parsedOriginal.costBasisCents).toBe(g.basisCents);
        expect(parsedOriginal.proceedsCents - parsedOriginal.costBasisCents).toBe(g.gainCents);
        expect(parsedDeferral.proceedsCents).toBe(0);
        expect(parsedDeferral.costBasisCents).toBe(expectedDeferred);
        expect(parsedDeferral.proceedsCents - parsedDeferral.costBasisCents).toBe(-expectedDeferred);
        expect(sumGain(parsedTxf.capitalLots)).toBe(g.gainCents - expectedDeferred);
        expect(capitalDetailCodes(txf)).toEqual([expectedTxfCode(g.term, g.covered), expectedTxfCode(g.term, false, false)]);
      },
    });
  });

  it("QSBS section 1202 lots reconcile across calculateReturn, PDF packet generation, and TXF export", { timeout: 60_000 }, async (ctx) => {
    const templates = loadTemplates(ctx);
    if (!templates) return;
    await runAsyncProperty({
      name: "QSBS lot engine, PDF packet, and TXF export",
      runs: 5,
      baseSeed: 0x1400_0002,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        covered: rng.bool(),
        basisCents: rng.cents(1_000, 100_000, false),
        gainCents: rng.cents(1_000, 80_000, false),
      }),
      check: async (g) => {
        const proceedsCents = g.basisCents + g.gainCents;
        const tenTimesBasis = BigInt(g.basisCents) * 10n;
        const basisCapCents = tenTimesBasis > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(tenTimesBasis);
        const eligibleGainCents = Math.min(g.gainCents, Math.max(10_000_000_00, basisCapCents));
        const expectedExcluded = entered(eligibleGainCents, g.roundingMode);
        const expectedAdjustment = -expectedExcluded;
        const expectedScheduleGain =
          entered(proceedsCents, g.roundingMode) - entered(g.basisCents, g.roundingMode) + entered(expectedAdjustment, g.roundingMode);
        const draft = baseDraft(g.roundingMode, [
          {
            id: "qsbs-lot",
            source: "1099-b",
            broker: "Carta",
            description: "Acme Corp QSBS",
            symbol: "ACME",
            term: "long",
            covered: g.covered,
            dateAcquired: "2018-05-01",
            dateSold: "2025-06-01",
            proceedsCents,
            costBasisCents: g.basisCents,
            isQsbs: true,
            qsbsIssuer: "Acme Corp",
            qsbsAcquiredDate: "2018-05-01",
            qsbsExclusionPercent: 100,
          },
        ]);
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);

        expect(result.invariants).toEqual([]);
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(expectedExcluded);
        expect(result.federal.qsbs?.totalAmtPreferenceCents).toBe(0);
        expect(result.federal.scheduleD.rate28GainCents ?? 0).toBe(0);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedScheduleGain);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(0);

        const mapped = mapForm8949Sheets(input, result);
        const rows = printedForm8949Rows(mapped.sheets);
        expect(rows).toHaveLength(1);
        const row = rows[0];
        if (!row) throw new Error("Missing printed QSBS Form 8949 row");
        expect(row.description).toBe("Acme Corp QSBS");
        expect(row.code).toBe("Q");
        expect(row.proceeds).toBe(entered(proceedsCents, g.roundingMode));
        expect(row.basis).toBe(entered(g.basisCents, g.roundingMode));
        expect(row.adjustment).toBe(entered(expectedAdjustment, g.roundingMode));
        expect(row.gainLoss).toBe(expectedScheduleGain);

        const packet = await generateValidatedFilingPacket(result, { input: draft, officialTemplates: templates, strict: true });
        expect(packet.pdf.byteLength).toBeGreaterThan(1_000);
        expect(packet.fieldCounts.f8949).toBeGreaterThan(0);

        const txf = exportTxf(input, result);
        const parsedTxf = parseTxf(txf, { exportVerification: true });
        expect(parsedTxf.warnings).toEqual([]);
        expect(parsedTxf.capitalLots).toHaveLength(1);
        const parsedLot = parsedTxf.capitalLots[0];
        if (!parsedLot) throw new Error("Missing parsed QSBS TXF lot");
        expect(parsedLot.proceedsCents).toBe(proceedsCents);
        expect(parsedLot.costBasisCents).toBe(g.basisCents + expectedExcluded);
        expect(parsedLot.proceedsCents - parsedLot.costBasisCents).toBe(g.gainCents - expectedExcluded);
        expect(capitalDetailCodes(txf)).toEqual([expectedTxfCode("long", g.covered)]);
      },
    });
  });

  it("MTM section 475(f) lots route to Form 4797 and reconcile without appearing on Form 8949 or TXF", { timeout: 60_000 }, async (ctx) => {
    const templates = loadTemplates(ctx);
    if (!templates) return;
    await runAsyncProperty({
      name: "MTM lot engine, Form 4797 packet, and TXF export",
      runs: 5,
      baseSeed: 0x1400_0003,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        term: rng.bool() ? ("long" as const) : ("short" as const),
        covered: rng.bool(),
        includeDates: rng.bool(0.6),
        proceedsCents: rng.cents(1_000, 100_000, false),
        basisCents: rng.cents(1_000, 100_000, false),
      }),
      check: async (g) => {
        const basisCents = g.basisCents === g.proceedsCents ? g.basisCents + 100 : g.basisCents;
        const expectedOrdinary = entered(g.proceedsCents, g.roundingMode) - entered(basisCents, g.roundingMode);
        const draft: TaxReturnInputDraft = {
          ...baseDraft(g.roundingMode, [
            {
              id: "mtm-lot",
              source: "1099-b",
              broker: "IBKR",
              description: "SYM1",
              term: g.term,
              covered: g.covered,
              ...(g.includeDates ? { dateAcquired: "2025-01-10", dateSold: "2025-11-15" } : {}),
              proceedsCents: g.proceedsCents,
              costBasisCents: basisCents,
              isMarkToMarket: true,
            },
          ]),
          traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);

        expect(result.invariants).toEqual([]);
        expect(result.federal.traderMtm?.netOrdinaryGainLossCents).toBe(expectedOrdinary);
        expect(result.federal.form4797OrdinaryLossCents).toBe(expectedOrdinary);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(0);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(0);
        expect(mapForm8949Sheets(input, result).sheets).toHaveLength(0);

        const withDistribution = {
          ...draft,
          form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 10000 }],
        };
        const fields = mapForm1040Fields(withDistribution, calculateReturn(withDistribution));
        expect(fields.checkboxes[FORM_1040_FIELDS.line7bScheduleDNotRequired]).toBe(true);

        const form4797 = mapForm4797Fields(input, result);
        const firstRow = FORM_4797_PART2_LINE10_ROWS[0];
        if (!firstRow) throw new Error("Missing Form 4797 line 10 row");
        expect(form4797.text[firstRow.description]).toBe("SYM1");
        expect(parseDollars(form4797.text[firstRow.proceeds])).toBe(g.proceedsCents);
        expect(parseDollars(form4797.text[firstRow.basis])).toBe(basisCents);
        expect(parseDollars(form4797.text[firstRow.gainLoss])).toBe(expectedOrdinary);
        expect(parseDollars(form4797.text[FORM_4797_FIELDS.line17])).toBe(expectedOrdinary);
        expect(parseDollars(form4797.text[FORM_4797_FIELDS.line18b])).toBe(expectedOrdinary);

        const packet = await generateValidatedFilingPacket(result, { input: draft, officialTemplates: templates, strict: true });
        expect(packet.pdf.byteLength).toBeGreaterThan(1_000);
        expect(packet.attachedForms).toContain("f4797");

        const txf = exportTxf(input, result);
        const parsedTxf = parseTxf(txf, { exportVerification: true });
        expect(parsedTxf.warnings).toEqual([]);
        expect(parsedTxf.capitalLots).toEqual([]);
        expect(capitalDetailCodes(txf)).toEqual([]);
      },
    });
  });

  it("combined ordinary, QOF, QSBS, and MTM lots export cleanly across PDF and TXF", { timeout: 60_000 }, async (ctx) => {
    const templates = loadTemplates(ctx);
    if (!templates) return;
    await runAsyncProperty({
      name: "combined ordinary, QOF, QSBS, and MTM return export",
      runs: 5,
      baseSeed: 0x1400_0004,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        ordinaryShortBasisCents: rng.cents(1_000, 50_000, false),
        ordinaryShortGainCents: rng.cents(-10_000, 20_000, false),
        ordinaryLongBasisCents: rng.cents(1_000, 50_000, false),
        ordinaryLongGainCents: rng.cents(-10_000, 30_000, false),
        qofTerm: rng.bool() ? ("long" as const) : ("short" as const),
        qofBasisCents: rng.cents(1_000, 50_000, false),
        qofGainCents: rng.cents(1_000, 40_000, false),
        qofRequestedDeferralCents: rng.cents(500, 60_000, false),
        qsbsBasisCents: rng.cents(1_000, 50_000, false),
        qsbsGainCents: rng.cents(1_000, 40_000, false),
        mtmBasisCents: rng.cents(1_000, 50_000, false),
        mtmGainCents: rng.cents(-15_000, 25_000, false),
      }),
      check: async (g) => {
        const ordinaryShortProceeds = g.ordinaryShortBasisCents + g.ordinaryShortGainCents;
        const ordinaryLongProceeds = g.ordinaryLongBasisCents + g.ordinaryLongGainCents;
        const qofProceeds = g.qofBasisCents + g.qofGainCents;
        const qofDeferred = Math.min(g.qofGainCents, entered(g.qofRequestedDeferralCents, g.roundingMode));
        const qsbsProceeds = g.qsbsBasisCents + g.qsbsGainCents;
        const qsbsTenTimesBasis = BigInt(g.qsbsBasisCents) * 10n;
        const qsbsBasisCap = qsbsTenTimesBasis > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(qsbsTenTimesBasis);
        const qsbsExcluded = entered(Math.min(g.qsbsGainCents, Math.max(10_000_000_00, qsbsBasisCap)), g.roundingMode);
        const mtmProceeds = g.mtmBasisCents + g.mtmGainCents;

        const draft: TaxReturnInputDraft = {
          ...baseDraft(g.roundingMode, [
            {
              id: "ordinary-short",
              source: "1099-b",
              broker: "Broker",
              description: "ORD SHORT",
              term: "short",
              covered: true,
              dateAcquired: "2025-01-15",
              dateSold: "2025-06-15",
              proceedsCents: ordinaryShortProceeds,
              costBasisCents: g.ordinaryShortBasisCents,
            },
            {
              id: "ordinary-long",
              source: "1099-b",
              broker: "Broker",
              description: "ORD LONG",
              term: "long",
              covered: false,
              dateAcquired: "2020-01-15",
              dateSold: "2025-06-15",
              proceedsCents: ordinaryLongProceeds,
              costBasisCents: g.ordinaryLongBasisCents,
            },
            {
              id: "qof-lot",
              source: "1099-b",
              broker: "Vanguard",
              description: "QOF SALE",
              term: g.qofTerm,
              covered: true,
              dateAcquired: "2021-01-01",
              dateSold: "2025-03-01",
              proceedsCents: qofProceeds,
              costBasisCents: g.qofBasisCents,
              qofDeferredGainCents: g.qofRequestedDeferralCents,
              qofEin: "84-1234567",
              qofInvestmentDate: "2025-06-01",
            },
            {
              id: "qsbs-lot",
              source: "1099-b",
              broker: "Carta",
              description: "QSBS SALE",
              symbol: "ACME",
              term: "long",
              covered: true,
              dateAcquired: "2018-05-01",
              dateSold: "2025-06-01",
              proceedsCents: qsbsProceeds,
              costBasisCents: g.qsbsBasisCents,
              isQsbs: true,
              qsbsIssuer: "Acme",
              qsbsAcquiredDate: "2018-05-01",
              qsbsExclusionPercent: 100,
            },
            {
              id: "mtm-lot",
              source: "1099-b",
              broker: "IBKR",
              description: "MTM SYMBOL",
              term: "short",
              covered: true,
              proceedsCents: mtmProceeds,
              costBasisCents: g.mtmBasisCents,
              isMarkToMarket: true,
            },
          ]),
          traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);

        const expectedShortGain = g.ordinaryShortGainCents + (g.qofTerm === "short" ? g.qofGainCents - qofDeferred : 0);
        const expectedLongGain =
          g.ordinaryLongGainCents + g.qsbsGainCents - qsbsExcluded + (g.qofTerm === "long" ? g.qofGainCents - qofDeferred : 0);

        expect(result.invariants).toEqual([]);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(expectedShortGain);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedLongGain);
        expect(result.federal.opportunityZones?.totalDeferredGainCents).toBe(qofDeferred);
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(qsbsExcluded);
        expect(result.federal.traderMtm?.netOrdinaryGainLossCents).toBe(g.mtmGainCents);
        expect(result.federal.form4797OrdinaryLossCents).toBe(g.mtmGainCents);

        const mapped = mapForm8949Sheets(input, result);
        const rows = printedForm8949Rows(mapped.sheets);
        expect(rows).toHaveLength(5);
        const byDescription = new Map(rows.map((row) => [row.description, row]));
        expect(byDescription.get("ORD SHORT")?.code).toBe("");
        expect(byDescription.get("ORD LONG")?.code).toBe("");
        expect(byDescription.get("QOF SALE")?.code).toBe("");
        expect(byDescription.get("QOF SALE")?.adjustment).toBe(0);
        expect(byDescription.get("QOF SALE")?.gainLoss).toBe(g.qofGainCents);
        expect(byDescription.get("84-1234567")?.code).toBe("Z");
        expect(byDescription.get("84-1234567")?.dateAcquired).toBe("06/01/2025");
        expect(byDescription.get("84-1234567")?.dateSold).toBeUndefined();
        expect(byDescription.get("84-1234567")?.proceeds).toBe(0);
        expect(byDescription.get("84-1234567")?.basis).toBe(0);
        expect(byDescription.get("84-1234567")?.adjustment).toBe(-qofDeferred);
        expect(byDescription.get("QSBS SALE")?.code).toBe("Q");
        expect(byDescription.get("QSBS SALE")?.adjustment).toBe(-qsbsExcluded);
        expect(byDescription.get("MTM SYMBOL")).toBeUndefined();

        const packet = await generateValidatedFilingPacket(result, { input: draft, officialTemplates: templates, strict: true });
        expect(packet.pdf.byteLength).toBeGreaterThan(1_000);
        expect(packet.fieldCounts.f8949).toBeGreaterThan(0);
        expect(packet.attachedForms).toContain("f8997");
        expect(packet.attachedForms).toContain("f4797");

        const txf = exportTxf(input, result);
        const parsedTxf = parseTxf(txf, { exportVerification: true });
        expect(parsedTxf.warnings).toEqual([]);
        expect(parsedTxf.capitalLots).toHaveLength(5);
        expect(parsedTxf.capitalLots.some((lot) => lot.description.includes("MTM"))).toBe(false);
        expect(sumGain(parsedTxf.capitalLots)).toBe(expectedShortGain + expectedLongGain);
        expect(capitalDetailCodes(txf)).toEqual([
          expectedTxfCode("short", true),
          expectedTxfCode("long", false),
          expectedTxfCode(g.qofTerm, true),
          expectedTxfCode(g.qofTerm, false, false),
          expectedTxfCode("long", true),
        ]);
      },
    });
  });

  it("QOF missing EIN or investment date leaves blanks, warns, and drafts readiness", () => {
    runProperty({
      name: "QOF incomplete election details",
      runs: 6,
      baseSeed: 0x1400_0005,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        missingEin: rng.bool(),
        missingDate: rng.bool(),
        basisCents: rng.cents(1_000, 80_000, false),
        gainCents: rng.cents(1_000, 60_000, false),
        requestedDeferralCents: rng.cents(500, 80_000, false),
      }),
      check: (g) => {
        const missingEin = g.missingEin || !g.missingDate;
        const missingDate = g.missingDate || !g.missingEin;
        const proceedsCents = g.basisCents + g.gainCents;
        const expectedDeferred = Math.min(g.gainCents, entered(g.requestedDeferralCents, g.roundingMode));
        const draft = baseDraft(g.roundingMode, [
          {
            id: "qof-missing",
            source: "1099-b",
            broker: "Vanguard",
            description: "Public Index Fund",
            term: "long",
            covered: true,
            dateAcquired: "2021-01-01",
            dateSold: "2025-03-01",
            proceedsCents,
            costBasisCents: g.basisCents,
            qofDeferredGainCents: g.requestedDeferralCents,
            ...(missingEin ? {} : { qofEin: "84-1234567" }),
            ...(missingDate ? {} : { qofInvestmentDate: "2025-06-01" }),
          },
        ]);
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((warning) => warning.code)).toContain("QOF_DEFERRAL_DETAILS_INCOMPLETE");
        expect(result.warnings.some((warning) => warning.message.includes("00-0000000"))).toBe(false);
        expect(filingReadiness(input, result).status).toBe("draft");
        expect(filingReadiness(input, result).reasons.map((reason) => reason.code)).toContain("QOF_DEFERRAL_DETAILS_INCOMPLETE");
        const rows = printedForm8949Rows(mapForm8949Sheets(input, result).sheets);
        expect(rows).toHaveLength(2);
        const deferralRow = rows.find((row) => row.code === "Z");
        const originalRow = rows.find((row) => row.description === "Public Index Fund");
        if (!deferralRow || !originalRow) throw new Error("Missing QOF Form 8949 rows");
        expect(rows.some((row) => row.description === "00-0000000")).toBe(false);
        expect(rows.some((row) => row.dateAcquired === "VARIOUS")).toBe(false);
        expect(originalRow.adjustment).toBe(0);
        expect(deferralRow.description).toBe(missingEin ? "" : "84-1234567");
        expect(deferralRow.dateAcquired).toBe(missingDate ? undefined : "06/01/2025");
        expect(deferralRow.dateSold).toBeUndefined();
        expect(deferralRow.proceeds).toBe(0);
        expect(deferralRow.basis).toBe(0);
        expect(deferralRow.adjustment).toBe(entered(-expectedDeferred, g.roundingMode));
        expect(parseTxf(exportTxf(input, result), { exportVerification: true }).warnings).toEqual([]);
      },
    });
  });

  it("QOF combined BZ adjustment codes split explicit deferral and warn on ambiguous combined amounts", () => {
    runProperty({
      name: "QOF combined BZ adjustment code handling",
      runs: 8,
      baseSeed: 0x1400_0006,
      generate: (rng) => ({
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        explicit: rng.bool(),
        basisCents: rng.cents(10_000, 80_000, false),
        gainCents: rng.cents(20_000, 80_000, false),
        nonQofAdjustmentCents: -rng.cents(500, 10_000, false),
        deferralCents: rng.cents(1_000, 20_000, false),
      }),
      check: (g) => {
        const proceedsCents = g.basisCents + g.gainCents;
        const combinedAdjustmentCents = g.nonQofAdjustmentCents - g.deferralCents;
        const draft = baseDraft(g.roundingMode, [
          {
            id: "qof-combined",
            source: "1099-b",
            broker: "Vanguard",
            description: "Combined QOF Sale",
            term: "long",
            covered: true,
            dateAcquired: "2021-01-01",
            dateSold: "2025-03-01",
            proceedsCents,
            costBasisCents: g.basisCents,
            adjustmentCode: "BZ",
            adjustmentCents: combinedAdjustmentCents,
            ...(g.explicit ? { qofDeferredGainCents: g.deferralCents } : {}),
            qofEin: "84-1234567",
            qofInvestmentDate: "2025-06-01",
          },
        ]);
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(parseTxf(exportTxf(input, result), { exportVerification: true }).warnings).toEqual([]);
        if (g.explicit) {
          const expectedOriginalGain =
            entered(proceedsCents, g.roundingMode) -
            entered(g.basisCents, g.roundingMode) +
            entered(g.nonQofAdjustmentCents, g.roundingMode);
          expect(result.federal.opportunityZones?.totalDeferredGainCents).toBe(g.deferralCents);
          expect(result.warnings.map((warning) => warning.code)).not.toContain("QOF_COMBINED_ADJUSTMENT_CODE_REVIEW");
          const rows = printedForm8949Rows(mapForm8949Sheets(input, result).sheets);
          expect(rows).toHaveLength(2);
          const originalRow = rows.find((row) => row.description === "Combined QOF Sale");
          const deferralRow = rows.find((row) => row.description === "84-1234567");
          if (!originalRow || !deferralRow) throw new Error("Missing split QOF Form 8949 rows");
          expect(originalRow.code).toBe("B");
          expect(originalRow.adjustment).toBe(g.nonQofAdjustmentCents);
          expect(originalRow.gainLoss).toBe(expectedOriginalGain);
          expect(deferralRow.code).toBe("Z");
          expect(deferralRow.adjustment).toBe(-g.deferralCents);
          expect(deferralRow.gainLoss).toBe(-g.deferralCents);
          expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedOriginalGain - g.deferralCents);
        } else {
          expect(result.warnings.map((warning) => warning.code)).toContain("QOF_COMBINED_ADJUSTMENT_CODE_REVIEW");
          const rows = printedForm8949Rows(mapForm8949Sheets(input, result).sheets);
          expect(rows).toHaveLength(1);
          const row = rows[0];
          if (!row) throw new Error("Missing combined BZ Form 8949 row");
          expect(row.description).toBe("Combined QOF Sale");
          expect(row.code).toBe("BZ");
          expect(row.adjustment).toBe(combinedAdjustmentCents);
          const expectedCombinedGain =
            entered(proceedsCents, g.roundingMode) - entered(g.basisCents, g.roundingMode) + combinedAdjustmentCents;
          expect(row.gainLoss).toBe(expectedCombinedGain);
          expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedCombinedGain);
          expect(result.federal.opportunityZones).toBeUndefined();
        }
      },
    });
  });
});

function sumGain(lots: readonly { proceedsCents: number; costBasisCents: number }[]): number {
  return lots.reduce((total, lot) => total + lot.proceedsCents - lot.costBasisCents, 0);
}
