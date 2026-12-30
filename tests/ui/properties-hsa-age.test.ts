import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { HsaFields } from "../../src/ui/review/BreakAdjustmentSections.js";

it.each([
  [60, 54, true, false],
  [54, 55, false, true],
  [undefined, 55, false, true],
  [60, undefined, true, false],
  [undefined, undefined, false, false],
] as const)("shows the effective HSA age boxes for ages %s and %s", (primaryAge, spouseAge, primary, spouse) => {
  const html = renderToStaticMarkup(
    createElement(HsaFields, {
      input: {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        primaryAge,
        spouseAge,
        hsa: { coverage: "self", spouseCoverage: "self" },
      },
      onChange: () => undefined,
    }),
  );
  for (const [owner, checked] of Object.entries({ primary, spouse })) {
    const box = html.match(new RegExp(`<input[^>]*data-testid="breaks-hsa-${owner}-age55"[^>]*>`))?.[0];
    expect(box).toContain('type="checkbox"');
    expect(box?.includes("checked=")).toBe(checked);
    expect(box?.includes("disabled=")).toBe((owner === "primary" ? primaryAge : spouseAge) !== undefined);
  }
});

it.each([
  ["primary", "age55OrOlder", "self"],
  ["spouse", "spouseAge55OrOlder", "self"],
  ["spouse", "spouseAge55OrOlder", undefined],
] as const)("keeps a conflicting saved %s age box clearable (%s, spouse coverage %s)", (owner, field, spouseCoverage) => {
  const render = (saved: boolean) =>
    renderToStaticMarkup(
      createElement(HsaFields, {
        input: {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          primaryAge: 54,
          spouseAge: 54,
          hsa: { coverage: "self", spouseCoverage, ...(saved && { [field]: true }) },
        },
        onChange: () => undefined,
      }),
    ).match(new RegExp(`<input[^>]*data-testid="breaks-hsa-${owner}-age55"[^>]*>`))?.[0];
  const stale = render(true);
  expect(stale).toContain("checked=");
  expect(stale).not.toContain("disabled=");
  const cleared = render(false);
  expect(cleared?.includes("checked=") ?? false).toBe(false);
  if (cleared) expect(cleared).toContain("disabled=");
});
