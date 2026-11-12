// RFC 9457 problem details for every HTTP error.

import type { ErrorHandler, NotFoundHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type ErrorCode, LitenodError } from "../contracts";

const STATUS: Record<ErrorCode, [ContentfulStatusCode, string]> = {
  INVALID: [400, "Invalid request"],
  UNAUTHORIZED: [401, "Unauthorized"],
  NOT_FOUND: [404, "Not found"],
  ALREADY_EXISTS: [409, "Already exists"],
  UNSUPPORTED_MEDIA_TYPE: [415, "Unsupported media type"],
  CHECKS_FAILED: [422, "Checks failed"],
  NOT_CONFIDENT: [422, "Not confident enough"],
  UPSTREAM: [502, "GitHub request failed"],
};

export function problem(
  error: LitenodError,
  headers: Record<string, string> = {},
): Response {
  const [status, title] = STATUS[error.code];
  const body = {
    type: "about:blank",
    title,
    status,
    detail: error.message,
    code: error.code,
    ...error.extra,
  };
  const extra: Record<string, string> =
    error.code === "UNAUTHORIZED" && !("WWW-Authenticate" in headers)
      ? { "WWW-Authenticate": 'Bearer realm="litenod"' }
      : {};
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/problem+json",
      ...extra,
      ...headers,
    },
  });
}

export const onError: ErrorHandler = (error) => {
  if (error instanceof LitenodError) return problem(error);
  console.error("unhandled error", error);
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title: "Internal error",
      status: 500,
      code: "INTERNAL",
    }),
    { status: 500, headers: { "Content-Type": "application/problem+json" } },
  );
};

export const notFound: NotFoundHandler = () =>
  problem(new LitenodError("NOT_FOUND", "No such route"));
