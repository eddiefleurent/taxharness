import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Window } from "happy-dom";
import { z } from "zod";

export const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] as const;

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

const ViolationsSchema = z.object({ violations: z.array(z.object({ id: z.string(), nodes: z.array(z.object({ html: z.string() })) })) });

const AxeSchema = z.object({ run: z.function() });

export async function axeWcag21AaViolations(bodyMarkup: string): Promise<string[]> {
  const win = new Window({ url: "http://localhost/" });
  try {
    win.document.write(
      `<!doctype html><html lang="en"><head><title>Return results</title></head><body><main>${bodyMarkup}</main></body></html>`,
    );
    win.eval(AXE_SOURCE);
    const axe = AxeSchema.parse(Reflect.get(win, "axe"));
    const raw: unknown = await Reflect.apply(axe.run, axe, [
      win.document,
      { runOnly: { type: "tag", values: [...WCAG_21_AA_TAGS] }, resultTypes: ["violations"] },
    ]);
    return ViolationsSchema.parse(raw).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`);
  } finally {
    await win.happyDOM.close();
  }
}
