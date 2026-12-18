// Draw every profile card twice (light and dark) into profile/cards/, check
// that each SVG parses, then write README.md and a local preview page.
//
//   node profile/render.mjs
//
// Edit profile/config.json for your details. Numbers come from
// profile/data/github.json (written by fetch.mjs); without it the cards use
// sample data and say so.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  THEMES, card, esc, fmtDate, fmtNum, fmtRange, monthName, mulberry32, prompt, ramp, seedOf, shortHash, textWidth, timeline, wrap,
} from "./lib/core.mjs";
import { icon } from "./lib/icons.mjs";
import { pixelText } from "./lib/pixelfont.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const OUT = join(HERE, "cards");
const FULL = 1280;
const HALF = 630;
const config = JSON.parse(await readFile(join(HERE, "config.json"), "utf8"));

// ================================================================= data ====
const DAY = 864e5;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

async function loadData() {
  const file = join(HERE, "data", "github.json");
  if (existsSync(file)) return { ...JSON.parse(await readFile(file, "utf8")), sample: false };
  console.log("No profile/data/github.json, so the cards use sample data (and are labelled that way).");
  return sampleData();
}

function sampleData() {
  const rnd = mulberry32(seedOf(`sample:${config.username}`));
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = today - (52 * 7 + new Date(today).getUTCDay()) * DAY;
  const days = [];
  for (let t = start; t <= today; t += DAY) days.push([isoDay(t), rnd() < 0.5 ? 1 + Math.floor(rnd() ** 2 * 10) : 0]);
  for (let i = days.length - 64; i < days.length - 45; i++) days[i][1] ||= 1 + Math.floor(rnd() * 4);
  return {
    sample: true,
    fetchedAt: null,
    stats: { commits: 500, prs: 40, issues: 20, stars: 10, repos: 12, followers: 5 },
    languages: { TypeScript: 620000, JavaScript: 210000, HTML: 90000, CSS: 80000 },
    calendar: { total: days.reduce((sum, d) => sum + d[1], 0), days },
  };
}

/** Contribution levels (GitHub-style quartiles) and streaks. */
function calendarInfo(days) {
  const counts = days.map((d) => d[1]).filter((c) => c > 0).sort((a, b) => a - b);
  const q = (p) => counts[Math.floor(p * (counts.length - 1))] ?? 0;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  const level = (c) => (c <= 0 ? 0 : c <= q1 ? 1 : c <= q2 ? 2 : c <= q3 ? 3 : 4);
  let longest = { len: 0, from: -1, to: -1 };
  let run = 0;
  days.forEach(([, c], i) => {
    run = c > 0 ? run + 1 : 0;
    if (run > longest.len) longest = { len: run, from: i - run + 1, to: i };
  });
  let end = days.length - 1;
  if (end >= 0 && days[end][1] === 0) end--; // today isn't over yet
  let from = end;
  while (from >= 0 && days[from][1] > 0) from--;
  return { level, longest, current: { len: end - from, from: from + 1, to: end } };
}

/** Language shares as whole percents adding up to 100, top 4 plus Other. */
function languageShares(languages) {
  const entries = Object.entries(languages ?? {}).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, v]) => sum + v, 0);
  if (!total) return [];
  const top = entries.slice(0, 4).filter(([, v]) => v / total >= 0.01);
  const list = top.map(([name, v]) => ({ name, v }));
  const other = total - top.reduce((sum, [, v]) => sum + v, 0);
  if (other > 0) list.push({ name: "Other", v: other, other: true });
  const raw = list.map((l) => (l.v / total) * 100);
  const whole = raw.map(Math.floor);
  let left = 100 - whole.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => {
    if (left > 0) { whole[i]++; left--; }
  });
  return list.map((l, i) => ({ ...l, pct: whole[i] })).filter((l) => l.pct > 0);
}

const langPalette = (t) => [t.sq[4], t.sq[3], t.sq[2], t.sq[1]];
function langColor(t, shares, name) {
  const i = shares.findIndex((s) => !s.other && s.name.toLowerCase() === String(name).toLowerCase());
  return i >= 0 ? langPalette(t)[i] : t.other;
}

// =========================================================== photo grid ====
async function photoGrid() {
  const jsonFile = join(HERE, "avatar-grid.json");
  const photo = join(HERE, config.photo?.file ?? "avatar.jpg");
  if (existsSync(photo)) {
    const grid = await gridFromPhoto(photo, config.photo?.crop ?? {}, config.photo?.background_tolerance);
    await writeFile(jsonFile, JSON.stringify(grid, null, 2) + "\n");
    console.log(`Redrew the face grid from profile/${config.photo?.file ?? "avatar.jpg"}.`);
    return grid;
  }
  if (existsSync(jsonFile)) return JSON.parse(await readFile(jsonFile, "utf8"));
  console.log("No photo and no avatar-grid.json, so the header has no face.");
  return null;
}

/**
 * Photo -> 40x40 brightness levels. The plain background, whatever its colour,
 * is found from the edges of the crop and left as empty squares.
 */
async function gridFromPhoto(file, crop, tolerance = 0.16) {
  const N = 40, S = 4, M = N * S; // work at 160x160, then average 4x4 blocks
  const { data, info } = await sharp(file).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const side = Math.round(Math.min(info.width, info.height) * (crop.size ?? 0.6));
  const clamp = (v, hi) => Math.min(Math.max(v, 0), hi);
  const left = clamp(Math.round(info.width * (crop.x ?? 0.2)), info.width - side);
  const top = clamp(Math.round(info.height * (crop.y ?? 0.12)), info.height - side);
  const img = await sharp(data, { raw })
    .extract({ left, top, width: side, height: side })
    .resize(M, M, { fit: "fill" })
    .raw()
    .toBuffer();
  const ch = info.channels;
  const rgb = (i) => [img[i * ch] / 255, img[i * ch + 1] / 255, img[i * ch + 2] / 255];

  // Background colour: the median of the crop's top, left and right edges
  // (the bottom edge is usually neck and shoulders).
  const edge = [];
  for (let k = 0; k < M; k++) edge.push(k, k * M, k * M + M - 1);
  const bgColor = [0, 1, 2].map((c) => {
    const v = edge.map((i) => rgb(i)[c]).sort((a, b) => a - b);
    return v[v.length >> 1];
  });
  const near = (i) => Math.hypot(...rgb(i).map((v, c) => v - bgColor[c])) < tolerance;

  // Flood in from every edge through pixels close to that colour.
  const bg = new Uint8Array(M * M);
  const stack = [];
  for (let k = 0; k < M; k++) stack.push(k, (M - 1) * M + k, k * M, k * M + M - 1);
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || !near(i)) continue;
    bg[i] = 1;
    const x = i % M, y = (i / M) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < M - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - M);
    if (y < M - 1) stack.push(i + M);
  }

  // Each square: background if most of its pixels are, else the average
  // brightness of its non-background pixels.
  const lum = new Array(N * N).fill(0);
  const isBg = new Array(N * N).fill(false);
  for (let cy = 0; cy < N; cy++) for (let cx = 0; cx < N; cx++) {
    let n = 0, sum = 0, bgCount = 0;
    for (let y = cy * S; y < cy * S + S; y++) for (let x = cx * S; x < cx * S + S; x++) {
      const i = y * M + x;
      if (bg[i]) { bgCount++; continue; }
      const [r, g, b] = rgb(i);
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      n++;
    }
    isBg[cy * N + cx] = bgCount * 2 >= S * S;
    lum[cy * N + cx] = n ? sum / n : 0;
  }
  const subject = lum.filter((_, i) => !isBg[i]).sort((a, b) => a - b);
  const rank = (v) => {
    let a = 0, b = subject.length;
    while (a < b) { const m = (a + b) >> 1; if (subject[m] < v) a = m + 1; else b = m; }
    return a / Math.max(subject.length, 1);
  };
  const lo = subject[Math.floor(subject.length * 0.03)] ?? 0;
  const hi = subject[Math.floor(subject.length * 0.97)] ?? 1;
  const rows = [];
  for (let y = 0; y < N; y++) {
    let row = "";
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      if (isBg[i]) { row += "."; continue; }
      const lin = clamp((lum[i] - lo) / Math.max(hi - lo, 1e-6), 1);
      row += Math.min(6, Math.floor((0.7 * rank(lum[i]) + 0.3 * lin) * 7));
    }
    rows.push(row);
  }
  return {
    size: N, levels: 7,
    note: "Face as 40x40 brightness levels: 0 darkest to 6 lightest, '.' is background. render.mjs rebuilds this from profile/avatar.jpg when that file exists; the photo itself is never committed.",
    rows,
  };
}

// ================================================================ cards ====

// 1. Header: face as squares, name lighting up on a contribution graph.
async function header(t, grid) {
  const tl = timeline();
  const W = FULL, H = 420;
  let s = "";

  // Face, 40x40. Shades flip between themes so the face always reads right:
  // light skin is pale on the light card and bright on the dark one.
  const P = 9, SQ = 7.5, X0 = 30, Y0 = 30;
  const shades = Array.from({ length: 7 }, (_, i) => ramp(t.sq.slice(1), i / 6));
  if (grid) {
    for (let y = 0; y < grid.size; y++) for (let x = 0; x < grid.size; x++) {
      const c = grid.rows[y][x];
      const fill = c === "." ? t.sq[0] : shades[t.name === "light" ? 6 - Number(c) : Number(c)];
      const at = 0.05 + Math.hypot(x - 19.5, y - 19.5) * 0.045;
      s += `<rect class="${tl.a("pop", at)}" x="${X0 + x * P}" y="${Y0 + y * P}" width="${SQ}" height="${SQ}" rx="1.6" fill="${fill}"/>`;
    }
  }

  // Name in a 5x7 pixel font on a 7-row contribution graph.
  const name = String(config.name).toUpperCase().slice(0, 8);
  const { cols: nameCols, rows: lit } = pixelText(name);
  const RX = 450, RW = W - RX - 40;
  const NP = Math.min(18, Math.floor(RW / (nameCols + 4)));
  const cols = Math.floor(RW / NP);
  const off = Math.floor((cols - nameCols) / 2);
  const NS = NP - 3, GY = 106;
  const rnd = mulberry32(seedOf(`name:${name}`));
  let over = "", clip = "";
  for (let x = 0; x < cols; x++) for (let y = 0; y < 7; y++) {
    const r = rnd();
    const lvl = r < 0.42 ? 0 : r < 0.68 ? 1 : r < 0.84 ? 2 : r < 0.95 ? 3 : 4;
    const gx = x - off;
    const on = gx >= 0 && gx < nameCols && lit[y][gx];
    const box = `x="${RX + x * NP}" y="${GY + y * NP}" width="${NS}" height="${NS}" rx="2.5"`;
    s += `<rect class="${tl.a("gb", x * 0.022 + y * 0.015)}" ${box} fill="${t.sq[lvl]}"/>`;
    const to = on ? t.sq[4] : lvl > 1 ? t.sq[1] : null; // name lights up, the rest calms down
    if (to) over += `<rect class="${tl.a("fade", 2.1 + x * 0.035)}" ${box} fill="${to}"/>`;
    if (on) clip += `<rect ${box}/>`;
  }
  const nx = RX + off * NP, nw = nameCols * NP, sw = 150;
  s += over;
  s += `<defs><linearGradient id="sw"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient><clipPath id="nm">${clip}</clipPath></defs>`;
  s += `<g clip-path="url(#nm)"><rect class="sweep" x="${nx - sw}" y="${GY - 4}" width="${sw}" height="${7 * NP + 8}" fill="url(#sw)"/></g>`;
  const css =
    `.sweep{animation:sweep 12s linear infinite both}` +
    `@keyframes sweep{0%,31%{opacity:0;transform:translateX(0)}32%{opacity:1;transform:translateX(0)}46%{opacity:1;transform:translateX(${nw + sw}px)}47%,100%{opacity:0;transform:translateX(${nw + sw}px)}}`;

  s += prompt(t, tl, RX, 72, "whoami", 0.1);
  const role = String(config.role ?? "");
  const roleSize = Math.min(34, Math.floor(RW / Math.max(role.length * 0.6, 1)));
  const ry = GY + 7 * NP + 62;
  s += `<text class="${tl.a("rise", 3.2)} b" x="${RX}" y="${ry}" font-size="${roleSize}" fill="${t.text}">${esc(role)}</text>`;
  if (config.location) {
    s += `<g class="${tl.a("rise", 3.4)}">${icon("pin", RX - 2, ry + 21, 26, t.hot)}` +
      `<text x="${RX + 32}" y="${ry + 42}" font-size="22" fill="${t.text2}">${esc(config.location)}</text></g>`;
  }
  s += `<text class="${tl.a("fade", 3.6)}" x="${RX}" y="388" font-size="18" fill="${t.text2}">github.com/${esc(config.username)}</text>`;

  const title = `${config.name}: ${role}${config.location ? `, ${config.location}` : ""}`;
  return card({ w: W, h: H, t, tl, title, body: s, css });
}

// 2. About: git log --graph.
async function about(t) {
  const tl = timeline();
  const items = config.about ?? [];
  const n = items.length;
  const W = FULL, Y0 = 122, LP = 56;
  const H = Y0 + Math.max(n - 1, 0) * LP + 58;
  let s = prompt(t, tl, 48, 62, "git log --graph --oneline");
  const lx = 64;
  const span = 1.8;
  if (n > 1) s += `<rect class="${tl.a("grow", 0.3)} top" x="${lx - 1.5}" y="${Y0 - 7}" width="3" height="${(n - 1) * LP}" fill="${t.sq[2]}"/>`;
  items.forEach((item, i) => {
    const y = Y0 + i * LP;
    const at = 0.3 + (n > 1 ? (i / (n - 1)) * span : 0); // as the branch line reaches it
    const hash = shortHash(item.message);
    const head = i === 0 ? `<tspan class="b" fill="${t.text}">(HEAD -&gt; main)</tspan> ` : "";
    s += `<rect class="${tl.a("pop", at)}" x="${lx - 9}" y="${y - 16}" width="18" height="18" rx="4" fill="${i === 0 ? t.hot : t.sq[3]}"/>`;
    s += `<text class="${tl.a("rise", at + 0.1)}" x="100" y="${y}" font-size="21" fill="${t.text}"><tspan fill="${t.hot}">${hash}</tspan> ${head}${esc(item.message)}</text>`;
    s += `<text class="${tl.a("fade", at + 0.2)}" x="${W - 48}" y="${y}" font-size="19" fill="${t.text2}" text-anchor="end">${esc(item.when ?? "")}</text>`;
    const used = 100 + textWidth(`${hash} ${i === 0 ? "(HEAD -> main) " : ""}${item.message}`, 21) + 24 + textWidth(item.when ?? "", 19);
    if (used > W - 48) console.warn(`About line ${i + 1} is too long to fit: "${item.message}"`);
  });
  const title = `git log: ${items.map((i) => `${i.message} (${i.when})`).join("; ")}`;
  return card({ w: W, h: H, t, tl, title, body: s });
}

// 3. Stack: 8 tiles per row, flipping in.
async function stack(t) {
  const tl = timeline();
  const items = (config.stack ?? []).slice(0, 16);
  const per = 8, M = 48, G = 16;
  const TS = (FULL - 2 * M - (per - 1) * G) / per;
  const rows = Math.ceil(items.length / per);
  const Y0 = 92;
  const H = Y0 + rows * TS + (rows - 1) * G + 44;
  let s = prompt(t, tl, M, 62, "ls ~/stack");
  items.forEach((item, i) => {
    const x = M + (i % per) * (TS + G);
    const y = Y0 + Math.floor(i / per) * (TS + G);
    const fs = Math.min(18, (TS - 16) / (item.name.length * 0.6));
    s += `<g class="${tl.a("flip", 0.2 + i * 0.12)}">` +
      `<rect x="${x}" y="${y}" width="${TS}" height="${TS}" rx="14" fill="${t.sq[0]}" stroke="${t.border}" stroke-width="2"/>` +
      icon(item.icon, x + TS / 2 - 26, y + 24, 52, t.text) +
      `<text x="${x + TS / 2}" y="${y + TS - 20}" font-size="${fs.toFixed(1)}" fill="${t.text}" text-anchor="middle">${esc(item.name)}</text></g>`;
  });
  return card({ w: FULL, h: H, t, tl, title: `Stack: ${items.map((i) => i.name).join(", ")}`, body: s });
}

// 4. Stats (half): log-scale towers of blocks.
async function stats(t, data) {
  const tl = timeline();
  const W = HALF, H = 400;
  const st = data.stats;
  const items = [["commits", st.commits], ["PRs", st.prs], ["issues", st.issues], ["stars", st.stars], ["repos", st.repos]];
  let s = prompt(t, tl, 32, 62, "git stats --all-time");
  if (!data.sample) s += `<text class="${tl.a("fade", 0.2)}" x="${W - 32}" y="62" font-size="16" fill="${t.text2}" text-anchor="end">log scale</text>`;
  const colW = (W - 40) / items.length, BP = 20, BS = 17, BASE = 326;
  const maxV = Math.max(1, ...items.map(([, v]) => v));
  items.forEach(([label, v], i) => {
    const cx = 20 + colW * (i + 0.5);
    // Log scale against the biggest number, so 3 PRs still shows next to 2,000 commits.
    const rows = v > 0 ? Math.max(1, Math.round((9 * Math.log(v + 1)) / Math.log(maxV + 1))) : 0;
    const x0 = cx - (2 * BP + BS) / 2;
    const t0 = 0.2 + i * 0.25;
    for (let r = 0; r < Math.max(rows, 1); r++) for (let c = 0; c < 3; c++) {
      const fill = rows === 0 ? t.sq[0] : ramp(t.sq.slice(1), r / 8);
      s += `<rect class="${tl.a("drop", t0 + r * 0.11 + c * 0.03)}" x="${(x0 + c * BP).toFixed(1)}" y="${BASE - (r + 1) * BP + (BP - BS)}" width="${BS}" height="${BS}" rx="3" fill="${fill}"/>`;
    }
    const top = BASE - Math.max(rows, 1) * BP;
    s += `<text class="${tl.a("rise", t0 + rows * 0.11 + 0.25)} b" x="${cx.toFixed(1)}" y="${top - 12}" font-size="28" fill="${t.text}" text-anchor="middle">${fmtNum(v)}</text>`;
    s += `<text class="${tl.a("fade", t0)}" x="${cx.toFixed(1)}" y="${BASE + 36}" font-size="19" fill="${t.text2}" text-anchor="middle">${label}</text>`;
  });
  const title = `GitHub stats${data.sample ? " (sample data)" : ""}: ${items.map(([l, v]) => `${fmtNum(v)} ${l}`).join(", ")}`;
  return card({ w: W, h: H, t, tl, title, body: s, sample: data.sample });
}

// 5. Languages (half): 10x10, each square is 1%.
async function languages(t, data, shares) {
  const tl = timeline();
  const W = HALF, H = 400;
  let s = prompt(t, tl, 32, 62, "languages --by-size");
  const X0 = 36, Y0 = 90, P = 26, S = 22;
  let base = "";
  for (let k = 0; k < 100; k++) base += `<rect x="${X0 + (k % 10) * P}" y="${Y0 + Math.floor(k / 10) * P}" width="${S}" height="${S}" rx="4" fill="${t.sq[0]}"/>`;
  s += `<g class="${tl.a("fade", 0.1)}">${base}</g>`;
  const colors = langPalette(t);
  let k = 0;
  shares.forEach((l, li) => {
    const fill = l.other ? t.other : colors[li];
    for (let j = 0; j < l.pct && k < 100; j++, k++) {
      s += `<rect class="${tl.a("pop", 0.5 + k * 0.028)}" x="${X0 + (k % 10) * P}" y="${Y0 + Math.floor(k / 10) * P}" width="${S}" height="${S}" rx="4" fill="${fill}"/>`;
    }
  });
  const LX = 336;
  shares.forEach((l, li) => {
    const y = 116 + li * 44;
    const nm = l.name.length > 13 ? l.name.slice(0, 12) + "…" : l.name;
    s += `<g class="${tl.a("rise", 0.6 + li * 0.25)}"><rect x="${LX}" y="${y - 17}" width="20" height="20" rx="4" fill="${l.other ? t.other : colors[li]}"/>` +
      `<text x="${LX + 32}" y="${y}" font-size="20" fill="${t.text}">${esc(nm)}</text>` +
      `<text class="b" x="${W - 32}" y="${y}" font-size="20" fill="${t.text2}" text-anchor="end">${l.pct}%</text></g>`;
  });
  s += `<text class="${tl.a("fade", 1.2)}" x="${LX}" y="${Y0 + 10 * P - 6}" font-size="16" fill="${t.text2}">1 square = 1% of code</text>`;
  const title = `Languages${data.sample ? " (sample data)" : ""}: ${shares.map((l) => `${l.name} ${l.pct}%`).join(", ")}`;
  return card({ w: W, h: H, t, tl, title, body: s, sample: data.sample });
}

// 6. Streak: the year graph, then the longest streak lights up day by day.
async function streak(t, data, info) {
  const tl = timeline();
  const W = FULL, H = 326;
  const days = data.calendar.days;
  let s = prompt(t, tl, 48, 62, "git log --since='1 year ago'");
  const first = new Date(`${days[0][0]}T00:00:00Z`).getUTCDay();
  const weeks = Math.ceil((first + days.length) / 7);
  const P = Math.min(15, Math.floor(800 / weeks)), S = P - 3, GX = 48, GY = 132;
  const pos = (i) => [GX + Math.floor((first + i) / 7) * P, GY + ((first + i) % 7) * P];
  let lastLabel = -9;
  days.forEach(([date], i) => {
    const col = Math.floor((first + i) / 7);
    if (date.endsWith("-01") || i === 0) {
      const labelCol = (first + i) % 7 === 0 || i === 0 ? col : col + 1;
      if (labelCol - lastLabel >= 3 && labelCol < weeks - 1) {
        s += `<text class="${tl.a("fade", 0.1 + labelCol * 0.02)}" x="${GX + labelCol * P}" y="${GY - 12}" font-size="15" fill="${t.text2}">${monthName(Number(date.slice(5, 7)) - 1)}</text>`;
        lastLabel = labelCol;
      }
    }
  });
  days.forEach(([, c], i) => {
    const [x, y] = pos(i);
    const col = Math.floor((first + i) / 7);
    s += `<rect class="${tl.a("pop", 0.1 + col * 0.022 + ((first + i) % 7) * 0.01)}" x="${x}" y="${y}" width="${S}" height="${S}" rx="2.5" fill="${t.sq[info.level(c)]}"/>`;
  });
  const L = info.longest;
  if (L.len > 0) {
    const step = Math.min(0.15, 2.6 / L.len);
    for (let k = 0; k < L.len; k++) {
      const [x, y] = pos(L.from + k);
      s += `<rect class="${tl.a("on", 1.7 + k * step)}" x="${x - 1}" y="${y - 1}" width="${S + 2}" height="${S + 2}" rx="3" fill="${t.text}"/>`;
    }
  }
  // Legends under the graph.
  const ly = GY + 7 * P + 34;
  s += `<g class="${tl.a("fade", 1.4)}"><rect x="${GX}" y="${ly - 13}" width="${S + 2}" height="${S + 2}" rx="3" fill="${t.text}"/>` +
    `<text x="${GX + S + 12}" y="${ly}" font-size="16" fill="${t.text2}">longest streak</text></g>`;
  const gEnd = GX + weeks * P - 3;
  const moreW = textWidth("More", 16);
  let lg = `<text x="${gEnd}" y="${ly}" font-size="16" fill="${t.text2}" text-anchor="end">More</text>`;
  for (let i = 0; i < 5; i++) lg += `<rect x="${gEnd - moreW - 8 - (5 - i) * P}" y="${ly - 12}" width="${S}" height="${S}" rx="2.5" fill="${t.sq[i]}"/>`;
  lg += `<text x="${gEnd - moreW - 16 - 5 * P}" y="${ly}" font-size="16" fill="${t.text2}" text-anchor="end">Less</text>`;
  s += `<g class="${tl.a("fade", 1.4)}">${lg}</g>`;

  // Numbers beside the graph: "714 contributions", then the dates under it.
  const PX = gEnd + 52;
  const d = (i) => days[i]?.[0];
  const blocks = [
    [fmtNum(data.calendar.total), "contributions", fmtRange(d(0), d(days.length - 1)), t.text],
    [`${info.current.len} ${info.current.len === 1 ? "day" : "days"}`, "current streak", info.current.len ? fmtRange(d(info.current.from), d(info.current.to)) : "none right now", t.text],
    [`${L.len} ${L.len === 1 ? "day" : "days"}`, "longest streak", L.len ? fmtRange(d(L.from), d(L.to)) : "no streak yet", t.hot],
  ];
  blocks.forEach(([num, label, dates, color], i) => {
    const y = GY + 6 + i * 68;
    const lx = PX + textWidth(num, 28) + 12;
    s += `<g class="${tl.a("rise", 0.6 + i * 0.3)}"><text class="b" x="${PX}" y="${y}" font-size="28" fill="${color}">${esc(num)}</text>` +
      `<text x="${lx}" y="${y}" font-size="18" fill="${t.text}">${esc(label)}</text>` +
      `<text x="${PX}" y="${y + 26}" font-size="16" fill="${t.text2}">${esc(dates)}</text></g>`;
    const right = Math.max(lx + textWidth(label, 18), PX + textWidth(dates, 16));
    if (right > W - 40) console.warn(`Streak panel line "${num} ${label}" runs past the card edge.`);
  });
  const title =
    `${fmtNum(data.calendar.total)} contributions in the last year${data.sample ? " (sample data)" : ""}. ` +
    `Current streak ${info.current.len} days, longest streak ${L.len} days${L.len ? ` (${fmtRange(d(L.from), d(L.to))})` : ""}.`;
  return card({ w: W, h: H, t, tl, title, body: s, sample: data.sample });
}

// 7a. Projects heading.
async function projectsHead(t) {
  const tl = timeline();
  const W = FULL, H = 124;
  const n = (config.projects ?? []).length;
  let s = prompt(t, tl, 48, 58, "ls ~/projects");
  s += `<text class="${tl.a("fade", 0.3)}" x="48" y="94" font-size="19" fill="${t.text2}">${n} ${n === 1 ? "repo" : "repos"}, each card opens it on GitHub</text>`;
  const rnd = mulberry32(seedOf("projects"));
  for (let i = 0; i < 24; i++) {
    const x = W - 48 - (24 - i) * 22 + 4;
    for (let r = 0; r < 2; r++) {
      const lvl = 1 + Math.floor(rnd() * 4);
      s += `<rect class="${tl.a("pop", 0.2 + i * 0.04 + r * 0.05)}" x="${x}" y="${44 + r * 22}" width="18" height="18" rx="3" fill="${t.sq[lvl]}"/>`;
    }
  }
  return card({ w: W, h: H, t, tl, title: "Projects", body: s });
}

// 7b. One project card (half width).
async function project(t, p, shares) {
  const tl = timeline();
  const W = HALF, H = 246;
  let s = `<rect class="${tl.a("pop", 0.1)}" x="32" y="38" width="22" height="22" rx="5" fill="${t.hot}"/>`;
  const nameSize = Math.min(27, (W - 140) / (p.name.length * 0.6));
  s += `<text class="${tl.a("rise", 0.2)} b" x="68" y="58" font-size="${nameSize.toFixed(1)}" fill="${t.text}">${esc(p.name)}</text>`;
  s += `<g class="${tl.a("fade", 0.4)}">${icon("arrow", W - 58, 34, 26, t.text2)}</g>`;
  const lines = wrap(p.description ?? "", Math.floor((W - 64) / (18 * 0.6)));
  if (lines.length > 3) { lines.length = 3; lines[2] = lines[2].replace(/\s*\S*$/, "") + "…"; }
  lines.forEach((line, i) => {
    s += `<text class="${tl.a("rise", 0.45 + i * 0.12)}" x="32" y="${106 + i * 28}" font-size="18" fill="${t.text2}">${esc(line)}</text>`;
  });
  const by = 212;
  let x = 32;
  if (p.language) {
    s += `<g class="${tl.a("pop", 0.9)}"><rect x="${x}" y="${by - 14}" width="16" height="16" rx="4" fill="${langColor(t, shares, p.language)}"/>` +
      `<text x="${x + 26}" y="${by}" font-size="18" fill="${t.text}">${esc(p.language)}</text></g>`;
    x += 26 + textWidth(p.language, 18) + 22;
  }
  (p.tags ?? []).forEach((tag, j) => {
    const w = textWidth(tag, 15) + 24;
    if (x + w > W - 32) return;
    s += `<g class="${tl.a("pop", 1.0 + j * 0.12)}"><rect x="${x}" y="${by - 21}" width="${w}" height="30" rx="15" fill="${t.sq[0]}" stroke="${t.border}" stroke-width="1.5"/>` +
      `<text x="${x + w / 2}" y="${by - 1}" font-size="15" fill="${t.text2}" text-anchor="middle">${esc(tag)}</text></g>`;
    x += w + 10;
  });
  return card({ w: W, h: H, t, tl, title: `${p.name}: ${p.description ?? ""}`, body: s });
}

// 8. One link button.
async function linkButton(t, l) {
  const tl = timeline();
  const W = 300, H = 96;
  let s = `<g class="${tl.a("pop", 0.1)}">${icon(l.icon, 28, 30, 36, t.text)}</g>`;
  const fs = Math.min(24, (W - 80 - 64) / (l.label.length * 0.6));
  s += `<text class="${tl.a("rise", 0.25)} b" x="80" y="57" font-size="${fs.toFixed(1)}" fill="${t.text}">${esc(l.label)}</text>`;
  [t.sq[2], t.sq[3], t.sq[4]].forEach((c, i) => {
    s += `<rect class="${tl.a("pop", 0.4 + i * 0.1)}" x="${W - 66 + i * 14}" y="42" width="11" height="11" rx="2" fill="${c}"/>`;
  });
  return card({ w: W, h: H, t, tl, title: l.label, body: s });
}

// 9. Footer: git push, a bar of squares, then up-to-date.
async function footer(t, data) {
  const tl = timeline();
  const W = FULL, H = 236;
  const cmd = "git push origin main";
  const CW = 12; // 20px JetBrains Mono advance
  let s = `<text class="${tl.a("fade", 0.1)} b" x="48" y="66" font-size="20" fill="${t.hot}">$</text>`;
  [...cmd].forEach((c, i) => {
    if (c !== " ") s += `<text class="${tl.a("on", 0.35 + i * 0.07)}" x="${48 + (2 + i) * CW}" y="66" font-size="20" fill="${t.text}">${esc(c)}</text>`;
  });
  const cx = 48 + (2 + cmd.length) * CW + 4;
  s += `<rect class="blink" x="${cx}" y="49" width="11" height="22" fill="${t.hot}"/>`;
  s += `<text class="${tl.a("on", 1.9)}" x="48" y="120" font-size="20" fill="${t.text2}">Writing objects:</text>`;
  const bx = 48 + 17 * CW + 8, n = 32, BP = 20;
  for (let k = 0; k < n; k++) {
    s += `<rect class="${tl.a("pop", 2.0 + k * 0.05)}" x="${bx + k * BP}" y="104" width="16" height="16" rx="3" fill="${ramp(t.sq.slice(1), k / (n - 1))}"/>`;
  }
  s += `<text class="${tl.a("on", 3.7)}" x="${bx + n * BP + 10}" y="120" font-size="20" fill="${t.text}">100%, done.</text>`;
  s += `<text class="${tl.a("rise", 4.0)} b" x="48" y="176" font-size="24" fill="${t.hot}">Everything up-to-date</text>`;
  if (!data.sample && data.fetchedAt) {
    s += `<text class="${tl.a("fade", 4.2)}" x="${W - 48}" y="${H - 30}" font-size="16" fill="${t.text2}" text-anchor="end">numbers synced ${fmtDate(data.fetchedAt.slice(0, 10))}</text>`;
  }
  const css = `.blink{animation:blink 1s steps(1) infinite}@keyframes blink{0%{opacity:1}50%{opacity:0}}`;
  return card({ w: W, h: H, t, tl, title: "git push origin main: Everything up-to-date", body: s, css });
}

// ================================================================= main ====
const data = await loadData();
const info = calendarInfo(data.calendar.days);
const shares = languageShares(data.languages);
const grid = await photoGrid();
const projects = (config.projects ?? []).slice(0, 4);
const links = (config.links ?? []).filter((l) => l.url);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const jobs = [
  ["header", (t) => header(t, grid)],
  ["about", (t) => about(t)],
  ["stack", (t) => stack(t)],
  ["stats", (t) => stats(t, data)],
  ["languages", (t) => languages(t, data, shares)],
  ["streak", (t) => streak(t, data, info)],
  ["projects", (t) => projectsHead(t)],
  ...projects.map((p, i) => [`project-${i + 1}`, (t) => project(t, p, shares)]),
  ...links.map((l) => [`link-${slug(l.label)}`, (t) => linkButton(t, l)]),
  ["footer", (t) => footer(t, data)],
];

await mkdir(OUT, { recursive: true });
for (const f of await readdir(OUT)) if (f.endsWith(".svg")) await rm(join(OUT, f));
const titles = {};
let bytes = 0;
for (const [name, draw] of jobs) {
  for (const t of [THEMES.light, THEMES.dark]) {
    const svg = await draw(t);
    // Check it parses: librsvg (inside sharp) rejects malformed XML.
    try {
      await sharp(Buffer.from(svg)).metadata();
    } catch (err) {
      throw new Error(`profile/cards/${name}-${t.name}.svg is not a valid SVG: ${err.message}`);
    }
    await writeFile(join(OUT, `${name}-${t.name}.svg`), svg);
    titles[name] = svg.match(/<title>([\s\S]*?)<\/title>/)[1];
    bytes += svg.length;
  }
}
console.log(`Wrote ${jobs.length * 2} cards (${Math.round(bytes / 1024)} KB) to profile/cards/, all valid SVG.`);

// --------------------------------------------------------------- README ----
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const pic = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg">` +
  `<source media="(prefers-color-scheme: light)" srcset="profile/cards/${name}-light.svg">` +
  `<img src="profile/cards/${name}-dark.svg" width="${width}" alt="${esc(unesc(titles[name]))}"></picture>`;
const linked = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;
const pairs = (arr) => arr.reduce((rows, x, i) => (i % 2 ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []);

const blocks = [
  [pic("header", "100%")],
  [pic("about", "100%")],
  [pic("stack", "100%")],
  [pic("stats", "49%"), pic("languages", "49%")],
  [pic("streak", "100%")],
  [pic("projects", "100%")],
  ...pairs(projects.map((p, i) => linked(p.url, pic(`project-${i + 1}`, "49%")))),
  links.map((l) => linked(l.url, pic(`link-${slug(l.label)}`, "23%"))),
  [pic("footer", "100%")],
].filter((b) => b.length);

const readme =
  `<!-- Made by profile/render.mjs from profile/config.json. Edit that file, not this one. -->\n\n` +
  blocks.map((b) => `<p align="center">\n  ${b.join("\n  ")}\n</p>`).join("\n\n") + "\n";
await writeFile(join(ROOT, "README.md"), readme);
console.log("Wrote README.md.");

// --------------------------------------------------------- preview page ----
// Both themes side by side at GitHub's README width. Not committed.
const side = (theme) =>
  blocks
    .map((b) => `<p>${b.map((html) => html.replace(/<picture>.*?<img src="profile\/cards\/([\w-]+)-dark\.svg"/g, `<img src="cards/$1-${theme}.svg"`).replace(/<\/picture>/g, "")).join(" ")}</p>`)
    .join("\n");
const preview = `<!doctype html>
<meta charset="utf-8">
<title>Profile cards preview</title>
<style>
  body{margin:0;background:#6e7681;font:14px/1.4 system-ui,sans-serif}
  .wrap{display:flex;flex-wrap:wrap;gap:24px;justify-content:center;padding:24px}
  .col{box-sizing:border-box;width:878px;padding:24px;border-radius:8px}
  .dark{background:#0d1117;color:#e6edf3}.light{background:#fff;color:#1f2328}
  h2{font-size:14px;font-weight:600;margin:0 0 16px}
  .col p{text-align:center;margin:0 0 16px}
  .col img{max-width:100%;vertical-align:top}
</style>
<div class="wrap">
<section class="col dark"><h2>Dark · 830px README width${data.sample ? " · sample data" : ""}</h2>
${side("dark")}
</section>
<section class="col light"><h2>Light · 830px README width${data.sample ? " · sample data" : ""}</h2>
${side("light")}
</section>
</div>
`;
await writeFile(join(HERE, "preview.html"), preview);
console.log("Wrote profile/preview.html (open it through a local server).");
