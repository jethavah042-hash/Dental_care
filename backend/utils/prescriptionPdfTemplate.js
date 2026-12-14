const fs = require('fs');
const path = require('path');
const moment = require('moment-timezone');
const { chromium } = require('playwright-core');
const {
  TIMEZONE,
  OPTIONAL_CLINIC_SETTINGS,
  PDF_RENDER_LIMITS,
  resolveSafeLocalLogoPath,
} = require('../config/prescriptionPdfConfig');
const {
  loadBundledNotoFonts,
  resolveBrowserExecutablePath,
  validatePdfRenderableText,
} = require('./prescriptionPdfFontUtils');

const COLORS = Object.freeze({
  primary: '#0F766E',
  primaryDark: '#115E59',
  primaryLight: '#F0FDFA',
  border: '#CBD5E1',
  textDark: '#0F172A',
  textMuted: '#475569',
  surfaceLight: '#F8FAFC',
  amberBg: '#FFFBEB',
  amberBorder: '#D97706',
  amberText: '#92400E',
  redBg: '#FEF2F2',
  redBorder: '#DC2626',
  redText: '#991B1B',
  white: '#FFFFFF',
});

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;

let sharedBrowserPromise = null;
let activeRenderCount = 0;
let idleCloseTimer = null;
const waitQueue = [];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\u202a|\u202b|\u202c|\u202d|\u202e|\u2066|\u2067|\u2068|\u2069/g, '');
}

function escapeHtmlPreservingLines(value) {
  return escapeHtml(value).replace(/\r?\n/g, '<br>');
}

function formatIstDateTime(value) {
  if (!value) return 'N/A';
  const m = moment(value);
  if (!m.isValid()) return 'N/A';
  return `${m.tz(TIMEZONE).format('DD MMM YYYY, hh:mm A')} IST`;
}

function formatIstDateOnly(value) {
  if (!value) return 'N/A';
  const m = moment(value);
  if (!m.isValid()) return 'N/A';
  return m.tz(TIMEZONE).format('DD MMM YYYY');
}

function formatFrequencyText(freq) {
  if (!freq || typeof freq !== 'object') return 'Not specified';
  const parts = [];
  if (freq.type) parts.push(String(freq.type).replace(/_/g, ' '));
  if (freq.timesPerDay !== undefined) parts.push(`${freq.timesPerDay} time(s)/day`);
  if (freq.intervalHours !== undefined) parts.push(`every ${freq.intervalHours} hour(s)`);
  if (freq.instructions) parts.push(String(freq.instructions));
  return parts.join(' - ') || 'Not specified';
}

function formatDoseText(dose) {
  if (!dose || typeof dose !== 'object') return 'Not specified';
  const lead = [];
  if (dose.amount !== undefined) lead.push(String(dose.amount));
  if (dose.unit) lead.push(String(dose.unit));
  const prefix = lead.join(' ');
  if (prefix && dose.instructions) return `${prefix} (${dose.instructions})`;
  return prefix || dose.instructions || 'Not specified';
}

function formatDurationText(duration) {
  if (!duration || typeof duration !== 'object') return 'Not specified';
  if (duration.value !== undefined && duration.unit) {
    return `${duration.value} ${duration.unit}${duration.instructions ? ` (${duration.instructions})` : ''}`;
  }
  return duration.instructions || duration.unit || 'Not specified';
}

function formatQuantityText(quantity, quantityUnit) {
  if (quantity === undefined && !quantityUnit) return 'Not specified';
  if (quantity !== undefined && quantityUnit) return `${quantity} ${quantityUnit}`;
  return String(quantity ?? quantityUnit);
}

function formatFoodTiming(foodTiming, foodTimingInstructions) {
  const base = foodTiming ? String(foodTiming).replace(/_/g, ' ') : '';
  if (base && foodTimingInstructions) return `${base} (${foodTimingInstructions})`;
  return base || foodTimingInstructions || null;
}

function resolveSafeLogoDataUri() {
  const logoPath = resolveSafeLocalLogoPath();
  if (!logoPath) return null;
  try {
    const ext = path.extname(logoPath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
    const b64 = fs.readFileSync(logoPath).toString('base64');
    return `data:${mime};base64,${b64}`;
  } catch {
    return null;
  }
}

function buildMedicineEntryHtml(item, index) {
  const snap = item.medicineSnapshot || {};
  const seq = item.sequenceOrder ?? index + 1;
  const headingParts = [`#${seq} ${snap.medicineName || 'Medicine'}`];
  if (snap.strength) headingParts.push(`(${snap.strength})`);
  if (snap.dosageForm) headingParts.push(`- ${snap.dosageForm}`);

  const metaParts = [];
  if (snap.genericName) metaParts.push(`Generic: ${snap.genericName}`);
  if (snap.brandName) metaParts.push(`Brand: ${snap.brandName}`);
  if (snap.manufacturer) metaParts.push(`Mfr: ${snap.manufacturer}`);

  const lines = [];
  if (metaParts.length > 0) lines.push(metaParts.join(' | '));
  if (Array.isArray(snap.composition) && snap.composition.length > 0) {
    lines.push(
      `Composition: ${snap.composition.map((c) => `${c.ingredientName} (${c.strengthDescription})`).join(', ')}`
    );
  }

  lines.push(
    `Dose: ${formatDoseText(item.dose)} | Route: ${String(item.route || '').replace(/_/g, ' ')}${
      item.routeInstructions ? ` (${item.routeInstructions})` : ''
    }`
  );
  lines.push(`Frequency: ${formatFrequencyText(item.frequency)}`);
  lines.push(
    `Duration: ${formatDurationText(item.duration)} | Quantity: ${formatQuantityText(item.quantity, item.quantityUnit)}`
  );

  const foodText = formatFoodTiming(item.foodTiming, item.foodTimingInstructions);
  if (foodText) lines.push(`Food Timing: ${foodText}`);
  if (item.startDate || item.endDate) {
    lines.push(
      `Schedule Dates: ${item.startDate ? formatIstDateOnly(item.startDate) : 'Start not specified'} to ${
        item.endDate ? formatIstDateOnly(item.endDate) : 'End not specified'
      }`
    );
  }
  if (item.specialInstructions) lines.push(`Special Instructions: ${item.specialInstructions}`);
  if (item.precautions) lines.push(`Precautions: ${item.precautions}`);
  if (item.asNeededInstructions) lines.push(`As-Needed Instructions: ${item.asNeededInstructions}`);
  if (item.maximumUseInstructions) lines.push(`Maximum Use: ${item.maximumUseInstructions}`);

  const rowClass = index % 2 === 0 ? 'med-card med-even' : 'med-card med-odd';
  return `
    <tr><td>
      <div class="${rowClass}">
        <div class="med-heading">${escapeHtml(headingParts.join(' '))}</div>
        <div class="med-details">${lines.map((l) => `<div>${escapeHtmlPreservingLines(l)}</div>`).join('')}</div>
      </div>
    </td></tr>`;
}

function buildPrescriptionPdfHtml(pdfData) {
  const { css: fontCss } = loadBundledNotoFonts();
  const logoUri = resolveSafeLogoDataUri();

  const contactParts = [];
  if (OPTIONAL_CLINIC_SETTINGS.address) contactParts.push(OPTIONAL_CLINIC_SETTINGS.address);
  if (OPTIONAL_CLINIC_SETTINGS.phone) contactParts.push(`Tel: ${OPTIONAL_CLINIC_SETTINGS.phone}`);
  if (OPTIONAL_CLINIC_SETTINGS.email) contactParts.push(OPTIONAL_CLINIC_SETTINGS.email);
  if (OPTIONAL_CLINIC_SETTINGS.website) contactParts.push(OPTIONAL_CLINIC_SETTINGS.website);

  const metaPairs = [
    `Prescription ID: ${pdfData.prescriptionId}`,
    `Prescription Date: ${formatIstDateTime(pdfData.prescriptionDate)}`,
    `Signed At: ${formatIstDateTime(pdfData.signedAt)}`,
    `Signing Version: v${pdfData.signingVersion}`,
    ...(pdfData.releaseVersion ? [`Release Version: v${pdfData.releaseVersion}`] : []),
    `Status: ${String(pdfData.status || '').toUpperCase().replace(/_/g, ' ')}`,
    ...(pdfData.replacementPrescriptionRef ? [`Superseded By: ${pdfData.replacementPrescriptionRef}`] : []),
  ];

  const patLines = [
    `Patient ID: ${pdfData.patientIdentity?.patientId || 'N/A'}`,
    `Name: ${pdfData.patientIdentity?.fullName || 'N/A'}`,
  ];
  if (pdfData.patientIdentity?.gender) patLines.push(`Gender: ${pdfData.patientIdentity.gender}`);
  if (pdfData.patientIdentity?.age !== undefined) patLines.push(`Age: ${pdfData.patientIdentity.age}`);

  const denLines = [
    `Dentist: ${pdfData.dentistIdentity?.fullName || 'N/A'}`,
    `Dentist ID: ${pdfData.dentistIdentity?.dentistId || 'N/A'}`,
  ];
  if (pdfData.dentistIdentity?.licenseNumber) denLines.push(`Reg / License: ${pdfData.dentistIdentity.licenseNumber}`);
  if (pdfData.dentistIdentity?.specialization) denLines.push(`Specialization: ${pdfData.dentistIdentity.specialization}`);

  let statusBannerHtml = '';
  if (pdfData.statusNotice) {
    const isErr = pdfData.statusNotice.severity === 'error';
    statusBannerHtml = `
      <div class="status-banner ${isErr ? 'status-error' : 'status-warning'}">
        <div class="status-title">${escapeHtml(pdfData.statusNotice.title)}</div>
        <div class="status-msg">${escapeHtmlPreservingLines(pdfData.statusNotice.message)}</div>
      </div>`;
  }

  let bodyHtml = '';
  if (pdfData.noticeOnly) {
    bodyHtml = `
      <div class="section-box">
        <div class="section-title">PRESCRIPTION NOTICE</div>
        <div class="section-body">${escapeHtmlPreservingLines(
          pdfData.statusNotice?.message || 'This prescription is no longer valid.'
        )}</div>
      </div>`;
  } else {
    const clinicalLines = [];
    if (pdfData.chiefComplaint) clinicalLines.push(`Chief Complaint: ${pdfData.chiefComplaint}`);
    if (pdfData.diagnosisSummary) clinicalLines.push(`Diagnosis Summary: ${pdfData.diagnosisSummary}`);
    if (pdfData.allergyNotice) clinicalLines.push(`Allergy Information: ${pdfData.allergyNotice}`);

    const clinicalHtml = clinicalLines.length
      ? `<div class="section-box"><div class="section-title">CLINICAL CONTEXT &amp; DIAGNOSIS</div><div class="section-body">${clinicalLines
          .map((l) => `<div>${escapeHtmlPreservingLines(l)}</div>`)
          .join('')}</div></div>`
      : '';

    const medicinesHtml =
      Array.isArray(pdfData.medicines) && pdfData.medicines.length > 0
        ? `<table class="med-table">
            <thead><tr><th><div class="med-header">Rx – PRESCRIBED MEDICINES</div></th></tr></thead>
            <tbody>${pdfData.medicines.map((m, idx) => buildMedicineEntryHtml(m, idx)).join('')}</tbody>
          </table>`
        : '';

    const instructionLines = [];
    if (pdfData.patientInstructions) instructionLines.push(`Patient Instructions: ${pdfData.patientInstructions}`);
    if (pdfData.dietaryInstructions) instructionLines.push(`Dietary Instructions: ${pdfData.dietaryInstructions}`);
    if (pdfData.precautionInstructions) instructionLines.push(`Precautions: ${pdfData.precautionInstructions}`);
    if (pdfData.followUpDate || pdfData.followUpInstructions) {
      const fParts = [];
      if (pdfData.followUpDate) fParts.push(`Follow-Up Date: ${formatIstDateOnly(pdfData.followUpDate)}`);
      if (pdfData.followUpInstructions) fParts.push(pdfData.followUpInstructions);
      instructionLines.push(fParts.join(' - '));
    }

    const guidanceHtml = instructionLines.length
      ? `<div class="section-box"><div class="section-title">PATIENT GUIDANCE &amp; FOLLOW-UP</div><div class="section-body">${instructionLines
          .map((l) => `<div>${escapeHtmlPreservingLines(l)}</div>`)
          .join('')}</div></div>`
      : '';

    let amendmentsHtml = '';
    if (Array.isArray(pdfData.amendments) && pdfData.amendments.length > 0) {
      const amdLines = pdfData.amendments.map((a, idx) => {
        const parts = [
          `${idx + 1}. [${a.amendmentId || 'Amendment'}] (${String(a.amendmentType || '').replace(/_/g, ' ')})`,
        ];
        if (a.authoredAt) parts.push(formatIstDateTime(a.authoredAt));
        parts.push(`- ${a.clarificationText}`);
        return parts.join(' ');
      });
      amendmentsHtml = `<div class="section-box"><div class="section-title">AUTHORIZED CLARIFICATIONS &amp; AMENDMENTS</div><div class="section-body">${amdLines
        .map((l) => `<div class="amd-item">${escapeHtmlPreservingLines(l)}</div>`)
        .join('')}</div></div>`;
    }

    const approvalHtml = `
      <div class="approval-box">
        <div class="section-title">ELECTRONIC APPROVAL</div>
        <div class="section-body">
          <div>Electronically approved within Dental Care by the prescribing Dentist (application-level clinical approval; not a PKI-certified digital signature).</div>
          <div>Approved By: ${escapeHtml(pdfData.dentistIdentity?.fullName || 'N/A')} (${escapeHtml(
            pdfData.dentistIdentity?.dentistId || 'N/A'
          )}) | Signed At: ${escapeHtml(formatIstDateTime(pdfData.signedAt))} | Signing Version: v${escapeHtml(
            pdfData.signingVersion
          )}</div>
        </div>
      </div>`;

    bodyHtml = `${clinicalHtml}${medicinesHtml}${guidanceHtml}${amendmentsHtml}${approvalHtml}`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; img-src data:;" />
  <title>Prescription ${escapeHtml(pdfData.prescriptionId)}</title>
  <style>
    ${fontCss}
    @page { size: A4 portrait; margin: 13.5mm 13.5mm 19mm 13.5mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: 'Noto Sans', 'Noto Sans Gujarati', 'Noto Sans Devanagari', sans-serif;
      font-size: 8.5pt;
      line-height: 1.42;
      color: ${COLORS.textDark};
      background: ${COLORS.white};
      overflow-wrap: anywhere;
      word-break: normal;
    }
    .top-bar { height: 4pt; background: ${COLORS.primary}; margin-bottom: 10pt; }
    .header-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 0.75pt solid ${COLORS.border};
      padding-bottom: 10pt;
      margin-bottom: 10pt;
    }
    .brand-left { display: flex; align-items: center; gap: 10pt; }
    .logo-img { width: 42pt; height: 42pt; object-fit: contain; }
    .clinic-name { font-size: 16pt; font-weight: 700; color: ${COLORS.primaryDark}; line-height: 1.15; }
    .clinic-sub { font-size: 8.5pt; color: ${COLORS.textMuted}; margin-top: 2pt; }
    .header-right { text-align: right; max-width: 210pt; }
    .doc-label { font-size: 10pt; font-weight: 700; color: ${COLORS.primary}; }
    .contact-lines { font-size: 8pt; color: ${COLORS.textMuted}; }
    .status-banner {
      border-radius: 4pt;
      padding: 7pt 10pt;
      margin-bottom: 10pt;
      break-inside: avoid;
    }
    .status-warning { background: ${COLORS.amberBg}; border: 1pt solid ${COLORS.amberBorder}; color: ${COLORS.amberText}; }
    .status-error { background: ${COLORS.redBg}; border: 1pt solid ${COLORS.redBorder}; color: ${COLORS.redText}; }
    .status-title { font-size: 9.5pt; font-weight: 700; margin-bottom: 2pt; }
    .status-msg { font-size: 8.5pt; }
    .meta-strip {
      background: ${COLORS.primaryLight};
      border: 0.75pt solid ${COLORS.border};
      border-radius: 4pt;
      padding: 7pt 10pt;
      margin-bottom: 10pt;
      font-size: 8.25pt;
      break-inside: avoid;
    }
    .id-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10pt;
      margin-bottom: 12pt;
      break-inside: avoid;
    }
    .id-card {
      background: ${COLORS.surfaceLight};
      border: 0.75pt solid ${COLORS.border};
      border-radius: 4pt;
      padding: 7pt 9pt;
    }
    .card-heading { font-size: 9pt; font-weight: 700; color: ${COLORS.primaryDark}; margin-bottom: 4pt; }
    .section-box {
      border: 0.75pt solid ${COLORS.border};
      border-radius: 4pt;
      padding: 7pt 10pt;
      margin-bottom: 10pt;
      background: ${COLORS.white};
    }
    .section-title { font-size: 9pt; font-weight: 700; color: ${COLORS.primaryDark}; margin-bottom: 4pt; }
    .section-body > div + div { margin-top: 2.5pt; }
    .med-table { width: 100%; border-collapse: collapse; margin-bottom: 10pt; }
    .med-table thead { display: table-header-group; }
    .med-table th, .med-table td { padding: 0; border: 0; text-align: left; }
    .med-header {
      background: ${COLORS.primary};
      color: ${COLORS.white};
      font-size: 9.5pt;
      font-weight: 700;
      padding: 5pt 10pt;
      margin-bottom: 4pt;
    }
    .med-card {
      border: 0.75pt solid ${COLORS.border};
      border-radius: 3pt;
      padding: 6pt 10pt;
      margin-bottom: 5pt;
      break-inside: avoid;
    }
    .med-even { background: ${COLORS.white}; }
    .med-odd { background: ${COLORS.surfaceLight}; }
    .med-heading { font-size: 9pt; font-weight: 700; color: ${COLORS.primaryDark}; margin-bottom: 3pt; }
    .med-details { font-size: 8.2pt; }
    .med-details > div + div { margin-top: 1.5pt; }
    .amd-item { margin-top: 3pt; }
    .approval-box {
      background: ${COLORS.primaryLight};
      border: 0.9pt solid ${COLORS.primary};
      border-radius: 4pt;
      padding: 7pt 10pt;
      margin-top: 6pt;
      break-inside: avoid;
    }
  </style>
</head>
<body>
  <div class="top-bar"></div>
  <div class="header-row">
    <div class="brand-left">
      ${logoUri ? `<img class="logo-img" src="${logoUri}" alt="" />` : ''}
      <div>
        <div class="clinic-name">${escapeHtml(OPTIONAL_CLINIC_SETTINGS.clinicName)}</div>
        <div class="clinic-sub">Clinical Prescription Document</div>
      </div>
    </div>
    <div class="header-right">
      <div class="doc-label">${escapeHtml(pdfData.documentLabel)}</div>
      ${
        contactParts.length > 0
          ? `<div class="contact-lines">${contactParts.map((p) => `<div>${escapeHtml(p)}</div>`).join('')}</div>`
          : ''
      }
    </div>
  </div>

  ${statusBannerHtml}

  <div class="meta-strip">${escapeHtml(metaPairs.join(' | '))}</div>

  <div class="id-grid">
    <div class="id-card">
      <div class="card-heading">PATIENT DETAILS</div>
      <div>${patLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>
    </div>
    <div class="id-card">
      <div class="card-heading">PRESCRIBING DENTIST (SNAPSHOT)</div>
      <div>${denLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>
    </div>
  </div>

  ${bodyHtml}
</body>
</html>`;
}

function buildFooterTemplateHtml(pdfData) {
  const generatedLabel = formatIstDateTime(pdfData.generatedAt || new Date());
  const versionLabel = pdfData.releaseVersion
    ? `Signing v${pdfData.signingVersion} / Release v${pdfData.releaseVersion}`
    : `Signing v${pdfData.signingVersion}`;
  const statusShort = String(pdfData.status || '').toUpperCase().replace(/_/g, ' ');

  const left = escapeHtml(`${pdfData.prescriptionId} | ${versionLabel} | Status: ${statusShort}`);
  const rightPrefix = escapeHtml(`Generated: ${generatedLabel} | `);

  return `<div style="width:100%; margin:0 13.5mm; border-top:0.5pt solid #CBD5E1; padding-top:4pt; font-family:Arial, sans-serif; font-size:7.5pt; color:#475569; display:flex; justify-content:space-between; align-items:center;">
    <span>${left}</span>
    <span>${rightPrefix}Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
  </div>`;
}

async function acquireRenderSlot() {
  if (activeRenderCount < PDF_RENDER_LIMITS.maxConcurrentRenders) {
    activeRenderCount += 1;
    return;
  }
  await new Promise((resolve) => waitQueue.push(resolve));
  activeRenderCount += 1;
}

function releaseRenderSlot() {
  activeRenderCount = Math.max(0, activeRenderCount - 1);
  if (waitQueue.length > 0) {
    const next = waitQueue.shift();
    next();
  } else if (activeRenderCount === 0) {
    scheduleIdleBrowserClose();
  }
}

function scheduleIdleBrowserClose() {
  if (idleCloseTimer) clearTimeout(idleCloseTimer);
  idleCloseTimer = setTimeout(() => {
    if (activeRenderCount === 0) {
      closePdfBrowserPool().catch(() => {});
    }
  }, 400);
  if (typeof idleCloseTimer.unref === 'function') {
    idleCloseTimer.unref();
  }
}

async function getSharedBrowser(executablePath) {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  if (!sharedBrowserPromise) {
    sharedBrowserPromise = chromium
      .launch({
        executablePath,
        headless: true,
        timeout: PDF_RENDER_LIMITS.renderTimeoutMs,
      })
      .then((browser) => {
        browser.on('disconnected', () => {
          sharedBrowserPromise = null;
        });
        return browser;
      })
      .catch((err) => {
        sharedBrowserPromise = null;
        throw err;
      });
  }
  return sharedBrowserPromise;
}

async function closePdfBrowserPool() {
  if (idleCloseTimer) {
    clearTimeout(idleCloseTimer);
    idleCloseTimer = null;
  }
  const current = sharedBrowserPromise;
  sharedBrowserPromise = null;
  if (current) {
    try {
      const browser = await current;
      await browser.close();
    } catch {
      // Ignore shutdown error during cleanup
    }
  }
}

async function renderPrescriptionPdfBuffer(pdfData) {
  const executablePath = resolveBrowserExecutablePath();
  validatePdfRenderableText(pdfData, executablePath);

  const html = buildPrescriptionPdfHtml(pdfData);
  const footerTemplate = buildFooterTemplateHtml(pdfData);

  await acquireRenderSlot();
  let context = null;
  let page = null;
  let timeoutId = null;

  try {
    const browser = await getSharedBrowser(executablePath);
    context = await browser.newContext({
      javaScriptEnabled: false,
      offline: true,
    });
    page = await context.newPage();

    // Strict isolation: block every external URL, file:// path, or script execution
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (url === 'about:blank' || url.startsWith('data:font/') || url.startsWith('data:image/')) {
        return route.continue();
      }
      return route.abort('blockedbyclient');
    });

    const renderWork = async () => {
      await page.setContent(html, { waitUntil: 'load', timeout: PDF_RENDER_LIMITS.renderTimeoutMs });
      return page.pdf({
        format: 'A4',
        landscape: false,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: '<div></div>',
        footerTemplate,
        margin: {
          top: '13.5mm',
          right: '13.5mm',
          bottom: '19mm',
          left: '13.5mm',
        },
      });
    };

    const timeoutWork = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error('Prescription PDF generation timed out.'));
      }, PDF_RENDER_LIMITS.renderTimeoutMs);
    });

    const pdfBytes = await Promise.race([renderWork(), timeoutWork]);
    const pdfBuffer = Buffer.from(pdfBytes);
    if (pdfBuffer.length > PDF_RENDER_LIMITS.maxOutputPdfBytes) {
      const limitErr = new Error('Generated prescription PDF exceeded the maximum permitted output size limit.');
      limitErr.statusCode = 413;
      throw limitErr;
    }
    return pdfBuffer;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (page) {
      await page.close().catch(() => {});
    }
    if (context) {
      await context.close().catch(() => {});
    }
    releaseRenderSlot();
  }
}

module.exports = {
  A4_WIDTH,
  A4_HEIGHT,
  escapeHtml,
  formatIstDateTime,
  formatIstDateOnly,
  buildPrescriptionPdfHtml,
  renderPrescriptionPdfBuffer,
  closePdfBrowserPool,
};
