// Line icons for the Channels page: the Managed AI agents set plus widget and trace.
import { icon as base } from "../managed/icons";

const svg = (d: string, size = 15) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const paths: Record<string, string> = {
  widget:
    '<rect x="3" y="4" width="18" height="14" rx="2.5"></rect><path d="M3 8.5h18"></path><path d="M8 13h5M8 15.5h3"></path>',
  trace: '<path d="M4 12h4l2.5-6 3 12 2.5-6H20"></path>',
};

export const icon = (name: string, size = 15) =>
  paths[name] ? svg(paths[name], size) : base(name, size);

export const agentaMark = (w = 13, h = 11) =>
  `<svg width="${w}" height="${h}" viewBox="0 0 171 140" aria-hidden="true"><path d="M115.504 95.9335C115.221 98.4384 116.607 99.1695 118.671 98.2233C124.787 95.4184 149.253 82.6572 162.347 82.6572C166.663 82.6572 184.04 84.7181 149.838 117.918C121.062 145.85 113.265 139.835 111.236 137.807C105.889 132.459 108.817 117.798 109.715 110.453C110.039 107.807 109.134 106.985 106.571 108.131C83.5096 118.441 40.4169 140 16.5021 140C-29.3433 140 33.8427 64.9164 43.6743 52.9651C76.3083 13.2951 97.3726 0 109.234 0C130.713 0 121.893 39.2078 115.504 95.9335Z" fill="var(--yellow-400)"></path></svg>`;
