import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  endAdminSession,
  hasAdminSession,
  isAdminSecret,
  isLoopbackHttp,
  startAdminSession,
} from "./auth";
import type { ConnectionCheck } from "./connection";
import {
  type ApprovalRecord,
  CI_QUESTION,
  confidenceLabel,
  LitenodError,
  type Outcome,
  QUESTIONS,
} from "./contracts";
import {
  escapeHtml,
  formFields,
  hostOf,
  isSameOrigin,
  page,
  SECURITY_HEADERS,
  since,
} from "./html";
import { personLink } from "./http/admin";
import { problem } from "./http/problem";
import { AdminSession } from "./service";
import { settings } from "./settings";

export const consoleRoutes = new Hono<{ Bindings: Env }>();

const OUTCOMES: Record<Outcome, string> = {
  approved: "Approved",
  already_approved: "Already approved",
  checks_failed: "Checks failed",
  not_confident: "Not confident",
  github_error: "GitHub error",
};

export const outcome = (value: Outcome): string =>
  `<span class="${value === "approved" || value === "already_approved" ? "" : "bad"}">${OUTCOMES[value]}</span>`;

const adminPage = (url: string, title: string, content: string): string =>
  page(
    title,
    hostOf(url),
    "/admin",
    content,
    '<form method="post" action="/admin/logout"><button class="quiet" type="submit">Sign out</button></form>',
  );

/** Keep post-login navigation on this console, including for untrusted form values. */
function returnPath(value: string, url: string): string {
  const origin = new URL(url).origin;
  try {
    const target = new URL(value, origin);
    if (
      target.origin === origin &&
      (target.pathname === "/admin" || target.pathname.startsWith("/admin/")) &&
      !/^\/admin\/(login|logout)\/?$/.test(target.pathname)
    )
      return target.pathname + target.search;
  } catch {}
  return "/admin";
}

function loginPage(url: string, next: string, error = ""): string {
  return page(
    "Sign in",
    hostOf(url),
    "/admin",
    `<section class="login" aria-labelledby="login-title"><h1 id="login-title">Sign in to Litenod</h1><p>Enter your admin password to manage people and approval requests.</p><form method="post" action="/admin/login"><input type="hidden" name="next" value="${escapeHtml(next)}"><div class="field"><label for="password">Admin password</label><input id="password" name="password" type="password" autocomplete="current-password" required${error ? ' aria-invalid="true" aria-describedby="login-error"' : ""}></div>${error ? `<p class="notice" id="login-error" role="alert">${escapeHtml(error)}</p>` : ""}<div class="actions"><button type="submit">Sign in</button></div></form></section>`,
  );
}

function errorPage(url: string, title: string, message: string): string {
  return page(
    title,
    hostOf(url),
    "/admin",
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><div class="actions"><a class="button quiet" href="/admin">Back to admin</a></div>`,
  );
}

consoleRoutes.use("*", async (c, next) => {
  const secure = () => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS))
      c.header(name, value);
  };
  secure();
  const url = new URL(c.req.url);
  if (url.protocol === "http:" && !isLoopbackHttp(url)) {
    url.protocol = "https:";
    return c.redirect(url.href, 308);
  }
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    if (!isSameOrigin(c.req.raw)) {
      return c.html(
        errorPage(
          c.req.url,
          "Submission blocked",
          "A same-origin form submission is required",
        ),
        403,
      );
    }
  }
  await next();
  secure();
});

consoleRoutes.get("/login", async (c) => {
  const next = returnPath(c.req.query("next") ?? "/admin", c.req.url);
  if (await hasAdminSession(c)) return c.redirect(next, 303);
  return c.html(loginPage(c.req.url, next));
});

consoleRoutes.post(
  "/login",
  bodyLimit({
    maxSize: 8192,
    onError: (c) =>
      c.html(
        loginPage(
          c.req.url,
          "/admin",
          "The sign-in request is too large. Please try again.",
        ),
        413,
      ),
  }),
  async (c) => {
    const field = await formFields(c.req.raw);
    const next = returnPath(field("next"), c.req.url);
    if (!(await isAdminSecret(field("password"), c.env)))
      return c.html(
        loginPage(c.req.url, next, "Incorrect password. Please try again."),
        401,
      );
    await startAdminSession(c);
    return c.redirect(next, 303);
  },
);

// Signing out also works after expiry, and never relies on a browser auth cache.
consoleRoutes.post("/logout", (c) => {
  endAdminSession(c);
  return c.redirect("/admin/login", 303);
});

consoleRoutes.use("*", async (c, next) => {
  if (!(await hasAdminSession(c))) {
    const target =
      c.req.method === "GET" || c.req.method === "HEAD"
        ? returnPath(c.req.url, c.req.url)
        : "/admin";
    return c.redirect(
      target === "/admin"
        ? "/admin/login"
        : `/admin/login?next=${encodeURIComponent(target)}`,
      303,
    );
  }
  await next();
});

consoleRoutes.onError((error, c) => {
  if (error instanceof LitenodError) {
    const response = problem(error);
    response.headers.set("Content-Type", "text/html; charset=utf-8");
    return c.newResponse(
      errorPage(c.req.url, "Request could not be completed", error.message),
      response,
    );
  }
  console.error("console error", error);
  return c.html(
    errorPage(c.req.url, "Something went wrong", "Please try again."),
    500,
  );
});

const used = (value: string | null): string =>
  value === null ? "never used" : `used ${since(value)}`;

function requestRows(requests: ApprovalRecord[]): string {
  return (
    requests
      .map(
        (request) =>
          `<li><a class="name blob link" href="/admin/requests/${request.id}">${escapeHtml(request.pr)}</a><span class="meta">${escapeHtml(request.person_label)} · ${outcome(request.outcome)}${request.answers.ci_exception ? " · CI not green" : ""} · ${since(request.created_at)}</span></li>`,
      )
      .join("") || '<li class="empty">No approval requests yet.</li>'
  );
}

function connectionPanel(check: ConnectionCheck | null): string {
  const stale =
    check !== null && Date.now() - Date.parse(check.checked_at) > 5 * 60_000;
  const label =
    check === null
      ? "Not checked yet"
      : stale
        ? "Check again for current status"
        : check.state === "connected"
          ? "Last check passed"
          : "Last check failed";
  const state = check === null || stale ? "unknown" : check.state;
  const detail =
    check === null
      ? "Check the configured connection to GitHub."
      : check.detail;
  const metadata =
    check === null
      ? ""
      : `<p class="note">Checked <time datetime="${escapeHtml(check.checked_at)}" title="${escapeHtml(check.checked_at)}">${new Date(check.checked_at).toLocaleString("en-GB", { year: "numeric", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "UTC" })} UTC</time> · ${check.duration_ms.toLocaleString("en-US")} ms${stale ? " · Result may be out of date" : ""}</p>`;
  return `<section id="connection" aria-labelledby="connection-title"><div class="connection-heading"><h2 id="connection-title">Connection</h2><form method="post" action="/admin/connection/check"><button class="quiet" type="submit">Check now</button></form></div><div class="connection-result"><p class="connection-status ${state}">${label}</p><p>${escapeHtml(detail)}</p>${metadata}</div><p class="note">Checks connectivity and GitHub sign-in, not permission to approve every repository.</p></section>`;
}

consoleRoutes.post("/connection/check", async (c) => {
  await new AdminSession(c.env).checkConnection();
  return c.redirect("/admin#connection", 303);
});

consoleRoutes.get("/", async (c) => {
  const session = new AdminSession(c.env);
  const [people, requests, connection] = await Promise.all([
    session.listPeople(),
    session.listRequests(),
    session.connection(),
  ]);
  const { approver } = settings(c.env);
  const personRows =
    people
      .map((person) => {
        const label = escapeHtml(person.label);
        const id = escapeHtml(person.id);
        return `<li><span class="name">${label}</span><span class="meta">@${escapeHtml(person.github_login)} · <code>${id}</code> · ${used(person.last_used_at)}</span><a class="remove" href="/admin/people/${id}/revoke" aria-label="Revoke ${label}">Revoke</a></li>`;
      })
      .join("") ||
    `<li class="empty">No links yet. Create one for each person who may get pull requests approved by ${escapeHtml(approver)}.</li>`;
  return c.html(
    adminPage(
      c.req.url,
      "Admin",
      `${connectionPanel(connection)}<section aria-labelledby="people"><h2 id="people">People</h2><form class="add" method="post" action="/admin/people"><input name="label" aria-label="Name" placeholder="Name" maxlength="64" autocomplete="off" required><input name="github_login" aria-label="GitHub login" placeholder="GitHub login" maxlength="40" pattern="@?[A-Za-z0-9][A-Za-z0-9\\-]{0,38}" autocomplete="off" autocapitalize="off" spellcheck="false" required><button type="submit">Create link</button></form><ul>${personRows}</ul></section>
<section aria-labelledby="requests"><h2 id="requests">Recent requests</h2><ul>${requestRows(requests)}</ul></section>`,
    ),
  );
});

consoleRoutes.post("/people", async (c) => {
  const field = await formFields(c.req.raw);
  const { person, key } = await new AdminSession(c.env).createPerson(
    field("label"),
    field("github_login"),
  );
  const { approver } = settings(c.env);
  const label = escapeHtml(person.label);
  return c.html(
    adminPage(
      c.req.url,
      `Link for ${person.label}`,
      `<h1>Link for ${label}</h1><p>Send this to ${label} privately. Anyone with it can get pull requests opened by <strong>@${escapeHtml(person.github_login)}</strong> approved as ${escapeHtml(approver)}. Copy it now, it will not be shown again.</p><pre class="command">${escapeHtml(personLink(c.req.url, key))}</pre><p class="note">Lost it? Revoke ${label} and create a new link.</p><div class="actions"><a class="button" href="/admin">Done</a></div>`,
    ),
  );
});

async function findPerson(env: Env, id: string) {
  const person = (await new AdminSession(env).listPeople()).find(
    (candidate) => candidate.id === id,
  );
  if (!person) throw new LitenodError("NOT_FOUND", "Person not found");
  return person;
}

consoleRoutes.get("/people/:id/revoke", async (c) => {
  const person = await findPerson(c.env, c.req.param("id"));
  const label = escapeHtml(person.label);
  return c.html(
    adminPage(
      c.req.url,
      `Revoke ${person.label}`,
      `<h1>Revoke ${label}?</h1><p>Their link and installed skill stop working immediately. Past requests stay in the log. You can create a new link later.</p><form class="actions" method="post" action="/admin/people/${escapeHtml(person.id)}/revoke"><button class="danger" type="submit">Revoke link</button><a class="button quiet" href="/admin">Cancel</a></form>`,
    ),
  );
});

consoleRoutes.post("/people/:id/revoke", async (c) => {
  await new AdminSession(c.env).revokePerson(c.req.param("id"));
  return c.redirect("/admin", 303);
});

consoleRoutes.get("/requests/:id", async (c) => {
  const request = await new AdminSession(c.env).getRequest(c.req.param("id"));
  const [repo, number] = request.pr.split("#");
  const review = request.review_url
    ? ` · <a class="link" href="${escapeHtml(request.review_url)}" rel="noreferrer">View review</a>`
    : "";
  const answers = (Object.keys(QUESTIONS) as (keyof typeof QUESTIONS)[])
    .map(
      (key) =>
        `<dt>${QUESTIONS[key]}</dt><dd>${escapeHtml(request.answers[key])}</dd>`,
    )
    .join("");
  const ciAnswer = request.answers.ci_exception
    ? `<dt>${CI_QUESTION}</dt><dd>${escapeHtml(request.answers.ci_exception)}</dd>`
    : "";
  return c.html(
    adminPage(
      c.req.url,
      request.pr,
      `<section><h1><a class="blob" href="https://github.com/${escapeHtml(repo ?? "")}/pull/${escapeHtml(number ?? "")}" rel="noreferrer">${escapeHtml(request.pr)}</a></h1><p>${outcome(request.outcome)} · ${escapeHtml(request.person_label)} (@${escapeHtml(request.github_login)}) · ${since(request.created_at)} · <code class="blob">${escapeHtml(request.head_sha.slice(0, 7))}</code>${review}</p>${(request.outcome === "approved" || request.outcome === "already_approved") && !request.answers.ci_exception ? "" : `<p class="note">${escapeHtml(request.detail)}</p>`}</section>
<section aria-labelledby="answers"><h2 id="answers">Answers</h2><dl>${answers}${ciAnswer}<dt>Confidence</dt><dd>${confidenceLabel(request.answers.confidence)}</dd></dl></section><div class="actions"><a class="button quiet" href="/admin">Back to admin</a></div>`,
    ),
  );
});
