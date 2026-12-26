import { useEffect, useRef, useState } from "react";
import { Button } from "../components/primitives.js";

interface StagedPhotoPreview {
  epoch: number | undefined;
  page: File;
  width: number;
  height: number;
  pixels: ImageData | null;
}

let stagedPreview: StagedPhotoPreview | null = null;

export function PhotoPicker({
  epoch,
  onAdd,
  onManualEntry,
  disabled,
}: {
  epoch?: number;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onManualEntry?: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<File | null>(() => {
    if (stagedPreview && stagedPreview.epoch === epoch) return stagedPreview.page;
    stagedPreview = null;
    return null;
  });
  const [error, setError] = useState("");
  useEffect(() => {
    const target = canvas.current;
    if (!target || !stagedPreview || stagedPreview.epoch !== epoch) return;
    target.width = stagedPreview.width;
    target.height = stagedPreview.height;
    if (stagedPreview.pixels) {
      const ctx = target.getContext("2d");
      if (ctx && typeof ctx.putImageData === "function") ctx.putImageData(stagedPreview.pixels, 0, 0);
    }
  }, [epoch]);
  function clear() {
    stagedPreview = null;
    if (canvas.current) {
      canvas.current.width = 0;
      canvas.current.height = 0;
    }
    setPage(null);
    setError("");
  }
  async function preview(file: File) {
    const target = canvas.current;
    if (!target) return;
    clear();
    setBusy(true);
    try {
      const { preparePhoto } = await import("./photo-page.js");
      const prepared = await preparePhoto(file, target);
      const ctx = target.getContext("2d");
      const pixels =
        ctx && typeof ctx.getImageData === "function" && target.width > 0 && target.height > 0
          ? ctx.getImageData(0, 0, target.width, target.height)
          : null;
      stagedPreview = { epoch, page: prepared, width: target.width, height: target.height, pixels };
      setPage(prepared);
    } catch (cause) {
      clear();
      setError(
        cause instanceof Error && cause.message === "size"
          ? "Choose a smaller photo (up to 15 MB)."
          : "Couldn’t open this photo. Try a JPEG, PNG, scanned PDF, or enter the amounts manually.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="photo-picker">
      <input
        type="file"
        hidden
        ref={picker}
        accept="image/jpeg,image/png,image/heic,image/heif"
        aria-label="Tax document photo"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void preview(file);
        }}
      />
      <Button ref={capture} variant="secondary" disabled={busy || disabled} onClick={() => picker.current?.click()}>
        {busy ? "Preparing photo…" : page ? "Retake photo" : "Add a photo"}
      </Button>
      <canvas ref={canvas} hidden={!page} aria-label="Document preview" />
      {page && (
        <>
          <p>
            Check all four corners and small print. After starting a return, reopen Documents to find this preview. Adding this page queues
            a PDF on this device. Enter the amounts manually or ask your MCP agent to transcribe the original.
          </p>
          <Button
            variant="primary"
            disabled={disabled}
            onClick={() => {
              onAdd([page]);
              clear();
            }}
          >
            Add page to queue
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              clear();
              capture.current?.focus();
            }}
          >
            Discard photo
          </Button>
        </>
      )}
      {error && (
        <div role="alert" data-testid="photo-picker-error">
          <p>{error}</p>
          {onManualEntry && (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => {
                clear();
                onManualEntry();
              }}
            >
              Enter amounts manually
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
