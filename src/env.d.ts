// Secrets and settings, kept out of wrangler.jsonc: a "secrets" list there
// limits local dev to the listed names, and settings in "vars" would be the
// same for every deployment of this repository. Set them on the Worker (the
// Deploy button asks for those in .dev.vars.example); wrangler.jsonc has
// keep_vars, so deploys keep them. GitHub is reached either directly with
// GITHUB_TOKEN, or through a litenod proxy at GITHUB_API_URL with the Access
// service token (see proxy/server.mjs).
interface Env {
  ADMIN_SECRET: string;
  APPROVER_NAME?: string;
  GITHUB_TOKEN?: string;
  GITHUB_API_URL?: string; // default https://api.github.com
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  MAX_CHANGED_LINES?: string; // empty disables the limit
  BLOCKED_PATHS?: string; // comma-separated path prefixes
}
