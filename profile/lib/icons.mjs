// Logos from simple-icons, and simple line icons for anything it doesn't have.
import * as simpleIcons from "simple-icons";

// 24x24 stroke paths.
const LINE = {
  link: "M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5",
  email: "M3 5h18v14H3zM3.5 6l8.5 7 8.5-7",
  linkedin: "M4 4h16v16H4zM8 10.5V16M8 7.6v.2M12 16v-5.5M12 13a2.5 2.5 0 0 1 5 0v3",
  motion: "M3 6.5l5.5 5.5L3 17.5M10.5 6.5L16 12l-5.5 5.5M18 6.5l3 5.5-3 5.5",
  pin: "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 12.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  arrow: "M7 17L17 7M8.5 7H17v8.5",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
};

function simple(slug) {
  if (!slug) return null;
  const key = "si" + slug[0].toUpperCase() + slug.slice(1);
  return simpleIcons[key]?.path ?? null;
}

/** True when simple-icons has a logo for this slug. */
export const hasLogo = (slug) => Boolean(simple(slug));

/** An icon of `size` px with its top-left corner at x, y. */
export function icon(slug, x, y, size, color, extra = "") {
  const s = size / 24;
  const path = simple(slug);
  if (path) return `<path ${extra} transform="translate(${x} ${y}) scale(${s})" d="${path}" fill="${color}"/>`;
  const line = LINE[slug] ?? LINE.code;
  return (
    `<path ${extra} transform="translate(${x} ${y}) scale(${s})" d="${line}" fill="none" stroke="${color}" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}
