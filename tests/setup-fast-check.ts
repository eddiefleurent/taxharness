import * as fc from "fast-check";

export const DEFAULT_FC_SEED = 0x54415848;
const MIN_INT32 = -2_147_483_648;
const MAX_INT32 = 2_147_483_647;
const INT_PATTERN = /^-?\d+$/;

export function parseFastCheckSeed(raw: string | undefined): number | "random" {
  if (raw === undefined) return DEFAULT_FC_SEED;
  if (raw === "random") return "random";
  if (!INT_PATTERN.test(raw)) {
    throw new Error(`Invalid TAXHARNESS_FC_SEED: ${JSON.stringify(raw)} (expected 32-bit integer or "random")`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_INT32 || parsed > MAX_INT32) {
    throw new Error(`Invalid TAXHARNESS_FC_SEED: ${JSON.stringify(raw)} (expected 32-bit integer or "random")`);
  }
  return parsed === 0 ? 0 : parsed;
}

export function configureFastCheckFromEnv(env: NodeJS.ProcessEnv = process.env): number | "random" {
  const mode = parseFastCheckSeed(env.TAXHARNESS_FC_SEED);
  const current = fc.readConfigureGlobal();
  if (mode === "random") {
    const { seed: _removed, ...rest } = current;
    if (Object.keys(rest).length === 0) fc.resetConfigureGlobal();
    else fc.configureGlobal(rest);
    return "random";
  }
  fc.configureGlobal({ ...current, seed: mode });
  return mode;
}

configureFastCheckFromEnv();
