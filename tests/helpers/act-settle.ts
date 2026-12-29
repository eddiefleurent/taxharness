import { act } from "react";
import { vi } from "vitest";

export async function actUntil<T>(read: () => T | null | undefined | Promise<T | null | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await read();
    if (found !== null && found !== undefined) return found;
    await act(async () => {
      if (vi.isFakeTimers()) {
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(10);
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
  }
  throw new Error("Timed out waiting for DOM state");
}
