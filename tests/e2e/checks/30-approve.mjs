import { answers, assert } from "../lib.mjs";

export const checks = [
  {
    name: "approve: posts one approval pinned to the checked commit",
    async run(ctx) {
      const { key, login } = await ctx.createPerson();
      const pr = ctx.github.addPull(login);
      const response = await ctx.approve(
        key,
        answers(pr, { what: "Pings @everyone-team in the answer, safely." }),
      );
      assert.equal(response.status, 201, await response.clone().text());
      const approval = await response.json();
      assert.equal(approval.outcome, "approved");
      assert.equal(approval.head_sha, pr.pull.sha);

      const [review] = pr.reviews();
      assert.equal(review.posted.event, "APPROVE");
      assert.equal(review.posted.commit_id, pr.pull.sha);
      assert.equal(approval.review_url, review.html_url);
      assert.match(
        review.body,
        new RegExp(`Requested by @${login} via litenod`),
      );
      assert.match(review.body, /> Pure rename with no behaviour change/);
      assert.match(review.body, /\*\*Confidence:\*\* Very confident/);
      assert.doesNotMatch(review.body, /@everyone-team/, "mentions are broken");

      // Asking again is idempotent: no second review.
      const again = await ctx.approve(key, answers(pr));
      assert.equal(again.status, 200);
      assert.equal((await again.json()).outcome, "already_approved");
      assert.equal(pr.reviews().length, 1);

      const log = (await (await ctx.admin("/v1/admin/requests")).json())
        .requests;
      const mine = log.filter((r) => r.pr === pr.name).map((r) => r.outcome);
      assert.deepEqual(mine, ["already_approved", "approved"]);
    },
  },
  {
    name: "approve: refuses moved heads, low confidence, bad answers and failing checks",
    async run(ctx) {
      const { key, login } = await ctx.createPerson();

      const moved = ctx.github.addPull(login);
      const checked = answers(moved);
      moved.push();
      const stale = await ctx.expectProblem(
        await ctx.approve(key, checked),
        422,
        "CHECKS_FAILED",
      );
      assert.equal(stale.checks[0].name, "head");

      const pr = ctx.github.addPull(login);
      await ctx.expectProblem(
        await ctx.approve(key, answers(pr, { confidence: 3 })),
        422,
        "NOT_CONFIDENT",
      );
      await ctx.expectProblem(
        await ctx.approve(key, answers(pr, { testing: "Looks fine." })),
        400,
        "INVALID",
      );
      await ctx.expectProblem(
        await ctx.approve(key, answers(pr, { pr_number: pr.number + 1 })),
        400,
        "INVALID",
      );
      // A blocking check that fails after checking still refuses.
      pr.pull.draft = true;
      await ctx.expectProblem(
        await ctx.approve(key, answers(pr)),
        422,
        "CHECKS_FAILED",
      );
      assert.equal(moved.reviews().length + pr.reviews().length, 0);
    },
  },
  {
    name: "approve: CI that is not green needs an explanation, posted with the approval",
    async run(ctx) {
      const { key, login } = await ctx.createPerson();
      const pr = ctx.github.addPull(login);
      pr.setCi({
        runs: [{ name: "e2e", status: "completed", conclusion: "failure" }],
        statuses: [{ context: "deploy/preview", state: "success" }],
      });
      const missing = await ctx.expectProblem(
        await ctx.approve(key, answers(pr)),
        400,
        "INVALID",
      );
      assert.equal(missing.needs_ci_explanation, true);
      assert.match(missing.detail, /Failed: e2e \(failure\)/);
      assert.equal(pr.reviews().length, 0);

      const exception =
        "The e2e job fails on main too because staging is down; this change only touches docs.";
      const response = await ctx.approve(
        key,
        answers(pr, { ci_exception: exception }),
      );
      assert.equal(response.status, 201, await response.clone().text());
      const [review] = pr.reviews();
      assert.equal(review.posted.commit_id, pr.pull.sha);
      assert.match(review.body, /⚠️ Failed: e2e \(failure\)/);
      assert.match(
        review.body,
        /CI isn't fully green\. Why is it safe to approve anyway\?/,
      );
      assert.match(review.body, /staging is down/);

      const [logged] = (await (await ctx.admin("/v1/admin/requests")).json())
        .requests;
      assert.equal(logged.outcome, "approved");
      assert.match(logged.detail, /with CI not green/);
      assert.equal(logged.answers.ci_exception, exception);
    },
  },
];
