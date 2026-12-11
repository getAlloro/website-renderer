/** Bounded streams to three fixed profile endpoints. Approved public photos still pass native publication checks. */
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { Transform, pipeline } from 'node:stream';
import type { Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { isSameSiteJsonPost, readMemberToken } from '../middleware/memberSession';
import { context, fail, isCompleteEnvelope, unavailable, type Envelope } from './member-forwarding';
import { PROFILE_MULTIPART_BYTES, PROFILE_PHOTO_BYTES, profileId } from './profile-door-inputs';

type PhotoPath = '/consultant-profile/own/photo-upload' | '/consultant-profile/own/photo-read' | '/consultants/photo';
const TRANSFER_TIMEOUT_MS = 120_000;
const JSON_RESPONSE_BYTES = 32 * 1024;
function bounded(max: number, expected?: number): Transform {
  let seen = 0;
  return new Transform({ transform(chunk: Buffer, _encoding, done) {
    seen += chunk.length; done(seen > max ? new Error('transfer-limit') : null, seen > max ? undefined : chunk);
  }, flush(done) { done(expected !== undefined && seen !== expected ? new Error('transfer-length') : undefined); } });
}
function refuse(res: Response): void {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) unavailable(res); else res.destroy();
}
function jsonResponse(upstream: IncomingMessage, res: Response): void {
  const chunks: Buffer[] = []; let size = 0;
  upstream.on('data', (chunk: Buffer) => {
    size += chunk.length; if (size > JSON_RESPONSE_BYTES) { upstream.destroy(); refuse(res); return; } chunks.push(chunk);
  });
  upstream.on('error', () => refuse(res));
  upstream.on('end', () => {
    if (res.destroyed || res.writableEnded) return;
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Envelope;
      if (!body || typeof body.success !== 'boolean' || !isCompleteEnvelope(body)) { refuse(res); return; }
      const retry = upstream.headers['retry-after'];
      if (typeof retry === 'string' && /^[0-9]{1,6}$/.test(retry)) res.set('Retry-After', retry);
      res.status(upstream.statusCode ?? 503).json(body);
    } catch { refuse(res); }
  });
}
function relay(req: Request, res: Response, path: PhotoPath, value?: Record<string, string>): void {
  const ctx = context(req, res); if (!ctx) return;
  const secret = process.env.SITE_MEMBERS_RENDERER_SECRET, token = readMemberToken(req.headers.cookie);
  if (!secret || path !== '/consultants/photo' && !token) { refuse(res); return; }
  const url = new URL('/api/site-members-public' + path, getApiBaseUrl());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) { refuse(res); return; }
  const upload = value === undefined, jsonBody = upload ? undefined : JSON.stringify(value);
  const headers: Record<string, string> = { 'x-alloro-renderer-secret': secret, 'x-alloro-site-host': ctx.host,
    accept: upload ? 'application/json' : 'image/webp', 'content-type': upload ? req.get('content-type')! : 'application/json' };
  if (token) headers['x-alloro-member-token'] = token;
  if (ctx.visitorIp) headers['x-alloro-visitor-ip'] = ctx.visitorIp;
  if (jsonBody !== undefined) headers['content-length'] = String(Buffer.byteLength(jsonBody));
  else if (req.get('content-length')) headers['content-length'] = req.get('content-length')!;
  const outbound = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', headers });
  const timer = setTimeout(() => { outbound.destroy(); refuse(res); }, TRANSFER_TIMEOUT_MS);
  res.once('close', () => { clearTimeout(timer); outbound.destroy(); }); res.once('finish', () => clearTimeout(timer));
  req.once('aborted', () => outbound.destroy()); outbound.on('error', () => refuse(res));
  outbound.on('response', upstream => {
    if (upload && !req.complete) { res.set('Connection', 'close'); req.unpipe(); req.pause(); res.once('finish', () => req.destroy()); }
    const status = upstream.statusCode ?? 503;
    if (status >= 300 && status < 400) { upstream.destroy(); refuse(res); return; }
    if (upload || status !== 200) { jsonResponse(upstream, res); return; }
    const length = upstream.headers['content-length'];
    if (upstream.headers['content-type'] !== 'image/webp' || typeof length !== 'string' || !/^[0-9]+$/.test(length)
      || Number(length) < 1 || Number(length) > PROFILE_PHOTO_BYTES) { upstream.destroy(); refuse(res); return; }
    res.status(200).set('Content-Type', 'image/webp').set('Content-Length', length)
      .set('Content-Disposition', 'inline; filename="consultant-photo.webp"').set('Content-Security-Policy', "default-src 'none'; sandbox");
    pipeline(upstream, bounded(PROFILE_PHOTO_BYTES, Number(length)), res, error => { if (error) res.destroy(); });
  });
  if (jsonBody !== undefined) { outbound.end(jsonBody); return; }
  const limit = bounded(PROFILE_MULTIPART_BYTES);
  limit.on('error', () => { outbound.destroy(); if (!res.headersSent) fail(res, 413, 'PAYLOAD_TOO_LARGE', 'A photo can be up to 8 MiB.'); });
  req.pipe(limit).pipe(outbound);
}
export function relayProfileUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.get('origin') || !req.is('multipart/form-data') || !isSameSiteJsonPost({ origin: req.get('origin'), host: req.get('host'), contentType: 'application/json' })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  if (Object.keys(req.query).length) { fail(res, 400, 'INVALID_REQUEST', 'Check the profile details.'); return; }
  const length = req.get('content-length');
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > PROFILE_MULTIPART_BYTES)) {
    fail(res, 413, 'PAYLOAD_TOO_LARGE', 'A photo can be up to 8 MiB.'); return;
  }
  try { relay(req, res, '/consultant-profile/own/photo-upload'); } catch (error) { next(error); }
}
export function relayProfilePhoto(req: Request, res: Response, next: NextFunction): void {
  const publicPhoto = req.params.postId !== undefined, postId = publicPhoto ? profileId(req.params.postId) : null;
  if (Object.keys(req.query).length || publicPhoto && !postId) { fail(res, 400, 'INVALID_REQUEST', 'Check the profile details.'); return; }
  try { relay(req, res, publicPhoto ? '/consultants/photo' : '/consultant-profile/own/photo-read', postId ? { postId } : {}); }
  catch (error) { next(error); }
}
