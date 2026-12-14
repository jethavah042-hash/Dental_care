/**
 * Offline Visual Verification Artifact Generator for Phase 8 Step 8.8 Multilingual PDF Rendering.
 * Renders synthetic English, Gujarati conjuncts, Devanagari/Hindi conjuncts, mixed-script,
 * Patient-facing, and notice-only PDFs using the production Chromium + OFL-1.1 Noto renderer.
 */
const fs = require('fs');
const path = require('path');
const { resolveFontConfig } = require('../config/prescriptionPdfConfig');
const {
  renderPrescriptionPdfBuffer,
  closePdfBrowserPool,
  buildPrescriptionPdfHtml,
} = require('../utils/prescriptionPdfTemplate');

const OUT_DIR = path.resolve(__dirname, '../../scratch/visual_verification');

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fontInfo = resolveFontConfig();
  if (!fontInfo.hasUnicodeIndicFont || !fontInfo.browserExecutablePath) {
    throw new Error('Chromium executable or OFL-1.1 Noto Indic fonts missing for visual test.');
  }

  const guPhrase = 'ચિકિત્સા દર્દ અને સોજા માટે જમ્યા પછી ૧ ગોળી લેવી (સ્વાસ્થ્ય ક્ષ જ્ઞ શ્ર ક્ર દ્ર પ્ર મહત્ત્વ)';
  const hiPhrase = 'चिकित्सा भोजन के बाद १ गोली सुबह और रात दर्द के लिए लें (स्वास्थ्य क्ष ज्ञ श्र क्र द्र प्र त्र)';
  const mixPhrase = 'Take 1 tablet after meal – દર્દ ઓછું કરવા માટે / दर्द कम करने के लिए • Follow-up 5 days';

  const clinicalBuf = await renderPrescriptionPdfBuffer({
    audience: 'clinical',
    documentLabel: 'Authorized Clinical Prescription',
    prescriptionId: 'DENT-RX-880001',
    prescriptionDate: new Date('2026-12-10T06:00:00Z'),
    signedAt: new Date('2026-12-10T06:30:00Z'),
    signingVersion: 1,
    status: 'signed',
    patientIdentity: { patientId: 'DENT-PAT-880001', fullName: 'Synthetic Visual Patient' },
    dentistIdentity: {
      dentistId: 'DENT-DOC-880001',
      fullName: 'Dr. Synthetic Clinician',
      licenseNumber: 'GDC-VIS-8801',
      specialization: 'Endodontics',
    },
    diagnosisSummary: 'Synthetic Dental Caries – Visual Multilingual Check',
    allergyNotice: 'Clinician allergy review documented prior to signing (refer to clinical chart for patient allergy details).',
    medicines: [
      {
        sequenceOrder: 1,
        medicineSnapshot: {
          catalogueMedicineId: 'MED-880001',
          medicineName: 'Synthetic Formulation Alpha',
          genericName: 'Synthetic Compound Alpha',
          dosageForm: 'tablet',
          strength: '500 mg',
        },
        dose: { amount: 1, unit: 'tablet', instructions: guPhrase },
        route: 'oral',
        frequency: { type: 'scheduled', timesPerDay: 2, instructions: hiPhrase },
        duration: { value: 5, unit: 'days' },
        quantity: 10,
        quantityUnit: 'tablet',
        foodTiming: 'after_food',
        specialInstructions: mixPhrase,
      },
    ],
    patientInstructions: `${mixPhrase}\n${guPhrase}\n${hiPhrase}`,
    dietaryInstructions: 'Soft lukewarm diet – નરમ ખોરાક લેવો / नरम भोजन लें',
    precautionInstructions: 'Monitor localized tenderness',
    followUpDate: new Date('2026-12-15T00:00:00Z'),
    followUpInstructions: 'Clinic review at 10:30 AM IST',
    generatedAt: new Date('2026-12-10T07:00:00Z'),
  });

  const patientNoticeBuf = await renderPrescriptionPdfBuffer({
    audience: 'patient',
    documentLabel: 'Patient Prescription Validity Notice',
    prescriptionId: 'DENT-RX-880002',
    prescriptionDate: new Date('2026-12-10T06:00:00Z'),
    signedAt: new Date('2026-12-10T06:30:00Z'),
    signingVersion: 1,
    releaseVersion: 1,
    status: 'entered_in_error',
    noticeOnly: true,
    statusNotice: {
      severity: 'error',
      title: 'ENTERED IN ERROR – NOT VALID (DO NOT USE)',
      message:
        'This prescription has been marked as entered in error and is no longer valid. Do not dispense or take medications from this record. Please contact Dental Care clinic if clarification is needed.',
    },
    patientIdentity: { patientId: 'DENT-PAT-880001', fullName: 'Synthetic Visual Patient' },
    dentistIdentity: { dentistId: 'DENT-DOC-880001', fullName: 'Dr. Synthetic Clinician' },
    medicines: [],
    amendments: [],
    generatedAt: new Date('2026-12-10T07:00:00Z'),
  });

  const clinicalPath = path.join(OUT_DIR, 'clinical_multilingual.pdf');
  const noticePath = path.join(OUT_DIR, 'patient_entered_in_error_notice.pdf');
  fs.writeFileSync(clinicalPath, clinicalBuf);
  fs.writeFileSync(noticePath, patientNoticeBuf);

  const html = buildPrescriptionPdfHtml({
    audience: 'clinical',
    documentLabel: 'Test',
    prescriptionId: 'DENT-RX-880003',
    signingVersion: 1,
    status: 'signed',
    patientIdentity: { patientId: 'P1', fullName: 'Pat <script>alert(1)</script>' },
    dentistIdentity: { dentistId: 'D1', fullName: 'Dr. Test' },
    medicines: [],
  });
  if (html.includes('<script>alert(1)</script>')) {
    throw new Error('XSS escaping failed inside PDF HTML template.');
  }

  console.log(
    JSON.stringify({
      ok: true,
      rendererEngine: fontInfo.rendererEngine,
      fontLicense: fontInfo.fontLicense,
      clinicalPdfBytes: clinicalBuf.length,
      noticePdfBytes: patientNoticeBuf.length,
      artifacts: [clinicalPath, noticePath],
    })
  );
  await closePdfBrowserPool();
}

main().catch(async (err) => {
  await closePdfBrowserPool().catch(() => {});
  console.error('Visual verification failed:', err.message);
  process.exit(1);
});
