const fs = require('fs');
const path = require('path');
const {
  loadBundledNotoFonts,
  resolveBrowserExecutablePath,
} = require('../utils/prescriptionPdfFontUtils');

const ASSETS_ROOT = path.resolve(__dirname, '../assets');
const TIMEZONE = 'Asia/Kolkata';

const OPTIONAL_CLINIC_SETTINGS = Object.freeze({
  clinicName: (process.env.CLINIC_NAME || 'Dental Care').trim() || 'Dental Care',
  address: process.env.CLINIC_ADDRESS ? String(process.env.CLINIC_ADDRESS).trim() : null,
  phone: process.env.CLINIC_PHONE ? String(process.env.CLINIC_PHONE).trim() : null,
  email: process.env.CLINIC_EMAIL ? String(process.env.CLINIC_EMAIL).trim() : null,
  website: process.env.CLINIC_WEBSITE ? String(process.env.CLINIC_WEBSITE).trim() : null,
});

const PDF_RENDER_LIMITS = Object.freeze({
  renderTimeoutMs: 15000,
  maxConcurrentRenders: 4,
  maxOutputPdfBytes: 15 * 1024 * 1024,
});

function resolveSafeLocalLogoPath(explicitLogoPath) {
  const configured = explicitLogoPath !== undefined ? explicitLogoPath : process.env.CLINIC_LOGO_PATH;
  if (configured !== undefined && configured !== null && String(configured).trim() !== '') {
    const raw = String(configured).trim();
    if (raw.includes('\0') || raw.includes('..') || /[\\/]/.test(raw)) {
      return null;
    }
  }
  const candidate =
    configured && String(configured).trim() !== ''
      ? path.resolve(ASSETS_ROOT, 'images', path.basename(String(configured).trim()))
      : path.join(ASSETS_ROOT, 'images', 'clinic-logo.png');

  if (!candidate.startsWith(ASSETS_ROOT)) {
    return null;
  }
  if (!/\.(png|jpe?g)$/i.test(candidate)) {
    return null;
  }
  if (!fs.existsSync(ASSETS_ROOT) || !fs.existsSync(candidate)) {
    return null;
  }
  try {
    const realRoot = fs.realpathSync(ASSETS_ROOT);
    const realCandidate = fs.realpathSync(candidate);
    const rel = path.relative(realRoot, realCandidate);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    const stat = fs.statSync(realCandidate);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 2 * 1024 * 1024) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

function resolveFontConfig() {
  const { inventory } = loadBundledNotoFonts();
  const browserExecutablePath = resolveBrowserExecutablePath();

  return {
    rendererEngine: 'chromium-harfbuzz',
    browserExecutablePath,
    hasUnicodeIndicFont: inventory.some((f) => f.script === 'Gujarati') && inventory.some((f) => f.script === 'Devanagari'),
    supportedScripts: Object.freeze(['Latin', 'Gujarati', 'Devanagari']),
    fontLicense: 'OFL-1.1',
    fonts: inventory,
    fontSource: '@fontsource/noto-sans + noto-sans-gujarati + noto-sans-devanagari (OFL-1.1)',
  };
}

module.exports = {
  TIMEZONE,
  ASSETS_ROOT,
  OPTIONAL_CLINIC_SETTINGS,
  PDF_RENDER_LIMITS,
  resolveSafeLocalLogoPath,
  resolveFontConfig,
};
