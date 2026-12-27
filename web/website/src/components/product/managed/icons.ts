// Line icons (24px grid, currentColor) for the Managed AI agents page.
const svg = (d: string, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const paths: Record<string, string> = {
  channels:
    '<path d="M20.5 14.5a2 2 0 0 1-2 2H8l-4.5 4V5.5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"></path><path d="M8 9h8M8 12.5h5"></path>',
  sessions:
    '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4"></path><path d="M3.5 3.5v4.9h4.9"></path><path d="M12 7.5V12l3 2"></path>',
  approvals:
    '<path d="M12 3l7 3v5.5c0 4.4-3 7.6-7 9.5-4-1.9-7-5.1-7-9.5V6z"></path><path d="M9 12l2.2 2.2L15.5 10"></path>',
  sharing:
    '<circle cx="9" cy="8" r="3.5"></circle><path d="M2.5 20v-1.2a4.8 4.8 0 0 1 4.8-4.8h3.4a4.8 4.8 0 0 1 4.8 4.8V20"></path><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.2a4.8 4.8 0 0 1 3 4.6V20"></path>',
  schedules:
    '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2"></path>',
  sandbox:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"></rect><path d="M7.5 9.5l3 2.5-3 2.5M13 15h3.5"></path>',
  volumes:
    '<ellipse cx="12" cy="5.5" rx="7" ry="2.5"></ellipse><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"></path>',
  apps: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"></rect><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"></rect><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"></rect><path d="M17 13.5v7M13.5 17h7"></path>',
  secrets:
    '<rect x="4.5" y="10.5" width="15" height="10" rx="2"></rect><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2"></path>',
  api: '<path d="M8 7.5L3.5 12 8 16.5M16 7.5l4.5 4.5-4.5 4.5M13.5 5l-3 14"></path>',
  instructions:
    '<path d="M14 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5z"></path><path d="M14 3.5v5h5M9 13h6M9 16.5h4"></path>',
  harness:
    '<rect x="5" y="5" width="14" height="14" rx="2.5"></rect><rect x="9" y="9" width="6" height="6" rx="1"></rect><path d="M9.5 2.5V5M14.5 2.5V5M9.5 19v2.5M14.5 19v2.5M2.5 9.5H5M2.5 14.5H5M19 9.5h2.5M19 14.5h2.5"></path>',
  model:
    '<path d="M12 3.5l1.7 4.8 4.8 1.7-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.7z"></path><path d="M18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"></path>',
  skills:
    '<path d="M4.5 19V5.5a2 2 0 0 1 2-2h13v14h-13a2 2 0 0 0-2 2 2 2 0 0 0 2 2h13"></path><path d="M9 8h6"></path>',
  tools:
    '<path d="M14.6 6.4a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.4-3.4a6 6 0 0 1-7.9 7.9l-6.6 6.6a2.1 2.1 0 0 1-3-3l6.6-6.6a6 6 0 0 1 7.9-7.9z"></path>',
  permissions:
    '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"></path><circle cx="15" cy="6.5" r="2"></circle><circle cx="9" cy="12" r="2"></circle><circle cx="17" cy="17.5" r="2"></circle>',
  subagents:
    '<rect x="9" y="3" width="6" height="5" rx="1.2"></rect><rect x="3" y="16" width="6" height="5" rx="1.2"></rect><rect x="15" y="16" width="6" height="5" rx="1.2"></rect><path d="M12 8v4M6 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"></path>',
  files:
    '<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.5h8.5A1.5 1.5 0 0 1 21 10v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"></path>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"></path>',
  cross: '<path d="M6 6l12 12M18 6L6 18"></path>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"></path>',
  pause:
    '<rect x="6.5" y="5" width="3.5" height="14" rx="1"></rect><rect x="14" y="5" width="3.5" height="14" rx="1"></rect>',
  moon: '<path d="M12 3.5a6.5 6.5 0 0 0 8.5 8.5 8.5 8.5 0 1 1-8.5-8.5z"></path>',
  play: '<path d="M7 5v14l11-7z"></path>',
};

/** An icon as an SVG string; render with set:html. */
export const icon = (name: string, size = 15) => svg(paths[name] ?? "", size);

/** Escapes a line of copy and turns its `code` spans into <code> elements. */
export const withCode = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
