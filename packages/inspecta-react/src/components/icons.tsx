import type { CSSProperties, HTMLAttributes, ReactNode } from 'react';

export interface IconProps extends HTMLAttributes<HTMLSpanElement> {
  style?: CSSProperties;
}

interface SharedIconProps extends IconProps {
  readonly children: ReactNode;
}

/** 내부 icon은 동일한 SVG 접근성/크기 정책을 공유한다. 버튼의 이름은 button이 소유한다. */
function SharedIcon({ style, children, ...rest }: SharedIconProps) {
  return (
    <span {...rest}>
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 24 24"
        width="1em"
        height="1em"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ verticalAlign: 'middle', ...style }}
      >
        {children}
      </svg>
    </span>
  );
}

export function CircleMinus(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12h8" />
    </SharedIcon>
  );
}

export function CirclePlus(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </SharedIcon>
  );
}

export function SquareMinus(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 12h8" />
    </SharedIcon>
  );
}

export function SquarePlus(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M12 8v8M8 12h8" />
    </SharedIcon>
  );
}

export function ArrowRight(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="m9 6 6 6-6 6" />
    </SharedIcon>
  );
}

export function ArrowDown(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="m6 9 6 6 6-6" />
    </SharedIcon>
  );
}

export function Clippy(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <rect x="8" y="8" width="10" height="12" rx="1" />
      <path d="M6 16H5V5h10v1" />
    </SharedIcon>
  );
}

export function RemoveCircle(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6m0-6-6 6" />
    </SharedIcon>
  );
}

export function AddCircle(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v8M8 12h8" />
    </SharedIcon>
  );
}

export function Add(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="M12 5v14M5 12h14" />
    </SharedIcon>
  );
}

export function Edit(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="m5 19 3.5-.8L18 8.7 15.3 6 5.8 15.5 5 19Z" />
      <path d="m14 7.3 2.7 2.7" />
    </SharedIcon>
  );
}

export function Select(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="m7 4 10 8-5 1 2 6-3 1-2-6-2 4V4Z" />
    </SharedIcon>
  );
}

export function Lines(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="M5 7h14M5 12h14M5 17h9" />
    </SharedIcon>
  );
}

export function Close(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </SharedIcon>
  );
}

export function CheckCircle(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 2.5 2.5L16 9" />
    </SharedIcon>
  );
}

export function Pending(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="8" strokeDasharray="5 3" />
      <path d="M12 8v4l3 2" />
    </SharedIcon>
  );
}

export function ErrorIcon(props: IconProps) {
  return (
    <SharedIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16h.01" />
    </SharedIcon>
  );
}
