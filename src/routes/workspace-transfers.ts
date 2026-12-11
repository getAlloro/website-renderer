/** Bounded authenticated streams to fixed native workspace endpoints. No bearer URLs, redirects or buffered files. */
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { Transform, pipeline } from 'node:stream';
import type { Request, Response, NextFunction } from 'express';
import { getApiBaseUrl } from '../lib/apiBaseUrl';
import { isSameSiteJsonPost, readMemberToken } from '../middleware/memberSession';
import { context, fail, isCompleteEnvelope, unavailable, type Envelope } from './member-forwarding';
import { WORKSPACE_FILE_BYTES, WORKSPACE_MULTIPART_BYTES, workspaceInput, workspaceSelectors } from './workspace-door-inputs';

const TRANSFER_TIMEOUT_MS = 120_000;
const JSON_BYTES = 8192;
function bounded(max: number, expected?: number): Transform {
  let seen = 0;
  return new Transform({ transform(chunk: Buffer, _encoding, done) {
    seen += chunk.length; done(seen > max ? new Error('transfer-limit') : null, seen > max ? undefined : chunk);
  }, flush(done) { done(expected !== undefined && expected !== seen ? new Error('transfer-length') : undefined); } });
}
function refuse(res: Response): void {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent && !res.destroyed) unavailable(res); else res.destroy();
}
function jsonResponse(upstream: IncomingMessage, res: Response): void {
  const chunks: Buffer[] = []; let size = 0;
  upstream.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > JSON_BYTES) { upstream.destroy(); refuse(res); return; }
    chunks.push(chunk);
  });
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
  upstream.on('error', () => refuse(res));
}
function relay(req: Request, res: Response, path: '/workspaces/documents/upload' | '/workspaces/documents/version-upload' | '/workspaces/files/download',
  query: URLSearchParams, jsonBody?: string): void {
  const ctx = context(req, res); if (!ctx) return;
  const secret = process.env.SITE_MEMBERS_RENDERER_SECRET, token = readMemberToken(req.headers.cookie);
  if (!secret || !token) { refuse(res); return; }
  const url = new URL(`/api/site-members-public${path}${query.size ? `?${query}` : ''}`, getApiBaseUrl());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) { refuse(res); return; }
  const upload = jsonBody === undefined;
  const headers: Record<string, string> = { 'x-alloro-renderer-secret': secret, 'x-alloro-site-host': ctx.host,
    'x-alloro-member-token': token, accept: upload ? 'application/json' : 'application/octet-stream',
    'content-type': upload ? req.get('content-type')! : 'application/json' };
  if (ctx.visitorIp) headers['x-alloro-visitor-ip'] = ctx.visitorIp;
  if (!upload) headers['content-length'] = String(Buffer.byteLength(jsonBody));
  else if (req.get('content-length')) headers['content-length'] = req.get('content-length')!;
  const outbound = (url.protocol === 'https:' ? https : http).request(url, { method: 'POST', headers });
  const timer = setTimeout(() => { outbound.destroy(); refuse(res); }, TRANSFER_TIMEOUT_MS);
  res.once('close', () => { clearTimeout(timer); outbound.destroy(); });
  res.once('finish', () => clearTimeout(timer));
  req.once('aborted', () => outbound.destroy());
  outbound.on('error', () => refuse(res));
  outbound.on('response', upstream => {
    // A refusal can arrive before an upload finishes. Stop forwarding input before returning the private error.
    if (upload && !req.complete) { res.set('Connection', 'close'); req.unpipe(); req.pause(); res.once('finish', () => req.destroy()); }
    const status = upstream.statusCode ?? 503;
    if (status >= 300 && status < 400) { upstream.destroy(); refuse(res); return; }
    if (upload || status !== 200) { jsonResponse(upstream, res); return; }
    const length = upstream.headers['content-length'];
    if (typeof length !== 'string' || !/^[0-9]+$/.test(length) || Number(length) > WORKSPACE_FILE_BYTES) {
      upstream.destroy(); refuse(res); return;
    }
    const disposition = upstream.headers['content-disposition'];
    res.status(200).set('Content-Type', upstream.headers['content-type'] ?? 'application/octet-stream')
      .set('Content-Length', length).set('Content-Disposition', typeof disposition === 'string'
        && disposition.startsWith('attachment;') && disposition.length <= 512 && !/[\r\n]/.test(disposition) ? disposition : 'attachment');
    pipeline(upstream, bounded(WORKSPACE_FILE_BYTES, Number(length)), res, error => { if (error) res.destroy(); });
  });
  if (!upload) { outbound.end(jsonBody); return; }
  const limit = bounded(WORKSPACE_MULTIPART_BYTES);
  limit.on('error', () => { outbound.destroy(); if (!res.headersSent) fail(res, 413, 'PAYLOAD_TOO_LARGE', 'A file can be up to 50 MiB.'); });
  req.pipe(limit).pipe(outbound);
}

export function relayWorkspaceUpload(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get('origin');
  if (!origin || !req.is('multipart/form-data') || !isSameSiteJsonPost({ origin, host: req.get('host'), contentType: 'application/json' })) {
    fail(res, 403, 'FORBIDDEN', 'This request is not allowed.'); return;
  }
  const version = req.params.documentId !== undefined, ids = workspaceSelectors(req, version ? 'documentId' : undefined);
  if (!ids || Object.keys(req.query).length) { fail(res, 400, 'INVALID_REQUEST', 'Check the client work details.'); return; }
  const length = req.get('content-length');
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > WORKSPACE_MULTIPART_BYTES)) {
    fail(res, 413, 'PAYLOAD_TOO_LARGE', 'A file can be up to 50 MiB.'); return;
  }
  const query = new URLSearchParams(Object.entries(ids).map(([key, value]): [string, string] => [key, String(value)]));
  try { relay(req, res, version ? '/workspaces/documents/version-upload' : '/workspaces/documents/upload', query); }
  catch (error) { next(error); }
}
export function relayWorkspaceDownload(req: Request, res: Response, next: NextFunction): void {
  const ids = workspaceSelectors(req, 'versionId');
  if (!ids || !workspaceInput(req.body ?? {}, []) || Object.keys(req.query).length) {
    fail(res, 400, 'INVALID_REQUEST', 'Check the client work details.'); return;
  }
  try { relay(req, res, '/workspaces/files/download', new URLSearchParams(), JSON.stringify(ids)); }
  catch (error) { next(error); }
}
