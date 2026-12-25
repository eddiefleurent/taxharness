import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ParserLimitError, parseTxf } from "../../src/parsers/index.js";
import { createTxfIncomeAccumulator } from "../../src/parsers/txf-income.js";
import { MAX_TAX_FORM_RECORDS, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";

function centsToTxf(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `$${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function txfRecord(code: number, cents: number, options: { payer?: string; copy?: string; line?: string; type?: "D" | "S" } = {}): string {
  const fields = [
    `T${options.type ?? "D"}`,
    `N${code}`,
    `C${options.copy ?? "1"}`,
    `L${options.line ?? "1"}`,
    centsToTxf(cents),
    ...(options.payer ? [`P${options.payer}`] : []),
    "^",
  ];
  return fields.join("\n");
}

function txfDocument(records: readonly string[], exporter = "Test Brokerage"): string {
  return ["V042", `A${exporter}`, "D01/15/2026", "^", ...records, ""].join("\n");
}

function computeFederalTax(parsed: ReturnType<typeof parseTxf>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
    form1099Ints: parsed.form1099Ints,
    form1099Divs: parsed.form1099Divs,
  });
  return calculateReturnWithState(input);
}

describe("TXF secondary income box reconciliation by copy and line", () => {
  it("merges 1099-DIV secondary boxes with omitted P, same-payer P, and reordered records", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 0, max: 50 }),
        fc.constantFrom("omitted", "samePayer", "samePayerMixedCase"),
        fc.boolean(),
        (ordinaryCents, qualPct, distCents, unrecapPct, collPct, secondaryPayerMode, secondaryFirst) => {
          const qualifiedCents = Math.floor((ordinaryCents * qualPct) / 100);
          const unrecapCents = Math.floor((distCents * unrecapPct) / 100);
          const collectiblesCents = Math.floor(((distCents - unrecapCents) * collPct) / 100);
          const primaryPayer = "Vanguard Equity Fund";
          const secondaryPayer =
            secondaryPayerMode === "samePayer"
              ? primaryPayer
              : secondaryPayerMode === "samePayerMixedCase"
                ? `  ${primaryPayer.toUpperCase()}  `
                : undefined;

          const primaryRecords = [
            txfRecord(286, ordinaryCents, { payer: primaryPayer }),
            txfRecord(488, distCents, { payer: primaryPayer }),
          ];
          const secondaryRecords = [
            txfRecord(683, qualifiedCents, { payer: secondaryPayer }),
            txfRecord(645, unrecapCents, { payer: secondaryPayer }),
            txfRecord(644, collectiblesCents, { payer: secondaryPayer }),
          ];
          const ordered = secondaryFirst ? [...secondaryRecords, ...primaryRecords] : [...primaryRecords, ...secondaryRecords];
          const parsed = parseTxf(txfDocument(ordered, "Header Broker"));

          expect(parsed.warnings).toEqual([]);
          expect(parsed.form1099Divs).toHaveLength(1);
          expect(parsed.form1099Divs[0]?.payer.toLowerCase()).toBe(primaryPayer.toLowerCase());
          expect(parsed.form1099Divs[0]).toMatchObject({
            box1aOrdinaryDividendsCents: ordinaryCents,
            box1bQualifiedDividendsCents: qualifiedCents,
            box2aCapitalGainDistCents: distCents,
            box2bUnrecap1250GainCents: unrecapCents,
            box2dCollectiblesGainCents: collectiblesCents,
          });

          const baseline = parseTxf(
            txfDocument(
              [
                txfRecord(286, ordinaryCents, { payer: primaryPayer }),
                txfRecord(683, qualifiedCents, { payer: primaryPayer }),
                txfRecord(488, distCents, { payer: primaryPayer }),
                txfRecord(645, unrecapCents, { payer: primaryPayer }),
                txfRecord(644, collectiblesCents, { payer: primaryPayer }),
              ],
              "Header Broker",
            ),
          );
          const actualTax = computeFederalTax(parsed);
          const expectedTax = computeFederalTax(baseline);
          expect(actualTax.invariants).toEqual([]);
          expect(actualTax.federal.totalTaxCents).toBe(expectedTax.federal.totalTaxCents);
          expect(actualTax.federal.qualifiedDividendsCents).toBe(expectedTax.federal.qualifiedDividendsCents);
          expect(actualTax.federal.ordinaryDividendsCents).toBe(expectedTax.federal.ordinaryDividendsCents);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("reproduces exact tax preservation for $600 qualified dividends and Box 2b/2d gains", () => {
    const splitTxf = txfDocument(
      [
        txfRecord(286, 100_000, { payer: "Fidelity Contrafund" }),
        txfRecord(683, 60_000),
        txfRecord(488, 200_000, { payer: "Fidelity Contrafund" }),
        txfRecord(645, 100_000),
        txfRecord(644, 50_000),
      ],
      "Fidelity Export",
    );
    const parsed = parseTxf(splitTxf);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.form1099Divs).toHaveLength(1);
    expect(parsed.form1099Divs[0]).toMatchObject({
      payer: "Fidelity Contrafund",
      box1aOrdinaryDividendsCents: 100_000,
      box1bQualifiedDividendsCents: 60_000,
      box2aCapitalGainDistCents: 200_000,
      box2bUnrecap1250GainCents: 100_000,
      box2dCollectiblesGainCents: 50_000,
    });

    const referenceInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
      form1099Divs: [
        {
          id: "ref-div",
          payer: "Fidelity Contrafund",
          box1aOrdinaryDividendsCents: 100_000,
          box1bQualifiedDividendsCents: 60_000,
          box2aCapitalGainDistCents: 200_000,
          box2bUnrecap1250GainCents: 100_000,
          box2dCollectiblesGainCents: 50_000,
        },
      ],
    });
    const actual = computeFederalTax(parsed);
    const expected = calculateReturnWithState(referenceInput);
    expect(actual.invariants).toEqual([]);
    expect(actual.federal.totalTaxCents).toBe(expected.federal.totalTaxCents);
    expect(actual.federal.qualifiedDividendsCents).toBe(60_000);
  });

  it("merges 1099-INT secondary boxes across omitted P, same-payer P, and reordered records", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 300_000 }),
        fc.integer({ min: 100, max: 100_000 }),
        fc.integer({ min: 100, max: 50_000 }),
        fc.constantFrom("omitted", "samePayer", "samePayerMixedCase"),
        fc.boolean(),
        (interestCents, treasuryCents, withheldCents, secondaryPayerMode, secondaryFirst) => {
          const primaryPayer = "Ally High Yield";
          const secondaryPayer =
            secondaryPayerMode === "samePayer"
              ? primaryPayer
              : secondaryPayerMode === "samePayerMixedCase"
                ? `  ${primaryPayer.toUpperCase()}  `
                : undefined;
          const primary = [txfRecord(287, interestCents, { payer: primaryPayer })];
          const secondary = [
            txfRecord(288, treasuryCents, { payer: secondaryPayer }),
            txfRecord(616, -withheldCents, { payer: secondaryPayer }),
          ];
          const ordered = secondaryFirst ? [...secondary, ...primary] : [...primary, ...secondary];
          const parsed = parseTxf(txfDocument(ordered, "Header Bank"));

          expect(parsed.warnings).toEqual([]);
          expect(parsed.form1099Ints).toHaveLength(1);
          expect(parsed.form1099Ints[0]?.payer.toLowerCase()).toBe(primaryPayer.toLowerCase());
          expect(parsed.form1099Ints[0]).toMatchObject({
            box1InterestCents: interestCents,
            box3UsTreasuryInterestCents: treasuryCents,
            box4FedWithheldCents: withheldCents,
          });

          const baseline = parseTxf(
            txfDocument(
              [
                txfRecord(287, interestCents, { payer: primaryPayer }),
                txfRecord(288, treasuryCents, { payer: primaryPayer }),
                txfRecord(616, -withheldCents, { payer: primaryPayer }),
              ],
              "Header Bank",
            ),
          );
          const actualTax = computeFederalTax(parsed);
          const expectedTax = computeFederalTax(baseline);
          expect(actualTax.invariants).toEqual([]);
          expect(actualTax.federal.totalTaxCents).toBe(expectedTax.federal.totalTaxCents);
          expect(actualTax.federal.taxableInterestCents).toBe(expectedTax.federal.taxableInterestCents);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("keeps distinct multi-payer primary forms under C1/L1 separate including omitted-P primary", () => {
    const txf = txfDocument(
      [
        txfRecord(286, 40_000),
        txfRecord(286, 70_000, { payer: "Second Fund" }),
        txfRecord(287, 15_000),
        txfRecord(287, 25_000, { payer: "Second Bank" }),
      ],
      "Header Broker",
    );
    const parsed = parseTxf(txf);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.form1099Divs).toHaveLength(2);
    expect(parsed.form1099Divs.map((f) => [f.payer, f.box1aOrdinaryDividendsCents])).toEqual([
      ["Header Broker", 40_000],
      ["Second Fund", 70_000],
    ]);
    expect(parsed.form1099Ints).toHaveLength(2);
    expect(parsed.form1099Ints.map((f) => [f.payer, f.box1InterestCents])).toEqual([
      ["Header Broker", 15_000],
      ["Second Bank", 25_000],
    ]);
  });

  it("reconciles separate (copy, line) groups independently and does not cross-merge lines", () => {
    const cleanMultiLine = txfDocument(
      [
        txfRecord(286, 50_000, { payer: "Fund A", copy: "1", line: "1" }),
        txfRecord(683, 20_000, { copy: "1", line: "1" }),
        txfRecord(286, 80_000, { payer: "Fund B", copy: "1", line: "2" }),
        txfRecord(683, 35_000, { copy: "1", line: "2" }),
      ],
      "Header Broker",
    );
    const parsedClean = parseTxf(cleanMultiLine);
    expect(parsedClean.warnings).toEqual([]);
    expect(parsedClean.form1099Divs).toHaveLength(2);
    expect(parsedClean.form1099Divs.map((f) => [f.payer, f.box1aOrdinaryDividendsCents, f.box1bQualifiedDividendsCents])).toEqual([
      ["Fund A", 50_000, 20_000],
      ["Fund B", 80_000, 35_000],
    ]);

    const crossLine = txfDocument(
      [txfRecord(286, 50_000, { payer: "Fund A", copy: "1", line: "1" }), txfRecord(683, 20_000, { copy: "1", line: "2" })],
      "Header Broker",
    );
    const parsedCross = parseTxf(crossLine);
    expect(parsedCross.form1099Divs).toHaveLength(2);
    expect(parsedCross.warnings).toHaveLength(1);
    expect(parsedCross.warnings[0]).toContain("1099-DIV C1/L2");
    expect(parsedCross.warnings[0]).toContain("no matching primary form");
  });

  it("emits review warnings and leaves secondary boxes unmerged when multiple primaries match", () => {
    const ambiguousDiv = txfDocument(
      [txfRecord(286, 50_000, { payer: "Fund A" }), txfRecord(286, 75_000, { payer: "Fund B" }), txfRecord(683, 25_000)],
      "Header Broker",
    );
    const parsedDiv = parseTxf(ambiguousDiv);
    expect(parsedDiv.form1099Divs).toHaveLength(3);
    expect(parsedDiv.warnings).toHaveLength(1);
    expect(parsedDiv.warnings[0]).toContain("multiple primary forms");

    const ambiguousInt = txfDocument(
      [txfRecord(287, 30_000, { payer: "Bank A" }), txfRecord(287, 45_000, { payer: "Bank B" }), txfRecord(288, 10_000)],
      "Header Broker",
    );
    const parsedInt = parseTxf(ambiguousInt);
    expect(parsedInt.form1099Ints).toHaveLength(3);
    expect(parsedInt.warnings).toHaveLength(1);
    expect(parsedInt.warnings[0]).toContain("multiple primary forms");
  });

  it("emits review warnings for standalone orphan secondary boxes and mismatched DIV primary boxes", () => {
    const orphanQual = parseTxf(txfDocument([txfRecord(683, 12_000)]));
    expect(orphanQual.form1099Divs).toHaveLength(1);
    expect(orphanQual.warnings).toHaveLength(1);
    expect(orphanQual.warnings[0]).toContain("no matching primary form");

    const orphan2bWithOnlyOrdinary = parseTxf(txfDocument([txfRecord(286, 50_000, { payer: "Fund A" }), txfRecord(645, 10_000)]));
    expect(orphan2bWithOnlyOrdinary.form1099Divs).toHaveLength(2);
    expect(orphan2bWithOnlyOrdinary.warnings).toHaveLength(1);
    expect(orphan2bWithOnlyOrdinary.warnings[0]).toContain("unrecap1250");
    expect(orphan2bWithOnlyOrdinary.warnings[0]).toContain("no matching primary form");

    const orphanQualWithOnlyDist = parseTxf(txfDocument([txfRecord(488, 50_000, { payer: "Fund A" }), txfRecord(683, 10_000)]));
    expect(orphanQualWithOnlyDist.form1099Divs).toHaveLength(2);
    expect(orphanQualWithOnlyDist.warnings).toHaveLength(1);
    expect(orphanQualWithOnlyDist.warnings[0]).toContain("qualified");
    expect(orphanQualWithOnlyDist.warnings[0]).toContain("no matching primary form");

    const orphanTreasury = parseTxf(txfDocument([txfRecord(288, 8_000)]));
    expect(orphanTreasury.form1099Ints).toHaveLength(1);
    expect(orphanTreasury.warnings).toHaveLength(1);
    expect(orphanTreasury.warnings[0]).toContain("no matching primary form");
  });

  it("matches qualified to ordinary and Box 2b/2d to distribution when split across distinct primary buckets", () => {
    const qualifiedTxf = txfDocument(
      [txfRecord(286, 80_000, { payer: "Ordinary Fund" }), txfRecord(488, 60_000, { payer: "CapGain Fund" }), txfRecord(683, 30_000)],
      "Header Broker",
    );
    const parsedQualified = parseTxf(qualifiedTxf);
    expect(parsedQualified.warnings).toEqual([]);
    expect(parsedQualified.form1099Divs).toHaveLength(2);
    expect(parsedQualified.form1099Divs[0]).toMatchObject({
      payer: "Ordinary Fund",
      box1aOrdinaryDividendsCents: 80_000,
      box1bQualifiedDividendsCents: 30_000,
    });
    expect(parsedQualified.form1099Divs[1]).toMatchObject({
      payer: "CapGain Fund",
      box2aCapitalGainDistCents: 60_000,
      box2bUnrecap1250GainCents: undefined,
      box2dCollectiblesGainCents: undefined,
    });

    const gainsTxf = txfDocument(
      [
        txfRecord(286, 80_000, { payer: "Ordinary Fund" }),
        txfRecord(488, 60_000, { payer: "CapGain Fund" }),
        txfRecord(645, 15_000),
        txfRecord(644, 10_000),
      ],
      "Header Broker",
    );
    const parsedGains = parseTxf(gainsTxf);
    expect(parsedGains.warnings).toEqual([]);
    expect(parsedGains.form1099Divs).toHaveLength(2);
    expect(parsedGains.form1099Divs[0]).toMatchObject({
      payer: "Ordinary Fund",
      box1aOrdinaryDividendsCents: 80_000,
      box1bQualifiedDividendsCents: 0,
    });
    expect(parsedGains.form1099Divs[1]).toMatchObject({
      payer: "CapGain Fund",
      box2aCapitalGainDistCents: 60_000,
      box2bUnrecap1250GainCents: 15_000,
      box2dCollectiblesGainCents: 10_000,
    });
  });

  it("merges omitted-P Box 8 N289 into N287, keeps explicit-payer N289 distinct, and allows standalone explicit-payer secondary boxes", () => {
    const withOmittedExempt = parseTxf(
      txfDocument([txfRecord(287, 40_000, { payer: "Ally Bank" }), txfRecord(289, 15_000), txfRecord(288, 5_000)], "Header Bank"),
    );
    expect(withOmittedExempt.warnings).toEqual([]);
    expect(withOmittedExempt.form1099Ints).toHaveLength(1);
    expect(withOmittedExempt.form1099Ints[0]).toMatchObject({
      payer: "Ally Bank",
      box1InterestCents: 40_000,
      box3UsTreasuryInterestCents: 5_000,
      box8TaxExemptInterestCents: 15_000,
    });

    const distinctExemptPayer = parseTxf(
      txfDocument([txfRecord(287, 40_000, { payer: "Ally Bank" }), txfRecord(289, 25_000, { payer: "Muni Bond Fund" })], "Header Bank"),
    );
    expect(distinctExemptPayer.warnings).toEqual([]);
    expect(distinctExemptPayer.form1099Ints).toHaveLength(2);

    const standaloneExplicit = parseTxf(
      txfDocument(
        [
          txfRecord(641, -850, { payer: "Foreign Bank" }),
          txfRecord(290, 4_000, { payer: "Foreign Bank" }),
          txfRecord(647, 12_000, { payer: "Global Fund" }),
        ],
        "Header Bank",
      ),
    );
    expect(standaloneExplicit.warnings).toEqual([]);
    expect(standaloneExplicit.form1099Ints).toMatchObject([
      { payer: "Foreign Bank", box1InterestCents: 0, box6ForeignTaxPaidCents: 850, box9PrivateActivityBondInterestCents: 4_000 },
    ]);
    expect(standaloneExplicit.form1099Divs).toMatchObject([
      { payer: "Global Fund", box1aOrdinaryDividendsCents: 0, box3NondividendDistributionsCents: 12_000 },
    ]);
  });

  it("enforces MAX_TXF_TOTALS before reconciliation even for secondary-only buckets", () => {
    const maxTotals = 2 * MAX_TAX_FORM_RECORDS;
    const records = [
      txfRecord(286, 100_000, { payer: "Primary Fund" }),
      ...Array.from({ length: maxTotals }, (_, i) => txfRecord(683, 100, { payer: `Memo ${i}` })),
    ];
    expect(() => parseTxf(txfDocument(records))).toThrow(ParserLimitError);
  });

  it("keeps distinct explicitly named 1099-INT and 1099-DIV payers separate on the same copy and line", () => {
    const payerName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{1,18}[A-Za-z0-9]$/);
    fc.assert(
      fc.property(
        payerName,
        payerName,
        fc.integer({ min: 1_000, max: 300_000 }),
        fc.integer({ min: 1_000, max: 300_000 }),
        fc.boolean(),
        (rawPayerA, rawPayerB, primaryCents, secondaryCents, secondaryFirst) => {
          fc.pre(rawPayerA.trim().toLowerCase() !== rawPayerB.trim().toLowerCase());
          const payerA = rawPayerA.trim();
          const payerB = rawPayerB.trim();

          const intRecords = [txfRecord(287, primaryCents, { payer: payerA }), txfRecord(288, secondaryCents, { payer: payerB })];
          const parsedInt = parseTxf(txfDocument(secondaryFirst ? [...intRecords].reverse() : intRecords, "Header Bank"));
          expect(parsedInt.warnings).toEqual([]);
          expect(parsedInt.form1099Ints).toHaveLength(2);
          const intA = parsedInt.form1099Ints.find((f) => f.payer === payerA);
          const intB = parsedInt.form1099Ints.find((f) => f.payer === payerB);
          expect(intA).toMatchObject({ payer: payerA, box1InterestCents: primaryCents, box3UsTreasuryInterestCents: 0 });
          expect(intB).toMatchObject({ payer: payerB, box1InterestCents: 0, box3UsTreasuryInterestCents: secondaryCents });
          const expectedIntTax = calculateReturnWithState(
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus: "single",
              state: "none",
              w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
              form1099Ints: [
                { id: "ref-a", payer: payerA, box1InterestCents: primaryCents },
                { id: "ref-b", payer: payerB, box1InterestCents: 0, box3UsTreasuryInterestCents: secondaryCents },
              ],
            }),
          );
          const actualIntTax = computeFederalTax(parsedInt);
          expect(actualIntTax.invariants).toEqual([]);
          expect(actualIntTax.federal.totalTaxCents).toBe(expectedIntTax.federal.totalTaxCents);

          const divRecords = [txfRecord(286, primaryCents, { payer: payerA }), txfRecord(683, secondaryCents, { payer: payerB })];
          const parsedDiv = parseTxf(txfDocument(secondaryFirst ? [...divRecords].reverse() : divRecords, "Header Broker"));
          expect(parsedDiv.warnings).toEqual([]);
          expect(parsedDiv.form1099Divs).toHaveLength(2);
          const divA = parsedDiv.form1099Divs.find((f) => f.payer === payerA);
          const divB = parsedDiv.form1099Divs.find((f) => f.payer === payerB);
          expect(divA).toMatchObject({ payer: payerA, box1aOrdinaryDividendsCents: primaryCents, box1bQualifiedDividendsCents: 0 });
          expect(divB).toMatchObject({ payer: payerB, box1aOrdinaryDividendsCents: 0, box1bQualifiedDividendsCents: secondaryCents });
          const expectedDivTax = calculateReturnWithState(
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus: "single",
              state: "none",
              w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
              form1099Divs: [
                { id: "ref-a", payer: payerA, box1aOrdinaryDividendsCents: primaryCents },
                { id: "ref-b", payer: payerB, box1aOrdinaryDividendsCents: 0, box1bQualifiedDividendsCents: secondaryCents },
              ],
            }),
          );
          const actualDivTax = computeFederalTax(parsedDiv);
          expect(actualDivTax.invariants.map((inv) => inv.code)).toEqual(expectedDivTax.invariants.map((inv) => inv.code));
          expect(actualDivTax.federal.totalTaxCents).toBe(expectedDivTax.federal.totalTaxCents);
          expect(actualDivTax.federal.qualifiedDividendsCents).toBe(expectedDivTax.federal.qualifiedDividendsCents);
        },
      ),
      { numRuns: 40 },
    );

    const intExample = parseTxf(
      txfDocument([txfRecord(287, 12_000, { payer: "Ally Bank" }), txfRecord(288, 35_000, { payer: "TreasuryDirect" })], "Header Bank"),
    );
    expect(intExample.warnings).toEqual([]);
    expect(intExample.form1099Ints).toHaveLength(2);
    expect(intExample.form1099Ints.map((f) => [f.payer, f.box1InterestCents, f.box3UsTreasuryInterestCents])).toEqual([
      ["Ally Bank", 12_000, 0],
      ["TreasuryDirect", 0, 35_000],
    ]);

    const divExample = parseTxf(
      txfDocument([txfRecord(286, 100_000, { payer: "Fund A" }), txfRecord(683, 50_000, { payer: "Fund B" })], "Header Broker"),
    );
    expect(divExample.warnings).toEqual([]);
    expect(divExample.form1099Divs).toHaveLength(2);
    expect(divExample.form1099Divs.map((f) => [f.payer, f.box1aOrdinaryDividendsCents, f.box1bQualifiedDividendsCents])).toEqual([
      ["Fund A", 100_000, 0],
      ["Fund B", 0, 50_000],
    ]);
  });

  it("rejects out-of-range and non-safe cent amounts via sumSafeCents in addBox and bucket merges", () => {
    for (const invalidCents of [Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const accumulator = createTxfIncomeAccumulator();
      expect(() =>
        accumulator.addBox({
          box: "interest",
          copy: "1",
          line: "1",
          row: 1,
          account: "",
          payer: "Test Bank",
          hasExplicitPayer: true,
          cents: invalidCents,
        }),
      ).toThrow(RangeError);
    }

    const halfOver = 5_000_000_000_000_000;
    expect(() =>
      parseTxf(txfDocument([txfRecord(287, halfOver, { payer: "Test Bank" }), txfRecord(287, halfOver, { payer: "Test Bank" })])),
    ).toThrow("Cents total exceeds the safe integer range");

    expect(() =>
      parseTxf(
        txfDocument([
          txfRecord(287, 100, { payer: "Test Bank" }),
          txfRecord(288, halfOver, { payer: "Test Bank" }),
          txfRecord(288, halfOver),
        ]),
      ),
    ).toThrow(RangeError);

    expect(() =>
      parseTxf(
        txfDocument([
          txfRecord(286, 100, { payer: "Test Fund" }),
          txfRecord(683, halfOver, { payer: "Test Fund" }),
          txfRecord(683, halfOver),
        ]),
      ),
    ).toThrow(RangeError);
  });
});
