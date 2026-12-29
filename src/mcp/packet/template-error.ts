const TEMPLATE_ERROR_PATTERNS = [
  /^Invalid PDF template:/,
  /^Truncated PDF template:/,
  /^SHA-256 mismatch for PDF template /,
  /^Missing SHA-256 entry for PDF template /,
  /^Invalid SHA-256 manifest/,
  /^Missing [a-z0-9_]+ template\.$/,
  /^Expected the pinned continuous-use Form 1040-X template\.$/,
] as const;

export class LocalTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalTemplateError";
  }
}

export function templateErrorMessage(detail?: string): string {
  const base = detail ?? "Required IRS PDF template is missing or invalid locally.";
  return base.includes("make fetch-forms") ? base : `${base} Run make fetch-forms.`;
}

export function isTemplateFailureError(error: unknown): boolean {
  if (error instanceof LocalTemplateError) return true;
  if (!(error instanceof Error)) return false;
  return TEMPLATE_ERROR_PATTERNS.some((pattern) => pattern.test(error.message));
}

export function wrapTemplateLoad<T>(load: () => Promise<T>, label: string): Promise<T> {
  return load().catch((error) => {
    if (error instanceof LocalTemplateError) throw error;
    if (isTemplateFailureError(error)) {
      throw new LocalTemplateError(`Official PDF template ${label} is invalid or corrupt locally. Run make fetch-forms.`);
    }
    throw error;
  });
}
