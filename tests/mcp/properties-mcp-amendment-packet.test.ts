import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { generateAmendmentPacket } from "../../src/export/index.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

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
        const path = join(root, file);
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toMatchObject({
          packet: file,
          path,
          forms: ["f1040x", "f1040", "f1040sb"],
          removedForms: [],
          pageCount: 6,
          report: { draft: true, taxYear: 2025 },
        });
        expect(JSON.stringify(result)).not.toMatch(/Private Example Bank|synthetic-private-id|%PDF-/i);
        expect(readdirSync(root)).toEqual([file]);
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

  it("warns on preview and blocks packet:true fail-closed when a changed state omits statePayments", async () => {
    await runAsyncProperty({
      name: "changed state amendment requires explicit statePayments on packet:true",
      runs: 12,
      baseSeed: 0x1040_9001,
      generate: (rng) => ({
        state: rng.pick(["NC", "IL", "PA"] as const),
        otherState: rng.pick(["VA", "CO"] as const),
        wagesDollars: rng.int(45_000, 85_000),
        stateWithheldDollars: rng.int(3_500, 5_500),
        addedInterestDollars: rng.int(1_000, 4_000),
      }),
      check: async ({ state, otherState, wagesDollars, stateWithheldDollars, addedInterestDollars }) => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), "amend-state-pay-")));
        try {
          const base = {
            taxYear: 2025,
            filingStatus: "single",
            state,
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [
              {
                id: "synthetic-private-w2",
                owner: "primary",
                employer: "Private State Employer LLC",
                box1WagesCents: wagesDollars * 100,
                box2FedWithheldCents: 1_500_000,
                state,
                box16StateWagesCents: wagesDollars * 100,
                box17StateWithheldCents: stateWithheldDollars * 100,
              },
            ],
          };
          const corrected = {
            ...base,
            form1099Ints: [{ id: "synthetic-private-int", payer: "Private Example Bank", box1InterestCents: addedInterestDollars * 100 }],
          };
          const stateAmend = {
            original: base,
            previouslyAdjusted: false,
            reason: "income",
            confirmed: true,
            paidCents: 0,
            overpaymentCents: 0,
          };

          const preview = await dispatchWorkspaceTool("taxharness_amend_return", { input: corrected, amendment: stateAmend });
          expect(preview.isError).toBeUndefined();
          const previewPayload = JSON.parse(preview.content[0]?.text ?? "{}") as { report?: { warnings?: string[] } };
          const warnings = previewPayload.report?.warnings ?? [];
          expect(warnings.some((w) => w.includes(`Missing amendment.statePayments.${state}`) && w.includes("$0 previously refunded"))).toBe(
            true,
          );

          for (const badStatePayments of [undefined, { [otherState]: { paidCents: 0, overpaymentCents: 0 } }]) {
            const blocked = await dispatchWorkspaceTool("taxharness_amend_return", {
              input: corrected,
              amendment: badStatePayments ? { ...stateAmend, statePayments: badStatePayments } : stateAmend,
              packet: true,
              outputDir: root,
            });
            expect(blocked.isError).toBe(true);
            const raw = blocked.content[0]?.text ?? "{}";
            expect(raw).not.toContain(root);
            expect(raw).not.toContain("Private State Employer LLC");
            expect(raw).not.toContain("Private Example Bank");
            const payload = JSON.parse(raw) as { error?: string; missingStates?: string[]; message?: string };
            expect(payload.error).toBe("missing_state_payments");
            expect(payload.missingStates).toEqual([state]);
            expect(payload.message ?? "").toContain(`amendment.statePayments.${state} = { paidCents, overpaymentCents }`);
            expect(payload.message ?? "").toContain("0");
            expect(readdirSync(root)).toEqual([]);
          }

          let stubCalled = false;
          const stubPacket: typeof generateAmendmentPacket = async (inp, raw) => {
            stubCalled = true;
            return {
              pdf: new Uint8Array(Buffer.from("%PDF-1.7\n%%EOF\n")),
              forms: ["f1040x"],
              removedForms: [],
              manualSteps: [],
              warnings: [],
              diagnostics: [],
              report: calculateAmendment(inp, raw, calculateReturn),
              pageCount: 1,
              statePackets: [],
            };
          };
          const allowed = await amendReturn(
            {
              input: corrected,
              amendment: { ...stateAmend, statePayments: { [state]: { paidCents: 0, overpaymentCents: 0 } } },
              packet: true,
              outputDir: root,
            },
            { generatePacket: stubPacket },
          );
          expect(allowed.isError).toBeUndefined();
          expect(stubCalled).toBe(true);
          expect(readdirSync(root)).toEqual(["f1040x-packet.pdf"]);

          const unchangedDir = realpathSync(mkdtempSync(join(tmpdir(), "amend-state-same-")));
          try {
            let unchangedCalled = false;
            const unchangedAllowed = await amendReturn(
              { input: base, amendment: stateAmend, packet: true, outputDir: unchangedDir },
              {
                generatePacket: async (inp, raw) => {
                  unchangedCalled = true;
                  return stubPacket(inp, raw, async () => undefined);
                },
              },
            );
            expect(unchangedAllowed.isError).toBeUndefined();
            expect(unchangedCalled).toBe(true);
          } finally {
            rmSync(unchangedDir, { recursive: true, force: true });
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  });

  it("keeps preview and packet:true in agreement for a changed NC state with zero tax, refund, and balance due", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amend-state-zero-")));
    try {
      const base = {
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 20,
        state: "NC",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [
          {
            id: "synthetic-private-w2",
            owner: "primary",
            employer: "Private State Employer LLC",
            box1WagesCents: 1_000_000,
            box2FedWithheldCents: 0,
            state: "NC",
            box16StateWagesCents: 1_000_000,
            box17StateWithheldCents: 0,
          },
        ],
      };
      const corrected = {
        ...base,
        form1099Ints: [{ id: "synthetic-private-int", payer: "Private Example Bank", box1InterestCents: 200_000 }],
      };
      const zeroTaxAmend = {
        original: base,
        previouslyAdjusted: false,
        reason: "income",
        confirmed: true,
        paidCents: 0,
        overpaymentCents: 0,
      };

      const preview = await dispatchWorkspaceTool("taxharness_amend_return", { input: corrected, amendment: zeroTaxAmend });
      expect(preview.isError).toBeUndefined();
      const previewPayload = JSON.parse(preview.content[0]?.text ?? "{}") as {
        report?: {
          warnings?: string[];
          states?: Array<{
            code: string;
            changed: boolean;
            taxChangeCents: number | null;
            netChangeCents: number | null;
            settlement: { correctedTaxCents: number; additionalRefundCents: number; additionalOwedCents: number } | null;
          }>;
        };
      };
      const nc = previewPayload.report?.states?.find((s) => s.code === "NC");
      expect(nc?.changed).toBe(true);
      expect(nc?.taxChangeCents).toBe(0);
      expect(nc?.netChangeCents).toBe(0);
      expect(nc?.settlement).toMatchObject({ correctedTaxCents: 0, additionalRefundCents: 0, additionalOwedCents: 0 });
      expect((previewPayload.report?.warnings ?? []).some((w) => w.includes("Missing amendment.statePayments.NC"))).toBe(false);

      let stubCalled = false;
      const stubPacket: typeof generateAmendmentPacket = async (inp, raw) => {
        stubCalled = true;
        return {
          pdf: new Uint8Array(Buffer.from("%PDF-1.7\n%%EOF\n")),
          forms: ["f1040x"],
          removedForms: [],
          manualSteps: [],
          warnings: [],
          diagnostics: [],
          report: calculateAmendment(inp, raw, calculateReturn),
          pageCount: 1,
          statePackets: [],
        };
      };
      const allowed = await amendReturn(
        { input: corrected, amendment: zeroTaxAmend, packet: true, outputDir: root },
        { generatePacket: stubPacket },
      );
      expect(allowed.isError).toBeUndefined();
      expect(stubCalled).toBe(true);
      expect(readdirSync(root)).toEqual(["f1040x-packet.pdf"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
