import { describe, expect, it } from "vitest";
import { checkModes, missingPaths, render } from "../../scripts/verify/check-active-docs.js";
import { MCP_TOOLS, readMcpResource } from "../../src/mcp/core/server.js";

describe("active documentation", () => {
  it("resolves live source citations, sibling and parent links, ignoring URLs and wildcards", () => {
    const files = new Set(["src/tax/core/schemas.ts", "docs/PRIVACY.md"]);
    const text = [
      "`src/tax/core/schemas.ts:35` and [schema](../src/tax/core/schemas.ts#L4)",
      "[privacy](PRIVACY.md) [schema](/src/tax/core/schemas.ts)",
      "https://example.org/src/retired.ts and `tests/properties*.test.ts`",
      "See src/redaction/retired.ts. [old](../scripts/not-here.ts#section)",
      "[wrong relative root](src/tax/core/schemas.ts)",
    ].join("\n");
    expect(missingPaths("docs/CONTRIBUTING.md", text, files)).toEqual([
      "docs/CONTRIBUTING.md:4: missing src/redaction/retired.ts",
      "docs/CONTRIBUTING.md:4: missing scripts/not-here.ts",
      "docs/CONTRIBUTING.md:5: missing docs/src/tax/core/schemas.ts",
    ]);
  });
  it("rejects a same-size HTTP permission swap and duplicate local tools", () => {
    const resource = readMcpResource("taxharness://catalog");
    if (!resource.ok) throw new Error("no catalog");
    const local: string[] = JSON.parse(resource.content.text).tools;
    const http = MCP_TOOLS.map((t) => t.name);
    expect(() => checkModes(http, local)).not.toThrow();
    expect(() => checkModes([...http.slice(1), "taxharness_workspace_open"], local)).toThrow();
    expect(() => checkModes(http, [...local.slice(1), "taxharness_workspace_open"])).toThrow();
  });
  it("rewrites just one delimited table and refuses ambiguous markers", () => {
    const original = "before\n<!-- BEGIN generated MCP capabilities -->\nold\n<!-- END generated MCP capabilities -->\nafter";
    const fresh = render(original, "new");
    expect(fresh).toBe(original.replace("old", "new"));
    expect(render(fresh, "new")).toBe(fresh);
    expect(() => render(original + original, "new")).toThrow("Expected one MCP");
    expect(() => render("missing", "new")).toThrow("Expected one MCP");
  });
  it("omits UI bridge tools and step 7 in headless mode while preserving HTTP and non-headless stdio", () => {
    const httpCatalog = readMcpResource("taxharness://catalog");
    const stdioCatalog = readMcpResource("taxharness://catalog", true, false);
    const headlessCatalog = readMcpResource("taxharness://catalog", true, true);
    if (!httpCatalog.ok || !stdioCatalog.ok || !headlessCatalog.ok) throw new Error("missing catalog");
    expect(httpCatalog.content.text).toContain("taxharness_ui_bridge_start");
    expect(stdioCatalog.content.text).toContain("taxharness_ui_bridge_stop");
    expect(headlessCatalog.content.text).not.toContain("taxharness_ui_bridge_");
    const stdioGuide = readMcpResource("taxharness://guides/workspace", true, false);
    const headlessGuide = readMcpResource("taxharness://guides/workspace", true, true);
    if (!stdioGuide.ok || !headlessGuide.ok) throw new Error("missing workspace guide");
    expect(stdioGuide.content.text).toContain("taxharness_ui_bridge_start");
    expect(stdioGuide.content.text).toContain("8. If asked for live review");
    expect(headlessGuide.content.text).not.toContain("taxharness_ui_bridge_");
    expect(headlessGuide.content.text).not.toContain("8. If asked for live review");
  });
});
