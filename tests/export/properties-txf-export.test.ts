import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { verifyParserProfiles, verifyTxfEngineRoundTrip, verifyUploadConservation } from "../../formal/export/check-txf-export.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { effectiveWashSaleCents } from "../../src/tax/core/capital-adjustments.js";
import {
  type CapitalLot,
  type Form1099Div,
  type Form1099Int,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040LineLabels } from "../../src/tax/index.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { runAsyncProperty, runProperty, SeededRng } from "../helpers/property-harness.js";

const SSN = /\b\d{3}-\d{2}-\d{4}\b/;
const EIN = /\b\d{2}-\d{7}\b/;

function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

function intTotal(forms: readonly Form1099Int[], box: keyof Form1099Int): number {
  return total(forms.map((form) => Number(form[box] ?? 0)));
}

function divTotal(forms: readonly Form1099Div[], box: keyof Form1099Div): number {
  return total(forms.map((form) => Number(form[box] ?? 0)));
}

function lotKeys(lots: readonly CapitalLot[]): string[] {
  return lots.map((lot) => [lot.proceedsCents, lot.costBasisCents, effectiveWashSaleCents(lot)].join(":")).sort();
}

function isoDate(rng: SeededRng): string {
  const year = rng.pick([2023, 2024, 2025]);
  const month = String(rng.int(1, 12)).padStart(2, "0");
  const day = String(rng.int(1, 28)).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function generateReturn(rng: SeededRng): TaxReturnInputDraft {
  const ints = Array.from({ length: rng.int(1, 4) }, (_, index) => ({
    id: `int-${index}`,
    payer: rng.pick(["Bank of Test", "Credit Union", "Treasury 12-3456789", "Savings 123-45-6789"]),
    box1InterestCents: rng.cents(1, 100_000),
    box2EarlyWithdrawalPenaltyCents: rng.bool(0.3) ? rng.cents(0, 1_000) : undefined,
    box3UsTreasuryInterestCents: rng.cents(0, 50_000),
    box4FedWithheldCents: rng.cents(0, 5_000),
    box8TaxExemptInterestCents: rng.cents(0, 20_000),
  }));
  const divs = Array.from({ length: rng.int(0, 4) }, (_, index) => ({
    id: `div-${index}`,
    payer: rng.pick(["Fund Co", "REIT 12-3456789", "Brokerage 12345678"]),
    box1aOrdinaryDividendsCents: rng.cents(0, 100_000),
    box1bQualifiedDividendsCents: rng.cents(0, 100_000),
    box2aCapitalGainDistCents: rng.cents(0, 20_000),
    box4FedWithheldCents: rng.cents(0, 5_000),
    box7ForeignTaxPaidCents: rng.cents(0, 5_000),
  }));
  const lots = Array.from({ length: rng.int(0, 6) }, (_, index) => ({
    id: `lot-${index}`,
    source: rng.pick(["1099-b", "crypto"] as const),
    broker: rng.pick(["Broker", "Broker Two"]),
    description: rng.pick(["ACME CORP", "ETF SHARES", "Crypto 12345678", "Security 123-45-6789"]),
    term: rng.pick(["short", "long"] as const),
    covered: rng.bool(),
    ...(rng.bool(0.4) ? { reportedOn1099B: rng.bool() } : {}),
    dateAcquired: rng.pick([isoDate(rng), undefined, "", "vArIoUs"]),
    dateSold: rng.bool(0.8) ? isoDate(rng) : undefined,
    proceedsCents: rng.cents(-1_000, 100_000),
    costBasisCents: rng.cents(-1_000, 100_000),
    washSaleDisallowedCents: rng.bool(0.35) ? rng.cents(0, 5_000) : 0,
  }));
  return {
    taxYear: 2025,
    filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
    roundingMode: rng.pick(["cents", "wholeDollar"] as const),
    state: rng.pick(["NC", "none", "TX"] as const),
    form1099Ints: ints,
    form1099Divs: divs,
    capitalLots: lots,
  };
}

function normalize(draft: TaxReturnInputDraft): TaxReturnInput {
  return TaxReturnInputSchema.parse(draft);
}

describe("TXF v042 export", () => {
  it("writes the V042 header, the TaxHarness creator, and one caret per record", () => {
    const input = normalize(generateReturn(new SeededRng(0x7a7a_0001)));
    const text = exportTxf(input);
    const lines = text.split("\r\n");
    expect(lines[0]).toBe("V042");
    expect(lines[1]).toBe("ATaxHarness");
    expect(lines[2]).toMatch(/^D\d{2}\/\d{2}\/\d{4}$/);
    expect(lines[3]).toBe("^");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(lines.filter((line) => line === "^")).toHaveLength(lines.filter((line) => line.startsWith("T")).length + 1);
  });

  it("uses the published v042 reference numbers for income and capital records", () => {
    const input = normalize({
      taxYear: 2025,
      form1099Ints: [
        {
          id: "i",
          payer: "Bank",
          box1InterestCents: 1_00,
          box2EarlyWithdrawalPenaltyCents: 2_00,
          box3UsTreasuryInterestCents: 3_00,
          box4FedWithheldCents: 4_00,
          box8TaxExemptInterestCents: 5_00,
        },
      ],
      form1099Divs: [
        {
          id: "d",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 6_00,
          box1bQualifiedDividendsCents: 7_00,
          box2aCapitalGainDistCents: 8_00,
          box4FedWithheldCents: 9_00,
          box7ForeignTaxPaidCents: 10_00,
        },
      ],
      capitalLots: [
        {
          id: "a",
          source: "1099-b",
          broker: "B",
          description: "A",
          term: "short",
          covered: true,
          proceedsCents: 1_00,
          costBasisCents: 1_00,
        },
        {
          id: "b",
          source: "1099-b",
          broker: "B",
          description: "B",
          term: "long",
          covered: true,
          proceedsCents: 1_00,
          costBasisCents: 1_00,
        },
        {
          id: "c",
          source: "1099-b",
          broker: "B",
          description: "C",
          term: "short",
          covered: false,
          proceedsCents: 1_00,
          costBasisCents: 1_00,
        },
        {
          id: "d",
          source: "1099-b",
          broker: "B",
          description: "D",
          term: "long",
          covered: false,
          reportedOn1099B: false,
          proceedsCents: 1_00,
          costBasisCents: 1_00,
        },
      ],
    });
    const text = exportTxf(input);
    for (const code of [265, 287, 288, 289, 616, 286, 683, 488, 615, 649, 321, 323, 711, 714]) {
      expect(text).toContain(`\r\nN${code}\r\n`);
    }
    for (const [code, amount] of [
      [265, "2.00"],
      [616, "4.00"],
      [615, "9.00"],
      [649, "10.00"],
    ] as const) {
      expect(text).toContain(`TS\r\nN${code}\r\nL1\r\n$-${amount}\r\nP`);
    }
  });

  it("accepts an optional calculation result", () => {
    const input = normalize(generateReturn(new SeededRng(0x7a7a_0002)));
    expect(exportTxf(input, calculateReturn(input))).toBe(exportTxf(input));
  });

  it("Property 77: export then parse conserves interest, dividends, and capital lots to the cent", () => {
    runProperty({
      name: "txf round trip conservation",
      runs: 80,
      baseSeed: 0x7a7a_0100,
      generate: generateReturn,
      check: (draft) => {
        const input = normalize(draft);
        const parsed = parseTxf(exportTxf(input));
        expect(parsed.warnings).toEqual([]);
        for (const box of [
          "box1InterestCents",
          "box2EarlyWithdrawalPenaltyCents",
          "box3UsTreasuryInterestCents",
          "box4FedWithheldCents",
          "box8TaxExemptInterestCents",
        ] as const) {
          expect(intTotal(parsed.form1099Ints, box)).toBe(intTotal(input.form1099Ints, box));
        }
        for (const box of [
          "box1aOrdinaryDividendsCents",
          "box1bQualifiedDividendsCents",
          "box2aCapitalGainDistCents",
          "box7ForeignTaxPaidCents",
          "box4FedWithheldCents",
        ] as const) {
          expect(divTotal(parsed.form1099Divs, box)).toBe(divTotal(input.form1099Divs, box));
        }
        expect(lotKeys(parsed.capitalLots)).toEqual(lotKeys(input.capitalLots));
        for (const [index, lot] of input.capitalLots.entries()) {
          const date = (value: string | undefined) => {
            if (!value) return undefined;
            if (/^various$/i.test(value)) return "Various";
            const [year, month, day] = value.split("-");
            return `${month}/${day}/${year}`;
          };
          expect(parsed.capitalLots[index]).toMatchObject({ dateAcquired: date(lot.dateAcquired), dateSold: date(lot.dateSold) });
        }
        for (const record of exportTxf(input).split("\r\n^\r\n").slice(1)) {
          const lines = record.split("\r\n");
          if (lines[0] === "TS")
            expect(lines.findIndex((line) => line.startsWith("$"))).toBeLessThan(lines.findIndex((line) => line.startsWith("P")));
        }
        expect(total(parsed.capitalLots.map((lot) => lot.proceedsCents))).toBe(total(input.capitalLots.map((lot) => lot.proceedsCents)));
        expect(total(parsed.capitalLots.map((lot) => lot.costBasisCents))).toBe(total(input.capitalLots.map((lot) => lot.costBasisCents)));
        expect(total(parsed.capitalLots.map((lot) => lot.washSaleDisallowedCents))).toBe(
          total(input.capitalLots.map(effectiveWashSaleCents)),
        );
      },
    });
  });

  it("Property 77: explicit wash adjustments and unsafe label delimiters survive safely", () => {
    runProperty({
      name: "txf explicit wash and label delimiters",
      runs: 50,
      baseSeed: 0x7a7a_0300,
      generate: (rng) => ({
        amount: rng.cents(1, 100_000),
        separator: rng.pick(["^", "\u0000", "\r", "\n", "\u0085", "\u2028", "\u2029"]),
      }),
      check: ({ amount, separator }) => {
        const input = normalize({
          taxYear: 2025,
          capitalLots: [
            {
              id: "lot",
              source: "1099-b",
              broker: "Broker",
              description: `Asset${separator}Name`,
              term: "short",
              covered: true,
              proceedsCents: 1,
              costBasisCents: amount + 2,
              washSaleDisallowedCents: 0,
              adjustmentCode: "W",
              adjustmentCents: amount,
            },
          ],
        });
        const text = exportTxf(input);
        const parsed = parseTxf(text);
        expect(parsed.capitalLots[0]?.washSaleDisallowedCents).toBe(amount);
        expect(parsed.capitalLots[0]?.description).toBe("Asset Name");
        expect(
          text
            .split("\r\n")
            .filter((line) => line.startsWith("P"))
            .every((line) => !/[\^\u0085]/.test(line)),
        ).toBe(true);
      },
    });
  });

  it("Property 77: the guide labels the allowable gain for Form 1040", () => {
    runProperty({
      name: "filing guide capital gain label",
      runs: 30,
      baseSeed: 0x7a7a_0400,
      generate: generateReturn,
      check: (draft) => {
        const input = normalize(draft);
        const markup = renderToStaticMarkup(createElement(EFileGuide, { input, result: calculateReturn(input) }));
        expect(markup).toContain(`Form 1040 line ${form1040LineLabels(input.taxYear).capitalGain}`);
        expect(markup).not.toContain("Schedule D line 7");
      },
    });
  });

  it("Property 78: exported text never carries an SSN, EIN, street address, or account number", () => {
    runProperty({
      name: "txf zero pii",
      runs: 50,
      baseSeed: 0x7a7a_0200,
      generate: (rng) => ({
        ssn: `${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}`,
        ein: `${rng.digits(2)}-${rng.digits(7)}`,
        street: `${rng.int(1, 9999)} Main Street`,
        account: rng.digits(8),
        path: rng.int(0, 3),
      }),
      check: ({ ssn, ein, street, account, path }) => {
        const input = normalize({
          taxYear: 2025,
          form1099Ints: [{ id: "i", payer: `Bank ${ssn}`, box1InterestCents: 1_00 }],
          form1099Divs: [{ id: "d", payer: `Fund ${ein}`, box1aOrdinaryDividendsCents: 2_00 }],
          capitalLots: [
            {
              id: "l",
              source: "1099-b",
              broker: "Broker",
              description: path % 2 === 0 ? `ACME ${street} ${account}` : `ACME ${account}`,
              term: "short",
              covered: true,
              proceedsCents: 3_00,
              costBasisCents: 2_00,
            },
          ],
        });
        const text = exportTxf(input);
        expect(text).not.toMatch(SSN);
        expect(text).not.toMatch(EIN);
        expect(text.toLowerCase()).not.toContain("main street");
        expect(text).not.toContain(account);
        expect(text).not.toContain(street);
      },
    });
  });

  it("Property 78: sanitizes labels without losing their safe text or changing TXF records", () => {
    runProperty({
      name: "TXF label sanitation",
      runs: 80,
      baseSeed: 0x7a7a_0500,
      generate: (rng) => {
        const separator = rng.pick(["^", "\u0001", "\r", "\n", "\u0085", "\u2028", "\u2029"]);
        const nameWithAccount = `Broker${rng.digits(8)}Asset`;
        const identifiers = [
          `${rng.int(1, 9_999)} Avenue de l’Église`,
          `P.${separator}O. Box ${rng.int(1, 9_999)}`,
          `${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}`,
          `${rng.digits(2)}-${rng.digits(7)}`,
        ].join(separator);
        const label = [nameWithAccount, identifiers].join(separator);
        return { draft: generateReturn(rng), label, identifiers };
      },
      check: ({ draft, label, identifiers }) => {
        const original = normalize(draft);
        const withLabels = normalize({
          ...draft,
          form1099Ints: original.form1099Ints.map((form) => ({ ...form, id: label, payer: label })),
          form1099Divs: original.form1099Divs.map((form) => ({ ...form, id: label, payer: identifiers })),
          capitalLots: original.capitalLots.map((lot) => ({ ...lot, id: label, broker: label, description: label })),
        });
        const expected = normalize({
          ...draft,
          form1099Ints: original.form1099Ints.map((form) => ({ ...form, payer: "Broker Asset" })),
          form1099Divs: original.form1099Divs.map((form) => ({ ...form, payer: "Dividend payer" })),
          capitalLots: original.capitalLots.map((lot) => ({ ...lot, description: "Broker Asset" })),
        });
        expect(exportTxf(withLabels)).toBe(exportTxf(expected));
      },
    });
  });

  it("Property 77: separate exports with equal amounts conserve distinct payers through upload", async () => {
    await verifyUploadConservation("North Bank", "South Bank", 8_000_000);
    await runAsyncProperty({
      name: "TXF export-to-upload conservation",
      runs: 50,
      baseSeed: 0x7a7a_0600,
      generate: (rng) => ({ nonce: rng.digits(4), account: rng.digits(8), amount: rng.cents(1, 100_000) }),
      check: ({ nonce, account, amount }) =>
        verifyUploadConservation(`North Bank ${nonce}^${account}`, `South Bank ${nonce}\u0085${account}`, amount),
    });
  });

  it("Property 78: effectiveWashSaleCents stays overflow-safe across extreme safe-integer lots", () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    runProperty({
      name: "effectiveWashSaleCents extreme safe-integer bounds",
      runs: 120,
      baseSeed: 0x7a7a_0700,
      generate: (rng) => {
        const nearMax = rng.bool() ? maxSafe - rng.int(0, 1_000_000) : rng.cents(0, 10_000_000);
        const proceeds = rng.bool() ? -rng.int(0, 1_000_000) : rng.cents(0, 10_000_000);
        const espp = rng.bool() ? rng.int(0, 1_000_000) : 0;
        const wash = rng.bool() ? maxSafe - rng.int(0, 1_000_000) : rng.int(0, 1_000_000);
        return {
          id: "extreme-lot",
          broker: "Broker",
          description: "Asset",
          dateAcquired: "2025-01-10",
          dateSold: "2025-06-15",
          proceedsCents: proceeds,
          costBasisCents: nearMax,
          esppOrdinaryIncomeCents: espp,
          washSaleDisallowedCents: wash,
          covered: true,
          term: "short" as const,
          source: "1099-b" as const,
        } satisfies CapitalLot;
      },
      check: (lot) => {
        const result = effectiveWashSaleCents(lot);
        const loss = BigInt(lot.costBasisCents) + BigInt(lot.esppOrdinaryIncomeCents ?? 0) - BigInt(lot.proceedsCents);
        const expected =
          lot.washSaleDisallowedCents <= 0 || loss <= 0n
            ? 0
            : Number(BigInt(lot.washSaleDisallowedCents) < loss ? BigInt(lot.washSaleDisallowedCents) : loss);
        expect(Number.isSafeInteger(result)).toBe(true);
        expect(result).toBe(expected);
      },
    });
  });

  it("Property 79: explicit code W adjustments on gain or overstated-loss lots clamp wash sales and round-trip gain/loss through TXF", () => {
    runProperty({
      name: "explicit W wash clamp and txf roundtrip",
      runs: 80,
      baseSeed: 0x7a7a_0800,
      generate: (rng) => ({
        proceedsCents: rng.cents(100, 100_000),
        costBasisCents: rng.cents(100, 100_000),
        adjustmentCents: rng.cents(1, 100_000),
        esppOrdinaryIncomeCents: rng.bool(0.4) ? rng.cents(1, 50_000) : 0,
        term: rng.pick(["short", "long"] as const),
        covered: rng.bool(),
      }),
      check: ({ proceedsCents, costBasisCents, adjustmentCents, esppOrdinaryIncomeCents, term, covered }) => {
        const lot = {
          id: "w-lot",
          source: "1099-b" as const,
          broker: "Broker",
          description: "WASH-GAIN",
          term,
          covered,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: 0,
          adjustmentCode: "W" as const,
          adjustmentCents,
          ...(esppOrdinaryIncomeCents > 0 ? { esppOrdinaryIncomeCents } : {}),
        };
        const economicLoss = Math.max(0, costBasisCents + esppOrdinaryIncomeCents - proceedsCents);
        expect(effectiveWashSaleCents(lot)).toBe(Math.min(adjustmentCents, economicLoss));
        const input = normalize({ taxYear: 2025, capitalLots: [lot] });
        const orig = calculateReturn(input);
        const parsed = parseTxf(exportTxf(input));
        const rt = calculateReturn(normalize({ taxYear: 2025, capitalLots: parsed.capitalLots }));
        expect(rt.federal.scheduleD.combinedCapitalGainLossCents).toBe(orig.federal.scheduleD.combinedCapitalGainLossCents);
        expect(rt.federal.totalTaxCents).toBe(orig.federal.totalTaxCents);
      },
    });
  });

  it("Property 80: wholeDollar TXF export reconciles folded non-wash RSU adjustments without tax drift", () => {
    const rsuInput = normalize({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: 65_000_00, box2FedWithheldCents: 6_000_00 }],
      capitalLots: [
        {
          id: "rsu-1",
          source: "1099-b",
          broker: "Broker",
          description: "RSU VEST",
          term: "short",
          covered: true,
          dateAcquired: "2025-01-15",
          dateSold: "2025-02-01",
          proceedsCents: 1_000_00,
          costBasisCents: 500_40,
          adjustmentCode: "B",
          adjustmentCents: -200_40,
        },
      ],
    });
    const rsuOrig = calculateReturn(rsuInput);
    const rsuParsed = parseTxf(exportTxf(rsuInput), { exportVerification: true });
    expect(rsuParsed.warnings).toEqual([]);
    const rsuRt = calculateReturn(normalize({ ...rsuInput, capitalLots: rsuParsed.capitalLots }));
    expect(rsuRt.federal.scheduleD.allowableCapitalGainLossCents).toBe(rsuOrig.federal.scheduleD.allowableCapitalGainLossCents);
    expect(rsuRt.federal.totalTaxCents).toBe(rsuOrig.federal.totalTaxCents);

    runProperty({
      name: "wholeDollar txf folded non-wash adjustment roundtrip",
      runs: 100,
      baseSeed: 0x7a7a_0900,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        wagesCents: rng.cents(30_000, 120_000),
        lots: Array.from({ length: rng.int(1, 5) }, (_, index) => {
          const proceedsCents = rng.cents(100, 30_000);
          const costBasisCents = rng.cents(100, 30_000);
          const adjustmentCents = rng.cents(-5_000, 5_000);
          const adjCode = rng.pick(["B", "BW"] as const);
          const effectiveLoss =
            adjCode === "BW" ? Math.max(0, costBasisCents - proceedsCents) : Math.max(0, costBasisCents - adjustmentCents - proceedsCents);
          const washSaleDisallowedCents = effectiveLoss > 0 && rng.bool(0.6) ? rng.int(0, Math.min(effectiveLoss, 2_000_00)) : 0;
          return {
            id: `rsu-${index}`,
            source: rng.pick(["1099-b", "crypto"] as const),
            broker: "Broker",
            description: `RSU-${index}`,
            term: rng.pick(["short", "long"] as const),
            covered: rng.bool(),
            ...(rng.bool(0.3) ? { reportedOn1099B: false } : {}),
            dateAcquired: "2024-03-15",
            dateSold: "2025-08-20",
            proceedsCents,
            costBasisCents,
            washSaleDisallowedCents,
            adjustmentCode: adjCode,
            adjustmentCents,
          };
        }),
      }),
      check: ({ filingStatus, wagesCents, lots }) => {
        const input = normalize({
          taxYear: 2025,
          filingStatus,
          roundingMode: "wholeDollar",
          w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          capitalLots: lots,
        });
        const orig = calculateReturn(input);
        const parsed = parseTxf(exportTxf(input), { exportVerification: true });
        expect(parsed.warnings).toEqual([]);
        const rt = calculateReturn(normalize({ ...input, capitalLots: parsed.capitalLots }));
        expect(rt.federal.scheduleD.netShortTermGainLossCents).toBe(orig.federal.scheduleD.netShortTermGainLossCents);
        expect(rt.federal.scheduleD.netLongTermGainLossCents).toBe(orig.federal.scheduleD.netLongTermGainLossCents);
        expect(rt.federal.scheduleD.allowableCapitalGainLossCents).toBe(orig.federal.scheduleD.allowableCapitalGainLossCents);
        expect(rt.federal.totalTaxCents).toBe(orig.federal.totalTaxCents);
      },
    });
  });

  it("Property 81: verifies TXF v042 codes 489-492, alternate-brokerage profile, and 2025/2026 crypto+ESPP engine round-trips", () => {
    expect(verifyParserProfiles()).toBe(16);
    expect(verifyTxfEngineRoundTrip(64)).toBe(64);
  });
});
