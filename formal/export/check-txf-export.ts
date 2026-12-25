import assert from "node:assert/strict";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { ingestDocuments, type IngestDocument } from "../../src/pipeline/ingest.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949AdjustmentCents } from "../../src/tax/core/capital-adjustments.js";
import { LONG_TERM_LINE_BOXES, lotsInBoxes, SHORT_TERM_LINE_BOXES } from "../../src/tax/form-8949-boxes.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/core/money.js";
import {
  FILING_STATUSES,
  TaxReturnInputSchema,
  type CapitalLot,
  type FilingStatus,
  type RoundingMode,
  type StateCode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";

const interestBoxes = [
  ["box2EarlyWithdrawalPenaltyCents", 265, -1], ["box1InterestCents", 287, 1],
  ["box3UsTreasuryInterestCents", 288, 1], ["box8TaxExemptInterestCents", 289, 1],
  ["box4FedWithheldCents", 616, -1], ["box6ForeignTaxPaidCents", 641, -1],
] as const;
const dividendBoxes = [
  ["box1aOrdinaryDividendsCents", 286, 1], ["box1bQualifiedDividendsCents", 683, 1],
  ["box2aCapitalGainDistCents", 488, 1], ["box2bUnrecap1250GainCents", 645, 1],
  ["box2dCollectiblesGainCents", 644, 1], ["box4FedWithheldCents", 615, -1],
  ["box7ForeignTaxPaidCents", 649, -1],
] as const;
const max = Number.MAX_SAFE_INTEGER;
const amounts = [0, 1, 49, 50, 99, 100, 101, 99_999_999, max - 1, max];
const dates = [
  [undefined, ""], ["", ""], ["  ", ""], ["Various", "Various"],
  [" vArIoUs ", "Various"], ["2024-01-02", "01/02/2024"], ["3/4/2025", "03/04/2025"], ["unknown", ""],
] as const;
const codes = [
  ["short", true, undefined, 321], ["long", true, true, 323],
  ["short", false, true, 711], ["long", false, undefined, 713],
  ["short", false, false, 712], ["long", false, false, 714],
] as const;
const lotAmounts = [
  [0, 0, 0, undefined, undefined, 0], [1, 501, 700, undefined, undefined, 500],
  [1, 501, 100, 225, "W", 225], [1, 501, 0, 0, "W", 0],
  [1, 501, 100, -20, "W", 0], [1, 501, 100, -20, "BW", 100],
  [501, 1, 100, undefined, undefined, 0], [-101, -1, 25, undefined, undefined, 25],
  [max, -max, 0, undefined, undefined, 0], [0, max, max, undefined, undefined, max],
] as const;

function money(cents: number): string {
  const digits = BigInt(cents).toString().replace(/^-/, "").padStart(3, "0");
  return `$${cents < 0 ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

function verifyWire(text: string, expected: readonly (readonly string[])[]): void {
  const [header = "", ...records] = text.split(/\r\n\^(?:\r\n|$)/);
  assert.match(header, /^V042\r\nATaxHarness\r\nD\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(records.pop(), "", "missing final record terminator");
  assert.deepEqual(records.map((record) => record.split("\r\n")), expected);
}

function verifyIncome(): number {
  function forms(boxes: typeof interestBoxes | typeof dividendBoxes) {
    function row(id: string, valueAt: (index: number) => number) {
      return {
        id,
        payer: "Same financial institution",
        box1InterestCents: 0,
        box1aOrdinaryDividendsCents: 0,
        ...Object.fromEntries(boxes.map(([box], index) => [box, valueAt(index)])),
      };
    }
    return [
      row("empty", () => 0),
      ...amounts.map((_, index) => row(`amount-${index}`, (box) => required(amounts[(index + box) % amounts.length], "amount"))),
      ...Array.from({ length: (1 << boxes.length) - 1 }, (_, index) => {
        const mask = index + 1;
        return row(`mask-${mask}`, (box) => (mask & (1 << box)) ? required(amounts[box + 1], "amount") : 0);
      }),
    ];
  }
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025, form1099Ints: forms(interestBoxes), form1099Divs: forms(dividendBoxes),
  });
  const text = exportTxf(input);
  const expected = [];
  const readNumberField = (form: unknown, key: string): number =>
    typeof form === "object" && form !== null && typeof Reflect.get(form, key) === "number" ? Number(Reflect.get(form, key)) : 0;
  for (const [rows, boxes] of [
    [input.form1099Ints, interestBoxes],
    [input.form1099Divs, dividendBoxes],
  ] as const) {
    for (const [index, form] of rows.entries()) for (const [box, code, sign] of boxes) {
      const amount = readNumberField(form, box);
      if (amount !== 0) expected.push(["TS", `N${code}`, `L${index + 1}`, money(sign * amount), `P${form.payer}`]);
    }
  }
  verifyWire(text, expected);
  const orphanCount =
    input.form1099Ints.slice(1).filter((r) => r.box1InterestCents === 0 && r.box8TaxExemptInterestCents === 0).length +
    input.form1099Divs.slice(1).filter((r) => r.box1aOrdinaryDividendsCents === 0 && r.box2aCapitalGainDistCents === 0).length;
  for (const wire of [text, text.replaceAll("\r\n", "\n")]) {
    const parsed = parseTxf(wire);
    assert.equal(parsed.warnings.length, orphanCount);
    assert.ok(parsed.warnings.every((w) => /secondary box\(es\) .* have no matching primary form and require review$/.test(w)));
    for (const [rows, recovered, boxes] of [
      [input.form1099Ints.slice(1), parsed.form1099Ints, interestBoxes],
      [input.form1099Divs.slice(1), parsed.form1099Divs, dividendBoxes],
    ] as const) {
      assert.equal(recovered.length, rows.length);
      for (const [index, row] of rows.entries()) for (const [box] of boxes) {
        assert.equal(readNumberField(recovered[index], box), readNumberField(row, box), `income box ${box}, row ${index}`);
      }
    }
  }
  return expected.length;
}

function verifyLots(): number {
  const lots = [];
  for (const [term, covered, reportedOn1099B, code] of codes) {
    for (const [dateAcquired, acquired] of dates) for (const [dateSold, sold] of dates) {
      for (const [proceedsCents, costBasisCents, washSaleDisallowedCents, adjustmentCents, adjustmentCode, wash] of lotAmounts) {
        const totalAdjustmentCents = adjustmentCents !== undefined && adjustmentCode !== "W" ? adjustmentCents : wash;
        const txfBasisCents = costBasisCents - (totalAdjustmentCents - wash);
        lots.push({ term, covered, reportedOn1099B, code, dateAcquired, acquired, dateSold, sold,
          proceedsCents, costBasisCents, txfBasisCents, totalAdjustmentCents, washSaleDisallowedCents, adjustmentCents, adjustmentCode, wash });
      }
    }
  }
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, capitalLots: lots.map((lot, index) => ({
    ...lot, id: `lot-${index}`, source: index % 2 === 0 ? "crypto" : "1099-b", broker: "Broker", description: "Asset",
  })) });
  const text = exportTxf(input);
  verifyWire(text, lots.map((lot, index) => [
    "TD", `N${lot.code}`, `L${index + 1}`, "PAsset", `D${lot.acquired}`, `D${lot.sold}`,
    money(lot.txfBasisCents), money(lot.proceedsCents), ...(lot.wash ? [money(lot.wash)] : []),
  ]));
  const parsed = parseTxf(text);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.capitalLots.length, lots.length);
  for (const [index, expected] of lots.entries()) {
    const lot = required(parsed.capitalLots[index], "parsed capital lot");

    assert.equal(lot.source, "1099-b");
    assert.equal(lot.term, expected.term);
    assert.equal(lot.covered, expected.covered);
    assert.equal(lot.reportedOn1099B !== false, expected.reportedOn1099B !== false);
    assert.equal(lot.dateAcquired, expected.acquired || undefined);
    assert.equal(lot.dateSold, expected.sold || undefined);
    assert.equal(lot.proceedsCents, expected.proceedsCents);
    assert.equal(lot.costBasisCents, expected.txfBasisCents);
    assert.equal(lot.washSaleDisallowedCents, expected.wash);
    assert.equal(
      BigInt(lot.proceedsCents) - BigInt(lot.costBasisCents) + BigInt(lot.washSaleDisallowedCents),
      BigInt(expected.proceedsCents) - BigInt(expected.costBasisCents) + BigInt(expected.totalAdjustmentCents),
    );
  }
  return lots.length;
}

function privacyInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    w2s: [{
      id: "w", owner: "primary", employer: "Employer", state: "NC", box1WagesCents: 168, box2FedWithheldCents: 0,
      box12: [{ code: "DD", amountCents: 79 }],
    }],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 111 }],
    form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 222 }],
    capitalLots: [{
      id: "l", source: "1099-b", broker: "Broker", description: "Asset", term: "short", dateAcquired: "",
      dateSold: "", proceedsCents: 333, costBasisCents: 444,
    }],
  };
}

const freeTextFields = {
  w2s: ["id", "employer", "state", "box12.code"],
  form1099Ints: ["id"],
  form1099Divs: ["id"],
  capitalLots: ["id", "broker", "dateAcquired", "dateSold"],
} as const;
const separators = ["^", "\u0000", "\u001f", "\r", "\n", "\r\n", "\u0085", "\u2028", "\u2029"];
const identifiers = [
  "907-65-4321", "98-7654321", "P.O. Box 42", "418 Harbor Lane", "418 Rue de l’Église", "849201",
  "account84920127suffix", "Zylpha Quindle",
];

function firstSectionRecord(draft: TaxReturnInputDraft, section: string): object | undefined {
  switch (section) {
    case "w2s": return draft.w2s?.[0];
    case "form1099Ints": return draft.form1099Ints?.[0];
    case "form1099Divs": return draft.form1099Divs?.[0];
    case "capitalLots": return draft.capitalLots?.[0];
    default: return undefined;
  }
}

function verifyPrivacy(): number {
  const baseline = exportTxf(TaxReturnInputSchema.parse(privacyInput()));
  let traces = 0;
  for (const [section, fields] of Object.entries(freeTextFields)) for (const field of fields) {
    for (const payload of [
      ...identifiers, ...separators.flatMap((separator) => [
        `prefix${separator}^${separator}TS${separator}N287${separator}$999.99${separator}suffix`,
        ...identifiers.map((identifier) => `prefix${separator}${identifier}${separator}suffix`),
        ...identifiers.map((identifier) => `${identifier.slice(0, 3)}${separator}${identifier.slice(3)}`),
      ]),
    ]) {
      const draft = privacyInput();
      const record = firstSectionRecord(draft, section);
      if (record === undefined) throw new Error(`missing ${section} record`);
      if (field === "box12.code") {
        const w2 = draft.w2s?.[0];
        const box12 = w2?.box12?.[0];
        if (box12 === undefined) throw new Error("missing W-2 box 12");
        box12.code = payload;
      } else Object.assign(record, { [field]: payload });
      const exported = exportTxf(TaxReturnInputSchema.parse(draft));
      assert.ok(exported === baseline, `TXF privacy counterexample: ${section}.${field}, trace ${traces}`);
      traces++;
    }
  }
  for (const separator of separators) {
    const protectedValues = [
      "907-65-4321", "***-**-4321", "98-7654321", "P.O. Box 42",
      "Post Office Box 42", "418 Harbor Lane #7B", "418 Rue de l’Église", "84920127",
    ];
    for (const value of protectedValues) for (const label of [value, value.replace(" ", separator)]) {
      const draft = privacyInput();
      required(draft.form1099Ints?.[0], "1099-INT").payer = `Bank${separator}${label}`;
      required(draft.form1099Divs?.[0], "1099-DIV").payer = label;
      required(draft.capitalLots?.[0], "capital lot").description = `Asset${separator}${label}`;
      verifyWire(exportTxf(TaxReturnInputSchema.parse(draft)), [
        ["TS", "N287", "L1", "$1.11", "PBank"],
        ["TS", "N286", "L1", "$2.22", "PDividend payer"],
        ["TD", "N321", "L1", "PAsset", "D", "D", "$4.44", "$3.33"],
        ["TS", "N460", "L1", "$1.68", "PW-2 wages"],
      ]);
      traces++;
    }
    const draft = privacyInput();
    required(draft.form1099Ints?.[0], "1099-INT").payer = `North${separator}8492${separator}0127 Bank`;
    required(draft.form1099Divs?.[0], "1099-DIV").payer = `Fund84920127 Series`;
    required(draft.capitalLots?.[0], "capital lot").description = `Asset${separator}Name`;
    verifyWire(exportTxf(TaxReturnInputSchema.parse(draft)), [
      ["TS", "N287", "L1", "$1.11", "PNorth Bank"],
      ["TS", "N286", "L1", "$2.22", "PFund Series"],
      ["TD", "N321", "L1", "PAsset Name", "D", "D", "$4.44", "$3.33"],
      ["TS", "N460", "L1", "$1.68", "PW-2 wages"],
    ]);
    traces++;
  }
  return traces;
}

export async function verifyUploadConservation(firstPayer: string, secondPayer: string, amountCents: number): Promise<void> {
  const divOrdinaryCents = amountCents + 12_345;
  const divQualifiedCents = Math.floor(divOrdinaryCents / 2);
  const documents: IngestDocument[] = [firstPayer, secondPayer].map((payer, index) => ({
    filename: `return-${index}.txf`,
    mimeType: "application/x-txf",
    content: exportTxf(TaxReturnInputSchema.parse({
      taxYear: 2025,
      form1099Ints: [{ id: `interest-${index}`, payer, box1InterestCents: amountCents }],
      form1099Divs: [{
        id: `dividend-${index}`,
        payer: `${payer} Fund`,
        box1aOrdinaryDividendsCents: divOrdinaryCents,
        box1bQualifiedDividendsCents: divQualifiedCents,
        box2aCapitalGainDistCents: 1_500 + index * 250,
      }],
      capitalLots: [
        {
          id: `st-lot-${index}`,
          source: index === 0 ? "1099-b" : "crypto",
          broker: `Broker ${index}`,
          description: `ST-ASSET-${index}`,
          term: "short",
          covered: true,
          dateAcquired: "2025-01-15",
          dateSold: "2025-07-20",
          proceedsCents: 250_000 + index * 10_000,
          costBasisCents: 200_000 + index * 5_000,
          washSaleDisallowedCents: 0,
        },
        {
          id: `lt-lot-${index}`,
          source: index === 0 ? "crypto" : "1099-b",
          broker: `Broker ${index}`,
          description: `LT-ASSET-${index}`,
          term: "long",
          covered: false,
          dateAcquired: "2023-03-10",
          dateSold: "2025-09-05",
          proceedsCents: 400_000 + index * 15_000,
          costBasisCents: 310_000 + index * 7_500,
          washSaleDisallowedCents: 0,
        },
      ],
    })),
  }));
  const unexpectedCall = async (): Promise<never> => { throw new Error("Unexpected model or PDF call"); };
  const permutations: IngestDocument[][] = [
    documents,
    [...documents].reverse(),
    ...documents.map((copy) => [...documents, copy]),
    [...documents, ...documents],
  ];
  let baselineFederal: ReturnType<typeof calculateReturn>["federal"] | undefined;
  for (const uploads of permutations) {
    const result = await ingestDocuments(uploads, "case-txf-export", 2025, {
      decisionsConfig: { apiKey: "", fetchImpl: unexpectedCall },
      extractorConfig: { apiKey: "", fetchImpl: unexpectedCall },
    });
    const recordsPerFile = 4;
    assert.equal(result.duplicatesDropped, (uploads.length - documents.length) * recordsPerFile);
    assert.deepEqual(result.taxInput.form1099Ints.map((form) => form.box1InterestCents), [amountCents, amountCents]);
    assert.equal(new Set(result.taxInput.form1099Ints.map((form) => form.payer)).size, 2);
    assert.equal(result.taxInput.form1099Divs.length, 2);
    assert.equal(new Set(result.taxInput.form1099Divs.map((form) => form.payer)).size, 2);
    assert.equal(
      sumSafeCents(result.taxInput.form1099Divs.map((form) => form.box1aOrdinaryDividendsCents)),
      2 * divOrdinaryCents,
    );
    assert.equal(
      sumSafeCents(result.taxInput.form1099Divs.map((form) => form.box1bQualifiedDividendsCents)),
      2 * divQualifiedCents,
    );
    assert.equal(result.taxInput.capitalLots.length, 4);
    assert.equal(sumSafeCents(result.taxInput.capitalLots.map((lot) => lot.proceedsCents)), 1_325_000);
    assert.equal(sumSafeCents(result.taxInput.capitalLots.map((lot) => lot.costBasisCents)), 1_032_500);
    const calculated = calculateReturn(result.taxInput);
    assert.equal(calculated.federal.taxableInterestCents, 2 * amountCents);
    assert.equal(calculated.federal.ordinaryDividendsCents, 2 * divOrdinaryCents);
    assert.equal(calculated.federal.qualifiedDividendsCents, 2 * divQualifiedCents);
    assert.equal(calculated.federal.scheduleD.netShortTermGainLossCents, 105_000);
    assert.equal(calculated.federal.scheduleD.netLongTermGainLossCents, 190_750);
    if (!baselineFederal) baselineFederal = calculated.federal;
    else assert.deepEqual(calculated.federal, baselineFederal);
  }
}

export function verifyParserProfiles(): number {
  const v042Wire = [
    "V042",
    "ATestBroker",
    "D01/15/2026",
    "^",
    "TS", "N489", "L1", "$11.11", "PMuni Trust", "^",
    "TS", "N490", "L1", "$22.22", "PMuni Trust", "^",
    "TS", "N491", "L1", "$33.33", "PMuni Trust", "^",
    "TS", "N492", "L1", "$44.44", "PMuni Trust", "^",
    "TS", "N489", "L2", "$55.55", "PExempt Only", "^",
    "TS", "N492", "L2", "$66.66", "PExempt Only", "^",
  ].join("\r\n");
  const v042 = parseTxf(v042Wire, { referenceProfile: "v042" });
  assert.equal(v042.form1099Ints.length, 2);
  assert.deepEqual(
    v042.form1099Ints.map((form) => ({
      payer: form.payer,
      box1InterestCents: form.box1InterestCents,
      box8TaxExemptInterestCents: form.box8TaxExemptInterestCents,
    })),
    [
      { payer: "Muni Trust", box1InterestCents: 6_666, box8TaxExemptInterestCents: 4_444 },
      { payer: "Exempt Only", box1InterestCents: 6_666, box8TaxExemptInterestCents: 5_555 },
    ],
  );
  assert.deepEqual(v042.warnings, [
    "TXF record 2 (N490): federal taxable interest with a state exemption requires review",
    "TXF record 3 (N491): federally tax-exempt interest with state taxability requires review",
  ]);

  const altWire = [
    "V042",
    "AAltBroker",
    "D01/15/2026",
    "^",
    "TS", "N287", "L1", "$100.01", "PAlt Bank", "^",
    "TS", "N288", "L1", "$-12.34", "PAlt Bank", "^",
    "TS", "N289", "L1", "$50.50", "PAlt Bank", "^",
    "TS", "N290", "L1", "$-25.00", "PAlt Bank", "^",
    "TS", "N286", "L1", "$200.02", "PAlt Fund", "^",
    "TS", "N488", "L1", "$120.12", "PAlt Fund", "^",
    "TS", "N285", "L1", "$30.30", "PAlt Fund", "^",
    "TS", "N490", "L1", "$40.40", "PAlt Fund", "^",
    "TS", "N491", "L1", "$-15.15", "PAlt Fund", "^",
    "TS", "N492", "L1", "$-18.18", "PAlt Fund", "^",
  ].join("\r\n");
  const alt = parseTxf(altWire, { referenceProfile: "alternate-brokerage" });
  assert.deepEqual(alt.warnings, []);
  assert.equal(alt.form1099Ints.length, 1);
  const [altInt] = alt.form1099Ints;
  assert.ok(altInt);
  assert.deepEqual(
    {
      payer: altInt.payer,
      box1InterestCents: altInt.box1InterestCents,
      box2EarlyWithdrawalPenaltyCents: altInt.box2EarlyWithdrawalPenaltyCents,
      box3UsTreasuryInterestCents: altInt.box3UsTreasuryInterestCents,
      box4FedWithheldCents: altInt.box4FedWithheldCents,
    },
    {
      payer: "Alt Bank",
      box1InterestCents: 10_001,
      box2EarlyWithdrawalPenaltyCents: 1_234,
      box3UsTreasuryInterestCents: 5_050,
      box4FedWithheldCents: 2_500,
    },
  );
  assert.equal(alt.form1099Divs.length, 1);
  const [altDiv] = alt.form1099Divs;
  assert.ok(altDiv);
  assert.deepEqual(
    {
      payer: altDiv.payer,
      box1aOrdinaryDividendsCents: altDiv.box1aOrdinaryDividendsCents,
      box1bQualifiedDividendsCents: altDiv.box1bQualifiedDividendsCents,
      box2aCapitalGainDistCents: altDiv.box2aCapitalGainDistCents,
      box7ForeignTaxPaidCents: altDiv.box7ForeignTaxPaidCents,
      box4FedWithheldCents: altDiv.box4FedWithheldCents,
    },
    {
      payer: "Alt Fund",
      box1aOrdinaryDividendsCents: 20_002,
      box1bQualifiedDividendsCents: 12_012,
      box2aCapitalGainDistCents: 7_070,
      box7ForeignTaxPaidCents: 1_515,
      box4FedWithheldCents: 1_818,
    },
  );
  return 16;
}

class TxfRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return required(items[this.int(0, items.length - 1)], "random pick");
  }
}

function boxNetBasisAdjustmentCents(lots: readonly CapitalLot[], roundingMode: RoundingMode): number[] {
  const round = (value: number) => (roundingMode === "wholeDollar" ? roundToWholeDollarsCents(value) : value);
  return [...SHORT_TERM_LINE_BOXES, ...LONG_TERM_LINE_BOXES].map((boxes) => {
    const matched = lotsInBoxes(lots, boxes);
    const basis = round(sumSafeCents(matched.map((lot) => lot.costBasisCents)));
    const adjustments = round(sumSafeCents(matched.map(form8949AdjustmentCents)));
    return sumSafeCents([basis, -adjustments]);
  });
}

export function verifyTxfEngineRoundTrip(runs = 128): number {
  const rng = new TxfRng(0x7a7f_6a01);
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const taxYears: readonly TaxYear[] = [2025, 2026];
  const states: readonly StateCode[] = ["none", "NC", "TX", "CA"];
  const residues = [0, 1, 25, 49, 50, 51, 99] as const;
  const cents = (minDollars: number, maxDollars: number) => rng.int(minDollars, maxDollars) * 100 + rng.pick(residues);

  for (let i = 0; i < runs; i++) {
    const filingStatus: FilingStatus = required(FILING_STATUSES[i % FILING_STATUSES.length], "filing status");
    const roundingMode: RoundingMode = required(modes[Math.floor(i / FILING_STATUSES.length) % modes.length], "rounding mode");
    const taxYear: TaxYear = required(taxYears[Math.floor(i / (FILING_STATUSES.length * modes.length)) % taxYears.length], "tax year");
    const state: StateCode = required(states[Math.floor(i / (FILING_STATUSES.length * modes.length * taxYears.length)) % states.length], "state");
    const form1099Ints = Array.from({ length: rng.int(1, 3) }, (_, k) => ({
      id: `int-${k}`,
      payer: `Bank ${k}`,
      box1InterestCents: cents(10, 25_000),
      box2EarlyWithdrawalPenaltyCents: rng.bool(0.4) ? cents(0, 800) : 0,
      box3UsTreasuryInterestCents: rng.bool(0.5) ? cents(0, 8_000) : 0,
      box4FedWithheldCents: rng.bool(0.4) ? cents(0, 1_200) : 0,
      box6ForeignTaxPaidCents: rng.bool(0.4) ? cents(0, 250) : 0,
      box8TaxExemptInterestCents: rng.bool(0.4) ? cents(0, 4_000) : 0,
    }));
    const form1099Divs = Array.from({ length: rng.int(1, 3) }, (_, k) => {
      const ord = cents(10, 30_000);
      const qual = rng.int(0, ord);
      const capDist = rng.bool(0.5) ? cents(0, 5_000) : 0;
      const unrecap = capDist > 0 && rng.bool(0.4) ? rng.int(0, capDist) : 0;
      const collectibles = capDist > unrecap && rng.bool(0.4) ? rng.int(0, capDist - unrecap) : 0;
      return {
        id: `div-${k}`,
        payer: `Fund ${k}`,
        box1aOrdinaryDividendsCents: ord,
        box1bQualifiedDividendsCents: qual,
        box2aCapitalGainDistCents: capDist,
        box2bUnrecap1250GainCents: unrecap,
        box2dCollectiblesGainCents: collectibles,
        box4FedWithheldCents: rng.bool(0.4) ? cents(0, 1_000) : 0,
        box7ForeignTaxPaidCents: rng.bool(0.4) ? cents(0, 250) : 0,
      };
    });
    const capitalLots = Array.from({ length: rng.int(1, 6) }, (_, k) => {
      const source = rng.bool() ? ("1099-b" as const) : ("crypto" as const);
      const term = rng.bool() ? ("short" as const) : ("long" as const);
      const covered = rng.bool();
      const reportedOn1099B = covered ? true : rng.bool(0.7);
      const proceedsCents = cents(50, 40_000);
      const costBasisCents = cents(50, 40_000);
      const loss = Math.max(0, costBasisCents - proceedsCents);
      const hasExplicitAdj = rng.bool(0.4);
      const hasEspp = !hasExplicitAdj && source === "1099-b" && rng.bool(0.35);
      const rawAdj = cents(-3_000, 3_000);
      const adjCode = loss > 0 && rng.bool(0.4) ? ("W" as const) : rng.pick(["B", "BW"] as const);
      const adjCents = adjCode === "W" ? rng.int(0, loss) : rawAdj;
      const bwWash = adjCode === "BW" && loss > 0 ? rng.int(0, Math.min(loss, 2_500_00)) : 0;
      const esppOrdinaryIncomeCents = hasEspp ? cents(10, 3_500) : 0;
      return {
        id: `lot-${k}`,
        source,
        broker: "Broker",
        description: `SEC-${i}-${k}`,
        term,
        covered,
        reportedOn1099B,
        dateAcquired: term === "long" ? `${taxYear - 2}-03-15` : `${taxYear}-02-10`,
        dateSold: `${taxYear}-08-20`,
        proceedsCents,
        costBasisCents,
        ...(hasExplicitAdj
          ? {
              washSaleDisallowedCents: adjCode === "BW" ? bwWash : 0,
              adjustmentCode: adjCode,
              adjustmentCents: adjCents,
            }
          : {
              washSaleDisallowedCents: rng.bool(0.45) ? cents(0, 2_500) : 0,
              ...(esppOrdinaryIncomeCents > 0 ? { esppOrdinaryIncomeCents } : {}),
            }),
      };
    });
    const input = TaxReturnInputSchema.parse({
      taxYear,
      filingStatus,
      roundingMode,
      state,
      form1099Ints,
      form1099Divs,
      capitalLots,
    });
    const txf = exportTxf(input);
    const parsed = parseTxf(txf);
    assert.deepEqual(parsed.warnings, [], `round-trip ${i} warnings`);
    const roundTripped = TaxReturnInputSchema.parse({
      taxYear: input.taxYear,
      filingStatus: input.filingStatus,
      roundingMode: input.roundingMode,
      state: input.state,
      form1099Ints: parsed.form1099Ints,
      form1099Divs: parsed.form1099Divs,
      capitalLots: parsed.capitalLots,
    });
    const expected = calculateReturn(input);
    const actual = calculateReturn(roundTripped);
    const stripBasisSplit = (f: typeof expected.federal) => {
      const {
        shortTermBasisCents: _sb,
        shortTermAdjustmentsCents: _sa,
        shortTermWashSalesCents: _sw,
        longTermBasisCents: _lb,
        longTermAdjustmentsCents: _la,
        longTermWashSalesCents: _lw,
        ...restD
      } = f.scheduleD;
      return { ...f, scheduleD: restD };
    };
    const expectedBoxes = boxNetBasisAdjustmentCents(input.capitalLots, roundingMode);
    const actualBoxes = boxNetBasisAdjustmentCents(roundTripped.capitalLots, roundingMode);
    const hasNonWashAdj = input.capitalLots.some(
      (lot) =>
        (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W") ||
        ((lot.adjustmentCents === undefined || lot.adjustmentCode === "W") && (lot.esppOrdinaryIncomeCents ?? 0) > 0),
    );
    const maxPerBoxDrift = roundingMode === "wholeDollar" && hasNonWashAdj ? 100 : 0;
    for (let boxIdx = 0; boxIdx < expectedBoxes.length; boxIdx++) {
      const drift = Math.abs(required(actualBoxes[boxIdx], "actual box") - required(expectedBoxes[boxIdx], "expected box"));
      assert.ok(
        drift <= maxPerBoxDrift,
        `TXF per-box drift ${drift} > ${maxPerBoxDrift} on case ${i} box ${boxIdx} (${taxYear}/${filingStatus}/${roundingMode}/${state})`,
      );
    }
    assert.deepEqual(
      stripBasisSplit(actual.federal),
      stripBasisSplit(expected.federal),
      `TXF engine round-trip mismatch on case ${i} (${taxYear}/${filingStatus}/${roundingMode}/${state})`,
    );
    assert.deepEqual(
      actual.state,
      expected.state,
      `TXF state round-trip mismatch on case ${i} (${taxYear}/${filingStatus}/${roundingMode}/${state})`,
    );
    assert.equal(
      BigInt(actual.federal.scheduleD.shortTermBasisCents) - BigInt(actual.federal.scheduleD.shortTermAdjustmentsCents),
      BigInt(expected.federal.scheduleD.shortTermBasisCents) - BigInt(expected.federal.scheduleD.shortTermAdjustmentsCents),
      `TXF ST net basis-adjustment conservation on case ${i}`,
    );
    assert.equal(
      BigInt(actual.federal.scheduleD.longTermBasisCents) - BigInt(actual.federal.scheduleD.longTermAdjustmentsCents),
      BigInt(expected.federal.scheduleD.longTermBasisCents) - BigInt(expected.federal.scheduleD.longTermAdjustmentsCents),
      `TXF LT net basis-adjustment conservation on case ${i}`,
    );
    if (!hasNonWashAdj && input.capitalLots.every((lot) => lot.adjustmentCents === undefined)) {
      assert.deepEqual(actual.federal, expected.federal, `TXF wash-only exact match on case ${i}`);
    }
  }
  return runs;
}

export async function verifyTxfExport() {
  const report = {
    incomeRecords: verifyIncome(),
    capitalRecords: verifyLots(),
    parserProfileRecords: verifyParserProfiles(),
    privacyTraces: verifyPrivacy(),
    engineRoundTrips: verifyTxfEngineRoundTrip(128),
  };
  const uploadPairs = [
    ["North Bank", "South Bank", 8_000_000],
    ["Aster Bank^12345678", "Juniper Bank\u008598765432", 8_000_000],
    ["P.O. Box 42 First Trust", "418 Harbor Lane, Second Trust", 19_999],
  ] as const;
  for (const [first, second, amount] of uploadPairs) await verifyUploadConservation(first, second, amount);
  return { ...report, uploadPairs: uploadPairs.length };
}

if ("main" in import.meta && import.meta.main === true) {
  const report = await verifyTxfExport();
  console.log(`Checked ${report.incomeRecords} income records, ${report.capitalRecords} capital lots, ${report.parserProfileRecords} parser profile records, ${report.privacyTraces} privacy traces, ${report.engineRoundTrips} engine round-trips and ${report.uploadPairs} multi-file upload pairs`);
  console.log("RESULT ok");
}
