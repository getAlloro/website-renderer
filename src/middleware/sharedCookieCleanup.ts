import { Request, Response, NextFunction } from 'express';
import { hostWithoutPort } from './memberSession';

/** Sites on the Alloro domain do not use this cookie, so it is removed when a browser sends it to one. */
const COOKIE_NAME = 'auth_token';
const COOKIE_DOMAIN = 'getalloro.com';

/** Name, Domain and Path must match how the cookie was set, or the browser keeps it. */
export const CLEAR_SHARED_COOKIE = `${COOKIE_NAME}=; Domain=.${COOKIE_DOMAIN}; Path=/; Max-Age=0; Secure; SameSite=Lax`;

function isAlloroHost(hostHeader: string | undefined): boolean {
  const host = hostWithoutPort(hostHeader);
  return host === COOKIE_DOMAIN || host.endsWith(`.${COOKIE_DOMAIN}`);
}

/** True when the Cookie header holds a cookie with exactly this name. The value is not read. */
function sendsSharedCookie(cookieHeader: string | undefined): boolean {
  if (!cookieHeader) return false;
  return cookieHeader.split(';').some((part) => {
    const separator = part.indexOf('=');
    return separator >= 0 && part.slice(0, separator).trim() === COOKIE_NAME;
  });
}

function isPageWithoutCacheRule(res: Response): boolean {
  return !res.hasHeader('Cache-Control') && /^text\/html\b/i.test(String(res.getHeader('Content-Type') ?? ''));
}

/**
 * Clears the shared cookie on Alloro hosts. Every other request passes through untouched.
 * The header is appended so cookies set by later routes are still sent. Routes choose their own
 * Cache-Control, so the page default is applied only when the headers are about to go out.
 */
export function sharedCookieCleanup(req: Request, res: Response, next: NextFunction): void {
  if (!isAlloroHost(req.headers.host) || !sendsSharedCookie(req.headers.cookie)) {
    next();
    return;
  }

  res.append('Set-Cookie', CLEAR_SHARED_COOKIE);

  const writeHead = res.writeHead;
  res.writeHead = function writeHeadWithPageDefault(this: Response, ...args: unknown[]) {
    if (isPageWithoutCacheRule(res)) res.setHeader('Cache-Control', 'private, no-store');
    return Reflect.apply(writeHead, this, args);
  } as typeof res.writeHead;

  next();
}
