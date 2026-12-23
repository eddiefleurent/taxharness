import { onTestFinished, vi } from "vitest";

const UNHANDLED_ERROR_PREFIX = "unhandled_error";

export function quietExpectedErrorLogs(): void {
  const original = console.error;
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const [first] = args;
    if (typeof first === "string" && first.startsWith(UNHANDLED_ERROR_PREFIX)) return;
    original(...args);
  });
  onTestFinished(() => spy.mockRestore());
}
