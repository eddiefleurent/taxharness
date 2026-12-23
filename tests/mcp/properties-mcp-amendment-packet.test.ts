import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  form1099Ints: [{ id: "synthetic-private-id", payer: "Private Example Bank", box1InterestCents: 228000 }],
};
const amendment = {
  original: { ...input, form1099Ints: [] },
  previouslyAdjusted: false,
  reason: "income",
  confirmed: true,
  paidCents: 0,
  overpaymentCents: 0,
};
const templates = ["f1040x", "f1040", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(`assets/forms/2025/${key}.pdf`));
const call = (options: Record<string, unknown>) => dispatchWorkspaceTool("taxharness_amend_return", { input, amendment, ...options });

describe("local MCP amendment packet opt-in", () => {
  it("requires an explicit packet request and an absolute destination while leaving preview unchanged", async () => {
    const preview = await call({});
    expect(preview.isError).toBeUndefined();
    expect(await call({ packet: false })).toEqual(preview);
    expect(preview.structuredContent).not.toHaveProperty("packet");
    expect(preview.structuredContent).not.toHaveProperty("draft");
    for (const args of [{ packet: true }, { packet: true, outputDir: "relative" }, { packet: "true" }]) {
      const rejected = await call(args);
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected)).not.toMatch(/Private Example Bank|synthetic-private-id/i);
    }
  });

  it("leaves the destination empty when a corrected return needs review", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amend-gate-")));
    try {
      const uncertain = {
        ...input,
        w2s: [{ id: "w", employer: "Employer", owner: "primary", ownerUncertain: true, box1WagesCents: 5000000, box2FedWithheldCents: 0 }],
      };
      const rejected = await call({ packet: true, outputDir: root, input: uncertain });
      expect(rejected.isError).toBe(true);
      expect(readdirSync(root)).toEqual([]);
      expect(JSON.stringify(rejected)).not.toContain(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!templates && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
    "writes a private editable packet once without disclosing paths or source identifiers",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "amend-output-")));
      try {
        const request = { packet: true, outputDir: root };
        const result = await call(request);
        const file = "f1040x-packet.pdf";
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toMatchObject({
          packet: file,
          forms: ["f1040x", "f1040", "f1040sb"],
          removedForms: [],
          pageCount: 6,
          report: { draft: true, taxYear: 2025 },
        });
        expect(JSON.stringify(result)).not.toMatch(/Private Example Bank|synthetic-private-id|%PDF-/i);
        expect(JSON.stringify(result)).not.toContain(root);
        expect(readdirSync(root)).toEqual([file]);
        const path = join(root, file);
        expect(statSync(path).mode & 0o777).toBe(0o600);
        const saved = readFileSync(path);
        const pdf = await PDFDocument.load(saved);
        expect(pdf.getPageCount()).toBe(6);
        expect(pdf.getForm().getTextField("f1040.topmostSubform[0].Page1[0].f1_59[0]").getText()).toBe("2,280");
        expect((await call(request)).isError).toBe(true);
        expect(readFileSync(path).equals(saved)).toBe(true);
        expect(readdirSync(root)).toEqual([file]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30000,
  );
});
