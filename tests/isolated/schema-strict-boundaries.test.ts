import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildCarryforwardFromReturn, CARRYFORWARD_SCHEMA_VERSION, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseCarryforwardPayload } from "../../src/workspace/carryforward.js";
import {
  canonicalJson,
  parseSnapshot,
  SNAPSHOT_FORMAT,
  SNAPSHOT_LEGACY_VERSION,
  SNAPSHOT_VERSION,
} from "../../src/workspace/return-snapshot.js";
import { jsonPost, VALID_INPUT } from "../helpers/hardening-harness.js";

const SAVED_AT = "2025-12-01T00:00:00.000Z";

function envelopeFor(body: unknown, envelopeExtra: Record<string, unknown> = {}, version: 1 | 2 = SNAPSHOT_LEGACY_VERSION): string {
  const checksum = `sha256:${createHash("sha256").update(canonicalJson(body)).digest("hex")}`;
  return JSON.stringify({ format: SNAPSHOT_FORMAT, version, savedAt: SAVED_AT, checksum, body, ...envelopeExtra });
}

const SNAPSHOT_BODY = {
  options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
  taxInput: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
  confirmations: {},
  importWarnings: [{ filename: "w2.pdf", message: "unreadable", sources: [{ uploadIndex: 0 }] }],
};

const SNAPSHOT_V2_BODY = {
  ...SNAPSHOT_BODY,
  deferredCategories: ["bank_interest"],
  checkedTransferLines: ["1040:1a"],
  expectedIncomeTypes: ["w2", "bank_interest"],
  filingProgress: { federal: "pending", NC: "unknown" },
  inventory: [{ form: "primaryW2", issuer: "Acme Corp", status: "expected" }],
  answers: { states: "no", jobs: "1" },
  importSources: {
    records: { w2s: { "0": { uploadIndex: 0, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
    unreadDocs: { "bad.pdf": 1 },
  },
  audit: [
    {
      filename: "w2.pdf",
      pageIndex: 0,
      triage: { formType: "w2", formTypeConfidence: 0.99, route: "extract", model: "test/model", costUsd: 0.01 },
      totalCostUsd: 0.01,
      skippedAsNoise: false,
      modelUsed: "test/model",
      escalated: false,
      recordsExtracted: 1,
    },
  ],
};

describe("strict schemas keep rejecting unknown keys at their real boundaries", () => {
  it("rejects unknown keys anywhere in an imported return snapshot instead of stripping them", async () => {
    const accepted = await parseSnapshot(envelopeFor(SNAPSHOT_BODY));
    expect(accepted.ok).toBe(true);
    const acceptedV2 = await parseSnapshot(envelopeFor(SNAPSHOT_V2_BODY, {}, SNAPSHOT_VERSION));
    expect(acceptedV2.ok).toBe(true);

    const rejected = await Promise.all([
      parseSnapshot(envelopeFor(SNAPSHOT_BODY, { extraEnvelopeField: 1 })),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_BODY, extraBodyField: 1 })),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_BODY, options: { ...SNAPSHOT_BODY.options, extraOption: 1 } })),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_BODY, importWarnings: [{ ...SNAPSHOT_BODY.importWarnings[0], extraWarning: 1 }] })),
      parseSnapshot(
        envelopeFor({
          ...SNAPSHOT_BODY,
          importWarnings: [{ ...SNAPSHOT_BODY.importWarnings[0], sources: [{ uploadIndex: 0, extraSource: 1 }] }],
        }),
      ),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_V2_BODY, extraBodyField: 1 }, {}, SNAPSHOT_VERSION)),
      parseSnapshot(
        envelopeFor({ ...SNAPSHOT_V2_BODY, importSources: { ...SNAPSHOT_V2_BODY.importSources, files: [] } }, {}, SNAPSHOT_VERSION),
      ),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_V2_BODY, answers: { ...SNAPSHOT_V2_BODY.answers, extraAnswer: "x" } }, {}, SNAPSHOT_VERSION)),
      parseSnapshot(envelopeFor({ ...SNAPSHOT_V2_BODY, audit: [{ ...SNAPSHOT_V2_BODY.audit[0], extraAudit: 1 }] }, {}, SNAPSHOT_VERSION)),
    ]);

    for (const result of rejected) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/Unrecognized key/);
    }
  });

  it("rejects unknown keys in imported carryforward JSON at every parser entry point", () => {
    const payload = { schemaVersion: CARRYFORWARD_SCHEMA_VERSION, priorYearAgiCents: 4_000_000 };
    expect(parsePriorYearCarryforward(payload).carryforward.priorYearAgiCents).toBe(4_000_000);
    expect(parseCarryforwardPayload(payload).carryforward.priorYearAgiCents).toBe(4_000_000);

    expect(() => parsePriorYearCarryforward({ ...payload, extraCarryforward: 1 })).toThrow(/Unrecognized key/);
    expect(() => parseCarryforwardPayload({ ...payload, extraCarryforward: 1 })).toThrow(/Unrecognized key/);
  });

  it("rejects unknown supplemental fields passed to buildCarryforwardFromReturn", () => {
    const result = calculateReturn(VALID_INPUT);
    expect(buildCarryforwardFromReturn(result, { amtCreditCarryforwardCents: 0 }).amtCreditCarryforwardCents).toBe(0);
    expect(() => buildCarryforwardFromReturn(result, { amtCreditCarryforwardCents: 0, extraSupplement: 1 } as never)).toThrow(
      /Unrecognized key/,
    );
  });

  it("rejects unknown keys inside adoptionCredit through the calculate API with 400, not a stripped field", async () => {
    const clean = await jsonPost(
      "/api/calculate",
      JSON.stringify({ ...VALID_INPUT, adoptionCredit: { children: [], carryforwards: [] } }),
      {},
    );
    expect(clean.status).toBe(200);

    const rejected = await jsonPost(
      "/api/calculate",
      JSON.stringify({ ...VALID_INPUT, adoptionCredit: { children: [], carryforwards: [], extraAdoption: 1 } }),
      {},
    );
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: "invalid_input" });
    expect(TaxReturnInputSchema.safeParse({ ...VALID_INPUT, adoptionCredit: { extraAdoption: 1 } }).success).toBe(false);
  });
});
