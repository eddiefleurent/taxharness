import { spawnSync } from "node:child_process";

declare const Bun: { version?: string } | undefined;

let cachedNodeVersion: string | undefined;

export function resolveNodeVersion(): string {
  if (cachedNodeVersion !== undefined) return cachedNodeVersion;
  if (typeof Bun === "undefined") {
    cachedNodeVersion = process.version;
    return cachedNodeVersion;
  }
  const result = spawnSync("node", ["-v"], { encoding: "utf8" });
  const version = result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : "";
  cachedNodeVersion = version.length > 0 ? version : "unknown";
  return cachedNodeVersion;
}
