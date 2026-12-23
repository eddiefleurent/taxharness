import { expect, it } from "vitest";
import { verifyReadinessMatrix } from "../../formal/federal/check-readiness-matrix.js";

it("verifies every reachable readiness, scope-fence, and dependent-credit matrix combination", () => {
  const report = verifyReadinessMatrix();
  expect(report.matrixARows).toBeGreaterThanOrEqual(34);
  expect(report.matrixBRows).toBeGreaterThanOrEqual(92);
  expect(report.precedenceRows).toBeGreaterThanOrEqual(67);
  expect(report.additionalReasonChecks).toBeGreaterThanOrEqual(454);
  expect(report.combinations).toBeGreaterThanOrEqual(647);
  expect(report.combinations).toBe(report.matrixARows + report.matrixBRows + report.precedenceRows + report.additionalReasonChecks);
}, 30_000);
