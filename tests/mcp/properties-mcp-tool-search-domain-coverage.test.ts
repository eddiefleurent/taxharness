import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { searchTools } from "../../src/mcp/tool-discovery.js";

const HEADLESS_TOOLS = resolveStdioTools(true);
const FULL_TOOLS = resolveStdioTools(false);

type DomainCase = readonly [query: string, expectedAny: readonly string[]];
type CollisionCase = readonly [query: string, expectedTop: readonly string[], forbiddenTop: readonly string[]];

function matchNames(headless: boolean, query: string, limit = 10, category?: string): string[] {
  const pool = headless ? HEADLESS_TOOLS : FULL_TOOLS;
  const structured = searchTools(pool, category ? { query, category } : { query }).structuredContent;
  const matches = structured && Array.isArray(structured.matches) ? structured.matches : [];
  return matches
    .map((entry: { name?: unknown }) => (typeof entry.name === "string" ? entry.name : ""))
    .filter((name) => name.length > 0)
    .slice(0, limit);
}

const CORE_CALC_TOOLS = ["taxharness_calculate", "taxharness_template"] as const;
const OBBB_TOOLS = ["taxharness_calculate", "taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"] as const;
const INTAKE_TOOLS = ["taxharness_ingest_files", "taxharness_submit_extraction"] as const;
const FILING_TOOLS = ["taxharness_filing_packet", "taxharness_filing_plan"] as const;

const MODELED_DOMAIN_CASES: readonly DomainCase[] = [
  ["obbb", OBBB_TOOLS],
  ["obbba", OBBB_TOOLS],
  ["schedule 1-a", OBBB_TOOLS],
  ["schedule 1a", OBBB_TOOLS],
  ["1-a", OBBB_TOOLS],
  ["no tax on tips", OBBB_TOOLS],
  ["tips deduction", OBBB_TOOLS],
  ["qualified tips", OBBB_TOOLS],
  ["overtime", OBBB_TOOLS],
  ["no tax on overtime", OBBB_TOOLS],
  ["auto loan interest", OBBB_TOOLS],
  ["car loan interest", OBBB_TOOLS],
  ["senior deduction", OBBB_TOOLS],
  ["non-itemizer charitable", OBBB_TOOLS],
  ["1116", CORE_CALC_TOOLS],
  ["2106", CORE_CALC_TOOLS],
  ["2441", CORE_CALC_TOOLS],
  ["2555", CORE_CALC_TOOLS],
  ["3903", CORE_CALC_TOOLS],
  ["4137", CORE_CALC_TOOLS],
  ["4562", CORE_CALC_TOOLS],
  ["461", CORE_CALC_TOOLS],
  ["4684", CORE_CALC_TOOLS],
  ["4797", CORE_CALC_TOOLS],
  ["4952", CORE_CALC_TOOLS],
  ["5329", CORE_CALC_TOOLS],
  ["5695", CORE_CALC_TOOLS],
  ["6198", CORE_CALC_TOOLS],
  ["6251", CORE_CALC_TOOLS],
  ["6252", CORE_CALC_TOOLS],
  ["6781", CORE_CALC_TOOLS],
  ["7203", CORE_CALC_TOOLS],
  ["7206", CORE_CALC_TOOLS],
  ["8283", CORE_CALC_TOOLS],
  ["8396", CORE_CALC_TOOLS],
  ["8582", CORE_CALC_TOOLS],
  ["8606", CORE_CALC_TOOLS],
  ["Form 8606", CORE_CALC_TOOLS],
  ["8615", CORE_CALC_TOOLS],
  ["8801", CORE_CALC_TOOLS],
  ["8812", CORE_CALC_TOOLS],
  ["8815", CORE_CALC_TOOLS],
  ["8824", CORE_CALC_TOOLS],
  ["8839", CORE_CALC_TOOLS],
  ["8853", CORE_CALC_TOOLS],
  ["8863", CORE_CALC_TOOLS],
  ["8880", CORE_CALC_TOOLS],
  ["8915-f", CORE_CALC_TOOLS],
  ["8919", CORE_CALC_TOOLS],
  ["8938", CORE_CALC_TOOLS],
  ["8958", CORE_CALC_TOOLS],
  ["8959", CORE_CALC_TOOLS],
  ["8960", CORE_CALC_TOOLS],
  ["8962", CORE_CALC_TOOLS],
  ["Form 8962", CORE_CALC_TOOLS],
  ["8995-a", CORE_CALC_TOOLS],
  ["8997", CORE_CALC_TOOLS],
  ["982", CORE_CALC_TOOLS],
  ["4868", FILING_TOOLS],
  ["1040-v", ["taxharness_filing_packet"]],
  ["1040-es", [...CORE_CALC_TOOLS, ...FILING_TOOLS]],
  ["schedule r", [...CORE_CALC_TOOLS, "taxharness_explain_line"]],
  ["5498", INTAKE_TOOLS],
  ["5498-sa", INTAKE_TOOLS],
  ["feie", CORE_CALC_TOOLS],
  ["fbar", [...CORE_CALC_TOOLS, "taxharness_filing_plan"]],
  ["fatca", [...CORE_CALC_TOOLS, "taxharness_filing_plan"]],
  ["niit", CORE_CALC_TOOLS],
  ["additional medicare", CORE_CALC_TOOLS],
  ["amt", CORE_CALC_TOOLS],
  ["alternative minimum tax", CORE_CALC_TOOLS],
  ["nanny tax", CORE_CALC_TOOLS],
  ["like-kind exchange", CORE_CALC_TOOLS],
  ["1031 exchange", CORE_CALC_TOOLS],
  ["at-risk", CORE_CALC_TOOLS],
  ["nol", CORE_CALC_TOOLS],
  ["depreciation", CORE_CALC_TOOLS],
  ["bonus depreciation", CORE_CALC_TOOLS],
  ["backdoor roth", CORE_CALC_TOOLS],
  ["roth conversion", CORE_CALC_TOOLS],
  ["rmd", CORE_CALC_TOOLS],
  ["early withdrawal", CORE_CALC_TOOLS],
  ["aca", CORE_CALC_TOOLS],
  ["marketplace", CORE_CALC_TOOLS],
  ["child care", CORE_CALC_TOOLS],
  ["eitc", CORE_CALC_TOOLS],
  ["aotc", CORE_CALC_TOOLS],
  ["tuition", CORE_CALC_TOOLS],
  ["mortgage interest", CORE_CALC_TOOLS],
  ["salt", CORE_CALC_TOOLS],
  ["property tax", CORE_CALC_TOOLS],
  ["medical expenses", CORE_CALC_TOOLS],
  ["kiddie tax", CORE_CALC_TOOLS],
  ["community property", CORE_CALC_TOOLS],
  ["qsbs", CORE_CALC_TOOLS],
  ["opportunity zone", CORE_CALC_TOOLS],
  ["straddles", CORE_CALC_TOOLS],
  ["alimony", CORE_CALC_TOOLS],
  ["gambling", CORE_CALC_TOOLS],
  ["unemployment", CORE_CALC_TOOLS],
  ["social security", CORE_CALC_TOOLS],
  ["qcd", CORE_CALC_TOOLS],
  ["clergy", CORE_CALC_TOOLS],
  ["cancellation of debt", CORE_CALC_TOOLS],
  ["estimated tax", [...CORE_CALC_TOOLS, "taxharness_filing_plan"]],
  ["moving expenses", CORE_CALC_TOOLS],
];

const COLLISION_PHRASE_CASES: readonly CollisionCase[] = [
  ["no tax on tips", ["taxharness_calculate", "taxharness_check_gaps"], ["taxharness_transfer_sheet"]],
  ["no tax on overtime", ["taxharness_calculate", "taxharness_check_gaps"], ["taxharness_transfer_sheet"]],
  ["foreign income", ["taxharness_calculate", "taxharness_template"], ["taxharness_reconcile_equity_comp"]],
  ["foreign earned income", ["taxharness_calculate", "taxharness_template"], ["taxharness_reconcile_equity_comp"]],
  ["net investment income", ["taxharness_calculate", "taxharness_template"], ["taxharness_reconcile_equity_comp"]],
  ["household employee", ["taxharness_calculate", "taxharness_template"], ["taxharness_hub_manage", "taxharness_hub_list"]],
  ["installment sale", ["taxharness_calculate", "taxharness_template"], ["taxharness_inspect_wash_sales"]],
  ["1040-v", ["taxharness_filing_packet"], ["taxharness_calculate", "taxharness_cross_check"]],
  ["nondeductible ira", ["taxharness_calculate", "taxharness_check_gaps"], ["taxharness_inspect_wash_sales"]],
  ["casualty loss", ["taxharness_calculate", "taxharness_template"], ["taxharness_inspect_wash_sales"]],
  ["passive activity loss", ["taxharness_calculate", "taxharness_template"], ["taxharness_inspect_wash_sales"]],
  ["home sale", ["taxharness_calculate", "taxharness_template"], ["taxharness_inspect_wash_sales"]],
  ["section 179", ["taxharness_calculate", "taxharness_template"], ["taxharness_filing_plan"]],
  ["s-corp basis", ["taxharness_calculate", "taxharness_template"], ["taxharness_fill_wallet_basis"]],
  ["farm income", ["taxharness_calculate", "taxharness_template"], ["taxharness_reconcile_equity_comp"]],
  ["income averaging", ["taxharness_calculate", "taxharness_template"], ["taxharness_reconcile_equity_comp"]],
];

describe("modeled tax form, OBBBA, and collision-guarded tool discovery", () => {
  it("discovers domain-appropriate tools for every modeled form, schedule, and concept in headless and full pools", () => {
    expect(MODELED_DOMAIN_CASES.length).toBeGreaterThanOrEqual(67);
    fc.assert(
      fc.property(fc.constantFrom(...MODELED_DOMAIN_CASES), fc.boolean(), fc.boolean(), ([query, expectedAny], headless, upper) => {
        const probe = upper ? query.toUpperCase() : query;
        const found = matchNames(headless, probe);
        expect(found.length, probe).toBeGreaterThan(0);
        expect(
          found.some((name) => expectedAny.includes(name)),
          `${probe} -> [${found.join(", ")}]`,
        ).toBe(true);
      }),
    );
  });

  it("routes natural collision phrases to workflow tools and away from unrelated single-token matches", () => {
    expect(COLLISION_PHRASE_CASES.length).toBeGreaterThanOrEqual(11);
    fc.assert(
      fc.property(
        fc.constantFrom(...COLLISION_PHRASE_CASES),
        fc.boolean(),
        fc.boolean(),
        ([query, expectedTop, forbiddenTop], headless, upper) => {
          const probe = upper ? query.toUpperCase() : query;
          const top3 = matchNames(headless, probe, 3);
          expect(top3.length, probe).toBeGreaterThan(0);
          for (const expected of expectedTop) {
            expect(top3, `${probe} -> [${top3.join(", ")}]`).toContain(expected);
          }
          for (const forbidden of forbiddenTop) {
            expect(top3, `${probe} -> [${top3.join(", ")}]`).not.toContain(forbidden);
          }
        },
      ),
    );
  });

  it("rejects pure stopword 'no' and incidental camelCase or single-word description collisions", () => {
    const incidentalQueries = ["no", "zqxj income", "zqxj household", "zqxj cents", "zqxj path", "zqxj no"] as const;
    fc.assert(
      fc.property(fc.constantFrom(...incidentalQueries), fc.boolean(), (query, headless) => {
        const found = matchNames(headless, query);
        expect(found, query).toEqual([]);
      }),
    );
  });

  it("matches filing status, intact description identifiers, Form 1040 packet, and Form 4868 packet queries", () => {
    const cases: ReadonlyArray<readonly [query: string, expected: string, category?: string]> = [
      ["filing status", "taxharness_workspace_open"],
      ["filingStatus", "taxharness_workspace_open"],
      ["inputPath", "taxharness_workspace_open", "workspace"],
      ["input path", "taxharness_workspace_open", "workspace"],
      ["partYearStates", "taxharness_workspace_open", "workspace"],
      ["part year states", "taxharness_workspace_open", "workspace"],
      ["TaxReturnInput", "taxharness_template", "calculate"],
      ["tax return input", "taxharness_template", "calculate"],
      ["Form 1040", "taxharness_filing_packet", "filing-packet"],
      ["generate Form 4868", "taxharness_filing_packet"],
      ["4868", "taxharness_filing_packet"],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...cases), fc.boolean(), fc.boolean(), ([query, expected, category], headless, upper) => {
        const probe = upper ? query.toUpperCase() : query;
        const found = matchNames(headless, probe, 10, category);
        expect(found, `${probe} (${category ?? "all"}) -> [${found.join(", ")}]`).toContain(expected);
      }),
    );
    const partialCases: ReadonlyArray<readonly [query: string, forbidden: string]> = [
      ["partYearStates zqxj", "taxharness_workspace_open"],
      ["inputPath zqxj", "taxharness_workspace_open"],
      ["inputPath zqxj", "taxharness_diff_returns"],
      ["TaxReturnInput zqxj", "taxharness_template"],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...partialCases), fc.boolean(), ([query, forbidden], headless) => {
        expect(matchNames(headless, query), query).not.toContain(forbidden);
      }),
    );
  });

  it("distinguishes Schedule A from Schedule K-1 and does not falsely recommend filing workflows for Form 1040-SR", () => {
    const scheduleAConsumers = [
      "taxharness_calculate",
      "taxharness_template",
      "taxharness_check_gaps",
      "taxharness_workspace_patch",
    ] as const;
    fc.assert(
      fc.property(fc.constantFrom("Schedule A", "schedule a", "my schedule a deductions"), fc.boolean(), (query, headless) => {
        const found = matchNames(headless, query);
        for (const tool of scheduleAConsumers) {
          expect(found, `${query} -> [${found.join(", ")}]`).toContain(tool);
        }
      }),
    );
    fc.assert(
      fc.property(fc.constantFrom("Schedule K-1", "schedule k-1", "Schedule K-1 income"), fc.boolean(), (query, headless) => {
        const found = matchNames(headless, query);
        expect(found, query).toContain("taxharness_ingest_files");
        expect(found, query).toContain("taxharness_submit_extraction");
        for (const tool of scheduleAConsumers) {
          expect(found, `${query} -> [${found.join(", ")}]`).not.toContain(tool);
        }
      }),
    );
    fc.assert(
      fc.property(fc.constantFrom("1040-SR", "1040-sr"), fc.boolean(), (query, headless) => {
        expect(matchNames(headless, query), query).toEqual([]);
      }),
    );
    fc.assert(
      fc.property(fc.constantFrom("Form 1040-SR", "form 1040-sr"), fc.boolean(), (query, headless) => {
        const found = matchNames(headless, query);
        expect(found, query).toEqual(matchNames(headless, "Form 9999-ZZ"));
        expect(found, query).not.toContain("taxharness_filing_packet");
        expect(found, query).not.toContain("taxharness_calculate");
        expect(matchNames(headless, query, 10, "filing-packet"), `${query} (filing-packet)`).toEqual([]);
      }),
    );
  });

  it("does not trigger Schedule A deduction aliases for verb-article 'schedule a <noun>' queries", () => {
    const scheduleAConsumers = [
      "taxharness_calculate",
      "taxharness_template",
      "taxharness_check_gaps",
      "taxharness_workspace_patch",
    ] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(
          "schedule a payment",
          "schedule a tax payment",
          "schedule a estimated payment",
          "schedule a call",
          "schedule a meeting",
          "schedule a reminder",
          "schedule a transfer",
          "schedule a deposit",
          "schedule a withdrawal",
          "schedule a appointment",
        ),
        fc.boolean(),
        (query, headless) => {
          const found = matchNames(headless, query);
          for (const tool of scheduleAConsumers) {
            expect(found, `${query} -> [${found.join(", ")}]`).not.toContain(tool);
          }
        },
      ),
    );
    fc.assert(
      fc.property(fc.boolean(), (headless) => {
        const filing = matchNames(headless, "schedule a filing", 3);
        expect(filing[0], `schedule a filing -> [${filing.join(", ")}]`).toMatch(/^taxharness_filing_/);
      }),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(
          "Schedule A",
          "Form 1040 Schedule A",
          "schedule a itemized",
          "my schedule a deductions",
          "schedule a medical",
          "schedule a mortgage",
          "schedule a charitable",
          "schedule a salt",
          "schedule a line 17",
          "Schedule A sales tax",
          "Schedule A gambling losses",
          "Schedule A investment interest",
        ),
        fc.boolean(),
        (query, headless) => {
          const found = matchNames(headless, query);
          for (const tool of scheduleAConsumers) {
            expect(found, `${query} -> [${found.join(", ")}]`).toContain(tool);
          }
        },
      ),
    );
  });
});
