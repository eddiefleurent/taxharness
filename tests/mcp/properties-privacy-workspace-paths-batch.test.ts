import { type ChildProcess, spawn } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/definition.js";
import { discoverIngestPaths, MAX_VISITED_ENTRIES, validateLocalDirPath } from "../../src/mcp/ingest/fs.js";
import { validateLocalFilePath } from "../../src/mcp/io/local-fs.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import {
  ensureStagedBatchesDir,
  type PersistedBatch,
  purgeAllStagedBatches,
  purgeExpiredBatches,
  STAGED_BATCHES_DIR,
  sweepExpiredBatches,
  writeBatchAtomic,
} from "../../src/mcp/submit/batch-store.js";
import { pathDigestFor } from "../../src/mcp/submit/extraction.js";
import {
  canonicalizeSystemRootPrefix,
  forbiddenRepositoryRoots,
  isInForbiddenRepositoryRoot,
  isPathWithinRoot,
  validateOutputDir,
  validateSafeLocalPath,
} from "../../src/workspace/fs-safe.js";
import { normalizeLockHost } from "../../src/workspace/lock.js";
import { resolveDefaultWorkspaceRoot } from "../../src/workspace/store.js";
import viteConfig from "../../vite.config.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sleeperChildren: ChildProcess[] = [];

async function spawnLivePid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", 'process.stdout.write("READY"); setInterval(() => {}, 10_000);'], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  sleeperChildren.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`sleeper exited early: ${String(code)}`)));
  });
  if (typeof child.pid !== "number") throw new Error("Child process missing pid");
  return child.pid;
}

afterEach(async () => {
  await Promise.all(
    sleeperChildren.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      child.kill("SIGKILL");
      await closed;
    }),
  );
});

function makeDocId(seed: string): string {
  return `taxharness-pdf-v1:1:${createHash("sha256").update(seed).digest("hex")}`;
}

function makeBatch(token: string, expiresAt: number, finalizingExpiresAt?: number): PersistedBatch {
  return {
    schemaVersion: 1,
    token,
    documentId: makeDocId(token),
    pageCount: 1,
    options: { taxYear: 2025 },
    pages: {},
    bytes: 0,
    acknowledgments: {},
    expiresAt,
    ...(finalizingExpiresAt !== undefined ? { finalizing: { id: "lease-1", expiresAt: finalizingExpiresAt } } : {}),
  };
}

describe("OS app-data workspace default", () => {
  it("resolves per-OS app-data paths outside the repo checkout and honors TAXHARNESS_WORKSPACE_DIR", () => {
    expect(resolveDefaultWorkspaceRoot({ HOME: "/home/alice" }, "linux", "/home/alice")).toBe(
      "/home/alice/.local/share/taxharness/workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({ HOME: "/home/alice", XDG_DATA_HOME: "/var/data/alice" }, "linux", "/home/alice")).toBe(
      "/var/data/alice/taxharness/workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({ HOME: "/home/alice", XDG_DATA_HOME: "relative/xdg" }, "linux", "/home/alice")).toBe(
      "/home/alice/.local/share/taxharness/workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({ HOME: "/Users/alice" }, "darwin", "/Users/alice")).toBe(
      "/Users/alice/Library/Application Support/taxharness/workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({ LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" }, "win32", "C:\\Users\\Alice")).toBe(
      "C:\\Users\\Alice\\AppData\\Local\\taxharness\\workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({ APPDATA: "C:\\Users\\Alice\\AppData\\Roaming" }, "win32", "C:\\Users\\Alice")).toBe(
      "C:\\Users\\Alice\\AppData\\Roaming\\taxharness\\workspaces",
    );
    expect(resolveDefaultWorkspaceRoot({}, "win32", "C:\\Users\\Alice")).toBe("C:\\Users\\Alice\\AppData\\Local\\taxharness\\workspaces");
    expect(resolveDefaultWorkspaceRoot({ TAXHARNESS_WORKSPACE_DIR: "/custom/ws-root" }, "linux", "/home/alice")).toBe(
      resolve("/custom/ws-root"),
    );
  });

  it("requires an absolute app-data base even with incomplete environment settings", () => {
    fc.assert(
      fc.property(fc.constantFrom<NodeJS.Platform>("linux", "darwin", "win32"), (platform) => {
        expect(() => resolveDefaultWorkspaceRoot({ HOME: "relative", LOCALAPPDATA: "relative" }, platform, "")).toThrow(
          "TAXHARNESS_WORKSPACE_DIR",
        );
      }),
    );
    expect(resolveDefaultWorkspaceRoot({ HOME: "relative" }, "linux", "/home/u")).toBe("/home/u/.local/share/taxharness/workspaces");
    expect(isPathWithinRoot("/repo/SRC/file", "/repo/src", "darwin")).toBe(true);
    expect(isPathWithinRoot("/repo/src/..\\file", "/repo/src", "linux")).toBe(true);
  });

  it("never defaults inside the repository checkout for any non-repo home directory", () => {
    const repoRoot = resolve(process.cwd());
    const userArb = fc.stringMatching(/^[a-z][a-z0-9_-]{1,12}$/);
    fc.assert(
      fc.property(userArb, fc.constantFrom<NodeJS.Platform>("linux", "darwin", "win32"), (user, platform) => {
        const home = platform === "win32" ? `C:\\Users\\${user}` : platform === "darwin" ? `/Users/${user}` : `/home/${user}`;
        const root = resolveDefaultWorkspaceRoot(platform === "win32" ? {} : { HOME: home }, platform, home);
        expect(root.endsWith("workspaces")).toBe(true);
        expect(root).not.toContain("data/private/workspaces");
        expect(isPathWithinRoot(root, repoRoot, platform)).toBe(false);
      }),
      { numRuns: 30 },
    );
  });
});

describe("Vite dev server fs.deny and chunk pattern", () => {
  it("denies private data, private fixtures, and .dev.vars while preserving server proxy and box14-ny core pattern", () => {
    const serverConfig = viteConfig.server;
    expect(serverConfig?.port).toBe(5173);
    expect(serverConfig?.proxy).toMatchObject({
      "/api": { target: "http://127.0.0.1:8787", changeOrigin: true },
      "/health": { target: "http://127.0.0.1:8787", changeOrigin: true },
    });
    expect(serverConfig?.fs?.deny).toEqual(
      expect.arrayContaining([".env", ".env.*", "**/.git/**", "**/data/private/**", "**/tests/fixtures/private/**", "**/.dev.vars*"]),
    );

    const groups = viteConfig.build?.rolldownOptions?.output;
    const outputObj = Array.isArray(groups) ? groups[0] : groups;
    const splitting = outputObj?.codeSplitting;
    const stateHelpersGroup =
      typeof splitting === "object" && splitting !== null && "groups" in splitting
        ? splitting.groups?.find((group) => group.name === "tax-state-helpers")
        : undefined;
    const pattern = stateHelpersGroup?.test instanceof RegExp ? stateHelpersGroup.test : null;
    expect(pattern?.test("/repo/src/tax/core/box14-ny.ts")).toBe(true);
    expect(pattern?.test("C:\\repo\\src\\tax\\core\\box14-ny.ts")).toBe(true);
    expect(pattern?.test("/repo/src/tax/states/box14-ny.ts")).toBe(false);
  });
});

describe("Staged-batch startup cleanup and explicit purge helpers", () => {
  it.skipIf(process.platform === "win32")("tightens existing staging permissions and leaves linked directories untouched", () => {
    const root = makeTempDir("taxharness-batch-permissions-");
    const dir = join(root, STAGED_BATCHES_DIR);
    mkdirSync(dir, { mode: 0o755 });
    expect(statSync(ensureStagedBatchesDir(root)).mode & 0o777).toBe(0o700);
    const other = makeTempDir("taxharness-batch-link-");
    const target = join(other, "target");
    mkdirSync(target, { mode: 0o755 });
    const initial = statSync(target).mode;
    symlinkSync(target, join(other, STAGED_BATCHES_DIR));
    expect(() => ensureStagedBatchesDir(other)).toThrow();
    expect(statSync(target).mode).toBe(initial);
  });

  it("purges expired batches on createStagedSubmit initialization without failing when directory is absent", () => {
    const emptyRoot = makeTempDir("taxharness-batch-empty-");
    expect(purgeExpiredBatches(emptyRoot, 1_000_000)).toBe(0);
    expect(purgeAllStagedBatches(emptyRoot, 1_000_000)).toBe(0);
    expect(() => createStagedSubmit({ root: emptyRoot, now: () => 1_000_000 })).not.toThrow();
    expect(existsSync(join(emptyRoot, STAGED_BATCHES_DIR))).toBe(false);

    const root = makeTempDir("taxharness-batch-startup-");
    const dir = ensureStagedBatchesDir(root);
    const expiredToken = randomUUID();
    const activeToken = randomUUID();
    const nowMs = 1_700_000_000_000;
    writeBatchAtomic(dir, makeBatch(expiredToken, nowMs - 1));
    writeBatchAtomic(dir, makeBatch(activeToken, nowMs + 60_000));

    createStagedSubmit({ root, now: () => nowMs });

    expect(existsSync(join(dir, `${expiredToken}.json`))).toBe(false);
    expect(existsSync(join(dir, `${activeToken}.json`))).toBe(true);
  });

  it("supports explicit purgeExpiredBatches and purgeAllStagedBatches while respecting active finalizing leases", () => {
    const root = makeTempDir("taxharness-batch-purge-");
    const dir = ensureStagedBatchesDir(root);
    const nowMs = 1_700_000_000_000;
    const expiredToken = randomUUID();
    const activeToken = randomUUID();
    const finalizingToken = randomUUID();
    writeBatchAtomic(dir, makeBatch(expiredToken, nowMs - 10));
    writeBatchAtomic(dir, makeBatch(activeToken, nowMs + 60_000));
    writeBatchAtomic(dir, makeBatch(finalizingToken, nowMs - 10, nowMs + 60_000));

    expect(purgeExpiredBatches(root, nowMs)).toBe(1);
    expect(existsSync(join(dir, `${expiredToken}.json`))).toBe(false);
    expect(existsSync(join(dir, `${activeToken}.json`))).toBe(true);
    expect(existsSync(join(dir, `${finalizingToken}.json`))).toBe(true);

    expect(purgeAllStagedBatches(root, nowMs)).toBe(1);
    expect(existsSync(join(dir, `${activeToken}.json`))).toBe(false);
    expect(existsSync(join(dir, `${finalizingToken}.json`))).toBe(true);

    expect(purgeAllStagedBatches(root, nowMs + 60_001)).toBe(1);
    expect(readdirSync(dir).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("sweeps other expired batches on discard while preserving active, finalizing, and locked batches", async () => {
    const root = makeTempDir("taxharness-batch-discard-sweep-");
    const nowMs = 1_700_000_000_000;
    const staged = createStagedSubmit({ root, now: () => nowMs });
    const dir = ensureStagedBatchesDir(root);
    const targetToken = randomUUID();
    const expiredOtherToken = randomUUID();
    const activeToken = randomUUID();
    const finalizingToken = randomUUID();
    const lockedExpiredToken = randomUUID();
    writeBatchAtomic(dir, makeBatch(targetToken, nowMs - 1));
    writeBatchAtomic(dir, makeBatch(expiredOtherToken, nowMs - 1));
    writeBatchAtomic(dir, makeBatch(activeToken, nowMs + 60_000));
    writeBatchAtomic(dir, makeBatch(finalizingToken, nowMs - 1, nowMs + 60_000));
    writeBatchAtomic(dir, makeBatch(lockedExpiredToken, nowMs - 1));
    const host = normalizeLockHost(hostname());
    const livePid = await spawnLivePid();
    const startedSeconds = Math.round(Date.now() / 1000);
    writeFileSync(join(dir, `.${lockedExpiredToken}.lock`), `${host} ${livePid} ${startedSeconds} ${randomUUID()}`, { mode: 0o600 });

    const discarded = await staged.dispatch({ action: "discard", token: targetToken });
    expect(JSON.parse(discarded.content[0]?.text ?? "null")).toEqual({ error: "Batch not found or expired." });
    expect(existsSync(join(dir, `${targetToken}.json`))).toBe(false);
    expect(existsSync(join(dir, `${expiredOtherToken}.json`))).toBe(false);
    expect(existsSync(join(dir, `${activeToken}.json`))).toBe(true);
    expect(existsSync(join(dir, `${finalizingToken}.json`))).toBe(true);
    expect(existsSync(join(dir, `${lockedExpiredToken}.json`))).toBe(true);
  });

  it("skips batches with live .break gates promptly during sweeps without deleting them", async () => {
    const root = makeTempDir("taxharness-batch-gate-sweep-");
    const dir = ensureStagedBatchesDir(root);
    const nowMs = 1_700_000_000_000;
    const tokens = Array.from({ length: 6 }, () => randomUUID());
    for (const token of tokens) writeBatchAtomic(dir, makeBatch(token, nowMs - 1));
    const host = normalizeLockHost(hostname());
    const livePid = await spawnLivePid();
    const startedSeconds = Math.round(Date.now() / 1000);
    const gatePaths = tokens.map((token) => {
      const gatePath = join(dir, `.${token}.lock.break`);
      writeFileSync(gatePath, `${host} ${livePid} ${startedSeconds} ${randomUUID()}`, { mode: 0o600 });
      return gatePath;
    });

    const sweepStats = { lockAttempts: 0, gateSkips: 0, retries: 0, sleeps: 0 };
    expect(sweepExpiredBatches(root, nowMs, sweepStats)).toBe(tokens.length);
    expect(sweepStats).toEqual({ lockAttempts: tokens.length, gateSkips: tokens.length, retries: 0, sleeps: 0 });
    for (const token of tokens) expect(existsSync(join(dir, `${token}.json`))).toBe(true);
    for (const gatePath of gatePaths) {
      expect(existsSync(gatePath)).toBe(true);
      rmSync(gatePath, { force: true });
    }

    expect(sweepExpiredBatches(root, nowMs)).toBe(0);
    for (const token of tokens) expect(existsSync(join(dir, `${token}.json`))).toBe(false);
  });
});

describe("LOCAL_INGEST_TOOL openWorldHint and description", () => {
  it("advertises local-only ingest", () => {
    expect(LOCAL_INGEST_TOOL.annotations.openWorldHint).toBe(false);
    expect(LOCAL_INGEST_TOOL.description).toContain("Local imports");
    expect(LOCAL_INGEST_TOOL.inputSchema.properties).not.toHaveProperty("useByokAi");
  });
});

describe("Cross-platform path boundary guard and OS symlink canonicalization", () => {
  it("blocks Windows backslash and case variants inside forbidden roots while allowing sibling prefixes", () => {
    const winRoots = ["C:\\repo\\.git", "C:\\repo\\src", "C:\\repo\\assets\\forms"];
    expect(isInForbiddenRepositoryRoot("C:\\repo\\src\\tax\\engine.ts", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("c:\\REPO\\SRC\\tax\\engine.ts", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("C:\\repo\\src", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("C:\\repo\\.git\\config", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("C:\\repo\\src-backup\\file.csv", winRoots, "win32")).toBe(false);
    expect(isInForbiddenRepositoryRoot("D:\\repo\\src\\file.csv", winRoots, "win32")).toBe(false);

    const posixRoots = ["/repo/.git", "/repo/src", "/repo/assets/forms"];
    expect(isInForbiddenRepositoryRoot("/repo/src/index.ts", posixRoots, "linux")).toBe(true);
    expect(isInForbiddenRepositoryRoot("/repo/src-other/index.ts", posixRoots, "linux")).toBe(false);

    const repoSrc = forbiddenRepositoryRoots().find((r) => r.endsWith("src"));
    expect(repoSrc?.endsWith("/src") || repoSrc?.endsWith("\\src")).toBe(true);
    if (repoSrc) {
      expect(validateOutputDir(join(repoSrc, "nested")).ok).toBe(false);
      expect(validateLocalFilePath(join(repoSrc, "index.ts"), "inputPath").ok).toBe(false);
      expect(validateLocalDirPath(repoSrc, "directories[0]").ok).toBe(false);
    }
  });

  it("canonicalizes symlinked OS root prefixes while still rejecting user symlinks inside target paths", () => {
    const base = makeTempDir("taxharness-sysroot-");
    const repoAlias = join(base, "repo-link");
    symlinkSync(process.cwd(), repoAlias, "dir");
    expect(validateLocalFilePath(join(repoAlias, "package.json"), "inputPath").ok).toBe(false);
    expect(validateOutputDir(join(repoAlias, "out")).ok).toBe(false);
    const privateTmp = join(base, "private-tmp");
    const aliasTmp = join(base, "tmp-alias");
    mkdirSync(privateTmp);
    symlinkSync(privateTmp, aliasTmp);

    const workDir = join(privateTmp, "work");
    mkdirSync(workDir);
    const regularFile = join(workDir, "lots.csv");
    writeFileSync(regularFile, "a,b\n1,2\n");
    const innerFileLink = join(workDir, "evil-file.csv");
    symlinkSync(regularFile, innerFileLink);
    const outsideDir = makeTempDir("taxharness-outside-");
    const innerDirLink = join(workDir, "evil-dir");
    symlinkSync(outsideDir, innerDirLink);

    expect(canonicalizeSystemRootPrefix(join(aliasTmp, "work", "lots.csv"), [aliasTmp])).toBe(regularFile);
    expect(canonicalizeSystemRootPrefix(join(base, "tmp-alias-sibling", "lots.csv"), [aliasTmp])).toBe(
      join(base, "tmp-alias-sibling", "lots.csv"),
    );

    const opts = {
      label: "path",
      emptyMessage: "empty",
      relativeMessage: "relative",
      forbiddenMessage: "forbidden",
      symlinkMessage: "symlink",
      inspectMessage: "inspect",
      systemRoots: [aliasTmp],
    };

    const allowedFile = validateSafeLocalPath(join(aliasTmp, "work", "lots.csv"), { ...opts, kind: "file" });
    expect(allowedFile).toEqual({ ok: true, path: regularFile });

    const allowedDir = validateSafeLocalPath(join(aliasTmp, "work"), { ...opts, kind: "existingDir" });
    expect(allowedDir).toEqual({ ok: true, path: workDir });

    const allowedOutDir = validateSafeLocalPath(join(aliasTmp, "new-out"), { ...opts, kind: "outputDir" });
    expect(allowedOutDir).toEqual({ ok: true, path: join(privateTmp, "new-out") });

    expect(validateSafeLocalPath(join(aliasTmp, "work", "evil-file.csv"), { ...opts, kind: "file" })).toEqual({
      ok: false,
      error: "symlink",
    });
    expect(validateSafeLocalPath(join(aliasTmp, "work", "evil-dir", "nested.csv"), { ...opts, kind: "file" })).toEqual({
      ok: false,
      error: "symlink",
    });
    expect(validateSafeLocalPath(join(aliasTmp, "work", "evil-dir"), { ...opts, kind: "existingDir" })).toEqual({
      ok: false,
      error: "symlink",
    });
  });
});

describe("Bounded directory enumeration in ingest", () => {
  test("skips repository templates when scanning their parent", () => {
    const result = discoverIngestPaths({ rawPaths: undefined, rawDirectories: [resolve("assets")], recursive: true, maxFiles: 100 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.paths.some((path) => isInForbiddenRepositoryRoot(path))).toBe(false);
  });

  it("fails cleanly when cumulative visited entries exceed maxVisitedEntries across hidden and nested entries", () => {
    expect(MAX_VISITED_ENTRIES).toBe(10_000);
    const root = makeTempDir("taxharness-ingest-cap-");
    const sub = join(root, "sub");
    mkdirSync(sub);
    for (let i = 0; i < 6; i += 1) writeFileSync(join(root, `.hidden-${i}`), "x");
    for (let i = 0; i < 6; i += 1) writeFileSync(join(sub, `file-${i}.csv`), "a\n1\n");

    const okResult = discoverIngestPaths({
      rawPaths: undefined,
      rawDirectories: [root],
      recursive: true,
      maxFiles: 20,
      maxVisitedEntries: 13,
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) expect(okResult.paths).toHaveLength(6);

    const cappedResult = discoverIngestPaths({
      rawPaths: undefined,
      rawDirectories: [root],
      recursive: true,
      maxFiles: 20,
      maxVisitedEntries: 10,
    });
    expect(cappedResult.ok).toBe(false);
    if (!cappedResult.ok) expect(cappedResult.error).toContain("maximum visited entry limit (10)");
  });
});

describe("TAXHARNESS_PATH_DIGEST_SECRET and .env.example hygiene", () => {
  it("uses ephemeral per-process HMAC key when unset and TAXHARNESS_PATH_DIGEST_SECRET when set", () => {
    const previous = process.env.TAXHARNESS_PATH_DIGEST_SECRET;
    try {
      delete process.env.TAXHARNESS_PATH_DIGEST_SECRET;
      const samplePath = "/home/bob/tax/w2.pdf";
      const unsalted = createHash("sha256").update(`taxharness-path\0${samplePath}`).digest("hex");
      const first = pathDigestFor(samplePath);
      const second = pathDigestFor(samplePath);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(first).toBe(second);
      expect(first).not.toBe(unsalted);

      process.env.TAXHARNESS_PATH_DIGEST_SECRET = "unit-test-hmac-secret";
      const keyed = pathDigestFor(samplePath);
      const expectedKeyed = createHmac("sha256", "unit-test-hmac-secret").update(`taxharness-path\0${samplePath}`).digest("hex");
      expect(keyed).toBe(expectedKeyed);
      expect(keyed).not.toBe(first);
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_PATH_DIGEST_SECRET;
      else process.env.TAXHARNESS_PATH_DIGEST_SECRET = previous;
    }
  });

  it("documents TAXHARNESS_PATH_DIGEST_SECRET and omits removed env vars in .env.example", () => {
    const envExample = readFileSync(resolve(process.cwd(), ".env.example"), "utf8");
    expect(envExample).toContain("TAXHARNESS_PATH_DIGEST_SECRET=");
    expect(envExample).not.toContain("AUTH_SESSION_SECRET");
    expect(envExample).not.toContain("MCP_ALLOWED_ORIGINS");
    expect(envExample).not.toContain("TAXHARNESS_PUBLIC_ORIGIN");
    expect(envExample).not.toContain("OPENROUTER_BASE_URL");
  });
});
