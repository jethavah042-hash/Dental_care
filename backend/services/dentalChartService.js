const mongoose = require('mongoose');
const DentalChart = require('../models/DentalChart');
const DentalChartRevision = require('../models/DentalChartRevision');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const Treatment = require('../models/Treatment');
const Appointment = require('../models/Appointment');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const { isValidFdiNumber, PERMANENT_TEETH, PRIMARY_TEETH } = require('../utils/toothNumbering');

const DENTITION_TYPES = ['permanent', 'primary', 'mixed', 'unknown'];
const PRESENCE_STATUSES = ['unknown', 'present', 'missing', 'unerupted', 'partially_erupted', 'extracted', 'implant'];
const CONDITIONS = ['healthy', 'caries', 'filled', 'fractured', 'sensitive', 'root_canal_treated', 'crowned', 'impacted', 'mobile', 'discolored', 'calculus', 'other'];
const SURFACES = ['M', 'D', 'B', 'L', 'P', 'O', 'I', 'F'];

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function normalizeActor(actor) {
  if (!actor) throw httpError('Authenticated user context is required.', 401);
  const id = actor._id || actor.userId || actor.id;
  if (!mongoose.Types.ObjectId.isValid(id) || !actor.role) {
    throw httpError('Authenticated user context is required.', 401);
  }
  return { _id: id, role: actor.role };
}

function normalizeObjectId(value, fieldName) {
  if (!mongoose.Types.ObjectId.isValid(value)) throw httpError(`${fieldName} must be a valid MongoDB ObjectId.`);
  return new mongoose.Types.ObjectId(String(value));
}

function normalizeVersion(version) {
  if (!Number.isInteger(Number(version)) || Number(version) < 0) {
    throw httpError('A valid non-negative chart version is required.', 400);
  }
  return Number(version);
}

function checkVersion(chart, version) {
  if (normalizeVersion(version) !== chart.version) {
    throw httpError('Dental chart has changed since it was loaded. Refresh and retry.', 409);
  }
}

function normalizeToothNumber(value) {
  if (value === undefined || value === null) throw httpError('toothNumber is required.');
  const normalized = String(value).trim();
  if (!isValidFdiNumber(normalized)) throw httpError(`Invalid FDI tooth identifier: ${normalized}.`);
  return normalized;
}

function normalizeSurface(value) {
  if (typeof value !== 'string') throw httpError('surfaceCode must be a string.');
  const aliases = {
    mesial: 'M', distal: 'D', buccal: 'B', lingual: 'L', palatal: 'P',
    occlusal: 'O', incisal: 'I', facial: 'F',
  };
  const key = value.trim().toLowerCase();
  const normalized = key.length === 1 ? key.toUpperCase() : (aliases[key] || null);
  if (!SURFACES.includes(normalized)) throw httpError(`Invalid dental surface identifier: ${value}.`);
  return normalized;
}

function validateConditions(conditions, fieldName = 'conditions') {
  if (conditions === undefined) return [];
  if (!Array.isArray(conditions)) throw httpError(`${fieldName} must be an array.`);
  const normalized = conditions.map((condition) => {
    if (typeof condition !== 'string') throw httpError(`${fieldName} contains an invalid condition.`);
    return condition.trim().toLowerCase();
  });
  if (normalized.some((condition) => !CONDITIONS.includes(condition))) {
    throw httpError(`${fieldName} contains an unsupported clinical condition.`);
  }
  if (new Set(normalized).size !== normalized.length) throw httpError(`${fieldName} contains duplicate conditions.`);
  if (normalized.includes('healthy') && normalized.some((condition) => ['caries','fractured','sensitive','impacted','mobile','discolored','calculus','root_canal_treated','crowned'].includes(condition))) {
    throw httpError('Healthy cannot be combined with active disease or pathological findings.');
  }
  return normalized;
}

function validateDentitionCompatibility(dentitionType, toothNumber) {
  if (dentitionType === 'permanent' && !PERMANENT_TEETH.includes(toothNumber)) {
    throw httpError(`Tooth ${toothNumber} is incompatible with permanent dentition.`);
  }
  if (dentitionType === 'primary' && !PRIMARY_TEETH.includes(toothNumber)) {
    throw httpError(`Tooth ${toothNumber} is incompatible with primary dentition.`);
  }
  if (dentitionType === 'mixed') return;
  if (!DENTITION_TYPES.includes(dentitionType)) throw httpError('Invalid dentitionType.');
}

function validateSurfaceCompatibility(toothNumber, surfaceCode) {
  const permanent = PERMANENT_TEETH.includes(toothNumber);
  const primary = PRIMARY_TEETH.includes(toothNumber);
  const posteriorPermanent = permanent && ['16','17','18','26','27','28','36','37','38','46','47','48','14','15','24','25','34','35','44','45'].includes(toothNumber);
  const anterior = (permanent && !posteriorPermanent) || (primary && ['51','52','53','61','62','63','71','72','73','81','82','83'].includes(toothNumber));
  if (surfaceCode === 'I' && !anterior) {
    throw httpError(`Incisal surface is incompatible with tooth ${toothNumber}.`);
  }
  if (surfaceCode === 'O' && !posteriorPermanent) {
    throw httpError(`Occlusal surface is incompatible with tooth ${toothNumber}.`);
  }
  if (!permanent && !primary) throw httpError('Tooth number is incompatible with supported dentition.');
}

function validateObservations(value, fieldName) {
  if (value === undefined) return;
  if (typeof value !== 'string') throw httpError(`${fieldName} must be a string.`);
  if (value.length > 10000) throw httpError(`${fieldName} cannot exceed 10000 characters.`);
}

function validateReleaseReason(reason) {
  if (typeof reason !== 'string' || !reason.trim()) throw httpError('A release reason is required.');
  if (reason.trim().length > 500) throw httpError('releaseReason cannot exceed 500 characters.');
  return reason.trim();
}

function normalizePresence(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !PRESENCE_STATUSES.includes(value.trim().toLowerCase())) {
    throw httpError('Invalid tooth presence status.');
  }
  return value.trim().toLowerCase();
}

function validateContradictoryPresence(presence, conditions) {
  if (!presence || !conditions) return;
  if (['missing','extracted'].includes(presence) && conditions.some((condition) => ['healthy','caries','filled','fractured','sensitive','root_canal_treated','crowned','discolored'].includes(condition))) {
    throw httpError('Missing or extracted teeth cannot have active tooth findings.');
  }
  if (presence === 'implant' && conditions.includes('caries')) {
    throw httpError('An implant cannot have caries.');
  }
}

function plain(value) {
  if (value && typeof value.toObject === 'function') return value.toObject({ depopulate: true });
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

async function resolvePatient(actor, session) {
  let query = Patient.findOne({ userId: actor._id, isActive: true });
  if (session) query = query.session(session);
  const patient = await query;
  if (!patient) throw httpError('Active patient profile not found for this account.', 404);
  return patient;
}

async function resolveDentist(actor, session) {
  let query = Dentist.findOne({ userId: actor._id, isActive: true });
  if (session) query = query.session(session);
  const dentist = await query;
  if (!dentist) throw httpError('Active dentist profile not found for this account.', 403);
  return dentist;
}

async function hasActiveClinicalRelationship(patientId, dentistId, session) {
  const treatmentFilter = {
    patientId,
    dentistId,
    status: { $in: ['draft', 'planned', 'in_progress', 'on_hold'] },
  };
  let treatmentQuery = Treatment.findOne(treatmentFilter).select('_id');
  if (session) treatmentQuery = treatmentQuery.session(session);
  if (await treatmentQuery) return true;

  const appointmentFilter = {
    patientId,
    dentistId,
    status: { $in: ['checked_in', 'in_progress'] },
  };
  let appointmentQuery = Appointment.findOne(appointmentFilter).select('_id');
  if (session) appointmentQuery = appointmentQuery.session(session);
  return Boolean(await appointmentQuery);
}

async function requireDentistCare(patientId, actor, session) {
  const dentist = await resolveDentist(actor, session);
  if (!await hasActiveClinicalRelationship(patientId, dentist._id, session)) {
    throw httpError('Access denied: no active clinical care relationship.', 403);
  }
  return dentist;
}

function allowlistChartUpdate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError('Update payload must be an object.');
  const allowed = ['dentitionType', 'teeth', 'generalFindings', 'clinicalObservations', 'privateClinicalNotes', 'changeReason'];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key) && key !== 'version') throw httpError(`Field '${key}' cannot be changed here.`);
  }
  return input;
}

function validateTeeth(dentitionType, teeth, requireExaminedFields = false) {
  if (!Array.isArray(teeth)) throw httpError('teeth must be an array.');
  const seen = new Set();
  const normalized = [];
  for (const input of teeth) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError('Each tooth must be an object.');
    const toothNumber = normalizeToothNumber(input.toothNumber);
    if (seen.has(toothNumber)) throw httpError(`Duplicate tooth record: ${toothNumber}.`);
    seen.add(toothNumber);
    validateDentitionCompatibility(dentitionType, toothNumber);
    const presenceStatus = normalizePresence(input.presenceStatus) || 'unknown';
    const conditions = validateConditions(input.conditions);
    validateContradictoryPresence(presenceStatus, conditions);
    validateObservations(input.observations, 'tooth observations');
    validateObservations(input.clinicalObservations, 'tooth clinical observations');
    const surfaces = [];
    const surfaceSeen = new Set();
    for (const surface of (input.surfaces || [])) {
      if (!surface || typeof surface !== 'object') throw httpError('Each surface must be an object.');
      const surfaceCode = normalizeSurface(surface.surfaceCode);
      if (surfaceSeen.has(surfaceCode)) throw httpError(`Duplicate surface record ${surfaceCode} on tooth ${toothNumber}.`);
      surfaceSeen.add(surfaceCode);
      validateSurfaceCompatibility(toothNumber, surfaceCode);
      const surfaceConditions = validateConditions(surface.conditions, 'surface conditions');
      validateObservations(surface.observations, 'surface observations');
      validateContradictoryPresence(presenceStatus, surfaceConditions);
      surfaces.push({
        surfaceCode,
        conditions: surfaceConditions,
        observations: surface.observations,
        examinedBy: input.examinedBy || undefined,
        examinedAt: surface.examinedAt ? new Date(surface.examinedAt) : undefined,
      });
    }
    normalized.push({
      toothNumber,
      presenceStatus,
      conditions,
      surfaces,
      observations: input.observations,
      clinicalObservations: input.clinicalObservations,
      examinedBy: input.examinedBy,
      examinedAt: input.examinedAt ? new Date(input.examinedAt) : undefined,
      relatedTreatmentIds: requireExaminedFields ? (Array.isArray(input.relatedTreatmentIds) ? input.relatedTreatmentIds : []) : undefined,
    });
  }
  return normalized;
}

function patientChartSnapshot(chart) {
  return {
    chartId: chart.chartId,
    dentitionType: chart.dentitionType,
    teeth: (chart.teeth || []).map((tooth) => ({
      toothNumber: tooth.toothNumber,
      presenceStatus: tooth.presenceStatus,
      conditions: [...(tooth.conditions || [])],
      surfaces: (tooth.surfaces || []).map((surface) => ({
        surfaceCode: surface.surfaceCode,
        conditions: [...(surface.conditions || [])],
        observations: surface.observations,
      })),
      observations: tooth.observations,
      clinicalObservations: tooth.clinicalObservations,
      examinedAt: tooth.examinedAt,
    })),
    generalFindings: chart.generalFindings,
    clinicalObservations: chart.clinicalObservations,
    lastExaminedAt: chart.lastExaminedAt,
  };
}

function patientChartResponse(chart) {
  const plainChart = plain(chart);
  const released = (plainChart.patientReleaseSnapshots || []);
  if (!released.length) return { released: false, chart: null };
  const latest = released[released.length - 1];
  return { released: true, chart: latest.snapshot };
}

function administrativeChartResponse(chart) {
  return {
    _id: chart._id,
    chartId: chart.chartId,
    patientId: chart.patientId,
    dentitionType: chart.dentitionType,
    version: chart.version,
    releasedToPatientAt: chart.releasedToPatientAt,
    createdAt: chart.createdAt,
    updatedAt: chart.updatedAt,
  };
}

async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    }, {
      readPreference: 'primary',
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
    });
    return result;
  } catch (error) {
    if (error.name === 'VersionError') throw httpError('Dental chart was modified by another request. Refresh and retry.', 409);
    if (error.code === 11000) {
      if (error.keyPattern?.patientId) throw httpError('A dental chart already exists for this patient.', 409);
      throw httpError('A duplicate dental chart record conflicts with a unique constraint.', 409);
    }
    if (error.code === 112 || error.hasErrorLabel?.('TransientTransactionError')) {
      throw httpError('The dental chart changed concurrently. Please retry.', 409);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

async function createRevision(session, chart, input) {
  await DentalChartRevision.create([{
    patientId: chart.patientId,
    dentalChartId: chart._id,
    previousVersion: input.previousVersion,
    newVersion: input.newVersion,
    changeType: input.changeType,
    changedToothNumbers: input.changedToothNumbers || [],
    previousValues: input.previousValues ?? null,
    updatedValues: input.updatedValues ?? null,
    newValues: input.newValues ?? input.updatedValues ?? null,
    changeReason: input.changeReason,
    changedBy: input.changedBy,
  }], { session });
}

async function createChartAudit(session, chart, actor, action, previousValues, newValues, reason) {
  await TreatmentAuditLog.create([{
    dentalChartId: chart._id,
    patientId: chart.patientId,
    entityType: 'Chart',
    entityId: chart._id,
    action,
    changedFields: [],
    previousValues: previousValues ?? null,
    newValues: newValues ?? null,
    reason,
    performedBy: actor._id,
  }], { session });
}

const dentalChartService = {
  async createDentalChart(input, actorContext) {
    const actor = normalizeActor(actorContext);
    if (actor.role !== 'dentist') throw httpError('Only an authenticated dentist can create dental charts.', 403);
    if (!input || typeof input !== 'object') throw httpError('Chart payload is required.');
    const allowed = ['patientId', 'dentitionType', 'teeth', 'generalFindings', 'clinicalObservations', 'privateClinicalNotes', 'changeReason'];
    for (const key of Object.keys(input)) if (!allowed.includes(key)) throw httpError(`Field '${key}' cannot be created here.`);
    const patientId = normalizeObjectId(input.patientId, 'patientId');
    const dentitionType = input.dentitionType || 'unknown';
    if (!DENTITION_TYPES.includes(dentitionType)) throw httpError('Invalid dentitionType.');
    validateObservations(input.generalFindings, 'generalFindings');
    validateObservations(input.clinicalObservations, 'clinicalObservations');
    validateObservations(input.privateClinicalNotes, 'privateClinicalNotes');
    const teeth = validateTeeth(dentitionType, input.teeth || []);

    return withTransaction(async (session) => {
      const patient = await Patient.findById(patientId).session(session);
      if (!patient) throw httpError('Patient not found.', 404);
      if (!patient.isActive) throw httpError('Patient is inactive.', 400);
      const dentist = await requireDentistCare(patientId, actor, session);
      if (await DentalChart.findOne({ patientId }).session(session)) {
        throw httpError('A dental chart already exists for this patient.', 409);
      }
      const chart = new DentalChart({
        patientId,
        dentitionType,
        teeth,
        generalFindings: input.generalFindings,
        clinicalObservations: input.clinicalObservations,
        privateClinicalNotes: input.privateClinicalNotes,
        lastExaminedBy: dentist._id,
        lastExaminedAt: teeth.length ? new Date() : undefined,
        createdBy: actor._id,
        updatedBy: actor._id,
        version: 0,
      });
      chart.$session(session);
      await chart.save({ session });
      await createRevision(session, chart, {
        previousVersion: 0,
        newVersion: 0,
        changeType: 'create',
        changedToothNumbers: teeth.map((tooth) => tooth.toothNumber),
        previousValues: null,
        updatedValues: patientChartSnapshot(chart),
        newValues: patientChartSnapshot(chart),
        changeReason: input.changeReason || 'Initial dental chart created',
        changedBy: actor._id,
      });
      await createChartAudit(session, chart, actor, 'chart_created', null, patientChartSnapshot(chart), input.changeReason);
      return chart;
    });
  },

  async getMyDentalChart(actorContext) {
    const actor = normalizeActor(actorContext);
    if (actor.role !== 'patient') throw httpError('Only a patient can use this patient-facing chart operation.', 403);
    const patient = await resolvePatient(actor);
    const chart = await DentalChart.findOne({ patientId: patient._id }).select('-privateClinicalNotes');
    if (!chart) return { released: false, chart: null };
    return patientChartResponse(chart);
  },

  async getDentalChartByPatient(patientId, actorContext) {
    const actor = normalizeActor(actorContext);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    if (actor.role === 'patient') {
      const patient = await resolvePatient(actor);
      if (String(patient._id) !== String(normalizedPatientId)) throw httpError('Access denied.', 403);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).select('-privateClinicalNotes');
      return chart ? patientChartResponse(chart) : { released: false, chart: null };
    }
    if (actor.role === 'dentist') {
      await requireDentistCare(normalizedPatientId, actor);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).select('-privateClinicalNotes');
      if (!chart) throw httpError('Dental chart not found.', 404);
      return chart;
    }
    if (actor.role === 'admin' || actor.role === 'receptionist') {
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId });
      if (!chart) throw httpError('Dental chart not found.', 404);
      return administrativeChartResponse(chart);
    }
    throw httpError('Access denied.', 403);
  },

  async updateDentalChart(patientId, updates, actorContext) {
    const actor = normalizeActor(actorContext);
    if (!['dentist'].includes(actor.role)) throw httpError('Only the responsible dentist can modify clinical dental charts.', 403);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    const data = allowlistChartUpdate(updates);
    const version = normalizeVersion(data.version);
    const reason = typeof data.changeReason === 'string' && data.changeReason.trim()
      ? data.changeReason.trim()
      : null;
    if (data.changeReason !== undefined && !reason) throw httpError('A clinical change reason is required.');
    validateObservations(data.generalFindings, 'generalFindings');
    validateObservations(data.clinicalObservations, 'clinicalObservations');
    validateObservations(data.privateClinicalNotes, 'privateClinicalNotes');
    return withTransaction(async (session) => {
      await requireDentistCare(normalizedPatientId, actor, session);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).session(session);
      if (!chart) throw httpError('Dental chart not found.', 404);
      checkVersion(chart, version);
      const previous = plain(chart);
      if (data.dentitionType !== undefined) {
        if (!DENTITION_TYPES.includes(data.dentitionType)) throw httpError('Invalid dentitionType.');
        chart.dentitionType = data.dentitionType;
      }
      if (data.teeth !== undefined) chart.teeth = validateTeeth(chart.dentitionType, data.teeth);
      if (data.generalFindings !== undefined) chart.generalFindings = data.generalFindings;
      if (data.clinicalObservations !== undefined) chart.clinicalObservations = data.clinicalObservations;
      if (data.privateClinicalNotes !== undefined) chart.privateClinicalNotes = data.privateClinicalNotes;
      chart.version += 1;
      chart.updatedBy = actor._id;
      chart.lastExaminedBy = (await resolveDentist(actor, session))._id;
      chart.lastExaminedAt = new Date();
      await chart.save({ session });
      await createRevision(session, chart, {
        previousVersion: version,
        newVersion: chart.version,
        changeType: 'chart_update',
        changedToothNumbers: Array.isArray(data.teeth) ? data.teeth.map((tooth) => normalizeToothNumber(tooth.toothNumber)) : [],
        previousValues: previous,
        updatedValues: plain(chart),
        newValues: plain(chart),
        changeReason: reason || 'Dental chart update',
        changedBy: actor._id,
      });
      await createChartAudit(session, chart, actor, 'chart_updated', previous, plain(chart), reason);
      return chart;
    });
  },

  async getToothDetails(patientId, toothNumber, actorContext) {
    const actor = normalizeActor(actorContext);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    const normalizedTooth = normalizeToothNumber(toothNumber);
    if (actor.role === 'patient') {
      const patient = await resolvePatient(actor);
      if (String(patient._id) !== String(normalizedPatientId)) throw httpError('Access denied.', 403);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).select('-privateClinicalNotes');
      if (!chart) throw httpError('Dental chart not found.', 404);
      const release = patientChartResponse(chart);
      if (!release.released) throw httpError('Dental chart has not been released to the patient.', 404);
      const tooth = release.chart.teeth.find((item) => item.toothNumber === normalizedTooth);
      if (!tooth) throw httpError('Tooth record not found in released chart.', 404);
      return tooth;
    }
    if (actor.role === 'dentist') await requireDentistCare(normalizedPatientId, actor);
    else if (!['admin', 'receptionist'].includes(actor.role)) throw httpError('Access denied.', 403);
    const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).select('-privateClinicalNotes');
    if (!chart) throw httpError('Dental chart not found.', 404);
    const tooth = chart.teeth.find((item) => item.toothNumber === normalizedTooth);
    if (!tooth) throw httpError('Tooth record not found.', 404);
    if (actor.role === 'admin' || actor.role === 'receptionist') {
      return { toothNumber: tooth.toothNumber, presenceStatus: tooth.presenceStatus };
    }
    return tooth;
  },

  async updateTooth(patientId, toothNumber, toothUpdate, version, actorContext) {
    const actor = normalizeActor(actorContext);
    if (actor.role !== 'dentist') throw httpError('Only the responsible dentist can modify tooth findings.', 403);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    const normalizedTooth = normalizeToothNumber(toothNumber);
    if (!toothUpdate || typeof toothUpdate !== 'object') throw httpError('Tooth update payload is required.');
    const allowed = ['presenceStatus', 'conditions', 'observations', 'clinicalObservations', 'changeReason'];
    for (const key of Object.keys(toothUpdate)) if (!allowed.includes(key)) throw httpError(`Field '${key}' cannot be changed here.`);
    const checkedVersion = normalizeVersion(version);
    return withTransaction(async (session) => {
      await requireDentistCare(normalizedPatientId, actor, session);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).session(session);
      if (!chart) throw httpError('Dental chart not found.', 404);
      checkVersion(chart, checkedVersion);
      const tooth = chart.teeth.find((item) => item.toothNumber === normalizedTooth);
      if (!tooth) throw httpError('Tooth record not found. Add the tooth through chart update first.', 404);
      const previous = plain(tooth);
      const presence = toothUpdate.presenceStatus === undefined ? tooth.presenceStatus : normalizePresence(toothUpdate.presenceStatus);
      const conditions = toothUpdate.conditions === undefined ? tooth.conditions : validateConditions(toothUpdate.conditions);
      validateContradictoryPresence(presence, conditions);
      validateObservations(toothUpdate.observations, 'tooth observations');
      validateObservations(toothUpdate.clinicalObservations, 'tooth clinical observations');
      if (toothUpdate.presenceStatus !== undefined) tooth.presenceStatus = presence;
      if (toothUpdate.conditions !== undefined) tooth.conditions = conditions;
      if (toothUpdate.observations !== undefined) tooth.observations = toothUpdate.observations;
      if (toothUpdate.clinicalObservations !== undefined) tooth.clinicalObservations = toothUpdate.clinicalObservations;
      const dentist = await resolveDentist(actor, session);
      tooth.examinedBy = dentist._id;
      tooth.examinedAt = new Date();
      chart.version += 1;
      chart.updatedBy = actor._id;
      chart.lastExaminedBy = dentist._id;
      chart.lastExaminedAt = new Date();
      await chart.save({ session });
      await createRevision(session, chart, {
        previousVersion: checkedVersion,
        newVersion: chart.version,
        changeType: 'tooth_update',
        changedToothNumbers: [normalizedTooth],
        previousValues: previous,
        updatedValues: plain(tooth),
        newValues: plain(tooth),
        changeReason: toothUpdate.changeReason || 'Tooth finding update',
        changedBy: actor._id,
      });
      await createChartAudit(session, chart, actor, 'tooth_updated', previous, plain(tooth), toothUpdate.changeReason);
      return chart;
    });
  },

  async updateToothSurface(patientId, toothNumber, surfaceCode, surfaceUpdate, version, actorContext) {
    const actor = normalizeActor(actorContext);
    if (actor.role !== 'dentist') throw httpError('Only the responsible dentist can modify surface findings.', 403);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    const normalizedTooth = normalizeToothNumber(toothNumber);
    const normalizedSurface = normalizeSurface(surfaceCode);
    validateSurfaceCompatibility(normalizedTooth, normalizedSurface);
    if (!surfaceUpdate || typeof surfaceUpdate !== 'object') throw httpError('Surface update payload is required.');
    const allowed = ['conditions', 'observations', 'changeReason'];
    for (const key of Object.keys(surfaceUpdate)) if (!allowed.includes(key)) throw httpError(`Field '${key}' cannot be changed here.`);
    const checkedVersion = normalizeVersion(version);
    return withTransaction(async (session) => {
      await requireDentistCare(normalizedPatientId, actor, session);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).session(session);
      if (!chart) throw httpError('Dental chart not found.', 404);
      checkVersion(chart, checkedVersion);
      const tooth = chart.teeth.find((item) => item.toothNumber === normalizedTooth);
      if (!tooth) throw httpError('Tooth record not found.', 404);
      const dentist = await resolveDentist(actor, session);
      const previous = plain(tooth);
      const existingIndex = tooth.surfaces.findIndex((surface) => surface.surfaceCode === normalizedSurface);
      const conditions = surfaceUpdate.conditions === undefined
        ? (existingIndex >= 0 ? tooth.surfaces[existingIndex].conditions : [])
        : validateConditions(surfaceUpdate.conditions, 'surface conditions');
      validateObservations(surfaceUpdate.observations, 'surface observations');
      validateContradictoryPresence(tooth.presenceStatus, conditions);
      if (existingIndex >= 0) {
        if (surfaceUpdate.conditions !== undefined) tooth.surfaces[existingIndex].conditions = conditions;
        if (surfaceUpdate.observations !== undefined) tooth.surfaces[existingIndex].observations = surfaceUpdate.observations;
        tooth.surfaces[existingIndex].examinedBy = dentist._id;
        tooth.surfaces[existingIndex].examinedAt = new Date();
      } else {
        tooth.surfaces.push({
          surfaceCode: normalizedSurface,
          conditions,
          observations: surfaceUpdate.observations,
          examinedBy: dentist._id,
          examinedAt: new Date(),
        });
      }
      chart.version += 1;
      chart.updatedBy = actor._id;
      chart.lastExaminedBy = dentist._id;
      chart.lastExaminedAt = new Date();
      await chart.save({ session });
      await createRevision(session, chart, {
        previousVersion: checkedVersion,
        newVersion: chart.version,
        changeType: 'surface_update',
        changedToothNumbers: [normalizedTooth],
        previousValues: previous,
        updatedValues: plain(tooth),
        newValues: plain(tooth),
        changeReason: surfaceUpdate.changeReason || 'Tooth surface update',
        changedBy: actor._id,
      });
      await createChartAudit(session, chart, actor, 'tooth_surface_updated', previous, plain(tooth), surfaceUpdate.changeReason);
      return chart;
    });
  },

  async getDentalChartHistory(patientId, actorContext, options = {}) {
    const actor = normalizeActor(actorContext);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    if (actor.role === 'patient') throw httpError('Patients cannot access internal dental chart revision history.', 403);
    if (actor.role === 'dentist') await requireDentistCare(normalizedPatientId, actor);
    else if (!['admin', 'receptionist'].includes(actor.role)) throw httpError('Access denied.', 403);
    const page = Math.max(1, parseInt(options.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(options.limit, 10) || 20));
    const sortOrder = options.sortOrder === 'asc' ? 1 : -1;
    if (actor.role === 'admin' || actor.role === 'receptionist') {
      return {
        revisions: [],
        pagination: { page, limit, total: 0 },
        restricted: true,
      };
    }
    const filter = { patientId: normalizedPatientId };
    const [revisions, total] = await Promise.all([
      DentalChartRevision.find(filter)
        .sort({ newVersion: sortOrder, changedAt: sortOrder })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      DentalChartRevision.countDocuments(filter),
    ]);
    return {
      revisions,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  },

  async releaseDentalChart(patientId, input, actorContext) {
    const actor = normalizeActor(actorContext);
    if (actor.role !== 'dentist') throw httpError('Only the responsible dentist can release clinical chart information.', 403);
    const normalizedPatientId = normalizeObjectId(patientId, 'patientId');
    if (!input || typeof input !== 'object') throw httpError('Release payload is required.');
    for (const key of Object.keys(input)) if (!['releaseReason', 'version'].includes(key)) throw httpError(`Field '${key}' cannot be changed here.`);
    const reason = validateReleaseReason(input.releaseReason);
    const version = normalizeVersion(input.version);
    return withTransaction(async (session) => {
      await requireDentistCare(normalizedPatientId, actor, session);
      const chart = await DentalChart.findOne({ patientId: normalizedPatientId }).session(session);
      if (!chart) throw httpError('Dental chart not found.', 404);
      checkVersion(chart, version);
      const previous = plain(chart);
      const snapshot = patientChartSnapshot(chart);
      const releasedAt = new Date();
      chart.patientReleaseSnapshots.push({
        releasedAt,
        releasedBy: actor._id,
        releaseReason: reason,
        version: chart.version + 1,
        snapshot,
      });
      chart.releasedToPatientAt = releasedAt;
      chart.updatedBy = actor._id;
      chart.version += 1;
      await chart.save({ session });
      await createRevision(session, chart, {
        previousVersion: version,
        newVersion: chart.version,
        changeType: 'release',
        changedToothNumbers: [],
        previousValues: previous,
        updatedValues: { releasedAt, releaseReason: reason, snapshot },
        newValues: { releasedAt, releaseReason: reason, snapshot },
        changeReason: reason,
        changedBy: actor._id,
      });
      await createChartAudit(session, chart, actor, 'chart_released', previous, { releasedAt, releaseReason: reason, snapshotFields: Object.keys(snapshot) }, reason);
      return chart;
    });
  },
};

module.exports = dentalChartService;
