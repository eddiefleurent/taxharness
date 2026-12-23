import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ExportMode, ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { NARROW_VIEWPORT_QUERY, useNarrowViewport } from "../../src/ui/workbench/use-narrow-viewport.js";

function renderBar(draft: boolean, exportMode: ExportMode, hasReturn = true): string {
  return renderToStaticMarkup(
    createElement(ReturnBar, {
      state: "NC",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      loading: false,
      hasReturn,
      hasResult: hasReturn,
      exportMode,
      busy: null,
      draft,
      onOptionsChange: () => undefined,
      onExport: () => undefined,
      onExport8949: () => undefined,
    }),
  );
}

function NarrowProbe() {
  return createElement("span", { "data-narrow": String(useNarrowViewport()) });
}

describe("narrow-screen workbench chrome", () => {
  it("pairs the blocked filing PDF button with a compact status disclosure that only blocked returns get", () => {
    const blocked = renderBar(true, "ready");
    expect(blocked).toContain('data-testid="export-blocked-pill"');
    expect(blocked).toContain("<summary>Filing PDF blocked</summary>");
    expect(blocked).toContain("Resolve the readiness items in Review to unlock PDF export.");
    expect(blocked).toMatch(/class="[^"]*export-filing-blocked[^"]*"[^>]*data-testid="export-filing-pdf"/);
    expect(renderBar(true, "summary")).toContain("<summary>Transfer Sheet PDF blocked</summary>");
    const ready = renderBar(false, "ready");
    expect(ready).not.toContain("export-blocked-pill");
    expect(ready).not.toContain("export-filing-blocked");
    expect(renderBar(true, "ready", false)).not.toContain("export-blocked-pill");
  });

  it("treats server renders as desktop and watches the 640px breakpoint", () => {
    expect(NARROW_VIEWPORT_QUERY).toBe("(max-width: 640px)");
    expect(renderToStaticMarkup(createElement(NarrowProbe))).toBe('<span data-narrow="false"></span>');
  });
});
