# Litenod

Let a few trusted people get their pull requests approved by you without reviewing each one by hand. Deploy Litenod once to your own Cloudflare account and give each person a secret link. Litenod approves their pull requests as you once the automatic checks pass and they answer a short questionnaire.

Approvals appear as your own GitHub reviews, so they count toward branch protection. Make sure that fits your organization's review policy before you use Litenod on production repositories.

## How it works

1. You create a link for a person in the admin console. Each link is tied to one GitHub login.
2. They open the link, paste a pull request, and Litenod checks on the server that:
   - they opened it;
   - it is open and not a draft;
   - CI passed on the head commit (every check run and commit status). Failing, running or missing CI does not block, but they must then explain why approving is safe anyway, and the approval lists the checks that were not green;
   - optionally, it stays under a changed-lines limit and touches no protected paths.
3. They answer what the change does, why it is safe without a full review, and how they tested it. They also rate their confidence, at least "Very confident", and type the pull request number.
4. Litenod re-runs the checks and approves exactly the commit that was checked. The answers are posted with the approval and kept in an audit log. New commits need a new approval.

Their page also offers a one-line install for a Claude Code and Codex skill named after you, for example `ada-approval`. They can then ask their agent to "get this approved by Ada": the agent runs the checks, drafts the answers from the diff and the tests it ran, and submits them only after the person confirms them and picks their own confidence.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/forkabl/litenod)

The deploy flow asks for:

- `ADMIN_SECRET`: the password for the admin console. Use a long random string, for example the output of `openssl rand -base64 32`.
- `APPROVER_NAME`: your name as people should see it. It also names their skill (`<name>-approval`).
- `GITHUB_TOKEN`: a token for your GitHub account. Use a fine-grained token limited to the repositories Litenod may approve in, with read and write access to pull requests and read access to checks and commit statuses. A classic token with `repo` scope also works. If your organization uses SAML SSO, authorize the token for it. To keep the token on your own machine instead, see [Approve through your own machine](#approve-through-your-own-machine-optional).

Or deploy from a checkout:

```sh
npm ci
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put APPROVER_NAME
npx wrangler secret put GITHUB_TOKEN
npm run deploy
```

Optional settings:

- `MAX_CHANGED_LINES`: reject pull requests with more added plus deleted lines than this.
- `BLOCKED_PATHS`: comma-separated path prefixes a pull request may not touch, such as `.github/workflows/,infra/`.

Set them as variables on the Worker in the Cloudflare dashboard or with `wrangler secret put`. Settings live on the Worker, not in `wrangler.jsonc`, and later deploys keep them.

## Give someone a link

1. Open `https://<your-worker>/admin` and enter your `ADMIN_SECRET` on the sign-in page. No username is needed. You stay signed in for up to 12 hours; use **Sign out** to end the session in your browser.
2. Enter their name and GitHub login, and click **Create link**.
3. Send them the link privately. It is shown only once. Revoking it in the console stops their link and skill immediately.

The console also lists recent requests, with each person's answers and the outcome.

The **Connection** panel has a **Check now** button. It makes one read-only request for the connected GitHub account, through the configured proxy and tunnel when used. The latest result, response time, and check time are saved across page loads. Checks time out after five seconds, never follow redirects, and never post reviews. Results older than five minutes are marked as out of date; there is no automatic polling. A successful check confirms connectivity and GitHub sign-in, not permission to approve every repository. Connection results are visible only in the authenticated admin console.

Configure either a direct GitHub token or a complete pair of Access service-token credentials with a separate proxy URL. Combining both credential types, using Access credentials without a proxy URL, and non-HTTPS endpoints (except loopback development) are rejected before sending credentials.

## Approve through your own machine (optional)

If your organization will not approve a token, Litenod can reach GitHub through `proxy/server.mjs` on a machine where `gh` is logged in as you, such as an always-on Mac. The proxy forwards only the seven calls Litenod makes (six reads and posting an approving review), only for repositories you allow, and only for requests carrying a valid Cloudflare Access service token. Your GitHub token never leaves that machine.

1. Run a Cloudflare Tunnel on the machine. Create a self-hosted Access application for a hostname such as `gh.example.com`, with a single Service Auth policy for a service token.
2. Install the proxy as a boot-time service: `sudo ACCESS_TEAM_URL=https://<team>.cloudflareaccess.com ACCESS_AUD=<aud tag> ACCESS_CLIENT_ID=<service token client id> ALLOWED_REPOS='owner/*' sh proxy/install.sh`. It accepts only that service token, even if the Access policy later admits others.
3. Route the hostname on the tunnel to `http://localhost:8788`.
4. On the Worker, set `GITHUB_API_URL` to `https://gh.example.com`, set the `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` secrets, and delete `GITHUB_TOKEN`.

### Request flow

With the proxy, a request travels like this:

```mermaid
flowchart TD
    User["Trusted person or their agent<br/>Pull request and answers"]

    subgraph Cloudflare["Cloudflare"]
        App["Litenod Worker<br/>Runs the checks and approves"]
        Ledger["Ledger Durable Object<br/>People and audit log"]
        Access["gh.example.com<br/>Cloudflare Access<br/>Validates the service token"]

        App <-->|"Stores and reads records"| Ledger
        App -->|"HTTPS + Access service token"| Access
    end

    subgraph Machine["Your machine"]
        Tunnel["cloudflared<br/>Cloudflare Tunnel"]
        Proxy["GitHub proxy<br/>proxy/server.mjs on localhost:8788"]
        Login["GitHub CLI<br/>Your existing gh login"]

        Tunnel -->|"Local HTTP"| Proxy
        Login -.->|"Supplies your GitHub token"| Proxy
    end

    GitHub["GitHub API<br/>Reads pull requests and CI<br/>Posts approvals as you"]

    User -->|"Secret link or skill key"| App
    Access -->|"Encrypted tunnel"| Tunnel
    Proxy -->|"HTTPS + your GitHub token"| GitHub
```

Your machine opens the tunnel outward to Cloudflare, so it needs no open inbound port. The proxy adds your GitHub token locally and sends it only to GitHub. The Worker holds only the Access service token.

## Security

- **Link keys** are 128 random bits, shown once and stored only as SHA-256 hashes. The link's path is the key, so treat the link like a password. It appears in the person's browser history and in your Worker's request logs. If one leaks, revoke it and create a new one.
- **The admin secret** is compared in constant time. The console uses an HttpOnly, SameSite session cookie, with Secure and a host-only prefix on HTTPS. It contains a signed timestamp and random nonce, never the password. Sessions expire after 12 hours; rotating `ADMIN_SECRET` invalidates all sessions. Signing out clears this browser's cookie; a copied cookie remains valid until expiry or secret rotation. Form submissions, including sign-in and sign-out, require the same origin. Litenod does not rate-limit sign-in attempts, so use a long random secret. You can also put `/admin` behind Cloudflare Access.
- **A link only works for its own pull requests.** Litenod reveals nothing about other people's pull requests, not even their title or author. It does tell a person whether a pull request exists that your token can see, without revealing anything else about it.
- **Answers are posted as you.** Each answer is quoted, and @-mentions are broken so they cannot notify anyone in your name.
- **Pages** send a strict Content Security Policy that allows no scripts or external resources, along with `no-store`, `noindex` and `frame-ancestors 'none'`. Form submissions must come from the same origin.
- **The proxy** listens only on `127.0.0.1` and verifies the Access token itself (signature, audience, issuer, expiry and service token). It forwards only Litenod's calls for allowed repositories, and it rebuilds every review so that it can only approve one commit.

To report a vulnerability, use [private vulnerability reporting](https://github.com/forkabl/litenod/security/advisories/new) instead of a public issue.

## API

The skill sends the person's key as a Bearer token:

- `GET /v1/me`: who the key belongs to and the questionnaire rules.
- `POST /v1/checks` with `{"pr": "<url>"}`: runs the checks. `status` is `ready`, `failed` or `already_approved`; `needs_ci_explanation` is true when CI is not fully green.
- `POST /v1/approvals` with `pr`, `head_sha`, `pr_number`, `what`, `why_safe`, `testing`, `confidence` (1-5, at least 4) and, when CI is not fully green, `ci_exception`: approves `head_sha` if it is still the head and every blocking check passes.

The admin API under `/v1/admin` (`people` and `requests`) takes `ADMIN_SECRET` as a Bearer token.

Errors are RFC 9457 problem details with a `code`, and failed checks under `checks`.

## Develop

Requires Node.js 24.

```sh
npm ci
cp .dev.vars.example .dev.vars   # then fill it in
npm run dev     # local Worker
npm run check   # format, lint, types
npm run e2e     # end-to-end checks against an isolated local Worker and a fake GitHub
```

Set `E2E_SCREENSHOTS=<dir>` to keep desktop and mobile screenshots from the browser check.

To check a deployment against the real GitHub, set `LITENOD_URL`, `LITENOD_ADMIN_SECRET`, `LITENOD_E2E_LOGIN`, `LITENOD_E2E_OWN_PR` (opened by that login) and `LITENOD_E2E_OTHER_PR` (opened by someone else), then run `npm run e2e:production`. It creates a temporary link and revokes it at the end. It requests an approval only with `LITENOD_E2E_APPROVE=1`.

## License

[MIT](LICENSE)
