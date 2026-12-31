import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateForm8949Pdf, generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { renderContinuationStatements } from "../../src/export/pdf/continuation-statement.js";
import { buildPaymentVouchersPacket } from "../../src/export/pdf/payment-vouchers.js";
import { buildCoverChecklistPdf } from "../../src/mcp/packet/cover-checklist.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

afterEach(() => {
  vi.useRealTimers();
});

function wageReturn(taxYear: 2024 | 2025 | 2026, wagesCents: number): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w2",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 500_000,
        state: "NC",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 100_000,
      },
    ],
  });
}

async function pinMetadata(bytes: Uint8Array): Promise<{ creation?: string; modification?: string }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return { creation: doc.getCreationDate()?.toISOString(), modification: doc.getModificationDate()?.toISOString() };
}

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadTemplate = async (key: string) => (existsSync(asset(key)) ? new Uint8Array(readFileSync(asset(key))) : undefined);
const templatesInstalled = ["f1040", "f1040x", "f1040v", "f4868", "f1040es", "f1040sb", "states/ca_540", "states/ca_schx"].every((key) =>
  existsSync(asset(key)),
);

async function expectStableAcrossClocks(taxYear: number, generate: () => Promise<Map<string, Uint8Array>>): Promise<string[]> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.UTC(2026, 1, 1, 8, 30, 0)));
  const first = await generate();
  vi.setSystemTime(new Date(Date.UTC(2027, 4, 9, 11, 22, 33)));
  const second = await generate();
  const expected = new Date(Date.UTC(taxYear, 11, 31, 0, 0, 0)).toISOString();
  expect([...second.keys()]).toEqual([...first.keys()]);
  for (const [name, bytes] of first) {
    expect(Buffer.from(second.get(name) ?? []).equals(Buffer.from(bytes)), name).toBe(true);
    expect(await pinMetadata(bytes), name).toEqual({ creation: expected, modification: expected });
  }
  return [...first.keys()];
}

describe("generated PDF metadata follows the tax year", () => {
  it("produces byte-identical packet, cover, form and continuation PDFs across wall-clock dates", async () => {
    const template = await PDFDocument.create();
    template.addPage([612, 792]);
    const templateBytes = await template.save();
    vi.useFakeTimers({ toFake: ["Date"] });
    await runAsyncProperty({
      name: "deterministic PDF metadata across wall clocks",
      runs: 12,
      baseSeed: 0x62_0003,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        wagesCents: rng.int(1_000_000, 15_000_000),
        firstOffset: rng.int(0, 300),
        secondOffset: rng.int(1, 500),
      }),
      check: async ({ taxYear, wagesCents, firstOffset, secondOffset }) => {
        const input = wageReturn(taxYear, wagesCents);
        const result = calculateReturn(input);
        const plan = buildFilingPlan(input, result);
        const statement = {
          formTitle: "Schedule B",
          taxYear,
          partLabel: "Part I",
          roundingMode: "cents" as const,
          columns: [
            { header: "Line", width: 120, align: "left" as const },
            { header: "Amount", width: 380, align: "right" as const },
          ],
          rows: [["1", "100"]],
          totalChecks: [],
        };
        const generateAll = async () => {
          const packet = await generateValidatedFilingPacket(result, { input });
          const cover = await buildCoverChecklistPdf(taxYear, plan, []);
          const form8949 = await generateForm8949Pdf(input, result, templateBytes);
          const continuation = await (await renderContinuationStatements([statement])).save();
          return [packet.pdf, cover, form8949, continuation];
        };
        vi.setSystemTime(new Date(Date.UTC(2026, 3, 14, 23, 59, 59) + firstOffset * 86_400_000));
        const first = await generateAll();
        vi.setSystemTime(new Date(Date.UTC(2026, 4, 1, 0, 0, 0) + secondOffset * 86_400_000));
        const second = await generateAll();
        const expected = new Date(Date.UTC(taxYear, 11, 31, 0, 0, 0)).toISOString();
        for (const [index, firstBytes] of first.entries()) {
          const secondBytes = second[index];
          if (!secondBytes) throw new Error("Missing second PDF");
          expect(Buffer.from(secondBytes).equals(Buffer.from(firstBytes)), `artifact ${index}`).toBe(true);
          expect(await pinMetadata(firstBytes), `artifact ${index} metadata`).toEqual({ creation: expected, modification: expected });
        }
      },
    });
  });

  it("writes byte-identical 2026 local packets, including the state worksheet, across wall-clock dates", async () => {
    const input = { ...wageReturn(2026, 6_000_000), federalDependentCredits: { dependents: [] } };
    const names = await expectStableAcrossClocks(2026, async () => {
      const outputDir = mkdtempSync(join(tmpdir(), "taxharness-pdf-dates-"));
      try {
        const response = await dispatchLocalFilingPacket({ outputDir, input });
        expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
        const files = readdirSync(outputDir).filter((name) => name.endsWith(".pdf"));
        return new Map(files.sort().map((name) => [name, new Uint8Array(readFileSync(join(outputDir, name)))]));
      } finally {
        rmSync(outputDir, { recursive: true, force: true });
      }
    });
    expect(names).toContain("02-state-NC-worksheet-DO-NOT-MAIL.pdf");
  }, 30_000);

  it.skipIf(!templatesInstalled && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
    "produces byte-identical official vouchers and amendment packets across wall-clock dates",
    async () => {
      const w2 = {
        id: "w2",
        owner: "primary" as const,
        employer: "Synthetic Employer",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state: "CA" as const,
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: 300_000,
      };
      const filed = TaxReturnInputSchema.parse({
        ...wageReturn(2025, 8_000_000),
        state: "CA",
        federalDependentCredits: { dependents: [] },
        w2s: [w2],
      });
      const corrected = TaxReturnInputSchema.parse({
        ...filed,
        form1099Ints: [{ id: "interest", payer: "Synthetic Bank", box1InterestCents: 150_000 }],
      });
      const owing = TaxReturnInputSchema.parse({ ...filed, w2s: [{ ...w2, box2FedWithheldCents: 0 }] });
      const names = await expectStableAcrossClocks(2025, async () => {
        const vouchers = await buildPaymentVouchersPacket(owing, calculateReturn(owing), {
          f1040v: await loadTemplate("f1040v"),
          f4868: await loadTemplate("f4868"),
          f1040es: await loadTemplate("f1040es"),
        });
        const amendment = await generateAmendmentPacket(
          corrected,
          {
            original: filed,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { CA: { paidCents: 0, overpaymentCents: 0 } },
            reason: "income",
            confirmed: true,
          },
          loadTemplate,
        );
        const outputs = new Map<string, Uint8Array>([["f1040x", amendment.pdf]]);
        for (const packet of amendment.statePackets) outputs.set(`${packet.code}-${packet.tier}`, packet.pdf);
        for (const [key, bytes] of Object.entries(vouchers.forms)) outputs.set(key, bytes);
        return outputs;
      });
      expect(names.sort()).toEqual(["CA-official", "f1040es", "f1040v", "f1040x", "f4868"]);
    },
    60_000,
  );
});
