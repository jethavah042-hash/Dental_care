# Dental Care Prescription PDF Fonts & Rendering Runtime

## Bundled Open-Source Fonts (SIL Open Font License 1.1)

Prescription PDFs embed portable, open-source `@fontsource` fonts directly from `node_modules` at runtime (no dynamic external font downloads during HTTP requests, and no proprietary Microsoft Windows fonts redistributed):

| Family | Script Coverage | NPM Package | Installed Version | License |
| :--- | :--- | :--- | :--- | :--- |
| `Noto Sans` (`400`, `700`) | Latin / Unicode Punctuation / Clinical Symbols | `@fontsource/noto-sans` | `5.3.1` | `OFL-1.1` |
| `Noto Sans Gujarati` (`400`, `700`) | Gujarati (`U+0A80..U+0AFF`) incl. conjuncts & vowel signs | `@fontsource/noto-sans-gujarati` | `5.3.1` | `OFL-1.1` |
| `Noto Sans Devanagari` (`400`, `700`) | Devanagari / Hindi (`U+0900..U+097F`) incl. conjuncts & matras | `@fontsource/noto-sans-devanagari` | `5.3.2` | `OFL-1.1` |

## Why HarfBuzz via Controlled Local Chromium Is Used

PDFKit (`fontkit@3.0.0`) uses generic OpenType tables rather than a full Indic Universal Shaping Engine (USE), which misorders Devanagari/Gujarati rephs (`દર્દ`, `दर्द`) and left-side combining vowel signs (`लिए`).
`prescriptionPdfTemplate.js` uses `playwright-core` with local Chromium's HarfBuzz + Skia text shaper under hardened offline settings (`javaScriptEnabled: false`, strict Content-Security-Policy blocking non-`data:` URIs, zero external requests, zero `file://` access, bounded timeouts, and HTML entity escaping).

## Container / Linux Deployment Requirements

1. Install backend dependencies (`npm ci --omit=dev`).
2. Ensure Chromium or Google Chrome / Microsoft Edge is installed in the runtime image, OR install Playwright Chromium (`npx playwright-core install chromium`) and optionally set `PDF_BROWSER_EXECUTABLE_PATH`.
3. Proprietary Windows fonts (`Nirmala.ttf`, `NirmalaB.ttf`) are neither required nor redistributed.
