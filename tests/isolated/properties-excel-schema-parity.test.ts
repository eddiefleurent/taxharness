import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { cellText, IncomeIdentityCollector, parseExcel1099 } from "../../src/parsers/excel.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";

const centsArb = fc.integer({ min: 0, max: 500_000 });
const nonzeroCentsArb = fc.integer({ min: 1, max: 500_000 });

describe("Excel 1099 schema-parity boxes, payer fallback, unrecognized rows, and lossless cellText", () => {
  it("prefers explicit options.broker over detected Payer and falls back to Brokerage when multiple payers appear", async () => {
    const singlePayerSheet: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Payer", "Detected Payer LLC"],
          ["Ordinary Dividends", 100],
        ],
      },
    ];
    const overridden = await parseExcel1099(makeXlsx(singlePayerSheet), { broker: "Explicit Broker" });
    expect(overridden.form1099Divs[0]?.payer).toBe("Explicit Broker");
    const multiPayerSheet: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Payer", "Payer One"],
          ["Payer", "Payer Two"],
          ["Ordinary Dividends", 100],
        ],
      },
    ];
    const fallback = await parseExcel1099(makeXlsx(multiPayerSheet));
    expect(fallback.form1099Divs[0]?.payer).toBe("Brokerage");
    const collector = new IncomeIdentityCollector();
    collector.observeRow(["Payer", "Solo Payer"]);
    expect(collector.resolvePayer()).toBe("Solo Payer");
    expect(collector.resolve()).toBeUndefined();
  });
  it("warns on unrecognized non-zero box-less monetary rows, increments block.unsupported, and ignores metadata/summary rows", async () => {
    const sheets: FixtureSheet[] = [
      {
        name: "1099-DIV",
        rows: [
          ["Payer", "Acme Brokerage"],
          ["Account Number", "88776655"],
          ["Tax Year", 2025],
          ["Ordinary Dividends", 500],
          ["Custom Brokerage Fee", 25.5],
          ["Zero Custom Fee", 0],
          ["Box 2c Section 1202 gain", 10],
          ["Total", 535.5],
        ],
      },
      {
        name: "1099-INT",
        rows: [
          ["Payer", "Acme Bank"],
          ["Account Number", "55667788"],
          ["Tax Year", 2025],
          ["Interest Income", 200],
          ["Mystery Rebate Adjustment", 12.75],
          ["Box 5 Investment expenses", 5],
          ["Subtotal", 217.75],
        ],
      },
    ];
    for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
      const identities = new WeakMap<object, IncomeIdentity>();
      const result = await parseExcel1099(bytes, { incomeIdentities: identities });
      expect(result.form1099Divs).toHaveLength(1);
      expect(result.form1099Ints).toHaveLength(1);
      expect(result.form1099Divs[0]?.payer).toBe("Acme Brokerage");
      expect(result.form1099Ints[0]?.payer).toBe("Acme Bank");
      expect(result.warnings).toEqual([
        "Sheet 1 row 5: unrecognized 1099-DIV box requires review",
        "Sheet 1 row 7: unsupported 1099-DIV box requires review",
        "Sheet 2 row 5: unrecognized 1099-INT box requires review",
        "Sheet 2 row 6: unsupported 1099-INT box requires review",
      ]);
      const divRecord = result.form1099Divs[0];
      const intRecord = result.form1099Ints[0];
      expect(divRecord ? identities.has(divRecord) : true).toBe(false);
      expect(intRecord ? identities.has(intRecord) : true).toBe(false);
    }
  });
  it("Property: all seven newly mapped boxes round-trip exact cents across .xlsx and .xls", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          box1a: centsArb,
          box2b: centsArb,
          box2d: centsArb,
          box3: centsArb,
          box16: centsArb,
          box1: centsArb,
          box6: centsArb,
          box9: centsArb,
          box17: centsArb,
          useXls: fc.boolean(),
        }),
        async (g) => {
          const sheets: FixtureSheet[] = [
            {
              name: "1099-DIV",
              rows: [
                ["Payer", "Prop Payer"],
                ["1a", g.box1a / 100],
                ["2b", g.box2b / 100],
                ["2d", g.box2d / 100],
                ["3", g.box3 / 100],
                ["16", g.box16 / 100],
              ],
            },
            {
              name: "1099-INT",
              rows: [
                ["Payer", "Prop Payer"],
                ["1", g.box1 / 100],
                ["6", g.box6 / 100],
                ["9", g.box9 / 100],
                ["17", g.box17 / 100],
              ],
            },
          ];
          const bytes = g.useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes);
          expect(result.warnings).toEqual([]);
          const div = result.form1099Divs[0];
          expect(div?.payer).toBe("Prop Payer");
          expect(div?.box1aOrdinaryDividendsCents).toBe(g.box1a);
          expect(div?.box2bUnrecap1250GainCents).toBe(g.box2b);
          expect(div?.box2dCollectiblesGainCents).toBe(g.box2d);
          expect(div?.box3NondividendDistributionsCents).toBe(g.box3);
          expect(div?.box16StateWithholdingCents).toBe(g.box16);
          const intForm = result.form1099Ints[0];
          expect(intForm?.payer).toBe("Prop Payer");
          expect(intForm?.box1InterestCents).toBe(g.box1);
          expect(intForm?.box6ForeignTaxPaidCents).toBe(g.box6);
          expect(intForm?.box9PrivateActivityBondInterestCents).toBe(g.box9);
          expect(intForm?.box17StateWithholdingCents).toBe(g.box17);
        },
      ),
      { numRuns: 30 },
    );
  });
  it("Property: unrecognized non-zero monetary rows always emit a review warning in 1099-DIV and 1099-INT sections", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          form: fc.constantFrom("div" as const, "int" as const),
          baseCents: centsArb,
          extraCents: nonzeroCentsArb,
          label: fc.constantFrom("Advisory Fee", "Foreign Rebate", "Other Distribution", "Custom Adjustment"),
          useXls: fc.boolean(),
        }),
        async (g) => {
          const sheets: FixtureSheet[] = [
            {
              name: g.form === "div" ? "1099-DIV" : "1099-INT",
              rows: [
                ["Tax Year", 2025],
                [g.form === "div" ? "Ordinary Dividends" : "Interest Income", g.baseCents / 100],
                [g.label, g.extraCents / 100],
                ["Total", (g.baseCents + g.extraCents) / 100],
              ],
            },
          ];
          const bytes = g.useXls ? makeXls(sheets) : makeXlsx(sheets);
          const result = await parseExcel1099(bytes);
          expect(result.warnings).toEqual([`Sheet 1 row 3: unrecognized 1099-${g.form.toUpperCase()} box requires review`]);
        },
      ),
      { numRuns: 30 },
    );
  });
  it("preserves exact eight-decimal fractional strings in cellText and 1099-DA quantities without truncation", async () => {
    expect(cellText({ kind: "number", value: 0.00000001, date: false }, false)).toBe("0.00000001");
    expect(cellText({ kind: "number", value: 0.00000045, date: false }, false)).toBe("0.00000045");
    expect(cellText({ kind: "number", value: 0.12345678, date: false }, false)).toBe("0.12345678");
    expect(cellText({ kind: "number", value: 1.00000001, date: false }, false)).toBe("1.00000001");
    expect(cellText({ kind: "number", value: 0.00000001, raw: "0.00000001", date: false }, false)).toBe("0.00000001");
    expect(cellText({ kind: "number", value: 0.12345678, raw: "0.12345678", date: false }, false)).toBe("0.12345678");
    expect(cellText({ kind: "number", value: 19.989999999999998, raw: "19.989999999999998", date: false }, false)).toBe("19.99");
    expect(cellText({ kind: "number", value: 1500.25, date: false }, false)).toBe("1500.25");
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999_999_999 }), (satoshis) => {
        const value = satoshis / 1e8;
        const formatted = cellText({ kind: "number", value, date: false }, false);
        expect(formatted).not.toMatch(/[eE]/);
        expect(Number(formatted)).toBe(value);
        const withRaw = cellText({ kind: "number", value, raw: formatted, date: false }, false);
        expect(withRaw).toBe(formatted);
      }),
      { numRuns: 100 },
    );
    const daSheets: FixtureSheet[] = [
      {
        name: "1099-DA",
        rows: [
          ["Asset", "Quantity", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["BTC", 0.00000001, "01/02/2025", "03/04/2025", 1, 0.5, "G"],
          ["ETH", 0.12345678, "01/02/2025", "03/04/2025", 300, 250, "G"],
        ],
      },
    ];
    for (const bytes of [makeXlsx(daSheets), makeXls(daSheets)]) {
      const result = await parseExcel1099(bytes, { broker: "Crypto Exchange" });
      expect(result.capitalLots).toHaveLength(2);
      expect(result.capitalLots[0]?.quantity).toBe(0.00000001);
      expect(result.capitalLots[1]?.quantity).toBe(0.12345678);
    }
  });
  it("Property: multi-payer sheets preserve per-block payers and identities across .xlsx and .xls and honor options.broker", async () => {
    const payerArb = fc.constantFrom(
      { name: "Fidelity Investments, Inc.", identity: "fidelity investments inc" },
      { name: "Charles Schwab & Co.", identity: "charles schwab & co" },
      { name: "  Vanguard Brokerage ", identity: "vanguard brokerage" },
      { name: "Apex Clearing as agent for Ally Bank", identity: "ally bank" },
    );
    const payerPairArb = fc.tuple(payerArb, payerArb).filter(([a, b]) => a !== b);
    const acctPairArb = fc
      .tuple(fc.integer({ min: 10000000, max: 49999999 }), fc.integer({ min: 50000000, max: 99999999 }))
      .map(([a, b]) => [String(a), String(b)] as const);
    await fc.assert(
      fc.asyncProperty(
        payerPairArb,
        acctPairArb,
        nonzeroCentsArb,
        nonzeroCentsArb,
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.constantFrom("Override Broker", "Custom Custodian"), { nil: undefined }),
        async ([payerA, payerB], [acctA, acctB], divCents, intCents, trailingMeta, useXls, explicitBroker) => {
          const divRows = trailingMeta
            ? [["1099-DIV"], ["Ordinary Dividends", divCents / 100], ["Payer", payerA.name], ["Account Number", acctA]]
            : [["1099-DIV"], ["Payer", payerA.name], ["Account Number", acctA], ["Ordinary Dividends", divCents / 100]];
          const intRows = trailingMeta
            ? [["1099-INT"], ["Interest Income", intCents / 100], ["Payer", payerB.name], ["Account Number", acctB]]
            : [["1099-INT"], ["Payer", payerB.name], ["Account Number", acctB], ["Interest Income", intCents / 100]];
          const sheets: FixtureSheet[] = [{ name: "Consolidated", rows: [...divRows, ...intRows] }];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const identities = new WeakMap<object, IncomeIdentity>();
          const result = await parseExcel1099(bytes, {
            incomeIdentities: identities,
            ...(explicitBroker ? { broker: explicitBroker } : {}),
          });
          expect(result.warnings).toEqual([]);
          expect(result.form1099Divs).toHaveLength(1);
          expect(result.form1099Ints).toHaveLength(1);
          const div = result.form1099Divs[0];
          const intForm = result.form1099Ints[0];
          expect(div?.payer).toBe(explicitBroker ?? payerA.name.trim());
          expect(intForm?.payer).toBe(explicitBroker ?? payerB.name.trim());
          expect(div ? identities.get(div) : undefined).toEqual({ account: acctA, payer: payerA.identity, taxYear: undefined });
          expect(intForm ? identities.get(intForm) : undefined).toEqual({ account: acctB, payer: payerB.identity, taxYear: undefined });
        },
      ),
      { numRuns: 30 },
    );
  });
  it("Property: single-payer multi-account sheets inherit shared sheet-top payer for every account block across .xlsx and .xls", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("Fidelity Investments", "Vanguard Brokerage", "Charles Schwab"),
        fc.integer({ min: 10000000, max: 49999999 }),
        fc.integer({ min: 50000000, max: 99999999 }),
        nonzeroCentsArb,
        nonzeroCentsArb,
        fc.boolean(),
        async (sharedPayer, acctNumA, acctNumB, centsA, centsB, useXls) => {
          const acctA = String(acctNumA);
          const acctB = String(acctNumB);
          const sheets: FixtureSheet[] = [
            {
              name: "Tax Summary",
              rows: [
                ["Payer", sharedPayer],
                ["1099-DIV"],
                ["Account Number", acctA],
                ["Ordinary Dividends", centsA / 100],
                ["1099-DIV"],
                ["Account Number", acctB],
                ["Ordinary Dividends", centsB / 100],
              ],
            },
          ];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const identities = new WeakMap<object, IncomeIdentity>();
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.warnings).toEqual([]);
          expect(result.form1099Divs).toHaveLength(2);
          const [first, second] = result.form1099Divs;
          expect(first?.payer).toBe(sharedPayer);
          expect(second?.payer).toBe(sharedPayer);
          expect(first ? identities.get(first) : undefined).toEqual({
            account: acctA,
            payer: sharedPayer.toLowerCase(),
            taxYear: undefined,
          });
          expect(second ? identities.get(second) : undefined).toEqual({
            account: acctB,
            payer: sharedPayer.toLowerCase(),
            taxYear: undefined,
          });
        },
      ),
      { numRuns: 24 },
    );
  });
  it("Property: in-block conflicts and unsupported rows suppress identity only on the affected block while sibling blocks keep theirs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("payerConflict" as const, "accountConflict" as const, "unsupportedRow" as const),
        nonzeroCentsArb,
        nonzeroCentsArb,
        fc.boolean(),
        async (faultKind, centsA, centsB, useXls) => {
          const faultRows =
            faultKind === "payerConflict"
              ? [
                  ["1099-DIV"],
                  ["Payer", "Conflict Alpha"],
                  ["Payer", "Conflict Beta"],
                  ["Account Number", "11111111"],
                  ["Ordinary Dividends", centsA / 100],
                ]
              : faultKind === "accountConflict"
                ? [
                    ["1099-DIV"],
                    ["Payer", "Conflict Alpha"],
                    ["Account Number", "11111111"],
                    ["Account Number", "33333333"],
                    ["Ordinary Dividends", centsA / 100],
                  ]
                : [
                    ["1099-DIV"],
                    ["Payer", "Conflict Alpha"],
                    ["Account Number", "11111111"],
                    ["Ordinary Dividends", centsA / 100],
                    ["Advisory Fee", 15.25],
                  ];
          const cleanRows = [
            ["1099-DIV"],
            ["Payer", "Clean Custodian"],
            ["Account Number", "22222222"],
            ["Ordinary Dividends", centsB / 100],
          ];
          const sheets: FixtureSheet[] = [{ name: "Mixed", rows: [...faultRows, ...cleanRows] }];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const identities = new WeakMap<object, IncomeIdentity>();
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.form1099Divs).toHaveLength(2);
          const [affected, sibling] = result.form1099Divs;
          expect(affected?.payer).toBe(faultKind === "payerConflict" ? "Brokerage" : "Conflict Alpha");
          expect(affected ? identities.has(affected) : true).toBe(false);
          expect(sibling?.payer).toBe("Clean Custodian");
          expect(sibling ? identities.get(sibling) : undefined).toEqual({
            account: "22222222",
            payer: "clean custodian",
            taxYear: undefined,
          });
        },
      ),
      { numRuns: 24 },
    );
  });
  it("Property: cover-sheet payer completes identities, a cover-sheet account is not shared across payers, and lot-section metadata does not leak into later income blocks", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("coverPayer" as const, "coverAccount" as const),
        nonzeroCentsArb,
        nonzeroCentsArb,
        fc.boolean(),
        async (coverKind, centsA, centsB, useXls) => {
          const coverSheet: FixtureSheet =
            coverKind === "coverPayer"
              ? { name: "Cover", rows: [["Payer", "Shared Custodian"]] }
              : { name: "Cover", rows: [["Account Number", "77778888"]] };
          const incomeSheet: FixtureSheet = {
            name: "Activity",
            rows: [
              ["1099-B"],
              ["Payer", "Unrelated Lot Broker"],
              ["Account Number", "99990000"],
              ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
              ["AAPL", "2024-01-02", "2025-01-03", 200, 100, "D"],
              ["1099-DIV"],
              ...(coverKind === "coverPayer" ? [["Account Number", "11112222"]] : [["Payer", "Block One Bank"]]),
              ["Ordinary Dividends", centsA / 100],
              ["1099-INT"],
              ...(coverKind === "coverPayer" ? [["Account Number", "33334444"]] : [["Payer", "Block Two Bank"]]),
              ["Interest Income", centsB / 100],
            ],
          };
          const sheets =
            coverKind === "coverPayer"
              ? [coverSheet, { ...incomeSheet, rows: incomeSheet.rows.filter((r) => r[0] !== "Payer" || r[1] !== "Unrelated Lot Broker") }]
              : [coverSheet, { ...incomeSheet, rows: incomeSheet.rows.filter((r) => r[0] !== "Account Number" || r[1] !== "99990000") }];
          const bytes = useXls ? makeXls(sheets) : makeXlsx(sheets);
          const identities = new WeakMap<object, IncomeIdentity>();
          const result = await parseExcel1099(bytes, { incomeIdentities: identities });
          expect(result.capitalLots).toHaveLength(1);
          expect(result.form1099Divs).toHaveLength(1);
          expect(result.form1099Ints).toHaveLength(1);
          const div = result.form1099Divs[0];
          const intForm = result.form1099Ints[0];
          if (coverKind === "coverPayer") {
            expect(div?.payer).toBe("Shared Custodian");
            expect(intForm?.payer).toBe("Shared Custodian");
            expect(div ? identities.get(div) : undefined).toEqual({ account: "11112222", payer: "shared custodian", taxYear: undefined });
            expect(intForm ? identities.get(intForm) : undefined).toEqual({
              account: "33334444",
              payer: "shared custodian",
              taxYear: undefined,
            });
          } else {
            expect(div?.payer).toBe("Block One Bank");
            expect(intForm?.payer).toBe("Block Two Bank");
            expect(div ? identities.has(div) : true).toBe(false);
            expect(intForm ? identities.has(intForm) : true).toBe(false);
          }
        },
      ),
      { numRuns: 20 },
    );
  });
  it("Property: a lot-section account is never assigned to dividend blocks that name different payers", async () => {
    await fc.assert(
      fc.asyncProperty(nonzeroCentsArb, nonzeroCentsArb, fc.boolean(), async (centsA, centsB, useXls) => {
        const sheets: FixtureSheet[] = [
          {
            name: "Consolidated",
            rows: [
              ["1099-B"],
              ["Account Number", "99990000"],
              ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
              ["AAPL", "2024-01-02", "2025-01-03", 200, 100, "D"],
              ["1099-DIV"],
              ["Payer", "Block One Bank"],
              ["Ordinary Dividends", centsA / 100],
              ["1099-DIV"],
              ["Payer", "Block Two Bank"],
              ["Ordinary Dividends", centsB / 100],
            ],
          },
        ];
        const identities = new WeakMap<object, IncomeIdentity>();
        const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
        expect(result.form1099Divs.map((form) => form.payer)).toEqual(["Block One Bank", "Block Two Bank"]);
        expect(result.form1099Divs.map((form) => identities.has(form))).toEqual([false, false]);
      }),
      { numRuns: 12 },
    );
  });
  it("Property: an income section with no recognized box row does not pass its payer or account to the next section", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(["1099-DIV", "1099-INT"], ["1099-DIV", "1099-DIV"]),
        nonzeroCentsArb,
        fc.boolean(),
        async ([emptyTitle, nextTitle], cents, useXls) => {
          const sheets: FixtureSheet[] = [
            {
              name: "Consolidated",
              rows: [
                ["1099-B"],
                ["Payer", "Lot Broker"],
                ["Account Number", "99990000"],
                ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
                ["AAPL", "2024-01-02", "2025-01-03", 200, 100, "D"],
                [emptyTitle ?? ""],
                ["Payer", "Empty Section Bank"],
                ["Account Number", "11112222"],
                [nextTitle ?? ""],
                [nextTitle === "1099-INT" ? "Interest Income" : "Ordinary Dividends", cents / 100],
              ],
            },
          ];
          const identities = new WeakMap<object, IncomeIdentity>();
          const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
          const forms = [...result.form1099Divs, ...result.form1099Ints];
          expect(forms.map((form) => form.payer)).toEqual(["Brokerage"]);
          expect(forms.map((form) => identities.has(form))).toEqual([false]);
        },
      ),
      { numRuns: 12 },
    );
  });

  it("keeps a 1099-DIV tab-top payer and identity behind its first banner while isolating a later 1099-INT section", async () => {
    await fc.assert(
      fc.asyncProperty(nonzeroCentsArb, nonzeroCentsArb, fc.boolean(), async (divCents, intCents, useXls) => {
        const rows = [
          ["Payer", "Tab Custodian"],
          ["Account Number", "11112222"],
          ["1099-DIV"],
          ["Ordinary Dividends", divCents / 100],
          ["1099-INT"],
          ["Payer", "Later Bank"],
          ["Account Number", "33334444"],
          ["Interest Income", intCents / 100],
        ];
        const sheets: FixtureSheet[] = [{ name: "1099-DIV", rows }];
        const identities = new WeakMap<object, IncomeIdentity>();
        const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
        expect(result.form1099Divs.map((f) => f.payer)).toEqual(["Tab Custodian"]);
        expect(result.form1099Ints.map((f) => f.payer)).toEqual(["Later Bank"]);
        expect(result.form1099Divs.map((f) => identities.get(f))).toEqual([
          { account: "11112222", payer: "tab custodian", taxYear: undefined },
        ]);
        expect(result.form1099Ints.map((f) => identities.get(f))).toEqual([
          { account: "33334444", payer: "later bank", taxYear: undefined },
        ]);
      }),
      { numRuns: 12 },
    );
  });
  it("Property: first 1099-DIV section payer supersedes a conflicting pre-banner header payer", async () => {
    await fc.assert(
      fc.asyncProperty(nonzeroCentsArb, fc.boolean(), async (divCents, useXls) => {
        const rows = [
          ["Payer", "Fidelity Investments"],
          ["Account Number", "11112222"],
          ["1099-DIV"],
          ["Payer", "Fidelity Investments Inc."],
          ["Account Number", "33334444"],
          ["Ordinary Dividends", divCents / 100],
        ];
        const sheets: FixtureSheet[] = [{ name: "1099-DIV", rows }];
        const identities = new WeakMap<object, IncomeIdentity>();
        const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
        expect(result.form1099Divs.map((form) => form.payer)).toEqual(["Fidelity Investments Inc."]);
        expect(result.form1099Divs.map((form) => identities.get(form))).toEqual([
          { account: "33334444", payer: "fidelity investments inc", taxYear: undefined },
        ]);
      }),
      { numRuns: 12 },
    );
  });
  it("Property: first 1099-DIV payer does not inherit a different pre-banner payer's account", async () => {
    await fc.assert(
      fc.asyncProperty(nonzeroCentsArb, fc.boolean(), async (divCents, useXls) => {
        const rows = [
          ["Payer", "Alpha Corp"],
          ["Account Number", "11112222"],
          ["1099-DIV"],
          ["Payer", "Beta LLC"],
          ["Ordinary Dividends", divCents / 100],
        ];
        const sheets: FixtureSheet[] = [{ name: "1099-DIV", rows }];
        const identities = new WeakMap<object, IncomeIdentity>();
        const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
        expect(result.form1099Divs.map((form) => form.payer)).toEqual(["Beta LLC"]);
        expect(result.form1099Divs.map((form) => identities.get(form))).toEqual([undefined]);
      }),
      { numRuns: 12 },
    );
  });
  it("Property: standalone Long-Term heading keeps first dividend payer before a later 1099-INT section", async () => {
    await fc.assert(
      fc.asyncProperty(nonzeroCentsArb, nonzeroCentsArb, fc.boolean(), async (divCents, intCents, useXls) => {
        const rows = [
          ["Long-Term"],
          ["Payer", "Dividend Custodian"],
          ["Account Number", "11112222"],
          ["1099-DIV"],
          ["Ordinary Dividends", divCents / 100],
          ["1099-INT"],
          ["Payer", "Interest Bank"],
          ["Account Number", "33334444"],
          ["Interest Income", intCents / 100],
        ];
        const sheets: FixtureSheet[] = [{ name: "Consolidated", rows }];
        const identities = new WeakMap<object, IncomeIdentity>();
        const result = await parseExcel1099(useXls ? makeXls(sheets) : makeXlsx(sheets), { incomeIdentities: identities });
        expect(result.form1099Divs.map((form) => form.payer)).toEqual(["Dividend Custodian"]);
        expect(result.form1099Ints.map((form) => form.payer)).toEqual(["Interest Bank"]);
        expect(result.form1099Divs.map((form) => identities.get(form))).toEqual([
          { account: "11112222", payer: "dividend custodian", taxYear: undefined },
        ]);
        expect(result.form1099Ints.map((form) => identities.get(form))).toEqual([
          { account: "33334444", payer: "interest bank", taxYear: undefined },
        ]);
      }),
      { numRuns: 12 },
    );
  });
});
