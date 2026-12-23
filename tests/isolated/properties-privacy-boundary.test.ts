import { expect, it } from "vitest";
import { verifyPrivacyBoundary } from "../../formal/security/check-privacy-boundary.js";
import { quietExpectedErrorLogs } from "../helpers/expected-error-logs.js";

it("verifies the outbound document privacy boundary on every ingest trace", async () => {
  quietExpectedErrorLogs();
  const report = await verifyPrivacyBoundary();
  expect(report.traces).toBe(12);
  expect(report.pdfFallbackChecks).toBe(5);
  expect(report.mcpTraces).toBe(2);
  expect(report.concurrentRoundTripPages).toBe(4);
  expect(report.openRouterRequests).toBeGreaterThan(0);
  expect(report.structuredTraces).toBeGreaterThan(0);
  expect(report.failureTraces).toBeGreaterThan(0);
  expect(report.httpTraces).toBe(4);
  expect(report.sinks.triage).toBeGreaterThan(0);
  expect(report.sinks.extract).toBeGreaterThan(0);
  expect(report.sinks.judge).toBeGreaterThan(0);
  expect(report.serverPdfScope).toContain("OpenRouter");
  expect(report.serverPdfScope).toContain("provider.zdr: true");
}, 60_000);

it("does not false-positive when epoch millisecond timestamps contain a seeded numeric ZIP", async () => {
  quietExpectedErrorLogs();
  const originalNow = Date.now;
  Date.now = () => 1_797_903_115_000;
  try {
    const report = await verifyPrivacyBoundary();
    expect(report.httpTraces).toBe(4);
    expect(report.traces).toBe(12);
  } finally {
    Date.now = originalNow;
  }
}, 60_000);
