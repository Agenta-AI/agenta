// GitHub numbers for the Agenta repository, read once per build.
//
// The fetch has a short timeout and every failure (network, rate limit, bad data)
// falls back to fixed values, so the build never fails or hangs because of GitHub.

const REPO = "Agenta-AI/agenta";
const TIMEOUT_MS = 4000;

/** Shown when GitHub does not answer. */
export const GITHUB_FALLBACK = { stars: "5k", contributors: "140+" };

export interface GitHubStats {
  /** GitHub's short style: "980", "5k", "5.1k". */
  stars: string;
  /** Rounded down to ten, with a plus: "140+". */
  contributors: string;
}

/** 4963 -> "5k", 5140 -> "5.1k", 980 -> "980". */
export function formatStars(count: number): string {
  if (count < 1000) return String(count);
  const thousands = Math.round(count / 100) / 10;
  return `${String(thousands).replace(/\.0$/, "")}k`;
}

/** 146 -> "140+". */
export function formatContributors(count: number): string {
  return `${Math.floor(count / 10) * 10}+`;
}

const get = (path: string) =>
  fetch(`https://api.github.com/repos/${REPO}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "agenta-website-build",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

async function readStars(): Promise<string> {
  try {
    const res = await get("");
    if (!res.ok) return GITHUB_FALLBACK.stars;
    const count = (await res.json())?.stargazers_count;
    return typeof count === "number" && count > 0
      ? formatStars(count)
      : GITHUB_FALLBACK.stars;
  } catch {
    return GITHUB_FALLBACK.stars;
  }
}

// One contributor per page: the page number of the "last" link is the count.
async function readContributors(): Promise<string> {
  try {
    const res = await get("/contributors?per_page=1");
    if (!res.ok) return GITHUB_FALLBACK.contributors;
    const last = /[?&]page=(\d+)>;\s*rel="last"/.exec(
      res.headers.get("link") ?? "",
    );
    const count = last ? Number(last[1]) : 0;
    return count >= 10
      ? formatContributors(count)
      : GITHUB_FALLBACK.contributors;
  } catch {
    return GITHUB_FALLBACK.contributors;
  }
}

let cached: Promise<GitHubStats> | undefined;

/** Stars and contributors of the repository. Never rejects. */
export function getGitHubStats(): Promise<GitHubStats> {
  cached ??= Promise.all([readStars(), readContributors()]).then(
    ([stars, contributors]) => ({
      stars,
      contributors,
    }),
  );
  return cached;
}
