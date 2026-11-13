export interface Settings {
  approver: string;
  skill: string; // <approver>-approval, a valid skill and directory name
  maxChangedLines: number | null;
  blockedPaths: string[];
}

export function settings(env: Env): Settings {
  const approver = env.APPROVER_NAME?.trim() || "Approver";
  const slug =
    approver
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "approver";
  const limit = env.MAX_CHANGED_LINES?.trim() ?? "";
  const max = Number(limit);
  return {
    approver,
    skill: `${slug}-approval`,
    maxChangedLines:
      limit !== "" && Number.isSafeInteger(max) && max > 0 ? max : null,
    blockedPaths: (env.BLOCKED_PATHS ?? "")
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean),
  };
}
