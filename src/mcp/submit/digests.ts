import { createHash, createHmac, randomBytes } from "node:crypto";

const EPHEMERAL_PATH_DIGEST_KEY = randomBytes(32);

export function pathDigestFor(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  const secret = process.env.TAXHARNESS_PATH_DIGEST_SECRET?.trim();
  const key: string | Buffer = secret && secret.length > 0 ? secret : EPHEMERAL_PATH_DIGEST_KEY;
  return createHmac("sha256", key).update(`taxharness-path\0${raw}`).digest("hex");
}

export function documentIdDigestFor(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  return createHash("sha256").update(`taxharness-document-id\0${raw}`).digest("hex");
}
