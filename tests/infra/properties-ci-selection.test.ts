import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("runs MCP live smoke and replay parity unconditionally on non-PR events without selective skip", () => {
  const workflow = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const job = workflow.jobs["mcp-contracts"];
  expect(job.if).toBe("github.event_name != 'pull_request'");
  const steps: Array<{ id?: string; if?: string; run?: string }> = job.steps;
  expect(steps.some((step) => step.id === "select")).toBe(false);
  const smoke = steps.find((step) => step.run === "bun run test:mcp:live");
  const parity = steps.find((step) => step.run === "bun scripts/dev/replay-parity.ts");
  expect(smoke?.if).toBeUndefined();
  expect(parity?.if).toBeUndefined();
});
