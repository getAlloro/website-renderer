/** Preload explicitly in an isolated renderer after build. No production import or environment switch. */
const catalog = require('../../dist/services/organization-app-releases');
const base = catalog.appRelease('base-camp', 17);
const fixtures = [
  {
    release: { key: 'base-camp', version: 18, packageRef: 'base-camp/v18', kind: 'base-camp' },
    css: base.css + '\nhtml[data-alloro-app] { --sample-release: 18 }',
    js: base.js + '\ndocument.documentElement.dataset.sampleVersion="18";',
  },
  {
    release: { key: 'resource-directory', version: 1, packageRef: 'resource-directory/v1', kind: 'directory' },
    css: 'body{background:#f6f8f2;color:#17372e;font:1rem/1.6 system-ui}main{max-width:42rem;margin:6vh auto;padding:1.5rem}li{border-top:1px solid #bec8c4;padding:1rem}',
    js: 'document.documentElement.dataset.directoryReady="true";',
    renderHome: name => '<h1>' + name + '</h1><h2>Resource directory</h2><ul><li>Getting started</li><li>Helpful contacts</li></ul>',
  },
];
const shipped = catalog.appRelease;
const releases = fixtures.map(pkg => pkg.release);
catalog.appRelease = (key, version) => shipped(key, version) ??
  fixtures.find(pkg => pkg.release.key === key && pkg.release.version === version);
catalog.RENDERER_RELEASES = [...catalog.RENDERER_RELEASES, ...releases];
module.exports = { releases };
