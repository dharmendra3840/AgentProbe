// https://docs.expo.dev/guides/customizing-metro/
const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// expo-sqlite on the web is SQLite compiled to WebAssembly. Without `wasm` as
// an asset extension Metro cannot resolve it, and the web bundle fails at
// `import "./wa-sqlite/wa-sqlite.wasm"` — which is why `npm run web` did not
// start. Native bundles never load the file, so this changes nothing there.
config.resolver.assetExts.push('wasm');

// The web build of SQLite runs in a worker and needs SharedArrayBuffer, which
// browsers only expose to cross-origin-isolated pages. These two headers opt
// the dev server in. A statically hosted export needs the same headers from
// its host.
config.server.enhanceMiddleware = (middleware) => (req, res, next) => {
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  return middleware(req, res, next);
};

module.exports = config;
