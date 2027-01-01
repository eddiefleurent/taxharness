import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { dispatchLocalFilingPacket, findTemplatesRoot, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { mcpPostGenBlockedPayload } from "../../src/mcp/packet/packet-error.js";
import { app, type Env } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const DUMMY_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const RECAPTURE_INSTRUCTION = /Report the IRC 465\(e\) recapture as income from the activity/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageFor(body: unknown, key: string, code: string): unknown {
  if (!isRecord(body) || !Array.isArray(body[key])) return undefined;
  return body[key].find((entry) => isRecord(entry) && entry.code === code)?.message;
}

function baseDraft(employer: string): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer, box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
  };
}

function postExport(draft: TaxReturnInputDraft, env: Env, query = "") {
  return app.request(
    `http://localhost/api/export/pdf${query}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
      body: JSON.stringify(draft),
    },
    env,
  );
}

function envLoading(bytes: Uint8Array | undefined): Env {
  return { LOAD_OFFICIAL_IRS_TEMPLATE: async () => bytes, LOAD_OFFICIAL_STATE_TEMPLATE: async () => bytes };
}

describe("property: filing packet errors on observable HTTP and MCP surfaces", () => {
  it("keeps the Form 6198 recapture instruction on MCP identical to HTTP without leaking the activity name", async () => {
    const samples: Array<{ beginning: number; shortfall: number; secretLabel: string }> = [];
    runProperty({
      name: "form-6198-recapture-manual-step",
      runs: 5,
      baseSeed: 0x2026_0601,
      generate: (rng) => ({
        beginning: rng.int(1_000, 5_000),
        shortfall: rng.int(500, 4_000),
        secretLabel: `PrivateVenture${rng.int(10_000, 99_999)}`,
      }),
      check: (sample) => {
        samples.push(sample);
      },
    });

    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-packet-6198-")));
    try {
      for (const { beginning, shortfall, secretLabel } of samples) {
        const draft: TaxReturnInputDraft = {
          ...baseDraft("Employer 1"),
          atRiskActivities: [
            {
              id: "a1",
              activityName: secretLabel,
              beginningAtRiskCents: beginning * 100,
              decreasesCents: (beginning + shortfall) * 100,
              priorLossesAllowedCents: 2_000_000,
            },
          ],
        };

        const httpRes = await postExport(draft, envLoading(undefined));
        expect(httpRes.status).toBe(422);
        const httpStep = messageFor(await httpRes.json(), "manualSteps", "FORM_6198_RECAPTURE");
        expect(httpStep).toMatch(RECAPTURE_INSTRUCTION);

        const dispatched = await dispatchLocalFilingPacket({ input: draft, outputDir: tmpDir });
        const text = dispatched.content[0]?.text ?? "{}";
        expect(text).not.toContain(secretLabel);
        expect(messageFor(JSON.parse(text), "manualSteps", "FORM_6198_RECAPTURE")).toBe(httpStep);

        const rendered = await renderLocalFilingPacketPdf(draft);
        expect(rendered.ok).toBe(false);
        if (!rendered.ok) {
          expect(JSON.stringify(rendered.payload)).not.toContain(secretLabel);
          expect(messageFor(rendered.payload, "manualSteps", "FORM_6198_RECAPTURE")).toBe(httpStep);
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("never reports an unavailable template when every template file is present but a field is missing", () => {
    runProperty({
      name: "post-generation-block-code",
      runs: 40,
      baseSeed: 0x2026_0602,
      generate: (rng) => ({ fileMissing: rng.bool(), fieldMissing: rng.bool() }),
      check: ({ fileMissing, fieldMissing }) => {
        const payload = mcpPostGenBlockedPayload(
          { status: "draft", reasons: [], manualSteps: [] },
          [],
          fileMissing ? ["f1040sd"] : [],
          fieldMissing,
          (text) => text,
        );
        const expectedCode = fileMissing ? "irs_template_unavailable" : fieldMissing ? "missing_field" : undefined;
        expect(payload.code).toBe(expectedCode);
        expect(payload.missingTemplates).toEqual(fileMissing ? ["f1040sd"] : undefined);
      },
    });
  });

  it("reports a missing field, not a missing file, over HTTP when installed templates lack expected fields", async () => {
    const blank = await PDFDocument.create();
    blank.addPage();
    const env = envLoading(await blank.save());

    for (const secretLabel of ["PrivateEmployer31415", "PrivateEmployer92653"]) {
      const res = await postExport(baseDraft(secretLabel), env);
      expect(res.status).toBe(422);
      const body: unknown = await res.json();
      expect(body).toMatchObject({ error: "export_validation_failed", code: "missing_field" });
      expect(isRecord(body) ? body.missingTemplates : null).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain(secretLabel);
    }
  });

  it("returns the Form 8949 sheet limit over HTTP and, with local templates, over MCP", async () => {
    const lotCount = 600;
    const draft: TaxReturnInputDraft = {
      ...baseDraft("Employer 1"),
      w2s: [{ id: "w1", owner: "primary", employer: "Employer 1", box1WagesCents: 9_000_000, box2FedWithheldCents: 5_000_000 }],
      capitalLots: Array.from({ length: lotCount }, (_, index) => ({
        id: `lot-${index}`,
        source: "1099-b" as const,
        broker: "Broker",
        description: "10 sh",
        dateAcquired: "2025-01-02",
        dateSold: "2025-03-03",
        proceedsCents: 20_000,
        costBasisCents: 10_000,
        term: "short" as const,
      })),
    };
    const expected = { error: "too_many_form_8949_sheets", maxSheets: 50 };

    for (const query of ["", "?form=8949"]) {
      const res = await postExport(draft, envLoading(DUMMY_PDF), query);
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject(expected);
    }

    if (findTemplatesRoot(2025) === null) return;
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-packet-8949-")));
    try {
      const dispatched = await dispatchLocalFilingPacket({ input: draft, outputDir: tmpDir });
      expect(dispatched.isError).toBe(true);
      expect(JSON.parse(dispatched.content[0]?.text ?? "{}")).toMatchObject(expected);
      const rendered = await renderLocalFilingPacketPdf(draft);
      expect(rendered.ok).toBe(false);
      if (!rendered.ok) expect(rendered.payload).toMatchObject(expected);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
