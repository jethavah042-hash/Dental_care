const mongoose = require('mongoose');
const Prescription = require('../models/Prescription');
const Patient = require('../models/Patient');
const Dentist = require('../models/Dentist');
const Treatment = require('../models/Treatment');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const medicineService = require('./medicineService');
const prescriptionLifecycleService = require('./prescriptionLifecycleService');
const { validateEmbeddedMedicineItem } = require('../validators/prescriptionValidator');
const {
  PRESCRIPTION_STATUSES,
  AUDIT_ENTITY_TYPES,
  AUDIT_ACTIONS,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const { normalizeWhitespace } = require('../utils/prescriptionNormalization');
const {
  isEditablePrescriptionStatus,
  canCancelPrescription,
} = require('../utils/prescriptionStatusTransitions');
const {
  isPlainObject,
  isValidObjectId,
  isBoundedString,
  isBoundedArray,
  hasDuplicateMedicineInstructions,
  parseStrictIsoDate,
  isValidDateOrder,
  parseStrictPositiveIntParam,
  parseStrictBooleanParam,
  validatePaginationParams,
  validateSortParams,
  validateSafeSearchQuery,
  findObjectAllowlistViolation,
  findPayloadSecurityIssue,
} = require('../utils/prescriptionValidationUtils');
const {
  httpError,
  escapeRegex,
  toPlain,
  withCatalogueTransaction,
  computeFieldDiff,
} = require('../utils/prescriptionServiceHelpers');
const {
  INELIGIBLE_TREATMENT_STATUSES,
  resolvePrescriptionActor,
  validateClinicalEncounterForPrescription,
  authorizeDraftMutation,
  dentistHasClinicalCareForPatient,
  sanitizePrescriptionForRole,
  redactAuditSnapshot,
} = require('../utils/prescriptionAccessUtils');
const {
  DRAFT_EDITABLE_CLINICAL_FIELDS,
  CREATE_PRESCRIPTION_ALLOWED_FIELDS,
  SERVER_CONTROLLED_PRESCRIPTION_FIELDS,
  buildPrescriptionFilterByIdentifier,
  assertExpectedVersionMatch,
  validateClinicalHeaderInputs,
  applyClinicalHeaderFields,
  buildNormalizedMedicineItem,
  recordPrescriptionAudit,
} = require('../utils/prescriptionDomainUtils');

function buildPrescriptionListFilter(query, allowedKeys) {
  const allowErr = findObjectAllowlistViolation(query, {
    allowedFields: allowedKeys,
    context: 'prescription query parameters',
  });
  if (allowErr) throw httpError(allowErr, 400);

  const pageCheck = validatePaginationParams(query, {
    defaultLimit: PAGINATION_LIMITS.DEFAULT_PRESCRIPTION_LIMIT,
  });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  const sortCheck = validateSortParams(query, ALLOWED_SORT_FIELDS.PRESCRIPTION, {
    defaultSortBy: 'prescriptionDate',
    defaultSortOrder: 'desc',
  });
  if (!sortCheck.valid) throw httpError(sortCheck.message, 400);

  const searchCheck = validateSafeSearchQuery(query.search);
  if (!searchCheck.valid) throw httpError(searchCheck.message, 400);

  if (query.fromDate !== undefined && !parseStrictIsoDate(query.fromDate)) {
    throw httpError('fromDate must be a valid ISO 8601 date.', 400);
  }
  if (query.toDate !== undefined && !parseStrictIsoDate(query.toDate)) {
    throw httpError('toDate must be a valid ISO 8601 date.', 400);
  }
  if (query.fromDate !== undefined && query.toDate !== undefined && !isValidDateOrder(query.fromDate, query.toDate)) {
    throw httpError('toDate cannot precede fromDate.', 400);
  }

  const filter = {};
  if (query.status !== undefined) {
    if (typeof query.status !== 'string' || !PRESCRIPTION_STATUSES.includes(query.status)) {
      throw httpError(`status filter must be one of: ${PRESCRIPTION_STATUSES.join(', ')}.`, 400);
    }
    filter.status = query.status;
  }

  for (const idField of ['patientId', 'dentistId', 'appointmentId', 'treatmentId', 'treatmentSessionId']) {
    if (query[idField] !== undefined) {
      if (!isValidObjectId(query[idField])) {
        throw httpError(`${idField} filter must be a valid MongoDB ObjectId.`, 400);
      }
      filter[idField] = new mongoose.Types.ObjectId(String(query[idField]).trim());
    }
  }

  if (query.released !== undefined) {
    const relBool = parseStrictBooleanParam(query.released);
    if (relBool === null) {
      throw httpError('released filter must be boolean true or false.', 400);
    }
    filter.releasedToPatientAt = relBool ? { $ne: null } : null;
  }

  if (query.fromDate !== undefined || query.toDate !== undefined) {
    filter.prescriptionDate = {};
    if (query.fromDate !== undefined) filter.prescriptionDate.$gte = parseStrictIsoDate(query.fromDate);
    if (query.toDate !== undefined) filter.prescriptionDate.$lte = parseStrictIsoDate(query.toDate);
  }

  if (searchCheck.value) {
    const regex = { $regex: escapeRegex(searchCheck.value), $options: 'i' };
    filter.$or = [{ prescriptionId: regex }, { prescriptionTitle: regex }, { diagnosisSummary: regex }];
  }

  const dir = sortCheck.sortOrder === 'desc' ? -1 : 1;
  const sort = { [sortCheck.sortBy]: dir, _id: dir };

  return { filter, pageCheck, sort };
}

/**
 * 1. Create a draft prescription within an atomic MongoDB transaction. (Dentist only)
 */
async function createPrescription(payload, actor, options = {}) {
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: CREATE_PRESCRIPTION_ALLOWED_FIELDS,
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS,
    context: 'createPrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isValidObjectId(payload.patientId)) {
    throw httpError('patientId is required and must be a valid MongoDB ObjectId.', 400);
  }
  for (const encField of ['appointmentId', 'treatmentId', 'treatmentSessionId']) {
    if (payload[encField] !== undefined && !isValidObjectId(payload[encField])) {
      throw httpError(`${encField} must be a valid MongoDB ObjectId.`, 400);
    }
  }
  validateClinicalHeaderInputs(payload);

  if (payload.medicines !== undefined) {
    if (!isBoundedArray(payload.medicines, { min: 0, max: PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES })) {
      throw httpError(
        `medicines must be an array of at most ${PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES} items.`,
        400
      );
    }
    for (let i = 0; i < payload.medicines.length; i += 1) {
      try {
        validateEmbeddedMedicineItem(payload.medicines[i], { partial: false, label: `medicines[${i}]` });
      } catch (err) {
        throw httpError(err.message, 400);
      }
    }
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const { patient } = await validateClinicalEncounterForPrescription(
      {
        patientId: new mongoose.Types.ObjectId(String(payload.patientId)),
        appointmentId: payload.appointmentId ? new mongoose.Types.ObjectId(String(payload.appointmentId)) : undefined,
        treatmentId: payload.treatmentId ? new mongoose.Types.ObjectId(String(payload.treatmentId)) : undefined,
        treatmentSessionId: payload.treatmentSessionId
          ? new mongoose.Types.ObjectId(String(payload.treatmentSessionId))
          : undefined,
        diagnosisIds: payload.diagnosisIds,
      },
      verifiedActor.dentist,
      session
    );

    // Sequential medicine catalogue resolution inside transaction (no Promise.all in transaction)
    const builtMedicines = [];
    if (Array.isArray(payload.medicines)) {
      for (let i = 0; i < payload.medicines.length; i += 1) {
        const rawItem = payload.medicines[i];
        const resolved = await medicineService.resolveMedicineForPrescription(rawItem.medicineId, {
          actor,
          session,
          route: rawItem.route,
        });
        builtMedicines.push(buildNormalizedMedicineItem(rawItem, resolved.medicineSnapshot));
      }
      if (hasDuplicateMedicineInstructions(builtMedicines)) {
        throw httpError('Duplicate identical medicine instructions are not permitted in the same prescription.', 400);
      }
    }

    const doc = new Prescription({
      patientId: patient._id,
      dentistId: verifiedActor.dentist._id,
      ...(payload.appointmentId ? { appointmentId: new mongoose.Types.ObjectId(String(payload.appointmentId)) } : {}),
      ...(payload.treatmentId ? { treatmentId: new mongoose.Types.ObjectId(String(payload.treatmentId)) } : {}),
      ...(payload.treatmentSessionId
        ? { treatmentSessionId: new mongoose.Types.ObjectId(String(payload.treatmentSessionId)) }
        : {}),
      prescriptionDate: new Date(),
      allergyReview: { status: 'not_reviewed' },
      medicines: builtMedicines,
      status: 'draft',
      createdBy: verifiedActor._id,
      updatedBy: verifiedActor._id,
    });
    applyClinicalHeaderFields(doc, payload);

    await doc.save({ session });

    const createdPlain = sanitizePrescriptionForRole(doc, 'dentist', { isAuthoringDentist: true });
    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: doc._id,
        prescriptionId: doc._id,
        patientId: doc.patientId,
        action: 'create',
        actor: verifiedActor,
        changedFields: Object.keys(payload),
        newValues: createdPlain,
      },
      session
    );

    return createdPlain;
  }, options.session);
}

/**
 * 2. Search and list prescriptions with role-scoped filtering and projection.
 */
async function getPrescriptions(query = {}, actor) {
  const verifiedActor = await resolvePrescriptionActor(actor, {
    allowedRoles: ['admin', 'dentist', 'receptionist'],
  });

  const { filter, pageCheck, sort } = buildPrescriptionListFilter(query, [
    'page',
    'limit',
    'search',
    'status',
    'patientId',
    'dentistId',
    'appointmentId',
    'treatmentId',
    'treatmentSessionId',
    'fromDate',
    'toDate',
    'released',
    'sortBy',
    'sortOrder',
  ]);

  if (verifiedActor.role === 'dentist') {
    if (query.dentistId !== undefined && String(query.dentistId) !== String(verifiedActor.dentist._id)) {
      throw httpError('Access denied: cannot query another dentist caseload directly.', 403);
    }
    const activeTreatments = await Treatment.find({
      dentistId: verifiedActor.dentist._id,
      status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) },
    })
      .select('_id')
      .lean();
    const activeTrtIds = activeTreatments.map((t) => t._id);

    const scopeClause = activeTrtIds.length
      ? {
          $or: [
            { dentistId: verifiedActor.dentist._id },
            { treatmentId: { $in: activeTrtIds }, status: { $ne: 'draft' } },
          ],
        }
      : { dentistId: verifiedActor.dentist._id };

    if (filter.$or) {
      const searchOr = filter.$or;
      delete filter.$or;
      filter.$and = [{ $or: searchOr }, scopeClause];
    } else if (scopeClause.$or) {
      filter.$or = scopeClause.$or;
    } else {
      filter.dentistId = verifiedActor.dentist._id;
    }
  }

  const [docs, totalRecords] = await Promise.all([
    Prescription.find(filter)
      .select('-privateClinicalNotes -__v')
      .sort(sort)
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    Prescription.countDocuments(filter),
  ]);

  const prescriptions = docs.map((d) =>
    sanitizePrescriptionForRole(d, verifiedActor.role, {
      isAuthoringDentist:
        verifiedActor.role === 'dentist' && String(d.dentistId) === String(verifiedActor.dentist._id),
    })
  );

  return {
    prescriptions,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 3. Retrieve a single prescription by ObjectId or DENT-RX-* with strict record-level authorization.
 */
async function getPrescriptionById(identifier, actor, options = {}) {
  const verifiedActor = await resolvePrescriptionActor(actor, {
    allowedRoles: ['admin', 'dentist', 'receptionist', 'patient'],
  });
  const filter = buildPrescriptionFilterByIdentifier(identifier);

  let q = Prescription.findOne(filter);
  if (verifiedActor.role === 'dentist' && options?.includePrivateNotes === true) {
    q = q.select('+privateClinicalNotes');
  }
  const rx = await q;
  if (!rx) {
    throw httpError('Prescription not found.', 404);
  }

  if (verifiedActor.role === 'patient') {
    if (String(rx.patientId) !== String(verifiedActor.patient._id)) {
      throw httpError('Access denied: you may only view your own released prescriptions.', 403);
    }
    if (!Array.isArray(rx.patientReleaseSnapshots) || rx.patientReleaseSnapshots.length === 0) {
      throw httpError('Released prescription not found.', 404);
    }
    return sanitizePrescriptionForRole(rx, 'patient');
  }

  if (verifiedActor.role === 'dentist') {
    const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
    if (!isAuthor) {
      let transferredCareOk = false;
      if (rx.status !== 'draft' && rx.treatmentId) {
        const trt = await Treatment.findById(rx.treatmentId).select('dentistId status').lean();
        if (trt && String(trt.dentistId) === String(verifiedActor.dentist._id) && !INELIGIBLE_TREATMENT_STATUSES.has(trt.status)) {
          transferredCareOk = true;
        }
      }
      if (!transferredCareOk) {
        throw httpError('Access denied: prescription is outside your authorized clinical care.', 403);
      }
    }
    return sanitizePrescriptionForRole(rx, 'dentist', {
      isAuthoringDentist: isAuthor && Boolean(options?.includePrivateNotes),
    });
  }

  return sanitizePrescriptionForRole(rx, verifiedActor.role);
}

/**
 * 4. Retrieve prescriptions belonging to a specific patient with role & relationship enforcement.
 */
async function getPrescriptionsByPatient(patientIdentifier, query = {}, actor) {
  const verifiedActor = await resolvePrescriptionActor(actor, {
    allowedRoles: ['admin', 'dentist', 'receptionist', 'patient'],
  });

  if (!isValidObjectId(patientIdentifier) && !/^DENT-PAT-\d{6,}$/i.test(String(patientIdentifier || '').trim())) {
    throw httpError('Invalid patient identifier.', 400);
  }
  const patFilter = isValidObjectId(patientIdentifier)
    ? { _id: new mongoose.Types.ObjectId(String(patientIdentifier).trim()) }
    : { patientId: String(patientIdentifier).trim().toUpperCase() };

  const patient = await Patient.findOne(patFilter).select('_id patientId').lean();
  if (!patient) {
    throw httpError('Patient not found.', 404);
  }

  if (verifiedActor.role === 'patient') {
    if (String(patient._id) !== String(verifiedActor.patient._id)) {
      throw httpError('Access denied: you may only access your own prescription records.', 403);
    }
    return getMyPrescriptions(query, actor);
  }

  const { filter, pageCheck, sort } = buildPrescriptionListFilter(query, [
    'page',
    'limit',
    'search',
    'status',
    'dentistId',
    'appointmentId',
    'treatmentId',
    'treatmentSessionId',
    'fromDate',
    'toDate',
    'released',
    'sortBy',
    'sortOrder',
  ]);
  filter.patientId = patient._id;

  if (verifiedActor.role === 'dentist') {
    const hasCare = await dentistHasClinicalCareForPatient(verifiedActor.dentist._id, patient._id);
    if (!hasCare) {
      throw httpError('Access denied: you do not have an authorized clinical relationship with this patient.', 403);
    }
    const activeTrts = await Treatment.find({
      patientId: patient._id,
      dentistId: verifiedActor.dentist._id,
      status: { $nin: Array.from(INELIGIBLE_TREATMENT_STATUSES) },
    })
      .select('_id')
      .lean();
    const trtIds = activeTrts.map((t) => t._id);
    const scopeClause = trtIds.length
      ? { $or: [{ dentistId: verifiedActor.dentist._id }, { treatmentId: { $in: trtIds }, status: { $ne: 'draft' } }] }
      : { dentistId: verifiedActor.dentist._id };

    if (filter.$or) {
      const searchOr = filter.$or;
      delete filter.$or;
      filter.$and = [{ $or: searchOr }, scopeClause];
    } else if (scopeClause.$or) {
      filter.$or = scopeClause.$or;
    } else {
      filter.dentistId = verifiedActor.dentist._id;
    }
  }

  const [docs, totalRecords] = await Promise.all([
    Prescription.find(filter)
      .select('-privateClinicalNotes -__v')
      .sort(sort)
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    Prescription.countDocuments(filter),
  ]);

  return {
    prescriptions: docs.map((d) => sanitizePrescriptionForRole(d, verifiedActor.role)),
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 5. Retrieve prescriptions authored by a specific dentist (Dentist restricted to self; Admin/Receptionist allowed).
 */
async function getPrescriptionsByDentist(dentistIdentifier, query = {}, actor) {
  const verifiedActor = await resolvePrescriptionActor(actor, {
    allowedRoles: ['admin', 'dentist', 'receptionist'],
  });

  if (!isValidObjectId(dentistIdentifier) && !/^DENT-DOC-\d{6,}$/i.test(String(dentistIdentifier || '').trim())) {
    throw httpError('Invalid dentist identifier.', 400);
  }
  const denFilter = isValidObjectId(dentistIdentifier)
    ? { _id: new mongoose.Types.ObjectId(String(dentistIdentifier).trim()) }
    : { dentistId: String(dentistIdentifier).trim().toUpperCase() };

  const targetDentist = await Dentist.findOne(denFilter).select('_id dentistId').lean();
  if (!targetDentist) {
    throw httpError('Dentist not found.', 404);
  }

  if (verifiedActor.role === 'dentist' && String(targetDentist._id) !== String(verifiedActor.dentist._id)) {
    throw httpError('Access denied: you may only view prescriptions authored under your own dentist profile.', 403);
  }

  const { filter, pageCheck, sort } = buildPrescriptionListFilter(query, [
    'page',
    'limit',
    'search',
    'status',
    'patientId',
    'appointmentId',
    'treatmentId',
    'treatmentSessionId',
    'fromDate',
    'toDate',
    'released',
    'sortBy',
    'sortOrder',
  ]);
  filter.dentistId = targetDentist._id;

  const [docs, totalRecords] = await Promise.all([
    Prescription.find(filter)
      .select('-privateClinicalNotes -__v')
      .sort(sort)
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    Prescription.countDocuments(filter),
  ]);

  return {
    prescriptions: docs.map((d) =>
      sanitizePrescriptionForRole(d, verifiedActor.role, {
        isAuthoringDentist: verifiedActor.role === 'dentist',
      })
    ),
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 6. Authenticated Patient endpoint helper: returns ONLY own explicitly released snapshots.
 */
async function getMyPrescriptions(query = {}, actor) {
  const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['patient'] });

  const { filter, pageCheck, sort } = buildPrescriptionListFilter(query, [
    'page',
    'limit',
    'status',
    'fromDate',
    'toDate',
    'sortBy',
    'sortOrder',
  ]);

  if (query.status !== undefined && ['draft', 'cancelled'].includes(query.status)) {
    throw httpError('Patients cannot filter for unreleased draft or cancelled prescriptions.', 403);
  }

  filter.patientId = verifiedActor.patient._id;
  filter['patientReleaseSnapshots.0'] = { $exists: true };

  const [docs, totalRecords] = await Promise.all([
    Prescription.find(filter)
      .select('-privateClinicalNotes -__v')
      .sort(sort)
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    Prescription.countDocuments(filter),
  ]);

  return {
    prescriptions: docs.map((d) => sanitizePrescriptionForRole(d, 'patient')).filter(Boolean),
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 7. Update editable clinical header fields on an authorized draft prescription with optimistic concurrency.
 */
async function updatePrescription(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version', ...DRAFT_EDITABLE_CLINICAL_FIELDS],
    serverControlledFields: [
      ...SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter((f) => f !== 'version'),
      'patientId',
      'appointmentId',
      'treatmentId',
      'treatmentSessionId',
      'medicines',
    ],
    context: 'updatePrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  const hasEditable = DRAFT_EDITABLE_CLINICAL_FIELDS.some(
    (f) => Object.prototype.hasOwnProperty.call(payload, f) && payload[f] !== undefined
  );
  if (!hasEditable) {
    throw httpError('At least one editable clinical field is required for update.', 400);
  }
  validateClinicalHeaderInputs(payload);

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).select('+privateClinicalNotes').session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!isEditablePrescriptionStatus(rx.status)) {
      throw httpError(`A '${rx.status}' prescription cannot be modified.`, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    // Re-evaluate clinical authorization + treatment transfer check before modifying draft
    await authorizeDraftMutation(
      {
        dentistId: rx.dentistId,
        patientId: rx.patientId,
        appointmentId: rx.appointmentId,
        treatmentId: rx.treatmentId,
        treatmentSessionId: rx.treatmentSessionId,
        diagnosisIds: payload.diagnosisIds !== undefined ? payload.diagnosisIds : rx.diagnosisIds,
      },
      verifiedActor,
      session
    );

    const beforePlain = toPlain(rx);
    applyClinicalHeaderFields(rx, payload);
    const afterCandidate = toPlain(rx);

    const { changedFields, previousValues, newValues } = computeFieldDiff(
      beforePlain,
      afterCandidate,
      DRAFT_EDITABLE_CLINICAL_FIELDS
    );
    if (changedFields.length === 0) {
      return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: true });
    }

    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'update',
        actor: verifiedActor,
        changedFields,
        previousValues,
        newValues,
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: true });
  }, options.session);
}

/**
 * 8. Add a verified catalogue medicine item with server-built snapshot to an authorized draft prescription.
 */
async function addPrescriptionMedicine(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);
  try {
    validateEmbeddedMedicineItem(payload, {
      partial: false,
      label: 'addPrescriptionMedicine payload',
      extraAllowedFields: ['version'],
    });
  } catch (err) {
    throw httpError(err.message, 400);
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!isEditablePrescriptionStatus(rx.status)) {
      throw httpError(`Cannot add medicines to a '${rx.status}' prescription.`, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    if ((rx.medicines || []).length >= PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES) {
      throw httpError(
        `A prescription cannot contain more than ${PRESCRIPTION_LIMITS.MAX_PRESCRIPTION_MEDICINES} medicine items.`,
        400
      );
    }

    const resolved = await medicineService.resolveMedicineForPrescription(payload.medicineId, {
      actor,
      session,
      route: payload.route,
    });

    const newItem = buildNormalizedMedicineItem(payload, resolved.medicineSnapshot);
    const candidateList = [...(rx.medicines || []).map((m) => toPlain(m)), newItem];
    if (hasDuplicateMedicineInstructions(candidateList)) {
      throw httpError('Duplicate identical medicine instructions are not permitted in the same prescription.', 409);
    }

    rx.medicines.push(newItem);
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    const savedItem = rx.medicines.id(newItem._id) || rx.medicines[rx.medicines.length - 1];
    await recordPrescriptionAudit(
      {
        entityType: 'PrescriptionMedicine',
        entityId: savedItem._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'add_medicine',
        actor: verifiedActor,
        changedFields: ['medicines'],
        newValues: toPlain(savedItem),
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
  }, options.session);
}

/**
 * 9. Update an individual embedded medicine item inside an authorized draft prescription.
 */
async function updatePrescriptionMedicine(identifier, medicineItemId, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);
  if (!isValidObjectId(medicineItemId)) {
    throw httpError('medicineItemId must be a valid MongoDB ObjectId.', 400);
  }
  const itemOid = new mongoose.Types.ObjectId(String(medicineItemId).trim());

  try {
    validateEmbeddedMedicineItem(payload, {
      partial: true,
      label: 'updatePrescriptionMedicine payload',
      extraAllowedFields: ['version'],
    });
  } catch (err) {
    throw httpError(err.message, 400);
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!isEditablePrescriptionStatus(rx.status)) {
      throw httpError(`Cannot update medicine items on a '${rx.status}' prescription.`, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    const existingSubdoc = rx.medicines.id(itemOid);
    if (!existingSubdoc) {
      throw httpError('Prescribed medicine item not found on this prescription.', 404);
    }
    const beforePlain = toPlain(existingSubdoc);

    const mergedRaw = {
      medicineId: payload.medicineId !== undefined ? payload.medicineId : String(existingSubdoc.medicineId),
      dose: payload.dose !== undefined ? payload.dose : beforePlain.dose,
      route: payload.route !== undefined ? payload.route : beforePlain.route,
      routeInstructions:
        payload.routeInstructions !== undefined ? payload.routeInstructions : beforePlain.routeInstructions,
      frequency: payload.frequency !== undefined ? payload.frequency : beforePlain.frequency,
      duration: payload.duration !== undefined ? payload.duration : beforePlain.duration,
      quantity: payload.quantity !== undefined ? payload.quantity : beforePlain.quantity,
      quantityUnit: payload.quantityUnit !== undefined ? payload.quantityUnit : beforePlain.quantityUnit,
      foodTiming: payload.foodTiming !== undefined ? payload.foodTiming : beforePlain.foodTiming,
      foodTimingInstructions:
        payload.foodTimingInstructions !== undefined
          ? payload.foodTimingInstructions
          : beforePlain.foodTimingInstructions,
      startDate:
        payload.startDate !== undefined
          ? payload.startDate
          : beforePlain.startDate
            ? new Date(beforePlain.startDate).toISOString()
            : undefined,
      endDate:
        payload.endDate !== undefined
          ? payload.endDate
          : beforePlain.endDate
            ? new Date(beforePlain.endDate).toISOString()
            : undefined,
      specialInstructions:
        payload.specialInstructions !== undefined ? payload.specialInstructions : beforePlain.specialInstructions,
      precautions: payload.precautions !== undefined ? payload.precautions : beforePlain.precautions,
      asNeededInstructions:
        payload.asNeededInstructions !== undefined ? payload.asNeededInstructions : beforePlain.asNeededInstructions,
      maximumUseInstructions:
        payload.maximumUseInstructions !== undefined
          ? payload.maximumUseInstructions
          : beforePlain.maximumUseInstructions,
      sequenceOrder: payload.sequenceOrder !== undefined ? payload.sequenceOrder : beforePlain.sequenceOrder,
    };

    try {
      validateEmbeddedMedicineItem(mergedRaw, { partial: false, label: 'merged prescription medicine item' });
    } catch (err) {
      throw httpError(err.message, 400);
    }

    // Re-verify active medicine/category + route compatibility cleanly
    const resolved = await medicineService.resolveMedicineForPrescription(mergedRaw.medicineId, {
      actor,
      session,
      route: mergedRaw.route,
    });

    const snapshotToUse =
      String(mergedRaw.medicineId) !== String(existingSubdoc.medicineId)
        ? resolved.medicineSnapshot
        : beforePlain.medicineSnapshot;

    const updatedItem = buildNormalizedMedicineItem(mergedRaw, snapshotToUse, existingSubdoc._id);

    const otherItems = (rx.medicines || []).filter((m) => String(m._id) !== String(itemOid)).map((m) => toPlain(m));
    if (hasDuplicateMedicineInstructions([...otherItems, updatedItem])) {
      throw httpError('Duplicate identical medicine instructions are not permitted in the same prescription.', 409);
    }

    const idx = rx.medicines.findIndex((m) => String(m._id) === String(itemOid));
    rx.medicines.set(idx, updatedItem);
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    const savedAfter = toPlain(rx.medicines.id(itemOid));
    const mutableKeys = Object.keys(payload).filter((k) => k !== 'version');
    const diff = computeFieldDiff(beforePlain, savedAfter, mutableKeys);

    await recordPrescriptionAudit(
      {
        entityType: 'PrescriptionMedicine',
        entityId: itemOid,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'update_medicine',
        actor: verifiedActor,
        changedFields: diff.changedFields.length ? diff.changedFields : mutableKeys,
        previousValues: diff.previousValues,
        newValues: diff.newValues,
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
  }, options.session);
}

/**
 * 10. Remove an embedded medicine item from an authorized draft prescription.
 */
async function removePrescriptionMedicine(identifier, medicineItemId, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);
  if (!isValidObjectId(medicineItemId)) {
    throw httpError('medicineItemId must be a valid MongoDB ObjectId.', 400);
  }
  const itemOid = new mongoose.Types.ObjectId(String(medicineItemId).trim());

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version'],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter((f) => f !== 'version'),
    context: 'removePrescriptionMedicine payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!isEditablePrescriptionStatus(rx.status)) {
      throw httpError(`Cannot remove medicines from a '${rx.status}' prescription.`, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    const existingSubdoc = rx.medicines.id(itemOid);
    if (!existingSubdoc) {
      throw httpError('Prescribed medicine item not found on this prescription.', 404);
    }
    const removedPlain = toPlain(existingSubdoc);

    rx.medicines.pull(itemOid);
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'PrescriptionMedicine',
        entityId: itemOid,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'remove_medicine',
        actor: verifiedActor,
        changedFields: ['medicines'],
        previousValues: removedPlain,
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
  }, options.session);
}

/**
 * 11. Record or update explicit dentist allergy review status on a draft prescription.
 */
async function updateAllergyReview(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version', 'status', 'clinicalNotes'],
    serverControlledFields: [
      ...SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter((f) => f !== 'version' && f !== 'status' && f !== 'allergyReview'),
      'reviewedBy',
      'reviewedAt',
    ],
    context: 'updateAllergyReview payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!['not_reviewed', 'reviewed', 'information_unavailable'].includes(payload.status)) {
    throw httpError('Allergy review status must be not_reviewed, reviewed, or information_unavailable.', 400);
  }
  if (
    payload.clinicalNotes !== undefined &&
    !isBoundedString(payload.clinicalNotes, {
      min: 0,
      max: PRESCRIPTION_LIMITS.ALLERGY_NOTES_MAX,
      allowEmpty: true,
    })
  ) {
    throw httpError(`clinicalNotes must be a string up to ${PRESCRIPTION_LIMITS.ALLERGY_NOTES_MAX} characters.`, 400);
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    if (!isEditablePrescriptionStatus(rx.status)) {
      throw httpError(`Allergy review cannot be modified on a '${rx.status}' prescription.`, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    const prevReview = toPlain(rx.allergyReview);
    rx.allergyReview = {
      status: payload.status,
      reviewedBy: verifiedActor._id,
      reviewedAt: new Date(),
      ...(payload.clinicalNotes !== undefined
        ? { clinicalNotes: normalizeWhitespace(payload.clinicalNotes) || undefined }
        : {}),
    };
    rx.updatedBy = verifiedActor._id;
    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'update',
        actor: verifiedActor,
        changedFields: ['allergyReview'],
        previousValues: { allergyReview: prevReview },
        newValues: { allergyReview: toPlain(rx.allergyReview) },
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
  }, options.session);
}

/**
 * 12. Cancel an authorized draft prescription with required reason and atomic audit log.
 */
async function cancelPrescription(identifier, payload, actor, options = {}) {
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['version', 'cancellationReason'],
    serverControlledFields: SERVER_CONTROLLED_PRESCRIPTION_FIELDS.filter(
      (f) => f !== 'version' && f !== 'cancellationReason'
    ),
    context: 'cancelPrescription payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (
    !isBoundedString(payload.cancellationReason, {
      min: 1,
      max: PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX,
    })
  ) {
    throw httpError(
      `cancellationReason is required and must be 1-${PRESCRIPTION_LIMITS.TRANSITION_REASON_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['dentist'] }, session);

    const rx = await Prescription.findOne(idFilter).session(session);
    if (!rx) throw httpError('Prescription not found.', 404);

    const check = canCancelPrescription(rx.status);
    if (!check.allowed) {
      throw httpError(check.message, 409);
    }
    assertExpectedVersionMatch(rx, payload.version);

    await authorizeDraftMutation(rx, verifiedActor, session);

    const prevStatus = rx.status;
    rx.status = 'cancelled';
    rx.cancellationReason = normalizeWhitespace(payload.cancellationReason);
    rx.cancelledBy = verifiedActor._id;
    rx.cancelledAt = new Date();
    rx.updatedBy = verifiedActor._id;

    await rx.save({ session });

    await recordPrescriptionAudit(
      {
        entityType: 'Prescription',
        entityId: rx._id,
        prescriptionId: rx._id,
        patientId: rx.patientId,
        action: 'cancel',
        actor: verifiedActor,
        changedFields: ['status', 'cancellationReason'],
        previousValues: { status: prevStatus },
        newValues: { status: 'cancelled', cancellationReason: rx.cancellationReason },
        reason: rx.cancellationReason,
      },
      session
    );

    return sanitizePrescriptionForRole(rx, 'dentist', { isAuthoringDentist: false });
  }, options.session);
}

/**
 * 13. Retrieve prescription status statistics (Admin: clinic-wide; Dentist: own prescriptions only).
 */
async function getPrescriptionStats(queryOrActor = {}, maybeActor) {
  let query = queryOrActor;
  let actor = maybeActor;
  if (maybeActor === undefined && isPlainObject(queryOrActor) && (queryOrActor._id || queryOrActor.userId || queryOrActor.role)) {
    actor = queryOrActor;
    query = {};
  }

  const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['admin', 'dentist'] });

  const secIssue = findPayloadSecurityIssue(query);
  if (secIssue) throw httpError(secIssue, 400);
  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['fromDate', 'toDate'],
    context: 'getPrescriptionStats query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  if (query.fromDate !== undefined && !parseStrictIsoDate(query.fromDate)) {
    throw httpError('fromDate must be a valid ISO 8601 date.', 400);
  }
  if (query.toDate !== undefined && !parseStrictIsoDate(query.toDate)) {
    throw httpError('toDate must be a valid ISO 8601 date.', 400);
  }
  if (query.fromDate !== undefined && query.toDate !== undefined && !isValidDateOrder(query.fromDate, query.toDate)) {
    throw httpError('toDate cannot precede fromDate.', 400);
  }

  const match = {};
  if (verifiedActor.role === 'dentist') {
    match.dentistId = verifiedActor.dentist._id;
  }
  if (query.fromDate || query.toDate) {
    match.prescriptionDate = {};
    if (query.fromDate) match.prescriptionDate.$gte = parseStrictIsoDate(query.fromDate);
    if (query.toDate) match.prescriptionDate.$lte = parseStrictIsoDate(query.toDate);
  }

  const [agg] = await Prescription.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        totalPrescriptions: { $sum: 1 },
        draft: { $sum: { $cond: [{ $eq: ['$status', 'draft'] }, 1, 0] } },
        signed: { $sum: { $cond: [{ $eq: ['$status', 'signed'] }, 1, 0] } },
        cancelled: { $sum: { $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0] } },
        superseded: { $sum: { $cond: [{ $eq: ['$status', 'superseded'] }, 1, 0] } },
        entered_in_error: { $sum: { $cond: [{ $eq: ['$status', 'entered_in_error'] }, 1, 0] } },
        releasedPrescriptions: { $sum: { $cond: [{ $ne: ['$releasedToPatientAt', null] }, 1, 0] } },
      },
    },
    { $project: { _id: 0 } },
  ]);

  return (
    agg || {
      totalPrescriptions: 0,
      draft: 0,
      signed: 0,
      cancelled: 0,
      superseded: 0,
      entered_in_error: 0,
      releasedPrescriptions: 0,
    }
  );
}

/**
 * 14. Retrieve authorized audit trail for a prescription (Admin or authorized clinical Dentist).
 */
async function getPrescriptionAuditHistory(identifier, query = {}, actor) {
  const verifiedActor = await resolvePrescriptionActor(actor, { allowedRoles: ['admin', 'dentist'] });
  const idFilter = buildPrescriptionFilterByIdentifier(identifier);

  const secIssue = findPayloadSecurityIssue(query);
  if (secIssue) throw httpError(secIssue, 400);
  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['page', 'limit', 'action', 'entityType', 'fromDate', 'toDate', 'sortOrder'],
    context: 'getPrescriptionAuditHistory query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  const pageCheck = validatePaginationParams(query, { defaultLimit: 20 });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  if (query.sortOrder !== undefined && (typeof query.sortOrder !== 'string' || !SORT_ORDERS.includes(query.sortOrder))) {
    throw httpError('sortOrder must be asc or desc.', 400);
  }
  if (query.action !== undefined && (typeof query.action !== 'string' || !AUDIT_ACTIONS.includes(query.action))) {
    throw httpError(`action must be one of: ${AUDIT_ACTIONS.join(', ')}.`, 400);
  }
  if (
    query.entityType !== undefined &&
    (typeof query.entityType !== 'string' || !AUDIT_ENTITY_TYPES.includes(query.entityType))
  ) {
    throw httpError(`entityType must be one of: ${AUDIT_ENTITY_TYPES.join(', ')}.`, 400);
  }
  if (query.fromDate !== undefined && !parseStrictIsoDate(query.fromDate)) {
    throw httpError('fromDate must be a valid ISO 8601 date.', 400);
  }
  if (query.toDate !== undefined && !parseStrictIsoDate(query.toDate)) {
    throw httpError('toDate must be a valid ISO 8601 date.', 400);
  }
  if (query.fromDate !== undefined && query.toDate !== undefined && !isValidDateOrder(query.fromDate, query.toDate)) {
    throw httpError('toDate cannot precede fromDate.', 400);
  }

  const rx = await Prescription.findOne(idFilter).select('_id prescriptionId dentistId treatmentId status').lean();
  if (!rx) throw httpError('Prescription not found.', 404);

  if (verifiedActor.role === 'dentist') {
    const isAuthor = String(rx.dentistId) === String(verifiedActor.dentist._id);
    if (!isAuthor) {
      let transferredCareOk = false;
      if (rx.status !== 'draft' && rx.treatmentId) {
        const trt = await Treatment.findById(rx.treatmentId).select('dentistId status').lean();
        if (trt && String(trt.dentistId) === String(verifiedActor.dentist._id) && !INELIGIBLE_TREATMENT_STATUSES.has(trt.status)) {
          transferredCareOk = true;
        }
      }
      if (!transferredCareOk) {
        throw httpError('Access denied: prescription audit history is outside your clinical care.', 403);
      }
    }
  }

  const auditFilter = { prescriptionId: rx._id };
  if (query.action) auditFilter.action = query.action;
  if (query.entityType) auditFilter.entityType = query.entityType;
  if (query.fromDate || query.toDate) {
    auditFilter.performedAt = {};
    if (query.fromDate) auditFilter.performedAt.$gte = parseStrictIsoDate(query.fromDate);
    if (query.toDate) auditFilter.performedAt.$lte = parseStrictIsoDate(query.toDate);
  }

  const dir = query.sortOrder === 'asc' ? 1 : -1;
  const [auditLogs, totalRecords] = await Promise.all([
    PrescriptionAuditLog.find(auditFilter)
      .select(
        '_id entityType entityId prescriptionId patientId action performedBy performedByRole performedAt changedFields previousValues newValues reason'
      )
      .sort({ performedAt: dir, _id: dir })
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    PrescriptionAuditLog.countDocuments(auditFilter),
  ]);

  // Never expose raw privateClinicalNotes text in audit responses (including Admin)
  const sanitizedLogs = auditLogs.map((entry) => ({
    ...entry,
    ...(entry.previousValues !== undefined ? { previousValues: redactAuditSnapshot(entry.previousValues) } : {}),
    ...(entry.newValues !== undefined ? { newValues: redactAuditSnapshot(entry.newValues) } : {}),
  }));

  return {
    prescription: { _id: rx._id, prescriptionId: rx.prescriptionId },
    auditLogs: sanitizedLogs,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

module.exports = {
  createPrescription,
  getPrescriptions,
  getPrescriptionById,
  getPrescriptionsByPatient,
  getPrescriptionsByDentist,
  getMyPrescriptions,
  updatePrescription,
  addPrescriptionMedicine,
  updatePrescriptionMedicine,
  removePrescriptionMedicine,
  updateAllergyReview,
  cancelPrescription,
  getPrescriptionStats,
  getPrescriptionAuditHistory,
  ...prescriptionLifecycleService,
};
