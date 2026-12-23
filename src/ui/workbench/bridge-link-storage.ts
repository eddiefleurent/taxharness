export const BRIDGE_FRAGMENT_KEY = "taxharness-bridge";
export const BRIDGE_LINK_STORAGE_KEY = "taxharness-bridge-link";

export function readBridgeLink(): string | null {
  try {
    return window.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeBridgeLink(link: string | null): void {
  try {
    if (link === null) window.sessionStorage.removeItem(BRIDGE_LINK_STORAGE_KEY);
    else window.sessionStorage.setItem(BRIDGE_LINK_STORAGE_KEY, link);
  } catch {
    return;
  }
}

export function takeBridgeLinkFragment(): string | null {
  if (typeof window === "undefined") return null;
  const { hash, pathname, search } = window.location;
  const fragment = new URLSearchParams(hash.slice(1));
  if (!fragment.has(BRIDGE_FRAGMENT_KEY)) return null;
  fragment.delete(BRIDGE_FRAGMENT_KEY);
  const remaining = fragment.toString();
  window.history.replaceState(window.history.state, "", `${pathname}${search}${remaining ? `#${remaining}` : ""}`);
  return hash;
}

export function forgetBridgeLink(): void {
  storeBridgeLink(null);
  takeBridgeLinkFragment();
}
