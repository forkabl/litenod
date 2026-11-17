// E2E checks against a deployed Worker and the real GitHub. It creates a
// temporary link, uses it through the page, the API and the installed skill,
// then revokes it. Nothing is approved unless LITENOD_E2E_APPROVE=1.
//
//   LITENOD_URL, LITENOD_ADMIN_SECRET   the deployment
//   LITENOD_E2E_LOGIN                   GitHub login the temporary link is for
//   LITENOD_E2E_OWN_PR                  a pull request opened by that login
//   LITENOD_E2E_OTHER_PR                a pull request opened by someone else

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answers, assert, context } from "./lib.mjs";

const env = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const ctx = context({
  url: env("LITENOD_URL"),
  adminSecret: env("LITENOD_ADMIN_SECRET"),
});
const login = env("LITENOD_E2E_LOGIN");
const ownPr = env("LITENOD_E2E_OWN_PR");
const otherPr = env("LITENOD_E2E_OTHER_PR");

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const summary = (evaluation) =>
  `${evaluation.pr.name} ${evaluation.status}\n${evaluation.checks
    .map(
      (check) =>
        `       ${check.ok ? "ok  " : check.blocking ? "FAIL" : "WARN"} ${check.detail}`,
    )
    .join("\n")}`;

async function step(name, body) {
  const started = Date.now();
  await body();
  console.log(`ok   ${name} (${Date.now() - started} ms)`);
}

await step("health and admin auth", async () => {
  assert.equal((await ctx.request("/healthz")).status, 200);
  await ctx.expectProblem(
    await ctx.request("/v1/admin/people"),
    401,
    "UNAUTHORIZED",
  );
  const console = await ctx.request("/admin");
  assert.equal(console.status, 303);
  assert.equal(console.headers.get("location"), "/admin/login");
  assert.equal(console.headers.get("www-authenticate"), null);
  const signIn = await ctx.request("/admin/login", {
    method: "POST",
    headers: { Origin: ctx.url },
    body: new URLSearchParams({ password: ctx.adminSecret }),
  });
  assert.equal(signIn.status, 303);
  const setCookie = signIn.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Path=\//);
  assert.ok(!/Domain=/i.test(setCookie));
  if (new URL(ctx.url).protocol === "https:") {
    assert.match(setCookie, /^__Host-litenod_admin=/);
    assert.match(setCookie, /; Secure(?:;|$)/);
  }
  const Cookie = setCookie.split(";", 1)[0];
  assert.equal(
    (await ctx.request("/admin", { headers: { Cookie } })).status,
    200,
  );
  const signOut = await ctx.request("/admin/logout", {
    method: "POST",
    headers: { Cookie, Origin: ctx.url },
  });
  assert.equal(signOut.status, 303);
  assert.match(signOut.headers.get("set-cookie"), /Max-Age=0/);
});

const person = await ctx.createPerson(login);
const dir = await mkdtemp(join(tmpdir(), "litenod-production-"));
try {
  let own;
  await step("checks a real pull request through the API", async () => {
    const response = await ctx.checks(person.key, ownPr);
    assert.equal(response.status, 200, await response.clone().text());
    own = await response.json();
    assert.ok(own.checks.find((check) => check.name === "author")?.ok);
    assert.ok(own.pr.title, "own pull requests show their title");
    console.log(`     ${summary(own)}`);
  });

  await step(
    "refuses someone else's pull request without revealing it",
    async () => {
      const other = await (await ctx.checks(person.key, otherPr)).json();
      assert.equal(other.status, "failed");
      assert.equal(other.pr.title, null);
      assert.deepEqual(
        other.checks.map((check) => check.name),
        ["author"],
      );
      console.log(`     ${summary(other)}`);
    },
  );

  await step("installs the skill and drives the API with it", async () => {
    const home = join(dir, "home");
    await mkdir(home);
    const shellEnv = { PATH: "/usr/bin:/bin", HOME: home };
    const installed = await run(
      "/bin/sh",
      [
        "-c",
        'curl -fsSL "$1/install.sh" | sh -s -- "$2"',
        "install",
        ctx.url,
        person.key,
      ],
      { env: shellEnv },
    );
    assert.equal(installed.code, 0, installed.stderr);
    const { skill } = await (
      await ctx.request("/v1/me", { token: person.key })
    ).json();
    const helper = join(home, ".claude/skills", skill, "litenod.sh");
    const me = await run("/bin/sh", [helper, "me"], { env: shellEnv });
    assert.equal(JSON.parse(me.stdout).person.github_login, login);
    const checked = await run("/bin/sh", [helper, "checks", ownPr], {
      env: shellEnv,
    });
    assert.equal(JSON.parse(checked.stdout).status, own.status);
  });

  await step("checks the same pull request in a real browser", async () => {
    const executablePath = [
      process.env.CHROME_PATH,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].find((path) => path && existsSync(path));
    if (!executablePath) return console.log("     skipped: no Chrome found");
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
      const page = await browser.newPage();
      await page.goto(person.link);
      await page.fill('input[name="pr"]', ownPr);
      await page.click('form[action$="/check"] button');
      await page.waitForSelector("ul.checks");
      if (process.env.E2E_SCREENSHOTS) {
        await mkdir(process.env.E2E_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: join(process.env.E2E_SCREENSHOTS, "production-check.png"),
          fullPage: true,
        });
      }
      assert.equal(
        await page.locator("ul.checks li").count(),
        own.checks.length,
      );
    } finally {
      await browser.close();
    }
  });

  if (process.env.LITENOD_E2E_APPROVE === "1") {
    await step("submits an approval request", async () => {
      const response = await ctx.approve(person.key, {
        ...answers({
          url: ownPr,
          number: own.pr.number,
          pull: { sha: own.head_sha },
        }),
      });
      console.log(`     HTTP ${response.status} ${await response.text()}`);
    });
  }
} finally {
  await step("revokes the temporary link", async () => {
    await ctx.admin(`/v1/admin/people/${person.id}`, { method: "DELETE" });
    assert.equal((await ctx.request(`/p/${person.key}`)).status, 404);
    await ctx.expectProblem(
      await ctx.request("/v1/me", { token: person.key }),
      401,
      "UNAUTHORIZED",
    );
  });
  await rm(dir, { recursive: true, force: true });
}
