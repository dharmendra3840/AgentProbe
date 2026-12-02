/**
 * AgentProbe mark — single source of truth for every logo asset.
 *
 * The concept: a flight recorder for AI agents. Recorders are painted orange
 * so they can be found after a crash; AgentProbe is what you open after an
 * agent run goes wrong. The mark is the app's own span timeline — three
 * staggered trace bars, a waterfall — with a probe cursor dropped through it,
 * the way you inspect one instant of a trace.
 *
 * Everything is drawn on a 1024 grid. `node assets/brand/render.mjs` turns
 * these into the PNGs Expo needs.
 */

export const BRAND = {
  orange: '#FF5B1F',
  ink: '#16130F',
  cream: '#FFF3E6',
  graphite: '#0F0E0C',
};

// Trace bars: [startX, endX, centreY] on the 1024 grid. Height 108.
const BARS = [
  [236, 476, 372],
  [356, 752, 540],
  [520, 788, 708],
];
const BAR_H = 108;

// The probe: a vertical cursor with a knob, crossing all three bars.
const CURSOR_X = 616;
const CURSOR_W = 36;
const CURSOR_TOP = 244;
const CURSOR_BOTTOM = 818;
const KNOB_R = 50;
/** Clear space either side of the cursor, so it reads at icon sizes. */
const GAP = 22;

const bar = ([x1, x2, y], fill) =>
  `<rect x="${x1}" y="${y - BAR_H / 2}" width="${x2 - x1}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${fill}"/>`;

/**
 * The mark's artwork, without a background.
 * `bars` / `probe` colours; `cut` knocks the cursor's clear space out of the
 * bars (needed whenever the background is not a known solid colour).
 */
export function markArtwork({ bars = BRAND.ink, probe = BRAND.cream, cut = true } = {}) {
  const id = `cut${Math.random().toString(36).slice(2, 8)}`;
  const mask = cut
    ? `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">
         <rect width="1024" height="1024" fill="#fff"/>
         <rect x="${CURSOR_X - CURSOR_W / 2 - GAP}" y="0" width="${CURSOR_W + GAP * 2}" height="1024" fill="#000"/>
         <circle cx="${CURSOR_X}" cy="${CURSOR_TOP}" r="${KNOB_R + GAP}" fill="#000"/>
       </mask>`
    : '';
  return `
    ${mask}
    <g ${cut ? `mask="url(#${id})"` : ''}>${BARS.map((b) => bar(b, bars)).join('')}</g>
    <rect x="${CURSOR_X - CURSOR_W / 2}" y="${CURSOR_TOP}" width="${CURSOR_W}" height="${CURSOR_BOTTOM - CURSOR_TOP}" rx="${CURSOR_W / 2}" fill="${probe}"/>
    <circle cx="${CURSOR_X}" cy="${CURSOR_TOP}" r="${KNOB_R}" fill="${probe}"/>`;
}

/** Scales artwork about the centre — adaptive icons need a smaller safe zone. */
const scaled = (inner, scale) =>
  `<g transform="translate(${512 * (1 - scale)} ${512 * (1 - scale)}) scale(${scale})">${inner}</g>`;

const svg = (body, bg) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">${
    bg ? `<rect width="1024" height="1024" fill="${bg}"/>` : ''
  }${body}</svg>`;

/** Full-bleed app icon (iOS and the store listing round the corners). */
export const iconSvg = () => svg(markArtwork(), BRAND.orange);

/** Android adaptive foreground: transparent, inside the 66% safe circle. */
export const adaptiveForegroundSvg = () => svg(scaled(markArtwork(), 0.72));

/** Android themed-icon layer: one colour, the system tints it. */
export const monochromeSvg = () =>
  svg(scaled(markArtwork({ bars: '#000', probe: '#000' }), 0.72));

/** Splash: the orange tile itself, so the brand is recognisable at launch. */
export const splashSvg = () =>
  svg(
    `<rect x="64" y="64" width="896" height="896" rx="224" fill="${BRAND.orange}"/>` +
      scaled(markArtwork(), 0.875),
  );

/** Favicon: same as the icon with rounded corners, legible at 48px. */
export const faviconSvg = () =>
  svg(`<rect width="1024" height="1024" rx="220" fill="${BRAND.orange}"/>` + markArtwork());

/** Inline mark for UI and docs: orange tile, rounded. */
export const tileSvg = (size = 64) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="${size}" height="${size}"><rect width="1024" height="1024" rx="232" fill="${BRAND.orange}"/>${markArtwork()}</svg>`;
