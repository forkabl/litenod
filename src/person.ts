// The page behind each person's secret link: check a pull request, answer the
// questionnaire, get it approved. The key in the path is the only credential.

import { Hono } from "hono";
import { personSession } from "./auth";
import { outcome } from "./console";
import {
  CONFIDENCE,
  CONFIDENCE_REQUIRED,
  LIMITS,
  LitenodError,
  type PullRef,
  parsePull,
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
import { problem } from "./http/problem";
import { installCommand } from "./install";
import type { Check, Evaluation } from "./service";
import { settings } from "./settings";

type Bindings = { Bindings: Env };
export const personRoutes = new Hono<Bindings>();

const home = (key: string): string => `/p/${key}`;

function personPage(
  url: string,
  key: string | null,
  title: string,
  content: string,
): string {
  return page(title, hostOf(url), key ? home(key) : null, content);
}

function messagePage(
  url: string,
  key: string | null,
  title: string,
  message: string,
  actions: string,
): string {
  return personPage(
    url,
    key,
    title,
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${actions ? `<div class="actions">${actions}</div>` : ""}`,
  );
}

const backButton = (key: string, label = "Back"): string =>
  `<a class="button quiet" href="${home(key)}">${label}</a>`;

function checkList(checks: Check[]): string {
  return `<ul class="checks">${checks
    .map(
      (check) =>
        `<li class="${check.ok ? "passed" : "failed"}"><span class="mark" aria-label="${check.ok ? "Passed" : "Failed"}">${check.ok ? "✓" : "✗"}</span><span class="name">${escapeHtml(check.detail)}</span></li>`,
    )
    .join("")}</ul>`;
}

function prHeading(pr: Evaluation["pr"]): string {
  const title = pr.title
    ? `<p>${escapeHtml(pr.title)}</p>`
    : "<p>Details are hidden because you did not open this pull request.</p>";
  return `<section><h1><a class="blob" href="${escapeHtml(pr.url)}" rel="noreferrer">${escapeHtml(pr.name)}</a></h1>${title}</section>`;
}

type Values = Partial<
  Record<keyof typeof QUESTIONS | "confidence" | "pr_number", string>
>;

function questionnaire(
  key: string,
  ref: PullRef,
  sha: string,
  approver: string,
  values: Values = {},
): string {
  const pr = `${ref.owner}/${ref.repo}#${ref.number}`;
  const hints: Record<keyof typeof QUESTIONS, string> = {
    what: "The behaviour change, in your own words.",
    why_safe: `What limits the risk, and why ${approver} does not need to read the diff.`,
    testing: "What you ran or tried, and what you saw.",
  };
  const fields = (Object.keys(QUESTIONS) as (keyof typeof QUESTIONS)[])
    .map(
      (name) =>
        `<div class="field"><label for="${name}">${QUESTIONS[name]}</label><textarea id="${name}" name="${name}" minlength="${LIMITS.answerMin}" maxlength="${LIMITS.answerMax}" aria-describedby="${name}-hint" required>${escapeHtml(values[name] ?? "")}</textarea><p class="hint" id="${name}-hint">${escapeHtml(hints[name])}</p></div>`,
    )
    .join("");
  const choices = CONFIDENCE.map((label, index) => {
    const value = String(index + 1);
    return `<label><input type="radio" name="confidence" value="${value}"${values.confidence === value ? " checked" : ""} required>${label}</label>`;
  }).join("");
  return `<form method="post" action="${home(key)}/approve"><input type="hidden" name="pr" value="${escapeHtml(pr)}"><input type="hidden" name="head_sha" value="${escapeHtml(sha)}">${fields}<fieldset><legend>How confident are you that this is safe to merge?</legend><div class="choices">${choices}</div><p class="hint note">Anything below ${CONFIDENCE[CONFIDENCE_REQUIRED - 1]?.toLowerCase()} is not approved.</p></fieldset><div class="field"><label for="pr_number">Type the pull request number to confirm</label><input id="pr_number" name="pr_number" inputmode="numeric" pattern="${ref.number}" autocomplete="off" value="${escapeHtml(values.pr_number ?? "")}" required></div><div class="actions"><button type="submit">Approve as ${escapeHtml(approver)}</button>${backButton(key, "Cancel")}</div></form>`;
}

personRoutes.use("/:key/*", async (c, next) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    c.header(name, value);
  if (
    c.req.method !== "GET" &&
    c.req.method !== "HEAD" &&
    !isSameOrigin(c.req.raw)
  ) {
    return c.html(
      messagePage(
        c.req.url,
        null,
        "Submission blocked",
        "A same-origin form submission is required.",
        "",
      ),
      403,
    );
  }
  await next();
  for (const [name, value] of Object.entries(SECURITY_HEADERS))
    c.header(name, value);
});

personRoutes.onError((error, c) => {
  const key = c.req.param("key") ?? null;
  if (error instanceof LitenodError) {
    const response = problem(error);
    response.headers.set("Content-Type", "text/html; charset=utf-8");
    const unknown =
      error.code === "NOT_FOUND" && error.message === "Unknown or revoked link";
    return c.newResponse(
      unknown
        ? messagePage(
            c.req.url,
            null,
            "Link not found",
            `This link is invalid or was revoked. Ask ${settings(c.env).approver} for a new one.`,
            "",
          )
        : messagePage(
            c.req.url,
            key,
            "Request could not be completed",
            error.message,
            key ? backButton(key) : "",
          ),
      response,
    );
  }
  console.error("person page error", error);
  return c.html(
    messagePage(
      c.req.url,
      key,
      "Something went wrong",
      "Please try again.",
      key ? backButton(key) : "",
    ),
    500,
  );
});

personRoutes.get("/:key", async (c) => {
  const key = c.req.param("key");
  const session = await personSession(key, c.env);
  const { approver, skill } = settings(c.env);
  const { person } = session;
  const requests = await session.requests();
  const rows =
    requests
      .map(
        (request) =>
          `<li><span class="name blob">${escapeHtml(request.pr)}</span><span class="meta">${outcome(request.outcome)} · ${since(request.created_at)}</span>${request.review_url ? `<a class="link" href="${escapeHtml(request.review_url)}" rel="noreferrer">Review</a>` : ""}</li>`,
      )
      .join("") || '<li class="empty">No requests yet.</li>';
  return c.html(
    personPage(
      c.req.url,
      key,
      `Approval by ${approver}`,
      `<section><h1>Get a pull request approved by ${escapeHtml(approver)}</h1><p>Hi ${escapeHtml(person.label)}. Paste a pull request you opened as <strong>@${escapeHtml(person.github_login)}</strong>. Litenod checks it, asks you a few questions, and approves it as ${escapeHtml(approver)}.</p><form class="add spaced" method="get" action="${home(key)}/check"><input name="pr" aria-label="Pull request URL" placeholder="https://github.com/owner/repo/pull/123" autocomplete="off" required><button type="submit">Check</button></form></section>
<section aria-labelledby="agent"><h2 id="agent">From your agent</h2><p>Install the <code class="blob">${escapeHtml(skill)}</code> skill for Claude Code and Codex, then ask your agent to get the current branch's pull request approved by ${escapeHtml(approver)}.</p><pre class="command">${escapeHtml(installCommand(c.req.url, key))}</pre><p class="note">It contains your key. Start the line with a space to keep it out of shell history (needs <code>HISTCONTROL=ignorespace</code>).</p></section>
<section aria-labelledby="history"><h2 id="history">Your requests</h2><ul>${rows}</ul></section>`,
    ),
  );
});

personRoutes.get("/:key/check", async (c) => {
  const key = c.req.param("key");
  const session = await personSession(key, c.env);
  const { approver } = settings(c.env);
  const input = c.req.query("pr") ?? "";
  const parsed = parsePull(input);
  if (!parsed.ok) {
    return c.html(
      messagePage(
        c.req.url,
        key,
        "Not a pull request",
        parsed.error.message,
        backButton(key),
      ),
      400,
    );
  }
  const evaluation = await session.evaluate(input);
  const again = `<a class="button" href="${home(key)}/check?pr=${encodeURIComponent(evaluation.pr.url)}">Check again</a>`;
  let next: string;
  if (evaluation.status === "ready" && evaluation.head_sha) {
    next = `<section aria-labelledby="questions"><h2 id="questions">Questions</h2><p>All checks passed. Answer honestly: ${escapeHtml(approver)} reads these instead of the diff, and they are posted with the approval.</p>${questionnaire(key, parsed.value, evaluation.head_sha, approver)}</section>`;
  } else if (evaluation.status === "already_approved") {
    next = `<p class="spaced">${escapeHtml(approver)} already approved this commit. Nothing else to do.</p><div class="actions">${evaluation.review_url ? `<a class="button" href="${escapeHtml(evaluation.review_url)}" rel="noreferrer">View review</a>` : ""}${backButton(key, "Done")}</div>`;
  } else {
    next = `<p class="spaced">Fix the failing checks, then check again.</p><div class="actions">${again}${backButton(key)}</div>`;
  }
  return c.html(
    personPage(
      c.req.url,
      key,
      evaluation.pr.name,
      `${prHeading(evaluation.pr)}<section aria-labelledby="checks"><h2 id="checks">Checks</h2>${checkList(evaluation.checks)}</section>${next}`,
    ),
  );
});

personRoutes.post("/:key/approve", async (c) => {
  const key = c.req.param("key");
  const session = await personSession(key, c.env);
  const { approver } = settings(c.env);
  const field = await formFields(c.req.raw);
  const values = {
    what: field("what"),
    why_safe: field("why_safe"),
    testing: field("testing"),
    confidence: field("confidence"),
    pr_number: field("pr_number"),
  };
  const pr = field("pr");
  const sha = field("head_sha");
  try {
    const approval = await session.approve({ ...values, pr, head_sha: sha });
    const done =
      approval.outcome === "approved"
        ? `${approver} approved ${approval.pr.name} at ${approval.head_sha.slice(0, 7)}.`
        : `${approver} had already approved ${approval.pr.name} at ${approval.head_sha.slice(0, 7)}.`;
    return c.html(
      personPage(
        c.req.url,
        key,
        "Approved",
        `<h1>Approved</h1><p>${escapeHtml(done)} New commits need a new approval.</p><div class="actions"><a class="button" href="${escapeHtml(approval.review_url)}" rel="noreferrer">View review</a>${backButton(key, "Done")}</div>`,
      ),
      approval.outcome === "approved" ? 201 : 200,
    );
  } catch (error) {
    if (!(error instanceof LitenodError)) throw error;
    const ref = parsePull(pr);
    if (error.code === "INVALID" && ref.ok && /^[0-9a-f]{40}$/.test(sha)) {
      return c.html(
        personPage(
          c.req.url,
          key,
          `${ref.value.owner}/${ref.value.repo}#${ref.value.number}`,
          `<h1>${escapeHtml(`${ref.value.owner}/${ref.value.repo}#${ref.value.number}`)}</h1><p class="notice" role="alert">${escapeHtml(error.message)}</p>${questionnaire(key, ref.value, sha, approver, values)}`,
        ),
        400,
      );
    }
    if (error.code === "CHECKS_FAILED" || error.code === "NOT_CONFIDENT") {
      const checks = (error.extra.checks as Check[] | undefined) ?? [];
      const again = ref.ok
        ? `<a class="button" href="${home(key)}/check?pr=${encodeURIComponent(pr)}">Check again</a>`
        : "";
      return c.html(
        personPage(
          c.req.url,
          key,
          "Not approved",
          `<h1>Not approved</h1><p>${escapeHtml(error.code === "NOT_CONFIDENT" ? error.message : "Some checks no longer pass.")}</p>${checks.length > 0 ? `<section aria-labelledby="checks" class="spaced"><h2 id="checks">Checks</h2>${checkList(checks)}</section>` : ""}<div class="actions">${error.code === "CHECKS_FAILED" ? again : ""}${backButton(key)}</div>`,
        ),
        422,
      );
    }
    throw error;
  }
});
