// Line icons for the Team workspace page: the Security set plus the coworker icons.
import { icon as base } from "../security/icons";

const svg = (d: string, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const paths: Record<string, string> = {
  search:
    '<circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4.5 4.5"></path>',
  scale:
    '<path d="M12 4v16M7 20h10M5 7h14"></path><path d="M5 7l-2.5 6a2.7 2.7 0 0 0 5 0zM19 7l-2.5 6a2.7 2.7 0 0 0 5 0z"></path>',
  briefcase:
    '<rect x="3.5" y="7.5" width="17" height="12" rx="2"></rect><path d="M9 7.5V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v1.5M3.5 13h17"></path>',
  pen: '<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"></path><path d="M13 20h7"></path>',
  video:
    '<rect x="3.5" y="6" width="12" height="12" rx="2"></rect><path d="M15.5 10.5l5-3v9l-5-3z"></path>',
  cog: '<circle cx="12" cy="12" r="3"></circle><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2L18 18M18 6l-1.8 1.8M7.8 16.2L6 18"></path>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"></path>',
};

export const icon = (name: string, size = 15) =>
  paths[name] ? svg(paths[name], size) : base(name, size);
