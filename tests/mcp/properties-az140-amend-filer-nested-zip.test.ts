import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { AZ_140_FIELDS, mapAz140Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { parseCapitalCsv } from "../../src/parsers/index.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const FORMS_2025 = resolve(process.cwd(), "assets/forms/2025");
const HAS_AZ_140 = existsSync(resolve(FORMS_2025, "states/az_140.pdf"));
const HAS_PA_40X = existsSync(resolve(FORMS_2025, "states/pa_40x.pdf"));
const HAS_AMEND_TEMPLATES = ["f1040", "f1040x", "states/md_502x"].every((key) => existsSync(resolve(FORMS_2025, `${key}.pdf`)));

const NAME_ARB = fc.constantFrom("Alex", "Jordan", "Morgan", "Taylor", "Casey", "Riley");
const LAST_ARB = fc.constantFrom("Rivera", "Patel", "Okafor", "Chen", "Kowalski", "Santos");
const SSN_ARB = fc
  .tuple(fc.integer({ min: 100, max: 899 }), fc.integer({ min: 10, max: 99 }), fc.integer({ min: 1000, max: 9999 }))
  .map(([a, b, c]) => `${a}-${b}-${c}`);

function readPdfTextFields(bytes: Uint8Array): Promise<Record<string, string>> {
  return PDFDocument.load(bytes, { ignoreEncryption: true }).then((doc) => {
    const out: Record<string, string> = {};
    for (const field of doc.getForm().getFields()) {
      if (field instanceof PDFTextField) out[field.getName()] = field.getText() ?? "";
    }
    return out;
  });
}

describe("AZ Form 140 LTCG worksheet lines 20-23 and page 2 header PII", () => {
  it("fills lines 20-24 matching independent capital gain oracles when net LTCG is positive, and omits 20-23 otherwise", () => {
    fc.assert(
      fc.property(fc.integer({ min: -8_000, max: 12_000 }), fc.integer({ min: -5_000, max: 25_000 }), (stDollars, ltDollars) => {
        const lots = [
          ...(stDollars !== 0
            ? [
                {
                  id: "st1",
                  source: "1099-b" as const,
                  broker: "Synthetic Broker",
                  description: "ST Lot",
                  term: "short" as const,
                  covered: true,
                  dateAcquired: "2025-02-01",
                  dateSold: "2025-06-01",
                  proceedsCents: stDollars > 0 ? (10_000 + stDollars) * 100 : 10_000 * 100,
                  costBasisCents: stDollars > 0 ? 10_000 * 100 : (10_000 - stDollars) * 100,
                  washSaleDisallowedCents: 0,
                },
              ]
            : []),
          ...(ltDollars !== 0
            ? [
                {
                  id: "lt1",
                  source: "1099-b" as const,
                  broker: "Synthetic Broker",
                  description: "LT Lot",
                  term: "long" as const,
                  covered: true,
                  dateAcquired: "2022-03-01",
                  dateSold: "2025-08-01",
                  proceedsCents: ltDollars > 0 ? (20_000 + ltDollars) * 100 : 20_000 * 100,
                  costBasisCents: ltDollars > 0 ? 20_000 * 100 : (20_000 - ltDollars) * 100,
                  washSaleDisallowedCents: 0,
                },
              ]
            : []),
        ];
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "AZ",
          roundingMode: "wholeDollar",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Desert Co",
              box1WagesCents: 9_000_000,
              box2FedWithheldCents: 1_400_000,
              state: "AZ",
              box16StateWagesCents: 9_000_000,
              box17StateWithheldCents: 200_000,
            },
          ],
          capitalLots: lots,
        });
        const result = calculateReturn(input);
        const azState = result.stateReturns?.[0] ?? result.state;
        const mapped = mapAz140Fields(input, azState, result);
        const combined = stDollars + ltDollars;
        const eligibleBase = Math.max(0, Math.min(ltDollars, combined));
        if (eligibleBase > 0) {
          expect(mapped.text[AZ_140_FIELDS.totalNetCapGain]).toBe(String(combined));
          expect(mapped.text[AZ_140_FIELDS.netShortTermCapGain]).toBe(String(stDollars));
          expect(mapped.text[AZ_140_FIELDS.netLongTermCapGain]).toBe(String(ltDollars));
          expect(mapped.text[AZ_140_FIELDS.ltcgPost2011]).toBe(String(eligibleBase));
          expect(mapped.text[AZ_140_FIELDS.ltcgSubtraction]).toBe(String(Math.round(eligibleBase * 0.25)));
        } else {
          expect(mapped.text[AZ_140_FIELDS.totalNetCapGain]).toBeUndefined();
          expect(mapped.text[AZ_140_FIELDS.netShortTermCapGain]).toBeUndefined();
          expect(mapped.text[AZ_140_FIELDS.netLongTermCapGain]).toBeUndefined();
          expect(mapped.text[AZ_140_FIELDS.ltcgPost2011]).toBeUndefined();
          expect(mapped.text[AZ_140_FIELDS.ltcgSubtraction]).toBe("0");
        }
      }),
      { numRuns: 30 },
    );
  });

  it.skipIf(!HAS_AZ_140)("prefills AZ Form 140 page 2-6 header name (1b) and SSN (1c) for single and MFJ filers", async () => {
    const rawPdf = readFileSync(resolve(FORMS_2025, "states/az_140.pdf"));
    await fc.assert(
      fc.asyncProperty(NAME_ARB, LAST_ARB, SSN_ARB, fc.boolean(), async (firstName, lastName, ssn, isJoint) => {
        const parsed = parseFiler({
          firstName,
          lastName,
          ssn,
          ...(isJoint ? { spouseFirstName: "Sam", spouseLastName: lastName, spouseSsn: "900-88-7766" } : {}),
          streetAddress: "123 Cactus Ave",
          city: "Phoenix",
          state: "AZ",
          zip: "85004",
        });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok || !parsed.filer) return;
        const doc = await PDFDocument.load(rawPdf, { ignoreEncryption: true });
        applyFilerToStateDocument(doc, "az_140", parsed.filer, isJoint, isJoint ? "mfj" : "single");
        const expectedName = isJoint ? `${firstName} ${lastName} & Sam ${lastName}` : `${firstName} ${lastName}`;
        expect(doc.getForm().getTextField("1b").getText()).toBe(expectedName);
        expect(doc.getForm().getTextField("1c").getText()).toBe(ssn);
      }),
      { numRuns: 8 },
    );
  });
});

function mdAmendInput(interestDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Harbor Corp",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_300_000,
        state: "MD",
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: 420_000,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Chesapeake Bank", box1InterestCents: interestDollars * 100 }] : [],
  });
}

describe("taxharness_amend_return optional filer identity prefill", () => {
  it.skipIf(!HAS_AMEND_TEMPLATES)(
    "prefills Form 1040-X and MD Form 502X in memory without persisting or echoing PII in tool output",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          NAME_ARB,
          LAST_ARB,
          SSN_ARB,
          fc.integer({ min: 500, max: 4_000 }),
          async (firstName, lastName, ssn, deltaDollars) => {
            const root = realpathSync(mkdtempSync(join(tmpdir(), "amend-filer-prefill-")));
            const draftDir = realpathSync(mkdtempSync(join(tmpdir(), "amend-filer-draft-")));
            try {
              const original = mdAmendInput(0);
              const corrected = mdAmendInput(deltaDollars);
              const filer = {
                firstName,
                lastName,
                ssn,
                streetAddress: "456 Bay Rd",
                apt: "3C",
                city: "Rockville",
                state: "MD",
                zip: "20850-1234",
              };
              const amendment = {
                original,
                previouslyAdjusted: false,
                paidCents: 0,
                overpaymentCents: 0,
                statePayments: { MD: { paidCents: 0, overpaymentCents: 0 } },
                reason: "income" as const,
                confirmed: true as const,
              };
              const packetRes = await amendReturn({ input: corrected, amendment, filer, packet: true, outputDir: root });
              expect(packetRes.isError).toBeUndefined();
              expect(packetRes.structuredContent?.identityPrefilled).toBe(true);
              const rawPayload = JSON.stringify(packetRes.structuredContent);
              expect(rawPayload).not.toContain(ssn);
              expect(rawPayload).not.toContain("456 Bay Rd");
              expect(readdirSync(root).sort()).toEqual(["f1040x-packet.pdf", "md-amendment-packet.pdf"]);

              const ssnDigits = ssn.replace(/-/g, "");
              const fedFields = await readPdfTextFields(readFileSync(join(root, "f1040x-packet.pdf")));
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].f1_03[0]"]).toBe(firstName);
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].f1_04[0]"]).toBe(lastName);
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].f1_05[0]"]).toBe(ssnDigits);
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].Address_ReadOrder[0].f1_09[0]"]).toBe("456 Bay Rd");
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].Address_ReadOrder[0].f1_10[0]"]).toBe("3C");
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].Address_ReadOrder[0].f1_11[0]"]).toBe("Rockville");
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].Address_ReadOrder[0].f1_12[0]"]).toBe("MD");
              expect(fedFields["f1040x.topmostSubform[0].Page1[0].Address_ReadOrder[0].f1_13[0]"]).toBe("20850-1234");

              const mdFields = await readPdfTextFields(readFileSync(join(root, "md-amendment-packet.pdf")));
              expect(mdFields["md_502x.Text Field 5"]).toBe(ssnDigits);
              expect(mdFields["md_502x.Text Field 7"]).toBe(firstName);
              expect(mdFields["md_502x.Text Field 9"]).toBe(lastName);
              expect(mdFields["md_502x.Text Field 13"]).toBe("456 Bay Rd");
              expect(mdFields["md_502x.Text Field 15"]).toBe("3C");
              expect(mdFields["md_502x.Text Field 17"]).toBe("Rockville");
              expect(mdFields["md_502x.Text Field 18"]).toBe("MD");
              expect(mdFields["md_502x.Text Field 19"]).toBe("208501234");

              const draftRes = await amendReturn({ input: corrected, amendment, filer, outputDir: draftDir });
              expect(draftRes.isError).toBeUndefined();
              expect(draftRes.structuredContent?.identityPrefilled).toBe(true);
              const draftFields = await readPdfTextFields(readFileSync(join(draftDir, "f1040x-draft.pdf")));
              expect(draftFields["topmostSubform[0].Page1[0].f1_03[0]"]).toBe(firstName);
              expect(draftFields["topmostSubform[0].Page1[0].f1_04[0]"]).toBe(lastName);
              expect(draftFields["topmostSubform[0].Page1[0].f1_05[0]"]).toBe(ssnDigits);
            } finally {
              rmSync(root, { recursive: true, force: true });
              rmSync(draftDir, { recursive: true, force: true });
            }
          },
        ),
        { numRuns: 3 },
      );
    },
    120_000,
  );

  it("rejects invalid filer identity on taxharness_amend_return without echoing SSN", async () => {
    const original = mdAmendInput(0);
    const corrected = mdAmendInput(1_000);
    const res = await amendReturn({
      input: corrected,
      amendment: { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      filer: {
        firstName: "Alex",
        lastName: "Rivera",
        ssn: "12345",
        streetAddress: "456 Bay Rd",
        city: "Rockville",
        state: "MD",
        zip: "20850",
      },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res)).not.toContain("12345");
  });
});

describe("nested ZIP CSV path payer-name fallback", () => {
  it("uses PAYER NAME 1 when broker is a nested archive path fallback and preserves explicit broker hints", () => {
    const dirArb = fc.constantFrom("exports", "2025/crypto", "tax-docs/sub", "archive\\2025");
    const stemArb = fc.constantFrom("coinbase-export", "crypto_lots_2025", "broker-dump", "my.export");
    const payerArb = fc.constantFrom("COINBASE, INC.", "Kraken Digital Assets", "Northwind Exchange LLC");
    const explicitArb = fc.constantFrom("Coinbase", "Charles Schwab / TD Ameritrade", "B/D");

    fc.assert(
      fc.property(dirArb, stemArb, payerArb, explicitArb, (dir, stem, payer, explicitBroker) => {
        const sep = dir.includes("\\") ? "\\" : "/";
        const nestedFilename = `${dir}${sep}${stem}.csv`;
        const derivedFallback = `${dir}${sep}${stem}`;
        const csv = [
          "PAYER NAME 1,1099-DA BOX,1b NAME OF DIGITAL ASSET,1d DATE ACQUIRED,1e DATE SOLD OR DISPOSED OF,1f PROCEEDS,1g COST OR OTHER BASIS",
          `"${payer}",H,Bitcoin,2025-01-10,2025-07-15,1500.00,1000.00`,
        ].join("\n");

        const withFilename = parseCapitalCsv(csv, derivedFallback, nestedFilename).capitalLots[0]!;
        expect(withFilename.broker).toBe(payer);

        const withoutFilename = parseCapitalCsv(csv, derivedFallback, "").capitalLots[0]!;
        expect(withoutFilename.broker).toBe(payer);

        const withExplicit = parseCapitalCsv(csv, explicitBroker, nestedFilename).capitalLots[0]!;
        expect(withExplicit.broker).toBe(explicitBroker);
      }),
      { numRuns: 40 },
    );
  });

  it("preserves explicit broker hints with slash and digits while falling back for matching filename paths", () => {
    const csv = [
      "PAYER NAME 1,1099-DA BOX,1b NAME OF DIGITAL ASSET,1d DATE ACQUIRED,1e DATE SOLD OR DISPOSED OF,1f PROCEEDS,1g COST OR OTHER BASIS",
      '"FIDELITY INVESTMENTS",H,Bitcoin,2025-01-10,2025-07-15,1500.00,1000.00',
    ].join("\n");
    const explicit = parseCapitalCsv(csv, "Fidelity/401k", "statement.csv").capitalLots[0]!;
    expect(explicit.broker).toBe("Fidelity/401k");
    const fallback = parseCapitalCsv(csv, "exports/coinbase-export", "exports/coinbase-export.csv").capitalLots[0]!;
    expect(fallback.broker).toBe("FIDELITY INVESTMENTS");
  });
});

describe("PA-40X MFJ primary-only name prefill", () => {
  it.skipIf(!HAS_PA_40X)("prefills only the primary taxpayer name on MFJ PA-40X", async () => {
    const rawPdf = readFileSync(resolve(FORMS_2025, "states/pa_40x.pdf"));
    const parsed = parseFiler({
      firstName: "Alex",
      lastName: "Rivera",
      ssn: "900-11-2222",
      spouseFirstName: "Sam",
      spouseLastName: "Rivera",
      spouseSsn: "900-33-4444",
      streetAddress: "123 Market St",
      city: "Philadelphia",
      state: "PA",
      zip: "19103",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || !parsed.filer) return;
    const doc = await PDFDocument.load(rawPdf, { ignoreEncryption: true });
    applyFilerToStateDocument(doc, "pa_40x", parsed.filer, true, "mfj");
    expect(doc.getForm().getTextField("Name (if filing jointly, use name shown first on the PA-40)").getText()).toBe("Alex Rivera");
    expect(doc.getForm().getTextField("Social Security Number").getText()).toBe("900-11-2222");
  });
});
