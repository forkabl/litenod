// The Forkabl look shared by the admin console and people's pages, matching Liteblob's console.

import { LitenodError } from "./contracts";

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

// The Forkabl mark, inlined because the CSP allows no external resources.
const MARK = `<svg viewBox="0 0 64 64" aria-hidden="true"><mask id="fmask"><rect width="64" height="64" fill="white"/><path d="M22.9 49V27.69h-3.54v-4.17h3.54V21.9q0-3.16 1.77-5.03Q26.45 15 30.18 15h4.55v4.17h-3.83q-2.92 0-2.92 3.01v1.34h6.37v4.17h-6.37V49Z" fill="black"/><path d="M38.46 49v-6.03h6.18V49Z" fill="black"/></mask><rect width="64" height="64" fill="#18181b" mask="url(#fmask)"/></svg>`;

// Matches forkabl.com: white, zinc greys, hairlines, square corners.
const STYLE = `
:root{--fg:#18181b;--text:#52525b;--muted:#71717a;--line:#e4e4e7;--soft:#fafafa;--danger:#b91c1c;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--fg);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit}
:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
.bar{display:flex;align-items:center;justify-content:space-between;gap:16px;height:56px;padding:0 24px;border-bottom:1px solid var(--line)}
.brand{display:inline-flex;align-items:center;gap:8px;font-size:15px;font-weight:500;letter-spacing:-.02em;text-decoration:none}
.brand svg{display:block;width:20px;height:20px}
.host{overflow:hidden;color:var(--muted);font:12px var(--mono);text-overflow:ellipsis;white-space:nowrap}
.bar-actions{display:flex;align-items:center;gap:16px;min-width:0}
.bar-actions form{flex:none;margin:0}
.login{max-width:360px;margin:32px auto 0}
.login .actions button{width:100%}
.connection-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}
.connection-heading h2,.connection-heading form{margin:0}
.connection-result{padding:14px 16px;border:1px solid var(--line);background:var(--soft)}
.connection-status{display:flex;align-items:center;gap:8px;margin-bottom:4px;color:var(--fg);font-weight:500}
.connection-status::before{content:"";flex:none;width:7px;height:7px;border-radius:50%;background:var(--muted)}
.connection-status.connected::before{background:#15803d}
.connection-status.failed::before{background:var(--danger)}
main{max-width:640px;margin:0 auto;padding:32px 24px 64px}
section+section{margin-top:40px}
h1{margin:0 0 8px;font-size:20px;font-weight:500;letter-spacing:-.02em}
h2{margin:0 0 12px;color:var(--muted);font:500 11px var(--mono);letter-spacing:.14em;text-transform:uppercase}
p{margin:0;color:var(--text)}
h1,p{overflow-wrap:anywhere}
.add{display:flex;margin-bottom:12px}
input{flex:1;min-width:0;height:36px;margin:0;padding:0 10px;border:1px solid var(--line);border-radius:0;background:#fff;color:var(--fg);font:inherit}
input::placeholder{color:#a1a1aa}
input:focus{border-color:var(--fg);outline:none}
button,.button{display:inline-flex;align-items:center;justify-content:center;height:36px;margin:0;padding:0 14px;border:1px solid var(--fg);border-radius:0;background:var(--fg);color:#fff;font:inherit;font-weight:500;text-decoration:none;white-space:nowrap;cursor:pointer}
.add button{margin-left:-1px}
button:hover,.button:hover{background:#fff;color:var(--fg)}
button.danger{border-color:var(--danger);background:var(--danger)}
button.danger:hover{background:#fff;color:var(--danger)}
.quiet{border-color:var(--line);background:#fff;color:var(--fg)}
.quiet:hover{border-color:var(--fg)}
ul{margin:0;padding:0;border-top:1px solid var(--line);list-style:none}
li{display:flex;align-items:center;gap:16px;min-height:44px;padding:8px 0;border-bottom:1px solid var(--line)}
.name{min-width:0;overflow-wrap:anywhere}
.blob{font:13px var(--mono)}
h1 .blob{font-family:var(--mono);font-size:.9em;letter-spacing:0}
.meta{min-width:0;margin-left:auto;color:var(--muted);font-size:13px;overflow-wrap:anywhere}
.meta code{font:12px var(--mono);white-space:nowrap}
.links{display:flex;gap:14px}
.link,.remove{font-size:13px;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}
.link:hover{text-decoration-color:currentColor}
.remove{color:var(--muted)}
.remove:hover{color:var(--danger);text-decoration-color:currentColor}
.empty{color:var(--muted)}
.actions{display:flex;gap:8px;margin-top:20px}
.spaced{margin-top:16px}
.command{margin:16px 0 0;padding:12px 14px;border:1px solid var(--line);background:var(--soft);font:13px/1.6 var(--mono);white-space:pre-wrap;word-break:break-all;user-select:all}
.note{margin-top:8px;color:var(--muted);font-size:13px}
.note code{font:12px var(--mono)}
textarea{display:block;width:100%;min-height:96px;margin:0;padding:8px 10px;border:1px solid var(--line);border-radius:0;background:#fff;color:var(--fg);font:inherit;resize:vertical}
textarea:focus{border-color:var(--fg);outline:none}
.field{margin-top:20px}
.field>label,legend{display:block;margin-bottom:6px;padding:0;color:var(--fg);font-weight:500}
.field input{display:block;width:100%;flex:none}
.field .hint{margin-top:6px;color:var(--muted);font-size:13px}
fieldset{margin:20px 0 0;padding:0;border:0;min-width:0}
.choices{border-top:1px solid var(--line)}
.choices label{display:flex;align-items:center;gap:10px;min-height:40px;border-bottom:1px solid var(--line);cursor:pointer}
.choices input{flex:none;width:14px;height:14px;margin:0;accent-color:var(--fg)}
.checks li{gap:12px}
.mark{flex:none;width:16px;font-weight:500;text-align:center}
.failed .mark,.bad{color:var(--danger)}
.warning .mark{color:#b45309}
.notice{margin-top:16px;padding:10px 14px;border:1px solid var(--danger);color:var(--danger)}
dl{margin:0;border-top:1px solid var(--line)}
dt{padding-top:12px;font-weight:500}
dd{margin:4px 0 0;padding-bottom:12px;border-bottom:1px solid var(--line);color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:560px){.bar{padding:0 16px}main{padding:24px 16px 48px}li{flex-wrap:wrap;gap:4px 12px}.meta{margin-left:0;order:3;flex-basis:100%}.links,.meta+.remove{margin-left:auto}}
@media(max-width:560px){.checks li{flex-wrap:nowrap;gap:12px}}
`;

export function page(
  title: string,
  host: string,
  home: string | null,
  content: string,
  headerActions = "",
): string {
  const brand = `${MARK}<span>Litenod</span>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} | Litenod</title><style>${STYLE}</style></head>
<body><header class="bar">${home === null ? `<span class="brand">${brand}</span>` : `<a class="brand" href="${escapeHtml(home)}">${brand}</a>`}<div class="bar-actions"><span class="host">${escapeHtml(host)}</span>${headerActions}</div></header><main>${content}</main></body></html>`;
}

export const hostOf = (url: string): string => new URL(url).host;

export function since(value: string): string {
  const seconds = Math.max(0, (Date.now() - Date.parse(value)) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
  // "same-origin" still sends no referrer to other sites. "no-referrer" would
  // make browsers send Origin: null on the page's own form posts.
  "Referrer-Policy": "same-origin",
  "X-Robots-Tag": "noindex",
};

/**
 * Browsers set Sec-Fetch-Site themselves and pages cannot forge it, so it
 * decides when present. Otherwise Origin must name this Worker exactly.
 */
export function isSameOrigin(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  return site !== null
    ? site === "same-origin"
    : request.headers.get("Origin") === new URL(request.url).origin;
}

/** A single string field from a submitted form. */
export async function formFields(
  request: Request,
): Promise<(name: string) => string> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new LitenodError("INVALID", "A valid form is required");
  }
  return (name) => {
    const values = form.getAll(name);
    if (
      values.length > 1 ||
      (values[0] !== undefined && typeof values[0] !== "string")
    )
      throw new LitenodError("INVALID", `${name} must be a string`);
    return typeof values[0] === "string" ? values[0] : "";
  };
}
