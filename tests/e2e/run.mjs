// E2E runner. Starts a fake GitHub and an isolated `wrangler dev` with fresh
// storage that talks to it.
//
//   npm run e2e                     all checks against a local Worker
//   npm run e2e -- --only http      only checks whose name starts with "http"

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startGitHub } from "./github.mjs";
import { context, LIMITS } from "./lib.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const only = process.argv.includes("--only")
  ? process.argv[process.argv.indexOf("--only") + 1]
  : null;

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startLocal(github) {
  const dir = await mkdtemp(join(tmpdir(), "litenod-e2e-"));
  const adminSecret = randomBytes(24).toString("base64url");
  const envFile = join(dir, ".dev.vars");
  const configuration = process.env.E2E_CONNECTION_CONFIG;
  const proxy = process.env.E2E_PROXY === "1" || Boolean(configuration);
  await writeFile(
    envFile,
    [
      `ADMIN_SECRET=${adminSecret}`,
      ...(proxy
        ? [
            `CF_ACCESS_CLIENT_ID=${github.access.clientId}`,
            ...(configuration === "partial-proxy"
              ? []
              : [`CF_ACCESS_CLIENT_SECRET=${github.access.clientSecret}`]),
            ...(configuration === "mixed-credentials"
              ? [`GITHUB_TOKEN=${github.token}`]
              : []),
          ]
        : [`GITHUB_TOKEN=${github.token}`]),
      ...(configuration === "missing-proxy-url"
        ? []
        : [
            `GITHUB_API_URL=${configuration === "http-endpoint" ? "http://github.invalid" : github.url}`,
          ]),
      "APPROVER_NAME=Arham",
      `MAX_CHANGED_LINES=${LIMITS.maxChangedLines}`,
      `BLOCKED_PATHS=${LIMITS.blockedPath}`,
      "",
    ].join("\n"),
  );
  const port = await freePort();
  const child = spawn(
    "npx",
    [
      "wrangler",
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      join(dir, "state"),
      "--env-file",
      envFile,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      // Shell variables would override the isolated Worker's .dev.vars.
      env: {
        ...process.env,
        ADMIN_SECRET: undefined,
        GITHUB_TOKEN: undefined,
        CF_ACCESS_CLIENT_ID: undefined,
        CF_ACCESS_CLIENT_SECRET: undefined,
        GITHUB_API_URL: undefined,
        APPROVER_NAME: undefined,
        MAX_CHANGED_LINES: undefined,
        BLOCKED_PATHS: undefined,
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );
  let log = "";
  child.stdout.on("data", (chunk) => {
    log += chunk;
  });
  child.stderr.on("data", (chunk) => {
    log += chunk;
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`wrangler dev exited:\n${log}`);
    try {
      if ((await fetch(`${url}/healthz`)).ok) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (Date.now() >= deadline)
    throw new Error(`wrangler dev did not start:\n${log}`);
  return {
    url,
    adminSecret,
    log: () => log,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGTERM");
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const github = await startGitHub();
const target = await startLocal(github);
const ctx = context({ ...target, github });
const dir = join(root, "tests/e2e/checks");
const files = (await readdir(dir))
  .filter((file) => file.endsWith(".mjs"))
  .sort();
let failed = 0;
let ran = 0;
try {
  for (const file of files) {
    const { checks } = await import(pathToFileURL(join(dir, file)).href);
    for (const check of checks) {
      if (only && !check.name.startsWith(only)) continue;
      ran++;
      const started = Date.now();
      try {
        await check.run(ctx);
        console.log(`ok   ${check.name} (${Date.now() - started} ms)`);
      } catch (error) {
        failed++;
        console.log(`FAIL ${check.name}\n${error?.stack ?? error}`);
      }
    }
  }
} finally {
  if (failed > 0 && target.log())
    console.log(
      `\n--- wrangler dev log (tail) ---\n${target.log().slice(-4000)}`,
    );
  await target.stop();
  await github.stop();
}
console.log(`\n${ran - failed}/${ran} checks passed against ${target.url}`);
if (failed > 0 || ran === 0) process.exit(1);

// A default run also verifies the deployed authentication mode and guards that
// must reject bad configuration before any credential-bearing request is sent.
if (!only && !process.env.E2E_PROXY && !process.env.E2E_CONNECTION_CONFIG) {
  for (const extra of [
    { E2E_PROXY: "1" },
    { E2E_CONNECTION_CONFIG: "partial-proxy" },
    { E2E_CONNECTION_CONFIG: "missing-proxy-url" },
    { E2E_CONNECTION_CONFIG: "mixed-credentials" },
    { E2E_CONNECTION_CONFIG: "http-endpoint" },
  ]) {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--only",
        extra.E2E_CONNECTION_CONFIG
          ? "connection configuration:"
          : "connection:",
      ],
      {
        stdio: "inherit",
        env: { ...process.env, ...extra },
      },
    );
    child.on("error", (error) => {
      console.error(error);
      process.exitCode = 1;
    });
    const code = await new Promise((resolve) => child.once("close", resolve));
    if (code !== 0) process.exit(1);
  }
}
process.exit(0);
