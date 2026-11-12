import { spawn } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert } from "../lib.mjs";

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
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

/** A fresh HOME with only POSIX utilities and a codex binary on PATH. */
async function machine() {
  const dir = await mkdtemp(join(tmpdir(), "litenod-install-"));
  const bin = join(dir, "bin");
  const home = join(dir, "home");
  await Promise.all([mkdir(bin), mkdir(home), mkdir(join(dir, "tmp"))]);
  for (const name of [
    "curl",
    "sh",
    "mkdir",
    "chmod",
    "mktemp",
    "mv",
    "rm",
    "cat",
  ]) {
    const located = await run("/bin/sh", ["-c", `command -v ${name}`], {
      PATH: "/usr/bin:/bin",
    });
    await symlink(located.stdout.trim(), join(bin, name));
  }
  await writeFile(join(bin, "codex"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "codex"), 0o700);
  const env = { PATH: bin, HOME: home, TMPDIR: join(dir, "tmp") };
  return {
    dir,
    home,
    env,
    install: (url, key) =>
      run(
        "/bin/sh",
        [
          "-c",
          'curl -fsSL "$1/install.sh" | sh -s -- "$2"',
          "install",
          url,
          key,
        ],
        env,
      ),
    helper: (...args) =>
      run(
        "/bin/sh",
        [join(home, ".claude/skills/arham-approval/litenod.sh"), ...args],
        env,
      ),
  };
}

export const checks = [
  {
    name: "install: installs the skill with the key kept in a private file",
    async run(ctx) {
      const { key, login, id } = await ctx.createPerson();
      const box = await machine();
      try {
        const page = await (await ctx.request(`/p/${key}`)).text();
        assert.ok(
          page.includes(`curl -fsSL ${ctx.url}/install.sh | sh -s -- ${key}`),
        );

        const result = await box.install(ctx.url, key);
        assert.equal(result.code, 0, result.stderr);
        assert.match(result.stdout, /arham-approval skill for Claude Code/);
        assert.match(result.stdout, /arham-approval skill for Codex/);

        const config = join(box.home, ".config/litenod/arham-approval.key");
        assert.equal((await stat(config)).mode & 0o777, 0o600);
        assert.equal(
          await readFile(config, "utf8"),
          `Authorization: Bearer ${key}\n`,
        );
        for (const root of [".claude/skills", ".agents/skills"]) {
          const dir = join(box.home, root, "arham-approval");
          const skill = await readFile(join(dir, "SKILL.md"), "utf8");
          assert.match(skill, /^---\nname: arham-approval\n/);
          assert.match(skill, /get this approved by Arham/);
          const helper = await readFile(join(dir, "litenod.sh"), "utf8");
          assert.ok(
            !skill.includes(key) && !helper.includes(key),
            "key stays out of the skill",
          );
        }

        // The installed helper drives the API with the saved key.
        const me = await box.helper("me");
        assert.equal(me.code, 0, me.stderr);
        assert.equal(JSON.parse(me.stdout).person.github_login, login);
        const pr = ctx.github.addPull(login);
        const checked = await box.helper("checks", pr.url);
        assert.equal(
          JSON.parse(checked.stdout).status,
          "ready",
          checked.stdout,
        );
        const body = join(box.dir, "request.json");
        await writeFile(
          body,
          JSON.stringify({
            pr: pr.url,
            head_sha: pr.pull.sha,
            pr_number: pr.number,
            what: "Adds the retry helper used by the sync job.",
            why_safe: "Only the sync job calls it and it is covered by CI.",
            testing: "Ran the sync job locally against staging data.",
            confidence: 5,
          }),
        );
        const approved = await box.helper("approve", body);
        assert.equal(approved.code, 0, approved.stdout);
        assert.equal(JSON.parse(approved.stdout).outcome, "approved");
        const refused = await box.helper(
          "checks",
          ctx.github.addPull("someone").url,
        );
        assert.equal(JSON.parse(refused.stdout).status, "failed");

        await ctx.admin(`/v1/admin/people/${id}`, { method: "DELETE" });
        const revoked = await box.helper("me");
        assert.equal(revoked.code, 1);
        assert.match(revoked.stdout, /UNAUTHORIZED/);
        const reinstall = await box.install(ctx.url, key);
        assert.equal(reinstall.code, 1);
        assert.match(reinstall.stderr, /revoked/);
      } finally {
        await rm(box.dir, { recursive: true, force: true });
      }
    },
  },
];
