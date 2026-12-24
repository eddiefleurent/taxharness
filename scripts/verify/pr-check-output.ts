export const MAX_FAILURE_OUTPUT_CHARS = 20_000;
const FAILURE_OUTPUT_HEAD_CHARS = 2_000;

export function capFailureOutput(output: string, maxChars = MAX_FAILURE_OUTPUT_CHARS): string {
  if (maxChars <= 0) return "";
  if (output.length <= maxChars) return output;
  if (maxChars < 64) return output.slice(output.length - maxChars);
  const headBudget = Math.min(FAILURE_OUTPUT_HEAD_CHARS, Math.floor(maxChars / 4));
  const head = output.slice(0, headBudget);
  const markerReserve = `\n... [${output.length} chars omitted] ...\n`.length;
  const tailBudget = Math.max(1, maxChars - head.length - markerReserve);
  const tail = output.slice(output.length - tailBudget);
  const omitted = output.length - head.length - tail.length;
  return `${head}\n... [${omitted} chars omitted] ...\n${tail}`;
}
