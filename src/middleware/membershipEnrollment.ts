/** Enrollment proves email ownership only. It never substitutes for the native content session. */
import { isLocalHost, isValidMemberToken } from './memberSession';

export const MEMBERSHIP_ENROLLMENT_COOKIE = 'alloro_membership_enrollment';
export const MEMBERSHIP_ENROLLMENT_PATH = '/_members/memberships';
export const MEMBERSHIP_ENROLLMENT_TTL_SECONDS = 3600;
const COOKIE_HEADER_MAX = 8192;

export function readMembershipEnrollment(cookie: string | string[] | undefined): string | null {
  if (!cookie) return null;
  const raw = Array.isArray(cookie) ? cookie.join(';') : cookie;
  if (raw.length > COOKIE_HEADER_MAX) return null;
  const values = raw.split(';').filter(part => part.slice(0, part.indexOf('=')).trim() === MEMBERSHIP_ENROLLMENT_COOKIE);
  if (values.length !== 1) return null;
  const value = values[0].slice(values[0].indexOf('=') + 1).trim();
  return isValidMemberToken(value) ? value : null;
}

function attributes(host: string | undefined, maxAge: number): string {
  return `Path=${MEMBERSHIP_ENROLLMENT_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isLocalHost(host) ? '' : '; Secure'}`;
}

/** Only a fresh trusted app response may create the proof cookie. */
export function buildMembershipEnrollmentCookie(token: unknown, expiresAt: unknown, host: string | undefined, now = Date.now()): string | null {
  if (!isValidMemberToken(token) || typeof expiresAt !== 'string') return null;
  const remaining = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0 || remaining > MEMBERSHIP_ENROLLMENT_TTL_SECONDS) return null;
  return `${MEMBERSHIP_ENROLLMENT_COOKIE}=${token}; ${attributes(host, remaining)}`;
}

export function clearMembershipEnrollmentCookie(host: string | undefined): string {
  return `${MEMBERSHIP_ENROLLMENT_COOKIE}=; ${attributes(host, 0)}`;
}
