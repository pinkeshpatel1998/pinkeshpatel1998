// Shared pieces for every card: colours, timing, the embedded font, the frame.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import subsetFont from "subset-font";

export const THEMES = {
  light: {
    name: "light",
    card: "#FBF3EC", border: "#EAD3CC", text: "#1E0B0C", text2: "#7A5E5A",
    sq: ["#F1E2DD", "#F7C6BF", "#F08A80", "#E1141A", "#9A0B10"],
    hot: "#E1141A",
    other: "#E3C9C2",
  },
  dark: {
    name: "dark",
    card: "#140A0B", border: "#2E1A1C", text: "#FBF3EC", text2: "#A98F8B",
    sq: ["#24100F", "#5A0D12", "#9A1218", "#E1141A", "#FF5A5E"],
    hot: "#FF5A5E",
    other: "#4A2C2E",
  },
};

/** Seconds per loop: build, hold, clear, build again. */
export const CYCLE = 12;

export const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const shortHash = (text) => createHash("sha1").update(text).digest("hex").slice(0, 7);

/** Small seeded random generator, so the cards only change when the input does. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const seedOf = (text) => parseInt(shortHash(text), 16);

/** Colour at t (0..1) along a list of hex stops. */
export function ramp(stops, t) {
  const x = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const i = Math.min(Math.floor(x), stops.length - 2);
  const f = x - i;
  const a = hexRgb(stops[i]);
  const b = hexRgb(stops[i + 1]);
  return "#" + a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, "0")).join("").toUpperCase();
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Width of monospace text: JetBrains Mono's advance is 0.6em. */
export const textWidth = (s, px) => [...String(s)].length * px * 0.6;

export function wrap(text, maxChars) {
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > maxChars) {
      lines.push(line);
      line = word;
    } else line = line ? line + " " + word : word;
  }
  if (line) lines.push(line);
  return lines;
}

export const fmtNum = (n) => (n >= 100000 ? `${Math.round(n / 1000)}k` : Number(n).toLocaleString("en-US"));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (i) => MONTHS[i];
export function fmtDate(iso, withYear = true) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}${withYear ? `, ${y}` : ""}`;
}
export function fmtRange(a, b) {
  if (!a || !b) return "";
  if (a === b) return fmtDate(a);
  return a.slice(0, 4) === b.slice(0, 4) ? `${fmtDate(a, false)} – ${fmtDate(b)}` : `${fmtDate(a)} – ${fmtDate(b)}`;
}

// How each kind of entrance looks: hidden state, shown state, how long the
// entrance takes (% of the loop) and, if different, the state it clears to.
const MOVES = {
  pop: ["opacity:0;transform:scale(.2)", "opacity:1;transform:scale(1)", 4],
  gb: ["opacity:0;transform:scale(.3)", "opacity:1;transform:scale(1)", 3],
  flip: ["opacity:0;transform:scaleX(0)", "opacity:1;transform:scaleX(1)", 5],
  drop: ["opacity:0;transform:translateY(-220px)", "opacity:1;transform:translateY(0)", 5, "opacity:0;transform:translateY(0)"],
  fade: ["opacity:0", "opacity:1", 5],
  rise: ["opacity:0;transform:translateY(12px)", "opacity:1;transform:translateY(0)", 5, "opacity:0;transform:translateY(0)"],
  grow: ["opacity:1;transform:scaleY(0)", "opacity:1;transform:scaleY(1)", 18, "opacity:0;transform:scaleY(1)"],
  on: ["opacity:0", "opacity:1", 0.4],
};
const pct = (n) => `${+n.toFixed(2)}%`;

/**
 * Every card runs one loop: things appear one after another, everything holds,
 * then everything clears together (in the same ripple order) and it starts
 * again. Each appear time gets its own small keyframes, so the loop stays in
 * step forever instead of drifting the way per-element delays would.
 * `a("pop", 1.2)` returns the class names for "pop in at 1.2s".
 */
export function timeline() {
  const used = new Map();
  return {
    a(move, seconds) {
      const k = Math.max(0, Math.round(seconds * 25)); // 0.04s steps
      const name = `${move}${k}`;
      used.set(name, [move, k / 25]);
      return `a ${name}`;
    },
    css() {
      let out = "";
      for (const [name, [move, s]] of used) {
        const [from, to, len, gone = from] = MOVES[move];
        const p = (s / CYCLE) * 100;
        const clear = 89 + p * 0.08;
        const steps =
          move === "drop"
            ? `0%,${pct(p)}{${from}}${pct(p + 0.2)}{opacity:1;transform:translateY(-220px)}`
            : `0%,${pct(p)}{${from}}`;
        out += `.${name}{animation-name:${name}}@keyframes ${name}{${steps}${pct(p + len)},${pct(clear)}{${to}}${pct(clear + 4)},100%{${gone}}}`;
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------- font ----
const require = createRequire(import.meta.url);
const FONT_FILES = {
  400: require.resolve("@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2"),
  700: require.resolve("@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2"),
};
const fontCache = {};
async function fontFace(weight, chars) {
  fontCache[weight] ??= await readFile(FONT_FILES[weight]);
  const sub = await subsetFont(fontCache[weight], chars, { targetFormat: "woff2" });
  return `@font-face{font-family:'JBM';font-weight:${weight};src:url(data:font/woff2;base64,${sub.toString("base64")}) format('woff2')}`;
}

/** Every character that appears inside a <text> element. */
function usedChars(markup) {
  const chars = new Set();
  for (const m of markup.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
    const plain = m[1]
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    for (const c of plain) chars.add(c);
  }
  return [...chars].sort().join("");
}

const BASE_CSS =
  `text{font-family:'JBM','JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.b{font-weight:700}` +
  `.a{transform-box:fill-box;transform-origin:center;animation-duration:${CYCLE}s;animation-iteration-count:infinite;animation-fill-mode:both;animation-timing-function:cubic-bezier(.2,.8,.2,1)}` +
  `.top{transform-origin:50% 0}` +
  `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;

/**
 * Wrap a card body in its frame, styles and an embedded, subset font.
 * The finished card is the resting state: with no animation it is complete.
 */
export async function card({ w, h, t, tl, title, body, css = "", sample = false }) {
  let label = "";
  if (sample) {
    const text = "Sample data";
    const lw = textWidth(text, 15) + 24;
    label =
      `<g class="${tl.a("fade", 0.1)}"><rect x="${w - lw - 20}" y="20" width="${lw}" height="30" rx="15" fill="${t.sq[0]}" stroke="${t.border}"/>` +
      `<text x="${w - 20 - lw / 2}" y="40" font-size="15" fill="${t.text2}" text-anchor="middle">${text}</text></g>`;
  }
  const markup = body + label;
  const chars = usedChars(markup) || " ";
  const fonts = (await fontFace(400, chars)) + (await fontFace(700, chars));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(title)}">\n` +
    `<title>${esc(title)}</title>\n<style>${fonts}${BASE_CSS}${css}${tl.css()}</style>\n` +
    `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${t.card}" stroke="${t.border}" stroke-width="2"/>\n` +
    markup +
    `\n</svg>\n`
  );
}

/** "$ command" line used as each card's heading. */
export function prompt(t, tl, x, y, command, delay = 0) {
  return `<text class="${tl.a("fade", delay)}" x="${x}" y="${y}" font-size="20" fill="${t.text2}"><tspan class="b" fill="${t.hot}">$</tspan> ${esc(command)}</text>`;
}
