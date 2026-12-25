import { describe, expect, it } from "vitest";
import { z } from "zod";
import { collectSchemaFields, findUnreadSchemaFields } from "../../scripts/lint/lint-schema-reachability.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

describe("lint-schema-reachability", () => {
  it("passes with zero unread fields on TaxReturnInputSchema", () => {
    const result = findUnreadSchemaFields(process.cwd(), TaxReturnInputSchema);
    expect(result.totalFieldPaths).toBeGreaterThanOrEqual(1900);
    expect(result.unread).toEqual([]);
  });

  it("detects an injected unread nested schema field unless explicitly allowlisted", () => {
    const injectedSchema = z.object({ nested: z.object({ totallyUnreadPhantomComplianceFlag999: z.boolean().default(false) }) });
    const collected = collectSchemaFields(injectedSchema);
    expect(collected.some((entry) => entry.name === "totallyUnreadPhantomComplianceFlag999")).toBe(true);

    const flagged = findUnreadSchemaFields(process.cwd(), injectedSchema);
    expect(flagged.unread.map((entry) => entry.name)).toContain("totallyUnreadPhantomComplianceFlag999");

    const allowlisted = findUnreadSchemaFields(process.cwd(), injectedSchema, new Set(["totallyUnreadPhantomComplianceFlag999"]));
    expect(allowlisted.unread.map((entry) => entry.name)).not.toContain("totallyUnreadPhantomComplianceFlag999");
  });
});
