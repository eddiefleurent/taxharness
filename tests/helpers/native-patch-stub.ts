export function patchAwareContent(prompt: string, output: object | string): string {
  if (typeof output === "string") return output;
  if (!prompt.includes("patch-only")) return JSON.stringify(output);
  const section = prompt.split("FLAGGED KEYS")[1]?.split("DISPUTES")[0] ?? "";
  const keys = [...section.matchAll(/^- (\w+)$/gm)].map((match) => match[1]!);
  const source = output as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(keys.map((key) => [key, source[key] ?? (key === "taxYear" ? null : [])])));
}
