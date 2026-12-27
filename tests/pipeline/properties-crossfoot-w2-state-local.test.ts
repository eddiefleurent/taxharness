import { describe, expect, it } from "vitest";
import { crossfootBoxes } from "../../src/pipeline/crossfoot.js";
import { runProperty } from "../helpers/property-harness.js";

describe("W-2 state and local withholding crossfoot properties", () => {
  it("flags W-2 state withholding exceeding printed state wages or federal Box 1 wages when Box 16 is omitted", () => {
    runProperty({
      name: "w2 state withholding exceeds wages",
      runs: 50,
      baseSeed: 0x57a7_e001,
      generate: (rng) => {
        const wages = rng.int(100_00, 250_000_00);
        const excess = rng.int(1, 50_000_00);
        return { wages, withheld: wages + excess, omitBox16: rng.bool(0.5) };
      },
      check: ({ wages, withheld, omitBox16 }) => {
        const findings = crossfootBoxes({
          w2s: [
            {
              box1WagesCents: wages,
              states: [{ box15State: "CA", ...(omitBox16 ? {} : { box16StateWagesCents: wages }), box17StateWithheldCents: withheld }],
            },
          ],
        });
        expect(findings.some((f) => f.path === "w2s[0]" && f.message.includes("state withholding"))).toBe(true);
      },
    });
  });

  it("flags W-2 state or local withholding when both state/local wages and Box 1 wages are missing, while accepting valid W-2s", () => {
    runProperty({
      name: "w2 state and local withholding bounds",
      runs: 50,
      baseSeed: 0x57a7_e002,
      generate: (rng) => {
        const wages = rng.int(10_000_00, 300_000_00);
        const stateWh = rng.int(0, Math.floor(wages * 0.15));
        const localWh = rng.int(0, Math.floor(wages * 0.05));
        return { wages, stateWh, localWh, omitBox16: rng.bool(0.3), omitBox18: rng.bool(0.3) };
      },
      check: ({ wages, stateWh, localWh, omitBox16, omitBox18 }) => {
        const valid = crossfootBoxes({
          w2s: [
            {
              box1WagesCents: wages,
              states: [{ box15State: "NY", ...(omitBox16 ? {} : { box16StateWagesCents: wages }), box17StateWithheldCents: stateWh }],
              locals: [
                { box20LocalityName: "NYC", ...(omitBox18 ? {} : { box18LocalWagesCents: wages }), box19LocalWithheldCents: localWh },
              ],
            },
          ],
        });
        expect(valid).toEqual([]);

        if (stateWh > 0) {
          const anchorlessState = crossfootBoxes({ w2s: [{ states: [{ box15State: "CA", box17StateWithheldCents: stateWh }] }] });
          expect(anchorlessState.some((f) => f.path === "w2s[0]" && f.message.includes("state withholding"))).toBe(true);
        }

        if (localWh > 0) {
          const swappedLocal = crossfootBoxes({
            w2s: [
              {
                box1WagesCents: wages,
                locals: [{ box20LocalityName: "NYC", box18LocalWagesCents: localWh, box19LocalWithheldCents: wages }],
              },
            ],
          });
          expect(swappedLocal.some((f) => f.path === "w2s[0]" && f.message.includes("local withholding"))).toBe(true);
        }
      },
    });
  });

  it("ignores voided W-2 records for state and local withholding crossfooting", () => {
    const findings = crossfootBoxes({
      w2s: [
        {
          voided: true,
          box1WagesCents: 100_00,
          states: [{ box15State: "CA", box16StateWagesCents: 100_00, box17StateWithheldCents: 500_00 }],
          locals: [{ box20LocalityName: "NYC", box18LocalWagesCents: 100_00, box19LocalWithheldCents: 500_00 }],
        },
      ],
    });
    expect(findings).toEqual([]);
  });
});
