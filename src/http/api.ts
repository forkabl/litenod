// The API the agent skill calls, authenticated with the person's key as a Bearer token.

import { Hono } from "hono";
import { bearerPersonSession } from "../auth";
import {
  CI_QUESTION,
  CONFIDENCE,
  CONFIDENCE_REQUIRED,
  LIMITS,
  QUESTIONS,
} from "../contracts";
import { settings } from "../settings";
import { jsonBody } from "./json";

export const apiRoutes = new Hono<{ Bindings: Env }>();

apiRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
apiRoutes.get("/me", async (c) => {
  const { person } = await bearerPersonSession(c.req.raw, c.env);
  const { approver, skill } = settings(c.env);
  return c.json({
    person: { label: person.label, github_login: person.github_login },
    approver,
    skill,
    questions: QUESTIONS,
    ci_question: CI_QUESTION,
    answer_length: { min: LIMITS.answerMin, max: LIMITS.answerMax },
    confidence: {
      scale: CONFIDENCE.map((label, index) => ({ value: index + 1, label })),
      required: CONFIDENCE_REQUIRED,
    },
  });
});
apiRoutes.post("/checks", async (c) => {
  const session = await bearerPersonSession(c.req.raw, c.env);
  const body = await jsonBody(c.req.raw);
  return c.json(await session.evaluate(body.pr));
});
apiRoutes.post("/approvals", async (c) => {
  const session = await bearerPersonSession(c.req.raw, c.env);
  const body = await jsonBody(c.req.raw);
  const approval = await session.approve({
    pr: body.pr,
    head_sha: body.head_sha,
    what: body.what,
    why_safe: body.why_safe,
    testing: body.testing,
    confidence: body.confidence,
    pr_number: body.pr_number,
    ci_exception: body.ci_exception,
  });
  return c.json(approval, approval.outcome === "approved" ? 201 : 200);
});
