#!/usr/bin/env python3
"""Redraw the neofetch-style profile card: dark_mode.svg and light_mode.svg.

Reads every piece of text from config.json and the ASCII portrait from
ascii/dark.txt + ascii/light.txt, pulls live numbers from the GitHub GraphQL
API, then rewrites both SVGs and the <picture> block in README.md.
Standard library only, so it runs on a bare GitHub Actions runner.

    GITHUB_TOKEN=xxx python update_card.py   # fetch live stats
    python update_card.py --offline          # redraw from the cached stats.json
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
API = "https://api.github.com/graphql"

# --- layout (px) ------------------------------------------------------------
# Every text line carries textLength = columns * advance, so the card keeps the
# same geometry whichever monospace font the viewer's machine falls back to.
FONT = ("Consolas, 'SFMono-Regular', Menlo, 'DejaVu Sans Mono', "
        "'Liberation Mono', 'Courier New', monospace")
INFO_PX, INFO_CW, INFO_LH = 15, 9.0, 27  # font size, glyph advance, line height
ART_PX, ART_CW, ART_LH = 8, 4.8, 8
PAD, BAR_H, GAP = 28, 38, 40
MIN_COLS = 56  # narrowest info column, in characters

THEMES = {
    "dark": {
        "bg": "#161b22", "border": "#30363d", "bar": "#1c2128", "text": "#c9d1d9",
        "art": "#adbac7", "key": "#ffa657", "val": "#a5d6ff", "dim": "#6e7681",
        "palette": ["#484f58", "#ff7b72", "#3fb950", "#d29922",
                    "#58a6ff", "#bc8cff", "#39c5cf", "#b1bac4"],
    },
    "light": {
        "bg": "#f6f8fa", "border": "#d0d7de", "bar": "#eaeef2", "text": "#1f2328",
        "art": "#424a53", "key": "#953800", "val": "#0a3069", "dim": "#6e7781",
        "palette": ["#24292f", "#cf222e", "#116329", "#9a6700",
                    "#0969da", "#8250df", "#1b7c83", "#8c959f"],
    },
}
WINDOW_DOTS = ["#ff5f57", "#febc2e", "#28c840"]


# --- dates ------------------------------------------------------------------
def parse_start(value: str) -> dt.date:
    """Accept YYYY, YYYY-MM or YYYY-MM-DD."""
    parts = [int(p) for p in str(value).split("-")]
    parts += [1] * (3 - len(parts))
    return dt.date(*parts[:3])


def add_months(d: dt.date, n: int) -> dt.date:
    y, m = divmod(d.month - 1 + n, 12)
    y, m = d.year + y, m + 1
    return dt.date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def uptime(start: dt.date, today: dt.date) -> str:
    if start >= today:
        return "0 days"
    months = (today.year - start.year) * 12 + today.month - start.month
    if add_months(start, months) > today:
        months -= 1
    days = (today - add_months(start, months)).days
    years, months = divmod(months, 12)
    parts = [(years, "year"), (months, "month"), (days, "day")]
    return ", ".join(f"{n} {unit}{'' if n == 1 else 's'}" for n, unit in parts)


# --- GitHub GraphQL ---------------------------------------------------------
def gql(token: str, query: str, variables: dict) -> dict:
    body = json.dumps({"query": query, "variables": variables}).encode()
    req = urllib.request.Request(API, data=body, method="POST", headers={
        "Authorization": f"bearer {token}",
        "Content-Type": "application/json",
        "User-Agent": "profile-card-updater",
    })
    last = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                payload = json.load(resp)
        except urllib.error.HTTPError as err:
            last = f"HTTP {err.code}: {err.read()[:300]!r}"
            if err.code in (401, 404):
                break
        except (urllib.error.URLError, TimeoutError) as err:
            last = repr(err)
        else:
            if payload.get("errors"):
                last = json.dumps(payload["errors"])[:500]
                if not payload.get("data"):
                    break
                print(f"::warning::GraphQL partial errors: {last}")
            return payload["data"]
        time.sleep(3 * 2 ** attempt)
    raise RuntimeError(f"GitHub API request failed: {last}")


REPOS_QUERY = """
query($login: String!, $after: String) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { stargazerCount }
    }
  }
}"""


def fetch_stats(token: str, login: str) -> dict:
    stars, after = 0, None
    while True:
        user = gql(token, REPOS_QUERY, {"login": login, "after": after})["user"]
        if user is None:
            raise RuntimeError(f"GitHub user {login!r} not found")
        repos = user["repositories"]
        stars += sum(node["stargazerCount"] for node in repos["nodes"])
        if not repos["pageInfo"]["hasNextPage"]:
            break
        after = repos["pageInfo"]["endCursor"]
    created = dt.datetime.fromisoformat(user["createdAt"].replace("Z", "+00:00"))
    return {
        "repos": repos["totalCount"],
        "stars": stars,
        "commits": count_commits(token, login, created),
        "followers": user["followers"]["totalCount"],
        "fetched_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def count_commits(token: str, login: str, created: dt.datetime) -> int:
    """Sum commit contributions per year (the API caps each window at one year)."""
    now = dt.datetime.now(dt.timezone.utc)
    windows, start = [], created
    while start < now:
        end = min(start + dt.timedelta(days=365), now)
        windows.append((start, end))
        start = end
    iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    fields = "\n".join(
        f'w{i}: contributionsCollection(from: "{iso(a)}", to: "{iso(b)}") '
        "{ totalCommitContributions }"
        for i, (a, b) in enumerate(windows))
    query = f"query($login: String!) {{ user(login: $login) {{ {fields} }} }}"
    user = gql(token, query, {"login": login})["user"]
    return sum(win["totalCommitContributions"] for win in user.values())


# --- card layout ------------------------------------------------------------
def fmt_num(value) -> str:
    return "–" if value is None else f"{value:,}"


def leader(key: str, value: str, width: int) -> list[tuple[str, str]]:
    """'Key: ........ value' padded with dots to exactly `width` characters."""
    dots = width - len(key) - 1 - 2 - len(value)
    return [("key", key), ("txt", ":"), ("dim", " " + "." * dots + " "), ("val", value)]


def leader_min(key: str, value: str) -> int:
    return len(key) + 1 + 2 + len(value) + 3  # at least three dots


def build_rows(cfg: dict, fields: list[tuple[str, str]], stats: dict, theme: dict):
    """Return (width_in_cols, rows). A row is a list of (css_class, text) spans,
    or the string 'palette' for the colour-swatch row."""
    stat_pairs = [("Repos", fmt_num(stats.get("repos"))), ("Stars", fmt_num(stats.get("stars"))),
                  ("Commits", fmt_num(stats.get("commits"))),
                  ("Followers", fmt_num(stats.get("followers")))]
    half = max(leader_min(k, v) for k, v in stat_pairs)
    header = f"{cfg['user']}@{cfg['host']}"
    width = max([MIN_COLS, len(header) + 4, 2 * half + 3]
                + [leader_min(k, v) for k, v in fields])
    left = (width - 3) // 2
    right = width - 3 - left

    rows = [[("key", cfg["user"]), ("txt", "@"), ("key", cfg["host"]),
             ("dim", " " + "─" * (width - len(header) - 1))]]
    rows += [leader(k, v, width) for k, v in fields]
    rows.append([])
    title = cfg.get("stats_title", "GitHub Stats")
    rows.append([("dim", "─ "), ("key", title), ("dim", " " + "─" * (width - len(title) - 3))])
    for (k1, v1), (k2, v2) in ((stat_pairs[0], stat_pairs[1]), (stat_pairs[2], stat_pairs[3])):
        rows.append(leader(k1, v1, left) + [("dim", " | ")] + leader(k2, v2, right))
    if cfg.get("show_palette", True) or cfg.get("show_updated", True):
        rows.append([])
        rows.append("palette")
    return width, rows


def svg_text(x: float, y: float, cols: int, cw: float, spans) -> str:
    inner = "".join(f'<tspan class="{c}">{html.escape(t, quote=False)}</tspan>' if c
                    else html.escape(t, quote=False) for c, t in spans if t)
    return (f'<text x="{x:g}" y="{y:g}" textLength="{cols * cw:g}" '
            f'lengthAdjust="spacing">{inner}</text>')


def art_segments(line: str):
    """Split an art line into (start_col, text) runs, dropping blank gaps, so no
    renderer ever has to preserve spaces."""
    for m in re.finditer(r"\S+(?: \S+)*", line):
        yield m.start(), m.group()


def render(mode: str, cfg: dict, fields, stats: dict, art: list[str], updated: str) -> str:
    t = THEMES[mode]
    width_cols, rows = build_rows(cfg, fields, stats, t)
    art_cols = max((len(l) for l in art), default=0)
    art_w, art_h = art_cols * ART_CW, len(art) * ART_LH
    info_w, info_h = width_cols * INFO_CW, len(rows) * INFO_LH
    content_h = max(art_h, info_h)
    W = round(PAD + art_w + GAP + info_w + PAD)
    if W > 1040 and mode == "dark":
        longest = max(fields, key=lambda kv: len(kv[0]) + len(kv[1]))
        print(f"::warning::card is {W}px wide, so GitHub will shrink the text. "
              f"Shorten the longest value in config.json ({longest[0]!r}) to keep it crisp.")
    top = BAR_H + PAD * 0.75
    H = round(top + content_h + PAD)
    art_x, info_x = PAD, PAD + art_w + GAP
    art_y = top + (content_h - art_h) / 2
    info_y = top + (content_h - info_h) / 2

    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
        f'viewBox="0 0 {W} {H}" role="img" aria-labelledby="t d">',
        f'<title id="t">{html.escape(cfg["user"])}@{html.escape(cfg["host"])} profile card</title>',
        f'<desc id="d">{html.escape(alt_text(cfg, fields, stats))}</desc>',
        "<style>",
        f"text{{font-family:{FONT};white-space:pre}}",
        f".art{{font-size:{ART_PX}px;fill:{t['art']}}}",
        f".info{{font-size:{INFO_PX}px;fill:{t['text']}}}",
        f".key{{fill:{t['key']};font-weight:bold}}.val{{fill:{t['val']}}}"
        f".dim{{fill:{t['dim']}}}.txt{{fill:{t['text']}}}",
        f".bar{{font-size:13px;fill:{t['dim']}}}",
        "</style>",
        f'<rect x="0.5" y="0.5" width="{W - 1}" height="{H - 1}" rx="12" '
        f'fill="{t["bg"]}" stroke="{t["border"]}"/>',
        f'<path d="M0.5 {BAR_H}V12.5A12 12 0 0 1 12.5 0.5H{W - 12.5}A12 12 0 0 1 {W - 0.5} 12.5'
        f'V{BAR_H}Z" fill="{t["bar"]}" stroke="{t["border"]}"/>',
    ]
    for i, color in enumerate(WINDOW_DOTS):
        out.append(f'<circle cx="{22 + i * 20}" cy="{BAR_H / 2:g}" r="6" fill="{color}"/>')
    out.append(f'<text class="bar" x="{W / 2:g}" y="{BAR_H / 2 + 4.5:g}" text-anchor="middle">'
               f'{html.escape(cfg["user"])}@{html.escape(cfg["host"])}: ~ $ neofetch</text>')

    out.append('<g class="art">')
    for r, line in enumerate(art):
        y = art_y + r * ART_LH + ART_LH * 0.78
        for col, seg in art_segments(line):
            out.append(svg_text(art_x + col * ART_CW, round(y, 2), len(seg), ART_CW, [(None, seg)]))
    out.append("</g>")

    out.append('<g class="info">')
    for r, row in enumerate(rows):
        y = info_y + r * INFO_LH + INFO_LH * 0.7
        if row == "palette":
            if cfg.get("show_palette", True):
                for i, color in enumerate(t["palette"]):
                    out.append(f'<rect x="{info_x + i * 3 * INFO_CW:g}" y="{y - 13:g}" '
                               f'width="{3 * INFO_CW - 3:g}" height="16" rx="2" fill="{color}"/>')
            if cfg.get("show_updated", True) and updated:
                note = f"updated {updated}"
                out.append(f'<text class="dim" x="{info_x + width_cols * INFO_CW:g}" y="{y:g}" '
                           f'text-anchor="end" font-size="12">{html.escape(note)}</text>')
            continue
        if row:
            cols = sum(len(text) for _, text in row)
            out.append(svg_text(info_x, y, cols, INFO_CW, row))
    out.append("</g>")
    out.append("</svg>")
    return "\n".join(out) + "\n"


# --- README -----------------------------------------------------------------
def alt_text(cfg: dict, fields, stats: dict) -> str:
    details = "; ".join(f"{k}: {v}" for k, v in fields)
    return (f"Neofetch-style terminal card for {cfg['user']}: an ASCII-art portrait "
            f"(head and shoulders) next to profile details. {details}. "
            f"GitHub stats: {fmt_num(stats.get('repos'))} public repos, "
            f"{fmt_num(stats.get('stars'))} stars, {fmt_num(stats.get('commits'))} commits, "
            f"{fmt_num(stats.get('followers'))} followers.")


def update_readme(cfg: dict, fields, stats: dict) -> None:
    path = ROOT / "README.md"
    if not path.exists():
        return
    alt = html.escape(alt_text(cfg, fields, stats), quote=True)
    block = ("<!-- card:start -->\n<picture>\n"
             '  <source media="(prefers-color-scheme: dark)" srcset="./dark_mode.svg">\n'
             '  <source media="(prefers-color-scheme: light)" srcset="./light_mode.svg">\n'
             f'  <img src="./light_mode.svg" alt="{alt}">\n'
             "</picture>\n<!-- card:end -->")
    text = path.read_text(encoding="utf-8")
    new = re.sub(r"<!-- card:start -->.*?<!-- card:end -->", lambda _: block, text, flags=re.S)
    if new != text:
        path.write_text(new, encoding="utf-8", newline="\n")


# --- main -------------------------------------------------------------------
def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--offline", action="store_true", help="skip the API, use stats.json")
    args = ap.parse_args()

    cfg = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    today = dt.datetime.now(dt.timezone.utc).date()
    up = uptime(parse_start(cfg["career_start"]), today)
    fields = [(str(k), str(v).replace("{uptime}", up)) for k, v in cfg["fields"]]

    cache = ROOT / "stats.json"
    stats = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else {}
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if args.offline or not token:
        print("offline: using cached stats" if args.offline else
              "::warning::no GITHUB_TOKEN set, using cached stats")
    else:
        try:
            stats = fetch_stats(token, cfg["username"])
            cache.write_text(json.dumps(stats, indent=2) + "\n", encoding="utf-8", newline="\n")
        except RuntimeError as err:
            print(f"::warning::could not refresh stats, keeping cached ones: {err}")

    updated = (stats.get("fetched_at") or "")[:10]
    for mode in ("dark", "light"):
        art = (ROOT / "ascii" / f"{mode}.txt").read_text(encoding="utf-8").rstrip("\n").split("\n")
        art = [line.rstrip() for line in art]
        svg = render(mode, cfg, fields, stats, art, updated)
        (ROOT / f"{mode}_mode.svg").write_text(svg, encoding="utf-8", newline="\n")
    update_readme(cfg, fields, stats)
    shown = {k: stats.get(k) for k in ("repos", "stars", "commits", "followers")}
    print(f"uptime: {up} | stats: {shown}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
