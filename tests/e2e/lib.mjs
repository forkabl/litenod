// Helpers shared by every E2E check file. Checks only talk to the Worker over
// HTTP, exactly as a real client would, and arrange GitHub state on the fake.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export { assert };

export const unique = (prefix) => `${prefix}-${randomBytes(4).toString("hex")}`;

// The optional limits are on in the E2E Worker, so their checks are covered too.
export const LIMITS = {
  maxChangedLines: 500,
  blockedPath: ".github/workflows/",
};

/** Answers that pass validation for the given pull request. */
export const answers = (pr, overrides = {}) => ({
  pr: pr.url,
  head_sha: pr.pull.sha,
  pr_number: pr.number,
  what: "Renames the retry helper and updates its two call sites.",
  why_safe:
    "Pure rename with no behaviour change; types catch any missed call site.",
  testing: "Ran the full unit and end-to-end suites locally, all green.",
  confidence: 4,
  ...overrides,
});

/** Builds the context passed to every check. */
export function context({ url, adminSecret, github }) {
  const base = url.replace(/\/$/, "");

  async function request(
    path,
    { method = "GET", token, headers = {}, body, json } = {},
  ) {
    const init = { method, headers: { ...headers }, redirect: "manual" };
    if (token) init.headers.Authorization = `Bearer ${token}`;
    if (json !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(json);
    } else if (body !== undefined) {
      init.body = body;
    }
    return fetch(`${base}${path}`, init);
  }

  const admin = (path, options = {}) =>
    request(path, { ...options, token: adminSecret });

  return {
    url: base,
    adminSecret,
    github,
    request,
    admin,

    /** Creates a link for a fresh GitHub login. Returns { id, key, link, login }. */
    async createPerson(login = unique("dev")) {
      const response = await admin("/v1/admin/people", {
        method: "POST",
        json: { label: `Person ${login}`, github_login: login },
      });
      assert.equal(
        response.status,
        201,
        `create person: ${await response.clone().text()}`,
      );
      const body = await response.json();
      return { id: body.person.id, key: body.key, link: body.link, login };
    },

    checks: (key, pr) =>
      request("/v1/checks", { method: "POST", token: key, json: { pr } }),
    approve: (key, json) =>
      request("/v1/approvals", { method: "POST", token: key, json }),

    /** Asserts an RFC 9457 problem response with the given status and code. */
    async expectProblem(response, status, code) {
      const text = await response.text();
      assert.equal(
        response.status,
        status,
        `expected ${status} ${code}, got ${response.status}: ${text}`,
      );
      assert.match(
        response.headers.get("content-type") ?? "",
        /application\/problem\+json/,
      );
      const body = JSON.parse(text);
      assert.equal(body.code, code);
      return body;
    },
  };
}
