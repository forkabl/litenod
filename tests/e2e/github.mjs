// A local stand-in for the parts of the GitHub REST API litenod uses. The
// Worker reaches it through GITHUB_API_URL; checks arrange pull requests, CI
// and reviews on it directly and inspect the reviews litenod posted.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

export const VIEWER = "arham-e2e";

const sha = () => randomBytes(20).toString("hex");

export async function startGitHub() {
  const token = randomBytes(24).toString("base64url");
  const access = {
    clientId: randomBytes(12).toString("hex"),
    clientSecret: randomBytes(24).toString("hex"),
  };
  const calls = [];
  let userResponse = null;
  let userGate = null;
  let releaseUser = null;
  const pulls = new Map(); // "owner/repo#n" -> pull
  const ci = new Map(); // sha -> { runs, statuses }
  const reviews = new Map(); // "owner/repo#n" -> review[]
  let reviewId = 0;
  let repos = 0;

  const server = createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (
      req.headers.authorization !== `Bearer ${token}` &&
      !(
        req.headers["cf-access-client-id"] === access.clientId &&
        req.headers["cf-access-client-secret"] === access.clientSecret
      )
    )
      return send(401, { message: "Bad credentials" });
    const url = new URL(req.url, "http://github.test");
    calls.push({ method: req.method, path: url.pathname });
    const page = Number(url.searchParams.get("page") ?? "1");
    const paged = (items) => (page === 1 ? items : []);
    let body = "";
    for await (const chunk of req) body += chunk;

    if (req.method === "GET" && url.pathname === "/user") {
      if (userGate) await userGate;
      if (userResponse) {
        if (userResponse.disconnect) return res.destroy();
        if (userResponse.hang === "headers") return;
        res.writeHead(userResponse.status ?? 200, {
          "Content-Type": "application/json",
          ...userResponse.headers,
        });
        if (userResponse.hang === "body") {
          res.write('{"login":');
          return;
        }
        return res.end(userResponse.body ?? JSON.stringify({ login: VIEWER }));
      }
      return send(200, { login: VIEWER });
    }
    let match = url.pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)(\/files|\/reviews)?$/,
    );
    if (match) {
      const name = `${match[1]}/${match[2]}#${match[3]}`;
      const pull = pulls.get(name);
      if (!pull) return send(404, { message: "Not Found" });
      if (req.method === "GET" && !match[4]) {
        return send(200, {
          title: pull.title,
          user: { login: pull.author },
          state: pull.state,
          merged: pull.merged,
          draft: pull.draft,
          head: { sha: pull.sha },
          additions: pull.additions,
          deletions: pull.deletions,
        });
      }
      if (req.method === "GET" && match[4] === "/files")
        return send(200, paged(pull.files.map((filename) => ({ filename }))));
      if (req.method === "GET" && match[4] === "/reviews")
        return send(200, paged(reviews.get(name) ?? []));
      if (req.method === "POST" && match[4] === "/reviews") {
        const input = JSON.parse(body);
        const id = ++reviewId;
        const review = {
          id,
          user: { login: VIEWER },
          state: input.event === "APPROVE" ? "APPROVED" : "COMMENTED",
          commit_id: input.commit_id,
          body: input.body,
          html_url: `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}#pullrequestreview-${id}`,
          posted: input,
        };
        reviews.set(name, [...(reviews.get(name) ?? []), review]);
        return send(200, review);
      }
    }
    match = url.pathname.match(
      /^\/repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/(check-runs|status)$/,
    );
    if (req.method === "GET" && match) {
      const state = ci.get(match[1]) ?? { runs: [], statuses: [] };
      return match[2] === "check-runs"
        ? send(200, {
            total_count: state.runs.length,
            check_runs: paged(state.runs),
          })
        : send(200, { statuses: paged(state.statuses) });
    }
    send(404, { message: "Not Found" });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    access,
    calls,
    setUserResponse(value) {
      userResponse = value;
    },
    holdUser() {
      userGate = new Promise((resolve) => {
        releaseUser = resolve;
      });
    },
    releaseUser() {
      releaseUser?.();
      userGate = null;
      releaseUser = null;
    },

    /** Adds an open pull request with green CI in a fresh repository. */
    addPull(author, overrides = {}) {
      const owner = "forkabl-e2e";
      const repo = `repo-${++repos}`;
      const number = 1 + (repos % 7) * 11;
      const pull = {
        title: `Change ${repos}`,
        author,
        state: "open",
        merged: false,
        draft: false,
        sha: sha(),
        additions: 12,
        deletions: 3,
        files: ["src/index.ts"],
        ...overrides,
      };
      const name = `${owner}/${repo}#${number}`;
      pulls.set(name, pull);
      ci.set(pull.sha, {
        runs: [{ name: "test", status: "completed", conclusion: "success" }],
        statuses: [{ context: "deploy/preview", state: "success" }],
      });
      return {
        owner,
        repo,
        number,
        name,
        url: `https://github.com/${owner}/${repo}/pull/${number}`,
        pull,
        setCi: (state) =>
          ci.set(pull.sha, { runs: [], statuses: [], ...state }),
        /** Moves the head to a new commit with the same CI results. */
        push() {
          const results = ci.get(pull.sha);
          pull.sha = sha();
          ci.set(pull.sha, results);
          return pull.sha;
        },
        reviews: () => reviews.get(name) ?? [],
        addReview: (review) =>
          reviews.set(name, [
            ...(reviews.get(name) ?? []),
            {
              id: ++reviewId,
              html_url: `https://github.com/${owner}/${repo}/pull/${number}#pullrequestreview-${reviewId}`,
              ...review,
            },
          ]),
      };
    },

    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
