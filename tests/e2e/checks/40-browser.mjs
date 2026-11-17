// Drives the console and a person's page in a real Chrome, the way people use
// them. Set E2E_SCREENSHOTS=<dir> to keep desktop and mobile screenshots.

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assert, unique } from "../lib.mjs";

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean);

async function withBrowser(run) {
  const executablePath = CHROME_PATHS.find((path) => existsSync(path));
  if (!executablePath) {
    console.log("     skipped: no Chrome found (set CHROME_PATH)");
    return;
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
}

async function screenshot(page, name) {
  const dir = process.env.E2E_SCREENSHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  for (const [label, width] of [
    ["desktop", 1280],
    ["mobile", 390],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => resolve())),
    );
    await page.screenshot({
      path: join(dir, `${name}-${label}.png`),
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 1280, height: 844 });
}

export const checks = [
  {
    name: "browser: manual connection check",
    async run(ctx) {
      await withBrowser(async (browser) => {
        const page = await browser.newPage();
        await page.goto(`${ctx.url}/admin`);
        await page.getByLabel("Admin password").fill(ctx.adminSecret);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.waitForURL(`${ctx.url}/admin`);
        await page
          .getByRole("heading", { name: "Connection", exact: true })
          .waitFor({ timeout: 5000 });
        await page
          .getByRole("button", { name: "Check now", exact: true })
          .click();
        await page.waitForURL(`${ctx.url}/admin#connection`);
        assert.match(
          await page.locator("#connection").textContent(),
          /Last check passed/,
        );
        assert.match(
          await page.locator("#connection").textContent(),
          /arham-e2e/,
        );
        await screenshot(page, "connection-passed");
        await page.reload();
        assert.match(
          await page.locator("#connection").textContent(),
          /Last check passed/,
        );
        ctx.github.setUserResponse({ status: 502 });
        try {
          await page
            .getByRole("button", { name: "Check now", exact: true })
            .click();
          await page.waitForURL(`${ctx.url}/admin#connection`);
          await page.locator("#connection .failed").waitFor();
          assert.match(
            await page.locator("#connection").textContent(),
            /HTTP 502/,
          );
          await page
            .getByRole("heading", { name: "People", exact: true })
            .waitFor();
          await screenshot(page, "connection-failed");
        } finally {
          ctx.github.setUserResponse(null);
        }
        await page
          .getByRole("button", { name: "Check now", exact: true })
          .click();
        await page.locator("#connection .connected").waitFor();
      });
    },
  },
  {
    name: "browser: password login, errors, persistence, and logout",
    async run(ctx) {
      await withBrowser(async (browser) => {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`${ctx.url}/admin`);
        await page.waitForSelector('input[name="password"]', { timeout: 5000 });
        assert.equal(await page.locator('input[name="username"]').count(), 0);
        await screenshot(page, "admin-login");
        await page.getByLabel("Admin password").fill("wrong-password");
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.getByRole("alert").waitFor();
        assert.match(
          await page.getByRole("alert").textContent(),
          /Incorrect password/,
        );
        assert.equal(await page.getByLabel("Admin password").inputValue(), "");
        await screenshot(page, "admin-login-error");
        await page.getByLabel("Admin password").fill(ctx.adminSecret);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.waitForURL(`${ctx.url}/admin`);
        await page
          .getByRole("heading", { name: "People", exact: true })
          .waitFor();
        await page.reload();
        await page
          .getByRole("heading", { name: "People", exact: true })
          .waitFor();
        assert.equal(await page.evaluate(() => document.cookie), "");
        await page
          .getByRole("button", { name: "Sign out", exact: true })
          .click();
        await page.waitForURL(`${ctx.url}/admin/login`);
        await page.goto(`${ctx.url}/admin`);
        await page.getByLabel("Admin password").waitFor();
        assert.equal(
          await page
            .getByRole("heading", { name: "People", exact: true })
            .count(),
          0,
        );
        await context.close();
      });
    },
  },
  {
    name: "browser: admin creates a link, the person gets a PR approved, admin revokes",
    async run(ctx) {
      await withBrowser(async (browser) => {
        const login = unique("dev");
        const adminContext = await browser.newContext();
        const admin = await adminContext.newPage();
        await admin.goto(`${ctx.url}/admin`);
        await admin.getByLabel("Admin password").fill(ctx.adminSecret);
        await admin
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await admin.waitForURL(`${ctx.url}/admin`);
        await screenshot(admin, "admin-empty");
        await admin.fill('input[name="label"]', "Jane Doe");
        await admin.fill('input[name="github_login"]', `@${login}`);
        await admin.click('form[action="/admin/people"] button');
        const link = (await admin.textContent("pre.command"))?.trim() ?? "";
        assert.match(link, /\/p\/ln_[A-Za-z0-9_-]{22}$/);
        await screenshot(admin, "admin-link");

        const pr = ctx.github.addPull(login, {
          title: "Retry webhook deliveries with backoff",
        });
        pr.setCi({
          runs: [
            { name: "test", status: "completed", conclusion: "success" },
            { name: "e2e", status: "in_progress", conclusion: null },
          ],
        });
        const person = await (await browser.newContext()).newPage();
        await person.goto(link);
        await screenshot(person, "person-home");
        await person.fill('input[name="pr"]', pr.url);
        await person.click('form[action$="/check"] button');
        await person.waitForSelector("text=CI isn't fully green");
        await screenshot(person, "person-ready");

        await person.fill(
          "#what",
          "Retries failed webhook deliveries up to 3 times.",
        );
        await person.fill(
          "#why_safe",
          "Only affects deliveries that already failed.",
        );
        await person.fill(
          "#testing",
          "Unit tests plus a manual run against a stub.",
        );
        await person.fill(
          "#ci_exception",
          "Only the slow e2e suite is still running; unit tests cover this path.",
        );
        await person.check('input[name="confidence"][value="4"]');
        await person.fill("#pr_number", String(pr.number));
        await person.click('form[action$="/approve"] button[type="submit"]');
        await person.waitForSelector("h1:text-is('Approved')");
        await screenshot(person, "person-approved");
        assert.equal(pr.reviews()[0].commit_id, pr.pull.sha);

        await person.goto(link);
        await person.fill(
          'input[name="pr"]',
          ctx.github.addPull("someone").url,
        );
        await person.click('form[action$="/check"] button');
        await person.waitForSelector("text=Fix the failing checks");
        await screenshot(person, "person-failed");

        await admin.goto(`${ctx.url}/admin`);
        await admin.click(`a.link:text-is("${pr.name}")`);
        assert.ok(
          await admin.isVisible("text=Retries failed webhook deliveries"),
        );
        await screenshot(admin, "admin-request");

        await admin.goto(`${ctx.url}/admin`);
        await screenshot(admin, "admin-list");
        await admin.click('a[aria-label="Revoke Jane Doe"]');
        await screenshot(admin, "admin-revoke");
        await admin.click("button.danger");
        await admin.waitForURL(`${ctx.url}/admin`);
        const gone = await person.goto(link);
        assert.equal(gone?.status(), 404);
        await screenshot(person, "person-revoked");
      });
    },
  },
];
