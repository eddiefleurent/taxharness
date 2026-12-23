import { readFileSync } from "node:fs";
import { z } from "zod";

const RatchetSchema = z.object({ files: z.record(z.string(), z.number().int().nonnegative()).default({}) });

export function parseRatchet(path: string) {
  return RatchetSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
