import { LitenodError } from "../contracts";

/** The request's JSON object body. */
export async function jsonBody(
  request: Request,
): Promise<Record<string, unknown>> {
  const mediaType = request.headers
    .get("Content-Type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    throw new LitenodError(
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json",
    );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new LitenodError("INVALID", "A valid JSON object is required");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new LitenodError("INVALID", "A valid JSON object is required");
  }
  return body as Record<string, unknown>;
}

export function stringField(
  body: Record<string, unknown>,
  key: string,
): string {
  const value = body[key];
  if (typeof value !== "string")
    throw new LitenodError("INVALID", `${key} must be a string`);
  return value;
}
