// The one service layer. The JSON API and the person's pages both call these
// methods, so both surfaces share checks, validation and error codes. Methods
// throw LitenodError.

import type { ConnectionCheck } from "./connection";
import {
  type Answers,
  type ApprovalRecord,
  CI_QUESTION,
  CONFIDENCE_REQUIRED,
  checkAnswers,
  checkCiException,
  confidenceLabel,
  LitenodError,
  type Outcome,
  type Person,
  type PullRef,
  parsePull,
  pullName,
  pullUrl,
  QUESTIONS,
  unwrap,
} from "./contracts";
import { GitHub } from "./github";
import { settings } from "./settings";

export const ledger = (env: Env) =>
  env.LEDGER.get(env.LEDGER.idFromName("ledger"));

export interface Check {
  name: "author" | "open" | "ci" | "size" | "paths" | "approval" | "head";
  ok: boolean;
  blocking: boolean; // false only for CI, which needs an explanation instead
  detail: string;
}

export interface Evaluation {
  pr: {
    owner: string;
    repo: string;
    number: number;
    name: string;
    url: string;
    title: string | null; // withheld unless the person opened the pull request
  };
  head_sha: string | null;
  status: "ready" | "failed" | "already_approved";
  checks: Check[];
  /** CI is not fully green, so approving needs an answer to CI_QUESTION. */
  needs_ci_explanation: boolean;
  review_url: string | null;
}

export interface ApprovalInput {
  pr: unknown;
  head_sha: unknown;
  what: unknown;
  why_safe: unknown;
  testing: unknown;
  confidence: unknown;
  pr_number: unknown;
  ci_exception: unknown;
}

export interface Approval {
  outcome: "approved" | "already_approved";
  pr: Evaluation["pr"];
  head_sha: string;
  review_url: string;
  checks: Check[];
}

const short = (sha: string): string => sha.slice(0, 7);
const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;
const listed = (items: string[], max = 5): string =>
  items.length <= max
    ? items.join(", ")
    : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;

function pullRef(input: unknown): PullRef {
  return unwrap(parsePull(typeof input === "string" ? input : ""));
}

// Answers are quoted, and mentions are broken so they cannot notify anyone as the approver.
const quote = (text: string): string =>
  text
    .replace(/@(?=[A-Za-z0-9])/g, "@​")
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");

/** What a person with a link can do. The caller has already verified their key. */
export class PersonSession {
  private readonly github: GitHub;

  constructor(
    private readonly env: Env,
    readonly person: Person,
  ) {
    this.github = new GitHub(env);
  }

  /** Runs every automatic check against the pull request's current head. */
  async evaluate(input: unknown): Promise<Evaluation> {
    return this.run(pullRef(input));
  }

  private async run(ref: PullRef): Promise<Evaluation> {
    const { approver, maxChangedLines, blockedPaths } = settings(this.env);
    const login = this.person.github_login;
    const pr = {
      ...ref,
      name: pullName(ref),
      url: pullUrl(ref),
      title: null as string | null,
    };
    const pull = await this.github.pull(ref);
    // Nothing about other people's pull requests is revealed, not even their author.
    if (pull.author.toLowerCase() !== login.toLowerCase()) {
      return {
        pr,
        head_sha: null,
        status: "failed",
        checks: [
          {
            name: "author",
            ok: false,
            blocking: true,
            detail: `Not opened by @${login}. You can only get your own pull requests approved.`,
          },
        ],
        needs_ci_explanation: false,
        review_url: null,
      };
    }
    pr.title = pull.title;
    const sha = pull.head_sha;
    const [ci, reviews, viewer, files] = await Promise.all([
      this.github.ci(ref, sha),
      this.github.reviews(ref),
      this.github.viewer(),
      blockedPaths.length > 0 ? this.github.files(ref) : Promise.resolve([]),
    ]);
    const checks: Check[] = [
      {
        name: "author",
        ok: true,
        blocking: true,
        detail: `Opened by @${login}`,
      },
      {
        name: "open",
        ok: pull.state === "open" && !pull.draft,
        blocking: true,
        detail: pull.merged
          ? "Already merged"
          : pull.state !== "open"
            ? "Closed"
            : pull.draft
              ? "Still a draft. Mark it ready for review first."
              : "Open and ready for review",
      },
    ];
    const failed = ci.filter((status) => status.state === "failed");
    const pending = ci.filter((status) => status.state === "pending");
    checks.push({
      name: "ci",
      ok: ci.length > 0 && failed.length === 0 && pending.length === 0,
      blocking: false,
      detail:
        ci.length === 0
          ? `No CI checks reported on ${short(sha)}`
          : failed.length > 0 || pending.length > 0
            ? [
                failed.length > 0
                  ? `Failed: ${listed(failed.map((status) => `${status.name} (${status.result})`))}.`
                  : "",
                pending.length > 0
                  ? `Still running: ${listed(pending.map((status) => status.name))}.`
                  : "",
              ]
                .filter(Boolean)
                .join(" ")
            : `${plural(ci.length, "CI check")} passed on ${short(sha)}`,
    });
    if (maxChangedLines !== null) {
      checks.push({
        name: "size",
        ok: pull.changed_lines <= maxChangedLines,
        blocking: true,
        detail:
          pull.changed_lines <= maxChangedLines
            ? `${plural(pull.changed_lines, "changed line")} (limit ${maxChangedLines})`
            : `${plural(pull.changed_lines, "changed line")}, over the limit of ${maxChangedLines}`,
      });
    }
    if (blockedPaths.length > 0) {
      const touched = files.filter((file) =>
        blockedPaths.some((prefix) => file.startsWith(prefix)),
      );
      checks.push({
        name: "paths",
        ok: touched.length === 0,
        blocking: true,
        detail:
          touched.length === 0
            ? "Touches no protected paths"
            : `Touches protected paths: ${listed(touched)}`,
      });
    }
    const existing = reviews.find(
      (review) =>
        review.state === "APPROVED" &&
        review.commit_id === sha &&
        review.author.toLowerCase() === viewer.toLowerCase(),
    );
    checks.push({
      name: "approval",
      ok: true,
      blocking: true,
      detail: existing
        ? `Already approved by ${approver} at ${short(sha)}`
        : `Not yet approved by ${approver} at ${short(sha)}`,
    });
    const blocked = checks.some((check) => check.blocking && !check.ok);
    return {
      pr,
      head_sha: sha,
      status: blocked ? "failed" : existing ? "already_approved" : "ready",
      checks,
      needs_ci_explanation: checks.some(
        (check) => check.name === "ci" && !check.ok,
      ),
      review_url: existing?.url ?? null,
    };
  }

  /**
   * Re-runs every check and approves exactly the head commit the answers were
   * given for. Every request that gets this far is recorded, whatever happens.
   */
  async approve(input: ApprovalInput): Promise<Approval> {
    const ref = pullRef(input.pr);
    const sha = typeof input.head_sha === "string" ? input.head_sha : "";
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new LitenodError(
        "INVALID",
        "head_sha must be the 40-character commit the checks passed on",
      );
    }
    const answers = unwrap(checkAnswers(input, ref));
    const record = (outcome: Outcome, detail: string, url: string | null) =>
      ledger(this.env).record({
        person_id: this.person.id,
        pr: pullName(ref),
        head_sha: sha,
        answers,
        outcome,
        detail,
        review_url: url,
      });
    const { approver } = settings(this.env);

    if (answers.confidence < CONFIDENCE_REQUIRED) {
      const detail = `${confidenceLabel(answers.confidence)} is not enough. Litenod only approves changes you are very confident in. Ask ${approver} for a full review instead.`;
      await record("not_confident", detail, null);
      throw new LitenodError("NOT_CONFIDENT", detail);
    }

    let evaluation: Evaluation;
    try {
      evaluation = await this.run(ref);
    } catch (error) {
      if (error instanceof LitenodError) {
        await record(
          error.code === "UPSTREAM" ? "github_error" : "checks_failed",
          error.message,
          null,
        );
      }
      throw error;
    }
    if (evaluation.head_sha !== null && evaluation.head_sha !== sha) {
      evaluation.status = "failed";
      evaluation.checks.unshift({
        name: "head",
        ok: false,
        blocking: true,
        detail: `New commits were pushed since you checked (${short(sha)} is now ${short(evaluation.head_sha)}). Check again.`,
      });
    }
    if (evaluation.status === "failed") {
      const detail = evaluation.checks
        .filter((check) => check.blocking && !check.ok)
        .map((check) => check.detail)
        .join(" ");
      await record("checks_failed", detail, null);
      throw new LitenodError("CHECKS_FAILED", detail, {
        checks: evaluation.checks,
      });
    }
    if (evaluation.status === "already_approved" && evaluation.review_url) {
      await record(
        "already_approved",
        `Already approved at ${short(sha)}`,
        evaluation.review_url,
      );
      return {
        outcome: "already_approved",
        pr: evaluation.pr,
        head_sha: sha,
        review_url: evaluation.review_url,
        checks: evaluation.checks,
      };
    }
    const ci = evaluation.checks.find((check) => check.name === "ci");
    if (evaluation.needs_ci_explanation) {
      const exception = checkCiException(input.ci_exception);
      if (!exception.ok) {
        throw new LitenodError(
          "INVALID",
          `CI isn't fully green on ${short(sha)} (${ci?.detail}). ${exception.error.message}.`,
          { needs_ci_explanation: true, checks: evaluation.checks },
        );
      }
      answers.ci_exception = exception.value;
    }
    if (!(await ledger(this.env).isActive(this.person.id))) {
      throw new LitenodError("UNAUTHORIZED", "This link was revoked");
    }
    let url: string;
    try {
      url = await this.github.approve(
        ref,
        sha,
        reviewBody(this.person.github_login, sha, answers, evaluation.checks),
      );
    } catch (error) {
      if (error instanceof LitenodError)
        await record("github_error", error.message, null);
      throw error;
    }
    await record(
      "approved",
      evaluation.needs_ci_explanation
        ? `Approved ${short(sha)} with CI not green: ${ci?.detail}`
        : `Approved ${short(sha)}`,
      url,
    );
    return {
      outcome: "approved",
      pr: evaluation.pr,
      head_sha: sha,
      review_url: url,
      checks: evaluation.checks,
    };
  }

  async requests(): Promise<ApprovalRecord[]> {
    return ledger(this.env).listRequests(this.person.id);
  }
}

function reviewBody(
  login: string,
  sha: string,
  answers: Answers,
  checks: Check[],
): string {
  return [
    `Requested by @${login} via litenod. Automatic checks at ${sha}:`,
    checks
      .filter((check) => check.name !== "approval")
      .map((check) => `- ${check.ok ? "✓" : "⚠️"} ${check.detail}`)
      .join("\n"),
    `**${QUESTIONS.what}**\n${quote(answers.what)}`,
    `**${QUESTIONS.why_safe}**\n${quote(answers.why_safe)}`,
    `**${QUESTIONS.testing}**\n${quote(answers.testing)}`,
    ...(answers.ci_exception
      ? [`**${CI_QUESTION}**\n${quote(answers.ci_exception)}`]
      : []),
    `**Confidence:** ${confidenceLabel(answers.confidence)}`,
  ].join("\n\n");
}

/** Operations available to the admin secret. The caller checks the secret first (see auth.ts). */
export class AdminSession {
  constructor(private readonly env: Env) {}

  async connection(): Promise<ConnectionCheck | null> {
    return ledger(this.env).connection();
  }

  async checkConnection(): Promise<ConnectionCheck> {
    return ledger(this.env).checkConnection();
  }

  async listPeople(): Promise<Person[]> {
    return ledger(this.env).listPeople();
  }

  async createPerson(
    label: string,
    login: string,
  ): Promise<{ person: Person; key: string }> {
    return unwrap(await ledger(this.env).createPerson(label, login));
  }

  async revokePerson(id: string): Promise<Person> {
    return unwrap(await ledger(this.env).revokePerson(id));
  }

  async listRequests(): Promise<ApprovalRecord[]> {
    return ledger(this.env).listRequests();
  }

  async getRequest(id: string): Promise<ApprovalRecord> {
    if (!/^[1-9][0-9]{0,15}$/.test(id))
      throw new LitenodError("NOT_FOUND", "Request not found");
    return unwrap(await ledger(this.env).getRequest(Number(id)));
  }
}
