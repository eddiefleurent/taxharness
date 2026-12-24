import { describe, expect, it } from "vitest";
import { getMcpPrompt } from "../../src/mcp/core/prompts.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

function baseWagesDraft(
  filingStatus: "single" | "mfj" | "hoh" | "mfs",
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.25),
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  };
}

describe("Qualifying Surviving Spouse filingStatus pairing guard", () => {
  it("blocks filing with QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH for non-mfj statuses without silently changing filingStatus", () => {
    runProperty({
      name: "qss non-mfj filingStatus mismatch blocks filing",
      runs: 30,
      baseSeed: 0x2025_0001,
      generate: (rng) => ({ filingStatus: rng.pick(["single", "hoh", "mfs"] as const), wagesDollars: rng.int(20_000, 200_000) }),
      check: ({ filingStatus, wagesDollars }) => {
        const input = baseWagesDraft(filingStatus, wagesDollars * 100, { qualifyingSurvivingSpouse: true });
        const result = calculateReturn(input);
        expect(result.filingStatus).toBe(filingStatus);
        const warning = result.warnings.find((w) => w.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH");
        expect(warning?.code).toBe("QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH");
        expect(warning?.message).toContain("mfj");
        expect(warning?.message).toContain("qualifyingSurvivingSpouse");
        const policy = warningReadinessPolicy("QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH");
        expect(policy?.disposition).toBe("blocking");
        const readiness = filingReadiness(input, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.some((r) => r.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH")).toBe(true);
        const withReviewed = filingReadiness(
          { ...input, reviewedWarnings: ["QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH"] },
          result,
        );
        expect(withReviewed.status).toBe("draft");
        expect(withReviewed.reasons.some((r) => r.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH")).toBe(true);
        expect(warningAnchor("QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH", input)).toBe("return-filing-status");
      },
    });
  });

  it("reproduces the 2025 $90,000 wages oracle: mfj + QSS computes $6,546 and is ready; single + QSS stays single ($11,255) and is blocked", () => {
    const validQss = baseWagesDraft("mfj", 9_000_000, { qualifyingSurvivingSpouse: true });
    const validResult = calculateReturn(validQss);
    expect(validResult.federal.totalTaxCents).toBe(654_600);
    expect(validResult.warnings.some((w) => w.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH")).toBe(false);
    expect(filingReadiness(validQss, validResult).status).toBe("ready");

    const invalidQss = baseWagesDraft("single", 9_000_000, { qualifyingSurvivingSpouse: true });
    const invalidResult = calculateReturn(invalidQss);
    expect(invalidResult.filingStatus).toBe("single");
    expect(invalidResult.federal.totalTaxCents).toBe(1_125_500);
    const readiness = filingReadiness(invalidQss, invalidResult);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH")).toBe(true);
  });

  it("never raises the mismatch warning when qualifyingSurvivingSpouse is absent or false", () => {
    for (const filingStatus of ["single", "mfj", "hoh", "mfs"] as const) {
      for (const qss of [undefined, false] as const) {
        const input = baseWagesDraft(filingStatus, 9_000_000, qss === undefined ? {} : { qualifyingSurvivingSpouse: qss });
        const result = calculateReturn(input);
        expect(result.warnings.some((w) => w.code === "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH")).toBe(false);
      }
    }
  });

  it("documents the mfj + qualifyingSurvivingSpouse pairing in schemas, folder_to_filed prompt, and prompts/get errors", () => {
    const filingStatusDesc = TaxReturnInputSchema.shape.filingStatus.description ?? "";
    const qssDesc = TaxReturnInputSchema.shape.qualifyingSurvivingSpouse.description ?? "";
    expect(filingStatusDesc).toContain("mfj");
    expect(filingStatusDesc).toContain("qualifyingSurvivingSpouse");
    expect(qssDesc).toContain("mfj");

    const prompt = getMcpPrompt("folder_to_filed", { taxYear: 2025 });
    expect(prompt.ok).toBe(true);
    if (prompt.ok) {
      const text = prompt.prompt.messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n");
      expect(text).toContain("qualifyingSurvivingSpouse");
      expect(text).toContain("mfj");
    }

    for (const badStatus of ["qss", "QSS", "qualifying_surviving_spouse", "qualifying_widower"]) {
      const res = handleMcpRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "prompts/get",
        params: { name: "folder_to_filed", arguments: { filingStatus: badStatus } },
      });
      expect(res && "error" in res).toBe(true);
      const message = (res as { error: { message: string } }).error.message;
      expect(message).toContain("mfj");
      expect(message).toContain("qualifyingSurvivingSpouse");
      expect(message).not.toContain(badStatus);
    }
  });
});
