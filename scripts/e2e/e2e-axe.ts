import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { z } from "zod";
import type { BrowserSession } from "./e2e-browser.js";

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

const ViolationsSchema = z.array(z.object({ id: z.string(), impact: z.string().nullable(), targets: z.array(z.string()) }));

export function assertAxeWcag21Aa(session: BrowserSession, selectors: readonly string[], label: string): void {
  session.evalStdin(`${AXE_SOURCE}\n;window.__taxharnessAxe = undefined; "axe-loaded";`);
  const context = JSON.stringify({ include: selectors.map((selector) => [selector]) });
  const options = JSON.stringify({ runOnly: { type: "tag", values: WCAG_21_AA_TAGS }, resultTypes: ["violations"] });
  session.eval(
    `window.axe.run(${context}, ${options}).then((r) => { window.__taxharnessAxe = JSON.stringify(r.violations.map((v) => ({ id: v.id, impact: v.impact ?? null, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) }))); }, (e) => { window.__taxharnessAxe = JSON.stringify([{ id: "axe-error", impact: null, targets: [String(e)] }]); }); "started"`,
  );
  session.waitFn(`typeof window.__taxharnessAxe === "string"`);
  const violations = ViolationsSchema.parse(JSON.parse(session.eval("window.__taxharnessAxe")));
  if (violations.length > 0) {
    throw new Error(`FAIL: ${label} has axe-core WCAG 2.1 AA violation(s): ${JSON.stringify(violations)}`);
  }
}
