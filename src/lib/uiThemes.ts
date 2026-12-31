// Kohada Show Studio — UI Color Palette Themes
// Each theme defines 4 signature swatches: [light, softAccent, midTone, deepBase]
// and generates a cohesive, high-contrast dark studio surface hierarchy.

export interface UiTheme {
  id: string;
  name: string;
  subtitle: string;
  swatches: [string, string, string, string];
  vars: Record<string, string>;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = String(hex || '#000000').replace('#', '');
  const num = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  const r = Math.round(r1 + (r2 - r1) * w);
  const g = Math.round(g1 + (g2 - g1) * w);
  const b = Math.round(b1 + (b2 - b1) * w);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function buildPaletteVars([light, soft, mid, deep]: [string, string, string, string]): Record<string, string> {
  const bg0 = mixHex(deep, '#000000', 0.28);
  const bg2 = mixHex(deep, mid, 0.22);
  const bg3 = mixHex(deep, mid, 0.38);
  const border = mixHex(deep, mid, 0.45);
  const borderHi = mixHex(mid, soft, 0.32);
  return {
    '--bg-0': bg0,
    '--bg-1': deep,
    '--bg-2': bg2,
    '--bg-3': bg3,
    '--bg-sub': mixHex(deep, '#000000', 0.16),
    '--bg-lcd': mixHex(deep, '#000000', 0.45),
    '--border': border,
    '--border-hi': borderHi,
    '--text-0': light,
    '--text-1': soft,
    '--text-2': mixHex(mid, soft, 0.35),
    '--accent': soft,
    '--accent-2': mid,
    '--btn-primary-start': mid,
    '--btn-primary-end': mixHex(mid, deep, 0.35),
    '--btn-primary-border': mixHex(soft, mid, 0.4),
    // shadcn/ui semantic design tokens
    '--background': bg0,
    '--foreground': light,
    '--card': deep,
    '--card-foreground': light,
    '--popover': deep,
    '--popover-foreground': light,
    '--primary': mid,
    '--primary-foreground': light,
    '--secondary': bg2,
    '--secondary-foreground': light,
    '--muted': bg2,
    '--muted-foreground': soft,
    '--ring': soft,
  };
}

export const UI_THEMES: UiTheme[] = [
  {
    id: 'kohada-default',
    name: 'Kohada Default',
    subtitle: 'Midnight studio',
    swatches: ['#f1f5f9', '#38bdf8', '#4f46e5', '#0a0c10'],
    vars: {
      '--bg-0': '#0a0c10',
      '--bg-1': '#11151e',
      '--bg-2': '#181d29',
      '--bg-3': '#22293a',
      '--bg-sub': '#0d111a',
      '--bg-lcd': '#06080c',
      '--border': '#273043',
      '--border-hi': '#3b4966',
      '--text-0': '#f1f5f9',
      '--text-1': '#94a3b8',
      '--text-2': '#64748b',
      '--accent': '#38bdf8',
      '--accent-2': '#818cf8',
      '--btn-primary-start': '#0284c7',
      '--btn-primary-end': '#4f46e5',
      '--btn-primary-border': 'rgba(56, 189, 248, 0.45)',
    },
  },
  {
    id: 'cashmere-sand',
    name: 'Cashmere Sand',
    subtitle: 'Warm sand',
    swatches: ['#F6F1E9', '#DFD1BF', '#9D8C7A', '#2F2721'],
    vars: buildPaletteVars(['#F6F1E9', '#DFD1BF', '#9D8C7A', '#2F2721']),
  },
  {
    id: 'velvet-bordeaux',
    name: 'Velvet Bordeaux',
    subtitle: 'Elegant burgundy',
    swatches: ['#F6ECEE', '#D5A7B1', '#7E3546', '#2A0E16'],
    vars: buildPaletteVars(['#F6ECEE', '#D5A7B1', '#7E3546', '#2A0E16']),
  },
  {
    id: 'nordic-fjord',
    name: 'Nordic Fjord',
    subtitle: 'Cool blue',
    swatches: ['#EDF3F7', '#A3BED0', '#3A617E', '#0F1F2E'],
    vars: buildPaletteVars(['#EDF3F7', '#A3BED0', '#3A617E', '#0F1F2E']),
  },
  {
    id: 'smoked-iris',
    name: 'Smoked Iris',
    subtitle: 'Smoky lilac',
    swatches: ['#F2EEF6', '#C8BCD6', '#6D5B7E', '#22192B'],
    vars: buildPaletteVars(['#F2EEF6', '#C8BCD6', '#6D5B7E', '#22192B']),
  },
  {
    id: 'amber-dusk',
    name: 'Amber Dusk',
    subtitle: 'Sunset amber',
    swatches: ['#FAF2E2', '#E4BE82', '#A66332', '#2C170C'],
    vars: buildPaletteVars(['#FAF2E2', '#E4BE82', '#A66332', '#2C170C']),
  },
  {
    id: 'champagne-slate',
    name: 'Champagne Slate',
    subtitle: 'Champagne & gray',
    swatches: ['#F9F5EB', '#E2D4B7', '#8B8780', '#242321'],
    vars: buildPaletteVars(['#F9F5EB', '#E2D4B7', '#8B8780', '#242321']),
  },
  {
    id: 'venetian-clay',
    name: 'Venetian Clay',
    subtitle: 'Soft terracotta',
    swatches: ['#F8ECE4', '#DFB39E', '#A85848', '#3B1E1B'],
    vars: buildPaletteVars(['#F8ECE4', '#DFB39E', '#A85848', '#3B1E1B']),
  },
  {
    id: 'silver-noir',
    name: 'Silver Noir',
    subtitle: 'Silver & black',
    swatches: ['#F5F5F3', '#C4C5C1', '#5A5C60', '#131416'],
    vars: buildPaletteVars(['#F5F5F3', '#C4C5C1', '#5A5C60', '#131416']),
  },
  {
    id: 'obsidian-pine',
    name: 'Obsidian Pine',
    subtitle: 'Pine green',
    swatches: ['#E8EFEA', '#8FA89B', '#1E4D45', '#0B1F1C'],
    vars: buildPaletteVars(['#E8EFEA', '#8FA89B', '#1E4D45', '#0B1F1C']),
  },
  {
    id: 'kyoto-matcha',
    name: 'Kyoto Matcha',
    subtitle: 'Matcha green',
    swatches: ['#F5F3E8', '#C9CFAF', '#68734A', '#252A18'],
    vars: buildPaletteVars(['#F5F3E8', '#C9CFAF', '#68734A', '#252A18']),
  },
];

const STORAGE_KEY = 'kohada_ui_theme';

export function loadSavedUiThemeId(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && UI_THEMES.some((t) => t.id === saved)) return saved;
  } catch {}
  return 'kohada-default';
}

export function applyUiTheme(themeId: string): UiTheme {
  const theme = UI_THEMES.find((t) => t.id === themeId) || UI_THEMES[0];
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  try {
    localStorage.setItem(STORAGE_KEY, theme.id);
  } catch {}
  return theme;
}
