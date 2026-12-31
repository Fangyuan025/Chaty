import type React from "react";
// The app's single icon system: one stroke family, one default weight, sized
// by prop. UI chrome must use <Icon> (or an inline SVG matching this spec) —
// never text glyphs (✓ ▸ ×) whose baseline/weight drift with the font.

const PATHS: Record<string, string> = {
  x: "M5 5l14 14M19 5L5 19",
  check: "M4.5 12.5l5 5L19.5 7",
  plus: "M12 5v14M5 12h14",
  "chevron-down": "M6 9.5l6 6 6-6",
  "chevron-up": "M6 14.5l6-6 6 6",
  "chevron-right": "M9.5 6l6 6-6 6",
  "chevron-left": "M14.5 6l-6 6 6 6",
  ban: "M12 3a9 9 0 100 18 9 9 0 000-18zM5.8 5.8l12.4 12.4",
  alert: "M12 4.2l8.8 15.3H3.2L12 4.2zM12 10v4.2M12 16.9h.01",
  pin: "M12 3l1.8 5.4H19l-4.3 3.4 1.7 5.5-4.4-3.4-4.4 3.4 1.7-5.5L5 8.4h5.2z",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.5-4.5",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  "external-link": "M14 4h6v6M20 4l-9 9M20 13v5a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h5",
  // Folder — CodeMode drew this same path inline three times.
  folder: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z",
  lines: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  // The two modes, on their switch.
  chat: "M5 5.5h14a1.5 1.5 0 011.5 1.5v8.5a1.5 1.5 0 01-1.5 1.5H10l-4.5 3.5V17H5a1.5 1.5 0 01-1.5-1.5V7A1.5 1.5 0 015 5.5z",
  code: "M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5M13.2 5l-2.4 14",
  image: "M5 4.5h14A1.5 1.5 0 0120.5 6v12a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 18V6A1.5 1.5 0 015 4.5zM3.5 16l5-5 4 4 2.5-2.5 5 5M15.5 9.5a1.5 1.5 0 100-.01",
  // Auto-approve: runs without asking.
  bolt: "M13.5 3L5.5 13.5h6L10.5 21l8-10.5h-6L13.5 3z",
  // The other permission modes: Chaty judges, it asks, edits go through,
  // it plans.
  shield: "M12 3.5l7 2.8v5.4c0 4.3-2.9 8-7 9.3-4.1-1.3-7-5-7-9.3V6.3l7-2.8z",
  lock: "M7.5 10.5V8a4.5 4.5 0 019 0v2.5M5.5 10.5h13v10h-13z",
  pencil: "M4.5 19.5l1-4.5L15.8 4.7a1.6 1.6 0 012.3 0l1.2 1.2a1.6 1.6 0 010 2.3L9 18.5l-4.5 1zM13.8 6.7l3.5 3.5",
  map: "M9 4.5l-5.5 2v13l5.5-2 6 2 5.5-2v-13l-5.5 2-6-2zM9 4.5v13M15 6.5v13",
  refresh: "M20 12a8 8 0 11-2.34-5.66L20 8.5M20 3.5v5h-5",
  eject: "M12 5l7 8H5l7-8zM5 18.5h14",
  // The music studio: a note, and a voice.
  music: "M9 18V5.5l11-2V16M9 18a3 3 0 11-6 0 3 3 0 016 0zM20 16a3 3 0 11-6 0 3 3 0 016 0z",
  minus: "M5 12h14",
  // Fit to the window: four corners.
  fit: "M4 9V5a1 1 0 011-1h4M15 4h4a1 1 0 011 1v4M20 15v4a1 1 0 01-1 1h-4M9 20H5a1 1 0 01-1-1v-4",
  // Open larger: two arrows out to the corners.
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  // Copy: two sheets, as the code blocks draw it.
  copy: "M11 9h7a2 2 0 012 2v7a2 2 0 01-2 2h-7a2 2 0 01-2-2v-7a2 2 0 012-2zM5 15V5a2 2 0 012-2h8",
  // The sidebar, shown or folded away.
  sidebar: "M5 4.5h14A1.5 1.5 0 0120.5 6v12a1.5 1.5 0 01-1.5 1.5H5A1.5 1.5 0 013.5 18V6A1.5 1.5 0 015 4.5zM9.5 4.5v15",
  mic: "M12 3.5a2.75 2.75 0 012.75 2.75v5.5a2.75 2.75 0 01-5.5 0v-5.5A2.75 2.75 0 0112 3.5zM18 11.5a6 6 0 01-12 0M12 17.5v3",
  // What a model is good at, on the setup cards.
  eye: "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 9.25a2.75 2.75 0 100 5.5 2.75 2.75 0 000-5.5z",
  globe: "M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5z",
  sparkle: "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9L12 3.5zM18.5 16v4M16.5 18h4",
  page: "M7 3.5h7l4.5 4.5v12.5H7A1.5 1.5 0 015.5 19V5A1.5 1.5 0 017 3.5zM14 3.5V8h4.5M8.5 12.5h7M8.5 16h7",
  // Deep Research: a page, looked into.
  research: "M18.5 9.5V8L14 3.5H7A1.5 1.5 0 005.5 5v14A1.5 1.5 0 007 20.5h3M14 3.5V8h4.5M8.5 11.5h3M16 12a4 4 0 100 8 4 4 0 000-8zM21.5 21.5L19 19",
  gear: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 100 6 3 3 0 000-6z",
  keyboard: "M3.5 6h17a1 1 0 011 1v10a1 1 0 01-1 1h-17a1 1 0 01-1-1V7a1 1 0 011-1zM6.5 10h1M10.5 10h1M14.5 10h1M8 14h8",
  book: "M4 19.5A2.5 2.5 0 016.5 17H20V3H6.5A2.5 2.5 0 004 5.5zM4 19.5A2.5 2.5 0 006.5 22H20v-5",
  cube: "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4m0 0l8-4m-8 4v10",
  cpu: "M7.5 6.5h9a1 1 0 011 1v9a1 1 0 01-1 1h-9a1 1 0 01-1-1v-9a1 1 0 011-1zM10 10h4v4h-4zM9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3",
};

export function Icon({
  name,
  size = 14,
  strokeWidth = 1.8,
  className,
  style,
}: {
  name: keyof typeof PATHS | string;
  size?: number;
  strokeWidth?: number;
  className?: string;
  /** Inline overrides (alignment nudges) — icons.tsx wrappers pass it through. */
  style?: React.CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] ?? PATHS.x} />
    </svg>
  );
}
