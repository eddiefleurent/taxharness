import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isFileInside } from "./paths.js";

export interface DistBuild {
  assets: string[];
  stamp: string;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ASSET_REFERENCE = /assets\/[A-Za-z0-9._~@%+=-]+/g;

function collectSourceFiles(dir: string, prefix: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectSourceFiles(join(dir, entry.name), rel, out);
      continue;
    }
    if (entry.isFile()) out.push(rel);
  }
}

export function readDistBuild(distDir: string): DistBuild {
  const indexPath = join(distDir, "index.html");
  let html: string;
  try {
    if (!isFileInside(distDir, indexPath)) throw new Error();
    html = readFileSync(indexPath, "utf8");
  } catch {
    throw new Error(`dist/index.html is missing at ${indexPath}; run \`make build\` in this worktree.`);
  }
  const assets = new Set<string>();
  for (const [asset] of html.matchAll(ASSET_REFERENCE)) {
    if (asset) assets.add(asset);
  }
  const sorted = [...assets].sort();
  if (sorted.length === 0) {
    throw new Error(`dist/index.html at ${indexPath} references no assets/... files; run \`make build\` to produce a real build.`);
  }
  const missing = sorted.filter((asset) => !isFileInside(distDir, join(distDir, asset)));
  if (missing.length > 0) {
    throw new Error(`dist/ is missing assets referenced by index.html: ${missing.join(", ")}; run \`make build\`.`);
  }
  return { assets: sorted, stamp: sorted.join("\n") };
}

export function readServerSourceStamp(srcDir: string): string {
  const files: string[] = [];
  try {
    collectSourceFiles(srcDir, "", files);
  } catch {
    throw new Error(`server source is missing at ${srcDir}; start the server from this worktree.`);
  }
  files.sort();
  if (files.length === 0) {
    throw new Error(`server source at ${srcDir} has no source files; start the server from this worktree.`);
  }
  const hash = createHash("sha256");
  for (const file of files) {
    let contents: Buffer;
    try {
      contents = readFileSync(join(srcDir, file));
    } catch (error) {
      const code = errnoCode(error);
      const detail = code ? ` (${code})` : "";
      throw new Error(`server source file ${file} is unreadable at ${srcDir}${detail}; start the server from this worktree.`);
    }
    hash.update(file);
    hash.update("\0");
    hash.update(contents);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function buildIdentity(distStamp: string, sourceStamp: string): string {
  return createHash("sha256").update(distStamp).update("\0").update(sourceStamp).digest("hex");
}

export function assertServerBuild(local: DistBuild, serverSource: string, health: unknown, baseUrl: string): void {
  if (!isObjectRecord(health)) {
    throw new Error(`FAIL: ${baseUrl}/health returned no JSON. Start the server from this worktree and retry.`);
  }
  const payload = health;
  if (payload.ok !== true) {
    const detail = typeof payload.error === "string" ? `: ${payload.error}` : "";
    throw new Error(`FAIL: ${baseUrl}/health did not report a valid build${detail}. Rebuild with \`make build\` and restart the server.`);
  }
  if (typeof payload.build !== "string" || payload.build === "unknown" || payload.build.length === 0) {
    throw new Error(`FAIL: ${baseUrl} did not report a concrete build stamp; rebuild with \`make build\` and restart the server.`);
  }
  if (typeof payload.source !== "string" || payload.source === "unknown" || payload.source.length === 0) {
    throw new Error(`FAIL: ${baseUrl} did not report a concrete server source stamp; restart the server from this worktree.`);
  }
  if (!Array.isArray(payload.assets) || payload.assets.length === 0) {
    throw new Error(`FAIL: ${baseUrl} did not report its asset references; rebuild with \`make build\` and restart the server.`);
  }
  const remote: string[] = [];
  for (const asset of payload.assets) {
    if (typeof asset !== "string") {
      throw new Error(`FAIL: ${baseUrl} reported a malformed asset list; rebuild with \`make build\` and restart the server.`);
    }
    remote.push(asset);
  }
  const remoteSet = new Set(remote);
  const localSet = new Set(local.assets);
  const missing = local.assets.filter((asset) => !remoteSet.has(asset));
  const extra = remote.filter((asset) => !localSet.has(asset));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `FAIL: ${baseUrl} serves a stale build. Server assets: ${remote.join(", ")}; this worktree: ${local.assets.join(", ")}. Rebuild and restart the server from this worktree.`,
    );
  }
  if (payload.source !== serverSource) {
    throw new Error(`FAIL: ${baseUrl} is running stale server source; restart the server from this worktree.`);
  }
  if (payload.build !== buildIdentity(local.stamp, serverSource)) {
    throw new Error(
      `FAIL: ${baseUrl} build stamp ${JSON.stringify(payload.build)} does not match this worktree. Rebuild and restart the server from this worktree.`,
    );
  }
}
