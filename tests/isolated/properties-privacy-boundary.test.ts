import { expect, it } from "vitest";
import { verifyPrivacyBoundary } from "../../formal/security/check-privacy-boundary.js";
import { quietExpectedErrorLogs } from "../helpers/expected-error-logs.js";

it("verifies the outbound document privacy boundary on every ingest trace", async () => {
  quietExpectedErrorLogs();
  const report = await verifyPrivacyBoundary();
  expect(report.traces).toBe(7);
  expect(report.pdfFallbackChecks).toBe(2);
  expect(report.mcpTraces).toBe(2);
  expect(report.outboundCalls).toBe(0);
  expect(report.structuredTraces).toBeGreaterThan(0);
  expect(report.failureTraces).toBeGreaterThan(0);
  expect(report.httpTraces).toBe(4);
}, 60_000);

it("does not false-positive when epoch millisecond timestamps contain a seeded numeric ZIP", async () => {
  quietExpectedErrorLogs();
  const originalNow = Date.now;
  Date.now = () => 1_797_903_115_000;
  try {
    const report = await verifyPrivacyBoundary();
    expect(report.httpTraces).toBe(4);
    expect(report.traces).toBe(7);
  } finally {
    Date.now = originalNow;
  }
}, 60_000);
