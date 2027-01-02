export type CacheMode = "read-write" | "write-only" | "bypass";

export function resolveFormalCacheMode(env: NodeJS.ProcessEnv = process.env): CacheMode {
  if (env.TAXHARNESS_FORMAL_NOCACHE === "1") return "bypass";
  if (env.TAXHARNESS_FORMAL_CACHE_MODE === "write-only") return "write-only";
  if (env.TAXHARNESS_FORMAL_CACHE_MODE === "read-write") return "read-write";
  if (env.GITHUB_EVENT_NAME === "schedule" || env.GITHUB_EVENT_NAME === "push") return "bypass";
  return "read-write";
}

export function resolveTestCacheMode(env: NodeJS.ProcessEnv = process.env): CacheMode {
  if (env.TAXHARNESS_TEST_NOCACHE === "1" || env.TAXHARNESS_FORMAL_NOCACHE === "1") return "bypass";
  if (env.TAXHARNESS_FC_SEED === "random") return "bypass";
  if (env.TAXHARNESS_TEST_CACHE_MODE === "write-only") return "write-only";
  if (env.GITHUB_EVENT_NAME === "schedule" || env.GITHUB_EVENT_NAME === "push") return "bypass";
  return "read-write";
}
