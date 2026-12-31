import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runProperty } from "../helpers/property-harness.js";

const MAIN = `import sys
from pathlib import Path
sys.path.append(str(Path(__file__).resolve().parent))
import proof_cache
import toy

ran = []
def once(name, work):
    def run():
        ran.append(name)
        return work()
    return run

for name in sys.argv[1].split(","):
    try:
        proof_cache.reuse(name, sys.argv[2], once(name, getattr(toy, name)))
    except ValueError:
        pass
print("RAN " + ",".join(ran))
`;
const TOY = `import subprocess
import proof_cache
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]

def reads_rates():
    print("proved", (ROOT / "data/rates.txt").read_text())
    return {"rows": [1, "a", None, True]}

def reads_nothing():
    return None

def fails():
    raise ValueError("counterexample")

def starts_a_process():
    subprocess.run(["true"], check=True)

def lists_a_folder():
    return sorted(p.name for p in (ROOT / "data").iterdir())

def wraps_reads_rates():
    return proof_cache.reuse("reads_rates", "2025", reads_rates)

def imports_fractions():
    import fractions
    print("frac", fractions.Fraction(1, 2))
    return "1/2"

def wraps_imports_fractions():
    return proof_cache.reuse("imports_fractions", "2025", imports_fractions)

def returns_a_tuple():
    return (1, 2)
`;
const SAVED = ["reads_rates", "reads_nothing"];
const NEVER_SAVED = ["fails", "starts_a_process", "lists_a_folder", "returns_a_tuple"];
const workspaces: string[] = [];
afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

class Workspace {
  readonly root = mkdtempSync(path.join(tmpdir(), "taxharness-proof-reuse-"));

  constructor() {
    workspaces.push(this.root);
    mkdirSync(path.join(this.root, "formal/z3"), { recursive: true });
    mkdirSync(path.join(this.root, "data"));
    copyFileSync("formal/z3/proof_cache.py", path.join(this.root, "formal/z3/proof_cache.py"));
    this.write("formal/z3/check-tax.py", MAIN);
    this.write("formal/z3/toy.py", TOY);
    this.write("data/rates.txt", "10");
    this.write("data/unread.txt", "0");
  }

  write(rel: string, text: string): void {
    const full = path.join(this.root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }

  runEach(names: readonly string[], env: NodeJS.ProcessEnv = {}, argument = "2025"): { ran: string[]; output: string } {
    const results = names.map((name) => this.run([name], env, argument));
    return { ran: results.flatMap((result) => result.ran), output: results.map((result) => result.output).join("") };
  }

  run(names: readonly string[], env: NodeJS.ProcessEnv = {}, argument = "2025"): { ran: string[]; output: string; status: number | null } {
    const result = spawnSync("python3", ["-B", "formal/z3/check-tax.py", names.join(","), argument], {
      cwd: this.root,
      encoding: "utf8",
      env: { ...process.env, TAXHARNESS_FORMAL_CACHE_DIR: path.join(this.root, "saved"), TAXHARNESS_PROOF_CACHE: "read-write", ...env },
    });
    const ran = /RAN (.*)/.exec(result.stdout)?.[1] ?? "";
    return { ran: ran.split(",").filter(Boolean), output: `${result.stdout}${result.stderr}`, status: result.status };
  }

  saved(): string[] {
    try {
      return readdirSync(path.join(this.root, "saved/proofs"));
    } catch {
      return [];
    }
  }
}

describe("reusing a finished proof", () => {
  it("runs a proof again exactly when a file it read, its code, its arguments or its limits changed", () => {
    const changes: Record<string, { edit?: (at: Workspace) => void; env?: NodeJS.ProcessEnv; argument?: string; again: string[] }> = {
      nothing: { again: [] },
      "a file no proof read": { edit: (at) => at.write("data/unread.txt", "1"), again: [] },
      "the file one proof read": { edit: (at) => at.write("data/rates.txt", "12"), again: ["reads_rates"] },
      "the proof code": { edit: (at) => at.write("formal/z3/toy.py", `${TOY}\nEXTRA = 1\n`), again: SAVED },
      "the runner": { edit: (at) => at.write("formal/z3/check-tax.py", `${MAIN}\n`), again: SAVED },
      "an unrelated file in formal/z3": { edit: (at) => at.write("formal/z3/unrelated.py", ""), again: [] },
      "a file shadowing an imported stdlib module": { edit: (at) => at.write("formal/z3/subprocess.py", ""), again: SAVED },
      "a package shadowing an imported stdlib module": { edit: (at) => at.write("formal/z3/subprocess/__init__.py", ""), again: SAVED },
      "the arguments": { argument: "2026", again: SAVED },
      "a solver limit": { env: { TAXHARNESS_Z3_TIMEOUT_MS: "5" }, again: SAVED },
    };
    runProperty({
      name: "reuse follows the inputs",
      runs: 24,
      baseSeed: 0x9e0f_ca5e,
      generate: (rng) => ({
        change: Object.keys(changes)[rng.int(0, Object.keys(changes).length - 1)] ?? "nothing",
        reverse: rng.bool(0.5),
      }),
      check: ({ change, reverse }) => {
        const { edit, env, argument, again } = changes[change] ?? { again: [] };
        const at = new Workspace();
        const names = reverse ? [...SAVED].reverse() : SAVED;
        expect(at.runEach(names).ran).toEqual(names);
        edit?.(at);
        const second = at.runEach(names, env, argument);
        expect(second.ran, change).toEqual(names.filter((name) => again.includes(name)));
        if (change !== "the file one proof read") expect(second.output).toContain("proved 10");
      },
    });
  }, 60_000);

  it("reruns a proof built on a reused one when a file only the inner proof read changes", () => {
    const at = new Workspace();
    expect(at.run(["reads_rates"]).ran).toEqual(["reads_rates"]);
    const outer = at.run(["wraps_reads_rates"]);
    expect(outer.output).toContain("reused: reads_rates");
    expect(outer.ran).toEqual(["wraps_reads_rates"]);
    expect(at.run(["wraps_reads_rates"]).ran).toEqual([]);
    at.write("data/rates.txt", "12");
    const changed = at.run(["wraps_reads_rates"]);
    expect(changed.ran).toEqual(["wraps_reads_rates"]);
    expect(changed.output).toContain("proved 12");
  });

  it("reruns a proof built on a reused one when a new module shadows an import from only the inner proof", () => {
    const at = new Workspace();
    expect(at.run(["imports_fractions"]).ran).toEqual(["imports_fractions"]);
    const outer = at.run(["wraps_imports_fractions"]);
    expect(outer.output).toContain("reused: imports_fractions");
    expect(outer.ran).toEqual(["wraps_imports_fractions"]);
    at.write("formal/z3/unrelated.py", "");
    expect(at.run(["wraps_imports_fractions"]).ran).toEqual([]);
    at.write(
      "formal/z3/fractions.py",
      'class Fraction:\n    def __init__(self, a, b): self.v = f"{a}/{b}!"\n    def __str__(self): return self.v\n',
    );
    const shadowed = at.run(["wraps_imports_fractions"]);
    expect(shadowed.ran).toEqual(["wraps_imports_fractions"]);
    expect(shadowed.output).toContain("frac 1/2!");
  });

  it("invalidates a cached proof when a compiled bytecode or extension module shadows an imported stdlib module", () => {
    const extSuffix = spawnSync("python3", ["-c", "import importlib.machinery as m; print(m.EXTENSION_SUFFIXES[0], end='')"], {
      encoding: "utf8",
    }).stdout;
    expect(extSuffix.length).toBeGreaterThan(0);

    const extWorkspace = new Workspace();
    expect(extWorkspace.run(["imports_fractions"]).ran).toEqual(["imports_fractions"]);
    expect(extWorkspace.run(["wraps_imports_fractions"]).ran).toEqual(["wraps_imports_fractions"]);
    expect(extWorkspace.run(["wraps_imports_fractions"]).ran).toEqual([]);
    extWorkspace.write(`formal/z3/fractions${extSuffix}`, "");
    const extShadowed = extWorkspace.run(["wraps_imports_fractions"]);
    expect(extShadowed.output).not.toContain("reused: wraps_imports_fractions");
    expect(extShadowed.status).not.toBe(0);
    expect(extShadowed.output).toContain("ImportError");

    const pycWorkspace = new Workspace();
    expect(pycWorkspace.run(["imports_fractions"]).ran).toEqual(["imports_fractions"]);
    expect(pycWorkspace.run(["wraps_imports_fractions"]).ran).toEqual(["wraps_imports_fractions"]);
    expect(pycWorkspace.run(["wraps_imports_fractions"]).ran).toEqual([]);
    const srcPath = path.join(pycWorkspace.root, "shadow_fractions.py");
    const pycPath = path.join(pycWorkspace.root, "formal/z3/fractions.pyc");
    writeFileSync(srcPath, 'class Fraction:\n    def __init__(self, a, b): self.v = f"{a}/{b}*"\n    def __str__(self): return self.v\n');
    const compiled = spawnSync(
      "python3",
      ["-c", "import py_compile, sys; py_compile.compile(sys.argv[1], cfile=sys.argv[2], doraise=True)", srcPath, pycPath],
      { encoding: "utf8" },
    );
    expect(compiled.status, compiled.stderr).toBe(0);
    const pycShadowed = pycWorkspace.run(["wraps_imports_fractions"]);
    expect(pycShadowed.ran).toEqual(["wraps_imports_fractions"]);
    expect(pycShadowed.output).toContain("frac 1/2*");
  });

  it("never saves a failure or a proof whose inputs it cannot see", () => {
    const at = new Workspace();
    for (const name of NEVER_SAVED) {
      expect(at.run([name]).ran).toEqual([name]);
      expect(at.run([name]).ran, name).toEqual([name]);
    }
    expect(at.saved()).toEqual([]);
  });

  it("still passes when the results can't be saved", () => {
    const at = new Workspace();
    at.write("saved", "a file, not a folder");
    const result = at.run(SAVED);
    expect(result.status, result.output).toBe(0);
    expect(result.ran).toEqual(SAVED);
  });

  it("is off by default, only writes when told to only write, and refuses an unknown setting", () => {
    const at = new Workspace();
    expect(at.run(SAVED, { TAXHARNESS_PROOF_CACHE: "" }).ran).toEqual(SAVED);
    expect(at.saved()).toEqual([]);
    for (let round = 0; round < 2; round += 1) expect(at.run(SAVED, { TAXHARNESS_PROOF_CACHE: "write-only" }).ran).toEqual(SAVED);
    expect(at.saved()).toHaveLength(SAVED.length);
    expect(at.run(SAVED).ran).toEqual([]);
    expect(at.run(SAVED, { TAXHARNESS_PROOF_CACHE: "yes" }).status).not.toBe(0);
  });

  it("still saves and reuses proofs when sys.path has a relative non-filesystem finder hook", () => {
    const at = new Workspace();
    at.write("formal/z3/check-tax.py", `import sys\nsys.path.append("__editable__.fake-0.0.1.finder.__path_hook__")\n${MAIN}`);
    expect(at.runEach(SAVED).ran).toEqual(SAVED);
    expect(at.saved()).toHaveLength(SAVED.length);
    const second = at.runEach(SAVED);
    expect(second.ran).toEqual([]);
    expect(second.output).toContain("proved 10");
  });

  it("is on only for the pull request jobs and main mutation oracles, write-only on main formal-verify, and never in the nightly run", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    const uses = ci.split("\n").filter((line) => line.includes("TAXHARNESS_PROOF_CACHE"));
    expect(uses.map((line) => line.trim())).toEqual([
      'run: echo "TAXHARNESS_PROOF_CACHE=read-write" >> "$GITHUB_ENV"',
      'run: echo "TAXHARNESS_PROOF_CACHE=read-write" >> "$GITHUB_ENV"',
      "TAXHARNESS_PROOF_CACHE: $" + "{{ github.event_name == 'schedule' && 'write-only' || 'read-write' }}",
      'run: echo "TAXHARNESS_PROOF_CACHE=read-write" >> "$GITHUB_ENV"',
    ]);
    expect(ci).toMatch(/if: matrix\.lane == 'checks'\n\s+run: echo "TAXHARNESS_PROOF_CACHE/);
    expect(ci).toMatch(/name: Reuse finished Z3 proofs\n\s+run: echo "TAXHARNESS_PROOF_CACHE/);
    expect(ci).toMatch(/if: steps\.check-needed\.outputs\.needed == 'true'\n\s+run: echo "TAXHARNESS_PROOF_CACHE/);
    expect(readFileSync(".github/workflows/formal-nightly.yml", "utf8")).not.toContain("TAXHARNESS_PROOF_CACHE");
  });
});
