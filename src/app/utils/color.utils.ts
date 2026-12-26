const DEFAULT_FALLBACK_HEX = '#3b82f6';
const HEX6_RE = /^#[0-9a-f]{6}$/;
const HEX3_RE = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/;
const HSL_RE = /^hsla?\(\s*([+-]?\d+(?:\.\d+)?)(?:deg)?\s*,\s*(\d+(?:\.\d+)?)%\s*,\s*(\d+(?:\.\d+)?)%(?:\s*,\s*[\d.]+)?\s*\)$/;
const RGB_RE = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*[\d.]+)?\s*\)$/;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function byteToHex(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
}

function hslToHex(h: number, sPercent: number, lPercent: number): string {
  const hue = ((h % 360) + 360) % 360;
  const s = clamp(sPercent, 0, 100) / 100;
  const l = clamp(lPercent, 0, 100) / 100;

  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) {
    r = c; g = x; b = 0;
  } else if (hue < 120) {
    r = x; g = c; b = 0;
  } else if (hue < 180) {
    r = 0; g = c; b = x;
  } else if (hue < 240) {
    r = 0; g = x; b = c;
  } else if (hue < 300) {
    r = x; g = 0; b = c;
  } else {
    r = c; g = 0; b = x;
  }

  return `#${byteToHex((r + m) * 255)}${byteToHex((g + m) * 255)}${byteToHex((b + m) * 255)}`;
}

/** Generate a random saturated color as a lowercase #rrggbb hex string. */
export function randomHexColor(): string {
  const h = Math.floor(Math.random() * 360);
  return hslToHex(h, 70, 55);
}

/** Normalize HSL, RGB, 3-digit hex, or invalid color strings to lowercase #rrggbb. */
export function ensureHexColor(color: string | undefined): string {
  if (typeof color !== 'string') {
    return DEFAULT_FALLBACK_HEX;
  }

  const normalized = color.trim().toLowerCase();
  if (!normalized) {
    return DEFAULT_FALLBACK_HEX;
  }

  if (HEX6_RE.test(normalized)) {
    return normalized;
  }

  const hex3Match = HEX3_RE.exec(normalized);
  if (hex3Match) {
    return `#${hex3Match[1]}${hex3Match[1]}${hex3Match[2]}${hex3Match[2]}${hex3Match[3]}${hex3Match[3]}`;
  }

  const hslMatch = HSL_RE.exec(normalized);
  if (hslMatch) {
    return hslToHex(Number(hslMatch[1]), Number(hslMatch[2]), Number(hslMatch[3]));
  }

  const rgbMatch = RGB_RE.exec(normalized);
  if (rgbMatch) {
    return `#${byteToHex(Number(rgbMatch[1]))}${byteToHex(Number(rgbMatch[2]))}${byteToHex(Number(rgbMatch[3]))}`;
  }

  return DEFAULT_FALLBACK_HEX;
}
