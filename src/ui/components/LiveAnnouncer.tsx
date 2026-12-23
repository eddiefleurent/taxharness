import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

const LiveAnnouncerContext = createContext<(message: string) => void>(() => undefined);

export function useLiveAnnouncer(): (message: string) => void {
  return useContext(LiveAnnouncerContext);
}

export function LiveAnnouncerProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  const lastMessage = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const announce = useCallback((next: string) => {
    const trimmed = next.trim();
    if (!trimmed) return;
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (trimmed === lastMessage.current) {
      setMessage("");
      timer.current = setTimeout(() => {
        timer.current = null;
        lastMessage.current = trimmed;
        setMessage(trimmed);
      }, 20);
      return;
    }
    lastMessage.current = trimmed;
    setMessage(trimmed);
  }, []);

  return (
    <LiveAnnouncerContext.Provider value={announce}>
      {children}
      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true" data-testid="live-announcer">
        {message}
      </div>
    </LiveAnnouncerContext.Provider>
  );
}
