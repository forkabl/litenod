// Runs the GitHub proxy (proxy/server.mjs) against the fake GitHub, with
// Access tokens signed by a local key standing in for Cloudflare Access.

import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { assert } from "../lib.mjs";

const server = fileURLToPath(
  new URL("../../../proxy/server.mjs", import.meta.url),
);

function keyPair(kid) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  return {
    kid,
    privateKey,
    jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256" },
  };
}

function jwt(key, claims) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", kid: key.kid, typ: "JWT" })}.${part(claims)}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), key.privateKey).toString("base64url")}`;
}

async function listen(handler) {
  const http = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((resolve) => http.once("listening", resolve));
  return http;
}

export const checks = [
  {
    name: "proxy: forwards only litenod's calls for allowed repos, with a valid Access service token",
    async run(ctx) {
      const access = keyPair("access-key");
      const stranger = keyPair("stranger-key");
      const certs = await listen((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [access.jwk] }));
      });
      const team = `http://127.0.0.1:${certs.address().port}`;
      const port = (await listen(() => {})).address().port;
      const child = spawn(process.execPath, [server], {
        env: {
          PATH: process.env.PATH,
          ACCESS_TEAM_URL: team,
          ACCESS_AUD: "litenod-aud",
          ACCESS_CLIENT_ID: "client.access",
          ALLOWED_REPOS: "forkabl-e2e/*",
          GITHUB_API_URL: ctx.github.url,
          GITHUB_TOKEN: ctx.github.token,
          PORT: String(port + 1),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let log = "";
      child.stdout.on("data", (data) => {
        log += data;
      });
      child.stderr.on("data", (data) => {
        log += data;
      });
      try {
        const base = `http://127.0.0.1:${port + 1}`;
        for (let i = 0; i < 40 && !log.includes("litenod proxy on"); i++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        assert.match(log, /litenod proxy on/, log);

        const now = Math.floor(Date.now() / 1000);
        const claims = {
          type: "app",
          aud: ["litenod-aud"],
          iss: team,
          iat: now,
          exp: now + 60,
          common_name: "client.access",
        };
        const valid = jwt(access, claims);
        const call = (path, { token = valid, method = "GET", body } = {}) =>
          fetch(`${base}${path}`, {
            method,
            headers: token ? { "Cf-Access-Jwt-Assertion": token } : {},
            ...(body ? { body: JSON.stringify(body) } : {}),
          });

        const pr = ctx.github.addPull("someone");
        const pull = `/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
        assert.equal(
          (await call(pull)).status,
          200,
          "the approver's token is added for a service token with no subject",
        );
        assert.equal(
          (await call(pull, { token: jwt(access, { ...claims, sub: "" }) }))
            .status,
          200,
          "a service token with an empty subject still works",
        );
        assert.equal(
          (await call(`${pull}/reviews?per_page=100&page=1`)).status,
          200,
        );

        for (const [why, token] of [
          ["no token", null],
          ["another key", jwt(stranger, claims)],
          ["another app", jwt(access, { ...claims, aud: ["other-aud"] })],
          ["expired", jwt(access, { ...claims, exp: now - 120 })],
          [
            "a person, not a service token",
            jwt(access, { ...claims, sub: "user-id", email: "a@b.c" }),
          ],
          [
            "another service token",
            jwt(access, { ...claims, common_name: "other.access" }),
          ],
        ]) {
          assert.equal((await call(pull, { token })).status, 401, why);
        }

        for (const [why, path, method] of [
          ["other repository", "/repos/other/repo/pulls/1", "GET"],
          [
            "other endpoint",
            `/repos/${pr.owner}/${pr.repo}/contents/README.md`,
            "GET",
          ],
          ["other method", pull, "PATCH"],
          ["unexpected query", `${pull}/reviews?per_page=1&state=open`, "GET"],
        ]) {
          assert.equal((await call(path, { method })).status, 403, why);
        }
        const review = { commit_id: pr.pull.sha, body: "ok" };
        assert.equal(
          (
            await call(`${pull}/reviews`, {
              method: "POST",
              body: { ...review, event: "REQUEST_CHANGES" },
            })
          ).status,
          403,
          "only approvals",
        );
        const approved = await call(`${pull}/reviews`, {
          method: "POST",
          body: {
            ...review,
            event: "APPROVE",
            comments: [{ path: "x", body: "y" }],
          },
        });
        assert.equal(approved.status, 200);
        assert.deepEqual(Object.keys(pr.reviews()[0].posted).sort(), [
          "body",
          "commit_id",
          "event",
        ]);
      } finally {
        child.kill();
        certs.close();
      }
    },
  },
];
