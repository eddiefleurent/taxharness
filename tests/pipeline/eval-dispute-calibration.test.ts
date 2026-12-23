import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkCrossfootTraces, crossfootFixtures } from "../../scripts/eval/dispute-calibration-crossfoot.js";
import {
  computeCalibration,
  countPageRecords,
  disputedFieldCount,
  formatCalibrationTable,
  type GroundTruthLabel,
  type PageTraceRecord,
  parseJsonl,
} from "../../scripts/eval/dispute-calibration-lib.js";
import {
  runLiveCalibration,
  runOfflineSmoke,
  runReplay,
  runReplayTexts,
  tracesFromIngestAudit,
} from "../../scripts/eval/eval-dispute-calibration.js";
import type { NormalizedPage } from "../../src/ai/index.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-dispute-calibration-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function trace(overrides: Partial<PageTraceRecord>): PageTraceRecord {
  return {
    pageId: "page-1",
    formType: "W-2",
    disputes: [],
    escalated: false,
    recordsExpected: 1,
    recordsExtracted: 1,
    totalCostUsd: 0.01,
    ...overrides,
  };
}

describe("dispute-calibration offline smoke", () => {
  it("asserts exact overall and per-form calibration metrics on synthetic fixtures", () => {
    const report = runOfflineSmoke();
    expect(report.mode).toBe("offline");
    expect(report.overall).toMatchObject({
      formType: "ALL",
      pages: 79,
      agreedPages: 69,
      escalatedPages: 10,
      disputedFields: 10,
      agreementRate: 69 / 79,
      disputedFieldsPerPage: 10 / 79,
      escalationRate: 10 / 79,
      judgeCorrect: 2,
      judgeWrong: 1,
      judgeAccuracy: 2 / 3,
      recordsExpected: 157,
      recordsExtracted: 148,
      recordsLost: 9,
      totalCostUsd: 0.2,
      usdPerPage: 0.2 / 79,
    });
    expect(report.byFormType).toMatchObject([
      { formType: "1099-B", pages: 26, judgeCorrect: 1, judgeWrong: 0, judgeAccuracy: 1, recordsLost: 7 },
      { formType: "1099-DA", pages: 50, recordsExpected: 100, recordsExtracted: 98, recordsLost: 2 },
      { formType: "W-2", pages: 3, judgeCorrect: 1, judgeWrong: 1, judgeAccuracy: 0.5, recordsLost: 0 },
    ]);
    expect(formatCalibrationTable(report)).toContain("| ALL | 79 | 0.8734 | 0.1266 | 0.1266 | 2 | 1 | 0.6667 | 157 | 148 | 9 |");
    expect(formatCalibrationTable(report)).toContain("| 1099-B | 26 |");
  });

  it("locates each lost lot on its original physical page, including redacted and empty reads", () => {
    const { traces, labels } = crossfootFixtures();
    const losses = traces.filter((t) => t.escalated).map((t) => [t.pageId, computeCalibration([t], labels).overall.recordsLost]);
    expect(losses).toEqual([
      ["single-lot-1.pdf#1", 1],
      ["single-lot-2.pdf#1", 1],
      ["single-lot-3.pdf#1", 1],
      ["single-lot-4.pdf#1", 1],
      ["redacted.pdf#1", 1],
      ["consolidated-b.pdf#10", 1],
      ["consolidated-da.pdf#25", 2],
    ]);
    const redacted = traces.find((t) => t.pageId === "redacted.pdf#1");
    expect(redacted?.firstRead).toMatchObject({
      capitalLots: expect.arrayContaining([
        { description: "[REDACTED]", source: "1099-b", term: "short", proceedsCents: 1003, basisCents: 502 },
      ]),
    });
    expect(redacted?.finalPage?.capitalLots).toMatchObject([
      { proceedsCents: 1001 },
      { proceedsCents: 1002 },
      { proceedsCents: 1004 },
      { proceedsCents: 1005 },
    ]);
  });

  it("rejects missing pages, duplicate replacements and additional dropped rows without live reads", () => {
    const { traces, labels } = crossfootFixtures();
    const remaining = traces.slice(0, -1);
    expect(() => checkCrossfootTraces(remaining, labels)).toThrow("missing or repeated page");
    expect(() => checkCrossfootTraces([...remaining, remaining.at(-1)!], labels)).toThrow("missing or repeated page");
    expect(() => checkCrossfootTraces([...remaining, { ...traces.at(-1)!, finalPage: { capitalLots: [] } }], labels)).toThrow(
      "calibration regression",
    );
  });

  it("computes agreement versus dispute and escalation rates from disputes", () => {
    const report = computeCalibration(
      [
        trace({ pageId: "agree" }),
        trace({ pageId: "dispute", disputes: ["w2s (printed amounts)", "w2s (printed fields)"], escalated: true }),
        trace({ pageId: "shadow-only", disputes: undefined, telemetry: [{ stage: "extract_b", shadowDisagreements: 1 }] }),
      ],
      [],
      "replay",
    );
    expect(report.overall.pages).toBe(3);
    expect(report.overall.agreedPages).toBe(1);
    expect(report.overall.agreementRate).toBeCloseTo(1 / 3);
    expect(report.overall.disputedFields).toBe(3);
    expect(report.overall.disputedFieldsPerPage).toBe(1);
    expect(report.overall.escalationRate).toBeCloseTo(1 / 3);
  });

  it("derives escalation from escalation telemetry when the trace omits the flag", () => {
    const report = computeCalibration([trace({ escalated: undefined, telemetry: [{ stage: "escalation", estimatedCostUsd: 0.02 }] })]);
    expect(report.overall.escalatedPages).toBe(1);
    expect(report.overall.escalationRate).toBe(1);
    expect(report.overall.totalCostUsd).toBe(0.01);
  });

  it("scores judge correct and wrong picks against independent ground truth", () => {
    const labels: GroundTruthLabel[] = [
      {
        pageId: "judged",
        disputedFields: [
          { field: "w2s[0].box1WagesCents", correctValue: 100 },
          { field: "w2s[0].box2FedWithheldCents", correctValue: 200 },
          { field: "w2s[0].box3SsWagesCents", correctValue: 300 },
        ],
      },
    ];
    const report = computeCalibration(
      [
        trace({
          pageId: "judged",
          disputes: ["w2s (printed amounts)"],
          escalated: true,
          judgeValues: { "w2s[0].box1WagesCents": 100, "w2s[0].box2FedWithheldCents": 999 },
        }),
      ],
      labels,
    );
    expect(report.overall.judgeCorrect).toBe(1);
    expect(report.overall.judgeWrong).toBe(2);
    expect(report.overall.judgeAccuracy).toBeCloseTo(1 / 3);
  });

  it("counts dropped disputed fields in finalPage as judgeWrong and skips unlabeled entries", () => {
    const labels: GroundTruthLabel[] = [
      {
        pageId: "dropped-field",
        disputedFields: [
          { field: "w2s[0].box1WagesCents", correctValue: 100 },
          { field: "w2s[0].box2FedWithheldCents", correctValue: 200 },
          { field: "w2s[0].unlabeledField" },
        ],
      },
    ];
    const report = computeCalibration(
      [
        trace({
          pageId: "dropped-field",
          disputes: ["w2s (printed amounts)"],
          escalated: true,
          finalPage: { w2s: [{ box1WagesCents: 100 }] },
        }),
      ],
      labels,
    );
    expect(report.overall.judgeCorrect).toBe(1);
    expect(report.overall.judgeWrong).toBe(1);
    expect(report.overall.judgeAccuracy).toBe(0.5);
  });

  it("counts records and classifies form types for form1095As and ssa1099s", () => {
    const page1095A = { form1095As: [{ annualEnrollmentPremiumCents: 1_200_000 }] };
    const pageSsa = { ssa1099s: [{ box5NetBenefitsCents: 2_400_000 }, { box5NetBenefitsCents: 1_800_000 }] };
    expect(countPageRecords(page1095A)).toBe(1);
    expect(countPageRecords(pageSsa)).toBe(2);
    const report = computeCalibration(
      [
        trace({ pageId: "aca-1", formType: undefined, recordsExpected: 1, recordsExtracted: undefined, finalPage: page1095A }),
        trace({ pageId: "ssa-1", formType: undefined, recordsExpected: 2, recordsExtracted: undefined, finalPage: pageSsa }),
        trace({
          pageId: "aca-dispute",
          formType: undefined,
          disputeKeys: ["form1095As[0].annualAptcCents"],
          recordsExpected: 1,
          recordsExtracted: 1,
        }),
        trace({
          pageId: "ssa-dispute",
          formType: undefined,
          disputeKeys: ["ssa1099s[0].box5NetBenefitsCents"],
          recordsExpected: 1,
          recordsExtracted: 1,
        }),
      ],
      [],
    );
    expect(report.byFormType.map((row) => row.formType)).toEqual(["1095-A", "SSA-1099"]);
    expect(report.byFormType[0]).toMatchObject({ formType: "1095-A", pages: 2, recordsExpected: 2, recordsExtracted: 2, recordsLost: 0 });
    expect(report.byFormType[1]).toMatchObject({ formType: "SSA-1099", pages: 2, recordsExpected: 3, recordsExtracted: 3, recordsLost: 0 });
  });

  it("resolves judge picks from a labeled judgeValue and from final-page paths", () => {
    const labels: GroundTruthLabel[] = [
      { pageId: "labeled-pick", disputedFields: [{ field: "box1WagesCents", correctValue: 5, judgeValue: 5 }] },
      { pageId: "path-pick", disputedFields: [{ field: "w2s[0].box1WagesCents", correctValue: 777 }] },
    ];
    const report = computeCalibration(
      [
        trace({ pageId: "labeled-pick", disputes: ["x"], escalated: true }),
        trace({ pageId: "path-pick", disputes: ["x"], escalated: true, finalPage: { w2s: [{ box1WagesCents: 123 }] } }),
      ],
      labels,
    );
    expect(report.overall.judgeCorrect).toBe(1);
    expect(report.overall.judgeWrong).toBe(1);
  });

  it("counts dropped records per page without letting extra records cancel a loss", () => {
    const report = computeCalibration([
      trace({ pageId: "dropped", formType: "1099-B", recordsExpected: 5, recordsExtracted: 4 }),
      trace({ pageId: "extra", formType: "1099-B", recordsExpected: 1, recordsExtracted: 3 }),
    ]);
    const broker = report.byFormType.find((row) => row.formType === "1099-B");
    expect(broker).toMatchObject({ recordsExpected: 6, recordsExtracted: 7, recordsLost: 1 });
    expect(report.overall.recordsLost).toBe(1);
  });

  it("groups metrics by form type and keeps an overall row", () => {
    const report = computeCalibration([
      trace({ pageId: "w2", formType: "W-2" }),
      trace({
        pageId: "b1",
        formType: "1099-B",
        disputes: ["capitalLots (record count)"],
        escalated: true,
        recordsExpected: 5,
        recordsExtracted: 4,
      }),
      trace({ pageId: "b2", formType: "1099-B" }),
    ]);
    expect(report.byFormType.map((row) => row.formType)).toEqual(["1099-B", "W-2"]);
    expect(report.byFormType[0]).toMatchObject({ pages: 2, agreementRate: 0.5, escalationRate: 0.5, recordsLost: 1 });
    expect(report.byFormType[1]).toMatchObject({ pages: 1, agreementRate: 1, escalationRate: 0 });
    expect(report.overall.pages).toBe(3);
  });

  it("uses label recordsExpected over trace records when they differ", () => {
    const report = computeCalibration(
      [trace({ pageId: "p", recordsExpected: 99, recordsExtracted: 4 })],
      [{ pageId: "p", recordsExpected: 5 }],
    );
    expect(report.overall.recordsExpected).toBe(5);
    expect(report.overall.recordsLost).toBe(1);
  });
});

describe("dispute-calibration zero-division edges", () => {
  it("reports zero rates for an empty trace set", () => {
    const report = computeCalibration([], []);
    expect(report.byFormType).toEqual([]);
    expect(report.overall).toMatchObject({
      pages: 0,
      agreementRate: 0,
      disputedFieldsPerPage: 0,
      escalationRate: 0,
      judgeCorrect: 0,
      judgeWrong: 0,
      judgeAccuracy: 0,
      recordsExpected: 0,
      recordsExtracted: 0,
      recordsLost: 0,
      totalCostUsd: 0,
      usdPerPage: 0,
    });
    expect(formatCalibrationTable(report)).toContain("| ALL | 0 | 0.0000 |");
  });

  it("reports zero judge accuracy when no labeled disputed field was scored", () => {
    const report = computeCalibration([trace({ disputes: ["w2s (printed amounts)"], escalated: true })], [{ pageId: "page-1" }]);
    expect(report.overall.judgeCorrect).toBe(0);
    expect(report.overall.judgeWrong).toBe(0);
    expect(report.overall.judgeAccuracy).toBe(0);
  });
});

describe("dispute-calibration JSONL replay", () => {
  it("parses JSONL skipping blank lines and rejects malformed lines with their number", () => {
    expect(parseJsonl<{ pageId: string }>('{"pageId":"a"}\n\n{"pageId":"b"}\n')).toEqual([{ pageId: "a" }, { pageId: "b" }]);
    expect(() => parseJsonl('{"pageId":"a"}\nnot-json\n')).toThrow("invalid JSONL at line 2");
  });

  it("replays traces and labels from text", () => {
    const tracesText = [
      JSON.stringify(trace({ pageId: "r1" })),
      JSON.stringify(
        trace({ pageId: "r2", disputes: ["w2s (printed amounts)"], escalated: true, totalCostUsd: 0.03, judgeValues: { f: 1 } }),
      ),
    ].join("\n");
    const labelsText = JSON.stringify({ pageId: "r2", disputedFields: [{ field: "f", correctValue: 1 }] });
    const report = runReplayTexts(tracesText, labelsText);
    expect(report.mode).toBe("replay");
    expect(report.overall).toMatchObject({ pages: 2, agreementRate: 0.5, judgeCorrect: 1, judgeAccuracy: 1, totalCostUsd: 0.04 });
  });

  it("replays traces and labels from files", async () => {
    const dir = tempDir();
    const tracesPath = join(dir, "traces.jsonl");
    const labelsPath = join(dir, "labels.jsonl");
    writeFileSync(
      tracesPath,
      `${JSON.stringify(trace({ pageId: "file-1", formType: "1099-B", recordsExpected: 5, recordsExtracted: 4 }))}\n`,
    );
    writeFileSync(labelsPath, `${JSON.stringify({ pageId: "file-1", formType: "1099-B", recordsExpected: 5 })}\n`);
    const report = await runReplay(tracesPath, labelsPath);
    expect(report.mode).toBe("replay");
    expect(report.overall.recordsLost).toBe(1);
    expect(readFileSync(tracesPath, "utf8")).toContain("file-1");
  });

  it("joins labels by filename and page index aliases without colliding across adjacent pages", () => {
    const report = computeCalibration(
      [
        trace({ pageId: undefined, filename: "broker.pdf", pageIndex: 0, formType: "W-2", recordsExtracted: 1 }),
        trace({ pageId: undefined, filename: "broker.pdf", pageIndex: 1, formType: "1099-B", recordsExtracted: 4 }),
      ],
      [
        { filename: "broker.pdf", pageNumber: 1, formType: "W-2", recordsExpected: 1 },
        { filename: "broker.pdf", pageNumber: 2, formType: "1099-B", recordsExpected: 5 },
      ],
    );
    expect(report.overall.pages).toBe(2);
    expect(report.overall.recordsExpected).toBe(6);
    expect(report.overall.recordsLost).toBe(1);
    const bRow = report.byFormType.find((row) => row.formType === "1099-B");
    expect(bRow?.recordsExpected).toBe(5);
    expect(bRow?.recordsLost).toBe(1);
  });
});

describe("dispute-calibration live mode guard", () => {
  it("refuses live mode when gateway credentials are missing", async () => {
    await expect(runLiveCalibration({ inputsDir: ".", labels: [], env: {} })).rejects.toThrow("Live mode requires OPENROUTER_API_KEY");
  });

  it("isolates per-page records in tracesFromIngestAudit so multi-page PDFs do not bleed across pages", () => {
    const callTelemetry = (shadowDisagreements: number, estimatedCostUsd: number, escalated: boolean) => ({
      stage: "extract_b" as const,
      model: "b",
      promptTokens: 100,
      completionTokens: 50,
      estimatedCostUsd,
      costReported: true,
      latencyMs: 10,
      escalated,
      shadowDisagreements,
      ok: true,
    });
    const audit = [
      {
        filename: "packet.pdf",
        pageIndex: 0,
        skippedAsNoise: false as const,
        triage: { formType: "W-2", formTypeConfidence: 1, route: "native", model: "a", costUsd: 0 },
        modelUsed: "a",
        escalated: false,
        disputeKeys: [],
        telemetry: [callTelemetry(0, 0.01, false)],
        totalCostUsd: 0.01,
        recordsExtracted: 1,
      },
      {
        filename: "packet.pdf",
        pageIndex: 1,
        skippedAsNoise: false as const,
        triage: { formType: "1099-INT", formTypeConfidence: 1, route: "native", model: "a", costUsd: 0 },
        modelUsed: "judge",
        escalated: true,
        disputeKeys: ["form1099Ints.amount", "form1099Ints.count"],
        telemetry: [callTelemetry(1, 0.02, true)],
        totalCostUsd: 0.02,
        recordsExtracted: 1,
      },
    ];
    const recordSources = { w2s: { "0": { uploadIndex: 0, physicalPage: 1 } }, form1099Ints: { "0": { uploadIndex: 0, physicalPage: 2 } } };
    const taxInput = { w2s: [{ box1WagesCents: 5_000_000 }], form1099Ints: [{ box1InterestCents: 120_000 }] };
    const traces = tracesFromIngestAudit(audit, recordSources, 0, taxInput);
    expect(traces).toHaveLength(2);
    expect(traces[0]?.finalPage).toEqual({ w2s: [{ box1WagesCents: 5_000_000 }] });
    expect(traces[1]?.finalPage).toEqual({ form1099Ints: [{ box1InterestCents: 120_000 }] });
    expect(disputedFieldCount(traces[1]!)).toBe(1);
    const report = computeCalibration(traces, [
      { pageId: "packet.pdf#1", recordsExpected: 1 },
      {
        pageId: "packet.pdf#2",
        recordsExpected: 1,
        disputedFields: [{ field: "form1099Ints[0].box1InterestCents", correctValue: 120_000 }],
      },
    ]);
    expect(report.byFormType.map((row) => row.formType)).toEqual(["1099-INT", "W-2"]);
    expect(report.overall.disputedFields).toBe(1);
    expect(report.overall.judgeCorrect).toBe(1);
  });

  it("uses nativePages in tracesFromIngestAudit for recordSources-excluded forms and falls back when absent", () => {
    const envelope = { pageKind: "tax_form" as const, taxYear: 2025, legibility: "clear" as const };
    const makeAudit = (pageIndex: number, formType: string, recordsExtracted = 1) => ({
      filename: "forms.pdf",
      pageIndex,
      skippedAsNoise: false as const,
      triage: { formType: "tax_data", formTypeConfidence: 1, route: "native", model: "a", costUsd: 0 },
      modelUsed: "judge",
      escalated: true,
      disputeKeys: [formType],
      telemetry: [],
      totalCostUsd: 0.01,
      recordsExtracted,
    });
    const audit = [
      makeAudit(0, "form1098s"),
      makeAudit(1, "form3921s"),
      makeAudit(2, "form3922s"),
      makeAudit(3, "form1098Ts"),
      makeAudit(4, "form1095As"),
      {
        filename: "forms.pdf",
        pageIndex: 5,
        skippedAsNoise: false as const,
        triage: { formType: "W-2", formTypeConfidence: 1, route: "native", model: "a", costUsd: 0 },
        modelUsed: "a",
        escalated: false,
        disputeKeys: [],
        telemetry: [],
        totalCostUsd: 0.01,
        recordsExtracted: 1,
      },
    ];
    const nativePages = new Map<string, NormalizedPage>([
      ["forms.pdf#1", { ...envelope, form1098s: [{ box1MortgageInterestCents: 850_000 }] }],
      ["forms.pdf#2", { ...envelope, form3921s: [{ sharesTransferred: "100", exercisePricePerShareMicros: 10_000_000 }] }],
      ["forms.pdf#3", { ...envelope, form3922s: [{ sharesTransferred: "50", purchasePricePerShareMicros: 25_000_000 }] }],
      ["forms.pdf#4", { ...envelope, form1098Ts: [{ box1PaymentsReceivedCents: 400_000 }] }],
      ["forms.pdf#5", { ...envelope, form1095As: [{ annualEnrollmentPremiumCents: 960_000 }] }],
    ]);
    const recordSources = { w2s: { "0": { uploadIndex: 0, physicalPage: 6 } } };
    const taxInput = { w2s: [{ box1WagesCents: 7_000_000 }] };
    const traces = tracesFromIngestAudit(audit, recordSources, 0, taxInput, nativePages);
    expect(traces).toHaveLength(6);
    expect(traces[5]?.finalPage).toEqual({ w2s: [{ box1WagesCents: 7_000_000 }] });
    const report = computeCalibration(traces, [
      {
        pageId: "forms.pdf#1",
        recordsExpected: 1,
        disputedFields: [{ field: "form1098s[0].box1MortgageInterestCents", correctValue: 850_000 }],
      },
      {
        pageId: "forms.pdf#2",
        recordsExpected: 1,
        disputedFields: [{ field: "form3921s[0].exercisePricePerShareMicros", correctValue: 10_000_000 }],
      },
      {
        pageId: "forms.pdf#3",
        recordsExpected: 1,
        disputedFields: [{ field: "form3922s[0].purchasePricePerShareMicros", correctValue: 25_000_000 }],
      },
      {
        pageId: "forms.pdf#4",
        recordsExpected: 1,
        disputedFields: [{ field: "form1098Ts[0].box1PaymentsReceivedCents", correctValue: 400_000 }],
      },
      {
        pageId: "forms.pdf#5",
        recordsExpected: 1,
        disputedFields: [{ field: "form1095As[0].annualEnrollmentPremiumCents", correctValue: 960_000 }],
      },
      { pageId: "forms.pdf#6", recordsExpected: 1 },
    ]);
    expect(report.byFormType.map((row) => row.formType)).toEqual(["1095-A", "1098", "1098-T", "3921", "3922", "W-2"]);
    expect(report.overall.judgeCorrect).toBe(5);
    expect(report.overall.judgeWrong).toBe(0);
    expect(report.overall.judgeAccuracy).toBe(1);
  });
});
