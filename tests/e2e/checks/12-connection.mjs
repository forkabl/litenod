import { assert } from "../lib.mjs";

async function signIn(ctx) {
  const response = await ctx.request("/admin/login", {
    method: "POST",
    headers: { Origin: ctx.url },
    body: new URLSearchParams({ password: ctx.adminSecret }),
  });
  assert.equal(response.status, 303);
  return response.headers.get("set-cookie").split(";", 1)[0];
}

const probe = (ctx, Cookie) =>
  ctx.request("/admin/connection/check", {
    method: "POST",
    headers: { Cookie, Origin: ctx.url },
  });
const panel = async (ctx, Cookie) =>
  (await ctx.request("/admin", { headers: { Cookie } })).text();

export const checks = [
  {
    name: "connection: admin-only manual read, persisted result, and no automatic checks",
    async run(ctx) {
      const Cookie = await signIn(ctx);
      const before = ctx.github.calls.length;
      assert.match(await panel(ctx, Cookie), /Not checked yet/);
      assert.equal(ctx.github.calls.length, before);
      const unauthorized = await probe(ctx, "");
      assert.equal(unauthorized.status, 303);
      assert.equal(unauthorized.headers.get("location"), "/admin/login");
      const crossSite = await ctx.request("/admin/connection/check", {
        method: "POST",
        headers: { Cookie, Origin: "https://attacker.example" },
      });
      assert.equal(crossSite.status, 403);
      assert.equal(
        (await ctx.request("/admin/connection/check", { headers: { Cookie } }))
          .status,
        404,
      );
      assert.equal((await ctx.request("/healthz")).status, 200);
      assert.equal(ctx.github.calls.length, before);

      const result = await probe(ctx, Cookie);
      assert.equal(result.status, 303);
      assert.equal(result.headers.get("location"), "/admin#connection");
      assert.equal(result.headers.get("cache-control"), "no-store");
      const body = await panel(ctx, Cookie);
      assert.match(body, /Last check passed/);
      assert.match(body, /Connected as @arham-e2e/);
      assert.match(body, /<time datetime="[^"]+"/);
      assert.match(body, /\d[\d,]* ms/);
      assert.ok(!body.includes(ctx.github.token));
      assert.ok(!body.includes(ctx.github.access.clientSecret));
      assert.equal(await panel(ctx, Cookie), body);
      assert.deepEqual(ctx.github.calls.slice(before), [
        { method: "GET", path: "/user" },
      ]);
    },
  },
  {
    name: "connection: failed and malformed responses remain useful and redact upstream bodies",
    async run(ctx) {
      const Cookie = await signIn(ctx);
      const cases = [
        [{ status: 401 }, /Authentication was rejected/],
        [{ status: 403 }, /request was denied/],
        [{ status: 429 }, /rate limited/],
        [{ status: 502 }, /HTTP 502/],
        [{ status: 530 }, /HTTP 530/],
        [
          {
            status: 302,
            headers: { Location: `${ctx.github.url}/redirect-target` },
          },
          /redirected/,
        ],
        [
          { status: 200, headers: { "Content-Type": "text/html" } },
          /unexpected response/,
        ],
        [
          {
            status: 200,
            body: '{"login":"<script>private-upstream-secret</script>"}',
          },
          /unexpected response/,
        ],
        [{ status: 200, body: "null" }, /unexpected response/],
        [{ status: 200, body: "{broken json" }, /unexpected response/],
        [
          {
            status: 200,
            body: JSON.stringify({
              login: "arham-e2e",
              padding: "a".repeat(40 * 1024),
            }),
          },
          /unexpected response/,
        ],
        [{ disconnect: true }, /Could not reach/],
      ];
      try {
        for (const [response, message] of cases) {
          ctx.github.setUserResponse({
            body: "private-upstream-secret",
            ...response,
          });
          assert.equal((await probe(ctx, Cookie)).status, 303);
          const body = await panel(ctx, Cookie);
          assert.match(body, /Last check failed/);
          assert.match(body, message);
          assert.match(body, /id="people"/);
          assert.ok(!body.includes("private-upstream-secret"));
        }
        assert.ok(
          !ctx.github.calls.some((call) => call.path === "/redirect-target"),
        );
      } finally {
        ctx.github.setUserResponse(null);
      }
    },
  },
  {
    name: "connection: stalled headers and body time out; later checks recover",
    async run(ctx) {
      const Cookie = await signIn(ctx);
      try {
        for (const hang of ["headers", "body"]) {
          ctx.github.setUserResponse({ hang });
          assert.equal((await probe(ctx, Cookie)).status, 303);
          assert.match(await panel(ctx, Cookie), /timed out after 5 seconds/);
        }
      } finally {
        ctx.github.setUserResponse(null);
      }
      assert.equal((await probe(ctx, Cookie)).status, 303);
      assert.match(await panel(ctx, Cookie), /Last check passed/);
    },
  },
  {
    name: "connection: concurrent checks share one request and do not block the dashboard",
    async run(ctx) {
      const Cookie = await signIn(ctx);
      assert.equal((await probe(ctx, Cookie)).status, 303);
      const before = ctx.github.calls.length;
      ctx.github.holdUser();
      let completed = false;
      const checks = Promise.all([
        probe(ctx, Cookie),
        probe(ctx, Cookie),
        probe(ctx, Cookie),
      ]).then((responses) => {
        completed = true;
        return responses;
      });
      try {
        for (let i = 0; i < 100 && ctx.github.calls.length === before; i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(ctx.github.calls.length, before + 1);
        assert.match(await panel(ctx, Cookie), /Last check passed/);
        assert.equal(
          completed,
          false,
          "dashboard should load while the probe is still pending",
        );
      } finally {
        ctx.github.releaseUser();
      }
      for (const response of await checks) assert.equal(response.status, 303);
      assert.equal(ctx.github.calls.length, before + 1);
    },
  },
];
