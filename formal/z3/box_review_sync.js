import { crossfootBoxes } from "../../src/pipeline/crossfoot.ts";

export function run({ page }) {
  return { findings: crossfootBoxes(page).map(f => [f.path, f.code ?? (f.message.includes("missing") ? "missing" : "excess")]) };
}
