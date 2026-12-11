/** Fixed profile transport shapes. The native app decides current actor, scope and domain validity. */
export type ProfileBody = Record<string, unknown>;
export type ProfileJsonPath = '/consultant-profile/own/read' | '/consultant-profile/own/save'
  | '/consultant-profile/own/photo-remove' | '/consultants/hint';
export const PROFILE_PREFIX = '/_members/consultant-profile';
export const PROFILE_FAMILY = /^\/_members\/(?:consultant-profile|consultants)(?:\/|$)/i;
export const PROFILE_PHOTO_BYTES = 8 * 1024 * 1024;
export const PROFILE_MULTIPART_BYTES = PROFILE_PHOTO_BYTES + 16 * 1024;
export function profileId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value) ? value : null;
}
export function profileBody(value: unknown, keys: readonly string[]): ProfileBody | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.keys(value).every(key => keys.includes(key)) ? value as ProfileBody : null;
}
export function profileSave(value: unknown): ProfileBody | null {
  const body = profileBody(value, ['expectedProfileRevision', 'draft']);
  return body && profileBody(body.draft, ['displayName', 'bio', 'specialties', 'experience', 'availability', 'websiteUrl', 'linkedInUrl']) ? body : null;
}
