import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  it("does not count a field name mentioned only inside string literals as a read", () => {
    const root = mkdtempSync(join(tmpdir(), "schema-reach-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(
        join(root, "src", "a.ts"),
        [
          'export const a = "set phantomProseOnlyField to true";',
          "export const b = `still $" + "{1 + 1} phantomTemplateOnlyField text`;",
          "export const c = (x: { phantomRealReadField: number }) => x.phantomRealReadField;",
          "export const d = `v $" + "{[1].length} $" + "{c} phantomNestedExprField`;",
        ].join("\n"),
      );
      const schema = z.object({
        phantomProseOnlyField: z.boolean(),
        phantomTemplateOnlyField: z.boolean(),
        phantomRealReadField: z.number(),
        phantomNestedExprField: z.boolean(),
      });
      const names = findUnreadSchemaFields(root, schema).unread.map((entry) => entry.name);
      expect(names).toContain("phantomProseOnlyField");
      expect(names).toContain("phantomTemplateOnlyField");
      expect(names).toContain("phantomNestedExprField");
      expect(names).not.toContain("phantomRealReadField");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
