import type { ReactNode } from "react";

function Icon({
  size = 16,
  stroke = 1.75,
  className,
  children,
}: {
  size?: number;
  stroke?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <Icon size={15} stroke={2.2}>
        <path d="M5 6h9" />
        <path d="M5 12h6" />
        <path d="M5 18h9" />
        <path d="m15.5 15.5 2 2 3.5-4" />
      </Icon>
    </span>
  );
}

export function CheckIcon({ className, size = 16 }: { className?: string; size?: number }) {
  return (
    <Icon className={className} size={size} stroke={2}>
      <path d="m4.5 12.5 4.5 4.5L19.5 6.5" />
    </Icon>
  );
}

export function XIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.9}>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </Icon>
  );
}

export function FileIcon({ size = 14 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.7}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </Icon>
  );
}

export function UploadIcon({ size = 20 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.6}>
      <path d="M12 15V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </Icon>
  );
}

export function DownloadIcon({ size = 15 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.8}>
      <path d="M12 4v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
      <path d="M5 20h14" />
    </Icon>
  );
}

export function ShieldIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.7}>
      <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6z" />
      <path d="m9 12 2 2 4-4" />
    </Icon>
  );
}

export function CopyIcon({ size = 13 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.8}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </Icon>
  );
}

export function AlertIcon({ size = 16 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.8}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5" />
      <path d="M12 16.25v.25" />
    </Icon>
  );
}

export function SparkIcon({ size = 15 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.7}>
      <path d="M12 3v4" />
      <path d="M12 17v4" />
      <path d="M3 12h4" />
      <path d="M17 12h4" />
      <path d="m6 6 2.5 2.5" />
      <path d="m15.5 15.5 2.5 2.5" />
      <path d="m6 18 2.5-2.5" />
      <path d="m15.5 8.5 2.5-2.5" />
    </Icon>
  );
}

export function InfoIcon({ size = 14 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.8}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </Icon>
  );
}

export function EditIcon({ size = 15 }: { size?: number }) {
  return (
    <Icon size={size} stroke={1.9}>
      <path d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79l-4 1 1-4 12.362-12.303z" />
    </Icon>
  );
}
