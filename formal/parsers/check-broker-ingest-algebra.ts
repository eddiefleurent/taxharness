import { parseCapitalRows } from "../../src/parsers/broker-csv.js";
import { parseCapitalCsv, parseExcel1099, parseTxf, readCsv } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../../src/tax/core/schemas.js";
import {
  ALL_DIALECTS, buildDialectTable, buildTxfFile, buildTxfRecord, buildXlsx, canonicalDivs, canonicalInts, canonicalLots,
  DA_MATRIX_LOTS, EQUITY_MATRIX_LOTS, encodeCsv, formatMoney, formatOptMoney, HEADER_ALIAS_SETS, type LotSpec,
  type MoneyStyle, PERM_TRIPLE_LOTS, perms, PRIMARY_GENERIC_HEADERS, PRIMARY_INCOME, SAMPLE_INCOME, txfMoneyLine,
} from "./broker-ingest-algebra-cases.js";

export interface BrokerIngestParsers {
  parseCapitalCsv: typeof parseCapitalCsv;
  parseCapitalRows: typeof parseCapitalRows;
  parseExcel1099: typeof parseExcel1099;
  parseTxf: typeof parseTxf;
}

export interface BrokerIngestCheckReport {
  cases: number;
  conservationChecks: number;
  invarianceChecks: number;
  zeroSilentDropChecks: number;
  counterexamples: string[];
  durationMs: number;
}

interface Counters { cases: number; conservation: number; invariance: number; zeroSilentDrop: number; }
type SixCents = readonly [number, number, number, number, number, number];

const DEFAULT_PARSERS: BrokerIngestParsers = { parseCapitalCsv, parseCapitalRows, parseExcel1099, parseTxf };
const MONEY_STYLES: readonly MoneyStyle[] = ["plain", "currency", "neg-dollar"];

function assertSums(label: string, lots: readonly CapitalLot[], specs: readonly LotSpec[], checkMd: boolean, ce: string[]): void {
  const got = [
    lots.length,
    sumSafeCents(lots.map((l) => l.proceedsCents)),
    sumSafeCents(lots.map((l) => l.costBasisCents)),
    sumSafeCents(lots.map((l) => l.washSaleDisallowedCents)),
    sumSafeCents(lots.map((l) => (l.adjustmentCode?.includes("D") ? (l.adjustmentCents ?? 0) : 0))),
    lots.filter((l) => l.covered).length,
  ] as const;
  const want = [
    specs.length,
    sumSafeCents(specs.map((l) => l.proceedsCents)),
    sumSafeCents(specs.map((l) => l.basisCents ?? 0)),
    sumSafeCents(specs.map((l) => l.washCents)),
    sumSafeCents(specs.map((l) => -l.marketDiscountCents)),
    specs.filter((l) => l.covered && l.basisCents !== null).length,
  ] as const;
  const names = ["count", "proceeds", "basis", "wash", "marketDiscount", "covered"] as const;
  for (let i = 0; i < names.length; i++) {
    if (i === 4 && !checkMd) continue;
    if (got[i] !== want[i]) ce.push(`${label}: ${names[i]}=${got[i]} want=${want[i]}`);
  }
}

function checkIncomeSums(label: string, ints: readonly Form1099Int[], divs: readonly Form1099Div[], want: SixCents, ce: string[]): void {
  const got: SixCents = [
    sumSafeCents(ints.map((r) => r.box1InterestCents)),
    sumSafeCents(ints.map((r) => r.box3UsTreasuryInterestCents ?? 0)),
    sumSafeCents(ints.map((r) => r.box4FedWithheldCents ?? 0)),
    sumSafeCents(divs.map((r) => r.box1aOrdinaryDividendsCents)),
    sumSafeCents(divs.map((r) => r.box1bQualifiedDividendsCents ?? 0)),
    sumSafeCents(divs.map((r) => r.box4FedWithheldCents ?? 0)),
  ];
  const names = ["intBox1", "intBox3", "intBox4", "divBox1a", "divBox1b", "divBox4"] as const;
  for (let i = 0; i < names.length; i++) if (got[i] !== want[i]) ce.push(`${label}: ${names[i]}=${got[i]} want=${want[i]}`);
}

const genericRow = (l: LotSpec, style: MoneyStyle) => [
  l.description, l.acquired, l.sold, formatMoney(l.proceedsCents, style), formatOptMoney(l.basisCents, style),
  formatMoney(l.washCents, style), formatMoney(l.marketDiscountCents, style), l.covered ? "Yes" : "No",
  l.term === "short" ? "Short" : l.term === "long" ? "Long" : "",
];

async function verifyCsvAndXlsxDialects(p: BrokerIngestParsers, c: Counters, ce: string[]): Promise<void> {
  for (const dialect of ALL_DIALECTS) {
    const isDa = dialect === "1099-da";
    const specs: readonly LotSpec[] = isDa ? DA_MATRIX_LOTS : EQUITY_MATRIX_LOTS;
    const sheetName = isDa ? "1099-DA" : "1099-B";
    let baseCanon: string | undefined;

    for (const style of MONEY_STYLES) {
      const table = buildDialectTable(dialect, specs, style);
      const variants: ReadonlyArray<readonly ["\n" | "\r\n", boolean]> =
        style === "plain" ? [["\n", false], ["\r\n", false], ["\n", true], ["\r\n", true]] : [["\n", false]];
      for (const [eol, bom] of variants) {
        const csv = encodeCsv([table.headers, ...table.rows], eol, bom);
        const streamed = p.parseCapitalCsv(csv, table.broker, table.filename);
        const materialized = p.parseCapitalRows(readCsv(csv), table.broker, table.filename);
        c.cases += 2;
        c.conservation += 1;
        c.invariance += 1;
        assertSums(`csv:${dialect}:${style}:${bom ? "bom" : "plain"}`, streamed.capitalLots, specs, !isDa, ce);
        const sCanon = canonicalLots(streamed.capitalLots);
        if (sCanon !== canonicalLots(materialized.capitalLots)) ce.push(`csv:${dialect}: stream vs rows parity mismatch`);
        baseCanon ??= sCanon;
        if (sCanon !== baseCanon) ce.push(`csv:${dialect}:${style}: canonical invariance failed`);
      }
      const xlsx = buildXlsx([{ name: sheetName, rows: [table.headers, ...table.rows] }], style === "currency");
      const xlsRes = await p.parseExcel1099(xlsx, { broker: table.broker, filename: table.filename.replace(/\.csv$/, ".xlsx") });
      c.cases += 1;
      c.conservation += 1;
      c.invariance += 1;
      assertSums(`xlsx:${dialect}:${style}`, xlsRes.capitalLots, specs, !isDa, ce);
      if (baseCanon !== undefined && canonicalLots(xlsRes.capitalLots) !== baseCanon) ce.push(`xlsx:${dialect}:${style}: CSV/XLSX parity mismatch`);
    }

    const permSpecs = isDa ? DA_MATRIX_LOTS.slice(0, 3) : PERM_TRIPLE_LOTS;
    const pt = buildDialectTable(dialect, permSpecs, "currency");
    let permBase: string | undefined;
    for (const order of perms(pt.rows)) {
      const res = p.parseCapitalCsv(encodeCsv([pt.headers, ...order]), pt.broker, pt.filename);
      c.cases += 1;
      c.invariance += 1;
      assertSums(`csv-perm:${dialect}`, res.capitalLots, permSpecs, !isDa, ce);
      const canon = canonicalLots(res.capitalLots);
      permBase ??= canon;
      if (canon !== permBase) ce.push(`csv-perm:${dialect}: row permutation broke invariance`);
    }
    const xA = await p.parseExcel1099(buildXlsx([{ name: sheetName, rows: [pt.headers, ...pt.rows] }]), { broker: pt.broker });
    const xB = await p.parseExcel1099(buildXlsx([{ name: sheetName, rows: [pt.headers, ...[...pt.rows].reverse()] }]), { broker: pt.broker });
    c.cases += 2;
    c.invariance += 1;
    if (canonicalLots(xA.capitalLots) !== canonicalLots(xB.capitalLots)) ce.push(`xlsx-perm:${dialect}: reverse order broke invariance`);
  }

  let aliasBase: string | undefined;
  const aliasRows = EQUITY_MATRIX_LOTS.map((l) => genericRow(l, "currency"));
  for (const [idx, headers] of HEADER_ALIAS_SETS.entries()) {
    const res = p.parseCapitalCsv(encodeCsv([headers, ...aliasRows]), "Brokerage", `alias-${idx}.csv`);
    c.cases += 1;
    c.conservation += 1;
    c.invariance += 1;
    assertSums(`header-alias:${idx}`, res.capitalLots, EQUITY_MATRIX_LOTS, true, ce);
    const canon = canonicalLots(res.capitalLots);
    aliasBase ??= canon;
    if (canon !== aliasBase) ce.push(`header-alias:${idx}: equivalent header aliases diverged`);
  }

  const hdr = PRIMARY_GENERIC_HEADERS;
  const numRows = PERM_TRIPLE_LOTS.map((l) => [l.description, l.acquired, l.sold, l.proceedsCents / 100, (l.basisCents ?? 0) / 100, l.washCents / 100, l.marketDiscountCents / 100, l.covered ? "Yes" : "No", l.term === "short" ? "Short" : "Long"]);
  const strRows = PERM_TRIPLE_LOTS.map((l) => genericRow(l, "currency"));
  const numXls = await p.parseExcel1099(buildXlsx([{ name: "1099-B", rows: [hdr, ...numRows] }]));
  const strXls = await p.parseExcel1099(buildXlsx([{ name: "1099-B", rows: [hdr, ...strRows] }]));
  c.cases += 2;
  c.conservation += 1;
  c.invariance += 1;
  assertSums("xlsx-numeric-cells", numXls.capitalLots, PERM_TRIPLE_LOTS, true, ce);
  if (canonicalLots(numXls.capitalLots) !== canonicalLots(strXls.capitalLots)) ce.push("xlsx-numeric-vs-currency: parity mismatch");

  const daNoBasis = p.parseCapitalCsv(
    encodeCsv([["1a Code for Digital Asset", "1b Name of Digital Asset", "1d Date Acquired", "1e Date Sold or Disposed", "1f Proceeds", "Form 8949 Box"], ["BTC", "Bitcoin", "01/05/2025", "06/05/2025", "$1,234.56", "H"]]),
    "Coinbase",
    "da-nobasis.csv",
  );
  c.cases += 1;
  c.conservation += 1;
  if (daNoBasis.capitalLots.length !== 1 || daNoBasis.capitalLots[0]?.proceedsCents !== 123_456 || daNoBasis.capitalLots[0]?.covered !== false) {
    ce.push("csv-1099da-nobasis: conservation or coverage mismatch");
  }
}

async function verifyConsolidatedIbkrAndIncome(p: BrokerIngestParsers, c: Counters, ce: string[]): Promise<void> {
  const inc = SAMPLE_INCOME;
  const wantAll: SixCents = [
    sumSafeCents(inc.map((i) => i.intBox1)), sumSafeCents(inc.map((i) => i.intBox3)), sumSafeCents(inc.map((i) => i.intBox4)),
    sumSafeCents(inc.map((i) => i.divBox1a)), sumSafeCents(inc.map((i) => i.divBox1b)), sumSafeCents(inc.map((i) => i.divBox4)),
  ];
  const intHdr = ["Payer", "Interest Income", "U.S. Treasury Interest", "Federal Income Tax Withheld", "Tax-Exempt Interest"];
  const divHdr = ["Payer", "Ordinary Dividends", "Qualified Dividends", "Capital Gain Distributions", "Federal Income Tax Withheld", "Foreign Tax Paid"];
  const intRows = inc.map((i) => [i.payer, formatMoney(i.intBox1, "currency"), formatMoney(i.intBox3, "currency"), formatMoney(i.intBox4, "currency"), formatMoney(i.intBox8, "currency")]);
  const divRows = inc.map((i) => [i.payer, formatMoney(i.divBox1a, "currency"), formatMoney(i.divBox1b, "currency"), formatMoney(i.divBox2a, "currency"), formatMoney(i.divBox4, "currency"), formatMoney(i.divBox7, "currency")]);

  let uIntBase: string | undefined;
  let uDivBase: string | undefined;
  for (const rev of [false, true]) {
    const csv = encodeCsv([["Form 1099-INT"], intHdr, ...(rev ? [...intRows].reverse() : intRows), ["Form 1099-DIV"], divHdr, ...(rev ? [...divRows].reverse() : divRows)]);
    const res = p.parseCapitalCsv(csv, "Brokerage", "untagged-income.csv");
    c.cases += 1;
    c.conservation += 1;
    c.invariance += 1;
    checkIncomeSums("csv-untagged-int-div", res.form1099Ints ?? [], res.form1099Divs ?? [], wantAll, ce);
    const ci = canonicalInts(res.form1099Ints ?? []);
    const cd = canonicalDivs(res.form1099Divs ?? []);
    uIntBase ??= ci;
    uDivBase ??= cd;
    if (ci !== uIntBase || cd !== uDivBase) ce.push("csv-untagged-int-div: permutation broke invariance");
  }

  const bInt = p.parseCapitalCsv(encodeCsv([intHdr, ...intRows]), "Brokerage", "bannerless-int.csv");
  const bDiv = p.parseCapitalCsv(encodeCsv([divHdr, ...divRows]), "Brokerage", "bannerless-div.csv");
  c.cases += 2;
  c.conservation += 1;
  c.invariance += 1;
  if (canonicalInts(bInt.form1099Ints ?? []) !== uIntBase || canonicalDivs(bDiv.form1099Divs ?? []) !== uDivBase) {
    ce.push("csv-bannerless-income: diverged from bannered untagged income");
  }

  const first = PRIMARY_INCOME;
  const wantFirst: SixCents = [first.intBox1, first.intBox3, first.intBox4, first.divBox1a, first.divBox1b, first.divBox4];
  const boxInt: Array<[string, string]> = [["Payer Name", first.payer], ["Box 1 Interest Income", formatMoney(first.intBox1, "currency")], ["Box 3 U.S. Treasury Interest", formatMoney(first.intBox3, "currency")], ["Box 4 Federal Income Tax Withheld", formatMoney(first.intBox4, "currency")]];
  const boxDiv: Array<[string, string]> = [["Payer Name", first.payer], ["1a Total Ordinary Dividends", formatMoney(first.divBox1a, "currency")], ["1b Qualified Dividends", formatMoney(first.divBox1b, "currency")], ["4 Federal Income Tax Withheld", formatMoney(first.divBox4, "currency")]];
  const xlsA = await p.parseExcel1099(buildXlsx([{ name: "1099-INT", rows: boxInt }, { name: "1099-DIV", rows: boxDiv }]));
  const xlsB = await p.parseExcel1099(buildXlsx([{ name: "1099-INT", rows: [...boxInt].reverse() }, { name: "1099-DIV", rows: [...boxDiv].reverse() }]));
  c.cases += 2;
  c.conservation += 2;
  c.invariance += 1;
  checkIncomeSums("xlsx-income-boxes", xlsA.form1099Ints, xlsA.form1099Divs, wantFirst, ce);
  if (canonicalInts(xlsA.form1099Ints) !== canonicalInts(xlsB.form1099Ints) || canonicalDivs(xlsA.form1099Divs) !== canonicalDivs(xlsB.form1099Divs)) {
    ce.push("xlsx-income-boxes: box-row permutation broke invariance");
  }

  const rhRes = p.parseCapitalCsv(
    encodeCsv([
      ["1099-DIV", "PAYER NAME 1", "ORDINARY DIV", "QUALIFIED DIV", "FED TAX WH"],
      ["1099-DIV", first.payer, formatMoney(first.divBox1a, "currency"), formatMoney(first.divBox1b, "currency"), formatMoney(first.divBox4, "currency")],
      ["1099-INT", "PAYER NAME 1", "INT INCOME", "US TREASURY INTEREST", "FED TAX WH"],
      ["1099-INT", first.payer, formatMoney(first.intBox1, "currency"), formatMoney(first.intBox3, "currency"), formatMoney(first.intBox4, "currency")],
      ["1099-B", ...PRIMARY_GENERIC_HEADERS],
      ...PERM_TRIPLE_LOTS.map((l) => ["1099-B", ...genericRow(l, "currency")]),
    ]),
    "Robinhood",
    "rh-consolidated.csv",
  );
  c.cases += 1;
  c.conservation += 1;
  assertSums("csv-robinhood-consolidated", rhRes.capitalLots, PERM_TRIPLE_LOTS, true, ce);
  checkIncomeSums("csv-robinhood-consolidated", rhRes.form1099Ints ?? [], rhRes.form1099Divs ?? [], wantFirst, ce);

  const ibkrRes = p.parseCapitalCsv(
    encodeCsv([
      ["Statement", "Header", "Field Name", "Field Value"],
      ["Statement", "Data", "BrokerName", "Interactive Brokers"],
      ["1099-B", "Header", "ClientAccountID", "Symbol", "Description", "Open DateTime", "Close DateTime", "Proceeds", "Cost Basis", "Comm/Fee", "Wash Sale Disallowed", "Accrued Market Discount", "Term", "Box", "Covered"],
      ...PERM_TRIPLE_LOTS.map((l) => ["1099-B", "Data", "U999", l.symbol, l.description, l.acquired, l.sold, formatMoney(l.proceedsCents, "plain"), formatOptMoney(l.basisCents, "plain"), "0.00", formatMoney(l.washCents, "plain"), formatMoney(l.marketDiscountCents, "plain"), l.term === "short" ? "ST" : "LT", l.term === "short" ? (l.covered ? "A" : "B") : l.covered ? "D" : "E", l.covered ? "Yes" : "No"]),
      ["Dividends", "Header", "Currency", "Date", "Description", "Amount"],
      ["Dividends", "Data", "USD", "2025-06-15", "AAPL Cash Dividend", formatMoney(first.divBox1a, "plain")],
      ["Interest", "Header", "Currency", "Date", "Description", "Amount"],
      ["Interest", "Data", "USD", "2025-06-15", "USD Credit Interest", formatMoney(first.intBox1, "plain")],
    ]),
    "Interactive Brokers",
    "ibkr-activity.csv",
  );
  c.cases += 1;
  c.conservation += 1;
  assertSums("csv-ibkr-multisection", ibkrRes.capitalLots, PERM_TRIPLE_LOTS, true, ce);
  checkIncomeSums("csv-ibkr-multisection", ibkrRes.form1099Ints ?? [], ibkrRes.form1099Divs ?? [], [first.intBox1, 0, 0, first.divBox1a, 0, 0], ce);
}

function verifyTxfAlgebra(p: BrokerIngestParsers, c: Counters, ce: string[]): void {
  const txfSpecs = EQUITY_MATRIX_LOTS.filter((l) => l.marketDiscountCents === 0);
  const txfCode = (l: LotSpec) => (l.term === "unknown" ? (l.covered ? 673 : 715) : l.covered ? (l.term === "short" ? 321 : 323) : l.term === "short" ? 711 : 713);
  const makeLot = (l: LotSpec, style: MoneyStyle) =>
    buildTxfRecord(txfCode(l), [`P${l.description}`, ...(l.acquired === "Various" ? [] : [`D${l.acquired}`]), `D${l.sold}`, l.basisCents === null ? "$" : txfMoneyLine(l.basisCents, style), txfMoneyLine(l.proceedsCents, style), ...(l.washCents > 0 ? [txfMoneyLine(l.washCents, style)] : [])]);

  const first = PRIMARY_INCOME;
  const wantFirst: SixCents = [first.intBox1, first.intBox3, first.intBox4, first.divBox1a, first.divBox1b, first.divBox4];
  const incSpec: ReadonlyArray<readonly [number, number]> = [[287, first.intBox1], [288, first.intBox3], [616, first.intBox4], [286, first.divBox1a], [683, first.divBox1b], [615, first.divBox4]];
  let baseLots: string | undefined;
  let baseInts: string | undefined;
  let baseDivs: string | undefined;

  for (const style of MONEY_STYLES) {
    const lotRecs = txfSpecs.map((l) => makeLot(l, style));
    const incRecs = incSpec.map(([code, amt]) => buildTxfRecord(code, [`P${first.payer}`, txfMoneyLine(amt, style)]));
    for (const [eol, bom] of [["\n", false], ["\r\n", true]] as const) {
      const res = p.parseTxf(buildTxfFile([...lotRecs, ...incRecs], eol, bom, "Vanguard"), { broker: "Vanguard" });
      c.cases += 1;
      c.conservation += 1;
      c.invariance += 1;
      assertSums(`txf:${style}:${bom ? "bom" : "plain"}`, res.capitalLots, txfSpecs, false, ce);
      checkIncomeSums(`txf:${style}`, res.form1099Ints, res.form1099Divs, wantFirst, ce);
      const [cl, ci, cd] = [canonicalLots(res.capitalLots), canonicalInts(res.form1099Ints), canonicalDivs(res.form1099Divs)];
      baseLots ??= cl;
      baseInts ??= ci;
      baseDivs ??= cd;
      if (cl !== baseLots || ci !== baseInts || cd !== baseDivs) ce.push(`txf:${style}: canonical invariance failed`);
    }
  }

  let permBase: string | undefined;
  for (const order of perms(txfSpecs.slice(0, 3).map((l) => makeLot(l, "currency")))) {
    const canon = canonicalLots(p.parseTxf(buildTxfFile(order)).capitalLots);
    c.cases += 1;
    c.invariance += 1;
    permBase ??= canon;
    if (canon !== permBase) ce.push("txf-perm: lot permutation broke invariance");
  }
  let incPermBase: string | undefined;
  for (const order of perms(incSpec.slice(3).map(([code, amt]) => buildTxfRecord(code, [`P${first.payer}`, txfMoneyLine(amt, "currency")])))) {
    const canon = canonicalDivs(p.parseTxf(buildTxfFile(order)).form1099Divs);
    c.cases += 1;
    c.invariance += 1;
    incPermBase ??= canon;
    if (canon !== incPermBase) ce.push("txf-inc-perm: income box permutation broke invariance");
  }

  const altSpec: ReadonlyArray<readonly [number, number]> = [[287, first.intBox1], [289, first.intBox3], [290, first.intBox4], [286, first.divBox1a], [488, first.divBox1b], [492, first.divBox4]];
  const altRes = p.parseTxf(buildTxfFile(altSpec.map(([code, amt]) => buildTxfRecord(code, [`P${first.payer}`, txfMoneyLine(amt, "currency")]))), { referenceProfile: "alternate-brokerage" });
  c.cases += 1;
  c.conservation += 1;
  checkIncomeSums("txf-alternate-profile", altRes.form1099Ints, altRes.form1099Divs, wantFirst, ce);
}

async function verifyZeroSilentDrops(p: BrokerIngestParsers, c: Counters, ce: string[]): Promise<void> {
  const badCases: ReadonlyArray<readonly [string, () => unknown]> = [
    ["csv-malformed-amount", () => p.parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nAAPL,01/01/2025,05/01/2025,not-a-num,10.00\n", "Broker")],
    ["csv-bad-column-count", () => p.parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nAAPL,01/01/2025\n", "Broker")],
    ["csv-conflicting-box-term", () => p.parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term\nAAPL,01/01/2025,05/01/2025,10.00,5.00,D,Short\n", "Broker")],
    ["csv-conflicting-md", () => p.parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Code(s),Amount of Adjustment,Accrued Market Discount\nBond,01/01/2022,05/01/2025,100.00,80.00,D,-5.00,4.00\n", "Broker")],
    ["csv-positive-code-d", () => p.parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Code(s),Amount of Adjustment\nBond,01/01/2022,05/01/2025,100.00,80.00,D,5.00\n", "Broker")],
    ["csv-missing-headers", () => p.parseCapitalCsv("Foo,Bar\n1,2\n", "Broker")],
    ["xlsx-empty-workbook", () => p.parseExcel1099(buildXlsx([{ name: "Notes", rows: [["Nothing here"]] }]))],
    ["txf-missing-sep", () => p.parseTxf("V042\nABroker\n^\nTD\nN321\nPAAPL\n$10.00\n$20.00\n")],
    ["txf-bad-amount", () => p.parseTxf(buildTxfFile([buildTxfRecord(321, ["PAAPL", "$10.00", "$bad"])]))],
  ];
  for (const [label, fn] of badCases) {
    c.cases += 1;
    c.zeroSilentDrop += 1;
    try {
      await fn();
      ce.push(`zero-silent-drop:${label}: malformed input neither threw nor warned`);
    } catch {
      continue;
    }
  }
  const expectWarn = (label: string, warnings: readonly string[], pattern: RegExp) => {
    c.cases += 1;
    c.zeroSilentDrop += 1;
    if (!warnings.some((w) => pattern.test(w))) ce.push(`zero-silent-drop:${label}: missing warning ${pattern}`);
  };

  const csvWarnRes = p.parseCapitalCsv(
    ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Accrued Market Discount,Covered,Term", "Bond,Various,05/01/2025,100.00,,5.00,Maybe,", "Total,, ,100.00,0.00,5.00,,", "Form 1099-MISC", "Payer,Rents", "Acme,500.00"].join("\n"),
    "Broker",
  );
  for (const [label, pat] of [["csv-missing-basis", /missing cost basis/i], ["csv-unknown-term", /unknown holding period/i], ["csv-unknown-coverage", /unknown coverage/i], ["csv-market-discount-review", /market discount/i], ["csv-total-row-skip", /skipped a total row/i], ["csv-unsupported-1099-misc", /unsupported 1099-MISC/i]] as const) {
    expectWarn(label, csvWarnRes.warnings, pat);
  }
  expectWarn("csv-unmapped-income-col", p.parseCapitalCsv("Form 1099-INT\nPayer,Interest Income,Box 10 Market Discount\nBank,100.00,12.34\n", "Bank").warnings, /unsupported 1099-INT column/i);

  const xlsRes = await p.parseExcel1099(
    buildXlsx([
      { name: "1099-INT", rows: [["Box 1 Interest Income", "$100.00"], ["Box 10 Market Discount", "$25.00"], ["Box 4 Federal Income Tax Withheld", { error: "#VALUE!" }]] },
      { name: "1099-MISC", rows: [["Box 1 Rents", "$500.00"]] },
    ]),
  );
  for (const [label, pat] of [["xlsx-unsupported-int-box", /unsupported 1099-INT box/i], ["xlsx-formula-error", /formula error cell/i], ["xlsx-unsupported-1099-misc", /unsupported 1099-MISC/i]] as const) {
    expectWarn(label, xlsRes.warnings, pat);
  }

  const txfWarnRes = p.parseTxf(
    buildTxfFile([buildTxfRecord(673, ["PUnknownLot", "D05/01/2025", "$", "$50.00"]), buildTxfRecord(999, ["PUnsupportedCode", "$12.34"]), buildTxfRecord(683, ["PQualified Dividends", "$10.00"], 2, 1)]),
  );
  for (const [label, pat] of [["txf-missing-basis", /missing cost basis/i], ["txf-unknown-term", /unknown holding period/i], ["txf-unsupported-code", /unsupported reference code/i], ["txf-orphan-secondary", /no matching primary form/i]] as const) {
    expectWarn(label, txfWarnRes.warnings, pat);
  }
}

export async function verifyBrokerIngestAlgebra(overrides?: Partial<BrokerIngestParsers>): Promise<BrokerIngestCheckReport> {
  const started = performance.now();
  const parsers: BrokerIngestParsers = { ...DEFAULT_PARSERS, ...overrides };
  const c: Counters = { cases: 0, conservation: 0, invariance: 0, zeroSilentDrop: 0 };
  const ce: string[] = [];
  await verifyCsvAndXlsxDialects(parsers, c, ce);
  await verifyConsolidatedIbkrAndIncome(parsers, c, ce);
  verifyTxfAlgebra(parsers, c, ce);
  await verifyZeroSilentDrops(parsers, c, ce);
  return { cases: c.cases, conservationChecks: c.conservation, invarianceChecks: c.invariance, zeroSilentDropChecks: c.zeroSilentDrop, counterexamples: ce, durationMs: performance.now() - started };
}

async function main(): Promise<number> {
  const report = await verifyBrokerIngestAlgebra();
  const selfTest = await verifyBrokerIngestAlgebra({
    parseCapitalCsv: (input, broker, filename, options) => {
      const res = parseCapitalCsv(input, broker, filename, options);
      const first = res.capitalLots[0];
      if (first) res.capitalLots[0] = { ...first, proceedsCents: first.proceedsCents + 1 };
      return res;
    },
  });
  if (selfTest.counterexamples.length === 0) {
    console.error("self-test failed: 1-cent conservation mutant was not detected");
    return 1;
  }
  if (report.counterexamples.length > 0) {
    for (const item of report.counterexamples) console.error(`COUNTEREXAMPLE: ${item}`);
    console.error(`broker-ingest-algebra formal check FAILED (${report.counterexamples.length} counterexample(s))`);
    return 1;
  }
  console.log(
    `broker-ingest-algebra formal check: ok (${report.cases} cases, ${report.conservationChecks} conservation, ${report.invarianceChecks} invariance, ${report.zeroSilentDropChecks} zero-silent-drop, ${Math.round(report.durationMs)}ms)`,
  );
  console.log("RESULT ok");
  return 0;
}

if (import.meta.main) process.exit(await main());
