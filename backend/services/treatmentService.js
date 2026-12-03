const mongoose = require('mongoose');
const Treatment = require('../models/Treatment');
const TreatmentAuditLog = require('../models/TreatmentAuditLog');
const Appointment = require('../models/Appointment');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const DentalService = require('../models/DentalService');
const ServiceCategory = require('../models/ServiceCategory');
const appointmentService = require('./appointmentService');
const { canTransition, canTransitionProcedure } = require('../utils/treatmentStatusTransitions');
const { isValidFdiNumber } = require('../utils/toothNumbering');

const TREATMENT_STATUSES = [
  'draft', 'planned', 'in_progress', 'on_hold', 'completed', 'cancelled', 'discontinued',
];
const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'discontinued']);
const SORT_FIELDS = ['createdAt', 'updatedAt', 'treatmentId', 'status', 'priority', 'plannedStartDate'];

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function assertObjectId(value, fieldName) {
  if (!mongoose.Types.ObjectId.isValid(value)) {
    throw httpError(`${fieldName} must be a valid MongoDB ObjectId.`);
  }
}

function assertActor(user) {
  if (!user || !mongoose.Types.ObjectId.isValid(user._id) || !user.role) {
    throw httpError('Authenticated user context is required.', 401);
  }
}

function pickAllowed(input, allowedFields, label, controlFields = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(`${label} must be an object.`);
  }
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (controlFields.includes(key)) continue;
    if (!allowedFields.includes(key)) throw httpError(`Field '${key}' cannot be changed here.`);
    result[key] = value;
  }
  return result;
}

function validateTeeth(teeth, fieldName) {
  if (teeth === undefined) return;
  if (!Array.isArray(teeth) || teeth.some((tooth) => !isValidFdiNumber(tooth))) {
    throw httpError(`${fieldName} must contain valid FDI tooth identifiers.`);
  }
  if (new Set(teeth.map(String)).size !== teeth.length) {
    throw httpError(`${fieldName} cannot contain duplicate tooth identifiers.`);
  }
}

function checkExpectedVersion(treatment, version) {
  if (version === undefined || version === null || !Number.isInteger(Number(version))) {
    throw httpError('A valid treatment version is required for this change.');
  }
  if (Number(version) !== treatment.version) {
    throw httpError('Treatment has changed since it was loaded. Refresh and retry.', 409);
  }
}

function assertEditable(treatment) {
  if (TERMINAL_STATUSES.has(treatment.status)) {
    throw httpError(`A ${treatment.status} treatment cannot be overwritten.`, 409);
  }
}

function toPlain(value) {
  if (value && typeof value.toObject === 'function') {
    return value.toObject({ depopulate: true, flattenMaps: true });
  }
  return value == null ? value : JSON.parse(JSON.stringify(value));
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
    if (error.name === 'VersionError') {
      throw httpError('Treatment was modified by another request. Refresh and retry.', 409);
    }
    if (error.code === 11000) {
      if (error.keyPattern && error.keyPattern.appointmentId) {
        throw httpError('A treatment already exists for this initial appointment.', 409);
      }
      throw httpError('A duplicate record conflicts with a unique database constraint.', 409);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

async function resolveDentist(user, session) {
  if (user.role !== 'dentist') throw httpError('Only an authenticated dentist can perform this clinical action.', 403);
  let query = Dentist.findOne({ userId: user._id, isActive: true });
  if (session) query = query.session(session);
  const dentist = await query;
  if (!dentist) throw httpError('Active dentist profile not found for this account.', 403);
  return dentist;
}

async function resolvePatient(user, session) {
  if (user.role !== 'patient') throw httpError('Patient account required.', 403);
  let query = Patient.findOne({ userId: user._id, isActive: true });
  if (session) query = query.session(session);
  const patient = await query;
  if (!patient) throw httpError('Active patient profile not found for this account.', 403);
  return patient;
}

async function requireTreatmentDentist(treatment, user, session) {
  const dentist = await resolveDentist(user, session);
  if (String(dentist._id) !== String(treatment.dentistId)) {
    throw httpError('Access denied: treatment is not part of your current clinical care.', 403);
  }
  return dentist;
}

async function requireClinicalWriter(treatment, user, session) {
  assertActor(user);
  const dentist = await requireTreatmentDentist(treatment, user, session);
  assertEditable(treatment);
}

async function audit(session, treatment, user, action, options = {}) {
  const entry = {
    treatmentId: treatment._id,
    patientId: treatment.patientId,
    entityType: options.entityType || 'Treatment',
    entityId: options.entityId || treatment._id,
    action,
    changedFields: options.changedFields || [],
    previousValues: options.previousValues ?? null,
    newValues: options.newValues ?? null,
    reason: options.reason || undefined,
    performedBy: user._id,
    performedAt: new Date(),
  };
  await TreatmentAuditLog.create([entry], { session });
}

async function loadTreatment(identifier, session) {
  let query;
  if (mongoose.Types.ObjectId.isValid(identifier)) query = Treatment.findById(identifier);
  else query = Treatment.findOne({ treatmentId: identifier });
  if (session) query = query.session(session);
  const treatment = await query;
  if (!treatment) throw httpError('Treatment not found.', 404);
  return treatment;
}

function calculateTotals(treatment) {
  const procedures = treatment.treatmentPlan || [];
  const billable = procedures.filter((procedure) => procedure.status !== 'cancelled');
  treatment.estimatedCost = billable.reduce(
    (total, procedure) => total + (Number(procedure.estimatedCost) || 0),
    0
  );
  const required = billable.filter((procedure) => procedure.isRequired !== false);
  const completed = required.filter((procedure) => procedure.status === 'completed').length;
  treatment.progressPercentage = required.length
    ? Math.max(0, Math.min(100, Math.round((completed / required.length) * 100)))
    : 0;
}

function validatePlanInput(plan) {
  if (plan === undefined) return [];
  if (!Array.isArray(plan)) throw httpError('treatmentPlan must be an array.');
  return plan;
}

async function createProcedureData(input, treatment, session) {
  const allowedFields = [
    'procedureName', 'dentalServiceId', 'toothNumbers', 'description',
    'sequenceOrder', 'estimatedCost', 'estimatedDurationMinutes', 'priority',
    'isRequired', 'status', 'plannedDate',
  ];
  const data = pickAllowed(input, allowedFields, 'Procedure', ['version']);
  if (typeof data.procedureName !== 'string' || !data.procedureName.trim()) {
    throw httpError('procedureName is required.');
  }
  validateTeeth(data.toothNumbers, 'toothNumbers');
  if (data.isRequired !== undefined && typeof data.isRequired !== 'boolean') {
    throw httpError('isRequired must be a boolean.');
  }
  if (data.status !== undefined && data.status !== 'planned') {
    throw httpError('New procedures must start in planned status.');
  }
  if (data.estimatedCost !== undefined && (!Number.isFinite(Number(data.estimatedCost)) || Number(data.estimatedCost) < 0)) {
    throw httpError('estimatedCost must be a non-negative number.');
  }
  if (data.estimatedDurationMinutes !== undefined &&
      (!Number.isFinite(Number(data.estimatedDurationMinutes)) || Number(data.estimatedDurationMinutes) < 0)) {
    throw httpError('estimatedDurationMinutes must be a non-negative number.');
  }

  let serviceSnapshot;
  if (data.dentalServiceId) {
    assertObjectId(data.dentalServiceId, 'dentalServiceId');
    const service = await DentalService.findById(data.dentalServiceId).session(session);
    if (!service || !service.isActive) throw httpError('Active dental service not found.', 404);
    const category = await ServiceCategory.findById(service.categoryId).session(session);
    if (!category || !category.isActive) throw httpError('Dental service category is inactive.', 400);
    if (!service.assignedDentists.some((id) => String(id) === String(treatment.dentistId))) {
      throw httpError('Treatment dentist is not assigned to this dental service.', 400);
    }
    serviceSnapshot = {
      serviceId: service.serviceId,
      serviceName: service.serviceName,
      categoryName: category.categoryName,
      price: service.price,
      currency: service.currency,
      estimatedDurationMinutes: service.durationMinutes,
      capturedAt: new Date(),
    };
    if (data.estimatedCost === undefined) data.estimatedCost = service.price;
    if (data.estimatedDurationMinutes === undefined) data.estimatedDurationMinutes = service.durationMinutes;
  }

  return {
    ...data,
    procedureName: data.procedureName.trim(),
    sequenceOrder: data.sequenceOrder || ((treatment.treatmentPlan || []).length + 1),
    isRequired: data.isRequired === undefined ? true : data.isRequired,
    status: 'planned',
    serviceSnapshot,
  };
}

async function validateServiceForInitialTreatment(serviceId, appointment, dentistId, session) {
  if (!serviceId) return { dentalServiceId: undefined, serviceSnapshot: undefined };
  assertObjectId(serviceId, 'dentalServiceId');
  const service = await DentalService.findById(serviceId).session(session);
  if (!service) throw httpError('Dental service not found.', 404);

  const appointmentHasService = appointment.dentalServiceId &&
    String(appointment.dentalServiceId) === String(service._id);
  if (appointment.dentalServiceId && !appointmentHasService) {
    throw httpError('Dental service does not match the initial appointment.', 400);
  }

  const category = await ServiceCategory.findById(service.categoryId).session(session);
  if (appointmentHasService && appointment.serviceSnapshot?.serviceName) {
    return {
      dentalServiceId: service._id,
      serviceSnapshot: {
        serviceId: service.serviceId,
        serviceName: appointment.serviceSnapshot.serviceName,
        categoryName: category?.categoryName,
        price: appointment.serviceSnapshot.price,
        currency: appointment.serviceSnapshot.currency || service.currency,
        estimatedDurationMinutes: appointment.serviceSnapshot.durationMinutes,
        capturedAt: appointment.createdAt,
      },
    };
  }

  if (!service.isActive) throw httpError('Dental service is inactive.', 400);
  if (!category || !category.isActive) throw httpError('Dental service category is inactive.', 400);
  if (!service.assignedDentists.some((id) => String(id) === String(dentistId))) {
    throw httpError('Dentist is not assigned to this dental service.', 400);
  }
  return {
    dentalServiceId: service._id,
    serviceSnapshot: {
      serviceId: service.serviceId,
      serviceName: service.serviceName,
      categoryName: category.categoryName,
      price: service.price,
      currency: service.currency,
      estimatedDurationMinutes: service.durationMinutes,
      capturedAt: new Date(),
    },
  };
}

function sanitizeTreatment(treatment, role) {
  const plain = toPlain(treatment);
  if (role === 'patient') {
    return {
      _id: plain._id,
      treatmentId: plain.treatmentId,
      patientReleaseSnapshots: (plain.patientReleaseSnapshots || []).map((release) => ({
        releasedAt: release.releasedAt,
        snapshot: release.snapshot,
      })),
    };
  }
  delete plain.clinicalNotes;
  if (role === 'receptionist') {
    for (const field of [
      'medicalHistorySnapshot', 'clinicalExamination', 'diagnoses',
      'affectedTeeth', 'treatmentPlan', 'outcome',
    ]) delete plain[field];
    plain.patientReleaseSnapshots = (plain.patientReleaseSnapshots || []).map((release) => ({
      releasedAt: release.releasedAt,
      releaseReason: release.releaseReason,
    }));
  }
  return plain;
}

async function authorizeRead(treatment, user, session) {
  assertActor(user);
  if (user.role === 'admin' || user.role === 'receptionist') return;
  if (user.role === 'dentist') {
    await requireTreatmentDentist(treatment, user, session);
    return;
  }
  if (user.role === 'patient') {
    const patient = await resolvePatient(user, session);
    if (String(patient._id) !== String(treatment.patientId) ||
        !(treatment.patientReleaseSnapshots || []).length) {
      throw httpError('Released treatment information not found.', 404);
    }
    return;
  }
  throw httpError('Access denied.', 403);
}

function normalizeQuery(options = {}) {
  const source = options.filter && typeof options.filter === 'object'
    ? { ...options, ...options.filter }
    : options;
  const query = {};
  for (const key of [
    'status', 'priority', 'patientId', 'dentistId', 'appointmentId',
    'dentalServiceId', 'search', 'dateFrom', 'dateTo', 'page', 'limit',
    'sortBy', 'sortOrder',
  ]) {
    if (source[key] !== undefined) query[key] = source[key];
  }
  return query;
}

async function buildRoleFilter(user) {
  assertActor(user);
  if (user.role === 'admin' || user.role === 'receptionist') return {};
  if (user.role === 'dentist') {
    const dentist = await resolveDentist(user);
    return { dentistId: dentist._id };
  }
  if (user.role === 'patient') {
    const patient = await resolvePatient(user);
    return { patientId: patient._id, 'patientReleaseSnapshots.0': { $exists: true } };
  }
  throw httpError('Access denied.', 403);
}

function buildTreatmentFilter(query, roleFilter) {
  const filter = { ...roleFilter };
  if (query.status !== undefined) {
    if (!TREATMENT_STATUSES.includes(query.status)) throw httpError('Invalid treatment status filter.');
    filter.status = query.status;
  }
  if (query.priority !== undefined) {
    if (!['routine', 'urgent', 'emergency'].includes(query.priority)) throw httpError('Invalid priority filter.');
    filter.priority = query.priority;
  }
  for (const field of ['patientId', 'dentistId', 'appointmentId', 'dentalServiceId']) {
    if (query[field] !== undefined) {
      assertObjectId(query[field], field);
      filter[field] = query[field];
    }
  }
  if (query.search) {
    const escaped = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escaped) {
      filter.$or = [
        { treatmentId: { $regex: escaped, $options: 'i' } },
        { treatmentTitle: { $regex: escaped, $options: 'i' } },
      ];
    }
  }
  if (query.dateFrom || query.dateTo) {
    filter.createdAt = {};
    if (query.dateFrom) {
      const date = new Date(query.dateFrom);
      if (Number.isNaN(date.getTime())) throw httpError('dateFrom is invalid.');
      filter.createdAt.$gte = date;
    }
    if (query.dateTo) {
      const date = new Date(query.dateTo);
      if (Number.isNaN(date.getTime())) throw httpError('dateTo is invalid.');
      filter.createdAt.$lte = date;
    }
  }
  return filter;
}

function paginationOptions(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  const sortBy = SORT_FIELDS.includes(query.sortBy) ? query.sortBy : 'createdAt';
  const sortOrder = query.sortOrder === 'asc' ? 1 : -1;
  return { page, limit, skip: (page - 1) * limit, sort: { [sortBy]: sortOrder } };
}

const treatmentService = {
  async createTreatment(input, user) {
    assertActor(user);
    return withTransaction(async (session) => {
      const dentist = await resolveDentist(user, session);
      const { patientId, dentistId, appointmentId } = input || {};
      assertObjectId(patientId, 'patientId');
      assertObjectId(dentistId, 'dentistId');
      assertObjectId(appointmentId, 'appointmentId');
      if (String(dentist._id) !== String(dentistId)) {
        throw httpError('Treatments may only be created by the assigned dentist.', 403);
      }

      const patient = await Patient.findById(patientId).session(session);
      if (!patient) throw httpError('Patient not found.', 404);
      if (!patient.isActive) throw httpError('Patient is inactive.', 400);
      const appointment = await Appointment.findById(appointmentId).session(session);
      if (!appointment) throw httpError('Appointment not found.', 404);
      if (String(appointment.patientId) !== String(patient._id)) throw httpError('Appointment patient mismatch.', 400);
      if (String(appointment.dentistId) !== String(dentist._id)) throw httpError('Appointment dentist mismatch.', 400);
      if (!['checked_in', 'in_progress', 'completed'].includes(appointment.status)) {
        throw httpError('Appointment must be checked in or in a clinical status before treatment creation.', 400);
      }
      if (await Treatment.exists({ appointmentId: appointment._id }).session(session)) {
        throw httpError('A treatment already exists for this initial appointment.', 409);
      }

      const serviceId = input.dentalServiceId || appointment.dentalServiceId;
      const serviceInfo = await validateServiceForInitialTreatment(serviceId, appointment, dentist._id, session);
      const source = input.payload && typeof input.payload === 'object' ? input.payload : input;
      const fields = pickAllowed(source, [
        'treatmentTitle', 'chiefComplaint', 'symptoms', 'clinicalExamination',
        'affectedTeeth', 'treatmentPlan', 'priority', 'plannedStartDate',
        'expectedCompletionDate', 'followUpDate', 'followUpReason',
        'followUpInstructions', 'patientInstructions', 'clinicalNotes',
      ], 'Treatment');
      if (typeof fields.treatmentTitle !== 'string' || !fields.treatmentTitle.trim()) {
        throw httpError('treatmentTitle is required.');
      }
      if (typeof fields.chiefComplaint !== 'string' || !fields.chiefComplaint.trim()) {
        throw httpError('chiefComplaint is required.');
      }
      validateTeeth(fields.affectedTeeth, 'affectedTeeth');

      const treatment = new Treatment({
        patientId: patient._id,
        dentistId: dentist._id,
        appointmentId: appointment._id,
        ...serviceInfo,
        treatmentTitle: fields.treatmentTitle.trim(),
        chiefComplaint: fields.chiefComplaint.trim(),
        symptoms: fields.symptoms || [],
        medicalHistorySnapshot: {
          allergies: patient.allergies ? [patient.allergies] : [],
          conditions: patient.medicalHistory ? [patient.medicalHistory] : [],
          medications: patient.currentMedications ? [patient.currentMedications] : [],
        },
        clinicalExamination: fields.clinicalExamination || {},
        affectedTeeth: fields.affectedTeeth || [],
        treatmentPlan: [],
        priority: fields.priority || 'routine',
        status: 'draft',
        currency: serviceInfo.serviceSnapshot?.currency || 'INR',
        plannedStartDate: fields.plannedStartDate,
        expectedCompletionDate: fields.expectedCompletionDate,
        followUpDate: fields.followUpDate,
        followUpReason: fields.followUpReason,
        followUpInstructions: fields.followUpInstructions,
        patientInstructions: fields.patientInstructions,
        clinicalNotes: fields.clinicalNotes,
        createdBy: user._id,
        updatedBy: user._id,
        version: 0,
      });
      treatment.$session(session);

      for (const procedure of validatePlanInput(fields.treatmentPlan)) {
        treatment.treatmentPlan.push(await createProcedureData(procedure, treatment, session));
      }
      calculateTotals(treatment);
      await treatment.save({ session });
      await audit(session, treatment, user, 'created', {
        changedFields: Object.keys(treatment.toObject()),
        newValues: toPlain(treatment),
      });
      return treatment;
    });
  },

  async getAllTreatments(options = {}, user) {
    assertActor(user);
    const query = normalizeQuery(options);
    const roleFilter = await buildRoleFilter(user);
    const filter = buildTreatmentFilter(query, roleFilter);
    const { page, limit, skip, sort } = paginationOptions(query);
    const treatments = await Treatment.find(filter)
      .populate('patientId', 'patientId fullName')
      .populate('dentistId', 'dentistId fullName specialization')
      .populate('appointmentId', 'appointmentId appointmentDate startTime status')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean();
    const total = await Treatment.countDocuments(filter);
    const visible = treatments.map((treatment) => sanitizeTreatment(treatment, user.role));
    return {
      treatments: visible,
      results: visible,
      pagination: { currentPage: page, totalPages: Math.ceil(total / limit), totalTreatments: total, limit },
      total,
      page,
      limit,
    };
  },

  async getTreatmentStats(user) {
    const roleFilter = await buildRoleFilter(user);
    const [stats] = await Treatment.aggregate([
      { $match: roleFilter },
      { $group: {
        _id: null,
        total: { $sum: 1 },
        draft: { $sum: { $cond: [{ $eq: ['$status', 'draft'] }, 1, 0] } },
        planned: { $sum: { $cond: [{ $eq: ['$status', 'planned'] }, 1, 0] } },
        in_progress: { $sum: { $cond: [{ $eq: ['$status', 'in_progress'] }, 1, 0] } },
        on_hold: { $sum: { $cond: [{ $eq: ['$status', 'on_hold'] }, 1, 0] } },
        completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        discontinued: { $sum: { $cond: [{ $eq: ['$status', 'discontinued'] }, 1, 0] } },
        averageEstimatedCost: { $avg: '$estimatedCost' },
      } },
      { $project: { _id: 0 } },
    ]);
    return stats || {
      total: 0, draft: 0, planned: 0, in_progress: 0, on_hold: 0,
      completed: 0, cancelled: 0, discontinued: 0, averageEstimatedCost: 0,
    };
  },

  async getMyTreatments(user, query = {}) {
    return this.getAllTreatments(query, user);
  },

  async getTreatmentsByPatient(patientId, user, query = {}) {
    assertObjectId(patientId, 'patientId');
    assertActor(user);
    if (user.role === 'patient') {
      const patient = await resolvePatient(user);
      if (String(patient._id) !== String(patientId)) throw httpError('Access denied.', 403);
    } else if (user.role === 'dentist') {
      const dentist = await resolveDentist(user);
      const hasCurrentCare = await Treatment.exists({ patientId, dentistId: dentist._id });
      if (!hasCurrentCare) throw httpError('Access denied: no current clinical care relationship.', 403);
      query = { ...query, dentistId: dentist._id };
    } else if (!['admin', 'receptionist'].includes(user.role)) {
      throw httpError('Access denied.', 403);
    }
    return this.getAllTreatments({ ...query, patientId }, user);
  },

  async getTreatmentsByDentist(dentistId, user, query = {}) {
    assertObjectId(dentistId, 'dentistId');
    assertActor(user);
    if (user.role === 'dentist') {
      const dentist = await resolveDentist(user);
      if (String(dentist._id) !== String(dentistId)) throw httpError('Access denied.', 403);
    } else if (!['admin', 'receptionist'].includes(user.role)) {
      throw httpError('Access denied.', 403);
    }
    return this.getAllTreatments({ ...query, dentistId }, user);
  },

  async getTreatmentById(identifier, user) {
    const treatment = await loadTreatment(identifier);
    await authorizeRead(treatment, user);
    return sanitizeTreatment(treatment, user.role);
  },

  async updateTreatment(identifier, updates, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      const data = pickAllowed(updates, [
        'treatmentTitle', 'chiefComplaint', 'symptoms', 'clinicalExamination',
        'affectedTeeth', 'priority', 'plannedStartDate', 'actualStartDate',
        'expectedCompletionDate', 'followUpDate', 'followUpReason',
        'followUpInstructions', 'patientInstructions', 'clinicalNotes',
      ], 'Treatment update', ['version']);
      checkExpectedVersion(treatment, updates.version);
      if (data.affectedTeeth !== undefined) validateTeeth(data.affectedTeeth, 'affectedTeeth');
      if (data.treatmentTitle !== undefined && !String(data.treatmentTitle).trim()) throw httpError('treatmentTitle cannot be empty.');
      if (data.chiefComplaint !== undefined && !String(data.chiefComplaint).trim()) throw httpError('chiefComplaint cannot be empty.');
      const previousValues = {};
      for (const [field, value] of Object.entries(data)) {
        previousValues[field] = toPlain(treatment[field]);
        treatment[field] = value;
      }
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'updated', {
        changedFields: Object.keys(data),
        previousValues,
        newValues: data,
      });
      return treatment;
    });
  },

  async updateTreatmentStatus(identifier, newStatus, reason, user, expectedVersion) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, expectedVersion);
      if (!TREATMENT_STATUSES.includes(newStatus)) throw httpError('Invalid treatment status.');
      const transition = canTransition(treatment.status, newStatus);
      if (!transition.allowed) throw httpError(transition.message, 422);
      if (transition.reasonRequired && (!reason || !String(reason).trim())) {
        throw httpError(`A reason is required when changing status to '${newStatus}'.`);
      }
      const previousValues = { status: treatment.status };
      treatment.status = newStatus;
      if (newStatus === 'cancelled') treatment.cancellationReason = String(reason).trim();
      if (newStatus === 'discontinued') treatment.discontinuationReason = String(reason).trim();
      if (newStatus === 'completed') treatment.completedAt = new Date();
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'status_changed', {
        changedFields: ['status'],
        previousValues,
        newValues: { status: newStatus },
        reason,
      });
      return treatment;
    });
  },

  async addDiagnosis(identifier, diagnosisInput, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, diagnosisInput.version);
      const diagnosis = pickAllowed(diagnosisInput, [
        'diagnosisTitle', 'diagnosisName', 'diagnosisCode', 'codingSystem',
        'diagnosisDescription', 'description', 'toothNumbers', 'affectedTeeth',
        'severity', 'diagnosisType', 'clinicalFindings',
      ], 'Diagnosis', ['version']);
      const title = diagnosis.diagnosisTitle || diagnosis.diagnosisName;
      if (!title || !String(title).trim()) throw httpError('Diagnosis title is required.');
      const teeth = diagnosis.affectedTeeth ?? diagnosis.toothNumbers ?? [];
      validateTeeth(teeth, 'diagnosis affected teeth');
      const dentist = await requireTreatmentDentist(treatment, user, session);
      const record = {
        diagnosisName: String(title).trim(),
        diagnosisCode: diagnosis.diagnosisCode,
        codingSystem: diagnosis.codingSystem,
        description: diagnosis.diagnosisDescription ?? diagnosis.description,
        toothNumbers: teeth,
        severity: diagnosis.severity || 'unspecified',
        diagnosisType: diagnosis.diagnosisType || 'confirmed',
        clinicalFindings: diagnosis.clinicalFindings,
        diagnosedBy: dentist._id,
        diagnosedAt: new Date(),
        status: 'active',
      };
      treatment.diagnoses.push(record);
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      const created = treatment.diagnoses[treatment.diagnoses.length - 1];
      await audit(session, treatment, user, 'diagnosis_created', {
        entityType: 'Diagnosis',
        entityId: created._id,
        changedFields: Object.keys(record),
        newValues: toPlain(created),
      });
      return treatment;
    });
  },

  async updateDiagnosis(identifier, diagnosisId, updates, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, updates.version);
      const diagnosis = treatment.diagnoses.id(diagnosisId);
      if (!diagnosis) throw httpError('Diagnosis not found.', 404);
      const data = pickAllowed(updates, [
        'diagnosisTitle', 'diagnosisName', 'diagnosisCode', 'codingSystem',
        'diagnosisDescription', 'description', 'toothNumbers', 'affectedTeeth',
        'severity', 'diagnosisType', 'clinicalFindings', 'status', 'revisionReason',
      ], 'Diagnosis update', ['version']);
      const previousValues = toPlain(diagnosis);
      if (data.toothNumbers !== undefined || data.affectedTeeth !== undefined) {
        const teeth = data.affectedTeeth ?? data.toothNumbers;
        validateTeeth(teeth, 'diagnosis affected teeth');
        diagnosis.toothNumbers = teeth;
        delete data.toothNumbers;
        delete data.affectedTeeth;
      }
      if (data.diagnosisTitle !== undefined || data.diagnosisName !== undefined) {
        diagnosis.diagnosisName = String(data.diagnosisTitle ?? data.diagnosisName).trim();
        delete data.diagnosisTitle;
        delete data.diagnosisName;
      }
      if (data.diagnosisDescription !== undefined) {
        diagnosis.description = data.diagnosisDescription;
        delete data.diagnosisDescription;
      }
      for (const [field, value] of Object.entries(data)) diagnosis[field] = value;
      if (diagnosis.diagnosisName && !diagnosis.diagnosisName.trim()) throw httpError('Diagnosis title cannot be empty.');
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'diagnosis_updated', {
        entityType: 'Diagnosis',
        entityId: diagnosis._id,
        changedFields: Object.keys(updates).filter((key) => key !== 'version'),
        previousValues,
        newValues: toPlain(diagnosis),
        reason: updates.revisionReason,
      });
      return treatment;
    });
  },

  async addTreatmentProcedure(identifier, procedureInput, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, procedureInput.version);
      const procedure = await createProcedureData(procedureInput, treatment, session);
      treatment.treatmentPlan.push(procedure);
      calculateTotals(treatment);
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      const created = treatment.treatmentPlan[treatment.treatmentPlan.length - 1];
      await audit(session, treatment, user, 'procedure_created', {
        entityType: 'Procedure',
        entityId: created._id,
        changedFields: Object.keys(procedure),
        newValues: toPlain(created),
      });
      return treatment;
    });
  },

  async updateTreatmentProcedure(identifier, procedureId, updates, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, updates.version);
      const procedure = treatment.treatmentPlan.id(procedureId);
      if (!procedure) throw httpError('Procedure not found.', 404);
      const data = pickAllowed(updates, [
        'procedureName', 'dentalServiceId', 'toothNumbers', 'description',
        'sequenceOrder', 'estimatedCost', 'estimatedDurationMinutes',
        'priority', 'isRequired', 'plannedDate',
      ], 'Procedure update', ['version']);
      validateTeeth(data.toothNumbers, 'toothNumbers');
      if (['completed', 'cancelled'].includes(procedure.status)) {
        throw httpError(`A ${procedure.status} procedure cannot be overwritten.`, 409);
      }
      const previousValues = toPlain(procedure);
      if (data.dentalServiceId !== undefined) {
        const updated = await createProcedureData({
          procedureName: data.procedureName || procedure.procedureName,
          dentalServiceId: data.dentalServiceId,
          toothNumbers: data.toothNumbers ?? procedure.toothNumbers,
          description: data.description ?? procedure.description,
          sequenceOrder: data.sequenceOrder ?? procedure.sequenceOrder,
          estimatedCost: data.estimatedCost,
          estimatedDurationMinutes: data.estimatedDurationMinutes,
          priority: data.priority ?? procedure.priority,
          isRequired: data.isRequired ?? procedure.isRequired,
          plannedDate: data.plannedDate ?? procedure.plannedDate,
          status: 'planned',
        }, treatment, session);
        for (const field of [
          'procedureName', 'dentalServiceId', 'toothNumbers', 'description',
          'sequenceOrder', 'estimatedCost', 'estimatedDurationMinutes',
          'priority', 'isRequired', 'plannedDate', 'serviceSnapshot',
        ]) {
          if (updated[field] !== undefined) procedure[field] = updated[field];
        }
      } else {
        for (const [field, value] of Object.entries(data)) procedure[field] = value;
      }
      if (data.procedureName !== undefined && !String(data.procedureName).trim()) {
        throw httpError('procedureName cannot be empty.');
      }
      calculateTotals(treatment);
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'procedure_updated', {
        entityType: 'Procedure',
        entityId: procedure._id,
        changedFields: Object.keys(data),
        previousValues,
        newValues: toPlain(procedure),
      });
      return treatment;
    });
  },

  async updateProcedureStatus(identifier, procedureId, newStatus, reason, user, expectedVersion) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, expectedVersion);
      const procedure = treatment.treatmentPlan.id(procedureId);
      if (!procedure) throw httpError('Procedure not found.', 404);
      const transition = canTransitionProcedure(procedure.status, newStatus);
      if (!transition.allowed) throw httpError(transition.message, 422);
      if (transition.reasonRequired && (!reason || !String(reason).trim())) {
        throw httpError(`A reason is required when changing procedure status to '${newStatus}'.`);
      }
      const previousValues = { status: procedure.status };
      procedure.status = newStatus;
      if (newStatus === 'completed') {
        procedure.completedAt = new Date();
        procedure.completedBy = (await requireTreatmentDentist(treatment, user, session))._id;
      }
      if (newStatus === 'cancelled') procedure.cancellationReason = String(reason).trim();
      calculateTotals(treatment);
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'procedure_status_changed', {
        entityType: 'Procedure',
        entityId: procedure._id,
        changedFields: ['status'],
        previousValues,
        newValues: { status: newStatus },
        reason,
      });
      return treatment;
    });
  },

  async updateFollowUp(identifier, input, user) {
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireClinicalWriter(treatment, user, session);
      checkExpectedVersion(treatment, input.version);
      const data = pickAllowed(input, ['followUpDate', 'followUpReason', 'followUpInstructions'], 'Follow-up', ['version']);
      if (data.followUpDate && Number.isNaN(new Date(data.followUpDate).getTime())) {
        throw httpError('followUpDate is invalid.');
      }
      if (data.followUpReason !== undefined && !String(data.followUpReason).trim()) {
        throw httpError('followUpReason cannot be empty.');
      }
      const previousValues = {};
      for (const [field, value] of Object.entries(data)) {
        previousValues[field] = treatment[field];
        treatment[field] = value;
      }
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'follow_up_updated', {
        changedFields: Object.keys(data),
        previousValues,
        newValues: data,
      });
      return treatment;
    });
  },

  async createFollowUpAppointment(identifier, input, user) {
    assertActor(user);
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      if (user.role === 'dentist') await requireTreatmentDentist(treatment, user, session);
      else if (user.role !== 'admin') throw httpError('Only the treating dentist or an administrator can schedule follow-up.', 403);
      if (['cancelled', 'discontinued'].includes(treatment.status)) {
        throw httpError(`A ${treatment.status} treatment cannot receive a follow-up appointment.`, 409);
      }
      checkExpectedVersion(treatment, input.version);
      const previousValues = {
        followUpDate: treatment.followUpDate,
        followUpReason: treatment.followUpReason,
        followUpAppointmentId: treatment.followUpAppointmentId,
      };
      const appointment = await appointmentService.createAppointment({
        patientId: treatment.patientId,
        dentistId: treatment.dentistId,
        dentalServiceId: treatment.dentalServiceId,
        appointmentDate: input.appointmentDate,
        startTime: input.startTime,
        reasonForVisit: input.reasonForVisit || input.followUpReason || 'Treatment follow-up',
        appointmentType: 'Follow-up',
        notes: input.notes,
      }, user, { session });
      treatment.followUpAppointmentId = appointment._id;
      treatment.followUpDate = appointment.appointmentDate;
      treatment.followUpReason = input.followUpReason || input.reasonForVisit || 'Treatment follow-up';
      if (input.followUpInstructions !== undefined) treatment.followUpInstructions = input.followUpInstructions;
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'follow_up_appointment_created', {
        entityType: 'Treatment',
        entityId: treatment._id,
        changedFields: ['followUpAppointmentId', 'followUpDate', 'followUpReason'],
        previousValues,
        newValues: {
          followUpAppointmentId: appointment._id,
          followUpDate: appointment.appointmentDate,
          followUpReason: treatment.followUpReason,
        },
      });
      return { treatment, appointment };
    });
  },

  async transferTreatment(identifier, newDentistId, transferReason, user, expectedVersion) {
    assertActor(user);
    if (user.role !== 'admin') throw httpError('Only an administrator can transfer treatment responsibility.', 403);
    assertObjectId(newDentistId, 'newDentistId');
    if (!transferReason || !String(transferReason).trim()) throw httpError('A transfer reason is required.');
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      assertEditable(treatment);
      checkExpectedVersion(treatment, expectedVersion);
      const newDentist = await Dentist.findOne({ _id: newDentistId, isActive: true }).session(session);
      if (!newDentist) throw httpError('Active receiving dentist not found.', 404);
      if (treatment.dentalServiceId) {
        const service = await DentalService.findById(treatment.dentalServiceId).session(session);
        if (service?.isActive && !service.assignedDentists.some((id) => String(id) === String(newDentist._id))) {
          throw httpError('Receiving dentist is not eligible for the linked dental service.', 400);
        }
      }
      const previousDentistId = treatment.dentistId;
      treatment.dentistId = newDentist._id;
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'dentist_transferred', {
        changedFields: ['dentistId'],
        previousValues: { dentistId: previousDentistId },
        newValues: { dentistId: newDentist._id },
        reason: String(transferReason).trim(),
      });
      return treatment;
    });
  },

  async releaseTreatment(identifier, releaseReason, user, expectedVersion) {
    assertActor(user);
    if (!releaseReason || !String(releaseReason).trim()) throw httpError('A release reason is required.');
    return withTransaction(async (session) => {
      const treatment = await loadTreatment(identifier, session);
      await requireTreatmentDentist(treatment, user, session);
      checkExpectedVersion(treatment, expectedVersion);
      if (['draft', 'cancelled', 'discontinued'].includes(treatment.status)) {
        throw httpError('Treatment must be clinically approved before release.', 409);
      }
      const releasedAt = new Date();
      const snapshot = {
        treatmentId: treatment.treatmentId,
        treatmentTitle: treatment.treatmentTitle,
        chiefComplaint: treatment.chiefComplaint,
        symptoms: [...(treatment.symptoms || [])],
        diagnoses: (treatment.diagnoses || []).map((diagnosis) => ({
          diagnosisName: diagnosis.diagnosisName,
          description: diagnosis.description,
          toothNumbers: [...(diagnosis.toothNumbers || [])],
          severity: diagnosis.severity,
          diagnosedAt: diagnosis.diagnosedAt,
        })),
        affectedTeeth: [...(treatment.affectedTeeth || [])],
        treatmentPlan: (treatment.treatmentPlan || []).map((procedure) => ({
          procedureName: procedure.procedureName,
          serviceSnapshot: toPlain(procedure.serviceSnapshot),
          toothNumbers: [...(procedure.toothNumbers || [])],
          description: procedure.description,
          estimatedCost: procedure.estimatedCost,
          estimatedDurationMinutes: procedure.estimatedDurationMinutes,
          status: procedure.status,
          completedAt: procedure.completedAt,
          clinicalOutcome: procedure.clinicalOutcome,
        })),
        priority: treatment.priority,
        status: treatment.status,
        estimatedCost: treatment.estimatedCost,
        currency: treatment.currency,
        progressPercentage: treatment.progressPercentage,
        followUpDate: treatment.followUpDate,
        followUpReason: treatment.followUpReason,
        followUpInstructions: treatment.followUpInstructions,
        patientInstructions: treatment.patientInstructions,
        outcome: treatment.outcome,
      };
      const release = {
        releasedAt,
        releasedBy: user._id,
        releaseReason: String(releaseReason).trim(),
        version: treatment.version + 1,
        snapshot,
      };
      treatment.patientReleaseSnapshots.push(release);
      treatment.releasedToPatientAt = releasedAt;
      treatment.updatedBy = user._id;
      treatment.version += 1;
      await treatment.save({ session });
      await audit(session, treatment, user, 'patient_information_released', {
        changedFields: ['patientReleaseSnapshots', 'releasedToPatientAt'],
        newValues: {
          releasedAt,
          releasedBy: user._id,
          releaseReason: release.releaseReason,
          snapshotFields: Object.keys(snapshot),
        },
        reason: release.releaseReason,
      });
      return treatment;
    });
  },

  async getTreatmentAuditHistory(identifier, user) {
    const treatment = await loadTreatment(identifier);
    assertActor(user);
    if (user.role === 'dentist') {
      await requireTreatmentDentist(treatment, user);
    } else if (user.role !== 'admin') {
      throw httpError('Access denied to internal treatment audit history.', 403);
    }
    return TreatmentAuditLog.find({ treatmentId: treatment._id }).sort({ performedAt: -1 }).lean();
  },
};

treatmentService.addProcedure = treatmentService.addTreatmentProcedure;
treatmentService.updateProcedure = treatmentService.updateTreatmentProcedure;
treatmentService.linkFollowUpAppointment = treatmentService.createFollowUpAppointment;

module.exports = treatmentService;
