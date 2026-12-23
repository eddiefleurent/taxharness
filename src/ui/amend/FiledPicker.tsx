import { createContext, useContext, useState } from "react";
import { MAX_ARCHIVE_BYTES } from "../../security/json-guard.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { FileIcon } from "../components/icons.js";
import { Badge, Button } from "../components/primitives.js";
import { DEVICE_OWNER, defaultStorage } from "../draft/draft-keys.js";
import { triggerBlobDownload } from "../shared/api.js";
import { useRequestGuard } from "../shared/async-guard.js";
import {
  createArchive,
  deleteArchive,
  engineBuild,
  type FiledArchive,
  listArchives,
  loadArchive,
  readArchive,
  saveArchive,
} from "./filed-archive.js";
export const FiledOwner = createContext(DEVICE_OWNER);

export function FiledPicker({
  owner,
  input,
  selected,
  choose,
}: {
  owner: string;
  input: TaxReturnInput;
  selected: FiledArchive | null;
  choose: (data: FiledArchive | null) => void;
}) {
  const year = input.taxYear;
  const store = defaultStorage();
  const guard = useRequestGuard();
  const [message, setMessage] = useState("");
  function ids() {
    try {
      return listArchives(store, owner, year);
    } catch {
      return [];
    }
  }
  const [saved, setSaved] = useState(ids);
  async function select(read: () => Promise<FiledArchive>) {
    const { gen } = guard.start();
    choose(null);
    setMessage("Checking archive…");
    try {
      const data = await read();
      if (!guard.isCurrent(gen)) return;
      choose(data);
      setMessage("");
    } catch {
      if (guard.isCurrent(gen)) setMessage("Cannot use this archive. Check the year, file integrity and calculation.");
    } finally {
      guard.finish(gen);
    }
  }
  function clear() {
    guard.cancel();
    choose(null);
    setMessage("");
  }
  return (
    <div className="filed-picker">
      <div className="filed-picker-controls">
        <label>
          Filed copy on this device
          <select
            onFocus={() => setSaved(ids())}
            value={selected && saved.includes(selected.body.id) ? selected.body.id : ""}
            onChange={(e) => {
              const id = e.currentTarget.value;
              if (id) void select(() => loadArchive(store, owner, year, id));
              else clear();
            }}
          >
            <option value="">Choose a saved copy</option>
            {saved.map((id) => (
              <option key={id} value={id}>
                {year} · {id.slice(0, 10)} {id.slice(11, 19)} UTC · {id.slice(-6)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Open filed archive JSON
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file)
                void select(async () => {
                  if (file.size > MAX_ARCHIVE_BYTES) throw new Error("Too large");
                  return readArchive(await file.text(), year);
                });
            }}
          />
        </label>
      </div>
      {message && (
        <p className="filed-picker-status" role="status">
          {message}
        </p>
      )}
      {selected && (
        <>
          <div className="filed-archive-card">
            <div className="filed-archive-meta">
              <span className="filed-archive-icon" aria-hidden="true">
                <FileIcon size={16} />
              </span>
              <div className="filed-archive-details">
                <div className="filed-archive-title">
                  <span className="filed-archive-name">{`filed-${selected.body.taxYear}-${selected.body.id}.json`}</span>
                  <Badge tone="neutral">Local archive</Badge>
                </div>
                <p className="filed-archive-sub">
                  Filed copy saved {selected.body.archivedAt} · Engine {selected.body.engineBuild}
                </p>
              </div>
            </div>
            <div className="filed-archive-actions">
              <Download selected={selected} />
              <Button size="sm" variant="ghost" onClick={clear}>
                Use pasted JSON instead
              </Button>
              {saved.includes(selected.body.id) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (window.confirm("Delete this filed copy from this browser?")) {
                      try {
                        deleteArchive(store, owner, year, selected.body.id);
                        setSaved(ids());
                        clear();
                      } catch {
                        setMessage("Could not delete filed copy.");
                      }
                    }
                  }}
                >
                  Delete local copy
                </Button>
              )}
            </div>
          </div>
          {selected.body.engineBuild !== engineBuild && (
            <p className="filed-picker-warning" role="alert">
              Engine version changed since filing. Original lines are frozen. Verify corrected amounts against your records.
            </p>
          )}
        </>
      )}
    </div>
  );
}
function Download({ selected }: { selected: FiledArchive }) {
  const year = selected.body.taxYear;
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={() =>
        triggerBlobDownload(new Blob([JSON.stringify(selected)], { type: "application/json" }), `filed-${year}-${selected.body.id}.json`)
      }
    >
      Download filed archive
    </Button>
  );
}
export function FiledConfirmation({ input, result }: { input: TaxReturnInput; result: TaxCalculationResult }) {
  const owner = useContext(FiledOwner);
  const guard = useRequestGuard();
  const [message, setMessage] = useState("");
  const [selected, setSelected] = useState<FiledArchive | null>(null);
  async function save() {
    const { gen } = guard.start();
    setMessage("Preparing archive…");
    setSelected(null);
    try {
      const data = await createArchive(input, result);
      if (!guard.isCurrent(gen)) return;
      setSelected(data);
      try {
        saveArchive(defaultStorage(), owner, data);
        setMessage("Filed copy saved in this browser. Download a backup.");
      } catch {
        setMessage("Browser storage unavailable. Download this copy before leaving.");
      }
    } catch {
      if (guard.isCurrent(gen)) setMessage("Cannot archive this calculation. Check your return.");
    } finally {
      guard.finish(gen);
    }
  }
  return (
    <details>
      <summary>Mark this return as filed</summary>
      <p>
        Only save if this calculation matches what you filed. Nothing is submitted. This separate, unencrypted copy stays in this browser
        after clearing the draft. Avoid shared devices.
      </p>
      <button type="button" onClick={() => void save()}>
        I filed this return · Save local archive
      </button>
      {message && <p role="status">{message}</p>}
      {selected && <Download selected={selected} />}
    </details>
  );
}
