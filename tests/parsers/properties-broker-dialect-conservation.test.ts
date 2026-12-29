import { expect, it } from "vitest";
import { parseCapitalCsv, parseTxf } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";

const cases = [
  {
    name: "Fidelity",
    header:
      "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered,Quantity",
    rows: [
      "A1,Alpha,AAA,111111111,01/02/2025,05/01/2025,10.03,15.17,2.31,Short,Yes,0.375",
      "A1,Beta,BBB,222222222,01/02/2022,05/01/2025,23.79,9.02,0,Long,No,1.25",
    ],
  },
  {
    name: "Charles Schwab",
    header: "Symbol,Name,Opened Date,Closed Date,Proceeds,Cost Basis (CB),Wash Sale?,Disallowed Loss,Term,8949 Code,Quantity",
    rows: [
      "AAA,Alpha,01/02/2025,05/01/2025,10.03,15.17,Yes,2.31,Short Term,Box A,0.375",
      "BBB,Beta,01/02/2022,05/01/2025,23.79,9.02,No,0,Long Term,Box E,1.25",
    ],
  },
  {
    name: "Interactive Brokers",
    header:
      "Statement,Header,Field Name,Field Value\nStatement,Data,BrokerName,Interactive Brokers\n1099-B,Header,ClientAccountID,Symbol,Description,CUSIP,Open DateTime,Close DateTime,Proceeds,Cost Basis,Comm/Fee,Wash Sale Disallowed,Term,Box,Quantity",
    rows: [
      "1099-B,Data,U123,AAA,Alpha,111111111,2025-01-02;09:35:00,2025-05-01;15:50:00,10.53,15.17,-0.50,2.31,ST,A,0.375",
      "1099-B,Data,U123,BBB,Beta,222222222,2022-01-02;09:35:00,2025-05-01;15:50:00,24.80,9.02,-1.01,0,LT,E,1.25",
    ],
  },
  {
    name: "Generic 1099-B",
    header: "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Covered,Quantity",
    rows: ["Alpha,01/02/2025,05/01/2025,10.03,15.17,2.31,Yes,0.375", "Beta,01/02/2022,05/01/2025,23.79,9.02,0,No,1.25"],
  },
];

function verify(lots: CapitalLot[], fractional: boolean) {
  expect(lots).toHaveLength(2);
  expect(sumSafeCents(lots.map((l) => l.proceedsCents))).toBe(3382);
  expect(sumSafeCents(lots.map((l) => l.costBasisCents))).toBe(2419);
  expect(sumSafeCents(lots.map((l) => l.washSaleDisallowedCents))).toBe(231);
  expect(lots.find((l) => l.term === "short")).toMatchObject({
    covered: true,
    proceedsCents: 1003,
    costBasisCents: 1517,
    washSaleDisallowedCents: 231,
    ...(fractional ? { quantity: 0.375 } : {}),
  });
  expect(lots.find((l) => l.term === "long")).toMatchObject({
    covered: false,
    proceedsCents: 2379,
    costBasisCents: 902,
    washSaleDisallowedCents: 0,
    ...(fractional ? { quantity: 1.25 } : {}),
  });
}

it.each(cases)("conserves $name lots in either order and reports malformed rows", ({ name, header, rows }) => {
  const parse = (data: string[]) => parseCapitalCsv([header, ...data].join("\r\n"), name);
  for (const order of [rows, [...rows].reverse()]) {
    verify(parse(order).capitalLots, true);
    expect(() => parse([...order, order[0]!.replace("15.17", "invalid").replace("9.02", "invalid")])).toThrow(
      /CSV record \d+: Invalid dollar amount/i,
    );
  }
});

it("retains negative and zero proceeds and flags absent coverage", () => {
  const header = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis";
  const rows = ["Expired,01/02/2025,05/01/2025,0,1.07", "Close,01/02/2022,05/01/2025,-0.09,2.14"];
  for (const order of [rows, [...rows].reverse()]) {
    const result = parseCapitalCsv([header, ...order].join("\n"), "Broker");
    expect(result.warnings.join(" ")).toMatch(/no coverage/i);
    expect(result.capitalLots.map((l) => [l.proceedsCents, l.costBasisCents]).sort()).toEqual([
      [-9, 214],
      [0, 107],
    ]);
    expect(() => parseCapitalCsv([header, ...order, "unknown,garbage"].join("\n"), "Broker")).toThrow(
      /CSV record 4: unexpected column count/i,
    );
  }
});

it("preserves covered and noncovered TXF lots and identifies every unsupported record", () => {
  const rows = [
    txfRecord(321, ["PAlpha", "D01/02/2025", "D05/01/2025", "$15.17", "$10.03", "$2.31"]),
    txfRecord(713, ["PBeta", "D01/02/2022", "D05/01/2025", "$9.02", "$23.79"]),
  ];
  for (const order of [rows, [...rows].reverse()]) {
    const result = parseTxf(txfFile([...order, txfRecord(999, ["PUnknown", "$1.01"]), txfRecord(998, ["PUnknown", "$2.02"])]));
    verify(result.capitalLots, false);
    expect(result.warnings).toEqual([
      expect.stringMatching(/record 3 .*N999.*unsupported/),
      expect.stringMatching(/record 4 .*N998.*unsupported/),
    ]);
  }
});

it("preserves signed Form 8949 adjustments and identifies the wash component", () => {
  const header = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,Adjustment Code,Adjustment Amount";
  const rows = ["Alpha,01/02/2025,05/01/2025,10.03,15.17,Yes,W,2.31", "Beta,01/02/2022,05/01/2025,23.79,9.02,No,O,-0.57"];
  for (const order of [rows, [...rows].reverse()]) {
    const { capitalLots } = parseCapitalCsv([header, ...order].join("\n"), "Broker");
    verify(capitalLots, false);
    expect(sumSafeCents(capitalLots.map((lot) => lot.adjustmentCents ?? 0))).toBe(174);
    expect(capitalLots.find((lot) => lot.term === "long")).toMatchObject({ adjustmentCode: "O", adjustmentCents: -57 });
  }
});
