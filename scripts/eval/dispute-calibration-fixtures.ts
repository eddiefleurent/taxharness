import { diffNativePages, type NormalizedPage } from "../../src/ai/index.js";
import type { CalibrationMetrics, CalibrationReport, GroundTruthLabel, PageTraceRecord } from "./dispute-calibration-lib.js";

const ENVELOPE = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

function w2Page(box1WagesCents: number, box2FedWithheldCents: number): NormalizedPage {
  return { ...ENVELOPE, formTypes: ["W-2"], w2s: [{ box1WagesCents, box2FedWithheldCents }] };
}

function lotRows(count: number): NormalizedPage {
  return {
    ...ENVELOPE,
    formTypes: ["1099-B"],
    capitalLots: Array.from({ length: count }, (_, index) => ({
      term: "unknown",
      source: "1099-b",
      proceedsCents: 100 * (index + 1),
      basisCents: 50,
    })),
  };
}

export interface SyntheticFixtures {
  traces: PageTraceRecord[];
  labels: GroundTruthLabel[];
  expectedOverall: CalibrationMetrics;
  expectedByFormType: CalibrationMetrics[];
}

export function buildSyntheticFixtures(): SyntheticFixtures {
  const agreedA = w2Page(5_000_000, 550_000);
  const agreedB = w2Page(5_000_000, 550_000);
  const correctA = w2Page(5_000_000, 550_000);
  const correctB = w2Page(4_000_000, 550_000);
  const wrongA = w2Page(5_000_000, 550_000);
  const wrongB = w2Page(5_000_000, 450_000);
  const droppedA = lotRows(5);
  const droppedB = lotRows(4);
  const traces: PageTraceRecord[] = [
    {
      pageId: "synthetic-w2-agree",
      formType: "W-2",
      disputes: diffNativePages(agreedA, agreedB),
      escalated: false,
      recordsExpected: 1,
      recordsExtracted: 1,
      totalCostUsd: 0.02,
      telemetry: [{ stage: "extract_b", estimatedCostUsd: 0.02, shadowDisagreements: 0 }],
    },
    {
      pageId: "synthetic-w2-judge-correct",
      formType: "W-2",
      disputes: diffNativePages(correctA, correctB),
      escalated: true,
      recordsExpected: 1,
      recordsExtracted: 1,
      totalCostUsd: 0.05,
      judgeValues: { "w2s[0].box1WagesCents": 5_000_000 },
      telemetry: [{ stage: "escalation", estimatedCostUsd: 0.05 }],
    },
    {
      pageId: "synthetic-w2-judge-wrong",
      formType: "W-2",
      disputes: diffNativePages(wrongA, wrongB),
      escalated: true,
      recordsExpected: 1,
      recordsExtracted: 1,
      totalCostUsd: 0.05,
      judgeValues: { "w2s[0].box2FedWithheldCents": 450_000 },
      telemetry: [{ stage: "escalation", estimatedCostUsd: 0.05 }],
    },
    {
      pageId: "synthetic-1099b-dropped",
      formType: "1099-B",
      disputes: diffNativePages(droppedA, droppedB),
      escalated: true,
      recordsExpected: 5,
      recordsExtracted: 4,
      totalCostUsd: 0.08,
      judgeValues: { "capitalLots[0].proceedsCents": 100 },
      telemetry: [{ stage: "escalation", estimatedCostUsd: 0.08 }],
    },
  ];
  const labels: GroundTruthLabel[] = [
    { pageId: "synthetic-w2-agree", formType: "W-2", recordsExpected: 1 },
    {
      pageId: "synthetic-w2-judge-correct",
      formType: "W-2",
      recordsExpected: 1,
      disputedFields: [{ field: "w2s[0].box1WagesCents", correctValue: 5_000_000 }],
    },
    {
      pageId: "synthetic-w2-judge-wrong",
      formType: "W-2",
      recordsExpected: 1,
      disputedFields: [{ field: "w2s[0].box2FedWithheldCents", correctValue: 550_000 }],
    },
    {
      pageId: "synthetic-1099b-dropped",
      formType: "1099-B",
      recordsExpected: 5,
      disputedFields: [{ field: "capitalLots[0].proceedsCents", correctValue: 100 }],
    },
  ];
  const expectedOverall: CalibrationMetrics = {
    formType: "ALL",
    pages: 4,
    agreedPages: 1,
    escalatedPages: 3,
    disputedFields: 3,
    agreementRate: 0.25,
    disputedFieldsPerPage: 0.75,
    escalationRate: 0.75,
    judgeCorrect: 2,
    judgeWrong: 1,
    judgeAccuracy: 2 / 3,
    recordsExpected: 8,
    recordsExtracted: 7,
    recordsLost: 1,
    totalCostUsd: 0.2,
    usdPerPage: 0.05,
  };
  const expectedByFormType: CalibrationMetrics[] = [
    {
      formType: "1099-B",
      pages: 1,
      agreedPages: 0,
      escalatedPages: 1,
      disputedFields: 1,
      agreementRate: 0,
      disputedFieldsPerPage: 1,
      escalationRate: 1,
      judgeCorrect: 1,
      judgeWrong: 0,
      judgeAccuracy: 1,
      recordsExpected: 5,
      recordsExtracted: 4,
      recordsLost: 1,
      totalCostUsd: 0.08,
      usdPerPage: 0.08,
    },
    {
      formType: "W-2",
      pages: 3,
      agreedPages: 1,
      escalatedPages: 2,
      disputedFields: 2,
      agreementRate: 1 / 3,
      disputedFieldsPerPage: 2 / 3,
      escalationRate: 2 / 3,
      judgeCorrect: 1,
      judgeWrong: 1,
      judgeAccuracy: 0.5,
      recordsExpected: 3,
      recordsExtracted: 3,
      recordsLost: 0,
      totalCostUsd: 0.12,
      usdPerPage: 0.04,
    },
  ];
  return { traces, labels, expectedOverall, expectedByFormType };
}

export function assertSyntheticCalibration(report: CalibrationReport, fixtures: SyntheticFixtures): void {
  const check = (label: string, actual: CalibrationMetrics, expected: CalibrationMetrics) => {
    for (const [key, value] of Object.entries(expected)) {
      const values: Record<string, unknown> = { ...actual };
      const got = values[key];
      const matches = typeof value === "number" ? typeof got === "number" && Math.abs(got - value) < 1e-9 : got === value;
      if (!matches) throw new Error(`offline dispute-calibration ${label}.${key} ${String(got)} !== ${String(value)}`);
    }
  };
  check("overall", report.overall, fixtures.expectedOverall);
  if (report.byFormType.length !== fixtures.expectedByFormType.length) {
    throw new Error(`offline dispute-calibration form types ${report.byFormType.length} !== ${fixtures.expectedByFormType.length}`);
  }
  for (const [index, expected] of fixtures.expectedByFormType.entries()) {
    const actual = report.byFormType[index];
    if (actual === undefined) throw new Error(`offline dispute-calibration missing form type ${expected.formType}`);
    check(expected.formType, actual, expected);
  }
}
