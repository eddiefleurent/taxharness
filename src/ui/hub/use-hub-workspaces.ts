import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { clearExternalSummaries } from "../review/filing-runner-store.js";
import { apiFetch, readErrorCode } from "../shared/local-client.js";
import {
  HUB_WORKSPACES,
  type HubActiveReturn,
  hubActiveReturn,
  hubJson,
  hubReturnPath,
  PatchSchema,
  ReadSchema,
  ReturnRowSchema,
} from "./hub-client.js";
import type { HubActiveStore } from "./use-hub-sync.js";

const ListingSchema = z.object({
  revision: z.number().int(),
  households: z.array(z.object({ id: z.string(), label: z.string(), returns: z.array(ReturnRowSchema) })),
});
const CreateSchema = z.object({ householdId: z.string(), entry: ReturnRowSchema });
const HouseholdSchema = z.object({ household: z.object({ id: z.string(), label: z.string() }) });
const DeleteSchema = z.object({ deleted: z.string() });
const DiffSideSchema = z.object({ workspaceId: z.string(), taxYear: z.number().int() });
const DiffSchema = z.object({
  before: DiffSideSchema,
  after: DiffSideSchema,
  changed: z.number().int(),
  lines: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      beforeCents: z.number().int(),
      afterCents: z.number().int(),
      deltaCents: z.number().int(),
    }),
  ),
});
const RollSchema = z.object({
  entry: ReturnRowSchema,
  preview: z.object({
    sourceYear: z.number(),
    targetYear: z.number(),
    totals: z.record(z.string(), z.number()),
    warnings: z.array(z.string()),
  }),
});

export type HubReturnRow = z.infer<typeof ReturnRowSchema>;
type HubListing = z.infer<typeof ListingSchema>;
export type HubRollResult = z.infer<typeof RollSchema>;
export type HubReturnDiff = z.infer<typeof DiffSchema>;
type HubAvailability = "checking" | "available" | "unavailable";

const MESSAGES: Readonly<Record<string, string>> = {
  revision_conflict: "This return changed in another window. Open it again before saving.",
  hub_busy: "The Returns Hub is busy with another change. Try again in a moment.",
  hub_rule: "The Returns Hub refused that change.",
  not_found: "That return is no longer in the Returns Hub.",
  invalid_input: "The return is not complete enough for that step yet.",
  not_calculable: "Both returns must be complete enough to calculate before they can be compared.",
  cross_household: "Only returns in the same household can be compared.",
};
const DELETE_MESSAGES: Readonly<Record<string, string>> = { hub_rule: "Delete the returns rolled forward or amended from this one first." };
const UNSAVED_MESSAGE = "Your latest edits are not saved to the Returns Hub yet. Check the save status at the top of the page.";
const HOUSEHOLDS = "/api/hub/households";
const AMENDMENT_SUFFIX = " (amended)";

async function request<T>(schema: z.ZodType<T>, path: string, init: RequestInit = {}, messages = MESSAGES): Promise<T> {
  const response = await apiFetch(path, init);
  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new Error((code && (messages[code] ?? MESSAGES[code])) ?? "The Returns Hub could not complete that step.");
  }
  return schema.parse(await response.json());
}

const refreshKey = (includeArchived: boolean, revision: number | undefined) => `${includeArchived ? 1 : 0}:${revision ?? "none"}`;

export function useHubWorkspaces(enabled: boolean, store?: HubActiveStore) {
  const [availability, setAvailability] = useState<HubAvailability>("checking");
  const [listing, setListing] = useState<HubListing>({ revision: 0, households: [] });
  const [includeArchived, setIncludeArchived] = useState(false);
  const [ownActive, setOwnActive] = useState<HubActiveReturn | null>(null);
  const active = store ? store.active : ownActive;
  const activeId = active?.workspaceId;
  const activeRevision = active?.revision;
  const flush = store?.flush;
  const updateActive = store?.update ?? setOwnActive;
  const forgetActive = store?.detach ?? (() => setOwnActive(null));
  const flushActive = useCallback(
    async (workspaceId: string, explicit = false) => {
      if (flush && workspaceId === activeId && !(await flush(explicit))) throw new Error(UNSAVED_MESSAGE);
    },
    [flush, activeId],
  );
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refreshedKeyRef = useRef<string | null>(null);
  const activeRevisionRef = useRef<number | undefined>(activeRevision);
  activeRevisionRef.current = activeRevision;

  const fetchListing = useCallback(
    async (revision?: number) => {
      const key = refreshKey(includeArchived, revision);
      refreshedKeyRef.current = key;
      try {
        const next = await request(ListingSchema, `${HUB_WORKSPACES}${includeArchived ? "?archived=1" : ""}`);
        setListing(next);
        setAvailability("available");
      } catch {
        if (refreshedKeyRef.current === key) refreshedKeyRef.current = null;
        setAvailability((current) => (current === "available" ? current : "unavailable"));
      }
    },
    [includeArchived],
  );

  const refresh = useCallback(() => fetchListing(activeRevisionRef.current), [fetchListing]);

  useEffect(() => {
    if (!enabled) {
      refreshedKeyRef.current = null;
      return;
    }
    if (activeRevision === -1) return;
    if (refreshedKeyRef.current === refreshKey(includeArchived, activeRevision)) return;
    void fetchListing(activeRevision);
  }, [enabled, activeRevision, includeArchived, fetchListing]);

  const run = useCallback(
    async <T>(work: () => Promise<T>, success?: (value: T) => string | null): Promise<T | null> => {
      setBusy(true);
      setMessage(null);
      try {
        const value = await work();
        setMessage(success?.(value) ?? null);
        await refresh();
        return value;
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "The Returns Hub could not complete that step.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const openReturn = useCallback(
    (workspaceId: string) =>
      run(
        async () => {
          const read = await request(ReadSchema, hubReturnPath(workspaceId));
          const next = hubActiveReturn(read);
          if (!store) setOwnActive(next);
          return { ...read, active: next };
        },
        (read) => `Opened ${read.entry.label}.`,
      ),
    [run, store],
  );

  const saveCurrent = useCallback(
    (input: TaxReturnInputDraft, target: { householdId?: string; householdLabel?: string; label: string }) =>
      run(
        async () => {
          if (active && store) {
            await flushActive(active.workspaceId, true);
            return active;
          }
          if (active) {
            const saved = await request(
              PatchSchema,
              hubReturnPath(active.workspaceId),
              hubJson("PATCH", { expectedRevision: active.revision, input: { expectedHead: active.head, value: input } }),
            );
            refreshedKeyRef.current = refreshKey(includeArchived, saved.entry.revision);
            activeRevisionRef.current = saved.entry.revision;
            setOwnActive({ ...active, revision: saved.entry.revision, head: saved.head });
            return saved.entry;
          }
          const body = { ...target, taxYear: input.taxYear, input };
          const created = await request(CreateSchema, HUB_WORKSPACES, hubJson("POST", body));
          const { workspaceId, label, taxYear, status, archivedAt } = created.entry;
          const next: HubActiveReturn = {
            workspaceId,
            label,
            taxYear,
            revision: 1,
            head: 1,
            status,
            ...(archivedAt !== undefined && { archivedAt }),
            lineage: { kind: "root" },
            extractionReviews: [],
          };
          refreshedKeyRef.current = refreshKey(includeArchived, next.revision);
          activeRevisionRef.current = next.revision;
          if (store) store.attach(next, input, { adoptDeviceCheckoffs: true });
          else setOwnActive(next);
          return created.entry;
        },
        (entry) => `Saved ${entry.label} to the Returns Hub.`,
      ),
    [active, flushActive, includeArchived, run, store],
  );

  const updateReturn = useCallback(
    (row: HubReturnRow, patch: { label?: string; archived?: boolean; status?: HubReturnRow["status"] }) =>
      run(
        async () => {
          const saved = await request(
            PatchSchema,
            hubReturnPath(row.workspaceId),
            hubJson("PATCH", { expectedRevision: row.revision, ...patch }),
          );
          if (active?.workspaceId === row.workspaceId) {
            const { archivedAt: _prevArchived, ...rest } = active;
            refreshedKeyRef.current = refreshKey(includeArchived, saved.entry.revision);
            activeRevisionRef.current = saved.entry.revision;
            updateActive({
              ...rest,
              label: saved.entry.label,
              revision: saved.entry.revision,
              status: saved.entry.status,
              ...(saved.entry.archivedAt !== undefined && { archivedAt: saved.entry.archivedAt }),
            });
          }
          return saved.entry;
        },
        (entry) =>
          patch.archived === undefined ? `Updated ${entry.label}.` : `${patch.archived ? "Archived" : "Restored"} ${entry.label}.`,
      ),
    [active, includeArchived, run, updateActive],
  );

  const renameHousehold = useCallback(
    (householdId: string, label: string) =>
      run(
        () => request(HouseholdSchema, `${HOUSEHOLDS}/${encodeURIComponent(householdId)}`, hubJson("PATCH", { label })),
        (saved) => `Renamed the household to ${saved.household.label}.`,
      ),
    [run],
  );

  const createAmendment = useCallback(
    (row: HubReturnRow) =>
      run(
        async () => {
          await flushActive(row.workspaceId);
          const body = {
            householdId: row.householdId,
            taxYear: row.taxYear,
            label: `${row.label.slice(0, 120 - AMENDMENT_SUFFIX.length)}${AMENDMENT_SUFFIX}`,
            amendedFrom: row.workspaceId,
          };
          return request(CreateSchema, HUB_WORKSPACES, hubJson("POST", body));
        },
        (created) => `Created ${created.entry.label}.`,
      ),
    [flushActive, run],
  );

  const deleteReturn = useCallback(
    (row: HubReturnRow) =>
      run(
        async () => {
          const path = `${hubReturnPath(row.workspaceId)}?revision=${row.revision}`;
          await request(DeleteSchema, path, { method: "DELETE" }, { ...MESSAGES, ...DELETE_MESSAGES });
          if (activeId === row.workspaceId) forgetActive();
          clearExternalSummaries(row.taxYear, row.workspaceId);
          return row;
        },
        (deleted) => `Deleted ${deleted.label}.`,
      ),
    [activeId, forgetActive, run],
  );

  const compareReturns = useCallback(async (workspaceId: string, againstId: string) => {
    setMessage(null);
    try {
      return await request(DiffSchema, `${hubReturnPath(workspaceId)}/diff?against=${encodeURIComponent(againstId)}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The Returns Hub could not complete that step.");
      return null;
    }
  }, []);

  const rollForward = useCallback(
    (row: HubReturnRow) =>
      run(
        async () => {
          await flushActive(row.workspaceId);
          return request(RollSchema, `${hubReturnPath(row.workspaceId)}/roll-forward`, hubJson("POST", {}));
        },
        (rolled) => `Rolled ${row.label} forward into ${rolled.preview.targetYear}.`,
      ),
    [flushActive, run],
  );

  return {
    availability,
    listing,
    includeArchived,
    setIncludeArchived,
    active,
    forgetActive,
    message,
    busy,
    refresh,
    openReturn,
    saveCurrent,
    updateReturn,
    renameHousehold,
    createAmendment,
    deleteReturn,
    compareReturns,
    rollForward,
  };
}
