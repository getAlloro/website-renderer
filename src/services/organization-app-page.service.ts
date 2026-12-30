/** App documents deliberately omit website snippets, tracking, SEO and public wrappers. */
import { escapeHtml } from '../utils/shortcodes';
import { withMembersDefaultStyle } from '../utils/members-default-style';
import { withCoursesDefaultStyle } from '../utils/courses-default-style';
import { withCommunityDefaultStyle } from '../utils/community-default-style';
import { withMemberFrame } from '../utils/member-script';
import { buildFormScript } from '../utils/renderer';
import type { GuardianKind } from '../routes/guardian';
import type { AppBinding } from './organization-app.service';
import { APP_CSS, APP_JS } from './organization-app-assets';

export const APP_ASSETS = '/app-assets/base-camp/v17/';

export interface AppPageInput {
  path: string;
  displayName: string;
  projectId: string;
  apiBaseUrl: string;
  settings: Record<string, unknown>;
  modules: AppBinding['modules'];
  guardian?: GuardianKind;
  application?: string;
  inquiry?: boolean;
  enrollment?: boolean;
  content?: string;
  nonce: string;
}

function content(input: AppPageInput): string {
  if (input.path === '/member-login') {
    return `<section class="alloro-members alloro-members-sign-in"><h1>Member sign-in</h1>
      <p>Enter your email and we will send you a sign-in code.</p>
      <div data-alloro-members="sign-in"></div></section>`;
  }
  if (input.inquiry) return '<section data-guardian-application></section>';
  if (input.application) {
    return `<section class="alloro-members alloro-members-apply"><h1>Become a member</h1>
      <div id="member-application-form">${input.application}</div>
      <div data-alloro-members="application-documents"></div></section>`;
  }
  if (input.guardian && ['home', 'courses', 'events', 'forms'].includes(input.guardian)) {
    return '<section data-guardian-page="' + input.guardian + '"></section>';
  }
  if (input.content) return input.content;
  return `<section class="alloro-community alloro-community-home"><h1>Member home</h1>
    <div data-alloro-community="home"></div><div data-alloro-courses="list"></div></section>`;
}

type PrivateReview = Pick<AppPageInput, 'nonce' | 'apiBaseUrl'> & { review: true };

export function renderOrganizationAppPage(input: AppPageInput | PrivateReview): string {
  const origin = new URL(input.apiBaseUrl).origin;
  const review = 'review' in input;
  const body = review
    ? '<section class="alloro-community alloro-community-home"><h1>Member home</h1></section>'
    : content(input);
  const scripts = [!review && input.inquiry ? 'alloro-member-application-v1.js' : 'alloro-members-v1.js'];
  if (/\sdata-events[\s=>]/.test(body)) scripts.push('alloro-events-v2.js');
  if (!review && !input.guardian && /\sdata-booking[\s=>]/.test(body)) scripts.push('alloro-booking-v2.js');
  const imports = scripts.map(script => `<script defer src="${escapeHtml(origin)}/api/imports/apps/base-camp/v17/${script}"></script>`).join('');
  const forms = !review && /<form\b/i.test(body) && (!input.guardian || input.guardian === 'form')
    ? input.guardian ? buildFormScript(input.projectId, origin, input.nonce)
      : buildFormScript(input.projectId, origin).replace('<script ', '<script nonce="' + input.nonce + '" ')
    : '';
  const member = review || !input.enrollment && !input.inquiry && !input.application && input.path !== '/member-login';
  // Inline only compiled V17 assets on the website. Its own /app-assets/* namespace stays untouched.
  const html = `<!doctype html><html lang="en" data-alloro-app="base-camp"${review ? ' data-app-review="1"' : ''}><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,nofollow"><title>${review ? 'Base Camp · Private test' : escapeHtml(input.displayName)}</title>
    ${review ? `<style>${APP_CSS}</style>` : `<link rel="stylesheet" href="${APP_ASSETS}app.css">`}
    ${imports}
    ${review ? '' : `<script defer nonce="${input.nonce}" src="${APP_ASSETS}app.js"></script>`}
    </head><body><main>${body}</main>
    ${review ? `<script nonce="${input.nonce}">${APP_JS}</script>` : ''}
    <noscript>Enable JavaScript to access this member area.</noscript>${forms}</body></html>`;
  const styled = withCoursesDefaultStyle(withCommunityDefaultStyle(withMembersDefaultStyle(html)));
  return member ? withMemberFrame(styled) : styled;
}
