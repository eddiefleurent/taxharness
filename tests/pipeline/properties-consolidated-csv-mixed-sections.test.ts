import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const parseBoth = (csv: string) => {
  const streamed = parseCapitalCsv(csv, "Broker", "mixed.csv");
  expect(parseCapitalRows(readCsv(csv), "Broker", "mixed.csv")).toEqual(streamed);
  return streamed;
};

const withoutIds = (lots: readonly { id: string }[]) => lots.map(({ id: _id, ...lot }) => lot);

describe("consolidated CSV mixed sections and capped 1099-DIV gain boxes", () => {
  it("property: an IBKR-style 1099-B section imports the same lots beside a 1099-DIV section as alone, in either order", () => {
    runProperty({
      name: "consolidated-csv-div-with-ibkr-style-1099b",
      runs: 25,
      baseSeed: 0x1099_1b4c,
      generate: (rng) => ({
        dividendCents: rng.int(100, 500_000),
        proceedsCents: rng.int(1_000, 500_000),
        basisCents: rng.int(1_000, 500_000),
        divFirst: rng.bool(0.5),
        nestedTrade: rng.bool(0.5),
        digitalBox: rng.bool(0.5),
      }),
      check: ({ dividendCents, proceedsCents, basisCents, divFirst, nestedTrade, digitalBox }) => {
        const tail = `AAPL,01/10/2025,06/10/2025,${dollars(proceedsCents)},${dollars(basisCents)},${digitalBox ? "G" : "A"}`;
        const bLines = [
          "1099-B,Header,DataDiscriminator,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box",
          ...(nestedTrade ? [`1099-B,Data,Order,${tail}`] : []),
          `1099-B,Data,Trade,${tail}`,
          "1099-B,Total,,,,,1.00,1.00,",
        ];
        const divLines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(dividendCents)},CA`];

        const alone = parseBoth(bLines.join("\n"));
        const mixed = parseBoth((divFirst ? [...divLines, ...bLines] : [...bLines, ...divLines]).join("\n"));

        expect(alone.capitalLots).toHaveLength(1);
        expect(alone.capitalLots[0]).toMatchObject({ proceedsCents, costBasisCents: basisCents });
        expect(withoutIds(mixed.capitalLots)).toEqual(withoutIds(alone.capitalLots));
        expect(mixed.warnings).toHaveLength(alone.warnings.length);
        expect(mixed.form1099Divs).toHaveLength(1);
        expect(mixed.form1099Divs?.[0]).toMatchObject({ box1aOrdinaryDividendsCents: dividendCents });
      },
    });
  });

  it("property: warns exactly when Box 2a does not cover Box 2b plus Box 2d, keeping the reported amounts", () => {
    runProperty({
      name: "consolidated-csv-capped-gain-boxes",
      runs: 40,
      baseSeed: 0x2b2d_002a,
      generate: (rng) => {
        const box2b = rng.pick([0, rng.int(1, 50_000)]);
        const box2d = rng.pick([0, rng.int(1, 50_000)]);
        const box2a = rng.pick([0, box2b + box2d, Math.max(0, box2b + box2d - 1), rng.int(0, 100_000)]);
        return { box2a, box2b, box2d, blank2a: rng.bool(0.5) };
      },
      check: ({ box2a, box2b, box2d, blank2a }) => {
        const parsed = parseBoth(
          [
            "1099-DIV,PAYER NAME 1,ORDINARY DIV,TOTAL CAP GAIN,Box 2b,Box 2d",
            `1099-DIV,Fund,10.00,${box2a === 0 && blank2a ? "" : dollars(box2a)},${dollars(box2b)},${dollars(box2d)}`,
          ].join("\n"),
        );
        const uncovered = box2b + box2d > box2a;
        expect(parsed.warnings).toHaveLength(uncovered ? 1 : 0);
        if (uncovered) expect(parsed.warnings[0]).toMatch(/record 2.*Box 2b.*Box 2d.*Box 2a/);
        expect(parsed.form1099Divs?.[0]?.box2bUnrecap1250GainCents ?? 0).toBe(box2b);
        expect(parsed.form1099Divs?.[0]?.box2dCollectiblesGainCents ?? 0).toBe(box2d);
      },
    });
  });
});
