/** App documents deliberately omit website markup, snippets, tracking, SEO and public wrappers. */
import { escapeHtml } from '../utils/shortcodes';
import { withMembersDefaultStyle } from '../utils/members-default-style';
import { buildFormScript } from '../utils/renderer';
import type { AppBinding } from './organization-app.service';

export interface AppPageInput {
  path: string;
  displayName: string;
  projectId: string;
  apiBaseUrl: string;
  settings: Record<string, unknown>;
  modules: AppBinding['modules'];
  guardian: boolean;
  applicationId?: string;
  inquiry?: boolean;
}

function content(input: AppPageInput): string {
  if (input.path === '/member-login') {
    return `<section class="alloro-members alloro-members-sign-in"><h1>Member sign-in</h1>
      <p>Enter your email and we will send you a sign-in code.</p>
      <div data-alloro-members="sign-in"></div></section>`;
  }
  if (input.inquiry) return '<section data-guardian-application></section>';
  if (input.applicationId) {
    return `<section class="alloro-members alloro-members-apply"><h1>Become a member</h1>
      <div id="member-application-form">{{ form_block id='${input.applicationId}' }}</div>
      <div data-alloro-members="application-documents"></div></section>`;
  }
  if (input.guardian) return '<section data-guardian-page="home"></section>';
  return `<section class="alloro-community alloro-community-home"><h1>Member home</h1>
    <div data-alloro-community="home"></div><div data-alloro-courses="list"></div></section>`;
}

export function renderOrganizationAppPage(input: AppPageInput): string {
  const origin = new URL(input.apiBaseUrl).origin;
  const script = input.inquiry ? 'alloro-member-application-v1.js' : 'alloro-members-v1.js';
  const forms = input.applicationId ? buildFormScript(input.projectId, origin) : '';
  const member = input.path === '/member-home' ? ' data-member-page' : '';
  return withMembersDefaultStyle(`<!doctype html><html lang="en"${member}><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow"><title>${escapeHtml(input.displayName)}</title>
    <style>body{margin:0;color:#172e39;background:#faf9f6;font:1rem/1.5 system-ui,sans-serif}</style>
    <script defer src="${escapeHtml(origin)}/api/imports/${script}"></script>
    </head><body><main>${content(input)}</main>
    <noscript>Enable JavaScript to access this member area.</noscript>${forms}</body></html>`);
}
