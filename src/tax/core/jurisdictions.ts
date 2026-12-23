import { W2_STATE_POSTAL_CODES } from "./schemas.js";

const W2_JURISDICTIONS: readonly string[] = W2_STATE_POSTAL_CODES;

export function isW2Jurisdiction(value: string | undefined): boolean {
  return W2_JURISDICTIONS.includes((value ?? "").trim().toUpperCase());
}
