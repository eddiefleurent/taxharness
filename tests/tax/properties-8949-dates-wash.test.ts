import { describe, expect, it } from "vitest";
import { ExtractedCapitalLotSchema, toEngineRecords } from "../../src/ai/extracted.js";
import { form8949Box, form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseBrokerCsv } from "../../src/parsers/broker-csv.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { type CapitalLot, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEAR = 2025 as const;
const ROWS_PER_PAGE = 11;
const BAD_DATES = ["2024-02-30", "13/45/2024", "2024-00-10", "garbage", "0000-00-00", "6/31/2024"] as const;
const SHORT_BOXES = ["A", "B", "C", "G", "H", "I"] as const;
const LONG_BOXES = ["D", "E", "F", "J", "K", "L"] as const;

interface DateParts {
  year: number;
  month: number;
  day: number;
}

type DateKind = "absent" | "various" | "bad" | "iso" | "us";

interface DateField {
  kind: DateKind;
  raw: string | null | undefined;
  trimmed: string | undefined;
}

interface Generated {
  lot: CapitalLot;
  acquired: DateField;
  sold: DateField;
}

const iso = (d: DateParts) => `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
const us = (d: DateParts) => `${d.month}/${d.day}/${d.year}`;

function randomDate(rng: SeededRng, minYear = 2015, maxYear = 2025): DateParts {
  return { year: rng.int(minYear, maxYear), month: rng.int(1, 12), day: rng.int(1, 28) };
}

function oracleTerm(acquired: DateParts, sold: DateParts): "short" | "long" | undefined {
  const key = (d: DateParts) => d.year * 10_000 + d.month * 100 + d.day;
  if (key(sold) < key(acquired)) return undefined;
  return key(sold) > key({ ...acquired, year: acquired.year + 1 }) ? "long" : "short";
}

function randomDateField(rng: SeededRng, minYear: number, maxYear: number): DateField {
  const kind = rng.pick<DateKind>(["absent", "various", "bad", "iso", "us", "iso", "us"]);
  const pad = rng.bool(0.2) ? " " : "";
  if (kind === "absent") return { kind, raw: rng.pick([null, undefined, "", " ", "\t\n"]), trimmed: undefined };
  const value =
    kind === "various"
      ? "VARIOUS"
      : kind === "bad"
        ? rng.pick(BAD_DATES)
        : kind === "iso"
          ? iso(randomDate(rng, minYear, maxYear))
          : us(randomDate(rng, minYear, maxYear));
  return { kind, raw: `${pad}${value}${pad}`, trimmed: value };
}

function randomLots(rng: SeededRng): Generated[] {
  const count = rng.int(100, 1000);
  const drafts = Array.from({ length: count }, (_, idx) => {
    const proceedsCents = rng.cents(0, 5_000);
    const costBasisCents = rng.cents(0, 5_000);
    const loss = Math.max(0, costBasisCents - proceedsCents);
    const style = rng.int(0, 6);
    const wash =
      style === 1
        ? loss > 0
          ? rng.int(0, loss)
          : rng.int(0, 900)
        : style === 2
          ? loss + rng.int(1, 5_000)
          : style === 3
            ? rng.int(0, 5_000)
            : style === 4
              ? rng.int(0, 2_000)
              : style === 6
                ? rng.int(1, 3_000)
                : 0;
    const adjustment =
      style === 3 ? wash : style === 4 ? wash + rng.int(-3_000, 3_000) : style === 5 || style === 6 ? rng.int(-3_000, 3_000) : null;
    const code = style === 3 ? "W" : style === 4 ? "BW" : style === 5 || style === 6 ? "B" : null;
    const acquired = randomDateField(rng, 2015, 2025);
    const sold = randomDateField(rng, 2025, 2025);
    const unreported = rng.bool(0.15);
    const extracted = ExtractedCapitalLotSchema.parse({
      id: `lot-${idx}`,
      source: rng.bool(0.2) ? "crypto" : "1099-b",
      broker: "Broker",
      description: `Security ${idx}`,
      term: rng.pick(["short", "long"]),
      covered: rng.bool(0.6),
      dateAcquired: acquired.raw,
      dateSold: sold.raw,
      proceedsCents,
      costBasisCents,
      washSaleDisallowedCents: wash,
      adjustmentCents: adjustment,
      adjustmentCode: code,
    });
    return { extracted, acquired, sold, unreported };
  });
  const converted = toEngineRecords({ kind: "1099_b", records: drafts.map((d) => d.extracted) });
  if (converted.kind !== "1099_b") throw new Error("Expected capital lots");
  return converted.records.map((lot, i) => {
    const draft = drafts[i]!;
    return { lot: draft.unreported ? { ...lot, reportedOn1099B: false } : lot, acquired: draft.acquired, sold: draft.sold };
  });
}

function printedRows(lots: readonly CapitalLot[]) {
  const rows = new Map<
    string,
    {
      acquired: string | undefined;
      sold: string | undefined;
      basis: string | undefined;
      code: string | undefined;
      adjustment: string | undefined;
      gain: string | undefined;
    }
  >();
  for (const box of [...SHORT_BOXES, ...LONG_BOXES]) {
    const boxLots = lots.filter((lot) => form8949Box(lot) === box);
    for (let start = 0; start < boxLots.length; start += ROWS_PER_PAGE) {
      const chunk = boxLots.slice(start, start + ROWS_PER_PAGE);
      const draft = { taxYear: TAX_YEAR, capitalLots: chunk };
      const result = calculateReturn(TaxReturnInputSchema.parse(draft));
      const { sheets } = mapForm8949Sheets(draft, result);
      expect(sheets).toHaveLength(1);
      const sheet = sheets[0]!;
      const part = sheet.part1 ?? sheet.part2!;
      const partNumber = sheet.part1 ? 1 : 2;
      chunk.forEach((lot, idx) => {
        const f = form8949RowFields(partNumber, idx);
        rows.set(lot.id, {
          acquired: part.fields.text[f.dateAcquired],
          sold: part.fields.text[f.dateSold],
          basis: part.fields.text[f.basis],
          code: part.fields.text[f.code],
          adjustment: part.fields.text[f.adjustment],
          gain: part.fields.text[f.gainLoss],
        });
      });
    }
  }
  return rows;
}

function printedCents(text: string | undefined): number {
  if (text === undefined) throw new Error("Missing printed amount");
  const negative = /^\(.*\)$/.test(text) || text.startsWith("-");
  const value = Number(text.replace(/[()$,-]/g, ""));
  return Math.round(value * 100) * (negative ? -1 : 1);
}

function clampedWash(lot: CapitalLot): number {
  const nonWashAdj = lot.adjustmentCents !== undefined && !lot.adjustmentCode?.includes("W") ? lot.adjustmentCents : 0;
  return Math.min(lot.washSaleDisallowedCents, Math.max(0, lot.costBasisCents - nonWashAdj - lot.proceedsCents));
}

function expectedAdjustment(lot: CapitalLot): number {
  if (lot.adjustmentCents === undefined) return clampedWash(lot);
  if (lot.adjustmentCode?.includes("W") && lot.adjustmentCode !== "W") return lot.adjustmentCents;
  if (lot.adjustmentCode === "W") {
    return Math.min(Math.max(0, lot.adjustmentCents), Math.max(0, lot.costBasisCents - lot.proceedsCents));
  }
  return lot.adjustmentCents + clampedWash(lot);
}

function expectedWash(lot: CapitalLot): number {
  if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" && lot.adjustmentCode?.includes("W")) {
    return lot.washSaleDisallowedCents;
  }
  const raw =
    lot.adjustmentCents !== undefined && lot.adjustmentCode === "W" ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
  const nonWashAdj = lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" ? lot.adjustmentCents : 0;
  return Math.min(Math.max(0, raw), Math.max(0, lot.costBasisCents - nonWashAdj - lot.proceedsCents));
}

function printedDate(field: DateField): string | undefined {
  if (field.kind !== "iso") return field.trimmed;
  const [y, m, d] = field.trimmed!.split("-");
  return `${m}/${d}/${y}`;
}

function expectedTxfDate(field: DateField): string | undefined {
  if (field.kind === "various") return "Various";
  if (field.kind === "iso") {
    const [y, m, d] = field.trimmed!.split("-");
    return `${m}/${d}/${y}`;
  }
  if (field.kind === "us") {
    const [m, d, y] = field.trimmed!.split("/");
    return `${m!.padStart(2, "0")}/${d!.padStart(2, "0")}/${y}`;
  }
  return undefined;
}

describe("Form 8949 date and wash-sale properties", () => {
  it("prints VARIOUS and the tax year for absent or blank dates and every present date trimmed", () => {
    runProperty({
      name: "form 8949 row dates",
      runs: 6,
      baseSeed: 894_900,
      generate: randomLots,
      check: (generated) => {
        const rows = printedRows(generated.map((g) => g.lot));
        expect(rows.size).toBe(generated.length);
        for (const g of generated) {
          const row = rows.get(g.lot.id)!;
          expect(row.acquired).toBe(printedDate(g.acquired) ?? "VARIOUS");
          expect(row.sold).toBe(printedDate(g.sold) ?? String(TAX_YEAR));
        }
      },
    });
  });

  it("prints W only when a clamped wash sale reduces the loss and prints each gain from proceeds, basis, and column (g)", () => {
    runProperty({
      name: "wash sale pairing on printed rows",
      runs: 6,
      baseSeed: 894_950,
      generate: randomLots,
      check: (generated) => {
        const rows = printedRows(generated.map((g) => g.lot));
        for (const { lot } of generated) {
          const row = rows.get(lot.id)!;
          if (lot.adjustmentCents === undefined) {
            const wash = clampedWash(lot);
            expect(row.code?.includes("W") ?? false).toBe(wash > 0);
            expect(row.adjustment !== undefined).toBe(wash > 0);
            if (wash > 0) expect(printedCents(row.adjustment)).toBe(wash);
          } else {
            const basis = printedCents(row.basis);
            const adjustment = printedCents(row.adjustment);
            if (lot.covered || lot.reportedOn1099B === false) {
              expect(basis).toBe(lot.costBasisCents);
              expect(adjustment).toBe(expectedAdjustment(lot));
            } else {
              expect(adjustment).toBe(expectedWash(lot));
            }
            expect(lot.proceedsCents - basis + adjustment).toBe(printedCents(row.gain));
            if (!lot.adjustmentCode?.includes("W")) {
              expect(row.code?.includes("W") ?? false).toBe(clampedWash(lot) > 0);
            }
          }
          expect(printedCents(row.gain)).toBe(lot.proceedsCents - lot.costBasisCents + expectedAdjustment(lot));
        }
      },
    });
  });

  it("conserves wash sales and term gains across Schedule D for mixed covered and noncovered lots", () => {
    runProperty({
      name: "schedule D wash conservation",
      runs: 12,
      baseSeed: 895_000,
      generate: randomLots,
      check: (generated) => {
        const lots = generated.map((g) => g.lot);
        const result = calculateReturn(TaxReturnInputSchema.parse({ taxYear: TAX_YEAR, capitalLots: lots }));
        const { scheduleD } = result.federal;
        const total = (term: "short" | "long", amount: (lot: CapitalLot) => number) =>
          lots.filter((lot) => lot.term === term).reduce((sum, lot) => sum + amount(lot), 0);
        const gain = (lot: CapitalLot) => lot.proceedsCents - lot.costBasisCents + expectedAdjustment(lot);
        expect(scheduleD.shortTermWashSalesCents).toBe(total("short", expectedWash));
        expect(scheduleD.longTermWashSalesCents).toBe(total("long", expectedWash));
        expect(scheduleD.combinedCapitalGainLossCents).toBe(total("short", gain) + total("long", gain));
        const overstated = lots.filter((lot) => {
          if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" && lot.adjustmentCode?.includes("W")) return false;
          const nonWashAdj = lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" ? lot.adjustmentCents : 0;
          return lot.washSaleDisallowedCents > Math.max(0, lot.costBasisCents - nonWashAdj - lot.proceedsCents);
        });
        const flagged = result.invariants.filter((v) => v.code === "WASH_SALE_EXCEEDS_LOSS");
        expect(flagged).toHaveLength(overstated.length);
        for (const lot of overstated) {
          expect(flagged.some((v) => v.message.includes(`(${lot.id}):`))).toBe(true);
        }
      },
    });
  });

  it("infers the CSV holding period from valid dates and never silently trusts invalid ones", () => {
    runProperty({
      name: "csv term consistency",
      runs: 20,
      baseSeed: 895_100,
      generate: (rng) =>
        Array.from({ length: rng.int(100, 300) }, () => ({
          acquired: randomDate(rng, 2018, 2024),
          sold: randomDate(rng, 2018, 2025),
          kind: rng.pick(["us", "various", "bad", "iso"] as const),
          badDate: rng.pick(BAD_DATES),
        })),
      check: (cases) => {
        const lines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis"];
        cases.forEach((c, i) => {
          const acquired =
            c.kind === "various" ? "VARIOUS" : c.kind === "bad" ? c.badDate : c.kind === "iso" ? iso(c.acquired) : us(c.acquired);
          lines.push(`Lot ${i},${acquired},${us(c.sold)},10.00,5.00`);
        });
        const csv = lines.join("\n");
        for (const broker of ["Brokerage", "Coinbase"]) {
          const parsed = parseBrokerCsv(csv, broker);
          expect(parsed.capitalLots).toHaveLength(cases.length);
          cases.forEach((c, i) => {
            const expected = c.kind === "us" || c.kind === "iso" ? oracleTerm(c.acquired, c.sold) : undefined;
            const flagged = parsed.warnings.some((w) => w.startsWith(`CSV record ${i + 2}:`) && w.includes("unknown holding period"));
            expect({ broker, i, kind: c.kind, term: parsed.capitalLots[i]!.term, flagged }).toEqual({
              broker,
              i,
              kind: c.kind,
              term: expected ?? "short",
              flagged: expected === undefined,
            });
            if (c.kind === "various") expect(parsed.capitalLots[i]!.dateAcquired).toBe("VARIOUS");
          });
        }
      },
    });
  });

  it("keeps an explicit CSV holding period whatever the dates say", () => {
    runProperty({
      name: "csv explicit term wins",
      runs: 10,
      baseSeed: 895_200,
      generate: (rng) =>
        Array.from({ length: rng.int(100, 300) }, () => ({
          acquired: randomDate(rng, 2018, 2024),
          sold: randomDate(rng, 2018, 2025),
          term: rng.pick(["short", "long"] as const),
          various: rng.bool(0.3),
        })),
      check: (cases) => {
        const lines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term"];
        cases.forEach((c, i) => {
          lines.push(`Lot ${i},${c.various ? "VARIOUS" : us(c.acquired)},${us(c.sold)},10.00,5.00,${c.term}`);
        });
        const parsed = parseBrokerCsv(lines.join("\n"), "Brokerage");
        expect(parsed.warnings.filter((w) => w.includes("unknown holding period"))).toEqual([]);
        cases.forEach((c, i) => {
          expect(parsed.capitalLots[i]!.term).toBe(c.term);
        });
      },
    });
  });

  it("round-trips lots through TXF keeping valid and Various dates and wash sales, and drops absent and invalid dates", () => {
    runProperty({
      name: "txf date and wash round trip",
      runs: 6,
      baseSeed: 895_400,
      generate: randomLots,
      check: (generated) => {
        const kept = generated.filter((g) => g.lot.adjustmentCents === undefined);
        const input = TaxReturnInputSchema.parse({ taxYear: TAX_YEAR, capitalLots: kept.map((g) => g.lot) });
        const parsed = parseTxf(exportTxf(input), { broker: "Round trip" });
        expect(parsed.capitalLots).toHaveLength(kept.length);
        kept.forEach((g, i) => {
          const back = parsed.capitalLots[i]!;
          expect(back.term).toBe(g.lot.term);
          expect(back.proceedsCents).toBe(g.lot.proceedsCents);
          expect(back.costBasisCents).toBe(g.lot.costBasisCents);
          expect(back.washSaleDisallowedCents).toBe(clampedWash(g.lot));
          expect(back.dateAcquired).toBe(expectedTxfDate(g.acquired));
          expect(back.dateSold).toBe(expectedTxfDate(g.sold));
        });
      },
    });
  });
});

describe("capital date and cross-account warnings", () => {
  it("flags impossible dates and inverted dates even with an explicit term", () => {
    runProperty({
      name: "calendar validation",
      runs: 120,
      baseSeed: 123_894,
      generate: (rng) => ({ year: rng.int(2001, 2099), month: rng.pick([4, 6, 9, 11]), day: rng.int(1, 28) }),
      check: ({ year, month, day }) => {
        const bad = `${year}-${String(month).padStart(2, "0")}-31`;
        const feb = `${year}-02-29`;
        const dates = [bad, ...(year % 4 !== 0 || (year % 100 === 0 && year % 400 !== 0) ? [feb] : [])];
        for (const date of dates) {
          const csv = `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term\nABC,${date},12/31/${year},10,20,long`;
          const parsedBad = parseBrokerCsv(csv, "Broker");
          expect(parsedBad.warnings.some((w) => w.includes("invalid acquired date"))).toBe(true);
          const badDraft = { taxYear: TAX_YEAR, capitalLots: parsedBad.capitalLots };
          const badResult = calculateReturn(TaxReturnInputSchema.parse(badDraft));
          expect(badResult.warnings.some((w) => w.code === "CAPITAL_LOT_INVALID_DATE")).toBe(true);
          expect(mapForm8949Sheets(badDraft, badResult).warnings.some((w) => w.includes("invalid acquired date"))).toBe(true);
        }
        const csv = `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term\nABC,12/${day}/${year},1/${day}/${year},10,20,long`;
        const parsed = parseBrokerCsv(csv, "Broker");
        expect(parsed.warnings.some((w) => w.includes("after sale date"))).toBe(true);
        const draft = { taxYear: TAX_YEAR, capitalLots: parsed.capitalLots };
        const result = calculateReturn(TaxReturnInputSchema.parse(draft));
        expect(result.warnings.some((w) => w.code === "CAPITAL_LOT_DATE_ORDER")).toBe(true);
        expect(mapForm8949Sheets(draft, result).warnings.some((w) => w.includes("after sale date"))).toBe(true);
      },
    });
  });

  it("classifies each day around the anniversary of leap-day acquisitions", () => {
    runProperty({
      name: "leap day holding period",
      runs: 40,
      baseSeed: 1222,
      generate: (rng) => ({ year: rng.int(500, 524) * 4, offset: rng.int(-5, 5) }),
      check: ({ year, offset }) => {
        const sale = new Date(Date.UTC(year + 1, 1, 28 + offset));
        const sold = sale.toISOString().slice(0, 10);
        const csv = `Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nABC,${year}-02-29,${sold},10,20`;
        expect(parseBrokerCsv(csv, "Broker").capitalLots[0]!.term).toBe(offset > 0 ? "long" : "short");
      },
    });
  });

  it("finds possible replacements within 30 days across accounts only for unreported losses", () => {
    runProperty({
      name: "wash sale window",
      runs: 250,
      baseSeed: 1091,
      generate: (rng) => ({ offset: rng.int(-60, 60), loss: rng.bool(), reported: rng.bool(), ira: rng.bool() }),
      check: ({ offset, loss, reported, ira }) => {
        const acquisition = new Date(Date.UTC(2025, 5, 15 + offset)).toISOString().slice(0, 10);
        const base = { source: "1099-b" as const, description: "ABC", symbol: "ABC", term: "short" as const, covered: true };
        const sale = {
          ...base,
          id: "sale",
          broker: "One",
          accountId: "one",
          dateAcquired: "2024-01-01",
          dateSold: "2025-06-15",
          proceedsCents: loss ? 100 : 300,
          costBasisCents: 200,
          washSaleDisallowedCents: reported ? 10 : 0,
        };
        const replacement = {
          ...base,
          id: "replacement",
          broker: "Two",
          accountId: "two",
          accountType: ira ? "Roth IRA" : "taxable",
          dateAcquired: acquisition,
          dateSold: "2026-12-01",
          proceedsCents: 300,
          costBasisCents: 200,
          washSaleDisallowedCents: 0,
        };
        const result = calculateReturn(TaxReturnInputSchema.parse({ taxYear: TAX_YEAR, capitalLots: [sale, replacement] }));
        const warnings = result.warnings.filter((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE");
        expect(warnings.length).toBe(loss && !reported && Math.abs(offset) <= 30 ? 1 : 0);
        if (warnings.length) expect(warnings[0]!.message.includes("permanently")).toBe(ira);
        expect(result.invariants.some((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE")).toBe(false);
      },
    });
  });
});
