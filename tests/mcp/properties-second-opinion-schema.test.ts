import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { SECOND_OPINION_TOOL } from "../../src/mcp/core/second-opinion-tool.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { WORKPAPER_VERIFY_TOOL } from "../../src/mcp/core/workpaper-tool.js";

const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "cents",
  w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Payroll", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_000_000 }],
};

describe("second opinion and workpaper schema alignment", () => {
  it("requires packet.taxYear and accepts optional evidence sourceKind", () => {
    const properties = SECOND_OPINION_TOOL.inputSchema.properties as Record<string, unknown> | undefined;
    expect(properties?.packet).toMatchObject({ required: ["taxYear", "lines"] });
    const missing = dispatchReasoningTool("taxharness_second_opinion", {
      input,
      packet: { lines: [{ form: "Form 1040", line: "11", amountCents: 0 }] },
    });
    expect(missing.isError).toBe(true);
    expect(JSON.stringify(missing)).toContain("packet.taxYear");
    const accepted = dispatchReasoningTool("taxharness_second_opinion", {
      input,
      packet: {
        taxYear: 2025,
        lines: [
          {
            form: "Form 1040",
            line: "11",
            amountCents: 0,
            evidence: { page: 1, printedLabel: "Adjusted gross income", legibility: "clear", sourceKind: "manual" },
          },
        ],
      },
    });
    expect(accepted.isError).toBeFalsy();
    expect(JSON.stringify(accepted.structuredContent)).toContain("manual");
  });

  it("advertises intent on workpaper verification and does not reject it as an unexpected argument", () => {
    expect(WORKPAPER_VERIFY_TOOL.inputSchema.properties).toHaveProperty("intent");
    const result = dispatchToolCall("taxharness_workpaper_verify", { bundleBase64: "not-a-zip", intent: "verify workpaper" });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("base64");
    expect(JSON.stringify(result)).not.toContain("Unexpected tool argument");
  });
});
