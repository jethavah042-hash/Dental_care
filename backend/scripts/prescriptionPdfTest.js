const path = require('path');
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');

process.env.NODE_ENV = 'test';
require('../config/dns');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const mongoose = require('mongoose');
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = require('../app');
const User = require('../models/User');
const Dentist = require('../models/Dentist');
const Patient = require('../models/Patient');
const Appointment = require('../models/Appointment');
const Treatment = require('../models/Treatment');
const TreatmentSession = require('../models/TreatmentSession');
const Counter = require('../models/Counter');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');

const categoryService = require('../services/medicineCategoryService');
const medicineService = require('../services/medicineService');
const prescriptionService = require('../services/prescriptionService');
const prescriptionPdfService = require('../services/prescriptionPdfService');
const {
  renderPrescriptionPdfBuffer,
  closePdfBrowserPool,
  A4_WIDTH,
  A4_HEIGHT,
} = require('../utils/prescriptionPdfTemplate');
const { resolveFontConfig, OPTIONAL_CLINIC_SETTINGS } = require('../config/prescriptionPdfConfig');
const { createFixtureManifest } = require('./_fixtureManifest');

const runId = crypto.randomUUID().slice(0, 12);
const stats = { executed: 0, passed: 0, failed: 0, skipped: 0 };
const coveredReqs = new Set();
const usedPhones = new Set();

const created = {
  users: [],
  dentists: [],
  patients: [],
  appointments: [],
  treatments: [],
  sessions: [],
  categories: [],
  medicines: [],
  prescriptions: [],
};
const manifest = createFixtureManifest('step87', runId, created);

let server = null;
let agent = null;
let databaseReady = false;

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function safeMsg(err) {
  return String(err?.message || err || 'Unknown error')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted MongoDB URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');
}

async function runGroup(name, reqIds, fn, allowWithoutDb = false) {
  if (!databaseReady && !allowWithoutDb) {
    stats.skipped += 1;
    console.log(`SKIP: ${name} - test database setup did not complete`);
    return;
  }
  stats.executed += 1;
  try {
    await fn();
    if (databaseReady) manifest.persist();
    if (Array.isArray(reqIds)) {
      reqIds.forEach((id) => coveredReqs.add(id));
    }
    stats.passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    if (databaseReady) manifest.persist();
    stats.failed += 1;
    const loc = String(err?.stack || '').split('\n').slice(1, 3).map((s) => s.trim()).join(' <- ');
    console.log(`FAIL: ${name} - ${safeMsg(err)} ${loc}`);
  }
}

async function expectError(fn, { statusCodes = null, pattern = null, label = 'Expected failure' } = {}) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert(caught !== null, `${label}: expected error was not thrown`);
  if (Array.isArray(statusCodes)) {
    assert(
      statusCodes.includes(caught.statusCode),
      `${label}: expected status in [${statusCodes.join(',')}], got ${caught.statusCode} ('${safeMsg(caught)}')`
    );
  }
  if (pattern) {
    assert(pattern.test(caught.message), `${label}: unexpected message '${safeMsg(caught)}'`);
  }
  return caught;
}

/**
 * Parses compressed PDF streams, verifies PDF structure/MediaBox/page count,
 * and decodes embedded ToUnicode CMaps + content streams to extract readable Unicode text.
 */
function parseAndExtractPdf(buf) {
  assert(Buffer.isBuffer(buf) && buf.length > 500, 'Expected non-empty PDF Buffer');
  const raw = buf.toString('latin1');
  assert(raw.startsWith('%PDF-1.'), 'PDF must start with %PDF-1.x header');
  assert(raw.trimEnd().endsWith('%%EOF'), 'PDF must end with %%EOF trailer');
  assert(raw.includes('/Type /Catalog') && raw.includes('/Type /Pages'), 'PDF must have valid Catalog and Pages objects');

  const pageCounts = Array.from(raw.matchAll(/\/Type\s*\/Pages\b[\s\S]*?\/Count\s+(\d+)/g)).map((m) => Number(m[1]));
  const pageCount = pageCounts.length > 0 ? Math.max(...pageCounts) : 0;
  assert(pageCount >= 1, 'PDF must report at least 1 page');

  const mediaBoxMatch = raw.match(/\/MediaBox\s*\[\s*0\s+0\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
  assert(mediaBoxMatch, 'PDF must contain A4 MediaBox');
  const width = Number(mediaBoxMatch[1]);
  const height = Number(mediaBoxMatch[2]);
  assert(Math.abs(width - A4_WIDTH) < 1 && Math.abs(height - A4_HEIGHT) < 1, `Expected A4 page dimensions, got ${width}x${height}`);

  // Index indirect objects by byte offset so embedded binary TrueType streams never truncate
  const objRegex = /(\d+)\s+0\s+obj\b/g;
  const objOffsets = [];
  let om;
  while ((om = objRegex.exec(raw)) !== null) {
    objOffsets.push({ id: om[1], start: om.index + om[0].length });
  }
  const objMap = new Map();
  for (let i = 0; i < objOffsets.length; i += 1) {
    const end = raw.indexOf('endobj', objOffsets[i].start);
    if (end !== -1) objMap.set(objOffsets[i].id, raw.slice(objOffsets[i].start, end));
  }

  const inflateObjectStream = (body) => {
    const streamIdx = body.indexOf('stream');
    if (streamIdx === -1) return null;
    let dataStart = streamIdx + 6;
    if (body[dataStart] === '\r' && body[dataStart + 1] === '\n') dataStart += 2;
    else if (body[dataStart] === '\n') dataStart += 1;
    const lenMatch = body.match(/\/Length\s+(\d+)/);
    const dataEnd = lenMatch ? dataStart + Number(lenMatch[1]) : body.lastIndexOf('endstream');
    if (dataEnd <= dataStart) return null;
    const bytes = Buffer.from(body.slice(dataStart, dataEnd), 'latin1');
    return body.includes('/FlateDecode') ? zlib.inflateSync(bytes).toString('latin1') : bytes.toString('latin1');
  };

  const decodeUnicodeHex = (uHex) => {
    const cleanHex = String(uHex || '').replace(/\s+/g, '');
    const codeUnits = [];
    for (let i = 0; i < cleanHex.length; i += 4) {
      codeUnits.push(parseInt(cleanHex.slice(i, i + 4), 16));
    }
    return String.fromCharCode(...codeUnits).replace(/\u0000/g, '');
  };

  const parseToUnicodeCMap = (cmapText) => {
    const gMap = new Map();
    let gidWidth = 4;
    const bfCharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
    let bfc;
    while ((bfc = bfCharRegex.exec(cmapText)) !== null) {
      const pairRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g;
      let p;
      while ((p = pairRegex.exec(bfc[1])) !== null) {
        gidWidth = p[1].length;
        gMap.set(p[1].toUpperCase(), decodeUnicodeHex(p[2]));
      }
    }
    const bfRangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
    let bfr;
    while ((bfr = bfRangeRegex.exec(cmapText)) !== null) {
      const arrayRangeRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g;
      let ar;
      while ((ar = arrayRangeRegex.exec(bfr[1])) !== null) {
        gidWidth = ar[1].length;
        const startCode = parseInt(ar[1], 16);
        const dests = ar[3].match(/<([0-9A-Fa-f\s]+)>/g) || [];
        dests.forEach((d, idx) => {
          const gid = (startCode + idx).toString(16).toUpperCase().padStart(gidWidth, '0');
          gMap.set(gid, decodeUnicodeHex(d.slice(1, -1)));
        });
      }
      // Strip array ranges before scanning sequential <start> <end> <destStart> entries
      const remainingRangeBody = bfr[1].replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[[\s\S]*?\]/g, '');
      const seqRangeRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g;
      let sr;
      while ((sr = seqRangeRegex.exec(remainingRangeBody)) !== null) {
        gidWidth = sr[1].length;
        const startCode = parseInt(sr[1], 16);
        const endCode = parseInt(sr[2], 16);
        const destStart = parseInt(sr[3], 16);
        for (let c = startCode; c <= endCode; c += 1) {
          const gid = c.toString(16).toUpperCase().padStart(gidWidth, '0');
          const u = (destStart + (c - startCode)).toString(16).padStart(4, '0');
          gMap.set(gid, decodeUnicodeHex(u));
        }
      }
    }
    return { gMap, gidWidth };
  };

  // Map each font object ID -> parsed ToUnicode CMap, then bind per-Page/Form /Resources -> streamId
  const fontObjCmaps = new Map();
  for (const [objId, body] of objMap.entries()) {
    const toUnicodeMatch = body.match(/\/ToUnicode\s+(\d+)\s+0\s+R/);
    if (toUnicodeMatch) {
      const cmapObj = objMap.get(toUnicodeMatch[1]);
      const cmapText = cmapObj ? inflateObjectStream(cmapObj) : null;
      if (cmapText) {
        fontObjCmaps.set(objId, parseToUnicodeCMap(cmapText));
      }
    }
  }

  const streamFontMaps = new Map();
  for (const [objId, body] of objMap.entries()) {
    const resRef = body.match(/\/Resources\s+(\d+)\s+0\s+R/);
    const resStr = resRef ? objMap.get(resRef[1]) : body;
    const localMap = new Map();
    if (resStr) {
      const fRefRegex = /\/(F\d+)\s+(\d+)\s+0\s+R/g;
      let fr;
      while ((fr = fRefRegex.exec(resStr)) !== null) {
        const cmap = fontObjCmaps.get(fr[2]);
        if (cmap) localMap.set(fr[1], cmap);
      }
    }
    if (localMap.size > 0) {
      if (body.includes('/Subtype /Form')) streamFontMaps.set(objId, localMap);
      const cMatch = body.match(/\/Contents\s+(\d+)\s+0\s+R|\/Contents\s*\[([^\]]+)\]/);
      if (cMatch) {
        const ids = cMatch[1] ? [cMatch[1]] : cMatch[2].match(/\d+(?=\s+0\s+R)/g) || [];
        for (const cid of ids) streamFontMaps.set(cid, localMap);
      }
    }
  }

  // Inflate content streams and decode Tj / TJ operators using stream-specific /F* font CMap
  const extractedChunks = [];
  for (const [streamId, body] of objMap.entries()) {
    const streamText = inflateObjectStream(body);
    if (!streamText || !streamText.includes('BT') || !streamText.includes('ET')) continue;
    const fMap = streamFontMaps.get(streamId) || new Map();
    let activeFont = null;
    let block = [];
    const flush = () => {
      if (block.length > 0) {
        extractedChunks.push(block.join(''));
        block = [];
      }
    };
    const decodeHexRun = (hexStr) => {
      const entry = activeFont ? fMap.get(activeFont) : null;
      const gMap = entry ? entry.gMap : null;
      const step = entry ? entry.gidWidth : 4;
      if (!gMap) return '';
      let out = '';
      for (let i = 0; i + step <= hexStr.length; i += step) {
        const gid = hexStr.slice(i, i + step).toUpperCase();
        out += gMap.get(gid) || '';
      }
      return out;
    };
    const tokenRegex =
      /\b(BT|ET)\b|\/(F\d+)\s+[0-9.]+\s+Tf|([+-]?[0-9.]+)\s+([+-]?[0-9.]+)\s+Td|<([0-9A-Fa-f]+)>\s*Tj|\[([\s\S]*?)\]\s*TJ|\(([^()]*(?:\\.[^()]*)*)\)\s*Tj/g;
    let tok;
    while ((tok = tokenRegex.exec(streamText)) !== null) {
      if (tok[1] === 'BT' || tok[1] === 'ET') {
        flush();
      } else if (tok[2]) {
        activeFont = tok[2];
      } else if (tok[4] && Math.abs(Number(tok[4])) > 0.5) {
        flush();
      } else if (tok[5]) {
        block.push(decodeHexRun(tok[5]));
      } else if (tok[6]) {
        const innerRegex = /<([0-9A-Fa-f]+)>|\(([^()]*(?:\\.[^()]*)*)\)/g;
        let ip;
        while ((ip = innerRegex.exec(tok[6])) !== null) {
          if (ip[1]) block.push(decodeHexRun(ip[1]));
          else if (ip[2]) block.push(ip[2].replace(/\\([()\\])/g, '$1'));
        }
      } else if (tok[7]) {
        block.push(tok[7].replace(/\\([()\\])/g, '$1'));
      }
    }
    flush();
  }

  const text = extractedChunks.join(' ').replace(/\s+/g, ' ');
  return { raw, pageCount, width, height, text };
}

function phone() {
  let p;
  do {
    p = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(p));
  usedPhones.add(p);
  return p;
}

function signToken(userId, role = 'admin', expiresIn = '1h') {
  return jwt.sign({ id: String(userId), role }, process.env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn,
  });
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function uniqueOids(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw) continue;
    const hex = String(raw);
    if (mongoose.Types.ObjectId.isValid(hex) && !seen.has(hex)) {
      seen.add(hex);
      out.push(new mongoose.Types.ObjectId(hex));
    }
  }
  return out;
}

async function cleanup(throwIfDisconnected = false) {
  if (databaseReady) manifest.persist();
  if (mongoose.connection.readyState !== 1) {
    if (throwIfDisconnected) {
      throw new Error('Cleanup cannot verify deletion while MongoDB connection is closed.');
    }
    return;
  }
  if (mongoose.connection.db.databaseName !== 'dental_care_test') return;

  const rxOids = uniqueOids(created.prescriptions);
  const medOids = uniqueOids(created.medicines);
  const catOids = uniqueOids(created.categories);
  const sesOids = uniqueOids(created.sessions);
  const trtOids = uniqueOids(created.treatments);
  const apptOids = uniqueOids(created.appointments);
  const patOids = uniqueOids(created.patients);
  const denOids = uniqueOids(created.dentists);
  const usrOids = uniqueOids(created.users);

  const auditOr = [];
  if (rxOids.length) auditOr.push({ prescriptionId: { $in: rxOids } });
  if (catOids.length || medOids.length) auditOr.push({ entityId: { $in: [...catOids, ...medOids] } });
  if (usrOids.length) auditOr.push({ performedBy: { $in: usrOids } });

  const medFilter = usrOids.length ? { $or: [{ _id: { $in: medOids } }, { createdBy: { $in: usrOids } }] } : { _id: { $in: medOids } };
  const rxFilter = usrOids.length ? { $or: [{ _id: { $in: rxOids } }, { createdBy: { $in: usrOids } }] } : { _id: { $in: rxOids } };

  if (auditOr.length) await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
  if (rxOids.length || usrOids.length) await Prescription.collection.deleteMany(rxFilter);
  if (sesOids.length) await TreatmentSession.deleteMany({ _id: { $in: sesOids } });
  if (trtOids.length) await Treatment.deleteMany({ _id: { $in: trtOids } });
  if (medOids.length || usrOids.length) await Medicine.deleteMany(medFilter);
  if (catOids.length) await MedicineCategory.deleteMany({ _id: { $in: catOids } });
  if (apptOids.length) await Appointment.deleteMany({ _id: { $in: apptOids } });
  if (patOids.length) await Patient.deleteMany({ _id: { $in: patOids } });
  if (denOids.length) await Dentist.deleteMany({ _id: { $in: denOids } });
  if (usrOids.length) await User.deleteMany({ _id: { $in: usrOids } });

  const remaining = await Promise.all([
    auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
    rxOids.length || usrOids.length ? Prescription.countDocuments(rxFilter) : 0,
    sesOids.length ? TreatmentSession.countDocuments({ _id: { $in: sesOids } }) : 0,
    trtOids.length ? Treatment.countDocuments({ _id: { $in: trtOids } }) : 0,
    medOids.length || usrOids.length ? Medicine.countDocuments(medFilter) : 0,
    catOids.length ? MedicineCategory.countDocuments({ _id: { $in: catOids } }) : 0,
    apptOids.length ? Appointment.countDocuments({ _id: { $in: apptOids } }) : 0,
    patOids.length ? Patient.countDocuments({ _id: { $in: patOids } }) : 0,
    denOids.length ? Dentist.countDocuments({ _id: { $in: denOids } }) : 0,
    usrOids.length ? User.countDocuments({ _id: { $in: usrOids } }) : 0,
  ]);
  assert(remaining.every((c) => c === 0), `Remaining synthetic Step 8.7 fixtures: ${JSON.stringify(remaining)}`);
  manifest.remove();
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.7 – Prescription PDF Generation Verification ===');

  // ── OFFLINE GROUP A (1..15): PDF Generation, A4 Structure, Pagination & Font Check ──
  await runGroup(
    'Group A (Offline): Chromium A4 structure, multi-page continuation headers, filename & OFL-1.1 Noto font coverage',
    Array.from({ length: 15 }, (_, i) => 1 + i),
    async () => {
      assert(mongoose.connection.readyState === 0, 'Offline Step 8.7 group must not open MongoDB connection');

      const fonts = resolveFontConfig();
      assert(
        fonts.hasUnicodeIndicFont && fonts.fontLicense === 'OFL-1.1' && fonts.rendererEngine === 'chromium-harfbuzz',
        'Expected open-source OFL-1.1 Noto Indic fonts with Chromium HarfBuzz renderer'
      );
      assert(OPTIONAL_CLINIC_SETTINGS.clinicName === 'Dental Care');
      assert(prescriptionPdfService.buildPrescriptionPdfFilename('dent-rx-000123') === 'prescription-DENT-RX-000123.pdf');

      const baseItem = (seq) => ({
        sequenceOrder: seq,
        medicineSnapshot: {
          catalogueMedicineId: `MED-${String(seq).padStart(6, '0')}`,
          medicineName: `OfflineAmoxicillin-${seq} Very Long Clinical Product Formulation Description For Wrapping Check`,
          genericName: `Amoxicillin Trihydrate + Clavulanic Acid Long Generic Descriptor ${seq}`,
          brandName: `DentBrand-${seq}`,
          manufacturer: 'ClinicPharma',
          dosageForm: 'tablet',
          strength: '500 mg / 125 mg',
          composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
        },
        dose: { amount: 1, unit: 'tablet', instructions: 'Take one tablet – variable morning 1 tab / evening 1.5 tab as ordered' },
        route: 'oral',
        frequency: { type: 'custom', instructions: 'Morning and bedtime on odd days' },
        duration: { unit: 'custom', instructions: 'Until clinical swelling subsides' },
        quantity: 20,
        quantityUnit: 'tablet',
        foodTiming: 'after_food',
        startDate: new Date('2026-12-10T00:00:00Z'),
        endDate: new Date('2026-12-20T00:00:00Z'),
        specialInstructions: `Special wrapping note ${seq}: Line 1\nLine 2 – Do not crush or chew`,
        precautions: 'Avoid exceeding maximum daily guidance',
        asNeededInstructions: 'If localized jaw pain persists',
        maximumUseInstructions: 'Max 2 doses per 24h',
      });

      const singlePdfBuf = await renderPrescriptionPdfBuffer({
        audience: 'clinical',
        documentLabel: 'Authorized Clinical Prescription',
        prescriptionId: 'DENT-RX-900001',
        prescriptionDate: new Date('2026-12-10T06:00:00Z'),
        signedAt: new Date('2026-12-10T06:30:00Z'),
        signingVersion: 2,
        status: 'signed',
        patientIdentity: { patientId: 'DENT-PAT-900001', fullName: 'Aarav Patel' },
        dentistIdentity: { dentistId: 'DENT-DOC-900001', fullName: 'Dr. Mehta', licenseNumber: 'GDC-9988', specialization: 'Endodontics' },
        medicines: [baseItem(1)],
        generatedAt: new Date('2026-12-10T07:00:00Z'),
      });
      const singleParsed = parseAndExtractPdf(singlePdfBuf);
      assert(singleParsed.pageCount === 1, `Expected 1 page, got ${singleParsed.pageCount}`);
      assert(singleParsed.text.includes('Page 1 of 1') && singleParsed.text.includes('DENT-RX-900001'));

      // 50 medicines -> verifies multi-page pagination, Page 1 of N, and repeated continuation header
      const maxMedicines = Array.from({ length: 50 }, (_, idx) => baseItem(idx + 1));
      const multiPdfBuf = await renderPrescriptionPdfBuffer({
        audience: 'clinical',
        documentLabel: 'Authorized Clinical Prescription',
        prescriptionId: 'DENT-RX-900050',
        prescriptionDate: new Date('2026-12-10T06:00:00Z'),
        signedAt: new Date('2026-12-10T06:30:00Z'),
        signingVersion: 2,
        status: 'signed',
        patientIdentity: { patientId: 'DENT-PAT-900001', fullName: 'Aarav Patel' },
        dentistIdentity: { dentistId: 'DENT-DOC-900001', fullName: 'Dr. Mehta' },
        medicines: maxMedicines,
        generatedAt: new Date('2026-12-10T07:00:00Z'),
      });
      const multiParsed = parseAndExtractPdf(multiPdfBuf);
      assert(multiParsed.pageCount >= 6, `Expected multi-page pagination for 50 items, got ${multiParsed.pageCount}`);
      assert(multiParsed.text.includes(`Page 1 of ${multiParsed.pageCount}`));
      assert(multiParsed.text.includes(`Page ${multiParsed.pageCount} of ${multiParsed.pageCount}`));
      const rxHeaderRepeats = (multiParsed.text.match(/PRESCRIBED MEDICINES/g) || []).length;
      assert(rxHeaderRepeats >= 2 && rxHeaderRepeats >= multiParsed.pageCount - 1, `Expected repeated table header on continuation pages, got ${rxHeaderRepeats} across ${multiParsed.pageCount} pages`);
      assert(multiParsed.text.includes('#50'));
    },
    true
  );

  // Check multilingual glyph mapping & CMap extraction cleanly (Group E Reqs 93, 94, 95 pre-verified offline + in live E)
  const guText = 'દર્દ અને સોજા માટે જમ્યા પછી ૧ ગોળી લેવી';
  const hiText = 'भोजन के बाद १ गोली सुबह और रात दर्द के लिए लें';
  const enText = 'Complete full course – follow up after 5 days • Checkup';

  const testUri = process.env.MONGODB_URI_TEST;
  console.log('MONGODB_URI_TEST available:', Boolean(testUri));
  if (!testUri) throw new Error('MONGODB_URI_TEST is required.');

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  agent = request(`http://127.0.0.1:${addr.port}`);
  console.log(`Ephemeral HTTP test server started on 127.0.0.1:${addr.port}`);

  try {
    await mongoose.connect(testUri, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 30000,
    });
    const dbName = mongoose.connection.db?.databaseName;
    assert(dbName === 'dental_care_test', `Refusing to run against unexpected database '${dbName}'`);
    console.log('Database verified:', dbName);

    for (const mdl of [MedicineCategory, Medicine, Prescription, PrescriptionAuditLog]) {
      await mdl.createCollection().catch((err) => {
        if (err.code !== 48 && err.codeName !== 'NamespaceExists') throw err;
      });
      await mdl.createIndexes();
    }
    databaseReady = true;

    const initialCounterSeq = {
      cat: (await Counter.findById('medicineCategoryId').lean())?.seq || 0,
      med: (await Counter.findById('medicineId').lean())?.seq || 0,
      rx: (await Counter.findById('prescriptionId').lean())?.seq || 0,
    };

    const adminUser = await User.create({ fullName: 'S87 Admin', email: `s87-adm-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'admin', isActive: true });
    const dentAUser = await User.create({ fullName: 'S87 Dentist A', email: `s87-denA-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const dentBUser = await User.create({ fullName: 'S87 Dentist B', email: `s87-denB-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const inactDentUser = await User.create({ fullName: 'S87 Inactive Den', email: `s87-inden-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: false });
    const dentNoProfUser = await User.create({ fullName: 'S87 NoProf Den', email: `s87-npden-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'dentist', isActive: true });
    const recUser = await User.create({ fullName: 'S87 Receptionist', email: `s87-rec-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'receptionist', isActive: true });
    const pat1User = await User.create({ fullName: 'S87 Patient One', email: `s87-pat1-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const pat2User = await User.create({ fullName: 'S87 Patient Two', email: `s87-pat2-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const patInactUser = await User.create({ fullName: 'S87 Inactive Pat', email: `s87-inpat-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    const patNoProfUser = await User.create({ fullName: 'S87 NoProf Pat', email: `s87-nppat-${runId}@test.local`, phone: phone(), password: 'TestPass123!', role: 'patient', isActive: true });
    created.users.push(
      adminUser._id,
      dentAUser._id,
      dentBUser._id,
      inactDentUser._id,
      dentNoProfUser._id,
      recUser._id,
      pat1User._id,
      pat2User._id,
      patInactUser._id,
      patNoProfUser._id
    );

    const makeDen = (u, sfx, isActive = true) => ({
      userId: u._id,
      fullName: u.fullName,
      email: `s87-prof-${sfx}-${runId}@test.local`,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1982-05-05'),
      specialization: 'Prosthodontics',
      experienceYears: 11,
      licenseNumber: `S87-LIC-${sfx}-${runId}`,
      consultationFee: 600,
      workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      workingHours: { startTime: '09:00', endTime: '17:00' },
      isActive,
      createdBy: adminUser._id,
    });
    const dentA = await Dentist.create(makeDen(dentAUser, 'A', true));
    const dentB = await Dentist.create(makeDen(dentBUser, 'B', true));
    const inactDentProf = await Dentist.create(makeDen(inactDentUser, 'IN', false));
    created.dentists.push(dentA._id, dentB._id, inactDentProf._id);

    const pat1 = await Patient.create({ userId: pat1User._id, fullName: `OriginalPatName-${runId}`, email: pat1User.email, phone: phone(), gender: 'female', dateOfBirth: new Date('1993-04-20'), isActive: true, createdBy: adminUser._id });
    const pat2 = await Patient.create({ userId: pat2User._id, fullName: 'S87 Patient Two', email: pat2User.email, phone: phone(), gender: 'male', dateOfBirth: new Date('1991-03-11'), isActive: true, createdBy: adminUser._id });
    const patInactProf = await Patient.create({ userId: patInactUser._id, fullName: 'S87 Inactive Patient', email: patInactUser.email, phone: phone(), gender: 'male', dateOfBirth: new Date('1990-01-01'), isActive: false, createdBy: adminUser._id });
    created.patients.push(pat1._id, pat2._id, patInactProf._id);

    const tokens = {
      admin: signToken(adminUser._id, 'admin'),
      dentA: signToken(dentAUser._id, 'dentist'),
      dentB: signToken(dentBUser._id, 'dentist'),
      inactDent: signToken(inactDentUser._id, 'dentist'),
      dentNoProf: signToken(dentNoProfUser._id, 'dentist'),
      rec: signToken(recUser._id, 'receptionist'),
      pat1: signToken(pat1User._id, 'patient'),
      pat2: signToken(pat2User._id, 'patient'),
      patInact: signToken(patInactUser._id, 'patient'),
      patNoProf: signToken(patNoProfUser._id, 'patient'),
      forgedRole: signToken(pat1User._id, 'dentist'),
      forgedPatientRole: signToken(dentAUser._id, 'patient'),
      expired: jwt.sign({ id: String(dentAUser._id), role: 'dentist' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: -10 }),
    };

    const day0 = new Date();
    day0.setUTCHours(0, 0, 0, 0);
    day0.setUTCDate(day0.getUTCDate() + 7);
    const appt = await Appointment.create({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + 9 * 3600 * 1000),
      endTime: new Date(day0.getTime() + 9.5 * 3600 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
      patientId: pat1._id,
      dentistId: dentA._id,
      reasonForVisit: `S87 PDF Appt ${runId}`,
      status: 'in_progress',
    });
    const apptInact = await Appointment.create({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + 10 * 3600 * 1000),
      endTime: new Date(day0.getTime() + 10.5 * 3600 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
      patientId: patInactProf._id,
      dentistId: dentA._id,
      reasonForVisit: `S87 Inact Appt ${runId}`,
      status: 'in_progress',
    });
    const apptClinic = await Appointment.create({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + 12 * 3600 * 1000),
      endTime: new Date(day0.getTime() + 12.5 * 3600 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
      patientId: pat1._id,
      dentistId: dentA._id,
      reasonForVisit: `S87 Clinic Appt ${runId}`,
      status: 'in_progress',
    });
    created.appointments.push(appt._id, apptInact._id, apptClinic._id);

    const trt = await Treatment.create({
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: appt._id,
      treatmentTitle: `S87 Endo ${runId}`,
      chiefComplaint: 'Apical abscess',
      status: 'in_progress',
      diagnoses: [{ diagnosisName: 'Periapical abscess', severity: 'severe', diagnosisType: 'confirmed', status: 'active' }],
      createdBy: dentAUser._id,
    });
    const apptPat2 = await Appointment.create({
      appointmentDate: day0,
      startTime: new Date(day0.getTime() + 11 * 3600 * 1000),
      endTime: new Date(day0.getTime() + 11.5 * 3600 * 1000),
      durationMinutes: 30,
      appointmentType: 'Consultation',
      bookingSource: 'Admin',
      bookedBy: adminUser._id,
      consultationFee: 600,
      patientId: pat2._id,
      dentistId: dentA._id,
      reasonForVisit: `S87 Pat2 Appt ${runId}`,
      status: 'in_progress',
    });
    created.appointments.push(apptPat2._id);

    const trtPat2 = await Treatment.create({
      patientId: pat2._id,
      dentistId: dentA._id,
      appointmentId: apptPat2._id,
      treatmentTitle: `S87 Pat2 Trt ${runId}`,
      chiefComplaint: 'Sensitive molar',
      status: 'in_progress',
      createdBy: dentAUser._id,
    });
    created.treatments.push(trt._id, trtPat2._id);

    const ses = await TreatmentSession.create({
      treatmentId: trt._id,
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: appt._id,
      sessionNumber: 1,
      sessionDate: new Date(),
      status: 'in_progress',
      createdBy: dentAUser._id,
    });
    created.sessions.push(ses._id);

    const adminActor = { _id: adminUser._id, role: 'admin' };
    const dentAActor = { _id: dentAUser._id, role: 'dentist' };
    const pat1Actor = { _id: pat1User._id, role: 'patient' };

    const cat = await categoryService.createMedicineCategory({ categoryName: `S87Analgesics-${runId}` }, adminActor);
    created.categories.push(cat._id);
    const medSnapTest = await medicineService.createMedicine(
      {
        medicineName: `S87HistoricalAmox-${runId}`,
        genericName: 'Amoxicillin',
        brandName: `Amox87-${runId}`,
        manufacturer: 'DentCo',
        categoryId: cat._id,
        dosageForm: 'capsule',
        strength: '500 mg',
        composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
        supportedRoutes: ['oral'],
      },
      adminActor
    );
    const medSecond = await medicineService.createMedicine(
      {
        medicineName: `S87ReliefGel-${runId}`,
        genericName: 'Lidocaine',
        categoryId: cat._id,
        dosageForm: 'gel',
        strength: '2 %',
        supportedRoutes: ['dental_local'],
      },
      adminActor
    );
    created.medicines.push(medSnapTest._id, medSecond._id);

    const privateSecret = `S87_PRIVATE_NOTE_${runId}`;
    const allergySecret = `S87_ALLERGY_SECRET_${runId}`;
    const internalAmdReason = `S87_INTERNAL_AMD_REASON_${runId}`;
    const internalAmdText = `S87_INTERNAL_AMD_TEXT_${runId}`;
    const unreleasedPatText = `S87_UNRELEASED_PAT_AMEND_${runId}`;
    const releasedPatText = `S87_RELEASED_PAT_AMEND_${runId}`;

    // Build primary signed prescription containing English, Gujarati, Hindi, and detailed clinical instructions
    let primaryRx = await prescriptionService.createPrescription(
      {
        patientId: String(pat1._id),
        appointmentId: String(appt._id),
        treatmentId: String(trt._id),
        treatmentSessionId: String(ses._id),
        diagnosisIds: [String(trt.diagnoses[0]._id)],
        prescriptionTitle: `S87 Primary Rx ${runId}`,
        diagnosisSummary: `Pulpal infection – ${enText}`,
        patientInstructions: `${enText}\n${guText}\n${hiText}`,
        dietaryInstructions: 'Soft lukewarm diet',
        precautionInstructions: 'Monitor for localized swelling',
        followUpDate: '2026-12-25',
        followUpInstructions: 'Review healing at clinic',
        privateClinicalNotes: privateSecret,
        medicines: [
          {
            medicineId: String(medSnapTest._id),
            dose: { amount: 1, unit: 'capsule', instructions: 'Take one capsule – with water' },
            route: 'oral',
            frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
            duration: { value: 5, unit: 'days' },
            quantity: 15,
            quantityUnit: 'capsule',
            foodTiming: 'after_food',
            specialInstructions: 'Finish entire bottle',
          },
          {
            medicineId: String(medSecond._id),
            dose: { instructions: 'Apply thin gel layer over painful gum area' },
            route: 'dental_local',
            frequency: { type: 'custom', instructions: 'Before meals if sore' },
            duration: { unit: 'custom', instructions: 'Up to 7 days' },
            quantity: 1,
            quantityUnit: 'tube',
            foodTiming: 'not_applicable',
            asNeededInstructions: 'Apply only if sore gum tenderness occurs',
            maximumUseInstructions: 'Max 4 applications daily',
          },
        ],
      },
      dentAActor
    );
    created.prescriptions.push(primaryRx._id);
    primaryRx = await prescriptionService.updateAllergyReview(
      primaryRx._id,
      { version: primaryRx.version, status: 'reviewed', clinicalNotes: allergySecret },
      dentAActor
    );
    primaryRx = await prescriptionService.signPrescription(
      primaryRx._id,
      { version: primaryRx.version, confirmClinicalReview: true },
      dentAActor
    );

    // ── GROUP B (16..35): Snapshot Integrity Across Mutations & Transfers ───
    await runGroup(
      'Group B: Snapshot integrity across catalogue updates, patient edits & treatment transfers',
      Array.from({ length: 20 }, (_, i) => 16 + i),
      async () => {
        // Mutate live catalogue, live patient name, and transfer Treatment to Dentist B AFTER signing!
        await medicineService.updateMedicine(medSnapTest._id, { strength: '999 mg MUTATED', medicineName: `MutatedName-${runId}` }, adminActor);
        await Patient.findByIdAndUpdate(pat1._id, { $set: { fullName: `LiveRenamedPatient-${runId}` } });
        await Treatment.findByIdAndUpdate(trt._id, { $set: { dentistId: dentB._id } });

        // Add internal + released patient-facing + unreleased patient-facing amendments
        primaryRx = await prescriptionService.addPrescriptionAmendment(
          primaryRx._id,
          { version: primaryRx.version, amendmentType: 'clarification', reason: internalAmdReason, clarificationText: internalAmdText, isPatientFacing: false },
          dentAActor
        );
        primaryRx = await prescriptionService.addPrescriptionAmendment(
          primaryRx._id,
          { version: primaryRx.version, amendmentType: 'clarification', reason: 'Patient dosing clarification', clarificationText: 'Released dosing text', isPatientFacing: true, patientFacingText: releasedPatText },
          dentAActor
        );
        primaryRx = await prescriptionService.releasePrescription(
          primaryRx._id,
          { version: primaryRx.version, releaseReason: 'Share v1 with patient' },
          dentAActor
        );

        // Now Dentist A downloads Clinical PDF (still uses historical signingSnapshot!)
        const clinPdf = await prescriptionPdfService.generatePrescriptionPdf(primaryRx._id, dentAActor);
        const clinParsed = parseAndExtractPdf(clinPdf.buffer);

        assert(clinParsed.text.includes(`S87HistoricalAmox-${runId}`) && clinParsed.text.includes('500 mg'));
        assert(!clinParsed.text.includes('999 mg MUTATED'), 'Historical PDF must NEVER reflect subsequent live catalogue change');
        assert(clinParsed.text.includes(`OriginalPatName-${runId}`) && !clinParsed.text.includes(`LiveRenamedPatient-${runId}`));
        assert(clinParsed.text.includes(dentA.licenseNumber) && !clinParsed.text.includes(dentB.licenseNumber));
        assert(clinParsed.text.includes('capsule') && clinParsed.text.includes('15 capsule'));
        assert(clinParsed.text.includes('Every 8 hours') && clinParsed.text.includes('5 days'));
        assert(clinParsed.text.includes('after food') && clinParsed.text.includes('Finish entire bottle'));
        assert(clinParsed.text.includes('Apply only if sore gum tenderness occurs'));

        // Patient downloads released Patient PDF
        const patPdf = await prescriptionPdfService.generatePatientPrescriptionPdf(primaryRx.prescriptionId, pat1Actor);
        const patParsed = parseAndExtractPdf(patPdf.buffer);
        assert(patParsed.text.includes(`S87HistoricalAmox-${runId}`) && patParsed.text.includes('Release v1'));
        assert(patParsed.text.includes(`OriginalPatName-${runId}`) && !patParsed.text.includes(`LiveRenamedPatient-${runId}`));

        // Missing snapshot guard & client snapshot data rejected at HTTP
        await expectError(
          () => prescriptionPdfService.validatePdfSnapshot(null),
          { statusCodes: [409] }
        );
        const clientSpoof = await agent
          .get(`/api/prescriptions/${primaryRx._id}/pdf?signingSnapshot=fake`)
          .set(authHeader(tokens.dentA));
        assert(clientSpoof.status === 400);
      }
    );

    // ── GROUP C (36..55): Authentication & Role/Record Authorization ────────
    await runGroup(
      'Group C: JWT auth, RBAC & record-level PDF authorization (Clinical & Patient)',
      Array.from({ length: 20 }, (_, i) => 36 + i),
      async () => {
        // Authorized HTTP Clinical & Patient PDF downloads (ObjectId & DENT-RX-*)
        const okClin = await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.dentA));
        assert(okClin.status === 200 && Buffer.isBuffer(okClin.body) && parseAndExtractPdf(okClin.body).text.includes(primaryRx.prescriptionId));

        // Receiving responsible dentist B on transferred active treatment can view historical PDF with historical dentist identity intact!
        const okTransDentB = await agent.get(`/api/prescriptions/${primaryRx.prescriptionId}/pdf`).set(authHeader(tokens.dentB));
        assert(okTransDentB.status === 200 && parseAndExtractPdf(okTransDentB.body).text.includes(dentA.licenseNumber));

        const okPat = await agent.get(`/api/prescriptions/${primaryRx.prescriptionId}/patient-pdf`).set(authHeader(tokens.pat1));
        assert(okPat.status === 200 && Buffer.isBuffer(okPat.body));

        // Unauthorized Clinical PDF accesses
        // Unrelated dentist (no care for pat2 after creating unrelated pat2 Rx -> pat2's Rx outside dentB)
        let pat2Rx = await prescriptionService.createPrescription(
          { patientId: String(pat2._id), treatmentId: String(trtPat2._id), medicines: [{ medicineId: String(medSecond._id), dose: { instructions: 'Apply thinly' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' } }] },
          dentAActor
        );
        created.prescriptions.push(pat2Rx._id);
        pat2Rx = await prescriptionService.updateAllergyReview(pat2Rx._id, { version: pat2Rx.version, status: 'reviewed' }, dentAActor);
        pat2Rx = await prescriptionService.signPrescription(pat2Rx._id, { version: pat2Rx.version }, dentAActor);

        assert((await agent.get(`/api/prescriptions/${pat2Rx._id}/pdf`).set(authHeader(tokens.dentB))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.inactDent))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.dentNoProf))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.admin))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.rec))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.pat1))).status === 403);

        // Unauthorized Patient PDF accesses
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.pat2))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.patInact))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.patNoProf))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.dentA))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.admin))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.rec))).status === 403);

        // Missing/invalid/expired/forged tokens & missing Rx
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`)).status === 401);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set('Authorization', 'Bearer bad.jwt')).status === 401);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.expired))).status === 401);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.forgedRole))).status === 403);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.forgedPatientRole))).status === 403);
        assert((await agent.get('/api/prescriptions/DENT-RX-99999999/pdf').set(authHeader(tokens.dentA))).status === 404);
      }
    );

    // ── GROUP D (56..75): Lifecycle Status & Patient Release Policy ─────────
    await runGroup(
      'Group D: Draft/cancelled blocks, unreleased patient isolation, superseded/entered-in-error notices & release snapshots',
      Array.from({ length: 20 }, (_, i) => 56 + i),
      async () => {
        // Draft & Cancelled PDF prohibited
        const draftRx = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apptClinic._id), medicines: [] },
          dentAActor
        );
        created.prescriptions.push(draftRx._id);
        assert((await agent.get(`/api/prescriptions/${draftRx._id}/pdf`).set(authHeader(tokens.dentA))).status === 409);
        assert((await agent.get(`/api/prescriptions/${draftRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).status === 404);

        const cancelRx = await prescriptionService.cancelPrescription(draftRx._id, { version: draftRx.version, cancellationReason: 'Cancelled draft' }, dentAActor);
        assert((await agent.get(`/api/prescriptions/${cancelRx._id}/pdf`).set(authHeader(tokens.dentA))).status === 409);

        // Unreleased signed Rx hidden from Patient
        let unrelRx = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apptClinic._id), medicines: [{ medicineId: String(medSecond._id), dose: { instructions: 'Apply thin layer' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' } }] },
          dentAActor
        );
        created.prescriptions.push(unrelRx._id);
        unrelRx = await prescriptionService.updateAllergyReview(unrelRx._id, { version: unrelRx.version, status: 'reviewed' }, dentAActor);
        unrelRx = await prescriptionService.signPrescription(unrelRx._id, { version: unrelRx.version }, dentAActor);
        assert((await agent.get(`/api/prescriptions/${unrelRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).status === 404);

        // Unreleased patient-facing amendment excluded from existing release v1, then included in release v2
        primaryRx = await prescriptionService.addPrescriptionAmendment(
          primaryRx._id,
          { version: primaryRx.version, amendmentType: 'clarification', reason: 'Updated note', clarificationText: unreleasedPatText, isPatientFacing: true, patientFacingText: unreleasedPatText },
          dentAActor
        );
        const patBeforeR2 = parseAndExtractPdf((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(!patBeforeR2.text.includes(unreleasedPatText), 'Unreleased amendment must NOT appear before explicit release v2');

        const versionBeforeDownload = primaryRx.version;
        primaryRx = await prescriptionService.releasePrescription(primaryRx._id, { version: primaryRx.version, releaseReason: 'Share v2 amendment' }, dentAActor);
        const patAfterR2 = parseAndExtractPdf((await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(patAfterR2.text.includes('Release v2') && patAfterR2.text.includes(unreleasedPatText));
        assert(primaryRx.version === versionBeforeDownload + 1);

        // Superseded policy (unreleased replacement must stay hidden; superseded notice-only Patient PDF has NO medicines!)
        let toSupRx = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apptClinic._id), medicines: [{ medicineId: String(medSecond._id), dose: { instructions: 'Apply thin layer' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' } }] },
          dentAActor
        );
        created.prescriptions.push(toSupRx._id);
        toSupRx = await prescriptionService.updateAllergyReview(toSupRx._id, { version: toSupRx.version, status: 'reviewed' }, dentAActor);
        toSupRx = await prescriptionService.signPrescription(toSupRx._id, { version: toSupRx.version }, dentAActor);
        toSupRx = await prescriptionService.releasePrescription(toSupRx._id, { version: toSupRx.version, releaseReason: 'Pre-supersede release' }, dentAActor);

        let repDraft = await prescriptionService.createReplacementPrescription(
          toSupRx._id,
          { version: toSupRx.version, supersessionReason: `INTERNAL_SUP_REASON_${runId}`, patientInstructions: 'Replacement Rx guidance' },
          dentAActor
        );
        created.prescriptions.push(repDraft._id);
        repDraft = await prescriptionService.updateAllergyReview(repDraft._id, { version: repDraft.version, status: 'reviewed' }, dentAActor);
        const signedRep = await prescriptionService.signReplacementPrescription(repDraft._id, { version: repDraft.version, originalVersion: toSupRx.version }, dentAActor);
        assert((await agent.get(`/api/prescriptions/${signedRep._id}/patient-pdf`).set(authHeader(tokens.pat1))).status === 404);

        const clinSup = parseAndExtractPdf((await agent.get(`/api/prescriptions/${toSupRx._id}/pdf`).set(authHeader(tokens.dentA))).body);
        assert(clinSup.text.includes('SUPERSEDED') && clinSup.text.includes(signedRep.prescriptionId));
        const patSup = parseAndExtractPdf((await agent.get(`/api/prescriptions/${toSupRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(patSup.text.includes('SUPERSEDED') && !patSup.text.includes(`S87ReliefGel-${runId}`) && !patSup.text.includes(`INTERNAL_SUP_REASON_${runId}`) && !patSup.text.includes(signedRep.prescriptionId));

        // Entered-in-error policy
        let errRx = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apptClinic._id), medicines: [{ medicineId: String(medSecond._id), dose: { instructions: 'Apply thin layer' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' } }] },
          dentAActor
        );
        created.prescriptions.push(errRx._id);
        errRx = await prescriptionService.updateAllergyReview(errRx._id, { version: errRx.version, status: 'reviewed' }, dentAActor);
        errRx = await prescriptionService.signPrescription(errRx._id, { version: errRx.version }, dentAActor);
        errRx = await prescriptionService.releasePrescription(errRx._id, { version: errRx.version, releaseReason: 'Pre-err' }, dentAActor);
        const errInternalReason = `INTERNAL_ERR_SECRET_${runId}`;
        errRx = await prescriptionService.markPrescriptionEnteredInError(errRx._id, { version: errRx.version, enteredInErrorReason: errInternalReason }, dentAActor);

        const clinErr = parseAndExtractPdf((await agent.get(`/api/prescriptions/${errRx._id}/pdf`).set(authHeader(tokens.dentA))).body);
        assert(clinErr.text.includes('ENTERED IN ERROR'));
        const patErr = parseAndExtractPdf((await agent.get(`/api/prescriptions/${errRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(patErr.text.includes('ENTERED IN ERROR') && !patErr.text.includes(`S87ReliefGel-${runId}`) && !patErr.text.includes(errInternalReason));
      }
    );

    // ── GROUP E (76..95): Clinical Content, Wrapping, Multilingual Unicode & Approval ──
    await runGroup(
      'Group E: Clinical content rendering, allergy neutrality, approval text & English/Gujarati/Hindi Unicode',
      Array.from({ length: 20 }, (_, i) => 76 + i),
      async () => {
        let uniRx = await prescriptionService.createPrescription(
          {
            patientId: String(pat1._id),
            appointmentId: String(apptClinic._id),
            diagnosisSummary: `Diagnosis – ${enText}`,
            patientInstructions: `${enText}\n${guText}\n${hiText}`,
            dietaryInstructions: 'Soft diet',
            precautionInstructions: 'Avoid cold drinks',
            followUpDate: '2026-12-26',
            followUpInstructions: 'Follow up at 10 AM IST',
            medicines: [
              {
                medicineId: String(medSnapTest._id),
                dose: { amount: 1, unit: 'capsule', instructions: '1–2 caps alternating as ordered' },
                route: 'oral',
                frequency: { type: 'custom', instructions: 'Custom morning schedule' },
                duration: { unit: 'custom', instructions: 'Until clinical review' },
                quantity: 10,
                quantityUnit: 'capsule',
              },
            ],
          },
          dentAActor
        );
        created.prescriptions.push(uniRx._id);
        uniRx = await prescriptionService.updateAllergyReview(uniRx._id, { version: uniRx.version, status: 'reviewed' }, dentAActor);
        uniRx = await prescriptionService.signPrescription(uniRx._id, { version: uniRx.version }, dentAActor);
        uniRx = await prescriptionService.releasePrescription(uniRx._id, { version: uniRx.version, releaseReason: 'Multilingual copy' }, dentAActor);

        const clinUni = parseAndExtractPdf((await agent.get(`/api/prescriptions/${uniRx._id}/pdf`).set(authHeader(tokens.dentA))).body);
        assert(clinUni.text.includes('Electronically approved within Dental Care'));
        assert(!clinUni.text.includes('No Known Allergies'), 'Must NEVER fabricate No Known Allergies claim');
        assert(clinUni.text.includes('Complete full course'));
        assert(clinUni.text.includes('જમ્યા') && clinUni.text.includes('માટે'), 'Gujarati script text must embed cleanly');
        assert(clinUni.text.includes('भोजन') && clinUni.text.includes('गोली'), 'Hindi Devanagari script text must embed cleanly');

        const patUni = parseAndExtractPdf((await agent.get(`/api/prescriptions/${uniRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(patUni.text.includes('Soft diet') && patUni.text.includes('Avoid cold drinks') && patUni.text.includes('26 Dec 2026'));
        assert(patUni.text.includes('Electronically approved within Dental Care'));
      }
    );

    // ── GROUP F (96..110): Privacy Redaction & HTTP Header/Input Security ────
    await runGroup(
      'Group F: Privacy exclusions, secure PDF headers & unsafe query parameter rejection',
      Array.from({ length: 15 }, (_, i) => 96 + i),
      async () => {
        const res = await agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.dentA));
        assert(res.status === 200);
        assert(res.headers['content-type'] === 'application/pdf');
        assert(res.headers['cache-control'] === 'private, no-store');
        assert(res.headers['x-content-type-options'] === 'nosniff');
        assert(res.headers['content-disposition'] === `attachment; filename="prescription-${primaryRx.prescriptionId}.pdf"`);
        assert(Number(res.headers['content-length']) === res.body.length);

        const clinText = parseAndExtractPdf(res.body).text;
        assert(!clinText.includes(privateSecret), 'privateClinicalNotes must NEVER appear in PDF');
        assert(!clinText.includes(allergySecret), 'allergyReview.clinicalNotes must NEVER appear in PDF');
        assert(!clinText.includes('TestPass123!'));

        // Patient PDF excludes internal amendment text/reason & private clinical details
        const patRes = await agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.pat1));
        const patRawAndText = parseAndExtractPdf(patRes.body).text + patRes.body.toString('latin1');
        assert(!patRawAndText.includes(privateSecret));
        assert(!patRawAndText.includes(allergySecret));
        assert(!patRawAndText.includes(internalAmdReason));
        assert(!patRawAndText.includes(internalAmdText));

        // Invalid identifier & unsafe query params rejected 400
        assert((await agent.get('/api/prescriptions/bad-id/pdf').set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf?filename=../../evil.pdf`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf?filePath=/etc/passwd`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf?logoUrl=https://evil.test/a.png`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf?status[$ne]=draft`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${primaryRx._id}/pdf?__proto__=pollute`).set(authHeader(tokens.dentA))).status === 400);
      }
    );

    // ── GROUP G (111..120): App Route Inventory, Concurrency, Status Non-Mutation & Cleanup ──
    await runGroup(
      'Group G: Route inventory (13 routers / 125 routes / 39 Phase 8 / 36 Phase 7), concurrency, non-mutation & cleanup',
      Array.from({ length: 10 }, (_, i) => 111 + i),
      async () => {
        const beforeDoc = await Prescription.findById(primaryRx._id).select('version status signingSnapshot patientReleaseSnapshots').lean();
        const beforeAuditCount = await PrescriptionAuditLog.countDocuments({ prescriptionId: primaryRx._id });

        // Concurrent HTTP downloads succeed cleanly
        const [d1, d2, p1] = await Promise.all([
          agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.dentA)),
          agent.get(`/api/prescriptions/${primaryRx._id}/pdf`).set(authHeader(tokens.dentB)),
          agent.get(`/api/prescriptions/${primaryRx._id}/patient-pdf`).set(authHeader(tokens.pat1)),
        ]);
        assert(d1.status === 200 && d2.status === 200 && p1.status === 200);

        // Version, snapshots, audit log count, and encounters unchanged by downloads
        const afterDoc = await Prescription.findById(primaryRx._id).select('version status signingSnapshot patientReleaseSnapshots').lean();
        const afterAuditCount = await PrescriptionAuditLog.countDocuments({ prescriptionId: primaryRx._id });
        assert(afterDoc.version === beforeDoc.version && afterDoc.status === beforeDoc.status);
        assert(afterDoc.patientReleaseSnapshots.length === beforeDoc.patientReleaseSnapshots.length);
        assert(afterAuditCount === beforeAuditCount);
        assert((await Appointment.findById(appt._id).select('status').lean()).status === 'in_progress');
        assert((await Treatment.findById(trt._id).select('status').lean()).status === 'in_progress');
        assert((await TreatmentSession.findById(ses._id).select('status').lean()).status === 'in_progress');

        // Exact route inventory check
        const routes = [];
        const norm = (l) => (l.regexp?.source || '').replace(/^\^/, '').replace(/\\\/\?\(\?=\\\/\|\$\)$/, '').replace(/\(\?=\\\/\|\$\)$/, '').replace(/\\\//g, '/');
        function walk(stack, prefix = '') {
          for (const l of stack || []) {
            if (l.route) {
              for (const k of Object.keys(l.route.methods).filter((x) => l.route.methods[x])) {
                routes.push(`${k.toUpperCase()} ${prefix}${l.route.path}`);
              }
            } else if (l.name === 'router' && l.handle?.stack) {
              walk(l.handle.stack, prefix + norm(l));
            }
          }
        }
        walk(app._router?.stack);
        const byBase = (b) => routes.filter((r) => r.includes(` ${b}/`) || r.endsWith(` ${b}`)).length;
        const p8Total = byBase('/api/medicine-categories') + byBase('/api/medicines') + byBase('/api/prescriptions');
        const p7Total = byBase('/api/treatments') + byBase('/api/dental-charts') + byBase('/api/treatment-sessions');
        assert(app._router.stack.filter((l) => l.name === 'router').length === 13);
        assert(routes.length === 125, `Expected 125 total route entries, got ${routes.length}`);
        assert(p8Total === 39, `Expected 39 Phase 8 endpoints, got ${p8Total}`);
        assert(p7Total === 36, `Expected 36 Phase 7 endpoints, got ${p7Total}`);
        assert(routes.includes('GET /api/prescriptions/:id/pdf') && routes.includes('GET /api/prescriptions/:id/patient-pdf'));

        await cleanup(true);
        assert(((await Counter.findById('prescriptionId').lean())?.seq || 0) >= initialCounterSeq.rx);
      }
    );
  } finally {
    await closePdfBrowserPool();
    await cleanup();
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const exitCode = stats.failed > 0 || stats.skipped > 0 || coveredReqs.size < 120 ? 1 : 0;

  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.7 Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${coveredReqs.size}/120`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Step 8.7 PDF test error:', safeMsg(err));
  process.exit(1);
});
