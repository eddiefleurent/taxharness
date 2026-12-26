import { expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

it.each(["123-45-6789", "Bearer synthetic-secret", "Jordan Example"])("never echoes an unknown document key (%s)", async (key) => {
  const result = await dispatchLocalSubmitExtraction({ documents: [{ [key]: true }] });
  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("documents[0]");
  expect(JSON.stringify(result)).not.toContain(key);
});
