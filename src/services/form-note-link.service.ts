import { FORM_BLOCK_SHORTCODE_REGEX } from '../utils/shortcodes';

const LINK_TEXT = 'See privacy information';

/**
 * The one placement whose form note links to the privacy page. The published
 * form is shared by many pages of the site; only this page asked for the link.
 */
export const LINKED_FORM_NOTE = {
  projectId: 'cfd37d18-2b11-4e2f-a883-009dbff21514',
  formId: 'c0429bcc-307d-4481-b908-1f828d5b06c3',
  path: '/contact',
  linkText: LINK_TEXT,
  link: `<a href="/privacy-policy">${LINK_TEXT}</a>`,
  note: `Share only the details needed for your request. ${LINK_TEXT} or contact us with questions.`,
} as const;

const FORM_MARKUP = /<form\b([^>]*)>[\s\S]*?<\/form>/g;
const FORM_NOTE = /<p class="form-note m-0">([\s\S]*?)<\/p>/g;

/**
 * The form markup for this response with the link in its note, or undefined to
 * serve the form as published. Any difference from the expected placement, form
 * or note text means undefined. The stored and cached form is never changed.
 */
export function linkFormNote(
  html: string,
  projectId: string,
  publicPath: string | undefined,
  forms: ReadonlyMap<string, string>,
): { id: string; html: string } | undefined {
  const { formId, link, linkText, note, path, projectId: linkedProjectId } = LINKED_FORM_NOTE;
  if (projectId !== linkedProjectId || publicPath !== path) return;

  const formHtml = forms.get(formId);
  if (!formHtml) return;

  const placements = [...html.matchAll(FORM_BLOCK_SHORTCODE_REGEX)]
    .filter(([, id]) => id.toLowerCase() === formId);
  if (placements.length !== 1) return;

  const formElements = [...formHtml.matchAll(FORM_MARKUP)];
  if (formElements.length !== 1) return;
  const [[form, attributes]] = formElements;
  if (!attributes.includes(` data-form-id="${formId}"`)) return;

  const notes = [...form.matchAll(FORM_NOTE)];
  if (notes.length !== 1) return;
  const [[noteMarkup, noteText]] = notes;
  if (noteText !== note) return;

  const linkedForm = form.replace(noteMarkup, () => noteMarkup.replace(linkText, link));
  return { id: formId, html: formHtml.replace(form, () => linkedForm) };
}
