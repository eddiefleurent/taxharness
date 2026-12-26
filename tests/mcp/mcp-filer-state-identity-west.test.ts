import { describe } from "vitest";
import { type StateCase, verifyStateIdentityCase, WEST_STATE_CASES } from "../helpers/mcp-filer-state-identity-harness.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

describe("state filer identity auto-fill over real 2025 PDFs (west)", () => {
  test.each(WEST_STATE_CASES)(
    "$key fills primary identity on single and spouse identity only on MFJ with no hand-fill warnings",
    async (stateCase: StateCase) => {
      await verifyStateIdentityCase(stateCase);
    },
    120_000,
  );
});
