import { describe, expect, it } from "vitest";
import { createBlankReturnInput } from "../../src/ui/draft/return-state.js";
import { buildIngestForm } from "../../src/ui/upload/ingest-request.js";

describe("unconfirmed return profile guards", () => {
  it("guards createBlankReturnInput and buildIngestForm against unconfirmed profile values", () => {
    expect(() => createBlankReturnInput({ taxYear: 2025, filingStatus: null, state: "CA", roundingMode: "cents" })).toThrow(
      "Confirm filing status and resident state",
    );
    expect(() => createBlankReturnInput({ taxYear: 2025, filingStatus: "single", state: null, roundingMode: "cents" })).toThrow(
      "Confirm filing status and resident state",
    );
    expect(() => buildIngestForm({ taxYear: 2025, filingStatus: null, state: "CA" }, { primary: "", spouse: "" }, [])).toThrow(
      "Confirm filing status and resident state",
    );
    expect(() => buildIngestForm({ taxYear: 2025, filingStatus: "single", state: "" }, { primary: "", spouse: "" }, [])).toThrow(
      "Confirm filing status and resident state",
    );
  });
});
