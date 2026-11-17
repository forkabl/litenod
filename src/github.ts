import { LitenodError, type PullRef } from "./contracts";

export interface Pull {
  title: string;
  author: string;
  state: string; // open | closed
  merged: boolean;
  draft: boolean;
  head_sha: string;
  changed_lines: number;
}

export interface CiStatus {
  name: string;
  state: "passed" | "pending" | "failed";
  result: string; // GitHub's conclusion, status or state
}

export interface Review {
  author: string;
  state: string;
  commit_id: string;
  url: string;
}

const PAGE = 100;
const MAX_PAGES = 30;
const PASSED = new Set(["success", "neutral", "skipped"]);

/** Reject ambiguous credentials before they can be sent to the wrong service. */
export function githubConfigurationError(env: Env): string | null {
  const proxy = Boolean(env.CF_ACCESS_CLIENT_ID || env.CF_ACCESS_CLIENT_SECRET);
  if (proxy && (!env.CF_ACCESS_CLIENT_ID || !env.CF_ACCESS_CLIENT_SECRET))
    return "The proxy credentials are incomplete. Check the Cloudflare Access service token settings.";
  if (proxy && env.GITHUB_TOKEN)
    return "Choose either a GitHub token or proxy credentials, not both.";
  if (!proxy && !env.GITHUB_TOKEN)
    return "No GitHub credentials are configured.";
  let url: URL;
  try {
    url = new URL(env.GITHUB_API_URL || "https://api.github.com");
  } catch {
    return "The configured GitHub endpoint URL is invalid.";
  }
  if (
    proxy &&
    (!env.GITHUB_API_URL ||
      url.hostname.replace(/\.$/, "") === "api.github.com")
  )
    return "A separate proxy URL is required when using Cloudflare Access credentials.";
  const local =
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local)
    return "The GitHub endpoint must use HTTPS, except for local development.";
  return null;
}

/** Headers shared by real GitHub operations and the read-only connection check. */
export function githubHeaders(env: Env): Record<string, string> {
  const error = githubConfigurationError(env);
  if (error) throw new LitenodError("UPSTREAM", error);
  const { GITHUB_TOKEN, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET } = env;
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": "litenod",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
    ...(CF_ACCESS_CLIENT_ID && CF_ACCESS_CLIENT_SECRET
      ? {
          "CF-Access-Client-Id": CF_ACCESS_CLIENT_ID,
          "CF-Access-Client-Secret": CF_ACCESS_CLIENT_SECRET,
        }
      : {}),
  };
}

/** The approver's GitHub account, through their token. Methods throw LitenodError. */
export class GitHub {
  constructor(private readonly env: Env) {}

  private async call<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; data: T }> {
    const headers = githubHeaders(this.env);
    let response: Response;
    try {
      response = await fetch(
        `${(this.env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "")}${path}`,
        {
          method,
          headers: {
            ...headers,
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
    } catch {
      throw new LitenodError("UPSTREAM", "Could not reach GitHub");
    }
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text === "" ? null : JSON.parse(text);
    } catch {}
    if (response.status === 404) return { status: 404, data: data as T };
    if (!response.ok) {
      const message =
        typeof data === "object" && data !== null && "message" in data
          ? String(data.message)
          : response.statusText;
      throw new LitenodError(
        "UPSTREAM",
        `GitHub returned ${response.status}: ${message}`,
      );
    }
    return { status: response.status, data: data as T };
  }

  private async get<T>(path: string): Promise<T> {
    const { status, data } = await this.call<T>("GET", path);
    if (status === 404) {
      throw new LitenodError(
        "NOT_FOUND",
        "Pull request not found, or the approver's token cannot see it",
      );
    }
    return data;
  }

  private async pages<T, R>(
    path: string,
    items: (page: R) => T[],
  ): Promise<T[]> {
    const all: T[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = items(
        await this.get<R>(`${path}${join}per_page=${PAGE}&page=${page}`),
      );
      all.push(...batch);
      if (batch.length < PAGE) return all;
    }
    throw new LitenodError("UPSTREAM", "GitHub returned too many pages");
  }

  private repo(ref: PullRef): string {
    return `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  }

  async viewer(): Promise<string> {
    return (await this.get<{ login: string }>("/user")).login;
  }

  async pull(ref: PullRef): Promise<Pull> {
    const data = await this.get<{
      title: string;
      user: { login: string };
      state: string;
      merged: boolean;
      draft: boolean;
      head: { sha: string };
      additions: number;
      deletions: number;
    }>(`${this.repo(ref)}/pulls/${ref.number}`);
    return {
      title: data.title,
      author: data.user.login,
      state: data.state,
      merged: data.merged,
      draft: data.draft,
      head_sha: data.head.sha,
      changed_lines: data.additions + data.deletions,
    };
  }

  async files(ref: PullRef): Promise<string[]> {
    return this.pages<string, { filename: string }[]>(
      `${this.repo(ref)}/pulls/${ref.number}/files`,
      (page) => page.map((file) => file.filename),
    );
  }

  /** Check runs (latest per name) and commit statuses (latest per context). */
  async ci(ref: PullRef, sha: string): Promise<CiStatus[]> {
    const [runs, statuses] = await Promise.all([
      this.pages<
        CiStatus,
        {
          check_runs: {
            name: string;
            status: string;
            conclusion: string | null;
          }[];
        }
      >(`${this.repo(ref)}/commits/${sha}/check-runs`, (page) =>
        page.check_runs.map((run) => ({
          name: run.name,
          result: run.conclusion ?? run.status,
          state:
            run.status !== "completed"
              ? "pending"
              : PASSED.has(run.conclusion ?? "")
                ? "passed"
                : "failed",
        })),
      ),
      this.pages<CiStatus, { statuses: { context: string; state: string }[] }>(
        `${this.repo(ref)}/commits/${sha}/status`,
        (page) =>
          page.statuses.map((status) => ({
            name: status.context,
            result: status.state,
            state:
              status.state === "success"
                ? "passed"
                : status.state === "pending"
                  ? "pending"
                  : "failed",
          })),
      ),
    ]);
    return [...runs, ...statuses];
  }

  async reviews(ref: PullRef): Promise<Review[]> {
    return this.pages<
      Review,
      {
        user: { login: string } | null;
        state: string;
        commit_id: string;
        html_url: string;
      }[]
    >(`${this.repo(ref)}/pulls/${ref.number}/reviews`, (page) =>
      page.map((review) => ({
        author: review.user?.login ?? "",
        state: review.state,
        commit_id: review.commit_id,
        url: review.html_url,
      })),
    );
  }

  /** Approves exactly the given commit and returns the review's URL. */
  async approve(ref: PullRef, sha: string, body: string): Promise<string> {
    const { status, data } = await this.call<{ html_url: string }>(
      "POST",
      `${this.repo(ref)}/pulls/${ref.number}/reviews`,
      { commit_id: sha, event: "APPROVE", body },
    );
    if (status === 404)
      throw new LitenodError("UPSTREAM", "GitHub returned 404: Not Found");
    return data.html_url;
  }
}
