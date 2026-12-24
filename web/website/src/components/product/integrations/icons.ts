// Small inline icons for the Integrations product page.
const paths: Record<string, string> = {
  arrow: '<path d="M3 8h10M9 4l4 4-4 4"/>',
  check: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
  mcp: '<rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><line x1="7" y1="7" x2="7.01" y2="7"/><line x1="7" y1="17" x2="7.01" y2="17"/>',
};

export function icon(name: keyof typeof paths, size = 14): string {
  const vb = name === "mcp" ? "0 0 24 24" : "0 0 16 16";
  const sw = name === "mcp" ? "1.7" : "1.7";
  return `<svg width="${size}" height="${size}" viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
