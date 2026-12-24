import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

const token = fc.stringMatching(/^[A-Za-z]{2,6}$/);
const digits = (min: number, max: number) => fc.integer({ min, max }).map(String);
const email = fc
  .tuple(token, token, token)
  .map(([user, tag, domain]) => `${user.toLowerCase()}.${tag.toLowerCase()}+tag@${domain.toLowerCase()}.example`);
const phone = fc
  .tuple(digits(100, 999), digits(100, 999), digits(1000, 9999), fc.boolean())
  .map(([area, exchange, line, parenthesized]) => (parenthesized ? `(${area}) ${exchange}-${line}` : `${area}-${exchange}-${line}`));

const lotReturn = (description: string) =>
  TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    capitalLots: [
      { id: "lot", source: "1099-b", broker: "Broker", description, term: "long", covered: true, proceedsCents: 300, costBasisCents: 200 },
    ],
  });

describe("TXF contact PII label sanitization", () => {
  it("Property: strips emails and phone numbers from 1099-INT, 1099-DIV, and capital lot labels", () => {
    fc.assert(
      fc.property(email, phone, (mail, tel) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          form1099Ints: [{ id: "int", payer: `Bank ${mail} ${tel}`, box1InterestCents: 100 }],
          form1099Divs: [{ id: "div", payer: `Fund ${mail} ${tel}`, box1aOrdinaryDividendsCents: 200 }],
          capitalLots: [
            {
              id: "lot",
              source: "1099-b",
              broker: "Broker",
              description: `ACME ${mail} ${tel}`,
              term: "long",
              covered: true,
              proceedsCents: 300,
              costBasisCents: 200,
            },
          ],
        });
        const text = exportTxf(input);
        expect(text).not.toContain(mail);
        expect(text).not.toContain(tel);
        expect(text).toContain("Bank");
        expect(text).toContain("Fund");
        expect(text).toContain("ACME");
      }),
      { numRuns: 50 },
    );
  });

  it("Property: strips phone numbers typed with Unicode dashes, full-width digits, or spaced separators", () => {
    fc.assert(
      fc.property(digits(200, 999), digits(200, 999), digits(1000, 9999), fc.constantFrom(0, 1, 2), (area, exchange, lineDigits, style) => {
        const wide = (text: string) => [...text].map((digit) => String.fromCharCode(0xff10 + Number(digit))).join("");
        const tel = [
          `${area}\u2011${exchange}\u2013${lineDigits}`,
          `${wide(area)}-${wide(exchange)}-${wide(lineDigits)}`,
          `(${area}) ${exchange} - ${lineDigits}`,
        ][style]!;
        const text = exportTxf(lotReturn(`ACME ${tel} CORP`));
        const labels = text
          .split(/\r?\n/)
          .filter((entry) => entry.startsWith("P"))
          .map((entry) => entry.slice(1));
        expect(text).toContain("D12/31/2025");
        expect(labels).toContain("ACME CORP");
        for (const label of labels) {
          expect(label).not.toContain(tel);
          expect(label).not.toContain(lineDigits);
          expect(label).not.toContain(wide(lineDigits));
        }
      }),
      { numRuns: 60 },
    );
  });

  it("keeps security names, option terms, dates, and per-unit prices unchanged", () => {
    for (const label of [
      "BRK.B",
      "3M CO",
      "SPY 01/17/2025 500 C",
      "US TREAS 4.125 02/15/2030",
      "BRK.B 2025-01-15 2026-03-20",
      "SOLD 5@10.50",
      "S&P 500 ETF",
    ]) {
      expect(exportTxf(lotReturn(label))).toContain(label);
    }
  });

  it("strips contact details before applying the 80-character label limit", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      capitalLots: [
        {
          id: "lot",
          source: "1099-b",
          broker: "Broker",
          description: `${"A".repeat(70)} person@example.com 555-123-4567`,
          term: "long",
          covered: true,
          proceedsCents: 1,
          costBasisCents: 1,
        },
      ],
    });
    const text = exportTxf(input);
    expect(text).not.toContain("@");
    expect(text).not.toContain("person");
    expect(text).not.toContain("555-123-4567");
  });
});
