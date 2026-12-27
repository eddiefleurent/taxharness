import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { withFormalCache } from "../../scripts/verify/formal-cache.ts";
import { formalZ3CacheMap } from "../../scripts/verify/formal-cache-specs.ts";
import { certify, loadReplayCapture, replayOracle, run } from "./oracles.ts";

const mutations = [
  { file: "additional-medicare", key: "form8959", from: "seNetEarningsCents, -remainingThresholdCents", to: "seNetEarningsCents, -thresholdCents" },
  { file: "federal-other-taxes", key: "form8960", from: "Math.min(netInvestmentIncomeCents, excessMagiCents)", to: "netInvestmentIncomeCents" },
  { file: "individual-credits", key: "form8880", from: "Math.min(netCents, yearParams.saversContributionBaseCents)", to: "netCents" },
  { file: "core/form-8962", key: "form8962", from: "Math.min(excessAptcCents, repaymentCapCents)", to: "excessAptcCents" },
  { file: "core/capital-adjustments", key: "form8949", from: "wash < economicLoss ? wash : economicLoss", to: "wash" },
  { file: "schedule-d", key: "carry", from: "Math.min(lossLine2, lossLine3)", to: "lossLine2" },
];

const root = path.resolve(import.meta.dir, "../..");
const python = process.argv[2];
if (!python) throw new Error("Missing Python interpreter");
async function killEveryMutation(python: string): Promise<void> {
  const scratch = mkdtempSync(path.join(tmpdir(), "taxharness-federal-conservation-"));
  try {
    const capturePath = process.env.TAXHARNESS_BUN_SYNC_CAPTURE;
    const replay = (capturePath ? loadReplayCapture(capturePath) : null) ?? (await certify(python, root, scratch));
    for (const entry of ["src", "formal/z3", "package.json", "tsconfig.json"]) cpSync(path.join(root, entry), path.join(scratch, entry), { recursive: true });
    symlinkSync(path.join(root, "node_modules"), path.join(scratch, "node_modules"), "dir");
    symlinkSync(path.join(root, "config"), path.join(scratch, "config"), "dir");
    async function check({ file, key, from, to }: (typeof mutations)[number]) {
      const target = path.join(scratch, "src/tax", file + ".ts");
      const original = readFileSync(target, "utf8");
      if (original.split(from).length !== 2) throw new Error("Stale mutation: " + file);
      const oracle = replayOracle(key, replay, [key === "carry" ? key : "extraForms." + key]);
      const evaluate = async () => oracle.verdict(await run(process.execPath, oracle.args, scratch, oracle.input));
      if ((await evaluate()) !== null) throw new Error("Pristine sliced replay mismatch: " + key);
      writeFileSync(target, original.replace(from, to));
      const result = await evaluate();
      writeFileSync(target, original);
      if (!result?.startsWith("mismatch " + key + "[") && !result?.startsWith("crash ")) {
        throw new Error("No certified row killed " + key + ": " + result);
      }
      process.stdout.write(`killed ${file} ${result}\n`);
    }
    await mutations.reduce(async (prior, mutation) => { await prior; await check(mutation); }, Promise.resolve());
    process.stdout.write(`Federal conservation: ${mutations.length} killed, 0 survived, 0 stale\n`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const z3 = formalZ3CacheMap("formal", python)["tax-z3"];
if (!z3) throw new Error("tax-z3 has no cache inputs");
const verdict = await withFormalCache(
  {
    ...z3,
    name: "federal-conservation",
    cwd: root,
    entrypoints: ["formal/mutation/federal-conservation.ts"],
    extraInputs: [...(z3.extraInputs ?? []), "config/**"],
  },
  async () => {
    await killEveryMutation(python);
    return { passed: true, value: null };
  },
);
if (verdict.hit) process.stdout.write(`[formal-cache] HIT ${verdict.key} (cached ${verdict.entry?.timestamp})\n`);
