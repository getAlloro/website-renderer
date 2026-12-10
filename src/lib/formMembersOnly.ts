/**
 * The marker a members-only form carries on its <form> tag (getAlloro/alloro
 * plans/12082026-member-form-group-gate, B6). form.service.ts stamps it; the form script in
 * utils/renderer.ts reads it to send that form through /_members/forms/submit.
 *
 * Must match FORM_MEMBERS_ONLY_ATTRIBUTE in the app's utils/website-forms/formMembersOnlyMarker.ts,
 * which marks the same forms in the admin preview.
 */
export const FORM_MEMBERS_ONLY_ATTRIBUTE = 'data-alloro-members-only';
