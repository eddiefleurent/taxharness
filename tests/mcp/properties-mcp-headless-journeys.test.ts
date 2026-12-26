import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { assertHeadlessScenario, coveredCapabilitiesForScenario, type HeadlessScenario } from "../helpers/capability-manifest.js";
import { type HeadlessClient, startHeadless } from "../helpers/mcp-headless-client.js";
import { editorParity } from "../helpers/mcp-headless-editors.js";
import { householdExtended } from "../helpers/mcp-headless-extended.js";
import { extractionCrossfoot } from "../helpers/mcp-headless-extraction.js";
import { householdFiling } from "../helpers/mcp-headless-household.js";
import { workspaceRecovery } from "../helpers/mcp-headless-recovery.js";
import { statePackets } from "../helpers/mcp-headless-state-packets.js";
import { annualTransitions, secondOpinion } from "../helpers/mcp-headless-transitions.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

interface JourneyTrackers {
  readonly semanticChecks: Set<string>;
  readonly recoveryChecks: Set<string>;
}

function journey(
  scenario: HeadlessScenario,
  label: string,
  exercise: (client: HeadlessClient, dir: string, trackers: JourneyTrackers) => Promise<void>,
) {
  test(`[headless:${scenario}] ${label}`, async ({ task }) => {
    const calls: string[] = [];
    const trackers: JourneyTrackers = { semanticChecks: new Set<string>(), recoveryChecks: new Set<string>() };
    const dir = await mkdtemp(join(tmpdir(), "taxharness-headless-"));
    try {
      const client = await startHeadless(dir, calls);
      try {
        expect(client.advertisedBridgeTools).toEqual([]);
        const startRejected = await client.rawToolCall("taxharness_ui_bridge_start", { workspace: "blocked" });
        expect(startRejected.isError).toBe(true);
        const stopRejected = await client.rawToolCall("taxharness_ui_bridge_stop", {});
        expect(stopRejected.isError).toBe(true);
        const listedResources = await client.listResources();
        expect(listedResources.map((resource) => resource.uri)).toContain("taxharness://catalog");
        expect(listedResources.map((resource) => resource.uri)).toContain("taxharness://guides/workspace");
        const listedText = JSON.stringify(listedResources);
        expect(listedText).not.toMatch(/ui bridge|taxharness_ui_bridge_|browser review/i);
        const catalogResource = await client.readResource("taxharness://catalog");
        expect(catalogResource.text).not.toContain("taxharness_ui_bridge_");
        const catalogParsed = JSON.parse(catalogResource.text) as { tools: string[]; stdioOnlyTools: Array<{ name: string }> };
        expect(catalogParsed.tools.filter((name) => name.startsWith("taxharness_ui_bridge_"))).toEqual([]);
        expect(catalogParsed.stdioOnlyTools.filter((tool) => tool.name.startsWith("taxharness_ui_bridge_"))).toEqual([]);
        const workspaceGuide = await client.readResource("taxharness://guides/workspace");
        expect(workspaceGuide.text).not.toContain("taxharness_ui_bridge_");

        await exercise(client, dir, trackers);
        expect(calls.filter((name) => name.startsWith("taxharness_ui_bridge_"))).toEqual([]);
        const capabilities = coveredCapabilitiesForScenario(scenario);
        Object.assign(task.meta, {
          headlessMcp: assertHeadlessScenario(scenario, calls, capabilities, {
            advertisedBridgeTools: client.advertisedBridgeTools,
            semanticChecks: trackers.semanticChecks,
            recoveryChecks: trackers.recoveryChecks,
          }),
        });
      } finally {
        await client.stop();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
}

journey("household-filing", "corrects and files synthetic households without a browser", async (client, dir, { semanticChecks }) => {
  await editorParity(client, semanticChecks);
  await householdFiling(client, dir, semanticChecks);
  await householdExtended(client);
  await statePackets(client, dir);
});
journey("extraction-crossfoot", "reconciles extracted detail to independently printed totals", async (client, dir) => {
  await extractionCrossfoot(client, dir);
});
journey("second-opinion", "compares a filed return against a calculated workspace", async (client, dir) => {
  await secondOpinion(client, dir);
});
journey(
  "annual-transitions",
  "rolls a return forward and exports a corrected amendment packet",
  async (client, dir, { semanticChecks }) => {
    await annualTransitions(client, dir, semanticChecks);
  },
);
journey(
  "workspace-recovery",
  "recovers across process boundaries without duplicate or lost revisions",
  async (client, dir, { recoveryChecks }) => {
    await workspaceRecovery(client, dir, recoveryChecks);
  },
);
