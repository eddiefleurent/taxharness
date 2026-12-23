import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { consolidatedCsv, csvDoc, dollars, incomeXlsx, ingestPdfWithStructured, xlsxDoc } from "../helpers/dedup-upload-fixtures.js";
import { envelope } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const FIDELITY = "FIDELITY BROKERAGE SERVICES LLC";
const interestPage = (cents: number) => ({ ...envelope, form1099Ints: [{ payerOrEmployerName: FIDELITY, box1Interest: dollars(cents) }] });
const dividendPage = (cents: number) => ({
  ...envelope,
  form1099Divs: [{ payerOrEmployerName: FIDELITY, box1aOrdinaryDividends: dollars(cents) }],
});
const totalInterest = (ints: readonly { box1InterestCents: number }[]) => sumSafeCents(ints.map((int) => int.box1InterestCents));
const totalDividends = (divs: readonly { box1aOrdinaryDividendsCents: number }[]) =>
  sumSafeCents(divs.map((div) => div.box1aOrdinaryDividendsCents));

describe("PDF plus structured upload income deduplication", () => {
  it("property: a filename-derived CSV or XLSX payer never double-counts a PDF 1099-INT or 1099-DIV with the same boxes", async () => {
    await runAsyncProperty({
      name: "pdf plus tabular income does not double count",
      runs: 8,
      baseSeed: 0xd0_0001,
      generate: (rng) => ({
        cents: rng.int(10_000, 900_000),
        filename: rng.pick(["Fidelity_2025", "fidelity-1099", "Fidelity Tax Year 2025"]),
      }),
      check: async ({ cents, filename }) => {
        const intCsv = await ingestPdfWithStructured(interestPage(cents), [
          csvDoc(`${filename}.csv`, consolidatedCsv("INT", [{ payer: "", account: "", cents }])),
        ]);
        expect(totalInterest(intCsv.taxInput.form1099Ints)).toBe(cents);
        expect(intCsv.duplicatesDropped).toBeGreaterThanOrEqual(1);
        expect(intCsv.importWarnings.some((warning) => /were dropped to avoid counting income twice/.test(warning.message))).toBe(true);
        const intXlsx = await ingestPdfWithStructured(interestPage(cents), [xlsxDoc(`${filename}.xlsx`, incomeXlsx("INT", cents))]);
        expect(totalInterest(intXlsx.taxInput.form1099Ints)).toBe(cents);
        const divCsv = await ingestPdfWithStructured(dividendPage(cents), [
          csvDoc(`${filename}.csv`, consolidatedCsv("DIV", [{ payer: "", account: "", cents }])),
        ]);
        expect(totalDividends(divCsv.taxInput.form1099Divs)).toBe(cents);
        const divXlsx = await ingestPdfWithStructured(dividendPage(cents), [xlsxDoc(`${filename}.xlsx`, incomeXlsx("DIV", cents))]);
        expect(totalDividends(divXlsx.taxInput.form1099Divs)).toBe(cents);
        expect(divXlsx.importWarnings.some((warning) => /were dropped to avoid counting income twice/.test(warning.message))).toBe(true);
      },
    });
  });

  it("keeps a structured interest record whose amount or payer differs from the PDF", async () => {
    const differentAmount = await ingestPdfWithStructured(interestPage(12_345), [
      csvDoc("Fidelity_2025.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 12_346 }])),
    ]);
    expect(differentAmount.taxInput.form1099Ints).toHaveLength(2);
    expect(totalInterest(differentAmount.taxInput.form1099Ints)).toBe(24_691);
    const differentPayer = await ingestPdfWithStructured(interestPage(12_345), [
      csvDoc("Schwab_2025.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 12_345 }])),
    ]);
    expect(differentPayer.taxInput.form1099Ints).toHaveLength(2);
    expect(totalInterest(differentPayer.taxInput.form1099Ints)).toBe(24_690);
  });

  it("keeps the unmatched structured record at a second account when the PDF reports one matching record", async () => {
    const result = await ingestPdfWithStructured(interestPage(5_000), [
      csvDoc(
        "Fidelity_2025.csv",
        consolidatedCsv("INT", [
          { payer: FIDELITY, account: "123456789", cents: 5_000 },
          { payer: FIDELITY, account: "987654321", cents: 5_000 },
        ]),
      ),
    ]);
    expect(totalInterest(result.taxInput.form1099Ints)).toBe(10_000);
  });
});
