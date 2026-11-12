// Shared types and rules. Durable Objects return Result values instead of
// throwing, because custom error classes do not survive JS RPC.

export const LIMITS = {
  labelMax: 64,
  answerMin: 30,
  answerMax: 2000,
  requestsShown: 50,
} as const;

export type ErrorCode =
  | "INVALID"
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "ALREADY_EXISTS"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "CHECKS_FAILED"
  | "NOT_CONFIDENT"
  | "UPSTREAM";

export interface ErrorBody {
  code: ErrorCode;
  message: string;
}

export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: ErrorBody };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T = never>(
  code: ErrorCode,
  message: string,
): Result<T> => ({
  ok: false,
  error: { code, message },
});

export class LitenodError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "LitenodError";
  }
}

export function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw new LitenodError(result.error.code, result.error.message);
}

// People and requests

/** Someone with a secret link. The link's key is stored only as a SHA-256 hash. */
export type Person = {
  id: string; // 16 hex characters, unrelated to the key
  label: string;
  github_login: string;
  created_at: string;
  last_used_at: string | null;
};

export type Outcome =
  | "approved"
  | "already_approved"
  | "checks_failed"
  | "not_confident"
  | "github_error";

export interface Answers {
  what: string;
  why_safe: string;
  testing: string;
  confidence: number; // 1-5, see CONFIDENCE
  ci_exception?: string; // only when CI was not fully green, see CI_QUESTION
}

/** One approval request, kept as an audit record whatever its outcome. */
export interface ApprovalRecord {
  id: number;
  person_id: string;
  person_label: string;
  github_login: string;
  pr: string; // owner/repo#number
  head_sha: string;
  answers: Answers;
  outcome: Outcome;
  detail: string;
  review_url: string | null;
  created_at: string;
}

// Questionnaire

export const QUESTIONS = {
  what: "What does this change do?",
  why_safe: "Why is it safe to merge without a full review?",
  testing: "How did you test it?",
} as const;

/** Asked only when CI is not fully green, which does not block approval on its own. */
export const CI_QUESTION =
  "CI isn't fully green. Why is it safe to approve anyway?";

export function checkCiException(value: unknown): Result<string> {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length >= LIMITS.answerMin && text.length <= LIMITS.answerMax
    ? ok(text)
    : fail(
        "INVALID",
        `"${CI_QUESTION}" needs an answer of ${LIMITS.answerMin}-${LIMITS.answerMax} characters`,
      );
}

export const CONFIDENCE = [
  "Not confident",
  "Slightly confident",
  "Moderately confident",
  "Very confident",
  "Completely confident",
] as const;

/** Labels for confidence 1-5. */
export const confidenceLabel = (value: number): string =>
  CONFIDENCE[value - 1] ?? "Unknown";

/** The lowest confidence that can be approved: "Very confident". */
export const CONFIDENCE_REQUIRED = 4;

// Validation

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const KEY = /^ln_[A-Za-z0-9_-]{22}$/;
const NAME_PART = "[A-Za-z0-9_.-]+";
const PR_URL = new RegExp(
  `^https://github\\.com/(${NAME_PART})/(${NAME_PART})/pull/([1-9][0-9]{0,9})(?:[/?#].*)?$`,
);
const PR_SHORT = new RegExp(
  `^(${NAME_PART})/(${NAME_PART})#([1-9][0-9]{0,9})$`,
);

export function checkLabel(label: string): Result<string> {
  const trimmed = label.trim();
  return trimmed.length > 0 && trimmed.length <= LIMITS.labelMax
    ? ok(trimmed)
    : fail("INVALID", `Names are 1-${LIMITS.labelMax} characters`);
}

export function checkLogin(login: string): Result<string> {
  const trimmed = login.trim().replace(/^@/, "");
  return LOGIN.test(trimmed)
    ? ok(trimmed)
    : fail("INVALID", "That is not a valid GitHub login");
}

export const isKey = (key: string): boolean => KEY.test(key);

export interface PullRef {
  owner: string;
  repo: string;
  number: number;
}

export const pullName = (ref: PullRef): string =>
  `${ref.owner}/${ref.repo}#${ref.number}`;
export const pullUrl = (ref: PullRef): string =>
  `https://github.com/${ref.owner}/${ref.repo}/pull/${ref.number}`;

/** Accepts a pull request URL or owner/repo#number. */
export function parsePull(input: string): Result<PullRef> {
  const text = input.trim();
  const match = PR_URL.exec(text) ?? PR_SHORT.exec(text);
  if (!match?.[1] || !match[2] || !match[3]) {
    return fail(
      "INVALID",
      "Enter a pull request URL like https://github.com/owner/repo/pull/123",
    );
  }
  return ok({ owner: match[1], repo: match[2], number: Number(match[3]) });
}

/** Validates questionnaire answers against the pull request they confirm. */
export function checkAnswers(
  input: {
    what: unknown;
    why_safe: unknown;
    testing: unknown;
    confidence: unknown;
    pr_number: unknown;
  },
  ref: PullRef,
): Result<Answers> {
  const texts: Record<string, string> = {};
  for (const key of Object.keys(QUESTIONS) as (keyof typeof QUESTIONS)[]) {
    const value = input[key];
    const text = typeof value === "string" ? value.trim() : "";
    if (text.length < LIMITS.answerMin || text.length > LIMITS.answerMax) {
      return fail(
        "INVALID",
        `"${QUESTIONS[key]}" needs an answer of ${LIMITS.answerMin}-${LIMITS.answerMax} characters`,
      );
    }
    texts[key] = text;
  }
  const confidence = Number(input.confidence);
  if (
    input.confidence === "" ||
    input.confidence === null ||
    !Number.isInteger(confidence) ||
    confidence < 1 ||
    confidence > CONFIDENCE.length
  ) {
    return fail(
      "INVALID",
      `Choose a confidence from 1 to ${CONFIDENCE.length}`,
    );
  }
  if (String(input.pr_number ?? "").trim() !== String(ref.number)) {
    return fail(
      "INVALID",
      `Type the pull request number (${ref.number}) to confirm`,
    );
  }
  return ok({
    what: texts.what ?? "",
    why_safe: texts.why_safe ?? "",
    testing: texts.testing ?? "",
    confidence,
  });
}
