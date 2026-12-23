import { useSyncExternalStore } from "react";

export const NARROW_VIEWPORT_QUERY = "(max-width: 640px)";

function narrowQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(NARROW_VIEWPORT_QUERY) : null;
}

function subscribe(onChange: () => void): () => void {
  const media = narrowQuery();
  if (!media || typeof media.addEventListener !== "function") return () => undefined;
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useNarrowViewport(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => narrowQuery()?.matches === true,
    () => false,
  );
}
