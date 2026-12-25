import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

function seNetCents(profitCents: number): number {
  const raw = Math.floor((profitCents * 9235 + 5000) / 10000);
  return raw >= 40_000 ? raw : 0;
}

describe("W-2 Box 3 missing confirmable warning with Schedule SE tax", () => {
  it("property: fires confirmable W2_BOX3_MISSING_WITH_SE_TAX iff included W-2 has Box 1 > 0, Box 3 == 0, and owner SE OASDI base > 0", () => {
    runProperty({
      name: "W-2 Box 3 blank/zero with positive Schedule SE OASDI base",
      runs: 150,
      baseSeed: 0x05_2025_03,
      generate: (rng) => {
        const taxYear = rng.pick([2023, 2024, 2025, 2026] as const);
        const filingStatus = rng.pick(["single", "mfj"] as const);
        const oasdiBase = TAX_PARAMS[taxYear].federal.oasdiWageBaseCents;
        const primaryBox1 = rng.pick([0, d(rng.int(5_000, 180_000))]);
        const primaryBox3Mode = rng.pick(["zero", "partial", "full_cap"] as const);
        const primaryBox3 =
          primaryBox1 === 0
            ? 0
            : primaryBox3Mode === "zero"
              ? 0
              : primaryBox3Mode === "partial"
                ? Math.min(primaryBox1, oasdiBase - d(10_000))
                : oasdiBase;
        const primarySchC = rng.pick([0, d(300), d(rng.int(1_000, 80_000))]);
        const spouseSchC = filingStatus === "mfj" ? rng.pick([0, d(rng.int(1_000, 50_000))]) : 0;
        return { taxYear, filingStatus, oasdiBase, primaryBox1, primaryBox3, primarySchC, spouseSchC };
      },
      check: ({ taxYear, filingStatus, oasdiBase, primaryBox1, primaryBox3, primarySchC }) => {
        const draft = {
          taxYear,
          filingStatus,
          state: "TX" as const,
          roundingMode: "cents" as const,
          w2s: [
            {
              id: "w2-p",
              employer: "Example Co",
              owner: "primary" as const,
              box1WagesCents: primaryBox1,
              box2FedWithheldCents: 0,
              box3SsWagesCents: primaryBox3,
            },
          ],
          scheduleCOwner: "primary" as const,
          scheduleCNetProfitCents: primarySchC,
        };
        const result = calculateReturn(draft);
        const primaryOasdiBase = Math.min(seNetCents(primarySchC), Math.max(0, oasdiBase - primaryBox3));
        const shouldWarn = primaryBox1 > 0 && primaryBox3 === 0 && primaryOasdiBase > 0;
        const warns = result.warnings.filter((w) => w.code === "W2_BOX3_MISSING_WITH_SE_TAX");
        expect(warns.length > 0).toBe(shouldWarn);
        expect(result.invariants).toEqual([]);
        const readiness = filingReadiness(draft, result);
        const reason = readiness.reasons.find((r) => r.code === "W2_BOX3_MISSING_WITH_SE_TAX");
        expect(reason !== undefined).toBe(shouldWarn);
        if (shouldWarn) {
          expect(warns[0]?.target).toEqual({ group: "w2s", index: 0, field: "box3SsWagesCents" });
          expect(reason?.confirmable).toBe(true);
          const confirmed = filingReadiness({ ...draft, reviewedWarnings: ["W2_BOX3_MISSING_WITH_SE_TAX"] }, result);
          expect(confirmed.reasons.some((r) => r.code === "W2_BOX3_MISSING_WITH_SE_TAX")).toBe(false);
        }
      },
    });
  });

  it("is classified as confirmable and does not trigger when only the other spouse has SE earnings", () => {
    expect(warningReadinessPolicy("W2_BOX3_MISSING_WITH_SE_TAX")?.disposition).toBe("confirmable");
    const mfjCrossOwner = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      roundingMode: "cents",
      w2s: [
        { id: "w2-p", employer: "Example Co", owner: "primary", box1WagesCents: d(120_000), box2FedWithheldCents: 0, box3SsWagesCents: 0 },
      ],
      scheduleCOwner: "spouse",
      scheduleCNetProfitCents: d(25_000),
    });
    expect(mfjCrossOwner.warnings.some((w) => w.code === "W2_BOX3_MISSING_WITH_SE_TAX")).toBe(false);
    expect(mfjCrossOwner.invariants).toEqual([]);
  });
});
