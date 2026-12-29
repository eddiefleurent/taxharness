import { describe, expect, it } from "vitest";
import { checkCrossfootTraces, crossfootFixtures } from "../../scripts/eval/dispute-calibration-crossfoot.js";
import {
  computeCalibration,
  formatCalibrationTable,
  type GroundTruthField,
  type GroundTruthLabel,
  type PageTraceRecord,
} from "../../scripts/eval/dispute-calibration-lib.js";
import { crossfootSales } from "../../src/ai/native-pdf/native-pdf-crossfoot.js";
import {
  anonymizeDisputeKeys,
  diffNativePages,
  mergeAgreedRows,
  partitionAgreedRows,
  pickAgreedNativeRead,
} from "../../src/ai/native-pdf/native-pdf-diff.js";
import { sanitizeDisputeKeys } from "../../src/ai/native-pdf/native-pdf-dispute-shape.js";
import { lostDisputedRecords } from "../../src/ai/native-pdf/native-pdf-guards.js";
import type { NormalizedPage } from "../../src/ai/native-pdf/native-pdf-money.js";
import { verifyLotRowChecksums, verifyStatementTotals } from "../../src/ai/native-pdf/native-pdf-verifier.js";
import { dollars, page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

function signedDollars(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${dollars(abs)}`;
}

function makeLotWire(index: number, proceedsCents: number, basisCents: number, washSaleCents: number) {
  const gainLossCents = proceedsCents - basisCents + washSaleCents;
  return {
    payerOrEmployerName: "Synthetic Broker",
    accountLast4: "9012",
    form8949Box: "A",
    description: `LOT ${index + 1}`,
    dateAcquired: "2025-01-10",
    dateSold: "2025-06-15",
    term: "short" as const,
    covered: true,
    reportedOn1099B: true,
    source: "1099-b" as const,
    proceeds: dollars(proceedsCents),
    basis: dollars(basisCents),
    ...(washSaleCents > 0 ? { washSale: dollars(washSaleCents) } : {}),
    gainLoss: signedDollars(gainLossCents),
  };
}

function makeSummaryWire(rowCount: number, proceedsCents: number, basisCents: number, washSaleCents: number, wholeDollar = false) {
  const gainLossCents = proceedsCents - basisCents + washSaleCents;
  return {
    payerOrEmployerName: "Synthetic Broker",
    accountLast4: "9012",
    form8949Box: "A",
    term: "short" as const,
    covered: true,
    source: "1099-b" as const,
    rowCount,
    wholeDollar,
    proceeds: dollars(proceedsCents),
    basis: dollars(basisCents),
    ...(washSaleCents > 0 ? { washSale: dollars(washSaleCents) } : {}),
    gainLoss: signedDollars(gainLossCents),
  };
}

function makeBrokerPages(lots: Array<{ proceedsCents: number; basisCents: number; washSaleCents: number }>, wholeDollar = false) {
  const totalProceeds = lots.reduce((sum, lot) => sum + lot.proceedsCents, 0);
  const totalBasis = lots.reduce((sum, lot) => sum + lot.basisCents, 0);
  const totalWash = lots.reduce((sum, lot) => sum + lot.washSaleCents, 0);
  const summaryPage = page({
    formTypes: ["1099-B"],
    form1099BSummaries: [makeSummaryWire(lots.length, totalProceeds, totalBasis, totalWash, wholeDollar)],
  });
  const detailPages: NormalizedPage[] = [];
  const midpoint = Math.max(1, Math.ceil(lots.length / 2));
  const chunks = lots.length > 1 ? [lots.slice(0, midpoint), lots.slice(midpoint)] : [lots];
  let offset = 0;
  for (const chunk of chunks) {
    detailPages.push(
      page({
        pageKind: offset === 0 ? "tax_form" : "continuation",
        formTypes: ["1099-B"],
        capitalLots: chunk.map((lot, i) => makeLotWire(offset + i, lot.proceedsCents, lot.basisCents, lot.washSaleCents)),
      }),
    );
    offset += chunk.length;
  }
  return { summaryPage, detailPages, totalProceeds, totalBasis, totalWash };
}

describe("native PDF crossfoot zero false-green properties", () => {
  it("always catches perturbed totals, dropped lots, and bad row checksums on multi-page 1099-B statements", () => {
    runProperty({
      name: "native-pdf-crossfoot-zero-false-greens",
      runs: 40,
      baseSeed: 0xc055_f007,
      generate: (rng) => {
        const lotCount = rng.int(2, 6);
        const lots = Array.from({ length: lotCount }, () => ({
          proceedsCents: rng.int(100, 500_000),
          basisCents: rng.int(100, 500_000),
          washSaleCents: rng.bool(0.4) ? rng.int(1, 10_000) : 0,
        }));
        const fieldIdx = rng.int(0, 2);
        const delta = (rng.bool(0.5) ? 1 : -1) * rng.int(1, 2_500);
        const badLotIdx = rng.int(0, lotCount - 1);
        const dropIdx = rng.int(0, lotCount - 1);
        return { lots, fieldIdx, delta, badLotIdx, dropIdx };
      },
      check: ({ lots, fieldIdx, delta, badLotIdx, dropIdx }) => {
        const { summaryPage, detailPages, totalProceeds, totalBasis, totalWash } = makeBrokerPages(lots, false);
        const cleanPages = [summaryPage, ...detailPages].map((p, pageIndex) => ({ pageIndex, page: p }));
        const cleanResult = verifyStatementTotals(cleanPages);
        expect(cleanResult.mismatches.size).toBe(0);
        expect(cleanResult.verifiedPages.size).toBe(detailPages.length);

        const exactCrossfoot = crossfootSales(
          { rowCount: lots.length, proceedsCents: totalProceeds, basisCents: totalBasis, washSaleCents: totalWash },
          lots,
        );
        expect(exactCrossfoot.issues).toEqual([]);

        const perturbedField = (["proceedsCents", "basisCents", "washSaleCents"] as const)[fieldIdx]!;
        const perturbedSummary = { rowCount: lots.length, proceedsCents: totalProceeds, basisCents: totalBasis, washSaleCents: totalWash };
        const candidateValue = perturbedSummary[perturbedField] + delta;
        perturbedSummary[perturbedField] = candidateValue < 0 && perturbedField === "washSaleCents" ? -delta : candidateValue;
        const expectedLabel = perturbedField.replace("Cents", "");
        expect(crossfootSales(perturbedSummary, lots).issues).toContain(expectedLabel);

        const badSummaryPage = page({
          formTypes: ["1099-B"],
          form1099BSummaries: [
            makeSummaryWire(
              lots.length,
              perturbedSummary.proceedsCents,
              perturbedSummary.basisCents,
              perturbedSummary.washSaleCents,
              false,
            ),
          ],
        });
        const badStatement = verifyStatementTotals([
          { pageIndex: 0, page: badSummaryPage },
          ...detailPages.map((p, idx) => ({ pageIndex: idx + 1, page: p })),
        ]);
        expect(badStatement.mismatches.has(0)).toBe(true);

        const droppedLots = lots.filter((_, i) => i !== dropIdx);
        expect(
          crossfootSales(
            { rowCount: lots.length, proceedsCents: totalProceeds, basisCents: totalBasis, washSaleCents: totalWash },
            droppedLots,
          ).issues.length,
        ).toBeGreaterThan(0);

        const allLots = detailPages.flatMap((p) => p.capitalLots ?? []);
        expect(verifyLotRowChecksums(allLots).failingIndices).toEqual([]);
        const corruptedLots = allLots.map((lot, i) =>
          i === badLotIdx ? { ...lot, gainLossCents: (lot.gainLossCents ?? 0) + (delta === 0 ? 1 : delta) } : lot,
        );
        expect(verifyLotRowChecksums(corruptedLots).failingIndices).toEqual([badLotIdx]);
        const withVoided = [...allLots, { ...corruptedLots[badLotIdx]!, voided: true }];
        expect(verifyLotRowChecksums(withVoided).failingIndices).toEqual([]);
      },
    });
  });

  it("rejects whole-dollar summary totals strictly outside printable rounding intervals", () => {
    runProperty({
      name: "native-pdf-crossfoot-whole-dollar-bounds",
      runs: 30,
      baseSeed: 0xc055_b00d,
      generate: (rng) => {
        const lotCount = rng.int(2, 5);
        const lots = Array.from({ length: lotCount }, () => ({
          proceedsCents: rng.int(10, 5_000) * 100,
          basisCents: rng.int(10, 5_000) * 100,
          washSaleCents: 0,
        }));
        const extraDollars = rng.int(1, 20);
        return { lots, extraDollars };
      },
      check: ({ lots, extraDollars }) => {
        const sumProceeds = lots.reduce((sum, lot) => sum + lot.proceedsCents, 0);
        const sumBasis = lots.reduce((sum, lot) => sum + lot.basisCents, 0);
        const maxPositiveSlip = lots.length * 49 + 50;
        const outsideCents = Math.ceil((maxPositiveSlip + extraDollars * 100) / 100) * 100;
        const result = crossfootSales(
          { proceedsCents: sumProceeds + outsideCents, basisCents: sumBasis, washSaleCents: 0, wholeDollar: true },
          lots,
        );
        expect(result.issues).toContain("proceeds");
      },
    });
  });
});

describe("native PDF diff, lossless merge, and dispute-calibration properties", () => {
  it("keeps lossless merges at zero lost records and detects conflicting fields and dropped records", () => {
    runProperty({
      name: "native-pdf-diff-merge-record-conservation",
      runs: 35,
      baseSeed: 0xd15f_0001,
      generate: (rng) => {
        const intCount = rng.int(2, 5);
        const ints = Array.from({ length: intCount }, (_, i) => ({
          payerOrEmployerName: `Synthetic Bank ${i + 1}`,
          accountLast4: `${1000 + i}`,
          box1Interest: dollars(rng.int(100, 99_999)),
        }));
        const conflictIdx = rng.int(0, intCount - 1);
        const deltaCents = rng.int(1, 5_000);
        const judgePicksA = rng.bool(0.5);
        return { ints, conflictIdx, deltaCents, judgePicksA };
      },
      check: ({ ints, conflictIdx, deltaCents, judgePicksA }) => {
        const pageA = page({ formTypes: ["1099-INT"], form1099Ints: ints });
        const identicalB = page({ formTypes: ["1099-INT"], form1099Ints: ints.map((row) => ({ ...row })) });
        expect(diffNativePages(pageA, identicalB)).toEqual([]);
        expect(pickAgreedNativeRead(pageA, identicalB).page.form1099Ints?.length).toBe(ints.length);

        const changedAmountCents = Math.round(Number(ints[conflictIdx]!.box1Interest) * 100) + deltaCents;
        const conflictingB = page({
          formTypes: ["1099-INT"],
          form1099Ints: ints.map((row, i) => (i === conflictIdx ? { ...row, box1Interest: dollars(changedAmountCents) } : { ...row })),
        });
        const disputes = diffNativePages(pageA, conflictingB);
        expect(disputes.length).toBeGreaterThan(0);
        const sanitized = anonymizeDisputeKeys(disputes, pageA, conflictingB);
        expect(sanitizeDisputeKeys(sanitized)).toEqual(sanitized);

        const partition = partitionAgreedRows("form1099Ints", pageA, conflictingB);
        expect(partition.agreed.length).toBe(ints.length - 1);
        expect(partition.disputedA.length).toBe(1);
        expect(partition.disputedB.length).toBe(1);

        const judgeChoice = judgePicksA ? pageA.form1099Ints![conflictIdx]! : conflictingB.form1099Ints![conflictIdx]!;
        const mergedRows = mergeAgreedRows(partition, [judgeChoice]);
        expect(mergedRows).toHaveLength(ints.length);

        expect(lostDisputedRecords(page({}), { form1099Ints: partition }, [])).toBe(true);
        expect(mergeAgreedRows(partition, [])).toBeUndefined();

        const droppedB = page({ formTypes: ["1099-INT"], form1099Ints: ints.filter((_, i) => i !== conflictIdx) });
        const dropDisputes = diffNativePages(pageA, droppedB);
        expect(dropDisputes).toContain("form1099Ints (record count)");
        const dropPartition = partitionAgreedRows("form1099Ints", pageA, droppedB);
        expect(lostDisputedRecords(page({}), { form1099Ints: dropPartition }, [])).toBe(true);
      },
    });
  });

  it("matches independent oracle calibration metrics across agreeing, conflicting, dropped, and invalid-crossfoot pages", () => {
    runProperty({
      name: "dispute-calibration-oracle-parity",
      runs: 25,
      baseSeed: 0xca11_b847,
      generate: (rng) => {
        const agreedIntCount = rng.int(1, 5);
        const conflictingIntCount = rng.int(1, 4);
        const droppedLotPages = rng.int(1, 4);
        const invalidCrossfootPages = rng.int(1, 3);
        const judgeOutcomes = Array.from({ length: conflictingIntCount }, () => rng.bool(0.7));
        const droppedPerPage = Array.from({ length: droppedLotPages }, () => rng.int(1, 2));
        return { agreedIntCount, conflictingIntCount, droppedLotPages, invalidCrossfootPages, judgeOutcomes, droppedPerPage };
      },
      check: ({ agreedIntCount, conflictingIntCount, droppedLotPages, invalidCrossfootPages, judgeOutcomes, droppedPerPage }) => {
        const traces: PageTraceRecord[] = [];
        const labels: GroundTruthLabel[] = [];
        let expectedAgreedPages = 0;
        let expectedEscalatedPages = 0;
        let expectedDisputedFields = 0;
        let expectedJudgeCorrect = 0;
        let expectedJudgeWrong = 0;
        let expectedRecordsTotal = 0;
        let expectedRecordsExtracted = 0;
        let expectedRecordsLost = 0;

        for (let i = 0; i < agreedIntCount; i++) {
          const p = page({
            formTypes: ["1099-INT"],
            form1099Ints: [{ payerOrEmployerName: `Bank ${i}`, box1Interest: dollars(1000 + i * 17) }],
          });
          const disputes = diffNativePages(p, p);
          const merged = pickAgreedNativeRead(p, p).page;
          const pageId = `agreed-int-${i}.pdf#1`;
          traces.push({
            pageId,
            filename: `agreed-int-${i}.pdf`,
            pageNumber: 1,
            formType: "1099-INT",
            disputes,
            escalated: false,
            finalPage: merged,
          });
          labels.push({ pageId, formType: "1099-INT", recordsExpected: 1 });
          expectedAgreedPages += 1;
          expectedRecordsTotal += 1;
          expectedRecordsExtracted += 1;
        }

        for (let i = 0; i < conflictingIntCount; i++) {
          const truthCents = 2500 + i * 100;
          const wrongCents = truthCents + 500;
          const pageA = page({
            formTypes: ["1099-INT"],
            form1099Ints: [{ payerOrEmployerName: `Conflict Bank ${i}`, box1Interest: dollars(truthCents) }],
          });
          const pageB = page({
            formTypes: ["1099-INT"],
            form1099Ints: [{ payerOrEmployerName: `Conflict Bank ${i}`, box1Interest: dollars(wrongCents) }],
          });
          const disputes = diffNativePages(pageA, pageB);
          const isCorrect = judgeOutcomes[i]!;
          const pickedPage = isCorrect ? pageA : pageB;
          const pageId = `conflict-int-${i}.pdf#1`;
          const disputedFields: GroundTruthField[] = [{ field: "form1099Ints[0].box1InterestCents", expectedValue: truthCents }];
          traces.push({
            pageId,
            filename: `conflict-int-${i}.pdf`,
            pageNumber: 1,
            formType: "1099-INT",
            disputes,
            escalated: true,
            finalPage: pickedPage,
          });
          labels.push({ pageId, formType: "1099-INT", recordsExpected: 1, disputedFields });
          expectedEscalatedPages += 1;
          expectedDisputedFields += disputes.length;
          if (isCorrect) expectedJudgeCorrect += 1;
          else expectedJudgeWrong += 1;
          expectedRecordsTotal += 1;
          expectedRecordsExtracted += 1;
        }

        for (let i = 0; i < droppedLotPages; i++) {
          const dropCount = droppedPerPage[i]!;
          const totalLots = dropCount + 1;
          const lots = Array.from({ length: totalLots }, (_, j) => makeLotWire(j, 10000 + j * 100, 8000, 0));
          const fullPage = page({ formTypes: ["1099-B"], capitalLots: lots });
          const partialPage = page({ formTypes: ["1099-B"], capitalLots: lots.slice(dropCount) });
          const disputes = diffNativePages(fullPage, partialPage);
          const pageId = `dropped-b-${i}.pdf#1`;
          traces.push({
            pageId,
            filename: `dropped-b-${i}.pdf`,
            pageNumber: 1,
            formType: "1099-B",
            disputes,
            escalated: disputes.length > 0,
            finalPage: partialPage,
          });
          labels.push({ pageId, formType: "1099-B", recordsExpected: totalLots });
          expectedEscalatedPages += 1;
          expectedDisputedFields += disputes.length;
          expectedRecordsTotal += totalLots;
          expectedRecordsExtracted += totalLots - dropCount;
          expectedRecordsLost += dropCount;
        }

        for (let i = 0; i < invalidCrossfootPages; i++) {
          const lots = [{ proceedsCents: 15_000, basisCents: 10_000, washSaleCents: 0 }];
          const badSummary = page({ formTypes: ["1099-B"], form1099BSummaries: [makeSummaryWire(1, 15_500, 10_000, 0, false)] });
          const detailPage = page({
            formTypes: ["1099-B"],
            capitalLots: lots.map((lot, j) => makeLotWire(j, lot.proceedsCents, lot.basisCents, lot.washSaleCents)),
          });
          const check = verifyStatementTotals([
            { pageIndex: 0, page: badSummary },
            { pageIndex: 1, page: detailPage },
          ]);
          expect(check.mismatches.has(0)).toBe(true);
          const pageId = `bad-xfoot-${i}.pdf#1`;
          traces.push({
            pageId,
            filename: `bad-xfoot-${i}.pdf`,
            pageNumber: 1,
            formType: "1099-B",
            disputes: ["form1099BSummaries (crossfoot mismatch)"],
            escalated: true,
            finalPage: badSummary,
          });
          labels.push({ pageId, formType: "1099-B", recordsExpected: 1 });
          expectedEscalatedPages += 1;
          expectedDisputedFields += 1;
          expectedRecordsTotal += 1;
          expectedRecordsExtracted += 1;
        }

        const report = computeCalibration(traces, labels, "offline-regression");
        const totalPages = agreedIntCount + conflictingIntCount + droppedLotPages + invalidCrossfootPages;
        expect(report.mode).toBe("offline-regression");
        expect(report.overall.pages).toBe(totalPages);
        expect(report.overall.agreedPages).toBe(expectedAgreedPages);
        expect(report.overall.agreementRate).toBeCloseTo(expectedAgreedPages / totalPages, 12);
        expect(report.overall.escalatedPages).toBe(expectedEscalatedPages);
        expect(report.overall.escalationRate).toBeCloseTo(expectedEscalatedPages / totalPages, 12);
        expect(report.overall.disputedFields).toBe(expectedDisputedFields);
        expect(report.overall.judgeCorrect).toBe(expectedJudgeCorrect);
        expect(report.overall.judgeWrong).toBe(expectedJudgeWrong);
        expect(report.overall.judgeAccuracy).toBeCloseTo(expectedJudgeCorrect / conflictingIntCount, 12);
        expect(report.overall.recordsExpected).toBe(expectedRecordsTotal);
        expect(report.overall.recordsExtracted).toBe(expectedRecordsExtracted);
        expect(report.overall.recordsLost).toBe(expectedRecordsLost);
        expect(report.overall.recordsLost).toBeGreaterThan(0);

        const losslessReport = computeCalibration(
          traces.slice(0, agreedIntCount + conflictingIntCount),
          labels.slice(0, agreedIntCount + conflictingIntCount),
          "lossless-only",
        );
        expect(losslessReport.overall.recordsLost).toBe(0);

        const table = formatCalibrationTable(report);
        expect(table).toContain("| 1099-INT |");
        expect(table).toContain("| 1099-B |");
        expect(table).toContain("| ALL |");
      },
    });
  });

  it("passes the built-in 75-page offline Crossfoot calibration regression check", () => {
    const { traces, labels } = crossfootFixtures();
    expect(() => checkCrossfootTraces(traces, labels)).not.toThrow();
    const report = computeCalibration(traces, labels, "offline");
    expect(report.overall.recordsLost).toBe(8);
    expect(report.overall.agreementRate).toBeCloseTo(68 / 75, 12);
    expect(report.overall.escalationRate).toBeCloseTo(7 / 75, 12);
  });
});
