const MEMBER_PATH = '/api/imports/alloro-members-v1.js';
const PREVIEW = /<html\b[^>]*\sdata-alloro-preview(?:\s|=|>)/i;
// A comment, an inline script mentioning the bundle or an inert template is not a loader.
const SCRIPT = /<!--[\s\S]*?-->|<(template|noscript|textarea|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<script\b([^>]*)>[\s\S]*?<\/script\s*>/gi;
const SOURCE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

function hasMemberScript(html: string): boolean {
  if (!html.includes(MEMBER_PATH)) return false;
  for (const [, , attributes] of html.matchAll(SCRIPT)) {
    if (!attributes) continue;
    const source = SOURCE.exec(attributes);
    if (!source) continue;
    const url = (source[1] ?? source[2] ?? source[3]).trim().split(/[?#]/, 1)[0];
    if (url.replace(/\/v\/\d+$/, '').endsWith(MEMBER_PATH)) return true;
  }
  return false;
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
