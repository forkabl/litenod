import { assert, LIMITS } from "../lib.mjs";

async function evaluate(ctx, key, pr) {
  const response = await ctx.checks(key, pr.url);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

function failedCheck(evaluation, name, detail) {
  assert.equal(evaluation.status, "failed", JSON.stringify(evaluation));
  const check = evaluation.checks.find((c) => c.name === name);
  assert.ok(check && !check.ok, `${name} fails: ${JSON.stringify(evaluation)}`);
  assert.match(check.detail, detail);
}

/** CI that is not fully green does not block; it needs an explanation instead. */
function ciNotGreen(evaluation, detail) {
  assert.equal(evaluation.status, "ready", JSON.stringify(evaluation));
  assert.equal(evaluation.needs_ci_explanation, true);
  const check = evaluation.checks.find((c) => c.name === "ci");
  assert.ok(check && !check.ok && !check.blocking, JSON.stringify(check));
  assert.match(check.detail, detail);
}

export const checks = [
  {
    name: "checks: a green pull request is ready",
    async run(ctx) {
      const { key, login } = await ctx.createPerson();
      const pr = ctx.github.addPull(login);
      const evaluation = await evaluate(ctx, key, pr);
      assert.equal(evaluation.status, "ready", JSON.stringify(evaluation));
      assert.equal(evaluation.head_sha, pr.pull.sha);
      assert.equal(evaluation.pr.title, pr.pull.title);
      assert.ok(evaluation.checks.every((c) => c.ok));
      assert.equal(evaluation.needs_ci_explanation, false);
    },
  },
  {
    name: "checks: each automatic check rejects",
    async run(ctx) {
      const { key, login } = await ctx.createPerson();
      const add = (overrides) => ctx.github.addPull(login, overrides);

      const other = await evaluate(ctx, key, ctx.github.addPull("someone"));
      failedCheck(other, "author", /Not opened by @/);
      assert.equal(other.pr.title, null, "other people's PRs reveal nothing");
      assert.equal(other.checks.length, 1);
      assert.doesNotMatch(JSON.stringify(other), /someone/);

      failedCheck(
        await evaluate(ctx, key, add({ draft: true })),
        "open",
        /draft/,
      );
      failedCheck(
        await evaluate(ctx, key, add({ state: "closed", merged: true })),
        "open",
        /merged/,
      );

      const failing = add();
      failing.setCi({
        runs: [
          { name: "test", status: "completed", conclusion: "failure" },
          { name: "lint", status: "in_progress", conclusion: null },
        ],
        statuses: [{ context: "deploy/preview", state: "success" }],
      });
      ciNotGreen(
        await evaluate(ctx, key, failing),
        /Failed: test \(failure\)\. Still running: lint\./,
      );
      const pendingStatus = add();
      pendingStatus.setCi({
        statuses: [{ context: "ci/build", state: "pending" }],
      });
      ciNotGreen(
        await evaluate(ctx, key, pendingStatus),
        /Still running: ci\/build/,
      );
      const none = add();
      none.setCi({});
      ciNotGreen(await evaluate(ctx, key, none), /No CI checks/);

      failedCheck(
        await evaluate(
          ctx,
          key,
          add({ additions: LIMITS.maxChangedLines, deletions: 1 }),
        ),
        "size",
        /over the limit/,
      );
      failedCheck(
        await evaluate(
          ctx,
          key,
          add({ files: ["README.md", `${LIMITS.blockedPath}ci.yml`] }),
        ),
        "paths",
        /ci\.yml/,
      );

      await ctx.expectProblem(
        await ctx.checks(key, "https://example.com/pr/1"),
        400,
        "INVALID",
      );
      await ctx.expectProblem(
        await ctx.checks(key, "forkabl-e2e/missing#1"),
        404,
        "NOT_FOUND",
      );
    },
  },
];
