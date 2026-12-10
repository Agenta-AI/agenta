// Line icons for the Security and governance page: the Channels set plus a few of its own.
import { agentaMark, icon as base } from "../channels/icons";

const svg = (d: string, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const paths: Record<string, string> = {
  shield:
    '<path d="M12 3l7 3v5.5c0 4.4-3 7.6-7 9.5-4-1.9-7-5.1-7-9.5V6z"></path>',
  globe:
    '<circle cx="12" cy="12" r="8.5"></circle><path d="M3.5 12h17M12 3.5a13 13 0 0 1 0 17M12 3.5a13 13 0 0 0 0 17"></path>',
  key: '<circle cx="8" cy="15" r="4"></circle><path d="M10.85 12.15L19 4M17.5 5.5l2 2M14.5 8.5l2 2"></path>',
  eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"></path><circle cx="12" cy="12" r="2.8"></circle>',
  cloud:
    '<path d="M17.5 10.5h-1.1A7 7 0 1 0 9.5 19h8a4.25 4.25 0 0 0 0-8.5z"></path>',
  server:
    '<rect x="3.5" y="4.5" width="17" height="6.5" rx="2"></rect><rect x="3.5" y="13" width="17" height="6.5" rx="2"></rect><path d="M7 7.75h.01M7 16.25h.01"></path>',
  card: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"></rect><path d="M7 10h10M7 14h6"></path>',
};

export const icon = (name: string, size = 15) =>
  paths[name] ? svg(paths[name], size) : base(name, size);

export { agentaMark };
