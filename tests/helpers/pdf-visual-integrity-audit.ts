import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type TestContext } from "vitest";
import { type AuditPinnedTemplatesOptions, auditPinnedTemplates } from "../../scripts/verify/audit-pdf-visuals.js";

export const MAPPED_WARNING_BUDGET: Readonly<Record<string, number>> = {
  boundary_overflow: 6,
  degenerate_rect: 0,
  fill_failed: 0,
  shared_field_collision: 3,
  text_overflow: 0,
  widget_overlap: 0,
};

export function findBudgetExceedances(counts: Readonly<Record<string, number>>, budget: Readonly<Record<string, number>>): string[] {
  const exceedances: string[] = [];
  for (const [kind, count] of Object.entries(counts).sort()) {
    const allowed = budget[kind] ?? 0;
    if (count > allowed) exceedances.push(`${kind}: ${count} > budget ${allowed}`);
  }
  return exceedances;
}

export async function assertPinnedTemplatesAudit(ctx: TestContext, options?: AuditPinnedTemplatesOptions): Promise<void> {
  const result = await auditPinnedTemplates(process.cwd(), options);
  if (result.templatesAudited === 0) {
    ctx.skip("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    return;
  }
  expect(result.templatesDiscovered).toBeGreaterThan(0);
  if (existsSync(resolve(process.cwd(), "assets/forms/2025"))) {
    expect(result.templatesMissing).toBe(0);
    expect(result.templatesAudited).toBe(result.templatesDiscovered);
  }
  expect(result.totalWidgets).toBeGreaterThan(0);
  expect(result.totalFields).toBeGreaterThan(0);
  const fatalSummary = result.fatalDefects.slice(0, 10).map((item) => `${item.kind} ${item.template} ${item.fieldName}: ${item.detail}`);
  expect(result.fatalDefects, fatalSummary.join("\n")).toEqual([]);
  expect(result.defects.filter((item) => item.kind === "blank_required")).toEqual([]);
  expect(result.zeroMappedTemplates).toEqual([]);
  expect(findBudgetExceedances(result.mappedWarningCounts, MAPPED_WARNING_BUDGET)).toEqual([]);
  expect(result.perTemplate.every((item) => item.pages > 0)).toBe(true);
}
