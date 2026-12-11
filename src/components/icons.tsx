// The handful of glyphs the interface really needs, drawn by hand.
// Everything else is said with words.
type P = { size?: number; className?: string };

function Svg({
  size = 18,
  className,
  children,
}: P & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="square"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

export const Plus = (p: P) => (
  <Svg {...p}>
    <path d="M8 2.5v11M2.5 8h11" />
  </Svg>
);

export const Close = (p: P) => (
  <Svg {...p}>
    <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
  </Svg>
);

export const Menu = (p: P) => (
  <Svg {...p}>
    <path d="M2 4h12M2 8h12M2 12h8" />
  </Svg>
);

export const More = ({ size = 18, className }: P) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    aria-hidden="true"
    className={className}
  >
    <rect x="2" y="7" width="2.4" height="2.4" fill="currentColor" />
    <rect x="6.8" y="7" width="2.4" height="2.4" fill="currentColor" />
    <rect x="11.6" y="7" width="2.4" height="2.4" fill="currentColor" />
  </svg>
);

export const Caret = (p: P) => (
  <Svg {...p}>
    <path d="M4 6.5l4 3.5 4-3.5" />
  </Svg>
);

/** Two bars of the same length: the team's work, split evenly. */
export const Mark = ({ size = 20 }: P) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <rect x="2" y="5" width="16" height="3.5" fill="currentColor" />
    <rect x="2" y="11.5" width="16" height="3.5" fill="currentColor" />
  </svg>
);

export const Help = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M6.3 6.4c0-1 .8-1.7 1.7-1.7s1.7.7 1.7 1.6c0 1.3-1.7 1.4-1.7 2.6" />
    <path d="M8 11.3v.2" />
  </Svg>
);

export const Settings = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2.2" />
    <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" />
  </Svg>
);

export const Clip = (p: P) => (
  <Svg {...p}>
    <path d="M10.5 4.5L5.6 9.4a1.3 1.3 0 0 0 1.8 1.8l5-5a2.6 2.6 0 0 0-3.7-3.7l-5 5a3.9 3.9 0 0 0 5.5 5.5l4.1-4.1" />
  </Svg>
);

export const Smile = (p: P) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6.2" />
    <path d="M5.4 9.6c.6.9 1.5 1.4 2.6 1.4s2-.5 2.6-1.4M6 6.3v.2M10 6.3v.2" />
  </Svg>
);
