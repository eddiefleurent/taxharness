import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { taxInputJsonSchema } from "../../src/mcp/core/input-diagnostics.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const NOW = "2026-05-01T00:00:00.000Z";
const bases: string[] = [];
function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-dogfood-hub-")));
  bases.push(base);
  return join(base, "ws");
}
afterEach(() => {
  for (const base of bases) rmSync(base, { recursive: true, force: true });
  bases.length = 0;
});

async function hub(root: string, name: string, args: Record<string, unknown>) {
  const result = await dispatchWorkspaceTool(name, args, { root, now: () => NOW });
  const payload: unknown = JSON.parse(result.content[0]?.text ?? "{}");
  return { isError: result.isError === true, payload };
}
const Household = z.object({ household: z.object({ id: z.string(), label: z.string() }) });
const Entry = z.object({ workspaceId: z.string(), revision: z.number(), workspaceRevision: z.number() });
const Listing = z.object({ households: z.array(z.object({ returns: z.array(Entry) })) });
const listedHead = async (root: string, workspaceId: string) =>
  Listing.parse((await hub(root, "taxharness_hub_list", {})).payload)
    .households.flatMap((household) => household.returns)
    .find((entry) => entry.workspaceId === workspaceId)?.workspaceRevision;

describe("taxharness_hub_manage create_household labels", () => {
  it("accepts label or householdLabel and refuses conflicting values without creating anything", async () => {
    for (const args of [{ label: "Home" }, { householdLabel: "Home" }, { label: "Home", householdLabel: "Home" }]) {
      const created = await hub(tempRoot(), "taxharness_hub_manage", { action: "create_household", ...args });
      expect(created.isError).toBe(false);
      expect(Household.parse(created.payload).household.label).toBe("Home");
    }
    const root = tempRoot();
    const conflict = await hub(root, "taxharness_hub_manage", { action: "create_household", label: "Home", householdLabel: "Cabin" });
    expect(conflict.isError).toBe(true);
    expect((await hub(root, "taxharness_hub_list", {})).payload).toMatchObject({ households: [] });
    expect((await hub(root, "taxharness_hub_manage", { action: "create_household" })).isError).toBe(true);
  });
});

describe("taxharness_hub_manage workspaceRevision", () => {
  it("returns the same workspaceRevision that taxharness_hub_list reports for every new return", async () => {
    const root = tempRoot();
    const input = { taxYear: 2024, filingStatus: "single", state: "NC", w2s: [] };
    const manage = async (args: Record<string, unknown>) =>
      z.object({ entry: Entry }).parse((await hub(root, "taxharness_hub_manage", args)).payload).entry;
    const original = await manage({ action: "create_return", householdLabel: "Home", taxYear: 2024, label: "2024", input });
    const amendment = await manage({ action: "create_amendment", workspace: original.workspaceId });
    const rolled = await manage({ action: "roll_forward", workspace: original.workspaceId });
    for (const entry of [original, amendment, rolled]) expect(entry.workspaceRevision).toBe(await listedHead(root, entry.workspaceId));
  });
});

describe("California HSA add-back placement", () => {
  it("reports the add-back as a Line 16 addition that raises California AGI, never under Line 14", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000 }), fc.integer({ min: 0, max: 2_000 }), (directDollars, employerDollars) => {
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2024,
            filingStatus: "single",
            state: "CA",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Example Employer",
                box1WagesCents: 9_000_000,
                box2FedWithheldCents: 0,
                box12: [{ code: "W", amountCents: employerDollars * 100 }],
              },
            ],
            hsa: { coverage: "self", directContributionsCents: directDollars * 100, eligibleMonths: 12 },
          }),
        );
        const order = result.state.lines.map((line) => line.line);
        const cents = (id: string) => result.state.lines.find((line) => line.line === id)?.amountCents ?? Number.NaN;
        expect(order).not.toContain("14a");
        expect(order.indexOf("16a")).toBe(order.indexOf("16") + 1);
        expect(cents("16a")).toBe((directDollars + employerDollars) * 100);
        expect(cents("17") - cents("13")).toBe(cents("16a") - cents("14"));
      }),
      { numRuns: 25 },
    );
  });
});

const Validation = z.object({
  blockingReasons: z.array(z.object({ code: z.string(), fieldPath: z.string().optional() })),
  manualSteps: z.array(z.object({ code: z.string(), fieldPath: z.string().optional() })),
});
const openItems = (input: Record<string, unknown>) => {
  const result = dispatchToolCall("taxharness_validate", { input });
  const payload: unknown = JSON.parse(result.content[0]?.text ?? "{}");
  expect(payload).toMatchObject({ ok: true, issues: [] });
  const parsed = Validation.parse(payload);
  return [...parsed.blockingReasons, ...parsed.manualSteps];
};
const Node = z.object({ properties: z.record(z.string(), z.unknown()).optional(), anyOf: z.array(z.unknown()).optional() });
const childOf = (schema: unknown, key: string): unknown => {
  const node = Node.parse(schema);
  return node.properties?.[key] ?? node.anyOf?.map((alt) => childOf(alt, key)).find((found) => found !== undefined);
};

const w2 = { id: "w1", owner: "primary", employer: "Example Employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 };
const base = { taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2] };
const kiddie = { ...base, w2s: [], form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: 3_000_000 }] };
const BLOCKERS = [
  {
    code: "W2_CODE_W_HSA_COVERAGE_MISSING",
    fieldPath: "hsa",
    blocked: { ...base, w2s: [{ ...w2, box12: [{ code: "W", amountCents: 100_000 }] }] },
    fix: { hsa: { coverage: "self", eligibleMonths: 12 } },
  },
  {
    code: "FORM_1099G_STATE_REFUND_REVIEW",
    fieldPath: "priorYearStateRefundWorksheet",
    blocked: { ...base, form1099Gs: [{ id: "g1", payerName: "Example State", box2StateLocalRefundCents: 50_000 }] },
    fix: { priorYearStateRefundWorksheet: { itemizedDeductions: false } },
  },
  {
    code: "FORM_8615_PARENT_INFO_MISSING",
    fieldPath: "form8615",
    blocked: { ...kiddie, form8615: { childSubjectToKiddieTax: true, parentTaxableIncomeCents: 10_000_000 } },
    fix: { form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: 10_000_000 } },
  },
  {
    code: "FORM_8615_SIBLING_PREFERENTIAL_REVIEW",
    fieldPath: "form8615.otherChildrenPreferentialIncome",
    blocked: {
      ...kiddie,
      form8615: {
        childSubjectToKiddieTax: true,
        parentFilingStatus: "mfj",
        parentTaxableIncomeCents: 10_000_000,
        otherChildrenNetUnearnedIncomeCents: 100_000,
      },
    },
    fix: {
      form8615: {
        childSubjectToKiddieTax: true,
        parentFilingStatus: "mfj",
        parentTaxableIncomeCents: 10_000_000,
        otherChildrenNetUnearnedIncomeCents: 100_000,
        otherChildrenPreferentialIncome: {
          qualifiedDividendsCents: 0,
          netCapitalGainCents: 0,
          rate28GainCents: 0,
          unrecapturedSection1250GainCents: 0,
        },
      },
    },
  },
];

describe("blocker field paths", () => {
  it.each(BLOCKERS)("$code names a schema field whose completion clears it", ({ code, fieldPath, blocked, fix }) => {
    expect(openItems(blocked).find((item) => item.code === code)?.fieldPath).toBe(fieldPath);
    expect(fieldPath.split(".").reduce(childOf, taxInputJsonSchema())).toEqual(expect.any(Object));
    expect(openItems({ ...blocked, ...fix }).map((item) => item.code)).not.toContain(code);
  });
});
