import type { ComplexityLimits } from "../pipeline/input/sanitize.js";

export const LOCAL_STDIO_MAX_FILE_BYTES = 32 * 1024 * 1024;
export const LOCAL_COMPLEXITY_LIMITS: ComplexityLimits = { maxDepth: 48, maxNodes: 250_000, maxArrayLength: 25_000 };
