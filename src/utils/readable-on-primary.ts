/**
 * Button text that reads on the site's primary colour (getAlloro/alloro plans/12022026-module-look, T2).
 *
 * The Keystone layer sets white text on the primary whenever a site names no on-primary colour, with no check
 * (app: keystoneLayer.ts siteTokenCss). Three stored primaries fail it (3.71:1 and 3.99:1, measured 2026-12-02). Inside
 * a marked module section the renderer now sets the text to the first of the site's paper, the site's ink, white and black
 * that reaches 4.5:1 (Design §5.2), and leaves a passing value alone. A colour it cannot measure (`var(--navy)`) is
 * left as it is: no guess.
 *
 * Pure. Same WCAG maths as the app's tokens.ts contrastRatio.
 */

/** Design §5.2: body-size text needs 4.5:1. */
export const MIN_TEXT_CONTRAST = 4.5;

const WHITE = '#FFFFFF';
const BLACK = '#000000';
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*(?:1|1\.0+|100%)\s*)?\)$/i;

interface Rgb { r: number; g: number; b: number }

/** The colour's channels, or null when it can't be measured (a variable, a keyword, a translucent colour). */
export function parseColor(value: string | undefined): Rgb | null {
  const text = (value ?? '').trim();
  if (HEX.test(text)) {
    const hex = text.length === 4 ? text.slice(1).split('').map((c) => c + c).join('') : text.slice(1);
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
  }
  const rgb = RGB.exec(text);
  if (!rgb) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  if (channels.some((c) => c > 255)) return null;
  return { r: channels[0], g: channels[1], b: channels[2] };
}

/** Convert an 8-bit sRGB channel to the linear channel used for contrast. */
export function linearSrgbChannel(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * linearSrgbChannel(r) + 0.7152 * linearSrgbChannel(g) + 0.0722 * linearSrgbChannel(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

export interface SiteColors {
  primary?: string;
  onPrimary?: string;
  paper?: string;
  ink?: string;
}

/**
 * The on-primary colour to set, or null to leave the current one: the primary can't be measured, or the current
 * text already reaches 4.5:1. With no candidate passing, the one with the most contrast.
 */
export function readableOnPrimary(colors: SiteColors): string | null {
  const primary = parseColor(colors.primary);
  if (!primary) return null;
  const current = parseColor(colors.onPrimary ?? WHITE);
  if (current && contrastRatio(primary, current) >= MIN_TEXT_CONTRAST) return null;
  const candidates = [colors.paper, colors.ink, WHITE, BLACK]
    .filter((value): value is string => !!value && !!parseColor(value))
    .map((value) => ({ value: value.trim(), ratio: contrastRatio(primary, parseColor(value) as Rgb) }));
  const passing = candidates.find((candidate) => candidate.ratio >= MIN_TEXT_CONTRAST);
  if (passing) return passing.value;
  return candidates.reduce((best, candidate) => (candidate.ratio > best.ratio ? candidate : best)).value;
}

/**
 * The site's own token block: `:scope{…}` written by the app's siteTokenCss, which always tints the primary with
 * `--color-primary-soft:color-mix(…)` (no space). The template's defaults spell the same tint `rgba(…)`.
 */
const SITE_TOKEN_BLOCK = /:scope\s*\{([^{}]*--color-primary-soft:color-mix\([^{}]*)\}/g;

/** The custom properties of the site's own token block (the last one), or {} when the layer carries none. */
export function siteTokenDeclarations(layerCss: string): Record<string, string> {
  const blocks = [...layerCss.matchAll(SITE_TOKEN_BLOCK)];
  if (blocks.length === 0) return {};
  const declarations: Record<string, string> = {};
  for (const part of blocks[blocks.length - 1][1].split(';')) {
    const colon = part.indexOf(':');
    if (colon > 0) declarations[part.slice(0, colon).trim()] = part.slice(colon + 1).trim();
  }
  return declarations;
}

/** The site's colours as the layer states them, or {} when the layer carries no site tokens. */
export function siteColorsFromLayer(layerCss: string): SiteColors {
  const tokens = siteTokenDeclarations(layerCss);
  return {
    primary: tokens['--color-primary'],
    onPrimary: tokens['--color-on-primary'],
    paper: tokens['--color-paper'],
    ink: tokens['--color-ink'],
  };
}
