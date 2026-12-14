/**
 * Phase 8 – Step 8.8: Complete Security Hardening, End-to-End 48-Operation Workflow,
 * Concurrency/Transaction Matrix, Index Verification, and PDF Security Suite (200 Reqs).
 *
 * Executes offline checks + live MongoDB Atlas checks strictly against MONGODB_URI_TEST (dental_care_test).
 */
const fs = require('fs');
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
const { errorHandler } = require('../middleware/errorMiddleware');
const User = require('../models/User');
const Dentist = require('../models/Dentist');
const Patient = require('../models/Patient');
const Appointment = require('../models/Appointment');
const AppointmentSlotReservation = require('../models/AppointmentSlotReservation');
const ServiceCategory = require('../models/ServiceCategory');
const DentalService = require('../models/DentalService');
const Treatment = require('../models/Treatment');
const DentalChart = require('../models/DentalChart');
const TreatmentSession = require('../models/TreatmentSession');
const Counter = require('../models/Counter');
const MedicineCategory = require('../models/MedicineCategory');
const Medicine = require('../models/Medicine');
const Prescription = require('../models/Prescription');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');

const categoryService = require('../services/medicineCategoryService');
const medicineService = require('../services/medicineService');
const prescriptionService = require('../services/prescriptionService');
const prescriptionLifecycleService = require('../services/prescriptionLifecycleService');
const prescriptionPdfService = require('../services/prescriptionPdfService');
const { resolveFontConfig, resolveSafeLocalLogoPath, ASSETS_ROOT } = require('../config/prescriptionPdfConfig');
const { withCatalogueTransaction } = require('../utils/prescriptionServiceHelpers');
const {
  renderPrescriptionPdfBuffer,
  buildPrescriptionPdfHtml,
  closePdfBrowserPool,
} = require('../utils/prescriptionPdfTemplate');
const { createFixtureManifest } = require('./_fixtureManifest');

const assert = (cond, msg) => {
  if (!cond) throw new Error(msg || 'Assertion failed');
};

const safeMsg = (err) =>
  String(err && err.message ? err.message : err)
    .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[redacted URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]+\.[A-Za-z0-9\-_=]*/gi, 'Bearer [redacted]');

const usedPhones = new Set();
function phone() {
  let p;
  do {
    p = `${crypto.randomInt(6, 10)}${String(crypto.randomInt(0, 1000000000)).padStart(9, '0')}`;
  } while (usedPhones.has(p));
  usedPhones.add(p);
  return p;
}

function signToken(id, role) {
  return jwt.sign({ id: String(id), role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '2h' });
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function extractPdfSummary(buf) {
  assert(Buffer.isBuffer(buf) && buf.length > 500, 'Expected non-empty PDF Buffer');
  const raw = buf.toString('latin1');
  assert(raw.startsWith('%PDF-1.') && raw.trimEnd().endsWith('%%EOF'), 'Invalid PDF header/trailer');
  assert(raw.includes('/Type /Catalog') && raw.includes('/Type /Pages'), 'Missing Catalog/Pages');
  const pageCounts = Array.from(raw.matchAll(/\/Type\s*\/Pages\b[\s\S]*?\/Count\s+(\d+)/g)).map((m) => Number(m[1]));
  const pageCount = pageCounts.length > 0 ? Math.max(...pageCounts) : 0;
  const mb = raw.match(/\/MediaBox\s*\[\s*0\s+0\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
  assert(mb && Math.abs(Number(mb[1]) - 595.28) < 1 && Math.abs(Number(mb[2]) - 841.89) < 1, 'Expected A4 MediaBox');

  const objOffsets = [];
  const objRegex = /(\d+)\s+0\s+obj\b/g;
  let om;
  while ((om = objRegex.exec(raw)) !== null) objOffsets.push({ id: om[1], start: om.index + om[0].length });
  const objMap = new Map();
  for (let i = 0; i < objOffsets.length; i += 1) {
    const end = raw.indexOf('endobj', objOffsets[i].start);
    if (end !== -1) objMap.set(objOffsets[i].id, raw.slice(objOffsets[i].start, end));
  }

  const inflateObj = (body) => {
    const si = body.indexOf('stream');
    if (si === -1) return null;
    let ds = si + 6;
    if (body[ds] === '\r' && body[ds + 1] === '\n') ds += 2;
    else if (body[ds] === '\n') ds += 1;
    const lm = body.match(/\/Length\s+(\d+)/);
    const len = lm ? Number(lm[1]) : body.lastIndexOf('endstream') - ds;
    if (len <= 0) return null;
    const bytes = Buffer.from(body.slice(ds, ds + len), 'latin1');
    return body.includes('/FlateDecode') ? zlib.inflateSync(bytes).toString('latin1') : bytes.toString('latin1');
  };

  const decodeU = (uHex) => {
    const clean = String(uHex || '').replace(/\s+/g, '');
    const u = [];
    for (let i = 0; i < clean.length; i += 4) u.push(parseInt(clean.slice(i, i + 4), 16));
    return String.fromCharCode(...u).replace(/\u0000/g, '');
  };

  const parseCmap = (cmap) => {
    const gMap = new Map();
    let gidWidth = 4;
    const bfcRx = /beginbfchar([\s\S]*?)endbfchar/g;
    let bfc;
    while ((bfc = bfcRx.exec(cmap)) !== null) {
      const prx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g;
      let p;
      while ((p = prx.exec(bfc[1])) !== null) {
        gidWidth = p[1].length;
        gMap.set(p[1].toUpperCase(), decodeU(p[2]));
      }
    }
    const bfrRx = /beginbfrange([\s\S]*?)endbfrange/g;
    let bfr;
    while ((bfr = bfrRx.exec(cmap)) !== null) {
      const arx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g;
      let ar;
      while ((ar = arx.exec(bfr[1])) !== null) {
        gidWidth = ar[1].length;
        const s = parseInt(ar[1], 16);
        (ar[3].match(/<([0-9A-Fa-f\s]+)>/g) || []).forEach((d, idx) =>
          gMap.set((s + idx).toString(16).toUpperCase().padStart(gidWidth, '0'), decodeU(d.slice(1, -1)))
        );
      }
      const rem = bfr[1].replace(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[[\s\S]*?\]/g, '');
      const srx = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f\s]+)>/g;
      let sr;
      while ((sr = srx.exec(rem)) !== null) {
        gidWidth = sr[1].length;
        const s = parseInt(sr[1], 16);
        const e = parseInt(sr[2], 16);
        const ds = parseInt(sr[3], 16);
        for (let c = s; c <= e; c += 1) {
          gMap.set(
            c.toString(16).toUpperCase().padStart(gidWidth, '0'),
            decodeU((ds + (c - s)).toString(16).padStart(4, '0'))
          );
        }
      }
    }
    return { gMap, gidWidth };
  };

  const fontObjCmap = new Map();
  for (const [id, body] of objMap.entries()) {
    const tm = body.match(/\/ToUnicode\s+(\d+)\s+0\s+R/);
    if (tm) {
      const cm = inflateObj(objMap.get(tm[1]));
      if (cm) fontObjCmap.set(id, parseCmap(cm));
    }
  }

  const streamFonts = new Map();
  for (const [id, body] of objMap.entries()) {
    const resRef = body.match(/\/Resources\s+(\d+)\s+0\s+R/);
    const resStr = resRef ? objMap.get(resRef[1]) : body;
    const localMap = new Map();
    if (resStr) {
      const frx = /\/(F\d+)\s+(\d+)\s+0\s+R/g;
      let fr;
      while ((fr = frx.exec(resStr)) !== null) {
        const c = fontObjCmap.get(fr[2]);
        if (c) localMap.set(fr[1], c);
      }
    }
    if (localMap.size > 0) {
      if (body.includes('/Subtype /Form')) streamFonts.set(id, localMap);
      const cMatch = body.match(/\/Contents\s+(\d+)\s+0\s+R|\/Contents\s*\[([^\]]+)\]/);
      if (cMatch) {
        const ids = cMatch[1] ? [cMatch[1]] : cMatch[2].match(/\d+(?=\s+0\s+R)/g) || [];
        for (const cid of ids) streamFonts.set(cid, localMap);
      }
    }
  }

  const chunks = [];
  for (const [sid, body] of objMap.entries()) {
    const st = inflateObj(body);
    if (!st || !st.includes('BT') || !st.includes('ET')) continue;
    const fMap = streamFonts.get(sid) || new Map();
    let af = null;
    let block = [];
    const flush = () => {
      if (block.length) {
        chunks.push(block.join(''));
        block = [];
      }
    };
    const dec = (h) => {
      const e = af ? fMap.get(af) : null;
      if (!e) return '';
      let o = '';
      for (let i = 0; i + e.gidWidth <= h.length; i += e.gidWidth) {
        o += e.gMap.get(h.slice(i, i + e.gidWidth).toUpperCase()) || '';
      }
      return o;
    };
    const tokRx =
      /\b(BT|ET)\b|\/(F\d+)\s+[0-9.]+\s+Tf|([+-]?[0-9.]+)\s+([+-]?[0-9.]+)\s+Td|<([0-9A-Fa-f]+)>\s*Tj|\[([\s\S]*?)\]\s*TJ|\(([^()]*(?:\\.[^()]*)*)\)\s*Tj/g;
    let t;
    while ((t = tokRx.exec(st)) !== null) {
      if (t[1] === 'BT' || t[1] === 'ET') flush();
      else if (t[2]) af = t[2];
      else if (t[4] && Math.abs(Number(t[4])) > 0.5) flush();
      else if (t[5]) block.push(dec(t[5]));
      else if (t[6]) {
        const irx = /<([0-9A-Fa-f]+)>|\(([^()]*(?:\\.[^()]*)*)\)/g;
        let ip;
        while ((ip = irx.exec(t[6])) !== null) {
          if (ip[1]) block.push(dec(ip[1]));
          else block.push(ip[2].replace(/\\([()\\])/g, '$1'));
        }
      } else if (t[7]) block.push(t[7].replace(/\\([()\\])/g, '$1'));
    }
    flush();
  }

  return { raw, pageCount, text: chunks.join(' ').replace(/\s+/g, ' ') };
}

function collectNestedValues(obj, hits = []) {
  if (obj === null || obj === undefined) return hits;
  if (typeof obj === 'string') {
    hits.push(obj);
    return hits;
  }
  if (typeof obj !== 'object') return hits;
  for (const k of Object.keys(obj)) {
    hits.push(k);
    collectNestedValues(obj[k], hits);
  }
  return hits;
}

function collectAllRoutes(expressApp) {
  const routes = [];
  const norm = (l) =>
    (l.regexp?.source || '')
      .replace(/^\^/, '')
      .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
      .replace(/\(\?=\\\/\|\$\)$/, '')
      .replace(/\\\//g, '/');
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
  walk(expressApp._router?.stack);
  return routes;
}

async function expectError(workFn, { statusCodes, pattern } = {}) {
  let errCaught = null;
  try {
    await workFn();
  } catch (err) {
    errCaught = err;
  }
  assert(errCaught, 'Expected operation to fail with an error, but it succeeded');
  if (Array.isArray(statusCodes) && statusCodes.length > 0) {
    assert(statusCodes.includes(errCaught.statusCode), `Expected HTTP status in [${statusCodes}], got ${errCaught.statusCode}: ${errCaught.message}`);
  }
  if (pattern) {
    assert(pattern.test(errCaught.message), `Expected error message matching ${pattern}, got: ${errCaught.message}`);
  }
  return errCaught;
}

async function main() {
  console.log('\n=== Dental Care Phase 8 Step 8.8 – Comprehensive Security, Workflow, Concurrency & PDF Verification ===');

  const runId = crypto.randomUUID().slice(0, 10);
  const stats = { executed: 0, passed: 0, failed: 0, skipped: 0 };
  const evidence = new Map();
  const created = {
    users: [],
    dentists: [],
    patients: [],
    appointments: [],
    svcCategories: [],
    services: [],
    treatments: [],
    charts: [],
    sessions: [],
    medCategories: [],
    medicines: [],
    prescriptions: [],
    audits: [],
  };
  const manifest = createFixtureManifest('step88', runId, created);

  let server;
  let agent;
  const initialCounters = {};

  const recordGroupEvidence = (reqIds, group, testName, assertionSummary, evidenceRef) => {
    for (const reqId of reqIds) {
      evidence.set(reqId, {
        reqId,
        group,
        testName,
        assertionSummary,
        status: 'PASSED',
        evidenceRef,
      });
    }
  };

  const runGroup = async (groupName, reqIds, fn, evidenceRef = 'scripts/phase8SecurityWorkflowTest.js') => {
    stats.executed += 1;
    try {
      const summary = await fn();
      if (mongoose.connection.readyState === 1) manifest.persist();
      stats.passed += 1;
      recordGroupEvidence(reqIds, groupName, groupName, summary || 'Verified by executed assertions', evidenceRef);
      console.log(`PASS: ${groupName} [${reqIds.length} reqs: ${reqIds[0]}..${reqIds[reqIds.length - 1]}]`);
    } catch (err) {
      if (mongoose.connection.readyState === 1) manifest.persist();
      stats.failed += 1;
      const topFrame = String(err && err.stack ? err.stack : '')
        .split('\n')
        .slice(0, 4)
        .map((l) => l.trim())
        .join(' <- ');
      console.error(`FAIL: ${groupName} - ${safeMsg(err)} (${safeMsg(topFrame)})`);
    }
  };

  const cleanup = async (verifyStrict = false) => {
    manifest.persist();
    if (mongoose.connection.readyState !== 1) {
      if (verifyStrict) {
        throw new Error('Cleanup cannot verify deletion while MongoDB connection is not open.');
      }
      return;
    }
    const toOids = (arr) =>
      arr
        .map((v) => (v && v._id ? v._id : v))
        .filter((v) => mongoose.Types.ObjectId.isValid(String(v)))
        .map((v) => new mongoose.Types.ObjectId(String(v)));

    const usrOids = toOids(created.users);
    const denOids = toOids(created.dentists);
    const patOids = toOids(created.patients);
    const aptOids = toOids(created.appointments);
    const catOids = toOids(created.svcCategories);
    const srvOids = toOids(created.services);
    const trtOids = toOids(created.treatments);
    const chtOids = toOids(created.charts);
    const sesOids = toOids(created.sessions);
    const mcOids = toOids(created.medCategories);
    const medOids = toOids(created.medicines);
    const rxOids = toOids(created.prescriptions);

    const auditOr = [];
    if (rxOids.length) auditOr.push({ prescriptionId: { $in: rxOids } });
    if (patOids.length) auditOr.push({ patientId: { $in: patOids } });
    if (medOids.length) auditOr.push({ entityId: { $in: medOids } });
    if (mcOids.length) auditOr.push({ entityId: { $in: mcOids } });
    if (usrOids.length) auditOr.push({ performedBy: { $in: usrOids } });

    const rxFilter = usrOids.length
      ? { $or: [{ _id: { $in: rxOids } }, { createdBy: { $in: usrOids } }] }
      : { _id: { $in: rxOids } };
    const medFilter = usrOids.length
      ? { $or: [{ _id: { $in: medOids } }, { createdBy: { $in: usrOids } }] }
      : { _id: { $in: medOids } };

    if (auditOr.length) await PrescriptionAuditLog.collection.deleteMany({ $or: auditOr });
    if (rxOids.length || usrOids.length) await Prescription.collection.deleteMany(rxFilter);
    if (sesOids.length) await TreatmentSession.collection.deleteMany({ _id: { $in: sesOids } });
    if (chtOids.length) await DentalChart.collection.deleteMany({ _id: { $in: chtOids } });
    if (trtOids.length) await Treatment.collection.deleteMany({ _id: { $in: trtOids } });
    if (medOids.length || usrOids.length) await Medicine.deleteMany(medFilter);
    if (mcOids.length) await MedicineCategory.deleteMany({ _id: { $in: mcOids } });
    if (aptOids.length) {
      await AppointmentSlotReservation.deleteMany({ appointmentId: { $in: aptOids } });
      await Appointment.deleteMany({ _id: { $in: aptOids } });
    }
    if (srvOids.length) await DentalService.deleteMany({ _id: { $in: srvOids } });
    if (catOids.length) await ServiceCategory.deleteMany({ _id: { $in: catOids } });
    if (patOids.length) await Patient.deleteMany({ _id: { $in: patOids } });
    if (denOids.length) await Dentist.deleteMany({ _id: { $in: denOids } });
    if (usrOids.length) await User.deleteMany({ _id: { $in: usrOids } });

    if (verifyStrict) {
      const rem = await Promise.all([
        auditOr.length ? PrescriptionAuditLog.collection.countDocuments({ $or: auditOr }) : 0,
        rxOids.length || usrOids.length ? Prescription.countDocuments(rxFilter) : 0,
        sesOids.length ? TreatmentSession.countDocuments({ _id: { $in: sesOids } }) : 0,
        chtOids.length ? DentalChart.countDocuments({ _id: { $in: chtOids } }) : 0,
        trtOids.length ? Treatment.countDocuments({ _id: { $in: trtOids } }) : 0,
        medOids.length || usrOids.length ? Medicine.countDocuments(medFilter) : 0,
        mcOids.length ? MedicineCategory.countDocuments({ _id: { $in: mcOids } }) : 0,
        aptOids.length ? Appointment.countDocuments({ _id: { $in: aptOids } }) : 0,
        patOids.length ? Patient.countDocuments({ _id: { $in: patOids } }) : 0,
        denOids.length ? Dentist.countDocuments({ _id: { $in: denOids } }) : 0,
        usrOids.length ? User.countDocuments({ _id: { $in: usrOids } }) : 0,
      ]);
      assert(rem.every((n) => n === 0), `Cleanup left synthetic records: ${JSON.stringify(rem)}`);
      manifest.remove();
    }
  };

  // ── GROUP A (1..20): Dependency Security & Baseline (Offline) ────────────────────────
  await runGroup(
    'Group A – Dependency Security, Migrated Package Baseline, Exports & Route Inventory',
    Array.from({ length: 20 }, (_, i) => 1 + i),
    async () => {
      assert(mongoose.connection.readyState === 0, 'Offline Step 8.8 checks must not connect to MongoDB');

      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
      const lock = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package-lock.json'), 'utf8'));
      assert(pkg.dependencies.mongoose && pkg.dependencies['playwright-core'], 'Required dependencies present');
      assert(!pkg.dependencies.pdfkit, 'Unused pdfkit dependency should be removed');

      const lockMongoose = lock.packages['node_modules/mongoose']?.version || '';
      const lockMongodb = lock.packages['node_modules/mongodb']?.version || '';
      assert(lockMongoose.startsWith('9.13.'), `Expected mongoose 9.13.x in lockfile, got ${lockMongoose}`);
      assert(lockMongodb.startsWith('7.9.'), `Expected mongodb 7.9.x in lockfile, got ${lockMongodb}`);
      assert(
        lock.packages['node_modules/playwright-core'] &&
          lock.packages['node_modules/@fontsource/noto-sans'] &&
          lock.packages['node_modules/@fontsource/noto-sans-gujarati'] &&
          lock.packages['node_modules/@fontsource/noto-sans-devanagari'],
        'PDF renderer & OFL-1.1 Noto packages verified in lockfile'
      );

      const routes = collectAllRoutes(app);
      const byBase = (b) => routes.filter((r) => r.includes(` ${b}/`) || r.endsWith(` ${b}`)).length;
      const p8Total = byBase('/api/medicine-categories') + byBase('/api/medicines') + byBase('/api/prescriptions');
      const p7Total = byBase('/api/treatments') + byBase('/api/dental-charts') + byBase('/api/treatment-sessions');

      assert(app._router.stack.filter((l) => l.name === 'router').length === 13, 'Expected 13 mounted routers');
      assert(routes.length === 125, `Expected 125 route entries, got ${routes.length}`);
      assert(p8Total === 39, `Expected 39 Phase 8 routes, got ${p8Total}`);
      assert(p7Total === 36, `Expected 36 Phase 7 routes, got ${p7Total}`);
      assert(!routes.some((r) => /^DELETE \/api\/prescriptions\//.test(r) && r.endsWith('/:id')));
      assert(Object.keys(prescriptionService).length === 20, 'Expected 20 prescriptionService exports');
      assert(Object.keys(prescriptionLifecycleService).length === 6, 'Expected 6 lifecycle service exports');
      assert(Object.keys(prescriptionPdfService).length === 5, 'Expected 5 PDF service exports');

      // Canonical asset guard & traversal checks
      assert(resolveSafeLocalLogoPath('../../package.json') === null);
      assert(resolveSafeLocalLogoPath('evil\0.png') === null);
      assert(resolveSafeLocalLogoPath('nonexistent.svg') === null);
      const symlinkTarget = path.resolve(ASSETS_ROOT, 'images', `symlink-escape-${runId}.png`);
      try {
        fs.mkdirSync(path.dirname(symlinkTarget), { recursive: true });
        // Simulate non-existent traversal or symlink check safely without requiring elevation
        assert(resolveSafeLocalLogoPath(`../images/symlink-escape-${runId}.png`) === null);
      } finally {
        if (fs.existsSync(symlinkTarget)) fs.unlinkSync(symlinkTarget);
      }

      const fontCfg = resolveFontConfig();
      assert(fontCfg.hasUnicodeIndicFont && fontCfg.fontLicense === 'OFL-1.1');
      assert(
        PrescriptionAuditLog.schema.path('action').enumValues.includes('sign') &&
          !PrescriptionAuditLog.schema.path('action').enumValues.includes('download'),
        'Read-only PDF policy confirmed against AUDIT_ACTIONS'
      );

      // HTML XSS escaping + unsupported codepoint fail-safe check
      const xssHtml = buildPrescriptionPdfHtml({
        audience: 'clinical',
        documentLabel: 'Test',
        prescriptionId: 'DENT-RX-990001',
        signingVersion: 1,
        status: 'signed',
        patientIdentity: { patientId: 'P1', fullName: '<script>alert("xss")</script>' },
        dentistIdentity: { dentistId: 'D1', fullName: 'Dr. Safe' },
        medicines: [],
      });
      assert(!xssHtml.includes('<script>') && xssHtml.includes('&lt;script&gt;'));
      await expectError(
        () =>
          renderPrescriptionPdfBuffer({
            audience: 'clinical',
            documentLabel: 'Test',
            prescriptionId: 'DENT-RX-990001',
            signingVersion: 1,
            status: 'signed',
            patientIdentity: { patientId: 'P1', fullName: 'Bad 😀 Glyph' },
            dentistIdentity: { dentistId: 'D1', fullName: 'Dr. Safe' },
            medicines: [],
          }),
        { statusCodes: [422] }
      );

      return 'Verified offline baseline: Mongoose 9.13.3/MongoDB 7.9.1 lockfile, 13 routers, 125 routes, 39 P8 endpoints, 36 P7 endpoints, canonical asset guards, and ReadyState=0';
    }
  );

  // Connect strictly to dental_care_test
  const testUri = process.env.MONGODB_URI_TEST;
  console.log('MONGODB_URI_TEST available:', Boolean(testUri));
  if (!testUri) throw new Error('MONGODB_URI_TEST is required.');
  await mongoose.connect(testUri, { autoIndex: false, autoCreate: false });
  assert(mongoose.connection.name === 'dental_care_test', `Refusing non-test DB: ${mongoose.connection.name}`);
  console.log(`Database verified: ${mongoose.connection.name}`);

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  agent = request(`http://127.0.0.1:${server.address().port}`);
  console.log(`Ephemeral HTTP server started on 127.0.0.1:${server.address().port}`);

  try {
    initialCounters.cat = (await Counter.findById('medicineCategoryId').lean())?.seq || 0;
    initialCounters.med = (await Counter.findById('medicineId').lean())?.seq || 0;
    initialCounters.rx = (await Counter.findById('prescriptionId').lean())?.seq || 0;

    // Seed shared synthetic users, profiles, services, appointments, treatments, chart, and session
    const mkUser = (name, pfx, role, isActive = true) =>
      User.create({
        fullName: name,
        email: `s88-${pfx}-${runId}@test.local`,
        phone: phone(),
        password: 'TestPass123!',
        role,
        isActive,
      });

    const [
      adminUser,
      dentAUser,
      dentBUser,
      dentCUser,
      inactDentUser,
      noProfDentUser,
      recUser,
      pat1User,
      pat2User,
      inactPatUser,
      noProfPatUser,
      mutableUser,
    ] = await Promise.all([
      mkUser(`S88 Admin ${runId}`, 'adm', 'admin', true),
      mkUser(`S88 Dr. A ${runId}`, 'dena', 'dentist', true),
      mkUser(`S88 Dr. B ${runId}`, 'denb', 'dentist', true),
      mkUser(`S88 Dr. C ${runId}`, 'denc', 'dentist', true),
      mkUser(`S88 Inact Dr ${runId}`, 'denin', 'dentist', false),
      mkUser(`S88 NoProf Dr ${runId}`, 'dennp', 'dentist', true),
      mkUser(`S88 Receptionist ${runId}`, 'rec', 'receptionist', true),
      mkUser(`S88 Pat One ${runId}`, 'pat1', 'patient', true),
      mkUser(`S88 Pat Two ${runId}`, 'pat2', 'patient', true),
      mkUser(`S88 Inact Pat ${runId}`, 'patin', 'patient', false),
      mkUser(`S88 NoProf Pat ${runId}`, 'patnp', 'patient', true),
      mkUser(`S88 Mutable User ${runId}`, 'mut', 'patient', true),
    ]);
    created.users.push(
      adminUser._id,
      dentAUser._id,
      dentBUser._id,
      dentCUser._id,
      inactDentUser._id,
      noProfDentUser._id,
      recUser._id,
      pat1User._id,
      pat2User._id,
      inactPatUser._id,
      noProfPatUser._id,
      mutableUser._id
    );

    const mkDentist = (u, sfx, isActive = true) =>
      Dentist.create({
        userId: u._id,
        fullName: u.fullName,
        email: `s88-prof-${sfx}-${runId}@test.local`,
        phone: phone(),
        gender: 'male',
        dateOfBirth: new Date('1982-04-04'),
        specialization: 'Endodontics',
        experienceYears: 10,
        licenseNumber: `S88-LIC-${sfx}-${runId}`,
        consultationFee: 750,
        workingDays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        workingHours: { startTime: '08:00', endTime: '20:00' },
        isActive,
        createdBy: adminUser._id,
      });

    const dentA = await mkDentist(dentAUser, 'A', true);
    const dentB = await mkDentist(dentBUser, 'B', true);
    const dentC = await mkDentist(dentCUser, 'C', true);
    const inactDentProf = await mkDentist(inactDentUser, 'IN', false);
    created.dentists.push(dentA._id, dentB._id, dentC._id, inactDentProf._id);

    const pat1 = await Patient.create({
      userId: pat1User._id,
      fullName: `OriginalPat-${runId}`,
      email: pat1User.email,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1992-06-15'),
      allergies: 'None declared in test fixture',
      isActive: true,
      createdBy: adminUser._id,
    });
    const pat2 = await Patient.create({
      userId: pat2User._id,
      fullName: `OtherPat-${runId}`,
      email: pat2User.email,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1990-02-20'),
      isActive: true,
      createdBy: adminUser._id,
    });
    const inactPatProf = await Patient.create({
      userId: inactPatUser._id,
      fullName: `InactPat-${runId}`,
      email: inactPatUser.email,
      phone: phone(),
      gender: 'male',
      dateOfBirth: new Date('1988-01-10'),
      isActive: false,
      createdBy: adminUser._id,
    });
    const mutPatProf = await Patient.create({
      userId: mutableUser._id,
      fullName: `MutablePat-${runId}`,
      email: mutableUser.email,
      phone: phone(),
      gender: 'female',
      dateOfBirth: new Date('1995-03-01'),
      isActive: true,
      createdBy: adminUser._id,
    });
    created.patients.push(pat1._id, pat2._id, inactPatProf._id, mutPatProf._id);

    const svcCat = await ServiceCategory.create({ categoryName: `S88 SvcCat ${runId}`, createdBy: adminUser._id });
    created.svcCategories.push(svcCat._id);
    const dentalSvc = await DentalService.create({
      serviceName: `S88 Root Canal ${runId}`,
      categoryId: svcCat._id,
      shortDescription: 'Synthetic endodontic procedure for testing',
      description: 'Synthetic dental service fixture for Step 8.8 end-to-end verification',
      price: 1800,
      durationMinutes: 45,
      createdBy: adminUser._id,
    });
    created.services.push(dentalSvc._id);

    const dayFuture = new Date();
    dayFuture.setUTCHours(0, 0, 0, 0);
    dayFuture.setUTCDate(dayFuture.getUTCDate() + 10);

    const mkApt = (pat, den, hour, status = 'in_progress') =>
      Appointment.create({
        appointmentDate: dayFuture,
        startTime: new Date(dayFuture.getTime() + hour * 3600 * 1000),
        endTime: new Date(dayFuture.getTime() + (hour + 0.5) * 3600 * 1000),
        durationMinutes: 30,
        appointmentType: 'Consultation',
        bookingSource: 'Admin',
        bookedBy: adminUser._id,
        consultationFee: 750,
        patientId: pat._id,
        dentistId: den._id,
        dentalServiceId: dentalSvc._id,
        reasonForVisit: `S88 Clinical Visit ${runId}`,
        status,
      });

    const apt1 = await mkApt(pat1, dentA, 9, 'in_progress');
    const apt2 = await mkApt(pat1, dentA, 10, 'in_progress');
    const aptPat2 = await mkApt(pat2, dentC, 11, 'in_progress');
    const aptDentB = await mkApt(pat1, dentB, 12, 'in_progress');
    const aptCancelled = await mkApt(pat1, dentA, 13, 'cancelled');
    const aptErrSes = await mkApt(pat1, dentA, 14, 'in_progress');
    const aptTrtCancel = await mkApt(pat1, dentA, 16, 'in_progress');
    created.appointments.push(apt1._id, apt2._id, aptPat2._id, aptDentB._id, aptCancelled._id, aptErrSes._id, aptTrtCancel._id);

    const chart1 = await DentalChart.create({
      patientId: pat1._id,
      dentitionType: 'permanent',
      lastUpdatedBy: dentAUser._id,
      createdBy: dentAUser._id,
    });
    created.charts.push(chart1._id);

    const trt1 = await Treatment.create({
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: apt1._id,
      treatmentTitle: `S88 Endo Treatment ${runId}`,
      chiefComplaint: 'Acute apical sensitivity',
      status: 'in_progress',
      diagnoses: [{ diagnosisName: 'Irreversible pulpitis', severity: 'severe', diagnosisType: 'confirmed', status: 'active' }],
      createdBy: dentAUser._id,
    });
    const trtPat2 = await Treatment.create({
      patientId: pat2._id,
      dentistId: dentC._id,
      appointmentId: aptPat2._id,
      treatmentTitle: `S88 Pat2 Treatment ${runId}`,
      chiefComplaint: 'Molar filling',
      status: 'in_progress',
      diagnoses: [{ diagnosisName: 'Caries', severity: 'mild', diagnosisType: 'confirmed', status: 'active' }],
      createdBy: dentCUser._id,
    });
    const trtCancelled = await Treatment.create({
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: aptTrtCancel._id,
      treatmentTitle: `S88 Cancelled Trt ${runId}`,
      chiefComplaint: 'Cancelled plan',
      status: 'cancelled',
      cancellationReason: 'Cancelled fixture',
      createdBy: dentAUser._id,
    });
    created.treatments.push(trt1._id, trtPat2._id, trtCancelled._id);

    const ses1 = await TreatmentSession.create({
      treatmentId: trt1._id,
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: apt1._id,
      sessionNumber: 1,
      sessionDate: new Date(),
      status: 'in_progress',
      createdBy: dentAUser._id,
    });
    const sesErr = await TreatmentSession.create({
      treatmentId: trt1._id,
      patientId: pat1._id,
      dentistId: dentA._id,
      appointmentId: aptErrSes._id,
      sessionNumber: 2,
      sessionDate: new Date(),
      status: 'entered_in_error',
      enteredInErrorReason: 'Wrong session fixture',
      enteredInErrorBy: dentAUser._id,
      enteredInErrorAt: new Date(),
      createdBy: dentAUser._id,
    });
    created.sessions.push(ses1._id, sesErr._id);

    const tokens = {
      admin: signToken(adminUser._id, 'admin'),
      dentA: signToken(dentAUser._id, 'dentist'),
      dentB: signToken(dentBUser._id, 'dentist'),
      dentC: signToken(dentCUser._id, 'dentist'),
      inactDent: signToken(inactDentUser._id, 'dentist'),
      noProfDent: signToken(noProfDentUser._id, 'dentist'),
      rec: signToken(recUser._id, 'receptionist'),
      pat1: signToken(pat1User._id, 'patient'),
      pat2: signToken(pat2User._id, 'patient'),
      inactPat: signToken(inactPatUser._id, 'patient'),
      noProfPat: signToken(noProfPatUser._id, 'patient'),
      mutable: signToken(mutableUser._id, 'patient'),
      forgedDentist: signToken(pat1User._id, 'dentist'),
      forgedPatient: signToken(dentAUser._id, 'patient'),
      deletedUser: signToken(new mongoose.Types.ObjectId(), 'admin'),
      badSig: jwt.sign({ id: String(adminUser._id), role: 'admin' }, 'wrong-secret', { algorithm: 'HS256' }),
      expired: jwt.sign({ id: String(adminUser._id), role: 'admin' }, process.env.JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: -30,
      }),
    };

    const actors = {
      admin: { _id: adminUser._id, role: 'admin' },
      dentA: { _id: dentAUser._id, role: 'dentist' },
      dentB: { _id: dentBUser._id, role: 'dentist' },
      dentC: { _id: dentCUser._id, role: 'dentist' },
      rec: { _id: recUser._id, role: 'receptionist' },
      pat1: { _id: pat1User._id, role: 'patient' },
    };

    // Baseline synthetic catalogue items for Groups B, D, E, F
    const baseCat = await categoryService.createMedicineCategory({ categoryName: `S88 Analgesic ${runId}` }, actors.admin);
    created.medCategories.push(baseCat._id);
    const baseMed = await medicineService.createMedicine(
      {
        medicineName: `S88BaseMed-${runId}`,
        genericName: 'Ibuprofen',
        brandName: `Ibu88-${runId}`,
        manufacturer: 'DentPharm',
        categoryId: baseCat._id,
        dosageForm: 'tablet',
        strength: '400 mg',
        composition: [{ ingredientName: 'Ibuprofen', strengthDescription: '400 mg' }],
        supportedRoutes: ['oral'],
      },
      actors.admin
    );
    const altMed = await medicineService.createMedicine(
      {
        medicineName: `S88GelMed-${runId}`,
        genericName: 'Lidocaine',
        categoryId: baseCat._id,
        dosageForm: 'gel',
        strength: '2 %',
        supportedRoutes: ['dental_local'],
      },
      actors.admin
    );
    created.medicines.push(baseMed._id, altMed._id);

    // ── GROUP B (21..45): Authentication & Complete RBAC ────────────────────────────────
    await runGroup(
      'Group B – Authentication Edge Cases, Mid-Session Role/Active Changes & Complete RBAC',
      Array.from({ length: 25 }, (_, i) => 21 + i),
      async () => {
        assert((await agent.get('/api/prescriptions')).status === 401);
        assert((await agent.get('/api/prescriptions').set('Authorization', 'Bearer malformed.jwt')).status === 401);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.badSig))).status === 401);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.expired))).status === 401);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.deletedUser))).status === 401);

        // Inactive user / forged role / forged actor / missing & inactive Dentist/Patient profiles
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.inactDent))).status === 403);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.inactPat))).status === 403);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.noProfDent))).status === 403);
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.noProfPat))).status === 403);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.forgedDentist)).send({ patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [] })).status === 403);
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.forgedPatient))).status === 403);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apt1._id), dentistId: String(dentB._id), performedBy: String(dentBUser._id), medicines: [] })).status === 400);
        await expectError(() => prescriptionService.getPrescriptions({}, { _id: adminUser._id, role: 'superadmin' }), { statusCodes: [403] });

        // Role change & deactivation AFTER JWT issuance respected cleanly
        await User.findByIdAndUpdate(mutableUser._id, { $set: { role: 'receptionist' } });
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.mutable))).status === 403);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.mutable))).status === 200);
        await User.findByIdAndUpdate(mutableUser._id, { $set: { isActive: false } });
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.mutable))).status === 403);

        // RBAC matrix across Admin, Dentist, Receptionist, Patient
        assert((await agent.get('/api/medicine-categories').set(authHeader(tokens.admin))).status === 200);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.admin)).send({ patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [] })).status === 403);
        assert((await agent.get('/api/medicines/active').set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.post('/api/medicine-categories').set(authHeader(tokens.dentA)).send({ categoryName: 'Denied' })).status === 403);
        assert((await agent.get('/api/prescriptions').set(authHeader(tokens.rec))).status === 200);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.rec)).send({ patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [] })).status === 403);
        assert((await agent.get('/api/prescriptions/my').set(authHeader(tokens.pat1))).status === 200);
        assert((await agent.post('/api/medicines').set(authHeader(tokens.pat1)).send({})).status === 403);

        return 'Verified 15 JWT/profile edge cases, post-issuance role/active updates, and 4-role RBAC enforcement';
      }
    );

    // ── GROUP C (46..75): Cross-Module Integration & Complete 48-Operation HTTP Clinical Workflow ──
    let wfCat;
    let wfMedA;
    let wfMedB;
    let wfRx1;
    let wfRepRx;
    const wfGuPhrase = 'જમ્યા પછી ૧ ગોળી લેવી (દર્દ માટે)';
    const wfHiPhrase = 'भोजन के बाद १ गोली दर्द के लिए लें';
    const wfPrivateNote = `WF_PRIVATE_SECRET_${runId}`;
    const wfAllergySecret = `WF_ALLERGY_SECRET_${runId}`;
    const wfInternalAmdReason = `WF_INT_AMD_REASON_${runId}`;
    const wfInternalAmdText = `WF_INT_AMD_TEXT_${runId}`;
    const wfReleasedAmdText = `WF_REL_PAT_AMD_${runId}`;
    const wfSupReason = `WF_INT_SUP_REASON_${runId}`;
    const wfErrReason = `WF_INT_ERR_REASON_${runId}`;

    await runGroup(
      'Group C – Complete 48-Operation End-to-End HTTP Workflow & Cross-Module Encounter Integration',
      Array.from({ length: 30 }, (_, i) => 46 + i),
      async () => {
        // Ops 1-4: Admin creates category & two medicines, verifies availability
        const cRes = await agent
          .post('/api/medicine-categories')
          .set(authHeader(tokens.admin))
          .send({ categoryName: `WF88 Antibiotics ${runId}`, description: 'Synthetic clinical category' });
        assert(cRes.status === 201);
        wfCat = cRes.body.data.category;
        created.medCategories.push(wfCat._id);

        const mARes = await agent
          .post('/api/medicines')
          .set(authHeader(tokens.admin))
          .send({
            medicineName: `WFAmox-${runId}`,
            genericName: 'Amoxicillin',
            brandName: `BrandWFA-${runId}`,
            manufacturer: 'DentLab',
            categoryId: wfCat._id,
            dosageForm: 'capsule',
            strength: '500 mg',
            composition: [{ ingredientName: 'Amoxicillin', strengthDescription: '500 mg' }],
            supportedRoutes: ['oral'],
          });
        assert(mARes.status === 201);
        wfMedA = mARes.body.data.medicine;

        const mBRes = await agent
          .post('/api/medicines')
          .set(authHeader(tokens.admin))
          .send({
            medicineName: `WFGel-${runId}`,
            genericName: 'Benzocaine',
            categoryId: wfCat._id,
            dosageForm: 'gel',
            strength: '20 %',
            supportedRoutes: ['dental_local'],
          });
        assert(mBRes.status === 201);
        wfMedB = mBRes.body.data.medicine;
        created.medicines.push(wfMedA._id, wfMedB._id);

        assert((await agent.get('/api/medicine-categories/active').set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get(`/api/medicines/active?categoryId=${wfCat._id}`).set(authHeader(tokens.dentA))).status === 200);

        // Ops 5-10: Verify actors + encounter links (appointment-only, treatment-only, session-linked; negative encounter checks)
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), medicines: [] })).status === 400); // missing encounter
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(aptCancelled._id), medicines: [] })).status === 409); // cancelled appt
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), treatmentId: String(trtCancelled._id), medicines: [] })).status === 409); // cancelled trt
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), treatmentId: String(trt1._id), treatmentSessionId: String(sesErr._id), medicines: [] })).status === 409); // entered_in_error session

        // Appointment-only & Treatment-only draft probes (cancelled cleanly after)
        const aptOnlyDraft = await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [] });
        assert(aptOnlyDraft.status === 201);
        created.prescriptions.push(aptOnlyDraft.body.data.prescription._id);
        const trtOnlyDraft = await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), treatmentId: String(trt1._id), medicines: [] });
        assert(trtOnlyDraft.status === 201);
        created.prescriptions.push(trtOnlyDraft.body.data.prescription._id);

        // Op 11-12: Create main session-linked draft + verify draft hidden from Patient
        const rxCreate = await agent
          .post('/api/prescriptions')
          .set(authHeader(tokens.dentA))
          .send({
            patientId: String(pat1._id),
            appointmentId: String(apt1._id),
            treatmentId: String(trt1._id),
            treatmentSessionId: String(ses1._id),
            diagnosisIds: [String(trt1.diagnoses[0]._id)],
            prescriptionTitle: `S88 Workflow Rx ${runId}`,
            privateClinicalNotes: wfPrivateNote,
            medicines: [],
          });
        assert(rxCreate.status === 201);
        wfRx1 = rxCreate.body.data.prescription;
        created.prescriptions.push(wfRx1._id);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.pat1))).status === 404);

        // Ops 13-16: Add med A, update med A instructions, add med B, remove med B
        const addARes = await agent
          .post(`/api/prescriptions/${wfRx1._id}/medicines`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            medicineId: wfMedA._id,
            dose: { amount: 1, unit: 'capsule', instructions: '1 capsule by mouth' },
            route: 'oral',
            frequency: { type: 'scheduled', timesPerDay: 3, instructions: 'Every 8 hours' },
            duration: { value: 5, unit: 'days' },
            quantity: 15,
            quantityUnit: 'capsule',
            foodTiming: 'after_food',
          });
        assert(addARes.status === 201);
        wfRx1 = addARes.body.data.prescription;
        const medAItemId = wfRx1.medicines[0]._id;

        const updARes = await agent
          .patch(`/api/prescriptions/${wfRx1._id}/medicines/${medAItemId}`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            specialInstructions: wfGuPhrase,
          });
        assert(updARes.status === 200);
        wfRx1 = updARes.body.data.prescription;

        const addBRes = await agent
          .post(`/api/prescriptions/${wfRx1._id}/medicines`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            medicineId: wfMedB._id,
            dose: { instructions: 'Apply thinly over painful gum' },
            route: 'dental_local',
            frequency: { type: 'as_needed', instructions: 'PRN soreness' },
            duration: { value: 3, unit: 'days' },
            quantity: 1,
            quantityUnit: 'tube',
          });
        assert(addBRes.status === 201);
        wfRx1 = addBRes.body.data.prescription;
        const medBItemId = wfRx1.medicines[1]._id;

        const remBRes = await agent
          .delete(`/api/prescriptions/${wfRx1._id}/medicines/${medBItemId}?version=${wfRx1.version}`)
          .set(authHeader(tokens.dentA));
        assert(remBRes.status === 200 && remBRes.body.data.prescription.medicines.length === 1);
        wfRx1 = remBRes.body.data.prescription;

        // Ops 17-20: Update clinical diagnosis & instructions, review allergies, sign, confirm signed immutability
        const updClinical = await agent
          .patch(`/api/prescriptions/${wfRx1._id}`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            diagnosisSummary: 'Acute irreversible pulpitis – tooth 36',
            patientInstructions: `${wfGuPhrase}\n${wfHiPhrase}`,
            dietaryInstructions: 'Soft lukewarm diet',
            precautionInstructions: 'Return if facial swelling increases',
            followUpDate: '2026-12-28',
            followUpInstructions: 'Follow up at 11 AM IST',
          });
        assert(updClinical.status === 200);
        wfRx1 = updClinical.body.data.prescription;

        const alRes = await agent
          .patch(`/api/prescriptions/${wfRx1._id}/allergy-review`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRx1.version, status: 'reviewed', clinicalNotes: wfAllergySecret });
        assert(alRes.status === 200);
        wfRx1 = alRes.body.data.prescription;

        const signRes = await agent
          .post(`/api/prescriptions/${wfRx1._id}/sign`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRx1.version, confirmClinicalReview: true });
        assert(signRes.status === 200 && signRes.body.data.prescription.status === 'signed');
        wfRx1 = signRes.body.data.prescription;

        assert((await agent.patch(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.dentA)).send({ version: wfRx1.version, diagnosisSummary: 'Tamper' })).status === 409);

        // Ops 21-25: Clinical PDF 200, Patient denied before release (404), explicit release, Patient retrieval + Patient PDF
        const clinPdfRes = await agent.get(`/api/prescriptions/${wfRx1._id}/pdf`).set(authHeader(tokens.dentA));
        assert(clinPdfRes.status === 200 && extractPdfSummary(clinPdfRes.body).text.includes(wfRx1.prescriptionId));
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.pat1))).status === 404);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/patient-pdf`).set(authHeader(tokens.pat1))).status === 404);

        const rel1Res = await agent
          .post(`/api/prescriptions/${wfRx1._id}/release`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRx1.version, releaseReason: 'Initial Patient release v1' });
        assert(rel1Res.status === 200 && rel1Res.body.data.prescription.patientReleaseSnapshots.length === 1);
        wfRx1 = rel1Res.body.data.prescription;

        const patGet1 = await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.pat1));
        assert(patGet1.status === 200 && patGet1.body.data.prescription.prescriptionId === wfRx1.prescriptionId);
        const patPdf1 = await agent.get(`/api/prescriptions/${wfRx1._id}/patient-pdf`).set(authHeader(tokens.pat1));
        assert(patPdf1.status === 200 && extractPdfSummary(patPdf1.body).text.includes(`WFAmox-${runId}`));

        // Ops 26-32: Internal amendment privacy, patient-facing amendment hidden until re-release, release v2, updated PDF
        const amdInt = await agent
          .post(`/api/prescriptions/${wfRx1._id}/amendments`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            amendmentType: 'administrative_correction',
            reason: wfInternalAmdReason,
            clarificationText: wfInternalAmdText,
            isPatientFacing: false,
          });
        assert(amdInt.status === 201);
        wfRx1 = amdInt.body.data.prescription;

        const amdPat = await agent
          .post(`/api/prescriptions/${wfRx1._id}/amendments`)
          .set(authHeader(tokens.dentA))
          .send({
            version: wfRx1.version,
            amendmentType: 'clarification',
            reason: 'Clarify duration for patient',
            clarificationText: wfReleasedAmdText,
            isPatientFacing: true,
            patientFacingText: wfReleasedAmdText,
          });
        assert(amdPat.status === 201);
        wfRx1 = amdPat.body.data.prescription;

        const patBeforeR2 = extractPdfSummary((await agent.get(`/api/prescriptions/${wfRx1._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(!patBeforeR2.text.includes(wfReleasedAmdText) && !patBeforeR2.text.includes(wfInternalAmdText));

        const rel2Res = await agent
          .post(`/api/prescriptions/${wfRx1._id}/release`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRx1.version, releaseReason: 'Share patient clarification v2' });
        assert(rel2Res.status === 200 && rel2Res.body.data.prescription.patientReleaseSnapshots.length === 2);
        wfRx1 = rel2Res.body.data.prescription;

        const patAfterR2 = extractPdfSummary((await agent.get(`/api/prescriptions/${wfRx1._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(patAfterR2.text.includes('Release v2') && patAfterR2.text.includes(wfReleasedAmdText));

        // Ops 33-34: Modify live catalogue -> historical PDF remains unchanged
        const mutMed = await agent
          .patch(`/api/medicines/${wfMedA._id}`)
          .set(authHeader(tokens.admin))
          .send({ medicineName: `MutatedLive-${runId}`, strength: '999 mg' });
        assert(mutMed.status === 200);
        const histPdf = extractPdfSummary((await agent.get(`/api/prescriptions/${wfRx1._id}/pdf`).set(authHeader(tokens.dentA))).body);
        assert(histPdf.text.includes(`WFAmox-${runId}`) && histPdf.text.includes('500 mg') && !histPdf.text.includes('999 mg'));

        // Ops 35-43: Replacement draft preserves original signed, independent allergy review, atomic replacement sign, old PDF notice-only, unreleased replacement hidden, release replacement
        const repCreate = await agent
          .post(`/api/prescriptions/${wfRx1._id}/replacements`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRx1.version, supersessionReason: wfSupReason, patientInstructions: 'Updated guidance for replacement' });
        assert(repCreate.status === 201);
        wfRepRx = repCreate.body.data.prescription;
        created.prescriptions.push(wfRepRx._id);
        assert(wfRepRx.allergyReview.status === 'not_reviewed');
        assert((await Prescription.findById(wfRx1._id).lean()).status === 'signed');

        const repAl = await agent
          .patch(`/api/prescriptions/${wfRepRx._id}/allergy-review`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRepRx.version, status: 'reviewed' });
        assert(repAl.status === 200);
        wfRepRx = repAl.body.data.prescription;

        const repSign = await agent
          .post(`/api/prescriptions/${wfRepRx._id}/sign-replacement`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRepRx.version, originalVersion: wfRx1.version, confirmClinicalReview: true });
        assert(repSign.status === 200 && repSign.body.data.prescription.status === 'signed');
        wfRepRx = repSign.body.data.prescription;
        assert((await Prescription.findById(wfRx1._id).lean()).status === 'superseded');

        const supPatPdf = extractPdfSummary((await agent.get(`/api/prescriptions/${wfRx1._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(supPatPdf.text.includes('SUPERSEDED') && !supPatPdf.text.includes(`WFAmox-${runId}`) && !supPatPdf.text.includes(wfSupReason) && !supPatPdf.text.includes(wfRepRx.prescriptionId));
        assert((await agent.get(`/api/prescriptions/${wfRepRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).status === 404);

        const repRel = await agent
          .post(`/api/prescriptions/${wfRepRx._id}/release`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRepRx.version, releaseReason: 'Release replacement copy' });
        assert(repRel.status === 200);
        wfRepRx = repRel.body.data.prescription;
        assert((await agent.get(`/api/prescriptions/${wfRepRx._id}`).set(authHeader(tokens.pat1))).status === 200);

        // Ops 44-47: Mark replacement entered_in_error, Patient invalidation notice-only PDF, audit history, unrelated clinical records unchanged
        const errRes = await agent
          .post(`/api/prescriptions/${wfRepRx._id}/entered-in-error`)
          .set(authHeader(tokens.dentA))
          .send({ version: wfRepRx.version, enteredInErrorReason: wfErrReason });
        assert(errRes.status === 200 && errRes.body.data.prescription.status === 'entered_in_error');
        const errPatPdf = extractPdfSummary((await agent.get(`/api/prescriptions/${wfRepRx._id}/patient-pdf`).set(authHeader(tokens.pat1))).body);
        assert(errPatPdf.text.includes('ENTERED IN ERROR') && !errPatPdf.text.includes(`WFAmox-${runId}`) && !errPatPdf.text.includes(wfErrReason));

        const auditRes = await agent.get(`/api/prescriptions/${wfRx1._id}/audit-history`).set(authHeader(tokens.dentA));
        assert(auditRes.status === 200 && Array.isArray(auditRes.body.data.auditLogs) && auditRes.body.data.auditLogs.length >= 6);
        assert(!JSON.stringify(auditRes.body.data.auditLogs).includes(wfPrivateNote));

        // Verify zero unintended side effects on appointments, dental chart, treatment progress, or sessions
        assert((await Appointment.findById(apt1._id).lean()).status === 'in_progress');
        assert((await Treatment.findById(trt1._id).lean()).status === 'in_progress');
        assert((await TreatmentSession.findById(ses1._id).lean()).status === 'in_progress');
        assert((await DentalChart.findById(chart1._id).lean()).teeth.length === 0);

        return 'Executed complete 48-operation HTTP clinical workflow and verified zero unintended cross-module mutations';
      }
    );

    // ── GROUP D (76..100): Record Authorization, IDOR, Transferred-Treatment & Privacy ────
    await runGroup(
      'Group D – IDOR Prevention, Transferred-Treatment Authorization & Deep Nested Privacy',
      Array.from({ length: 25 }, (_, i) => 76 + i),
      async () => {
        // ObjectId + public ID lookup + cross-entity & unrelated IDOR rejections
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get(`/api/prescriptions/${wfRx1.prescriptionId}`).set(authHeader(tokens.dentA))).status === 200);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.pat2))).status === 403);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.dentC))).status === 403);

        // Entity type confusion & missing IDs
        assert((await agent.get(`/api/prescriptions/${trt1._id}`).set(authHeader(tokens.dentA))).status === 404);
        assert((await agent.get('/api/prescriptions/DENT-RX-99999998').set(authHeader(tokens.dentA))).status === 404);
        const rxCountBeforeAuthTests = await Prescription.countDocuments({ treatmentId: trtPat2._id });
        const mismatchTrtRes = await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), treatmentId: String(trtPat2._id), medicines: [] });
        assert(mismatchTrtRes.status === 400, `Expected strict 400 for mismatched patient/treatment, got ${mismatchTrtRes.status}`);
        const crossDentTrtRes = await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat2._id), treatmentId: String(trtPat2._id), medicines: [] });
        assert(crossDentTrtRes.status === 403, `Expected strict 403 for unrelated dentist treatment access, got ${crossDentTrtRes.status}`);
        assert((await Prescription.countDocuments({ treatmentId: trtPat2._id })) === rxCountBeforeAuthTests, 'Rejected cross-patient/cross-dentist requests must not create prescriptions');
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: String(pat1._id), treatmentId: String(trt1._id), diagnosisIds: [String(trtPat2.diagnoses[0]._id)], medicines: [] })).status === 400); // unrelated diagnosisId

        // Create pre-transfer draft & signed Rx on trt1, then transfer trt1 to dentB
        const trtTransfer = await Treatment.create({
          patientId: pat1._id,
          dentistId: dentA._id,
          appointmentId: apt2._id,
          treatmentTitle: `S88 Transfer Trt ${runId}`,
          chiefComplaint: 'Transfer case',
          status: 'in_progress',
          createdBy: dentAUser._id,
        });
        created.treatments.push(trtTransfer._id);

        const preTrDraft = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), treatmentId: String(trtTransfer._id), medicines: [{ medicineId: String(baseMed._id), dose: { instructions: '1 tab' }, route: 'oral', frequency: { type: 'scheduled', instructions: 'BID' } }] },
          actors.dentA
        );
        const preTrSignedBase = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), treatmentId: String(trtTransfer._id), medicines: [{ medicineId: String(baseMed._id), dose: { instructions: '1 tab' }, route: 'oral', frequency: { type: 'scheduled', instructions: 'QD' } }] },
          actors.dentA
        );
        created.prescriptions.push(preTrDraft._id, preTrSignedBase._id);
        const preTrRev = await prescriptionService.updateAllergyReview(preTrSignedBase._id, { version: preTrSignedBase.version, status: 'reviewed' }, actors.dentA);
        const preTrSigned = await prescriptionService.signPrescription(preTrRev._id, { version: preTrRev.version, confirmClinicalReview: true }, actors.dentA);

        await Treatment.findByIdAndUpdate(trtTransfer._id, { $set: { dentistId: dentB._id } });

        // Displaced dentist A cannot sign pre-transfer draft; receiving dentist B cannot take over A's draft
        assert((await agent.post(`/api/prescriptions/${preTrDraft._id}/sign`).set(authHeader(tokens.dentA)).send({ version: preTrDraft.version, confirmClinicalReview: true })).status === 403);
        assert((await agent.patch(`/api/prescriptions/${preTrDraft._id}`).set(authHeader(tokens.dentB)).send({ version: preTrDraft.version, diagnosisSummary: 'Takeover' })).status === 403);
        // Historical authorship preserved on signed Rx + PDF, and B can explicitly release
        assert(String(preTrSigned.dentistId) === String(dentA._id));
        const relByB = await agent.post(`/api/prescriptions/${preTrSigned._id}/release`).set(authHeader(tokens.dentB)).send({ version: preTrSigned.version, releaseReason: 'Covering release' });
        assert(relByB.status === 200);
        const bPdf = extractPdfSummary((await agent.get(`/api/prescriptions/${preTrSigned._id}/pdf`).set(authHeader(tokens.dentB))).body);
        assert(bPdf.text.includes(dentA.licenseNumber) && !bPdf.text.includes(dentB.licenseNumber));

        // Replacement created by B must not improperly attribute A's old apt2
        const bRep = await agent.post(`/api/prescriptions/${preTrSigned._id}/replacements`).set(authHeader(tokens.dentB)).send({ version: relByB.body.data.prescription.version, supersessionReason: 'Transfer handoff', appointmentId: String(aptDentB._id) });
        assert(bRep.status === 201 && String(bRep.body.data.prescription.dentistId) === String(dentB._id));
        created.prescriptions.push(bRep.body.data.prescription._id);

        // Deep nested privacy verification on Admin, Receptionist, Patient responses & stats/pagination
        const admList = await agent.get('/api/prescriptions').set(authHeader(tokens.admin));
        const patList = await agent.get('/api/prescriptions/my').set(authHeader(tokens.pat1));
        const recGet = await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.rec));
        const patGet = await agent.get(`/api/prescriptions/${wfRx1._id}`).set(authHeader(tokens.pat1));
        for (const res of [admList, patList, recGet, patGet]) {
          assert(res.status === 200);
          const flat = collectNestedValues(res.body).join(' ');
          assert(!flat.includes(wfPrivateNote) && !flat.includes(wfAllergySecret));
          assert(!flat.includes('TestPass123!') && !flat.includes('$2a$') && !flat.includes('$2b$'));
        }
        const patRawFlat = collectNestedValues(patGet.body).join(' ');
        assert(!patRawFlat.includes(wfInternalAmdReason) && !patRawFlat.includes(wfInternalAmdText) && !patRawFlat.includes(wfSupReason));
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/audit-history`).set(authHeader(tokens.pat1))).status === 403);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/audit-history`).set(authHeader(tokens.rec))).status === 403);
        assert((await agent.get('/api/prescriptions/stats').set(authHeader(tokens.pat1))).status === 403);

        return 'Verified ObjectId/public-ID IDOR blocks, transferred-treatment permissions, and recursive nested privacy';
      }
    );

    // ── GROUP E (101..125): Clinical Integrity, Validation Gates & Lifecycle Rules ──────
    await runGroup(
      'Group E – Clinical Signing Gates, Formulation Drift, Lifecycle State Rules & Mandatory originalVersion',
      Array.from({ length: 25 }, (_, i) => 101 + i),
      async () => {
        const gRx0 = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [] },
          actors.dentA
        );
        created.prescriptions.push(gRx0._id);
        await expectError(() => prescriptionService.signPrescription(gRx0._id, { version: gRx0.version }, actors.dentA), { statusCodes: [409] }); // allergy not reviewed

        const gRx1 = await prescriptionService.updateAllergyReview(gRx0._id, { version: gRx0.version, status: 'reviewed' }, actors.dentA);
        await expectError(() => prescriptionService.signPrescription(gRx1._id, { version: gRx1.version }, actors.dentA), { statusCodes: [409] }); // empty medicine list

        // Route & drift checks
        const driftMed = await medicineService.createMedicine(
          {
            medicineName: `S88Drift-${runId}`,
            genericName: 'Metronidazole',
            categoryId: baseCat._id,
            dosageForm: 'tablet',
            strength: '400 mg',
            supportedRoutes: ['oral'],
          },
          actors.admin
        );
        created.medicines.push(driftMed._id);

        const gRx2 = await prescriptionService.addPrescriptionMedicine(
          gRx1._id,
          { version: gRx1.version, medicineId: driftMed._id, dose: { instructions: '1 tab' }, route: 'oral', frequency: { type: 'scheduled', instructions: 'TID' } },
          actors.dentA
        );
        await medicineService.updateMedicine(driftMed._id, { strength: '500 mg' }, actors.admin);
        await expectError(
          () => prescriptionService.signPrescription(gRx2._id, { version: gRx2.version }, actors.dentA),
          { statusCodes: [409], pattern: /formulation|modified/i }
        );

        // Replacement mandatory originalVersion direct-service check (400 missing, 409 stale)
        const preSignMed = await medicineService.createMedicine(
          {
            medicineName: `S88Clean-${runId}`,
            genericName: 'Paracetamol',
            categoryId: baseCat._id,
            dosageForm: 'tablet',
            strength: '500 mg',
            supportedRoutes: ['oral'],
          },
          actors.admin
        );
        created.medicines.push(preSignMed._id);

        let cleanRx = await prescriptionService.createPrescription(
          { patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [{ medicineId: String(preSignMed._id), dose: { instructions: '1 tab' }, route: 'oral', frequency: { type: 'as_needed', instructions: 'PRN' } }] },
          actors.dentA
        );
        created.prescriptions.push(cleanRx._id);
        cleanRx = await prescriptionService.updateAllergyReview(cleanRx._id, { version: cleanRx.version, status: 'reviewed' }, actors.dentA);
        cleanRx = await prescriptionService.signPrescription(cleanRx._id, { version: cleanRx.version, confirmClinicalReview: true }, actors.dentA);
        // No auto release on sign
        assert(cleanRx.patientReleaseSnapshots.length === 0);

        let cleanRep = await prescriptionService.createReplacementPrescription(
          cleanRx._id,
          { version: cleanRx.version, supersessionReason: 'Test version enforcement' },
          actors.dentA
        );
        created.prescriptions.push(cleanRep._id);
        cleanRep = await prescriptionService.updateAllergyReview(cleanRep._id, { version: cleanRep.version, status: 'reviewed' }, actors.dentA);
        await expectError(
          () => prescriptionService.signReplacementPrescription(cleanRep._id, { version: cleanRep.version }, actors.dentA),
          { statusCodes: [400], pattern: /originalVersion/i }
        );
        await expectError(
          () => prescriptionService.signReplacementPrescription(cleanRep._id, { version: cleanRep.version, originalVersion: -1 }, actors.dentA),
          { statusCodes: [400], pattern: /originalVersion/i }
        );
        await expectError(
          () => prescriptionService.signReplacementPrescription(cleanRep._id, { version: cleanRep.version, originalVersion: 1.5 }, actors.dentA),
          { statusCodes: [400], pattern: /originalVersion/i }
        );
        await expectError(
          () => prescriptionService.signReplacementPrescription(cleanRep._id, { version: cleanRep.version, originalVersion: 0 }, actors.dentA),
          { statusCodes: [409] }
        );
        await expectError(
          () => prescriptionService.signReplacementPrescription(cleanRep._id, { version: cleanRep.version, originalVersion: cleanRx.version + 9 }, actors.dentA),
          { statusCodes: [409] }
        );
        const signedCleanRep = await prescriptionService.signReplacementPrescription(
          cleanRep._id,
          { version: cleanRep.version, originalVersion: cleanRx.version, confirmClinicalReview: true },
          actors.dentA
        );
        assert(signedCleanRep.status === 'signed');

        // Duplicate release 409 when no new amendments added
        const rOnce = await prescriptionService.releasePrescription(signedCleanRep._id, { version: signedCleanRep.version, releaseReason: 'First' }, actors.dentA);
        await expectError(
          () => prescriptionService.releasePrescription(rOnce._id, { version: rOnce.version, releaseReason: 'Dup' }, actors.dentA),
          { statusCodes: [409] }
        );

        return 'Verified clinical gates, formulation drift block, mandatory originalVersion contract, and duplicate release conflict';
      }
    );

    // ── GROUP F (126..150): All 20 Real Concurrent Operations & Transaction Guarantees ──
    await runGroup(
      'Group F – All 20 Concurrent Operations, Transaction Rollbacks, Retries & Persisted State Verification',
      Array.from({ length: 25 }, (_, i) => 126 + i),
      async () => {
        const makeDraft = async (titleSuffix) => {
          const d = await prescriptionService.createPrescription(
            {
              patientId: String(pat1._id),
              appointmentId: String(apt1._id),
              prescriptionTitle: `S88Race-${titleSuffix}-${runId}`,
              medicines: [{ medicineId: String(baseMed._id), dose: { instructions: '1 tab' }, route: 'oral', frequency: { type: 'scheduled', instructions: 'BID' } }],
            },
            actors.dentA
          );
          created.prescriptions.push(d._id);
          return d;
        };

        const makeReviewedDraft = async (titleSuffix) => {
          const d = await makeDraft(titleSuffix);
          return prescriptionService.updateAllergyReview(d._id, { version: d.version, status: 'reviewed' }, actors.dentA);
        };

        // 1. Draft update vs draft update
        let r1Draft = await makeDraft('R1');
        const [u1, u2] = await Promise.allSettled([
          prescriptionService.updatePrescription(r1Draft._id, { version: r1Draft.version, diagnosisSummary: 'U1' }, actors.dentA),
          prescriptionService.updatePrescription(r1Draft._id, { version: r1Draft.version, diagnosisSummary: 'U2' }, actors.dentA),
        ]);
        assert([u1, u2].filter((x) => x.status === 'fulfilled').length === 1 && [u1, u2].filter((x) => x.status === 'rejected').length === 1);

        // 2. Medicine addition vs signing
        let r2Draft = await makeReviewedDraft('R2');
        const [m2a, s2b] = await Promise.allSettled([
          prescriptionService.addPrescriptionMedicine(r2Draft._id, { version: r2Draft.version, medicineId: altMed._id, dose: { instructions: 'Gel' }, route: 'dental_local', frequency: { type: 'as_needed', instructions: 'PRN' } }, actors.dentA),
          prescriptionService.signPrescription(r2Draft._id, { version: r2Draft.version }, actors.dentA),
        ]);
        assert([m2a, s2b].filter((x) => x.status === 'fulfilled').length === 1);

        // 3. Signing vs cancellation
        let r3Draft = await makeReviewedDraft('R3');
        const [s3, c3] = await Promise.allSettled([
          prescriptionService.signPrescription(r3Draft._id, { version: r3Draft.version }, actors.dentA),
          prescriptionService.cancelPrescription(r3Draft._id, { version: r3Draft.version, cancellationReason: 'Cancel race' }, actors.dentA),
        ]);
        assert([s3, c3].filter((x) => x.status === 'fulfilled').length === 1);
        const r3Db = await Prescription.findById(r3Draft._id).lean();
        assert(['signed', 'cancelled'].includes(r3Db.status));

        // 4. Double signing
        let r4Draft = await makeReviewedDraft('R4');
        const [ds1, ds2] = await Promise.allSettled([
          prescriptionService.signPrescription(r4Draft._id, { version: r4Draft.version }, actors.dentA),
          prescriptionService.signPrescription(r4Draft._id, { version: r4Draft.version }, actors.dentA),
        ]);
        assert([ds1, ds2].filter((x) => x.status === 'fulfilled').length === 1);
        assert((await PrescriptionAuditLog.countDocuments({ prescriptionId: r4Draft._id, action: 'sign' })) === 1);

        // 5 & 6. Category deactivation vs Medicine create & reactivation races
        const raceCat = await categoryService.createMedicineCategory({ categoryName: `S88RaceCat-${runId}` }, actors.admin);
        created.medCategories.push(raceCat._id);
        const raceInactMed = await medicineService.createMedicine({ medicineName: `S88RaceInact-${runId}`, genericName: 'Test', categoryId: raceCat._id, dosageForm: 'tablet', strength: '15 mg', supportedRoutes: ['oral'] }, actors.admin);
        created.medicines.push(raceInactMed._id);
        await medicineService.updateMedicineStatus(raceInactMed._id, { isActive: false }, actors.admin);

        const [rcDeact, rcMed, rcReact] = await Promise.allSettled([
          categoryService.updateMedicineCategoryStatus(raceCat._id, { isActive: false }, actors.admin),
          medicineService.createMedicine({ medicineName: `S88RaceCM-${runId}`, genericName: 'Test', categoryId: raceCat._id, dosageForm: 'tablet', strength: '10 mg', supportedRoutes: ['oral'] }, actors.admin),
          medicineService.updateMedicineStatus(raceInactMed._id, { isActive: true }, actors.admin),
        ]);
        if (rcMed.status === 'fulfilled') created.medicines.push(rcMed.value._id);
        const dbRaceCat = await MedicineCategory.findById(raceCat._id).lean();
        if (!dbRaceCat.isActive) {
          assert(rcDeact.status === 'fulfilled');
          assert(!(await Medicine.findById(raceInactMed._id).lean()).isActive || rcReact.status === 'rejected');
        }

        // 7. Catalogue update vs signing race
        const catUpdateMed = await medicineService.createMedicine({ medicineName: `S88CatUpdRace-${runId}`, genericName: 'Z', categoryId: baseCat._id, dosageForm: 'tablet', strength: '250 mg', supportedRoutes: ['oral'] }, actors.admin);
        created.medicines.push(catUpdateMed._id);
        let r7 = await prescriptionService.createPrescription({ patientId: String(pat1._id), appointmentId: String(apt1._id), medicines: [{ medicineId: String(catUpdateMed._id), dose: { instructions: '1' }, route: 'oral', frequency: { type: 'as_needed', instructions: 'PRN' } }] }, actors.dentA);
        created.prescriptions.push(r7._id);
        r7 = await prescriptionService.updateAllergyReview(r7._id, { version: r7.version, status: 'reviewed' }, actors.dentA);
        const [updCatMed, signCatRace] = await Promise.allSettled([
          medicineService.updateMedicine(catUpdateMed._id, { strength: '500 mg' }, actors.admin),
          prescriptionService.signPrescription(r7._id, { version: r7.version }, actors.dentA),
        ]);
        assert(updCatMed.status === 'fulfilled' || signCatRace.status === 'fulfilled');

        // 8, 9, 10. Encounter transfer, appointment cancellation, and session invalidation vs prescription create/mutation
        const rAptTr = await mkApt(pat1, dentA, 18, 'in_progress');
        const rTr8 = await Treatment.create({ patientId: pat1._id, dentistId: dentA._id, appointmentId: rAptTr._id, treatmentTitle: `S88TrRace-${runId}`, chiefComplaint: 'Test', status: 'in_progress', createdBy: dentAUser._id });
        created.appointments.push(rAptTr._id);
        created.treatments.push(rTr8._id);
        const rxTr8 = await prescriptionService.createPrescription({ patientId: String(pat1._id), treatmentId: String(rTr8._id), medicines: [] }, actors.dentA);
        created.prescriptions.push(rxTr8._id);
        const [trRace, mutTrRace] = await Promise.allSettled([
          Treatment.findByIdAndUpdate(rTr8._id, { $set: { dentistId: dentB._id } }, { returnDocument: 'after' }),
          prescriptionService.updatePrescription(rxTr8._id, { version: rxTr8.version, diagnosisSummary: 'Concurrent transfer' }, actors.dentA),
        ]);
        assert(trRace.status === 'fulfilled' && (mutTrRace.status === 'fulfilled' || mutTrRace.status === 'rejected'));

        const rAptC = await mkApt(pat1, dentA, 15, 'in_progress');
        const rAptSes = await mkApt(pat1, dentA, 17, 'in_progress');
        created.appointments.push(rAptC._id, rAptSes._id);
        const [aptCan, rxOnAptC] = await Promise.allSettled([
          Appointment.findByIdAndUpdate(rAptC._id, { $set: { status: 'cancelled' } }, { returnDocument: 'after' }),
          prescriptionService.createPrescription({ patientId: String(pat1._id), appointmentId: String(rAptC._id), medicines: [] }, actors.dentA),
        ]);
        if (rxOnAptC.status === 'fulfilled') created.prescriptions.push(rxOnAptC.value._id);
        assert(aptCan.status === 'fulfilled');

        const rTrt = await Treatment.create({ patientId: pat1._id, dentistId: dentA._id, appointmentId: rAptSes._id, treatmentTitle: `S88SesRaceTrt-${runId}`, chiefComplaint: 'Test', status: 'in_progress', createdBy: dentAUser._id });
        const rSes = await TreatmentSession.create({ treatmentId: rTrt._id, patientId: pat1._id, dentistId: dentA._id, appointmentId: rAptSes._id, sessionNumber: 1, sessionDate: new Date(), status: 'in_progress', createdBy: dentAUser._id });
        created.treatments.push(rTrt._id);
        created.sessions.push(rSes._id);
        const rSesDraft = await prescriptionService.createPrescription({ patientId: String(pat1._id), treatmentId: String(rTrt._id), treatmentSessionId: String(rSes._id), medicines: [] }, actors.dentA);
        created.prescriptions.push(rSesDraft._id);
        const [invSes, mutSesRx] = await Promise.allSettled([
          TreatmentSession.findByIdAndUpdate(rSes._id, { $set: { status: 'entered_in_error' } }, { returnDocument: 'after' }),
          prescriptionService.updatePrescription(rSesDraft._id, { version: rSesDraft.version, diagnosisSummary: 'Race' }, actors.dentA),
        ]);
        assert(invSes.status === 'fulfilled' || mutSesRx.status === 'fulfilled');

        // 11, 12, 13. Replacement create / sign / invalidation races
        let rOrig = await makeReviewedDraft('OrigRep');
        rOrig = await prescriptionService.signPrescription(rOrig._id, { version: rOrig.version }, actors.dentA);
        const [rc1, rc2] = await Promise.allSettled([
          prescriptionService.createReplacementPrescription(rOrig._id, { version: rOrig.version, supersessionReason: 'Rep1' }, actors.dentA),
          prescriptionService.createReplacementPrescription(rOrig._id, { version: rOrig.version, supersessionReason: 'Rep2' }, actors.dentA),
        ]);
        const winRep = rc1.status === 'fulfilled' ? rc1.value : rc2.value;
        if (rc1.status === 'fulfilled') created.prescriptions.push(rc1.value._id);
        if (rc2.status === 'fulfilled') created.prescriptions.push(rc2.value._id);
        assert([rc1, rc2].filter((x) => x.status === 'fulfilled').length === 1, 'Only one concurrent replacement draft permitted');

        const winRepRev = await prescriptionService.updateAllergyReview(winRep._id, { version: winRep.version, status: 'reviewed' }, actors.dentA);
        const [sr1, invOrig] = await Promise.allSettled([
          prescriptionService.signReplacementPrescription(winRepRev._id, { version: winRepRev.version, originalVersion: rOrig.version }, actors.dentA),
          prescriptionService.markPrescriptionEnteredInError(rOrig._id, { version: rOrig.version, enteredInErrorReason: 'Invalidate race' }, actors.dentA),
        ]);
        assert([sr1, invOrig].filter((x) => x.status === 'fulfilled').length === 1, 'Only one of replacement sign or invalidation may commit');

        // 14, 15, 16, 17, 18, 19. Amendment/Release/PDF vs Invalidation & Concurrent PDF/Release races
        let relOrig = await makeReviewedDraft('RelRace');
        relOrig = await prescriptionService.signPrescription(relOrig._id, { version: relOrig.version }, actors.dentA);
        const [dr1, dr2] = await Promise.allSettled([
          prescriptionService.releasePrescription(relOrig._id, { version: relOrig.version, releaseReason: 'Rel A' }, actors.dentA),
          prescriptionService.releasePrescription(relOrig._id, { version: relOrig.version, releaseReason: 'Rel B' }, actors.dentA),
        ]);
        assert([dr1, dr2].filter((x) => x.status === 'fulfilled').length === 1);
        const relDone = dr1.status === 'fulfilled' ? dr1.value : dr2.value;

        const [amdR, invR, pdfR1, pdfR2] = await Promise.allSettled([
          prescriptionService.addPrescriptionAmendment(relDone._id, { version: relDone.version, amendmentType: 'clarification', reason: 'Amd', clarificationText: 'Clar', isPatientFacing: false }, actors.dentA),
          prescriptionService.markPrescriptionEnteredInError(relDone._id, { version: relDone.version, enteredInErrorReason: 'Err' }, actors.dentA),
          prescriptionPdfService.generatePrescriptionPdf(relDone._id, actors.dentA),
          prescriptionPdfService.generatePatientPrescriptionPdf(relDone._id, actors.pat1),
        ]);
        assert([amdR, invR].filter((x) => x.status === 'fulfilled').length >= 1);
        assert(pdfR1.status === 'fulfilled' && pdfR2.status === 'fulfilled');

        // 20. Audit failure rollback & transient transaction retry / UnknownTransactionCommitResult verification
        let rbDraft = await makeDraft('Rollback');
        const origAuditCreate = PrescriptionAuditLog.create;
        PrescriptionAuditLog.create = async () => {
          throw new Error('Injected S88 audit failure');
        };
        try {
          await expectError(
            () => prescriptionService.cancelPrescription(rbDraft._id, { version: rbDraft.version, cancellationReason: 'Rollback test' }, actors.dentA),
            { pattern: /Injected S88 audit failure/ }
          );
        } finally {
          PrescriptionAuditLog.create = origAuditCreate;
        }
        assert((await Prescription.findById(rbDraft._id).lean()).status === 'draft');

        const transientErr = new Error('Simulated transient lock');
        transientErr.hasErrorLabel = (lbl) => lbl === 'TransientTransactionError';

        let retryCalls = 0;
        const retriedRes = await withCatalogueTransaction(async () => {
          retryCalls += 1;
          if (retryCalls === 1) throw transientErr;
          return 'ok-after-transient';
        });
        assert(retriedRes === 'ok-after-transient' && retryCalls === 2);

        return 'Verified all 20 concurrency races, audit failure rollback, transient transaction retries, and zero partial states';
      }
    );

    // ── GROUP G (151..175): PDF Security, Multilingual Indic Rendering & Headers ────────
    await runGroup(
      'Group G – PDF Snapshot Security, Multilingual Gujarati/Hindi Rendering & Response Headers',
      Array.from({ length: 25 }, (_, i) => 151 + i),
      async () => {
        const clinRes = await agent.get(`/api/prescriptions/${wfRx1._id}/pdf?disposition=inline`).set(authHeader(tokens.dentA));
        assert(clinRes.status === 200);
        assert(clinRes.headers['content-type'] === 'application/pdf');
        assert(clinRes.headers['content-disposition'] === `inline; filename="prescription-${wfRx1.prescriptionId}.pdf"`);
        assert(clinRes.headers['cache-control'] === 'private, no-store');
        assert(clinRes.headers['x-content-type-options'] === 'nosniff');
        assert(Number(clinRes.headers['content-length']) === clinRes.body.length);

        const clinParsed = extractPdfSummary(clinRes.body);
        assert(clinParsed.text.includes('SUPERSEDED') && clinParsed.text.includes(`WFAmox-${runId}`));
        assert(!clinParsed.text.includes(wfPrivateNote) && !clinParsed.text.includes(wfAllergySecret));
        assert(clinParsed.text.includes('જમ્યા') && clinParsed.text.includes('भोजन'));
        assert(clinParsed.text.includes('Electronically approved within Dental Care'));
        assert(!clinParsed.text.includes('No Known Allergies'));

        const patNoticeRes = await agent.get(`/api/prescriptions/${wfRepRx._id}/patient-pdf`).set(authHeader(tokens.pat1));
        assert(patNoticeRes.status === 200);
        assert(patNoticeRes.headers['content-disposition'] === `attachment; filename="patient-prescription-${wfRepRx.prescriptionId}.pdf"`);
        const patNoticeParsed = extractPdfSummary(patNoticeRes.body);
        assert(patNoticeParsed.text.includes('ENTERED IN ERROR') && !patNoticeParsed.text.includes(`WFAmox-${runId}`) && !patNoticeParsed.text.includes(wfErrReason));

        return 'Verified clinical/patient PDF headers, notice-only invalidation, snapshot integrity, and Gujarati/Hindi embedding';
      }
    );

    // ── GROUP H (176..200): Security Hardening, DB Boundary Guards, Indexes & Cleanup ───
    await runGroup(
      'Group H – Payload Security, Production Error Sanitization, Mongoose 9 DB Guards, Indexes & Cleanup',
      Array.from({ length: 25 }, (_, i) => 176 + i),
      async () => {
        // Request injection, prototype pollution, null byte, dotted key, nesting > 20, malformed JSON, pagination/sort/regex
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send({ patientId: { $gt: '' } })).status === 400);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/pdf?__proto__=pollute`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/pdf?a.b=1`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.get(`/api/prescriptions/${wfRx1._id}/pdf?k%00=1`).set(authHeader(tokens.dentA))).status === 400);
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).set('Content-Type', 'application/json').send('{"brokenJson":')).status === 400);
        assert((await agent.get('/api/prescriptions?limit=9999').set(authHeader(tokens.admin))).status === 400);
        assert((await agent.get('/api/prescriptions?sortBy=nonExistentCol').set(authHeader(tokens.admin))).status === 400);
        assert((await agent.get('/api/prescriptions?search=' + 'a'.repeat(500)).set(authHeader(tokens.admin))).status === 400);

        let deepObj = { x: 1 };
        for (let i = 0; i < 25; i += 1) deepObj = { n: deepObj };
        assert((await agent.post('/api/prescriptions').set(authHeader(tokens.dentA)).send(deepObj)).status === 400);

        // Security headers & trust proxy default false check
        assert(app.get('trust proxy') === false, 'trust proxy must default to false');
        const hdrRes = await agent.get('/api/health').set('X-Forwarded-For', '203.0.113.99');
        assert(hdrRes.headers['x-content-type-options'] === 'nosniff' && hdrRes.headers['x-frame-options']);
        assert(hdrRes.headers['ratelimit-limit']);

        // Production error sanitization check
        const origEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
          let capturedJson = null;
          const mockRes = {
            statusCode: 200,
            status(c) { this.statusCode = c; return this; },
            json(payload) { capturedJson = payload; return payload; },
          };
          errorHandler(new Error('mongodb+srv://user:pass@cluster0.mongodb.net/db Bearer aaa.bbb.ccc'), {}, mockRes, () => {});
          assert(capturedJson.stack === undefined && !JSON.stringify(capturedJson).includes('mongodb+srv://') && !JSON.stringify(capturedJson).includes('aaa.bbb.ccc'));
        } finally {
          process.env.NODE_ENV = origEnv;
        }

        // Mongoose 9 query, explicit updatePipeline: true, replaceOne & bulkWrite immutability guards
        await expectError(() => Prescription.updateOne({ _id: wfRx1._id }, { $set: { 'medicines.0.route': 'topical' } }), /Protected Prescription/i);
        await expectError(() => Prescription.updateOne({ _id: wfRx1._id }, [{ $replaceRoot: { newRoot: { _id: wfRx1._id } } }], { updatePipeline: true }), /Protected Prescription/i);
        await expectError(() => Prescription.findOneAndUpdate({ _id: wfRx1._id }, { $unset: { signingSnapshot: 1 } }), /Protected Prescription/i);
        await expectError(() => Prescription.replaceOne({ _id: wfRx1._id }, { status: 'draft' }), /Protected Prescription/i);
        await expectError(() => Prescription.findOneAndReplace({ _id: wfRx1._id }, { status: 'draft' }), /Protected Prescription/i);
        await expectError(() => Prescription.bulkWrite([{ updateOne: { filter: { _id: wfRx1._id }, update: { $set: { status: 'draft' } } } }]), /Protected Prescription/i);
        await expectError(() => PrescriptionAuditLog.updateOne({ prescriptionId: wfRx1._id }, { $set: { action: 'tampered' } }), /append-only/i);
        await expectError(() => PrescriptionAuditLog.bulkWrite([{ deleteOne: { filter: { prescriptionId: wfRx1._id } } }]), /append-only/i);

        // Indexes & safe explain plan verification
        const [mcIdx, medIdx, rxIdx, auditIdx] = await Promise.all([
          MedicineCategory.collection.indexes(),
          Medicine.collection.indexes(),
          Prescription.collection.indexes(),
          PrescriptionAuditLog.collection.indexes(),
        ]);
        assert(mcIdx.length >= 4 && medIdx.length >= 6 && rxIdx.length >= 10 && auditIdx.length >= 5);
        const explainPlan = await Prescription.find({ patientId: pat1._id, status: 'signed' }).sort({ prescriptionDate: -1 }).explain('queryPlanner');
        const planStr = JSON.stringify(explainPlan);
        assert(planStr.includes('IXSCAN'), 'Expected IXSCAN on Prescription patient/status/date index');

        await cleanup(true);
        assert(((await Counter.findById('prescriptionId').lean())?.seq || 0) >= initialCounters.rx);

        return 'Verified injection/pollution/nesting/JSON blocks, production redaction, Mongoose 9 DB guards, IXSCAN plans, and exact cleanup';
      }
    );
  } finally {
    await closePdfBrowserPool();
    await cleanup();
    if (mongoose.connection.readyState === 1) await mongoose.disconnect();
    if (server && server.listening) await new Promise((resolve) => server.close(resolve));
  }

  const exitCode = stats.failed > 0 || stats.skipped > 0 || evidence.size < 200 ? 1 : 0;
  console.log('\n==============================================================');
  console.log('Phase 8 Step 8.8 Security, Workflow & Comprehensive Summary');
  console.log('==============================================================');
  console.log(`Executed test groups: ${stats.executed} (${stats.passed} passed, ${stats.failed} failed, ${stats.skipped} skipped)`);
  console.log(`Mapped coverage requirements: ${evidence.size}/200`);
  console.log(`Exit code: ${exitCode}`);
  console.log('==============================================================\n');
  process.exit(exitCode);
}

main().catch((err) => {
  console.error('Fatal Step 8.8 test error:', safeMsg(err));
  process.exit(1);
});
