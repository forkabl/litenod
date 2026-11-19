// A narrow GitHub API proxy for litenod, run on a machine where `gh` is logged
// in as the approver and reached only through a Cloudflare Tunnel protected by
// Cloudflare Access. It forwards exactly the calls litenod makes and adds the
// approver's token on the way out, so the token never leaves this machine.
//
// Configuration (environment):
//   ACCESS_TEAM_URL   https://<team>.cloudflareaccess.com
//   ACCESS_AUD        the Access application's audience tag
//   ACCESS_CLIENT_ID  the Client ID of the one service token litenod uses
//   ALLOWED_REPOS     comma-separated owner/repo patterns, e.g. my-org/*,me/my-repo
//   PORT              default 8788, always bound to 127.0.0.1
//   GITHUB_API_URL    default https://api.github.com
//   GITHUB_TOKEN      optional; otherwise `gh auth token` is used

import { execFile } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { createServer } from "node:http";
import { promisify } from "node:util";

const run = promisify(execFile);

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`${name} is required`);
    process.exit(1);
  }
  return value;
}

const teamUrl = required("ACCESS_TEAM_URL").replace(/\/$/, "");
const audience = required("ACCESS_AUD");
const clientId = required("ACCESS_CLIENT_ID");
const repoPatterns = required("ALLOWED_REPOS")
  .split(",")
  .map((pattern) => pattern.trim().toLowerCase())
  .filter(Boolean);
const port = Number(process.env.PORT ?? 8788);
const upstream = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(
  /\/$/,
  "",
);

const NAME = "[A-Za-z0-9_.-]+";
const SHA = "[0-9a-f]{40}";
const ROUTES = [
  ["GET", /^\/user$/],
  ["GET", new RegExp(`^/repos/(${NAME})/(${NAME})/pulls/\\d+$`)],
  ["GET", new RegExp(`^/repos/(${NAME})/(${NAME})/pulls/\\d+/files$`)],
  ["GET", new RegExp(`^/repos/(${NAME})/(${NAME})/pulls/\\d+/reviews$`)],
  ["GET", new RegExp(`^/repos/(${NAME})/(${NAME})/commits/${SHA}/check-runs$`)],
  ["GET", new RegExp(`^/repos/(${NAME})/(${NAME})/commits/${SHA}/status$`)],
  ["POST", new RegExp(`^/repos/(${NAME})/(${NAME})/pulls/\\d+/reviews$`)],
];
const QUERY_KEYS = new Set(["per_page", "page"]);
const MAX_BODY = 128 * 1024;

const repoAllowed = (owner, repo) => {
  const name = `${owner}/${repo}`.toLowerCase();
  return repoPatterns.some((pattern) =>
    pattern.endsWith("/*")
      ? name.startsWith(pattern.slice(0, -1))
      : name === pattern,
  );
};

// Access signing keys rotate; refetch when a token names an unknown key.
let keys = new Map();
let keysFetchedAt = 0;
async function signingKey(kid) {
  if (!keys.has(kid) && Date.now() - keysFetchedAt > 30_000) {
    const response = await fetch(`${teamUrl}/cdn-cgi/access/certs`);
    if (!response.ok) throw new Error(`certs: HTTP ${response.status}`);
    const { keys: jwks } = await response.json();
    keys = new Map(
      jwks.map((jwk) => [jwk.kid, createPublicKey({ key: jwk, format: "jwk" })]),
    );
    keysFetchedAt = Date.now();
  }
  return keys.get(kid);
}

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString());

/** True for a valid Access token issued to litenod's service token for this application. */
async function authorized(token) {
  const parts = token?.split(".") ?? [];
  if (parts.length !== 3) return false;
  try {
    const header = decode(parts[0]);
    const claims = decode(parts[1]);
    if (header.alg !== "RS256") return false;
    const key = await signingKey(header.kid);
    if (
      !key ||
      !verify(
        "RSA-SHA256",
        Buffer.from(`${parts[0]}.${parts[1]}`),
        key,
        Buffer.from(parts[2], "base64url"),
      )
    ) {
      return false;
    }
    const now = Date.now() / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return (
      claims.iss === teamUrl &&
      audiences.includes(audience) &&
      typeof claims.exp === "number" &&
      claims.exp > now - 30 &&
      (claims.nbf === undefined || claims.nbf < now + 30) &&
      claims.type === "app" &&
      (claims.sub === undefined || claims.sub === "") &&
      claims.common_name === clientId
    );
  } catch {
    return false;
  }
}

let cachedToken = null;
let tokenFetchedAt = 0;
async function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  if (!cachedToken || Date.now() - tokenFetchedAt > 5 * 60_000) {
    cachedToken = (await run("gh", ["auth", "token"])).stdout.trim();
    tokenFetchedAt = Date.now();
  }
  return cachedToken;
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

/** The review to post, rebuilt from only the fields an approval needs, or null. */
function approval(text) {
  try {
    const input = JSON.parse(text);
    if (
      input.event !== "APPROVE" ||
      typeof input.commit_id !== "string" ||
      !new RegExp(`^${SHA}$`).test(input.commit_id) ||
      typeof input.body !== "string"
    ) {
      return null;
    }
    return { event: "APPROVE", commit_id: input.commit_id, body: input.body };
  } catch {
    return null;
  }
}

async function handle(req, res) {
  const send = (status, message) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message }));
    return status;
  };
  const url = new URL(req.url ?? "/", "http://proxy");
  if (!(await authorized(req.headers["cf-access-jwt-assertion"]))) {
    return send(401, "A valid Cloudflare Access service token is required");
  }
  const route = ROUTES.find(
    ([method, pattern]) => method === req.method && pattern.test(url.pathname),
  );
  if (!route) return send(403, "Not a call litenod makes");
  if ([...url.searchParams.keys()].some((key) => !QUERY_KEYS.has(key))) {
    return send(403, "Unexpected query parameter");
  }
  const match = route[1].exec(url.pathname);
  if (match?.[1] && !repoAllowed(match[1], match[2])) {
    return send(403, "Repository not allowed by the litenod proxy");
  }
  let body;
  if (req.method === "POST") {
    const text = await readBody(req);
    const review = text === null ? null : approval(text);
    if (!review) return send(403, "Only approving reviews pinned to a commit");
    body = JSON.stringify(review);
  }
  const forward = async () =>
    fetch(`${upstream}${url.pathname}${url.search}`, {
      method: req.method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${await githubToken()}`,
        "User-Agent": "litenod-proxy",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body }),
    });
  let response = await forward();
  // GitHub sometimes answers 503 to the first read of a pull request it has
  // not served for a while. Reads are safe to retry.
  for (const delay of [1000, 2000]) {
    if (req.method !== "GET" || response.status < 500) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    response = await forward();
  }
  res.writeHead(response.status, {
    "Content-Type": response.headers.get("content-type") ?? "application/json",
  });
  res.end(Buffer.from(await response.arrayBuffer()));
  return response.status;
}

createServer(async (req, res) => {
  const started = Date.now();
  let status = 500;
  try {
    status = await handle(req, res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "litenod proxy failed" }));
    }
    status = 502;
  }
  const path = new URL(req.url ?? "/", "http://proxy").pathname;
  console.log(
    `${new Date().toISOString()} ${req.method} ${path} ${status} ${Date.now() - started}ms`,
  );
}).listen(port, "127.0.0.1", () => {
  console.log(`litenod proxy on 127.0.0.1:${port} for ${repoPatterns.join(", ")}`);
});
