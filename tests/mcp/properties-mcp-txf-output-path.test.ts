import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalTxfWithOutputPath } from "../../src/mcp/packet/txf-output.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-txf-output-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function payloadOf(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function localName(rng: SeededRng, kind: string): string {
  const words = ["Alpha", "Bravo", "Cedar", "Delta", "Evergreen", "Harbor", "Summit", "Willow"];
  return `${rng.pick(words)} ${kind} ${rng.digits(2)}`;
}

function makeCase(rng: SeededRng) {
  const employer = `${localName(rng, "Employer")} 12-3456789`;
  const payer = `${localName(rng, "Bank")} 123-45-6789`;
  const security = `${localName(rng, "Security")} 123456789`;
  const wagesCents = rng.cents(35_000, 95_000);
  const withheldCents = rng.int(0, Math.floor(wagesCents / 4));
  const interestCents = rng.cents(100, 5_000);
  const proceedsCents = rng.cents(5_000, 20_000);
  const input: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: rng.pick(["single", "mfj"] as const),
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [{ id: "w2-1", owner: "primary", employer, box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
    form1099Ints: [{ id: "int-1", owner: "primary", payer, box1InterestCents: interestCents }],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Broker",
        description: security,
        dateAcquired: "2024-01-15",
        dateSold: "2025-03-20",
        proceedsCents,
        costBasisCents: rng.int(1_000_00, proceedsCents),
        term: "long",
        covered: true,
      },
    ],
  };
  return { input, employer, payer, security };
}

describe("taxharness_txf local outputPath trust boundary", () => {
  it("property: file output keeps real names with identifier hygiene while the response stays compact and inline output stays anonymized", () => {
    runProperty({
      name: "txf-output-path-real-names-and-compact-response",
      runs: 24,
      baseSeed: 2025_10_31,
      generate: makeCase,
      check: ({ input, employer, payer, security }) => {
        const outputPath = join(tempDir(), "return.txf");
        const written = dispatchLocalTxfWithOutputPath({ input, outputPath });
        expect(written.isError).toBeUndefined();
        expect(written.structuredContent?.txf).toBeUndefined();
        const writtenPayload = payloadOf(written);
        expect(writtenPayload.path).toBe(outputPath);
        expect(writtenPayload.txf).toBeUndefined();
        const fileBody = readFileSync(outputPath, "utf8");
        expect(writtenPayload.bytes).toBe(Buffer.byteLength(fileBody, "utf8"));
        expect(statSync(outputPath).mode & 0o777).toBe(0o600);

        const employerName = employer.replace(" 12-3456789", "");
        const payerName = payer.replace(" 123-45-6789", "");
        const securityName = security.replace(" 123456789", "");
        expect(fileBody).toContain(`P${employerName}`);
        expect(fileBody).toContain(`P${payerName}`);
        expect(fileBody).toContain(`P${securityName}`);
        expect(fileBody).not.toContain("12-3456789");
        expect(fileBody).not.toContain("123-45-6789");
        expect(fileBody).not.toContain("123456789");
        expect(fileBody).not.toMatch(/P(?:Payer|Employer|Asset) \d+(?:\r?\n|$)/);

        const inline = dispatchToolCall("taxharness_txf", { input });
        expect(inline.isError).toBeUndefined();
        const inlinePayload = payloadOf(inline);
        const inlineTxf = String(inlinePayload.txf);
        expect(inlineTxf).toContain("PPayer 1");
        expect(inlineTxf).toContain("PAsset 1");
        expect(inlineTxf).toContain("PW-2 wages");
        expect(inlineTxf).not.toContain("PEmployer 1");
        expect(inlineTxf).not.toContain(employerName);
        expect(inlineTxf).not.toContain(payerName);
        expect(inlineTxf).not.toContain(securityName);
        expect(writtenPayload.recordCount).toBe(inlinePayload.recordCount);
        expect(writtenPayload.manualEntryNotices).toEqual(inlinePayload.manualEntryNotices);
      },
    });
  });
});
