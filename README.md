# Litenod

Let a few trusted people get their pull requests approved by you without reviewing each one by hand. Deploy it once to your own Cloudflare account, give each person a secret link, and Litenod approves their pull requests as you once automatic checks pass and they answer a short questionnaire.

Approvals are posted with your GitHub token, so they appear as your own reviews. Make sure that fits your organization's review policy before pointing it at production repositories.

## How it works

1. You create a link for a person in the admin console. Each link is tied to one GitHub login.
2. They open it, paste a pull request, and Litenod checks it on the server:
   - they opened it;
   - it is open and not a draft;
   - CI on the head commit (every check run and commit status). CI that is failing, still running, or missing does not block, but then they must explain why it is safe anyway, and the approval lists which checks were not green;
   - optionally, it stays under a changed-lines limit and touches no protected paths.
3. They answer what the change does, why it is safe without a full review, and how they tested it, confirm they are very confident, and type the pull request number.
4. Litenod re-runs the checks and approves exactly the commit they checked. The answers are posted with the approval and kept in an audit log.

Their page also offers a one-line install for a Claude Code and Codex skill named after you (for example `arham-approval`), so they can ask their agent to "get this approved by Arham".

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/forkabl/litenod)

The deploy flow asks for:

- `ADMIN_SECRET`: the password for the admin console. Use a long random string, for example the output of `openssl rand -base64 32`.
- `GITHUB_TOKEN`: your personal access token with `repo` scope. If your organization uses SAML SSO, authorize the token for it. To use your own machine instead, see below.
- `APPROVER_NAME`: your name as people should see it. It also names their skill (`<name>-approval`).

Or from a checkout:

```sh
npm ci
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put GITHUB_TOKEN
npm run deploy
```

Set `APPROVER_NAME`, and optionally `MAX_CHANGED_LINES` and `BLOCKED_PATHS` (comma-separated path prefixes such as `.github/workflows/`), in `wrangler.jsonc` or the Cloudflare dashboard.

## Approve through your own machine (optional)

If your organization will not approve a token, litenod can reach GitHub through `proxy/server.mjs` on a machine where `gh` is logged in as you, such as an always-on Mac. The proxy forwards only the seven calls litenod makes (six reads and posting an approving review), only for repositories you allow, and only for requests carrying a valid Cloudflare Access service token. Your GitHub token never leaves that machine.

1. Run a Cloudflare Tunnel on the machine, and create a self-hosted Access application for a hostname such as `gh.example.com`, with a single Service Auth policy for a service token.
2. Install the proxy as a boot-time service: `sudo ACCESS_TEAM_URL=https://<team>.cloudflareaccess.com ACCESS_AUD=<aud tag> ACCESS_CLIENT_ID=<service token client id> ALLOWED_REPOS='owner/*' sh proxy/install.sh`. It only accepts that one service token, even if the Access policy later admits others.
3. Route the hostname on the tunnel to `http://localhost:8788`.
4. In litenod, set `GITHUB_API_URL` to `https://gh.example.com`, set the `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` secrets, and delete `GITHUB_TOKEN`.

## Give someone a link

1. Open `https://<your-worker>/admin` and sign in with any user name and your `ADMIN_SECRET`.
2. Enter their name and GitHub login and click **Create link**.
3. Send them the link privately. It is shown once. Revoking it in the console stops their link and skill immediately.

## API

The skill uses the same key as a Bearer token:

- `GET /v1/me`: who the key belongs to and the questionnaire rules.
- `POST /v1/checks` with `{"pr": "<url>"}`: runs the checks. `status` is `ready`, `failed` or `already_approved`; `needs_ci_explanation` is true when CI is not fully green.
- `POST /v1/approvals` with `pr`, `head_sha`, `pr_number`, `what`, `why_safe`, `testing`, `confidence` (1-5, at least 4) and, when CI is not fully green, `ci_exception`: approves `head_sha` if it is still the head and every blocking check passes.

Errors are RFC 9457 problem details with a `code`, and failed checks under `checks`.

## Develop

Node comes from the workspace's mise configuration.

```sh
npm ci
npm run check   # format, lint, types
npm run e2e     # end-to-end checks against an isolated local Worker and a fake GitHub
```

Set `E2E_SCREENSHOTS=<dir>` to keep desktop and mobile screenshots from the browser check.

To check a deployment against the real GitHub, set `LITENOD_URL`, `LITENOD_ADMIN_SECRET`, `LITENOD_E2E_LOGIN`, `LITENOD_E2E_OWN_PR` (opened by that login) and `LITENOD_E2E_OTHER_PR` (opened by someone else), then run `npm run e2e:production`. It creates a temporary link and revokes it at the end; it only requests an approval with `LITENOD_E2E_APPROVE=1`.
