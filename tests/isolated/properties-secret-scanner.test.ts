import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isPureVariableExpansion,
  isSecretFilename,
  listFiles,
  scanFilenames,
  scanFiles,
  scanText,
} from "../../scripts/lint/lint-secrets.js";

const REPO_ROOT = process.cwd();
const GITLEAKS_CONFIG = join(REPO_ROOT, ".gitleaks.toml");
const GITLEAKS_WORKTREE_CONFIG = join(REPO_ROOT, ".gitleaks.worktree.toml");
const PLANTED_LIVE_KEY = ["sk", "or", "v1", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("-");
const PREVIOUSLY_ALLOWLISTED_TRACKED_FILES = [
  ".env.example",
  "tests/helpers/synthetic-templates.ts",
  "tests/helpers/cash-md-oracles.ts",
  "tests/helpers/cash-md-oracles-builders.ts",
  "tests/helpers/family-return-oracle-2025.ts",
];

function resolveGitleaksBinary(): string | null {
  const fromPath = spawnSync("which", ["gitleaks"], { encoding: "utf8" });
  if (fromPath.status === 0) {
    const candidate = fromPath.stdout.trim();
    if (candidate.length > 0 && existsSync(candidate)) return candidate;
  }
  const localBin = join(homedir(), ".local", "bin", "gitleaks");
  return existsSync(localBin) ? localBin : null;
}

const GITLEAKS_BIN = resolveGitleaksBinary();

const dirs: string[] = [];
let originalCwd = process.cwd();

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  process.chdir(originalCwd);
  originalCwd = process.cwd();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("lint-secrets scanner", () => {
  it("catches a planted realistic live key in the scanned worker-test-server paths", () => {
    for (const file of ["tests/worker-test-server/planted.ts", "tests/helpers/worker-test-server.ts"]) {
      const findings = scanText(file, `export const planted = "${PLANTED_LIVE_KEY}";\n`);
      expect(
        findings.map((f) => f.rule),
        file,
      ).toContain("openrouter-key");
      expect(findings.some((f) => f.preview.includes(PLANTED_LIVE_KEY))).toBe(false);
    }
  });

  it("catches a planted live key in a real temp file via scanFiles", () => {
    const dir = tempDir("secret-scan-");
    const file = join(dir, "planted.ts");
    writeFileSync(file, `const k = "${PLANTED_LIVE_KEY}";\n`);
    const findings = scanFiles([file], false);
    expect(findings.map((f) => f.rule)).toContain("openrouter-key");
  });

  it("flags secret filenames (.env, .env.local, .dev.vars, .envrc) and passes examples", () => {
    for (const name of [".env", ".env.local", ".dev.vars", ".envrc", "config/.env.production", "sub/.dev.vars"]) {
      expect(isSecretFilename(name), name).toBe(true);
      const findings = scanFilenames([name]);
      expect(findings).toHaveLength(1);
      expect(findings[0]!.rule).toBe("secret-file-committed");
    }
    for (const name of [".env.example", ".dev.vars.example", "config/.dev.vars.example", "src/index.ts"]) {
      expect(isSecretFilename(name), name).toBe(false);
      expect(scanFilenames([name])).toEqual([]);
    }
  });

  it("flags a secret committed in a real temp file via scanFiles", () => {
    const dir = tempDir("secret-scan-env-");
    const file = join(dir, ".envrc");
    writeFileSync(file, "export TOKEN=whatever\n");
    const findings = scanFiles([file], false);
    expect(findings.map((f) => f.rule)).toContain("secret-file-committed");
  });

  it("catches a staged secret in the git index even after the working tree is cleaned", () => {
    const repo = tempDir("secret-scan-git-");
    const rel = "tests/worker-test-server/planted.ts";
    const abs = join(repo, rel);
    mkdirSync(join(repo, "tests/worker-test-server"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
    writeFileSync(abs, `export const planted = "${PLANTED_LIVE_KEY}";\n`);
    execFileSync("git", ["add", rel], { cwd: repo });
    writeFileSync(abs, 'export const planted = "clean";\n');

    originalCwd = process.cwd();
    process.chdir(repo);
    try {
      const stagedBlob = execFileSync("git", ["show", `:${rel}`], { cwd: repo, encoding: "utf8" });
      expect(stagedBlob).toContain(PLANTED_LIVE_KEY);
      const stagedFiles = listFiles(true);
      expect(stagedFiles).toContain(rel);
      const findings = scanFiles(stagedFiles, true);
      expect(findings.filter((f) => f.file === rel).map((f) => f.rule)).toContain("openrouter-key");
      expect(scanText(rel, 'export const planted = "clean";\n')).toEqual([]);
    } finally {
      process.chdir(originalCwd);
    }
  });

  it("ignores pure shell and template variable expansions in secret-assignment", () => {
    const safeLines = [
      `local token="\${GH_TOKEN:-\${GITHUB_TOKEN:-}}"`,
      `API_TOKEN="\${API_TOKEN_ENV_VAR}"`,
      'API_SECRET="$LONG_SECRET_ENV_VAR"',
      `GITHUB_TOKEN="\${{secrets.GITHUB_TOKEN}}"`,
      `AUTH_TOKEN="\${PRIMARY_AUTH_TOKEN:-$FALLBACK_AUTH_TOKEN}"`,
    ];
    for (const line of safeLines) {
      expect(scanText("scripts/dev/example.sh", `${line}\n`), line).toEqual([]);
    }
  });

  it("flags literal fallbacks, mixed literals, and malformed expansions in secret-assignment", () => {
    const unsafeLines = [
      `local token="\${GH_TOKEN:-AbCdEf1234567890XyZ}"`,
      `local token="\${GH_TOKEN:-\${GITHUB_TOKEN:-AbCdEf1234567890XyZ}}"`,
      `API_TOKEN="prefix_\${VAR}_1234567890"`,
      `API_TOKEN="\${VAR}_1234567890123456"`,
      `local token="\${GH_TOKEN:-\${GITHUB_TOKEN:-}"`,
      `local token="\${GITHUB_API_TOKEN:-}}"`,
      `API_TOKEN="\${{secrets.TOKEN || '${["AbCdEf", "1234567890", "XyZ"].join("")}'}}"`,
    ];
    for (const line of unsafeLines) {
      const findings = scanText("scripts/dev/example.sh", `${line}\n`);
      expect(
        findings.map((f) => f.rule),
        line,
      ).toContain("secret-assignment");
    }
  });

  it("validates pure variable expansion syntax edge cases directly", () => {
    for (const value of [
      "$LONG_SECRET_ENV_VAR",
      `\${API_TOKEN_ENV_VAR}`,
      `\${GH_TOKEN:-\${GITHUB_TOKEN:-}}`,
      `\${A:-$B}`,
      `\${A:+\${B-}}`,
      `\${{secrets.GITHUB_TOKEN}}`,
      `\${{ secrets.GITHUB_TOKEN }}`,
    ]) {
      expect(isPureVariableExpansion(value), value).toBe(true);
    }
    for (const value of [
      "",
      "$",
      `\${}`,
      "$1234567890123456",
      `\${GH_TOKEN:-AbCdEf1234567890XyZ}`,
      `prefix_\${VAR}_1234567890`,
      `\${VAR}_1234567890`,
      `\${GH_TOKEN:-\${GITHUB_TOKEN:-}`,
      `\${GH_TOKEN:-}}`,
      `\${{secrets.GITHUB_TOKEN}}extra`,
      `\${{secrets.A || 'hardcoded12345678'}}`,
      `\${VAR:-$OTHER-literal}`,
    ]) {
      expect(isPureVariableExpansion(value), value).toBe(false);
    }
  });

  it("flags private directory paths under data/private/ and tests/fixtures/private/", () => {
    for (const path of [
      "data/private/example.txt",
      "data/private/2025/w2.pdf",
      "data/private/nested.example",
      "tests/fixtures/private/sample.json",
      "tests/fixtures/private/2025/return.json",
      "./data/private/example.txt",
      "tests\\fixtures\\private\\sample.json",
    ]) {
      expect(isSecretFilename(path), path).toBe(true);
      const findings = scanFilenames([path]);
      expect(findings, path).toHaveLength(1);
      expect(
        findings.map((f) => f.rule),
        path,
      ).toContain("secret-file-committed");
      const fileFindings = scanFiles([path], false);
      expect(
        fileFindings.map((f) => f.rule),
        path,
      ).toContain("secret-file-committed");
    }
    for (const safe of ["data/public/example.txt", "tests/fixtures/sample.json", "src/private/index.ts"]) {
      expect(isSecretFilename(safe), safe).toBe(false);
      expect(scanFilenames([safe]), safe).toEqual([]);
    }
  });

  it.skipIf(GITLEAKS_BIN === null)(
    "catches a planted live key in each previously allowlisted tracked file via gitleaks",
    () => {
      const gitleaks = GITLEAKS_BIN;
      if (gitleaks === null) return;
      const cleanWorkspace = tempDir("secret-scan-gitleaks-clean-");
      const originals = new Map<string, string>();
      for (const relPath of PREVIOUSLY_ALLOWLISTED_TRACKED_FILES) {
        const original = readFileSync(join(REPO_ROOT, relPath), "utf8");
        originals.set(relPath, original);
        const copyPath = join(cleanWorkspace, relPath);
        mkdirSync(dirname(copyPath), { recursive: true });
        writeFileSync(copyPath, original);
      }

      const cleanRun = spawnSync(
        gitleaks,
        ["detect", "--source", cleanWorkspace, "--config", GITLEAKS_CONFIG, "--redact", "--no-banner", "--no-git"],
        { encoding: "utf8" },
      );
      expect(cleanRun.status, `clean copies should pass gitleaks: ${cleanRun.stderr}`).toBe(0);

      for (const relPath of PREVIOUSLY_ALLOWLISTED_TRACKED_FILES) {
        const workspace = tempDir("secret-scan-gitleaks-");
        const copyPath = join(workspace, relPath);
        mkdirSync(dirname(copyPath), { recursive: true });
        const original = originals.get(relPath);
        if (original === undefined) throw new Error(`missing original for ${relPath}`);
        writeFileSync(copyPath, `${original}\n${PLANTED_LIVE_KEY}\n`);
        const plantedRun = spawnSync(
          gitleaks,
          ["detect", "--source", workspace, "--config", GITLEAKS_CONFIG, "--redact", "--no-banner", "--no-git"],
          { encoding: "utf8" },
        );
        expect(plantedRun.status, `${relPath} with planted live key must fail gitleaks`).toBe(1);
      }
    },
    30_000,
  );

  it.skipIf(GITLEAKS_BIN === null)(
    "catches a secret added in an earlier commit and removed in HEAD via gitleaks git",
    () => {
      const gitleaks = GITLEAKS_BIN;
      if (gitleaks === null) return;
      const repo = tempDir("secret-scan-history-");
      const target = join(repo, "app.ts");
      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });

      writeFileSync(target, "export const value = 1;\n");
      execFileSync("git", ["add", "app.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "base"], { cwd: repo });
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

      writeFileSync(target, `export const key = "${PLANTED_LIVE_KEY}";\n`);
      execFileSync("git", ["add", "app.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "add secret"], { cwd: repo });

      writeFileSync(target, "export const value = 2;\n");
      execFileSync("git", ["add", "app.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "remove secret"], { cwd: repo });

      const worktreeRun = spawnSync(
        gitleaks,
        ["detect", "--source", repo, "--config", GITLEAKS_CONFIG, "--redact", "--no-banner", "--no-git"],
        { encoding: "utf8" },
      );
      expect(worktreeRun.status).toBe(0);

      const historyRun = spawnSync(
        gitleaks,
        ["git", "--config", GITLEAKS_CONFIG, "--redact", "--no-banner", `--log-opts=${baseSha}..HEAD`, "."],
        { cwd: repo, encoding: "utf8" },
      );
      expect(historyRun.status).toBe(1);
    },
    15_000,
  );

  it.skipIf(GITLEAKS_BIN === null)(
    "ignores local env/private files in the working-tree config but catches committed then deleted ones in history",
    () => {
      const gitleaks = GITLEAKS_BIN;
      if (gitleaks === null) return;
      const localWorkspace = tempDir("secret-scan-local-files-");
      for (const relPath of [".env", "data/private/2025/w2.txt", "tests/fixtures/private/return.json"]) {
        const filePath = join(localWorkspace, relPath);
        mkdirSync(dirname(filePath), { recursive: true });
        writeFileSync(filePath, `TOKEN=${PLANTED_LIVE_KEY}\n`);
      }
      const worktreeRun = spawnSync(
        gitleaks,
        ["detect", "--source", localWorkspace, "--config", GITLEAKS_WORKTREE_CONFIG, "--redact", "--no-banner", "--no-git"],
        { encoding: "utf8" },
      );
      expect(worktreeRun.status, `worktree config should ignore local env/private files: ${worktreeRun.stderr}`).toBe(0);

      const repo = tempDir("secret-scan-history-env-");
      execFileSync("git", ["init", "-q"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo });
      writeFileSync(join(repo, "base.txt"), "base\n");
      execFileSync("git", ["add", "base.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "base"], { cwd: repo });
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
      writeFileSync(join(repo, ".env"), `TOKEN=${PLANTED_LIVE_KEY}\n`);
      execFileSync("git", ["add", "-f", ".env"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "add env secret"], { cwd: repo });
      execFileSync("git", ["rm", "-q", ".env"], { cwd: repo });
      execFileSync("git", ["commit", "-qm", "remove env"], { cwd: repo });

      const historyRun = spawnSync(
        gitleaks,
        ["git", "--config", GITLEAKS_CONFIG, "--redact", "--no-banner", `--log-opts=${baseSha}..HEAD`, "."],
        { cwd: repo, encoding: "utf8" },
      );
      expect(historyRun.status, "history scan must catch a committed then deleted .env secret").toBe(1);
    },
    15_000,
  );
});
