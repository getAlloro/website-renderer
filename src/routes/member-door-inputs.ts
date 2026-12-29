/** Named wire inputs for the eight member event/booking paths; the app validates and authorizes again. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Match the app's eventPublic/parseEventWaitlist/bookingPublic schemas and named configuration limits.
const DOCUMENT_HASH_SHAPE = /^[0-9a-f]{64}$/;
const SIGNER_NAME_MAX_LENGTH = 200;
const SIGNATURE_PREVIEW_MAX = 1800;
const SIGNATURE_PREVIEW_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const EVENT_SLUG_MAX = 80;
const EVENT_LINES_MAX = 10;
const EVENT_QUANTITY_MAX = 50;
const EVENT_ANSWERS_MAX = 8;
const EVENT_ANSWER_KEY_MAX = 40;
const EVENT_ANSWER_MAX = 2000;
const EVENT_CHOICES_MAX = 12;
const EVENT_CHOICE_MAX = 120;
const FORM_TOKEN_MAX = 200;
const EVENT_WEBSITE_MAX = 500;
const BOOKING_WEBSITE_MAX = 200;
const BOOKING_ID_MAX = 2_147_483_647;
const BOOKING_PHONE_MAX = 50;
const BOOKING_NOTE_MAX = 2000;
const INTAKE_PASS_MAX = 600;
const INTAKE_RETURN_PATH = /^\/(?!\/)[^\s#\\]{0,299}$/;

type TicketLine = { ticketTypeId: string; quantity: number };
type EventExtras = { formToken: string; answers?: Record<string, string | string[]>; website?: string };
type MemberSignature = { documentSha256: string; hasConsented: true; typedName: string };
type EventSignupInput = EventExtras & { slug: string; lines: TicketLine[]; signature?: MemberSignature & { preview: string } };
type EventWaitlistInput = EventExtras & { slug: string; ticketTypeId: string; quantity: number };
type BookingSlotsInput = { serviceId: number; locationId?: number; staffId?: number; from: string; to: string };
type BookingRequestInput = {
  attemptId: string; serviceId: number; locationId?: number | null; staffId?: number | null;
  startsAt: string; phone?: string | null; note?: string | null; formToken: string; website?: string; intakePass?: string;
};
type BookingIntakeInput = { serviceId: number; returnPath?: string; formToken: string; website?: string };
export type MemberDoorBody = Record<string, never> | { slug: string } | EventSignupInput | EventWaitlistInput | BookingSlotsInput | BookingRequestInput | BookingIntakeInput;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isTextWithinLimit(value: unknown, maximum: number, minimum = 0): value is string {
  return typeof value === 'string' && value.length >= minimum && value.length <= maximum;
}
function isUuid(value: unknown): value is string { return typeof value === 'string' && UUID_SHAPE.test(value); }
function isPositiveInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= maximum;
}
export function parseEventSlug(value: unknown): string | null {
  return isTextWithinLimit(value, EVENT_SLUG_MAX, 1) && /^[a-z0-9-]+$/.test(value) ? value : null;
}
function validAnswer(value: unknown, signed: boolean): value is string | string[] {
  if (isTextWithinLimit(value, EVENT_ANSWER_MAX)) return true;
  return signed && Array.isArray(value) && value.length <= EVENT_CHOICES_MAX
    && value.every(choice => isTextWithinLimit(choice, EVENT_CHOICE_MAX));
}
function parseEventExtras(body: Record<string, unknown>, signed = false): EventExtras | null {
  if (!isTextWithinLimit(body.formToken, FORM_TOKEN_MAX, 1)) return null;
  const result: EventExtras = { formToken: body.formToken };
  if (body.website !== undefined) {
    if (!isTextWithinLimit(body.website, EVENT_WEBSITE_MAX)) return null;
    result.website = body.website;
  }
  if (body.answers !== undefined) {
    if (!isRecord(body.answers)) return null;
    const entries = Object.entries(body.answers);
    if (entries.length > EVENT_ANSWERS_MAX || entries.some(([key, value]) => key.length > EVENT_ANSWER_KEY_MAX || !validAnswer(value, signed))) return null;
    result.answers = Object.fromEntries(entries) as EventExtras["answers"];
  }
  return result;
}
/** Same consent, name and document checks for signing in My agreements and at reservation. */
export function parseMemberSignature(value: unknown): MemberSignature | null {
  if (!isRecord(value) || value.hasConsented !== true || typeof value.typedName !== 'string'
    || typeof value.documentSha256 !== 'string' || !DOCUMENT_HASH_SHAPE.test(value.documentSha256)) return null;
  const typedName = value.typedName.trim();
  if (!isTextWithinLimit(typedName, SIGNER_NAME_MAX_LENGTH, 1)) return null;
  return { documentSha256: value.documentSha256, hasConsented: true, typedName };
}
export function parseEventSignup(slugValue: unknown, value: unknown, action: 'reserve' | 'checkout'): EventSignupInput | null {
  const slug = parseEventSlug(slugValue);
  if (!slug || !isRecord(value) || !Array.isArray(value.lines) || value.lines.length === 0 || value.lines.length > EVENT_LINES_MAX) return null;
  const extras = parseEventExtras(value, action === 'reserve' && value.signature !== undefined);
  if (!extras) return null;
  const lines: TicketLine[] = [];
  for (const line of value.lines) {
    if (!isRecord(line) || !isUuid(line.ticketTypeId) || !isPositiveInteger(line.quantity, EVENT_QUANTITY_MAX)) return null;
    lines.push({ ticketTypeId: line.ticketTypeId.toLowerCase(), quantity: line.quantity });
  }
  if (new Set(lines.map(line => line.ticketTypeId)).size !== lines.length) return null;
  const signup: EventSignupInput = { slug, lines, ...extras };
  if (action === 'reserve' && value.signature !== undefined) {
    const input = value.signature;
    const signature = parseMemberSignature(input);
    if (!signature || !isRecord(input) || Object.keys(input).length !== 4
      || !isTextWithinLimit(input.preview, SIGNATURE_PREVIEW_MAX, 1) || !SIGNATURE_PREVIEW_SHAPE.test(input.preview)) return null;
    signup.signature = { ...signature, preview: input.preview };
  }
  return signup;
}
export function parseEventWaitlist(slugValue: unknown, value: unknown): EventWaitlistInput | null {
  const slug = parseEventSlug(slugValue);
  if (!slug || !isRecord(value) || !isUuid(value.ticketTypeId) || !isPositiveInteger(value.quantity, EVENT_QUANTITY_MAX)) return null;
  const extras = parseEventExtras(value);
  return extras ? { slug, ticketTypeId: value.ticketTypeId.toLowerCase(), quantity: value.quantity, ...extras } : null;
}
function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}
function parseQueryId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null;
  const parsed = Number(value); return isPositiveInteger(parsed, BOOKING_ID_MAX) ? parsed : null;
}
export function parseBookingSlots(value: unknown): BookingSlotsInput | null {
  if (!isRecord(value) || !isCalendarDay(value.from) || !isCalendarDay(value.to)) return null;
  const serviceId = parseQueryId(value.serviceId);
  if (serviceId === null) return null;
  const result: BookingSlotsInput = { serviceId, from: value.from, to: value.to };
  for (const field of ['locationId', 'staffId'] as const) {
    if (value[field] === undefined) continue;
    const id = parseQueryId(value[field]); if (id === null) return null;
    result[field] = id;
  }
  return result;
}
function isInstant(value: unknown): value is string {
  return typeof value === 'string' && isCalendarDay(value.slice(0, 10))
    && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    && Number.isFinite(Date.parse(value));
}
export function parseBookingRequest(value: unknown): BookingRequestInput | null {
  if (!isRecord(value) || !isUuid(value.attemptId) || !isPositiveInteger(value.serviceId, BOOKING_ID_MAX)
    || !isInstant(value.startsAt) || !isTextWithinLimit(value.formToken, FORM_TOKEN_MAX, 1)) return null;
  const result: BookingRequestInput = { attemptId: value.attemptId.toLowerCase(), serviceId: value.serviceId, startsAt: value.startsAt, formToken: value.formToken };
  for (const field of ['locationId', 'staffId'] as const) {
    const id = value[field];
    if (id === undefined) continue;
    if (id !== null && !isPositiveInteger(id, BOOKING_ID_MAX)) return null;
    result[field] = id;
  }
  for (const [field, maximum] of [['phone', BOOKING_PHONE_MAX], ['note', BOOKING_NOTE_MAX]] as const) {
    const supplied = value[field];
    if (supplied === undefined) continue;
    if (supplied === null) { result[field] = null; continue; }
    if (typeof supplied !== 'string') return null;
    const normalized = field === 'phone' ? supplied.trim() : supplied;
    if (!isTextWithinLimit(normalized, maximum)) return null;
    result[field] = normalized;
  }
  if (value.website !== undefined) {
    if (!isTextWithinLimit(value.website, BOOKING_WEBSITE_MAX)) return null;
    result.website = value.website;
  }
  if (value.intakePass !== undefined) {
    if (!isTextWithinLimit(value.intakePass, INTAKE_PASS_MAX, 1)) return null;
    result.intakePass = value.intakePass;
  }
  return result;
}

export function parseBookingIntake(value: unknown): BookingIntakeInput | null {
  if (!isRecord(value) || !isPositiveInteger(value.serviceId, BOOKING_ID_MAX)
    || !isTextWithinLimit(value.formToken, FORM_TOKEN_MAX, 1)) return null;
  const result: BookingIntakeInput = { serviceId: value.serviceId, formToken: value.formToken };
  if (value.returnPath !== undefined) {
    if (typeof value.returnPath !== 'string' || !INTAKE_RETURN_PATH.test(value.returnPath)) return null;
    result.returnPath = value.returnPath;
  }
  if (value.website !== undefined) {
    if (!isTextWithinLimit(value.website, BOOKING_WEBSITE_MAX)) return null;
    result.website = value.website;
  }
  return result;
}
