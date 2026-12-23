import { describe, expect, it } from "vitest";
import { RecordIdentityShape } from "../../src/ai/native-pdf/native-pdf-schema-info-returns.js";
import { runProperty } from "../helpers/property-harness.js";

describe("property: masked accountLast4 strips x/X mask characters", () => {
  it("normalizes x/X and other mask prefixes to the unmasked suffix", () => {
    runProperty({
      name: "native-account-last4-x-masks",
      runs: 60,
      baseSeed: 0x1099_0044,
      generate: (rng) => ({
        suffix: `${rng.int(1, 9999)}`,
        mask: rng.pick(["x", "X", "xx", "XX", "XXXX", "***", "•", "x*X"]),
        pad: rng.pick(["", "-", " "]),
      }),
      check: ({ suffix, mask, pad }) => {
        const raw = `${mask}${pad}${suffix}`;
        const parsed = RecordIdentityShape.accountLast4.parse(raw);
        expect(parsed).toBe(raw.length === 4 && /^[Xx]\d{3}$/.test(raw) ? raw : suffix);
      },
    });
  });

  it("matches unmasked and masked copies through native identity parsing", () => {
    for (const [masked, expected] of [
      ["x123", "x123"],
      ["X123", "X123"],
      ["****X123", "X123"],
      ["XXXX1234", "1234"],
      ["XXXX12", "12"],
      ["****5678", "5678"],
      ["••6789", "6789"],
      ["-5432", "5432"],
    ] as const) {
      expect(RecordIdentityShape.accountLast4.parse(masked)).toBe(expected);
    }
  });
});
