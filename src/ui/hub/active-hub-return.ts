import { z } from "zod";
import { legacySessionStorage } from "../draft/draft-keys.js";

const STORAGE_KEY = "taxharness:hub-active-return:v1";
const CheckpointSchema = z.object({ head: z.number().int(), unsaved: z.boolean(), local: z.string() });
const RememberedSchema = z.object({ workspaceId: z.string().min(1), checkpoint: CheckpointSchema.optional() });

export type HubCheckpoint = z.infer<typeof CheckpointSchema>;

export function readRememberedHubReturn(): z.infer<typeof RememberedSchema> | null {
  try {
    const parsed = RememberedSchema.safeParse(JSON.parse(legacySessionStorage()?.getItem(STORAGE_KEY) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function rememberHubReturn(workspaceId: string, checkpoint?: HubCheckpoint): void {
  try {
    legacySessionStorage()?.setItem(STORAGE_KEY, JSON.stringify({ workspaceId, checkpoint }));
  } catch {
    forgetHubReturn();
  }
}

export function forgetHubReturn(): void {
  try {
    legacySessionStorage()?.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
}
