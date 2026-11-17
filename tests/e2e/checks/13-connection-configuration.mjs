import { assert } from "../lib.mjs";

const expected = {
  "partial-proxy": "The proxy credentials are incomplete",
  "missing-proxy-url": "A separate proxy URL is required",
  "mixed-credentials": "Choose either a GitHub token or proxy credentials",
  "http-endpoint": "The GitHub endpoint must use HTTPS",
};
const configuration = process.env.E2E_CONNECTION_CONFIG;

export const checks = configuration
  ? [
      {
        name: `connection configuration: ${configuration} is rejected before sending credentials`,
        async run(ctx) {
          assert.ok(expected[configuration], "known test configuration");
          const signIn = await ctx.request("/admin/login", {
            method: "POST",
            headers: { Origin: ctx.url },
            body: new URLSearchParams({ password: ctx.adminSecret }),
          });
          assert.equal(signIn.status, 303);
          const Cookie = signIn.headers.get("set-cookie").split(";", 1)[0];
          const response = await ctx.request("/admin/connection/check", {
            method: "POST",
            headers: { Cookie, Origin: ctx.url },
          });
          assert.equal(response.status, 303);
          const body = await (
            await ctx.request("/admin", { headers: { Cookie } })
          ).text();
          assert.ok(body.includes(expected[configuration]));
          assert.ok(!body.includes(ctx.github.token));
          assert.ok(!body.includes(ctx.github.access.clientSecret));
          assert.deepEqual(ctx.github.calls, []);
          // Approval checks share the same guard, not just the new connection probe.
          const person = await ctx.createPerson();
          const pr = ctx.github.addPull(person.login);
          const problem = await ctx.expectProblem(
            await ctx.checks(person.key, pr.url),
            502,
            "UPSTREAM",
          );
          assert.ok(problem.detail.includes(expected[configuration]));
          assert.deepEqual(ctx.github.calls, []);
        },
      },
    ]
  : [];
