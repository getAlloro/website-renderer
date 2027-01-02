/** Only compiled packages can serve an installation. No dynamic modules, paths or customer assets. */
import { APP_CSS, APP_JS } from './organization-app-assets';

type Release = Readonly<{
  key: string;
  version: number;
  packageRef: string;
  kind: 'base-camp' | 'directory';
}>;

export type AppPackage = Readonly<{
  release: Release;
  css: string;
  js: string;
  renderHome?: (displayName: string) => string;
}>;

const legacy: Release = Object.freeze({
  key: 'base-camp', version: 17, packageRef: 'base-camp/v17', kind: 'base-camp',
});
export const LEGACY_REVIEW: AppPackage = Object.freeze({ release: legacy, css: APP_CSS, js: APP_JS });
const packages: readonly AppPackage[] = Object.freeze([LEGACY_REVIEW]);

/** Serialized in the same shape as Alloro's supported releases, without executable assets. */
export const RENDERER_RELEASES = Object.freeze(packages.map(pkg => pkg.release));

export function appRelease(key: unknown, version: unknown): AppPackage | undefined {
  return packages.find(pkg => pkg.release.key === key && pkg.release.version === version);
}

export function appAssetRoot(pkg: AppPackage): string {
  return '/app-assets/' + pkg.release.packageRef + '/';
}
