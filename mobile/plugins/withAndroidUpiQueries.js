const { withAndroidManifest } = require("@expo/config-plugins");

const UPI_PACKAGES = [
  "com.google.android.apps.nbu.paisa.user",
  "com.phonepe.app",
  "net.one97.paytm",
  "in.org.npci.upiapp",
  "com.dreamplug.androidapp",
];

const UPI_SCHEMES = ["upi", "tez", "phonepe", "paytmmp", "bhim", "credpay"];

/**
 * Adds Android 11–16 (API 30–36) <queries> package and scheme visibility
 * so PayU WebView can detect and launch installed UPI apps cleanly.
 */
module.exports = function withAndroidUpiQueries(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    if (!manifest.queries) {
      manifest.queries = [{}];
    }
    const queriesBlock = manifest.queries[0] || {};
    manifest.queries[0] = queriesBlock;

    if (!Array.isArray(queriesBlock.package)) {
      queriesBlock.package = [];
    }
    const existingPkgs = new Set(
      queriesBlock.package
        .map((p) => p?.$?.["android:name"])
        .filter(Boolean)
    );
    for (const pkg of UPI_PACKAGES) {
      if (!existingPkgs.has(pkg)) {
        queriesBlock.package.push({ $: { "android:name": pkg } });
      }
    }

    if (!Array.isArray(queriesBlock.intent)) {
      queriesBlock.intent = [];
    }
    const existingSchemes = new Set(
      queriesBlock.intent
        .flatMap((i) => i?.data ?? [])
        .map((d) => d?.$?.["android:scheme"])
        .filter(Boolean)
    );
    for (const scheme of UPI_SCHEMES) {
      if (!existingSchemes.has(scheme)) {
        queriesBlock.intent.push({
          action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
          data: [{ $: { "android:scheme": scheme } }],
        });
      }
    }

    return cfg;
  });
};
