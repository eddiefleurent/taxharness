import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const JUDGE_DIR = "formal/mutation/";
const PLANNER_JUDGE_FILES = ["scripts/verify/pr-plan.ts", "scripts/verify/pr-check-lanes.ts"] as const;
const PLANNER_JUDGE_SET: ReadonlySet<string> = new Set(PLANNER_JUDGE_FILES);
const ACTIVE = "TAXHARNESS_MAIN_JUDGE";
const DATA_FILES = /^formal\/mutation\/(?:equivalent-mutants[^/]*|mutation-limits|mutation-targets|replay-sections|state-mutation-roster|year-coincidence-guards|z3-target-groups|z3-target-manifest)\.ts$/;

export function isJudgeFile(rel: string): boolean {
  if (PLANNER_JUDGE_SET.has(rel)) return true;
  return rel.startsWith(JUDGE_DIR) && rel.endsWith(".ts") && !DATA_FILES.test(rel);
}

function git(root: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

export function isDelegatedJudge(): boolean {
  return process.env[ACTIVE] !== undefined;
}

export function changeRoot(root: string): string {
  return process.env[ACTIVE] ?? root;
}

export function mergeBase(root: string, baseRef: string): string {
  return git(root, ["merge-base", baseRef, "HEAD"]);
}

export async function withTree<T>(
  root: string,
  ref: string,
  overlay: { ref: string; files: readonly string[] } | null,
  task: (dir: string) => T | Promise<T>,
): Promise<T> {
  const parent = mkdtempSync(path.join(tmpdir(), "taxharness-tree-"));
  const dir = path.join(parent, "tree");
  try {
    git(root, ["worktree", "add", "--quiet", "--detach", dir, ref]);
    if (overlay !== null && overlay.files.length > 0) git(dir, ["checkout", "--quiet", overlay.ref, "--", ...overlay.files]);
    for (const shared of ["node_modules", "formal/.venv"]) {
      if (existsSync(path.join(root, shared)) && !existsSync(path.join(dir, shared))) symlinkSync(path.join(root, shared), path.join(dir, shared), "dir");
    }
    return await task(dir);
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: root, stdio: "ignore" });
    rmSync(parent, { recursive: true, force: true });
  }
}

export function judgeFilesAt(root: string, ref: string): string[] {
  return lines(git(root, ["ls-tree", "-r", "--name-only", ref, "--", JUDGE_DIR])).filter(isJudgeFile);
}

export function changedJudgeFiles(root: string, base: string): string[] {
  return lines(git(root, ["diff", "--name-only", base, "HEAD", "--", JUDGE_DIR, ...PLANNER_JUDGE_FILES])).filter(isJudgeFile);
}

function runIn(judged: string, dir: string, script: string, args: readonly string[], clearOracleEnv = false): number {
  const env: NodeJS.ProcessEnv = { ...process.env, [ACTIVE]: judged };
  if (clearOracleEnv) {
    delete env.TAXHARNESS_ORACLE_CAPTURE_DIR;
    delete env.TAXHARNESS_REQUIRE_ORACLE_CAPTURE;
  }
  const run = spawnSync(process.execPath, [path.join(dir, script), ...args], { cwd: dir, stdio: "inherit", env });
  return run.status ?? 1;
}

function withoutBase(args: readonly string[]): string[] {
  const at = args.indexOf("--changed-from");
  return at < 0 ? [...args] : [...args.slice(0, at), ...args.slice(at + 2)];
}

export function stripOracleDirArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg === "--oracle-dir") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--oracle-dir=")) continue;
    out.push(arg);
  }
  return out;
}

export async function runMainsJudge(root: string, script: string, baseRef: string, args: readonly string[]): Promise<number | null> {
  if (isDelegatedJudge()) return null;
  const base = mergeBase(root, baseRef);
  const changed = changedJudgeFiles(root, base);
  if (changed.length === 0) return null;
  const mainFiles = judgeFilesAt(root, base);
  if (!mainFiles.includes(`${JUDGE_DIR}main-judge.ts`)) {
    console.log("judge: main has no saved judge yet, so this change is judged by its own");
    return null;
  }
  console.log(`judge: this change edits ${changed.length} judge file(s), so main's version judges it (${changed.join(", ")})`);
  const code = await withTree(root, "HEAD", { ref: base, files: mainFiles }, (dir) => runIn(root, dir, script, stripOracleDirArgs(args), true));
  if (code === 0) return 0;
  console.log("judge: main's version rejects this change. Checking that it still accepts main itself.");
  if ((await withTree(root, base, null, (dir) => runIn(dir, dir, script, withoutBase(stripOracleDirArgs(args)), true))) === 0) {
    console.log("judge: main's version accepts main, so its verdict stands. If the judge change is right, merge it on its own first.");
    return code;
  }
  console.log("judge: main's version rejects main too, so it is broken. This change's own version decides.");
  return null;
}
