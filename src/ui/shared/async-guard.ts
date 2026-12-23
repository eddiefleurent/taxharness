import { useEffect, useRef } from "react";

interface StartedRequest {
  gen: number;
  signal: AbortSignal;
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof Error) return error.name === "AbortError";
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

export function cancellableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class RequestGuard {
  private gen = 0;
  private active: AbortController | null = null;
  private disposed = false;

  start(): StartedRequest {
    const prev = this.active;
    this.active = null;
    this.gen += 1;
    prev?.abort();
    const controller = new AbortController();
    if (this.disposed) controller.abort();
    this.active = controller;
    return { gen: this.gen, signal: controller.signal };
  }

  isCurrent(gen: number): boolean {
    return !this.disposed && gen === this.gen;
  }

  inFlight(): boolean {
    return this.active !== null && !this.active.signal.aborted;
  }

  finish(gen: number): void {
    if (gen === this.gen) this.active = null;
  }

  cancel(): void {
    this.gen += 1;
    const prev = this.active;
    this.active = null;
    prev?.abort();
  }

  revive(): void {
    if (this.disposed) {
      this.disposed = false;
      this.gen += 1;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  isDisposed(): boolean {
    return this.disposed;
  }
}

export function useRequestGuard(): RequestGuard {
  const ref = useRef<RequestGuard | null>(null);
  if (!ref.current) ref.current = new RequestGuard();
  useEffect(() => {
    const guard = ref.current;
    if (!guard) return;
    guard.revive();
    return () => guard.dispose();
  }, []);
  return ref.current;
}
