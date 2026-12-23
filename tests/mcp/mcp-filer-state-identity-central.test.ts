import { describe, it } from "vitest";
import { CENTRAL_STATE_CASES, type StateCase, verifyStateIdentityCase } from "../helpers/mcp-filer-state-identity-harness.js";

describe("state filer identity auto-fill over real 2025 PDFs (central)", () => {
  it.each(CENTRAL_STATE_CASES)(
    "$key fills primary identity on single and spouse identity only on MFJ with no hand-fill warnings",
    async (stateCase: StateCase) => {
      await verifyStateIdentityCase(stateCase);
    },
    120_000,
  );
});
