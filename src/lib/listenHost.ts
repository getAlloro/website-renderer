/** Deployment binding only. Production keeps its existing wildcard; contained runtimes stay local. */
const DEFAULT_LISTEN_HOST = '0.0.0.0';
const LOOPBACK_HOST = '127.0.0.1';

export function resolveListenHost(raw: string | undefined, isLocalRuntime: boolean): string {
  if (raw !== undefined && raw !== DEFAULT_LISTEN_HOST && raw !== LOOPBACK_HOST) {
    throw new Error('RENDERER_BIND_HOST must be 127.0.0.1 or 0.0.0.0.');
  }
  return isLocalRuntime ? LOOPBACK_HOST : raw ?? DEFAULT_LISTEN_HOST;
}
