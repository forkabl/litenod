import { assert, unique } from "../lib.mjs";

export const checks = [
  {
    name: "admin: creates and revokes a link; unknown and revoked keys get 404",
    async run(ctx) {
      await ctx.expectProblem(
        await ctx.request("/v1/admin/people"),
        401,
        "UNAUTHORIZED",
      );
      const person = await ctx.createPerson();
      assert.match(person.key, /^ln_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
      assert.equal(person.link, `${ctx.url}/p/${person.key}`);
      await ctx.expectProblem(
        await ctx.admin("/v1/admin/people", {
          method: "POST",
          json: { label: "Again", github_login: person.login.toUpperCase() },
        }),
        409,
        "ALREADY_EXISTS",
      );
      const listed = (await (await ctx.admin("/v1/admin/people")).json())
        .people;
      assert.ok(listed.some((p) => p.id === person.id && !("key_hash" in p)));

      const page = await ctx.request(`/p/${person.key}`);
      assert.equal(page.status, 200);
      // The page's URL is the secret: no caching, no referrer to other sites.
      assert.match(
        page.headers.get("content-security-policy") ?? "",
        /default-src 'none'/,
      );
      assert.equal(page.headers.get("referrer-policy"), "same-origin");
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.equal(
        (await ctx.request("/v1/me", { token: person.key })).status,
        200,
      );
      const unknown = `ln_${"0".repeat(16)}_${"A".repeat(43)}`;
      for (const key of [unknown, "not-a-key"]) {
        const page = await ctx.request(`/p/${key}`);
        assert.equal(page.status, 404);
        assert.match(await page.text(), /Link not found/);
      }

      const revoked = await ctx.admin(`/v1/admin/people/${person.id}`, {
        method: "DELETE",
      });
      assert.equal(revoked.status, 204);
      assert.equal((await ctx.request(`/p/${person.key}`)).status, 404);
      await ctx.expectProblem(
        await ctx.request("/v1/me", { token: person.key }),
        401,
        "UNAUTHORIZED",
      );
      // The login is free again once its link is revoked.
      await ctx.createPerson(person.login);
    },
  },
  {
    name: "admin: console needs the password and same-origin submissions",
    async run(ctx) {
      assert.equal((await ctx.request("/admin")).status, 401);
      const basic = `Basic ${btoa(`admin:${ctx.adminSecret}`)}`;
      assert.equal(
        (await ctx.request("/admin", { headers: { Authorization: basic } }))
          .status,
        200,
      );
      const body = new URLSearchParams({
        label: "Mallory",
        github_login: unique("mallory"),
      });
      const blocked = await ctx.request("/admin/people", {
        method: "POST",
        headers: {
          Authorization: basic,
          "Sec-Fetch-Site": "cross-site",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
      });
      assert.equal(blocked.status, 403);
    },
  },
];
