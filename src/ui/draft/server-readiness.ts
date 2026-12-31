import type { FilingReadiness } from "../../tax/index.js";

export function mergeServerReadiness(local: FilingReadiness | null, server: FilingReadiness | null): FilingReadiness | null {
  if (!server) return local;
  if (!local) return server;
  const seen = new Set<string>();
  const reasons = [...server.reasons, ...local.reasons].filter((item) => {
    const key = `${item.code}\u0000${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const stepSeen = new Set<string>();
  const manualSteps = [...server.manualSteps, ...local.manualSteps].filter((item) => {
    const key = `${item.code}\u0000${item.message}`;
    if (stepSeen.has(key)) return false;
    stepSeen.add(key);
    return true;
  });
  return { status: server.status === "draft" || local.status === "draft" || reasons.length > 0 ? "draft" : "ready", reasons, manualSteps };
}
