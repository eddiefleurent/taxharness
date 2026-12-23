import { describe, expect, it } from "vitest";
import { createBlankReturnInput } from "../../src/ui/draft/return-state.js";

describe("blank return initialization", () => {
  it("initializes all info-return arrays in createBlankReturnInput", () => {
    const blank = createBlankReturnInput({ taxYear: 2025, filingStatus: "single", state: "CA", roundingMode: "cents" });
    expect(blank.form1099Gs).toEqual([]);
    expect(blank.form1099Ks).toEqual([]);
    expect(blank.formW2Gs).toEqual([]);
    expect(blank.form1098Es).toEqual([]);
    expect(blank.form1099SAs).toEqual([]);
    expect(blank.ssa1099s).toEqual([]);
  });
});
