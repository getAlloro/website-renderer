/** Nine fixed private routes; none accepts a target URL or caller-supplied identity. */
import express, { Router, type Request, type Response, type NextFunction, type RequestHandler } from 'express';
import { isSameSiteJsonPost } from '../middleware/memberSession';
import { fail, forwardMemberCall, requireMemberCookie, type MemberDoorPath } from './member-forwarding';
import { parseBookingIntake, parseBookingRequest, parseBookingSlots, parseEventSignup, parseEventSlug, parseEventWaitlist, type MemberDoorBody } from './member-door-inputs';

const FEATURE_PREFIX = /^\/_members\/(?:events|bookings)(?:\/|$)/i;
// Match the app's early member protection: three event writes 16 KiB, reads/bookings 8 KiB.
const MEMBER_READ_BOOKING_BODY_LIMIT = '8kb';
const MEMBER_EVENT_WRITE_BODY_LIMIT = '16kb';
const smallBody = express.json({ limit: MEMBER_READ_BOOKING_BODY_LIMIT, type: 'application/json' });
const eventBody = express.json({ limit: MEMBER_EVENT_WRITE_BODY_LIMIT, type: 'application/json' });

export const memberDoorRouter = Router();

// Run before cookie, Origin or parser refusals, including unknown methods/paths in these families.
memberDoorRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (FEATURE_PREFIX.test(req.path)) {
    res.set('Cache-Control', 'private, no-store').set('X-Robots-Tag', 'noindex, nofollow').vary('Cookie');
  }
  next();
});

function requireSameSiteJson(req: Request, res: Response, next: NextFunction): void {
  const origin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
  // A read normally has no body/type. If supplied, its Origin and content type must be safe too.
  const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
  const contentType = req.method === 'GET' && !hasBody ? req.headers['content-type'] ?? 'application/json' : req.headers['content-type'];
  if (!isSameSiteJsonPost({ origin, host: req.headers.host, contentType })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  next();
}

type Input = (req: Request) => MemberDoorBody | null;
function addRoute(method: 'get' | 'post', browserPath: string, appPath: MemberDoorPath, readInput: Input, parser: RequestHandler = smallBody): void {
  // Express implicitly maps HEAD onto GET; these are exactly nine method/path pairs.
  const exactMethod: RequestHandler = (req, _res, next) => { if (req.method !== method.toUpperCase()) next('route'); else next(); };
  memberDoorRouter[method](browserPath, exactMethod, requireMemberCookie, requireSameSiteJson, parser, (req: Request, res: Response, next: NextFunction) => {
    // Private intake must retain an actual served origin, including a local renderer port.
    if (appPath === '/bookings/intake-link' && typeof req.headers.origin !== 'string') {
      fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
    }
    const body = readInput(req);
    if (!body) { fail(res, 400, 'INVALID_REQUEST', 'This request is not valid.'); return; }
    forwardMemberCall(req, res, appPath, body).catch(next);
  });
}

addRoute('get', '/_members/events', '/events/list', () => ({}));
addRoute('get', '/_members/events/:slug', '/events/read', req => {
  const slug = parseEventSlug(req.params.slug); return slug ? { slug } : null;
});
addRoute('post', '/_members/events/:slug/reserve', '/events/reserve', req => parseEventSignup(req.params.slug, req.body, 'reserve'), eventBody);
addRoute('post', '/_members/events/:slug/checkout', '/events/checkout', req => parseEventSignup(req.params.slug, req.body, 'checkout'), eventBody);
addRoute('post', '/_members/events/:slug/waitlist', '/events/waitlist', req => parseEventWaitlist(req.params.slug, req.body), eventBody);
addRoute('get', '/_members/bookings/config', '/bookings/config', () => ({}));
addRoute('get', '/_members/bookings/slots', '/bookings/slots', req => parseBookingSlots(req.query));
addRoute('post', '/_members/bookings/requests', '/bookings/requests', req => parseBookingRequest(req.body));
addRoute('post', '/_members/bookings/intake-link', '/bookings/intake-link', req => parseBookingIntake(req.body));

// Do not let unknown feature requests reach legacy parsers or the site's page renderer.
memberDoorRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (FEATURE_PREFIX.test(req.path)) { fail(res, 404, 'NOT_FOUND', 'Not found.'); return; }
  next();
});
// Parser/transport errors propagate to the existing membersRouter error handler with private headers intact.
