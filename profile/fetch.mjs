// Fetch public GitHub numbers for the profile cards and save them to
// profile/data/github.json. Uses GITHUB_TOKEN (the Action's built-in token is
// enough). With no token it prints a message and exits cleanly, and render.mjs
// falls back to labelled sample data.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "data", "github.json");
const API = "https://api.github.com/graphql";

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) {
  console.log("No GITHUB_TOKEN set, skipping fetch. The cards will use sample data.");
  process.exit(0);
}
const config = JSON.parse(await readFile(join(HERE, "config.json"), "utf8"));
const login = config.username;

async function gql(query, variables) {
  let last;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: {
          Authorization: `bearer ${token}`,
          "Content-Type": "application/json",
          "User-Agent": "profile-cards",
        },
        body: JSON.stringify({ query, variables }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.data && !body.errors) return body.data;
      last = `HTTP ${res.status}: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`;
      if (res.status === 401 || res.status === 404) break;
    } catch (err) {
      last = String(err);
    }
    await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
  }
  throw new Error(`GitHub API request failed: ${last}`);
}

const MAIN = `
query($login: String!, $after: String) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        isFork
        stargazerCount
        languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name } }
        }
      }
    }
  }
}`;

let after = null;
let user;
const repos = [];
do {
  const data = await gql(MAIN, { login, after });
  if (!data.user) throw new Error(`GitHub user ${login} not found`);
  user ??= data.user;
  repos.push(...data.user.repositories.nodes);
  const page = data.user.repositories.pageInfo;
  after = page.hasNextPage ? page.endCursor : null;
} while (after);

// Commits: the API caps each contributions window at one year, so add them up
// year by year since the account was created.
const windows = [];
for (let start = new Date(user.createdAt); start < new Date(); ) {
  const end = new Date(Math.min(start.getTime() + 365 * 864e5, Date.now()));
  windows.push([start.toISOString(), end.toISOString()]);
  start = end;
}
const fields = windows
  .map(([from, to], i) => `w${i}: contributionsCollection(from: "${from}", to: "${to}") { totalCommitContributions }`)
  .join("\n");
const yearly = await gql(`query($login: String!) { user(login: $login) { ${fields} } }`, { login });
const commits = Object.values(yearly.user).reduce((sum, w) => sum + w.totalCommitContributions, 0);

const languages = {};
for (const repo of repos) {
  if (repo.isFork) continue;
  for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
}

const calendar = user.contributionsCollection.contributionCalendar;
const result = {
  fetchedAt: new Date().toISOString(),
  stats: {
    commits,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: user.repositories.totalCount,
    followers: user.followers.totalCount,
  },
  languages,
  calendar: {
    total: calendar.totalContributions,
    days: calendar.weeks.flatMap((w) => w.contributionDays.map((d) => [d.date, d.contributionCount])),
  },
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(result, null, 2) + "\n");
console.log(`Saved ${OUT}:`, result.stats, `${result.calendar.days.length} days`);
