import { useEffect, useRef } from "react";

export function useBeforeUnloadGuard(shouldWarn: () => boolean, active = true): void {
  const shouldWarnRef = useRef(shouldWarn);
  shouldWarnRef.current = shouldWarn;
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!shouldWarnRef.current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [active]);
}
