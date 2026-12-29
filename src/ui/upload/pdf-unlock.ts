import { INGEST_MAX_FILE_BYTES } from "../../security/pdf-preflight.js";
import { INGEST_MAX_PAGES, unlockLocalPdf } from "../../security/pdf-unlock.js";
import { IngestRequestError } from "./ingest-errors.js";

function promptForPassword(file: File, upload: boolean, retry: boolean, signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "pdf-unlock";
    dialog.setAttribute("aria-label", "Unlock PDF");
    const title = document.createElement("h2");
    title.textContent = "Unlock PDF";
    const name = document.createElement("p");
    name.textContent = file.name;
    const note = document.createElement("p");
    note.textContent = upload
      ? "Your password stays on this device. The unlocked PDF will be uploaded for processing."
      : "Your password and PDF stay on this device.";
    const label = document.createElement("label");
    label.textContent = retry ? "That password didn’t work. Try again:" : "PDF password";
    const input = document.createElement("input");
    input.type = "password";
    input.autocomplete = "off";
    label.appendChild(input);
    const submit = document.createElement("button");
    submit.type = "button";
    submit.textContent = upload ? "Unlock and upload" : "Unlock locally";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const finish = (value: string | null) => {
      input.value = "";
      signal?.removeEventListener("abort", stop);
      dialog.remove();
      resolve(value);
    };
    const stop = () => finish(null);
    const accept = () => {
      if (input.reportValidity()) finish(input.value);
    };
    submit.onclick = accept;
    cancel.onclick = stop;
    dialog.oncancel = stop;
    dialog.onclose = stop;
    dialog.onkeydown = (event) => {
      event.stopPropagation();
      if (event.key === "Enter" && event.target === input && !event.isComposing) {
        event.preventDefault();
        accept();
      }
    };
    for (const node of [title, name, note, label, cancel, submit]) dialog.appendChild(node);
    document.body.appendChild(dialog);
    try {
      dialog.showModal();
      input.focus();
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    } catch {
      stop();
    }
  });
}

export async function prepareBrowserPdf(file: File, upload: boolean, signal?: AbortSignal, documentIndex?: number): Promise<File> {
  signal?.throwIfAborted();
  const limit = INGEST_MAX_FILE_BYTES;
  const limitMb = Math.round(limit / (1024 * 1024));
  if (file.size > limit) throw new Error(`PDF exceeds the ${limitMb} MB local unlock limit.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await unlockLocalPdf(bytes, (retry) => promptForPassword(file, upload, retry, signal), limit, signal, INGEST_MAX_PAGES);
  signal?.throwIfAborted();
  switch (result.kind) {
    case "plain":
      return file;
    case "unlocked":
      return new File([result.bytes], file.name, { type: "application/pdf", lastModified: file.lastModified });
    case "cancelled":
      throw new DOMException("PDF unlock cancelled.", "AbortError");
    case "locked":
      throw new Error("Incorrect PDF password. Retry the import.");
    case "unsupported":
      if (documentIndex !== undefined) throw new IngestRequestError("encrypted_pdf", 400, { filename: file.name, documentIndex });
      throw new Error("Couldn’t unlock this PDF locally. Use an unrestricted copy or a CSV export.");
  }
}
