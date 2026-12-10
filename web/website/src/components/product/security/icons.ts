// Line icons and brand marks for the Security and governance page.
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
  user: '<circle cx="12" cy="8" r="4"></circle><path d="M4.5 20v-1.2a5.5 5.5 0 0 1 5.5-5.5h4a5.5 5.5 0 0 1 5.5 5.5V20"></path>',
  minus: '<path d="M6 12h12"></path>',
  alert:
    '<circle cx="12" cy="12" r="9"></circle><path d="M12 8v4.5M12 16h.01"></path>',
};

export const icon = (name: string, size = 15) =>
  paths[name] ? svg(paths[name], size) : base(name, size);

export const ssoMark = (name: "okta" | "microsoft" | "google", size = 15) => {
  if (name === "okta") {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="#007DC1" stroke-width="4.5"></circle></svg>`;
  }
  if (name === "microsoft") {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="2.5" width="8.7" height="8.7" fill="#F25022"></rect><rect x="12.8" y="2.5" width="8.7" height="8.7" fill="#7FBA00"></rect><rect x="2.5" y="12.8" width="8.7" height="8.7" fill="#00A4EF"></rect><rect x="12.8" y="12.8" width="8.7" height="8.7" fill="#FFB900"></rect></svg>`;
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.23c0-.71-.06-1.4-.18-2.05H12v3.88h5.39a4.6 4.6 0 0 1-2 3.02v2.5h3.23c1.89-1.74 2.98-4.3 2.98-7.35Z"></path><path fill="#34A853" d="M12 22c2.7 0 4.96-.9 6.62-2.42l-3.23-2.5c-.9.6-2.04.96-3.39.96-2.6 0-4.81-1.76-5.6-4.12H3.06v2.58A9.99 9.99 0 0 0 12 22Z"></path><path fill="#FBBC05" d="M6.4 13.92A6.01 6.01 0 0 1 6.08 12c0-.67.12-1.32.32-1.92V7.5H3.06A9.99 9.99 0 0 0 2 12c0 1.61.39 3.14 1.06 4.5l3.34-2.58Z"></path><path fill="#EA4335" d="M12 5.96c1.47 0 2.79.51 3.83 1.5l2.87-2.87C16.95 2.97 14.7 2 12 2a9.99 9.99 0 0 0-8.94 5.5l3.34 2.58c.79-2.36 3-4.12 5.6-4.12Z"></path></svg>`;
};

export { agentaMark };
