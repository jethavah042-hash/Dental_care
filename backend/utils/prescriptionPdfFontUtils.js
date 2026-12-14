const fs = require('fs');
const path = require('path');
const { httpError } = require('./prescriptionServiceHelpers');

const FONT_ASSETS_DIR = path.resolve(__dirname, '../assets/fonts');

const BUNDLED_FONT_DEFINITIONS = Object.freeze([
  {
    family: 'Noto Sans',
    packageName: '@fontsource/noto-sans',
    script: 'Latin',
    weight: 400,
    file: 'noto-sans-latin-400-normal.woff2',
    license: 'OFL-1.1',
  },
  {
    family: 'Noto Sans',
    packageName: '@fontsource/noto-sans',
    script: 'Latin',
    weight: 700,
    file: 'noto-sans-latin-700-normal.woff2',
    license: 'OFL-1.1',
  },
  {
    family: 'Noto Sans Gujarati',
    packageName: '@fontsource/noto-sans-gujarati',
    script: 'Gujarati',
    weight: 400,
    file: 'noto-sans-gujarati-gujarati-400-normal.woff2',
    license: 'OFL-1.1',
  },
  {
    family: 'Noto Sans Gujarati',
    packageName: '@fontsource/noto-sans-gujarati',
    script: 'Gujarati',
    weight: 700,
    file: 'noto-sans-gujarati-gujarati-700-normal.woff2',
    license: 'OFL-1.1',
  },
  {
    family: 'Noto Sans Devanagari',
    packageName: '@fontsource/noto-sans-devanagari',
    script: 'Devanagari',
    weight: 400,
    file: 'noto-sans-devanagari-devanagari-400-normal.woff2',
    license: 'OFL-1.1',
  },
  {
    family: 'Noto Sans Devanagari',
    packageName: '@fontsource/noto-sans-devanagari',
    script: 'Devanagari',
    weight: 700,
    file: 'noto-sans-devanagari-devanagari-700-normal.woff2',
    license: 'OFL-1.1',
  },
]);

let cachedFontFaces = null;
let cachedFontInventory = null;

function resolveFontsourcePackageVersion(packageName) {
  try {
    const pkgPath = require.resolve(`${packageName}/package.json`);
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version || 'unknown';
  } catch {
    return 'unavailable';
  }
}

function loadBundledNotoFonts() {
  if (cachedFontFaces && cachedFontInventory) {
    return { css: cachedFontFaces, inventory: cachedFontInventory };
  }

  const cssRules = [];
  const inventory = [];

  for (const def of BUNDLED_FONT_DEFINITIONS) {
    const pkgRoot = path.dirname(require.resolve(`${def.packageName}/package.json`));
    const fontPath = path.join(pkgRoot, 'files', def.file);
    if (!fs.existsSync(fontPath)) {
      throw new Error(`Required open-source font asset missing: ${def.packageName}/files/${def.file}`);
    }
    const base64 = fs.readFileSync(fontPath).toString('base64');
    cssRules.push(
      `@font-face { font-family: '${def.family}'; font-style: normal; font-weight: ${def.weight}; font-display: block; src: url('data:font/woff2;base64,${base64}') format('woff2'); }`
    );
    inventory.push({
      family: def.family,
      packageName: def.packageName,
      version: resolveFontsourcePackageVersion(def.packageName),
      license: def.license,
      weight: def.weight,
      script: def.script,
      file: def.file,
    });
  }

  cachedFontFaces = cssRules.join('\n');
  cachedFontInventory = Object.freeze(inventory);
  return { css: cachedFontFaces, inventory: cachedFontInventory };
}

function resolveBrowserExecutablePath() {
  if (process.env.PDF_BROWSER_EXECUTABLE_PATH) {
    const envPath = path.resolve(String(process.env.PDF_BROWSER_EXECUTABLE_PATH));
    if (fs.existsSync(envPath)) return envPath;
    return null;
  }

  try {
    const { chromium } = require('playwright-core');
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) {
      return pwPath;
    }
  } catch {
    // Fallback to OS browser channels below
  }

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/google-chrome',
            '/usr/bin/microsoft-edge',
          ];

  return candidates.find((p) => fs.existsSync(p)) || null;
}

/**
 * Verify every character in rendered clinical text belongs to our verified
 * font coverage (Basic/Extended Latin, Devanagari, Gujarati, common Unicode punctuation/math/symbols).
 * Prevents tofu boxes, Helvetica silent corruption, or unsupported script output.
 */
function isSupportedCodePoint(cp) {
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true; // tab, LF, CR
  if (cp >= 0x20 && cp <= 0x7e) return true; // ASCII printable
  if (cp >= 0x00a0 && cp <= 0x024f) return true; // Latin-1 Supplement + Latin Extended-A/B
  if (cp >= 0x0900 && cp <= 0x097f) return true; // Devanagari (Hindi)
  if (cp >= 0x0a80 && cp <= 0x0aff) return true; // Gujarati
  if (cp >= 0x2000 && cp <= 0x206f) {
    // General punctuation (preserve standard dashes, quotes, zero-width joiners/non-joiners for Indic, block bidi overrides)
    if ((cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069)) return false;
    return true;
  }
  if (cp === 0x20a8 || cp === 0x20b9) return true; // Rupee signs Rs / ₹
  if (cp >= 0x2100 && cp <= 0x22ff) return true; // Letterlike, arrows, clinical math symbols (°, ±, ≤, ≥, ×, ÷)
  return false;
}

function collectStringsDeep(value, out = []) {
  if (value === null || value === undefined) return out;
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (value instanceof Date) return out;
  if (Array.isArray(value)) {
    for (const item of value) collectStringsDeep(item, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const key of Object.keys(value)) {
      collectStringsDeep(value[key], out);
    }
  }
  return out;
}

function inspectPdfTextSupport(pdfData) {
  const strings = collectStringsDeep(pdfData);
  let hasGujarati = false;
  let hasDevanagari = false;
  const unsupportedCodePoints = new Set();

  for (const str of strings) {
    for (const ch of str) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x0a80 && cp <= 0x0aff) hasGujarati = true;
      if (cp >= 0x0900 && cp <= 0x097f) hasDevanagari = true;
      if (!isSupportedCodePoint(cp)) {
        unsupportedCodePoints.add(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
      }
    }
  }

  return {
    hasGujarati,
    hasDevanagari,
    hasIndic: hasGujarati || hasDevanagari,
    unsupportedCodePoints: Array.from(unsupportedCodePoints),
  };
}

function validatePdfRenderableText(pdfData, browserExecutable = resolveBrowserExecutablePath()) {
  const analysis = inspectPdfTextSupport(pdfData);
  if (analysis.unsupportedCodePoints.length > 0) {
    throw httpError(
      'Prescription contains unsupported characters or control codes that cannot be safely rendered in the PDF.',
      422
    );
  }
  if (!browserExecutable) {
    throw httpError(
      'Prescription PDF renderer browser runtime is unavailable on this host; refusing unverified fallback rendering.',
      503
    );
  }
  loadBundledNotoFonts();
  return analysis;
}

module.exports = {
  FONT_ASSETS_DIR,
  BUNDLED_FONT_DEFINITIONS,
  loadBundledNotoFonts,
  resolveBrowserExecutablePath,
  isSupportedCodePoint,
  inspectPdfTextSupport,
  validatePdfRenderableText,
};
