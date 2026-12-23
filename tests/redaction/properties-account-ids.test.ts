import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { maskAccountId, maskedCopyOf, restoreMaskedAccountIds } from "../../src/redaction/index.js";

const alphanumeric = fc.constantFrom(..."abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ0123456789");
const separator = fc.constantFrom("", " ", "-", "/");
const shortId = fc
  .array(fc.tuple(alphanumeric, separator), { minLength: 1, maxLength: 4 })
  .map((pairs) => pairs.map(([character, gap]) => `${character}${gap}`).join(""));

describe("account id masking", () => {
  it("never echoes any character of an account id with four or fewer letters and digits", () => {
    fc.assert(
      fc.property(shortId, (accountId) => {
        const masked = maskAccountId(accountId);
        expect(masked).toBe("****");
        expect(maskedCopyOf({ accountId })?.accountId).toBe("****");
      }),
    );
  });

  it("is stable when applied again and leaves already truncated forms alone", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 24 }), (accountId) => {
        const once = maskAccountId(accountId);
        expect(maskAccountId(once)).toBe(once);
      }),
    );
    for (const value of ["", "****", "****9", "*1234", "...1234", "…1234", "•••• 1234"]) expect(maskAccountId(value)).toBe(value);
  });

  it("restores the stored account id when a masked row is saved back", () => {
    fc.assert(
      fc.property(fc.oneof(shortId, fc.stringMatching(/^[0-9]{5,17}$/)), (accountId) => {
        const stored = { capitalLots: [{ id: "lot", accountId }] };
        const next = { capitalLots: [{ id: "lot", accountId: maskAccountId(accountId) }] };
        expect(restoreMaskedAccountIds(stored, next)).toEqual(stored);
      }),
    );
  });
});
