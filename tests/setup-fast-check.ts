import * as fc from "fast-check";

export const DEFAULT_FAST_CHECK_SEED = 0x5441_5831;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;
const INTEGER_PATTERN = /^-?\d+$/;

export type FastCheckSeedConfig = { mode: "fixed"; seed: number } | { mode: "random" };

export function parseFastCheckSeed(raw: string | undefined): FastCheckSeedConfig {
  if (raw === undefined || raw === "") return { mode: "fixed", seed: DEFAULT_FAST_CHECK_SEED };
  if (raw === "random") return { mode: "random" };
  if (!INTEGER_PATTERN.test(raw)) {
    throw new Error(`Invalid TAXHARNESS_FC_SEED=${JSON.stringify(raw)}: expected a 32-bit signed integer or "random"`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < INT32_MIN || parsed > INT32_MAX) {
    throw new Error(`Invalid TAXHARNESS_FC_SEED=${JSON.stringify(raw)}: expected an integer in [${INT32_MIN}, ${INT32_MAX}]`);
  }
  return { mode: "fixed", seed: parsed === 0 ? 0 : parsed };
}

export function configureFastCheckFromEnv(env: NodeJS.ProcessEnv = process.env): FastCheckSeedConfig {
  const config = parseFastCheckSeed(env.TAXHARNESS_FC_SEED);
  if (config.mode === "fixed") {
    fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: config.seed });
  } else {
    const current = { ...fc.readConfigureGlobal() };
    delete current.seed;
    fc.resetConfigureGlobal();
    if (Object.keys(current).length > 0) fc.configureGlobal(current);
  }
  return config;
}

configureFastCheckFromEnv(process.env);
