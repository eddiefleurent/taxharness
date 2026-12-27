import { describe, expect, it } from "vitest";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";

describe("ID 2026 provisional entry stays unconfirmed without a verbatim official source", () => {
  it("keeps ID provisional with no confirmation metadata", () => {
    expect(PROVISIONAL_2026_PARAMS.ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE.status).toBe("provisional");
    expect(PROVISIONAL_2026_PARAMS.ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE.sourceCitation).toBeUndefined();
  });
});
