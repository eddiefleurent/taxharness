import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "./claim-inputs.ts";

export interface ClaimFind {
  readonly key: string;
  readonly section: string;
  readonly input: string;
  readonly detail: string;
}

function parseFind(value: unknown): ClaimFind | null {
  if (!isRecord(value)) return null;
  const { key, section, input, detail } = value;
  if (typeof key !== "string" || typeof section !== "string" || typeof input !== "string" || typeof detail !== "string") return null;
  return { key, section, input, detail };
}

export function readClaimFinds(dir: string | undefined): ClaimFind[] {
  if (dir === undefined || !existsSync(dir)) return [];
  const finds = new Map<string, ClaimFind>();
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    if (!file.endsWith(".json")) continue;
    const parsed: unknown = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    if (!Array.isArray(parsed)) throw new Error(`${file} is not a list of claim finds`);
    for (const item of parsed) {
      const find = parseFind(item);
      if (find === null) throw new Error(`${file} holds a malformed claim find`);
      finds.set(find.key, find);
    }
  }
  return [...finds.values()];
}

export function writeClaimFinds(file: string, finds: readonly ClaimFind[]): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(finds, null, 2)}\n`, "utf8");
}
