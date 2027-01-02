const MEMBER_PATH = '/api/imports/alloro-members-v1.js';
const PREVIEW = /<html\b[^>]*\sdata-alloro-preview(?:\s|=|>)/i;
// A comment, an inline script mentioning the bundle or an inert template is not a loader.
const SCRIPT = /<!--[\s\S]*?-->|<(template|noscript|textarea|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi;
const SOURCE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

function hasMemberScript(html: string, appMemberPath?: string): boolean {
  if (!html.includes(MEMBER_PATH) && (!appMemberPath || !html.includes(appMemberPath))) return false;
  for (const [, , attributes] of html.matchAll(SCRIPT)) {
    if (!attributes) continue;
    const source = SOURCE.exec(attributes);
    if (!source) continue;
    const url = (source[1] ?? source[2] ?? source[3]).trim().split(/[?#]/, 1)[0];
    if ((appMemberPath && url.endsWith(appMemberPath)) || url.replace(/\/v\/\d+$/, '').endsWith(MEMBER_PATH)) return true;
  }
  return false;
}

// Cover only the authorized document while the portal, account and optional Home load.
// Backwards fill expires without JS. If an import fails the original page remains usable.
const PENDING = 'html[data-member-page]:not(:has(.am-portal[data-base-camp]:not([data-camp-pending])))';
const MEMBER_LOADING = `<style data-member-loading>
@media screen and (scripting:enabled){
 @keyframes member-wait{from,to{visibility:hidden}}
 @keyframes member-status{from,to{visibility:visible}}
 ${PENDING} body{animation:member-wait 0s 8s backwards}
 ${PENDING}::before{
  content:"Loading…";position:fixed;inset:0;display:grid;place-items:center;
  background:var(--color-paper,#fafaf8);color:var(--color-ink,#253744);
  font:500 1rem/1.5 var(--font-body,system-ui,sans-serif);pointer-events:none;
  visibility:hidden;animation:member-status 0s 8s backwards
 }
}
</style>`;

/** Apply after the server access decision and outside all shared HTML caches. */
export function withMemberFrame(html: string, appMemberPath?: string): string {
  if (PREVIEW.test(html)) return html;
  const marked = html.replace(/<html(?=[\s>])/i, '$& data-member-page');
  return hasMemberScript(html, appMemberPath) ? marked.replace(/<head(?:\s[^>]*)?>/i, '$&' + MEMBER_LOADING) : marked;
}

const GUARDIAN_IMPORT = /^\/api\/imports\/alloro-(?:members-v1|member-(?:portal|application|guardian|base-camp)-v1|events-v2)\.js(?:\/v\/[1-9]\d{0,8})?$/;

/** Private pages load only native member scripts from the configured app origin.
 * A local test wrapper may use the same API port under its own *.localhost hostname.
 * Never turn a third-party script into a trusted app import by matching its filename alone. */
export function guardianImports(html: string, apiBaseUrl: string, application: boolean): string {
  const api = new URL(apiBaseUrl);
  return html.replace(SCRIPT, (tag, _inert, attrs) => {
    const source = attrs && SOURCE.exec(attrs);
    if (!source) return tag;
    const raw = (source[1] ?? source[2] ?? source[3]).trim();
    if (!/^(?:https?:\/\/|\/api\/imports\/)/.test(raw)) return '';
    let url: URL;
    try { url = new URL(raw, api); } catch { return ''; }
    const sameLocalApi = api.hostname === '127.0.0.1' && url.hostname.endsWith('.localhost')
      && url.port === api.port && url.protocol === api.protocol;
    if (url.username || url.password || !GUARDIAN_IMPORT.test(url.pathname)
      || (url.origin !== api.origin && !sameLocalApi)) return '';
    if (application !== url.pathname.startsWith('/api/imports/alloro-member-application-v1.js')) return '';
    return '<script defer src="' + api.origin + url.pathname + '"></script>';
  });
}

/** Published sites can have no editable wrapper. The native runtime loads its own portal as needed. */
export function withMemberScript(html: string, enabled: boolean | null | undefined, apiBaseUrl: string): string {
  if (enabled !== true || PREVIEW.test(html) || hasMemberScript(html)) return html;

  let base: URL;
  try {
    base = new URL(apiBaseUrl);
  } catch {
    return html;
  }
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || /["'&]/.test(base.origin)) return html;

  const script = '<script src="' + base.origin + MEMBER_PATH + '" defer></script>';
  const end = html.lastIndexOf('</body>');
  return end === -1 ? html + script : html.slice(0, end) + script + html.slice(end);
}
