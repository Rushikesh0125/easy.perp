const PATHS = {
  pen: '<path d="M3 18c4-1 5-8 9-8s4 5 9 1"/><circle cx="21" cy="11" r="1.8" fill="currentColor"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h11a5 5 0 010 10h-4"/>',
  clear: '<path d="M6 6l12 12M18 6L6 18"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
  bulb: '<path d="M9 18h6M10 21h4M12 3a6 6 0 00-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0012 3z"/>',
  sliders:
    '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  warn: '<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5v.1"/>',
  trade: '<path d="M3 17l5-5 4 3 8-9"/><path d="M15 6h5v5"/>',
  pos: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/>',
  prac: '<path d="M4 12a8 8 0 108-8"/><path d="M4 4v5h5"/>',
  acct: '<circle cx="12" cy="9" r="4"/><path d="M4 20c1.5-4 4.5-5 8-5s6.5 1 8 5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  desk: '<rect x="2.5" y="4" width="19" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  candles:
    '<path d="M7 4v16M17 4v16"/><rect x="4.5" y="8" width="5" height="7" rx="1"/><rect x="14.5" y="6" width="5" height="9" rx="1"/>',
  grid: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
  ind: '<path d="M3 16c2.5 0 3-8 6-8s3.5 8 6 8 3-5 6-5"/><path d="M3 20h18" opacity=".5"/>',
  coins:
    '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  crowd:
    '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 19c1-3.4 3.4-5 6.5-5s5.5 1.6 6.5 5"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14.2c2.6-.3 4.6 1.1 5.5 4"/>',
  updown: '<path d="M8 20V5M4 9l4-4 4 4M16 4v15M12 15l4 4 4-4"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
};
export type IconName = keyof typeof PATHS;

export function Icon({ n, size }: { n: IconName; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      width={size}
      height={size}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static icon paths
      dangerouslySetInnerHTML={{ __html: PATHS[n] }}
    />
  );
}

/** The small "i" that marks a tooltip. */
export const Ti = () => (
  <span className="ti" aria-hidden="true">
    i
  </span>
);
