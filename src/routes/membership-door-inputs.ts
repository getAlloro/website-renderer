/** Fixed public billing inputs. The app validates again and owns scope, identity, price and policy. */
import { isSafeNextPath } from '../middleware/memberSession';

export const MEMBERSHIP_ACTIONS = ['plans', 'enroll/code', 'enroll/verify', 'checkout', 'status', 'claim', 'mine', 'manage'] as const;
export type MembershipAction = typeof MEMBERSHIP_ACTIONS[number];
export type MembershipDoorBody = Record<string, string | boolean | null>;
export type MembershipDoorPath = `/memberships/${MembershipAction}`;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ids = new Set(['planId', 'priceId', 'intentId', 'subscriptionId']);
const required: Record<MembershipAction, readonly string[]> = {
  plans: [], 'enroll/code': ['purpose', 'email'], 'enroll/verify': ['intentId', 'purpose', 'code'],
  checkout: ['intentId', 'priceId', 'termsVersion', 'acceptedTerms'], status: ['intentId'], claim: ['intentId'], mine: [], manage: ['subscriptionId'],
};
const optional: Record<MembershipAction, readonly string[]> = {
  plans: ['planId'], 'enroll/code': ['planId', 'firstName', 'lastName'], 'enroll/verify': [], checkout: ['returnPath'],
  status: [], claim: ['next'], mine: ['intentId'], manage: ['intentId'],
};

function validField(key: string, value: unknown): value is string | boolean | null {
  if (ids.has(key)) return typeof value === 'string' && UUID.test(value);
  if (key === 'acceptedTerms') return value === true;
  if (key === 'purpose') return value === 'join' || value === 'manage';
  if (key === 'next' || key === 'returnPath') return isSafeNextPath(value);
  if (key === 'firstName' || key === 'lastName') return value === null || typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
  if (typeof value !== 'string' || !value.trim()) return false;
  if (key === 'email') return value.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(value.trim());
  return value.length <= (key === 'termsVersion' ? 200 : 100);
}

export function parseMembershipInput(action: MembershipAction, value: unknown): MembershipDoorBody | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>, result: MembershipDoorBody = {};
  for (const key of [...required[action], ...optional[action]]) {
    if (body[key] === undefined) { if (required[action].includes(key)) return null; continue; }
    if (!validField(key, body[key])) return null;
    result[key] = typeof body[key] === 'string' ? body[key].trim() : body[key];
  }
  if (action === 'enroll/code') {
    if (result.purpose === 'join' && typeof result.planId !== 'string') return null;
    if (result.purpose === 'manage') { delete result.planId; delete result.firstName; delete result.lastName; }
  }
  return result;
}
