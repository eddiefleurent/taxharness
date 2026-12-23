import { describe, expect, it } from "vitest";
import { parseTxf } from "../../src/parsers/txf.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

function plusAmount(cents: number, prefix: "+$" | "$+" | "$", grouped: boolean): string {
  return `${prefix}${dollarText(cents, grouped)}`;
}

describe("TXF plus-prefixed dollar amounts", () => {
  it("reads plus-prefixed Format 5 lot and single-amount records without dropping values", () => {
    const parsed = parseTxf(
      txfFile([
        txfRecord(713, ["PSecurity", "D03/12/2023", "D04/15/2025", "+$1,200.00", "+$1,500.00", "+$75.25"]),
        txfRecord(287, ["+$123.45", "PPlus Bank"], "S"),
        txfRecord(286, ["+$1,234.56", "PPlus Fund"], "S"),
      ]),
    );
    expect(parsed.warnings).toEqual([]);
    expect(parsed.capitalLots).toMatchObject([
      {
        description: "Security",
        term: "long",
        covered: false,
        costBasisCents: 120000,
        proceedsCents: 150000,
        washSaleDisallowedCents: 7525,
      },
    ]);
    expect(parsed.form1099Ints).toMatchObject([{ payer: "Plus Bank", box1InterestCents: 12345 }]);
    expect(parsed.form1099Divs).toMatchObject([{ payer: "Plus Fund", box1aOrdinaryDividendsCents: 123456 }]);
  });

  it("property: plus-prefixed Format 4 and 5 lot amounts preserve basis, proceeds, and wash sale cents", () => {
    runProperty({
      name: "TXF plus-prefixed capital lots",
      runs: 150,
      baseSeed: 0x5841_0001,
      generate: (rng) => ({
        basis: rng.cents(1, 9_000),
        proceeds: rng.cents(1, 9_000),
        wash: rng.cents(1, 2_000),
        hasWash: rng.bool(),
        code: rng.pick([321, 323, 711, 713] as const),
        basisFormat: rng.pick(["+$", "$+", "$"] as const),
        proceedsFormat: rng.pick(["+$", "$+", "$"] as const),
        washFormat: rng.pick(["+$", "$+", "$"] as const),
        grouped: rng.bool(),
      }),
      check: ({ basis, proceeds, wash, hasWash, code, basisFormat, proceedsFormat, washFormat, grouped }) => {
        const amounts = [
          plusAmount(basis, basisFormat, grouped),
          plusAmount(proceeds, proceedsFormat, grouped),
          ...(hasWash ? [plusAmount(wash, washFormat, grouped)] : []),
        ];
        const parsed = parseTxf(txfFile([txfRecord(code, ["PPlus Security", ...amounts])]));
        expect(parsed.warnings).toEqual([]);
        expect(parsed.capitalLots).toMatchObject([
          {
            description: "Plus Security",
            term: code === 321 || code === 711 ? "short" : "long",
            covered: code === 321 || code === 323,
            costBasisCents: basis,
            proceedsCents: proceeds,
            washSaleDisallowedCents: hasWash ? wash : 0,
          },
        ]);
      },
    });
  });

  it("property: plus-prefixed single-amount 1099-INT and 1099-DIV records preserve exact cents", () => {
    runProperty({
      name: "TXF plus-prefixed income amounts",
      runs: 120,
      baseSeed: 0x5841_0002,
      generate: (rng) => ({
        interest: rng.cents(1, 50_000),
        penalty: rng.cents(1, 1_000),
        foreignTax: rng.cents(1, 5_000),
        ordinary: rng.cents(1, 50_000),
        qualified: rng.cents(1, 50_000),
        distribution: rng.cents(1, 25_000),
        divWithheld: rng.cents(1, 5_000),
        grouped: rng.bool(),
        format: rng.pick(["+$", "$+", "$"] as const),
      }),
      check: ({ interest, penalty, foreignTax, ordinary, qualified, distribution, divWithheld, grouped, format }) => {
        const money = (cents: number) => plusAmount(cents, format, grouped);
        const parsed = parseTxf(
          txfFile([
            txfRecord(287, [money(interest), "PPlus Bank"], "S"),
            txfRecord(265, [money(penalty), "PPlus Bank"], "S"),
            txfRecord(641, [money(foreignTax), "PPlus Bank"], "S"),
            txfRecord(286, [money(ordinary), "PPlus Fund"], "S"),
            txfRecord(683, [money(qualified), "PPlus Fund"], "S"),
            txfRecord(488, [money(distribution), "PPlus Fund"], "S"),
            txfRecord(615, [money(divWithheld), "PPlus Fund"], "S"),
          ]),
        );
        expect(parsed.warnings).toEqual([]);
        expect(parsed.form1099Ints).toMatchObject([
          {
            payer: "Plus Bank",
            box1InterestCents: interest,
            box2EarlyWithdrawalPenaltyCents: penalty,
            box6ForeignTaxPaidCents: foreignTax,
          },
        ]);
        expect(parsed.form1099Divs).toMatchObject([
          {
            payer: "Plus Fund",
            box1aOrdinaryDividendsCents: ordinary,
            box1bQualifiedDividendsCents: qualified,
            box2aCapitalGainDistCents: distribution,
            box4FedWithheldCents: divWithheld,
          },
        ]);
      },
    });
  });
});
