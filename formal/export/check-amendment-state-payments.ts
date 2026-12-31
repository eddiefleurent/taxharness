import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  generateAmendmentPacket,
  MissingStatePaymentsError,
  preflightAmendmentExport,
} from "../../src/export/index.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { app, type Env } from "../../src/server/app.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function verifyAmendmentMissingStatePaymentsGate(): Promise<number> {
  const original = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Corp",
        box1WagesCents: 80_000_00,
        box2FedWithheldCents: 10_000_00,
        state: "NC",
        box16StateWagesCents: 80_000_00,
        box17StateWithheldCents: 3_000_00,
      },
    ],
  });
  const corrected = TaxReturnInputSchema.parse({
    ...original,
    form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 5_000_00 }],
  });
  const baseAmendment = {
    original,
    previouslyAdjusted: false,
    paidCents: 0,
    overpaymentCents: 0,
    reason: "income" as const,
    confirmed: true as const,
  };
  const explicitAmendment = {
    ...baseAmendment,
    statePayments: { NC: { paidCents: 0, overpaymentCents: 0 } },
  };

  let checked = 0;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "export-gate-state-pay-")));
  try {
    const blockedPreflight = preflightAmendmentExport(corrected, baseAmendment, [], { mode: "packet" });
    assert.equal(blockedPreflight.ok, false, "preflightAmendmentExport packet mode must block omitted statePayments");
    if (blockedPreflight.ok || blockedPreflight.error !== "missing_state_payments") {
      throw new Error("Expected missing_state_payments from preflightAmendmentExport");
    }
    assert.deepEqual(blockedPreflight.missingStates, ["NC"]);
    assert.ok(blockedPreflight.message.includes("amendment.statePayments.NC"));
    checked++;

    const draftPreflight = preflightAmendmentExport(corrected, baseAmendment, [], { mode: "draft" });
    assert.equal(draftPreflight.ok, true, "preflightAmendmentExport draft mode must allow omitted statePayments");
    checked++;

    let packetTemplateLoads = 0;
    await assert.rejects(
      () =>
        generateAmendmentPacket(corrected, baseAmendment, async () => {
          packetTemplateLoads += 1;
          return undefined;
        }),
      (error: unknown) =>
        error instanceof MissingStatePaymentsError &&
        error.code === "missing_state_payments" &&
        error.missingStates.length === 1 &&
        error.missingStates[0] === "NC",
      "generateAmendmentPacket must block omitted statePayments with MissingStatePaymentsError",
    );
    assert.equal(packetTemplateLoads, 0, "generateAmendmentPacket must block before loading templates");
    checked++;

    for (const query of ["?form=1040x", "?form=1040x&state=NC"]) {
      let httpTemplateLoads = 0;
      const env: Env = {
        LOAD_OFFICIAL_IRS_TEMPLATE: async () => {
          httpTemplateLoads += 1;
          return undefined;
        },
        LOAD_OFFICIAL_STATE_TEMPLATE: async () => {
          httpTemplateLoads += 1;
          return undefined;
        },
      };
      const res = await app.fetch(
        new Request(`http://127.0.0.1/api/export/pdf${query}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: JSON.stringify({ input: corrected, amendment: baseAmendment }),
        }),
        env,
      );
      assert.equal(res.status, 422, `HTTP ${query} must return 422 for omitted statePayments`);
      assert.equal(httpTemplateLoads, 0, `HTTP ${query} must block before loading templates`);
      const bodyRaw: unknown = await res.json();
      assert.ok(isRecord(bodyRaw));
      assert.equal(bodyRaw.error, "missing_state_payments");
      assert.deepEqual(bodyRaw.missingStates, ["NC"]);
      assert.equal(typeof bodyRaw.message, "string");
      checked++;
    }

    const mcpBlocked = await amendReturn({
      input: corrected,
      amendment: baseAmendment,
      packet: true,
      outputDir: root,
    });
    assert.equal(mcpBlocked.isError, true, "MCP amendReturn packet:true must block omitted statePayments");
    assert.deepEqual(readdirSync(root), [], "MCP amendReturn must not write files when blocked");
    const mcpRaw: unknown = JSON.parse(mcpBlocked.content[0]?.text ?? "{}");
    assert.ok(isRecord(mcpRaw));
    assert.equal(mcpRaw.error, "missing_state_payments");
    assert.deepEqual(mcpRaw.missingStates, ["NC"]);
    checked++;

    const mcpPreview = await amendReturn({ input: corrected, amendment: baseAmendment });
    assert.equal(mcpPreview.isError, undefined, "MCP amendReturn preview must allow omitted statePayments");
    checked++;

    const allowedExplicit = preflightAmendmentExport(corrected, explicitAmendment, [], { mode: "packet" });
    assert.equal(allowedExplicit.ok, true, "explicit zero statePayments must pass packet preflight");
    const allowedUnchanged = preflightAmendmentExport(original, baseAmendment, [], { mode: "packet" });
    assert.equal(allowedUnchanged.ok, true, "unchanged state must pass packet preflight");
    checked += 2;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return checked;
}
