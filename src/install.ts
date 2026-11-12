import { Hono } from "hono";
import { LIMITS } from "./contracts";
import { settings } from "./settings";
import installTemplate from "./skill/install.sh";
import helperTemplate from "./skill/litenod.sh";
import skillTemplate from "./skill/SKILL.md";

export const installRoutes = new Hono<{ Bindings: Env }>();

const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, "'\\''")}'`;

/** Fills {{name}} placeholders in one pass, so inserted text is never re-expanded. */
const render = (template: string, values: Record<string, string>): string =>
  template.replace(
    /\{\{(\w+)\}\}/g,
    (match, name: string) => values[name] ?? match,
  );

export const installCommand = (requestUrl: string, key: string): string =>
  `curl -fsSL ${new URL(requestUrl).origin}/install.sh | sh -s -- ${key}`;

export function installScript(env: Env, origin: string): string {
  const { approver, skill } = settings(env);
  const skillMd = render(skillTemplate, {
    skill,
    approver: approver.replace(/[\r\n]/g, " "),
    answer_min: String(LIMITS.answerMin),
    answer_max: String(LIMITS.answerMax),
  }).trimEnd();
  const helper = render(helperTemplate, {
    origin: shellQuote(origin),
    skill: shellQuote(skill),
  }).trimEnd();
  return render(installTemplate, {
    origin: shellQuote(origin),
    skill: shellQuote(skill),
    approver: shellQuote(approver),
    skill_md: skillMd,
    helper,
  });
}

installRoutes.get("/install.sh", (c) => {
  c.header("Cache-Control", "no-store");
  return c.body(installScript(c.env, new URL(c.req.url).origin), 200, {
    "Content-Type": "text/plain; charset=utf-8",
  });
});
