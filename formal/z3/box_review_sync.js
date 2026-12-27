import { crossfootBoxes } from "../../src/pipeline/crossfoot.ts";

export function run({ page }) {
  return {
    findings: crossfootBoxes(page).map((f) => {
      const kind = f.code ?? (f.message.includes("missing") ? "missing" : "excess");
      if (f.message.includes("state wages")) return [f.path, `${kind}:state_wages`];
      if (f.message.includes("local wages")) return [f.path, `${kind}:local_wages`];
      return [f.path, kind];
    }),
  };
}
