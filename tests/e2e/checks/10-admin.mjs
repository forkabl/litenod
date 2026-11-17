import { createHmac, randomUUID } from "node:crypto";
import { assert } from "../lib.mjs";

const form = (ctx, path, values, headers = {}) =>
  ctx.request(path, {
    method: "POST",
    headers: { Origin: ctx.url, ...headers },
    body: new URLSearchParams(values),
  });

async function login(ctx, next = "/admin") {
  const response = await form(ctx, "/admin/login", {
    password: ctx.adminSecret,
    next,
  });
  assert.equal(response.status, 303);
  return response;
}

// Sign test credentials independently so expiry is exercised even when a client
// ignores cookie Max-Age. No test clock or auth bypass exists in the Worker.
function signedCookie(ctx, issued, secret = ctx.adminSecret, origin = ctx.url) {
  const value = `${issued}:${randomUUID()}`;
  const signature = createHmac(
    "sha256",
    `litenod.admin.session.v1\0${origin}\0${secret}`,
  )
    .update(value)
    .digest("base64");
  return `litenod_admin=${encodeURIComponent(`${value}.${signature}`)}`;
}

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
      assert.match(person.key, /^ln_[A-Za-z0-9_-]{22}$/);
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
      const unknown = `ln_${"A".repeat(22)}`;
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
    name: "admin: console login, cookie boundaries, and logout",
    async run(ctx) {
      const anonymous = await ctx.request("/admin");
      assert.equal(anonymous.status, 303);
      assert.equal(anonymous.headers.get("location"), "/admin/login");
      assert.equal(anonymous.headers.get("www-authenticate"), null);
      const page = await ctx.request("/admin/login");
      assert.equal(page.status, 200);
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.match(
        page.headers.get("content-security-policy"),
        /form-action 'self'/,
      );
      assert.match(await page.text(), /autocomplete="current-password"/);

      for (const password of ["", "incorrect-password<&>"]) {
        const failed = await form(ctx, "/admin/login", { password });
        assert.equal(failed.status, 401);
        assert.equal(failed.headers.get("set-cookie"), null);
        assert.equal(failed.headers.get("www-authenticate"), null);
        const text = await failed.text();
        assert.match(text, /role="alert"/);
        assert.ok(!text.includes("incorrect-password"));
      }
      const oversized = await form(ctx, "/admin/login", {
        password: "a".repeat(9000),
      });
      assert.equal(oversized.status, 413);

      const response = await login(ctx);
      const cookieHeader = response.headers.get("set-cookie");
      assert.match(cookieHeader, /HttpOnly/);
      assert.match(cookieHeader, /SameSite=Lax/);
      assert.match(cookieHeader, /Max-Age=43200/);
      assert.ok(!decodeURIComponent(cookieHeader).includes(ctx.adminSecret));
      const Cookie = cookieHeader.split(";", 1)[0];
      assert.equal(
        (await ctx.request("/admin", { headers: { Cookie } })).status,
        200,
      );
      assert.equal(
        (await ctx.request("/admin/login", { headers: { Cookie } })).status,
        303,
      );
      await ctx.expectProblem(
        await ctx.request("/v1/admin/people", { headers: { Cookie } }),
        401,
        "UNAUTHORIZED",
      );
      const basic = `Basic ${btoa(`admin:${ctx.adminSecret}`)}`;
      for (const Authorization of [basic, `Bearer ${ctx.adminSecret}`])
        assert.equal(
          (await ctx.request("/admin", { headers: { Authorization } })).status,
          303,
        );
      const logout = await form(ctx, "/admin/logout", {}, { Cookie });
      assert.equal(logout.status, 303);
      assert.equal(logout.headers.get("location"), "/admin/login");
      assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
      assert.match(logout.headers.get("set-cookie"), /HttpOnly/);
      // A GET never signs out (including link prefetches).
      assert.equal(
        (
          await ctx.request("/admin/logout", { headers: { Cookie } })
        ).headers.get("set-cookie"),
        null,
      );
    },
  },
  {
    name: "admin: rejects forged, expired, future, and wrong-origin sessions",
    async run(ctx) {
      const now = Math.floor(Date.now() / 1000);
      assert.equal(
        (
          await ctx.request("/admin", {
            headers: { Cookie: signedCookie(ctx, now) },
          })
        ).status,
        200,
      );
      for (const Cookie of [
        "litenod_admin=not-a-session",
        "litenod_admin=%E0%A4%A",
        signedCookie(ctx, now - 43201),
        signedCookie(ctx, now + 3600),
        signedCookie(ctx, now, "previous-admin-password"),
        signedCookie(ctx, now, ctx.adminSecret, "https://another.example"),
      ]) {
        const response = await ctx.request("/admin", { headers: { Cookie } });
        assert.equal(response.status, 303);
        assert.equal(response.headers.get("www-authenticate"), null);
      }
    },
  },
  {
    name: "admin: same-origin forms and safe post-login redirects",
    async run(ctx) {
      const Cookie = (await login(ctx)).headers
        .get("set-cookie")
        .split(";", 1)[0];
      for (const path of [
        "/admin/login",
        "/admin/logout",
        "/admin/people",
        "/admin/people/unknown/revoke",
      ]) {
        for (const headers of [
          { "Sec-Fetch-Site": "cross-site" },
          { "Sec-Fetch-Site": "same-site" },
          { Origin: "https://attacker.example" },
          { Origin: "null" },
        ]) {
          const blocked = await form(
            ctx,
            path,
            { password: ctx.adminSecret },
            { Cookie, ...headers },
          );
          assert.equal(blocked.status, 403, path);
          assert.equal(blocked.headers.get("set-cookie"), null);
          assert.ok(!(await blocked.text()).includes('action="/admin/logout"'));
        }
        assert.equal(
          (
            await ctx.request(path, {
              method: "POST",
              body: new URLSearchParams({ password: ctx.adminSecret }),
              headers: { Cookie },
            })
          ).status,
          403,
        );
      }
      const deepPath = "/admin/requests/example";
      const redirected = await ctx.request(deepPath);
      assert.equal(
        redirected.headers.get("location"),
        `/admin/login?next=${encodeURIComponent(deepPath)}`,
      );
      assert.equal(
        (await login(ctx, deepPath)).headers.get("location"),
        deepPath,
      );
      for (const next of [
        "https://attacker.example/admin",
        "//attacker.example/admin",
        "/\\attacker.example/admin",
        "/admin/../p/key",
        "/admin/login",
        "/admin/logout",
        "javascript:alert(1)",
      ]) {
        assert.equal(
          (await login(ctx, next)).headers.get("location"),
          "/admin",
          next,
        );
      }
      const duplicate = new URLSearchParams({ password: ctx.adminSecret });
      duplicate.append("password", "other");
      assert.equal((await form(ctx, "/admin/login", duplicate)).status, 400);
    },
  },
];
