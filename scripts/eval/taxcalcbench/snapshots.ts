import { createHash, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveNativePdfModels } from "../../../src/ai/index.js";
import { ingestDocuments } from "../../../src/pipeline/index.js";
import { ingestDeps } from "../../../src/server/ingest/index.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { liveTransport } from "./live-transport.js";
import { householdNamesFromPdf } from "./names.js";

type Pdf = { filename: string; content: Uint8Array };
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
export function pdfDigest(files: Pdf[]) {
  return digest(JSON.stringify(files.map(({ filename, content }) => [filename, digest(content)])));
}
export function digestPriorReturn(content: Uint8Array): string {
  return digest(content);
}
export const priorReturnDigest = digestPriorReturn;

type PriorReturnDigestInput = string | Uint8Array | { priorReturnDigest?: string } | undefined;
function priorDigestOf(input: PriorReturnDigestInput, files: Pdf[]): string | undefined {
  if (typeof input === "string" && input) return input;
  if (input instanceof Uint8Array) return digest(input);
  if (input && typeof input === "object" && input.priorReturnDigest) return input.priorReturnDigest;
  const prior = files.find((file) => file.filename === "1040_2024.pdf");
  return prior ? digest(prior.content) : undefined;
}

const Snapshot = z.strictObject({
  version: z.literal(1),
  key: z.string(),
  created: z.iso.datetime(),
  models: z.record(z.string(), z.string()),
  pagesNeedingReview: z.number().int().nonnegative(),
  warnings: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  priorReturnDigest: z.string().optional(),
  taxInput: TaxReturnInputSchema,
});

export async function snapshot(
  dir: string,
  household: string,
  files: Pdf[],
  base: TaxReturnInput,
  capture?: () => Promise<
    Pick<z.input<typeof Snapshot>, "taxInput" | "models" | "costUsd" | "pagesNeedingReview" | "warnings" | "priorReturnDigest">
  >,
  priorReturnDigestInput?: PriorReturnDigestInput,
) {
  if (!/^ty25-(us|ca|il|va|ny)-\d{3}$/.test(household)) throw new Error("Invalid household");
  const key = digest(JSON.stringify([household, pdfDigest(files), base.taxYear, base.filingStatus, base.state]));
  const expectedPriorReturnDigest = priorDigestOf(priorReturnDigestInput, files);
  const path = join(dir, `${household}.json`);
  const parse = (value: unknown, priorReturnDigest?: string) => {
    const parsed = Snapshot.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.key !== key ||
      parsed.data.taxInput.taxYear !== base.taxYear ||
      parsed.data.taxInput.filingStatus !== base.filingStatus ||
      parsed.data.taxInput.state !== base.state ||
      (parsed.data.priorReturnDigest !== undefined && parsed.data.priorReturnDigest !== (priorReturnDigest ?? expectedPriorReturnDigest))
    )
      throw new Error("Snapshot mismatch. Use a new snapshot name.");
    return parsed.data;
  };
  if (existsSync(path)) {
    let stored: unknown;
    try {
      stored = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Error("Unreadable snapshot");
    }
    return { data: parse(stored), fresh: false };
  }
  if (!capture) throw new Error("Missing snapshot. Offline replay never calls a model.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  try {
    if (existsSync(path)) throw new Error("Snapshot already recorded. Replay instead.");
    const captured = await capture();
    const priorReturnDigest = expectedPriorReturnDigest ?? captured.priorReturnDigest;
    const data = parse(
      { version: 1, key, created: new Date().toISOString(), ...captured, ...(priorReturnDigest ? { priorReturnDigest } : {}) },
      priorReturnDigest,
    );
    const tmp = `${path}.${randomUUID()}`;
    writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    try {
      linkSync(tmp, path);
    } finally {
      unlinkSync(tmp);
    }
    return { data, fresh: true };
  } finally {
    unlinkSync(lock);
  }
}

export async function captureSynthetic(household: string, files: Pdf[], base: TaxReturnInput, priorYearPdf?: Uint8Array) {
  const allowed = JSON.parse(readFileSync(new URL("./pdf-digests.json", import.meta.url), "utf8"));
  if (allowed[household] !== pdfDigest(files)) throw new Error("PDFs differ from pinned synthetic fixtures. Upload refused.");
  const env = process.env;
  if (!env.OPENROUTER_API_KEY) throw new Error("Missing OpenRouter configuration");
  const priorPdf = priorYearPdf ?? files.find((file) => file.filename === "1040_2024.pdf")?.content;
  const { primaryNames, spouseNames } = priorPdf ? await householdNamesFromPdf(priorPdf) : { primaryNames: [], spouseNames: [] };
  const { taxYear, filingStatus, state } = base;
  const transport = liveTransport();
  const deps = ingestDeps(env, { taxYear, filingStatus, state, txfReferenceProfile: "v042", primaryNames, spouseNames }, transport);
  try {
    const result = await ingestDocuments(
      files.map((file, uploadIndex) => ({ ...file, uploadIndex, mimeType: "application/pdf" })),
      household,
      taxYear,
      deps,
    );
    transport.check();
    return {
      taxInput: result.taxInput,
      models: resolveNativePdfModels(env),
      costUsd: result.totalCostUsd,
      pagesNeedingReview: result.pagesNeedingReview,
      warnings: result.importWarnings.length,
      ...(priorPdf ? { priorReturnDigest: digest(priorPdf) } : {}),
    };
  } catch {
    transport.check();
    throw new Error("Production ingestion failed. No snapshot written.");
  }
}
