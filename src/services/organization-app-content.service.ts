/** Read only a gated, published page or lesson. Never bring the site's wrapper, CSS or scripts into an app. */
import sanitizeHtml from 'sanitize-html';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { normalizeSections } from '../utils/renderer';
import { escapeHtml } from '../utils/shortcodes';
import { resolveBookingBlockAudience } from './booking-block.service';
import { resolveFormBlocks } from './form.service';
import { lessonHookHtml } from './lesson-hook.service';
import { exactHost, type AppBinding } from './organization-app.service';
import { getPublishedPage } from './page.service';
import { getSinglePostData } from './singlepost.service';

const textTags = ['script', 'style', 'noscript', 'iframe', 'object', 'svg', 'math', 'template', 'header', 'footer', 'nav', 'head'];
const control = ['name', 'type', 'value', 'required', 'placeholder', 'autocomplete', 'maxlength', 'min', 'max', 'step', 'disabled'];
const allowedData = [
  'data-alloro-members', 'data-alloro-members-only', 'data-alloro-courses', 'data-alloro-community',
  'data-alloro-client-work-view', 'data-alloro-memberships', 'data-plan-id', 'data-membership-content',
  'data-camp-schedule', 'data-member-assets', 'data-section-kind', 'data-page',
  'data-events', 'data-events-*', 'data-event-*', 'data-booking', 'data-booking-*',
  'data-form-*', 'data-file-*', 'data-label', 'data-field-*', 'data-hub',
];

/** The origin on a booking or event widget is server-owned. Links, forms and image tags carry no executable attributes. */
export function cleanAppContent(html: string, sourceHost: string | null): string {
  const origin = new URL(getApiBaseUrl()).origin;
  const source = sourceHost && exactHost(sourceHost);
  return sanitizeHtml(html, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags.filter(tag => !textTags.includes(tag)),
      'img', 'details', 'summary', 'form', 'input', 'textarea', 'label', 'fieldset', 'legend', 'select', 'option', 'button'],
    allowedAttributes: {
      '*': ['class', 'id', 'role', 'aria-*', 'hidden', 'tabindex', ...allowedData],
      a: ['href', 'title'], img: ['src', 'alt', 'loading', 'width', 'height'], time: ['datetime'],
      form: ['name'], label: ['for'], input: [...control, 'accept', 'checked', 'multiple'], details: ['open'],
      button: ['type', 'disabled'], select: [...control, 'multiple'], option: ['value', 'selected'],
      textarea: [...control, 'rows'],
    },
    nonTextTags: textTags,
    allowedSchemes: ['https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https'] },
    allowProtocolRelative: false,
    transformTags: {
      '*': (tagName, attribs) => {
        for (const key of ['events', 'booking']) {
          if ('data-' + key in attribs) attribs['data-' + key + '-api'] = origin;
          else delete attribs['data-' + key + '-api'];
        }
        if (tagName === 'a' && attribs.href === '/events') attribs.href = '/member-events';
        if (tagName === 'img' && source && /^\/(?:images|assets|media|uploads)\/[\w./-]+$/i.test(attribs.src)
            && !attribs.src.includes('..')) attribs.src = 'https://' + source + attribs.src;
        return { tagName, attribs };
      },
    },
  });
}

export async function appPageSections(binding: AppBinding, path: string): Promise<string | null> {
  const page = await getPublishedPage(binding.projectId, path);
  if (!page || page.page_type === 'artifact') return null;
  const sections = normalizeSections(page.sections);
  const body = sections.map(section => typeof section?.content === 'string' ? section.content : '').join('\n');
  const forms = await resolveFormBlocks(body, binding.projectId);
  const content = cleanAppContent(forms, binding.sourceHost);
  if (!content.trim()) return null;
  return resolveBookingBlockAudience(content, { id: binding.projectId, organization_id: binding.organizationId });
}

export async function appLesson(binding: AppBinding, path: string, postId?: string): Promise<string | null> {
  if (!binding.templateId) return null;
  const [, type, slug] = path.split('/');
  const result = await getSinglePostData(binding.projectId, binding.templateId, type, slug, { skipCache: true });
  if (!result || (postId && result.post.id !== postId)) return null;
  const content = cleanAppContent(result.post.content || '', binding.sourceHost);
  const hook = binding.coursesEnabled ? lessonHookHtml(result.post.id) : '';
  return '<article><h1>' + escapeHtml(result.post.title) + '</h1><div class="prose">' + content + '</div>' + hook + '</article>';
}
