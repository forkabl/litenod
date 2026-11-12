// Secrets, kept out of wrangler.jsonc because a "secrets" list there limits
// local dev to the listed names. GitHub is reached either directly with
// GITHUB_TOKEN, or through a litenod proxy with the Access service token
// (see proxy/server.mjs).
interface Env {
  ADMIN_SECRET: string;
  GITHUB_TOKEN?: string;
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
}
