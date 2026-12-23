import { useEffect, useState } from "react";
import { useLiveAnnouncer } from "../components/primitives.js";

export type CopyAmount = (key: string, label: string, plainText: string, displayText: string) => void;

export function useCopyFeedback(): { copied: string | null; copy: CopyAmount } {
  const [copied, setCopied] = useState<string | null>(null);
  const announce = useLiveAnnouncer();

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  function copy(key: string, label: string, plainText: string, displayText: string) {
    const fail = () => {
      setCopied(null);
      announce(`Could not copy ${label}.`);
    };
    if (!navigator.clipboard?.writeText) {
      fail();
      return;
    }
    void navigator.clipboard.writeText(plainText).then(() => {
      setCopied(key);
      announce(`Copied ${label} ${displayText}.`);
    }, fail);
  }

  return { copied, copy };
}
