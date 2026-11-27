/**
 * Allows plain-HTTP requests in release builds on Android.
 *
 * The live-model path talks to a proxy the developer runs on their own machine
 * (`npm run proxy`), reached at `http://<LAN address>:8787`. Android blocks
 * cleartext traffic by default from API 28, and only debug builds are exempt —
 * so without this, the proxy works under `expo start` and silently fails in the
 * installed APK with "Network request failed".
 *
 * This is deliberately the dev-proxy trade-off, not a recommendation: a proxy
 * deployed anywhere beyond your own network should be served over HTTPS, at
 * which point this plugin can be removed from app.json.
 *
 * iOS needs the matching exception and gets it from `ios.infoPlist` in
 * app.json (`NSAllowsLocalNetworking`), which is scoped to local addresses.
 */

const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:usesCleartextTraffic'] = 'true';
    return mod;
  });
};
