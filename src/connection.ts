import { githubConfigurationError, githubHeaders } from "./github";

export interface ConnectionCheck {
  state: "connected" | "failed";
  login: string | null;
  detail: string;
  checked_at: string;
  duration_ms: number;
}

/** Read only the small account response, never an unbounded upstream error page. */
async function accountLogin(response: Response): Promise<string | null> {
  const length = Number(response.headers.get("Content-Length"));
  if (length > 32 * 1024) return null;
  if (!response.headers.get("Content-Type")?.includes("application/json"))
    return null;
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 32 * 1024) return null;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof data !== "object" || data === null || !("login" in data))
      return null;
    return typeof data.login === "string" &&
      /^[a-z\d][a-z\d-]{0,38}$/i.test(data.login)
      ? data.login
      : null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One read through the exact configured GitHub path. Never posts a review. */
export async function checkConnection(env: Env): Promise<ConnectionCheck> {
  const started = Date.now();
  const result = (
    detail: string,
    login: string | null = null,
  ): ConnectionCheck => ({
    state: login === null ? "failed" : "connected",
    login,
    detail,
    checked_at: new Date().toISOString(),
    duration_ms: Math.max(0, Date.now() - started),
  });
  const proxy = Boolean(env.CF_ACCESS_CLIENT_ID || env.CF_ACCESS_CLIENT_SECRET);
  const configurationError = githubConfigurationError(env);
  if (configurationError) return result(configurationError);

  const signal = AbortSignal.timeout(5000);
  let response: Response | undefined;
  try {
    response = await fetch(
      `${(env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "")}/user`,
      {
        headers: githubHeaders(env),
        // Access login redirects are failures, and must never receive forwarded credentials.
        redirect: "manual",
        signal,
      },
    );
    const status = response.status;
    if (status >= 300 && status < 400)
      return result(
        proxy
          ? "The connection redirected to another page. Check the Cloudflare Access service token and policy."
          : "The GitHub endpoint redirected to another page. Check its configured URL.",
      );
    if (status === 401)
      return result(
        proxy
          ? "Authentication was rejected (HTTP 401). Check the GitHub and proxy credentials."
          : "Authentication was rejected (HTTP 401). Check the GitHub token.",
      );
    if (status === 403)
      return result(
        "The request was denied (HTTP 403). Check access rules, GitHub permissions, and rate limits.",
      );
    if (status === 429)
      return result(
        "The connection is being rate limited (HTTP 429). Try again later.",
      );
    if (!response.ok)
      return result(
        `The connection returned HTTP ${status}. ${proxy ? "The tunnel, proxy, or GitHub may be unavailable." : "GitHub may be unavailable."}`,
      );
    const login = await accountLogin(response);
    return login === null
      ? result(
          "The connection returned an unexpected response instead of a GitHub account.",
        )
      : result(`Connected as @${login}.`, login);
  } catch {
    return result(
      signal.aborted
        ? `The connection timed out after 5 seconds. ${proxy ? "Try again or check the tunnel, proxy, and network." : "Try again or check the GitHub endpoint and network."}`
        : `Could not reach the configured GitHub connection. ${proxy ? "Check the endpoint, tunnel, proxy, and network." : "Check the GitHub endpoint and network."}`,
    );
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}
