const mongoose = require('mongoose');
const Medicine = require('../models/Medicine');
const MedicineCategory = require('../models/MedicineCategory');
const PrescriptionAuditLog = require('../models/PrescriptionAuditLog');
const {
  DOSAGE_FORMS,
  SUPPORTED_ROUTES,
  PRESCRIPTION_LIMITS,
  PAGINATION_LIMITS,
  ALLOWED_SORT_FIELDS,
  AUDIT_ACTIONS,
  SORT_ORDERS,
} = require('../utils/prescriptionConstants');
const {
  normalizeWhitespace,
  normalizeGenericName,
  normalizeDosageForm,
  normalizeAdministrationRoute,
  preserveStrengthDisplay,
  buildModelCatalogueIdentityKey,
} = require('../utils/prescriptionNormalization');
const {
  isPlainObject,
  isValidObjectId,
  isValidCategoryIdentifier,
  isValidMedicineIdentifier,
  isRealBoolean,
  isBoundedString,
  isBoundedArray,
  hasDuplicateNormalizedValues,
  hasForbiddenIdentityDelimiter,
  parseStrictIsoDate,
  isValidDateOrder,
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
  assertValidExternalSession,
  withCatalogueTransaction,
  resolveCatalogueActor,
  recordCatalogueAudit,
  computeFieldDiff,
} = require('../utils/prescriptionServiceHelpers');

const MEDICINE_MUTABLE_FIELDS = [
  'medicineName',
  'genericName',
  'brandName',
  'manufacturer',
  'categoryId',
  'description',
  'dosageForm',
  'customDosageFormDescription',
  'strength',
  'composition',
  'supportedRoutes',
  'otherRouteDescription',
  'generalInstructions',
  'precautions',
  'contraindicationNotes',
  'storageInstructions',
  'prescriptionRequired',
  'isControlledMedicine',
  'referenceSource',
];

const MEDICINE_SERVER_CONTROLLED_FIELDS = [
  '_id',
  'medicineId',
  'normalizedName',
  'normalizedGenericName',
  'catalogueIdentityKey',
  'isActive',
  'createdBy',
  'updatedBy',
  'createdAt',
  'updatedAt',
  'deactivatedBy',
  'deactivatedAt',
  'deactivationReason',
  'lastReviewedBy',
  'lastReviewedAt',
  'catalogueGuardVersion',
];

const IDENTITY_DELIMITER_CHECK_FIELDS = [
  'medicineName',
  'brandName',
  'manufacturer',
  'customDosageFormDescription',
  'strength',
];

function buildMedicineFilterByIdentifier(identifier) {
  if (!isValidMedicineIdentifier(identifier)) {
    throw httpError('Invalid medicine identifier. Expected ObjectId or MED-XXXXXX.', 400);
  }
  const trimmed = String(identifier).trim();
  if (isValidObjectId(trimmed)) {
    return { _id: new mongoose.Types.ObjectId(trimmed) };
  }
  return { medicineId: trimmed.toUpperCase() };
}

function buildCategoryFilterFlexible(identifier) {
  if (!isValidCategoryIdentifier(identifier)) {
    throw httpError('Invalid categoryId. Expected ObjectId or MED-CAT-XXXXXX.', 400);
  }
  const trimmed = String(identifier).trim();
  if (isValidObjectId(trimmed)) {
    return { _id: new mongoose.Types.ObjectId(trimmed) };
  }
  return { categoryId: trimmed.toUpperCase() };
}

function formatMedicineResponse(doc, categoryDoc = null, isAdmin = false) {
  const plain = toPlain(doc);
  if (!plain) return null;

  const resolvedCat = categoryDoc || (isPlainObject(plain.category) ? plain.category : null);
  const categorySummary = resolvedCat
    ? {
        _id: resolvedCat._id,
        categoryId: resolvedCat.categoryId,
        categoryName: resolvedCat.categoryName,
        slug: resolvedCat.slug,
        isActive: resolvedCat.isActive,
      }
    : undefined;

  const out = {
    _id: plain._id,
    medicineId: plain.medicineId,
    medicineName: plain.medicineName,
    genericName: plain.genericName,
    brandName: plain.brandName,
    manufacturer: plain.manufacturer,
    categoryId: resolvedCat ? resolvedCat._id : plain.categoryId,
    ...(categorySummary ? { category: categorySummary } : {}),
    description: plain.description,
    dosageForm: plain.dosageForm,
    customDosageFormDescription: plain.customDosageFormDescription,
    strength: plain.strength,
    composition: Array.isArray(plain.composition)
      ? plain.composition.map((c) => ({
          ingredientName: c.ingredientName,
          strengthDescription: c.strengthDescription,
        }))
      : undefined,
    supportedRoutes: plain.supportedRoutes,
    otherRouteDescription: plain.otherRouteDescription,
    generalInstructions: plain.generalInstructions,
    precautions: plain.precautions,
    contraindicationNotes: plain.contraindicationNotes,
    storageInstructions: plain.storageInstructions,
    prescriptionRequired: plain.prescriptionRequired,
    isControlledMedicine: plain.isControlledMedicine,
    referenceSource: plain.referenceSource,
    isActive: plain.isActive,
  };

  if (isAdmin) {
    out.lastReviewedAt = plain.lastReviewedAt;
    out.lastReviewedBy = plain.lastReviewedBy;
    out.createdBy = plain.createdBy;
    out.updatedBy = plain.updatedBy;
    out.deactivatedAt = plain.deactivatedAt;
    out.deactivatedBy = plain.deactivatedBy;
    out.deactivationReason = plain.deactivationReason;
    out.createdAt = plain.createdAt;
    out.updatedAt = plain.updatedAt;
  }

  return out;
}

function validateMedicineInput(payload, { isUpdate = false } = {}) {
  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: MEDICINE_MUTABLE_FIELDS,
    serverControlledFields: MEDICINE_SERVER_CONTROLLED_FIELDS,
    context: isUpdate ? 'updateMedicine payload' : 'createMedicine payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (isUpdate) {
    const hasAny = MEDICINE_MUTABLE_FIELDS.some(
      (f) => Object.prototype.hasOwnProperty.call(payload, f) && payload[f] !== undefined
    );
    if (!hasAny) throw httpError('At least one editable medicine field is required.', 400);
  } else {
    for (const reqField of ['medicineName', 'categoryId', 'dosageForm', 'strength', 'supportedRoutes']) {
      if (payload[reqField] === undefined) {
        throw httpError(`${reqField} is required.`, 400);
      }
    }
  }

  for (const field of IDENTITY_DELIMITER_CHECK_FIELDS) {
    if (payload[field] !== undefined && hasForbiddenIdentityDelimiter(payload[field])) {
      throw httpError(
        `${field} cannot contain the reserved '|' delimiter character used in catalogue identity keys.`,
        400
      );
    }
  }

  if (
    payload.medicineName !== undefined &&
    !isBoundedString(payload.medicineName, {
      min: PRESCRIPTION_LIMITS.MEDICINE_NAME_MIN,
      max: PRESCRIPTION_LIMITS.MEDICINE_NAME_MAX,
    })
  ) {
    throw httpError(
      `medicineName must be a string with ${PRESCRIPTION_LIMITS.MEDICINE_NAME_MIN}-${PRESCRIPTION_LIMITS.MEDICINE_NAME_MAX} non-empty characters.`,
      400
    );
  }

  if (
    payload.strength !== undefined &&
    !isBoundedString(payload.strength, {
      min: PRESCRIPTION_LIMITS.STRENGTH_MIN,
      max: PRESCRIPTION_LIMITS.STRENGTH_MAX,
    })
  ) {
    throw httpError(
      `strength must be a non-empty string up to ${PRESCRIPTION_LIMITS.STRENGTH_MAX} characters.`,
      400
    );
  }

  if (payload.categoryId !== undefined && !isValidCategoryIdentifier(payload.categoryId)) {
    throw httpError('categoryId must be a valid MongoDB ObjectId or MED-CAT-XXXXXX.', 400);
  }

  if (payload.dosageForm !== undefined) {
    const normForm = normalizeDosageForm(payload.dosageForm);
    if (typeof payload.dosageForm !== 'string' || !DOSAGE_FORMS.includes(normForm)) {
      throw httpError(`dosageForm must be one of: ${DOSAGE_FORMS.join(', ')}.`, 400);
    }
  }

  if (payload.supportedRoutes !== undefined) {
    if (
      !isBoundedArray(payload.supportedRoutes, {
        min: PRESCRIPTION_LIMITS.MIN_SUPPORTED_ROUTES,
        max: PRESCRIPTION_LIMITS.MAX_SUPPORTED_ROUTES,
      })
    ) {
      throw httpError(
        `supportedRoutes must contain between ${PRESCRIPTION_LIMITS.MIN_SUPPORTED_ROUTES} and ${PRESCRIPTION_LIMITS.MAX_SUPPORTED_ROUTES} routes.`,
        400
      );
    }
    for (const r of payload.supportedRoutes) {
      if (typeof r !== 'string' || !SUPPORTED_ROUTES.includes(normalizeAdministrationRoute(r))) {
        throw httpError(`Invalid route in supportedRoutes. Allowed: ${SUPPORTED_ROUTES.join(', ')}.`, 400);
      }
    }
    if (hasDuplicateNormalizedValues(payload.supportedRoutes, normalizeAdministrationRoute)) {
      throw httpError('supportedRoutes cannot contain duplicate routes.', 400);
    }
  }

  if (payload.composition !== undefined) {
    if (!isBoundedArray(payload.composition, { min: 0, max: PRESCRIPTION_LIMITS.MAX_COMPOSITION_INGREDIENTS })) {
      throw httpError(
        `composition must be an array of at most ${PRESCRIPTION_LIMITS.MAX_COMPOSITION_INGREDIENTS} ingredients.`,
        400
      );
    }
    for (let i = 0; i < payload.composition.length; i += 1) {
      const item = payload.composition[i];
      const err = findObjectAllowlistViolation(item, {
        allowedFields: ['ingredientName', 'strengthDescription'],
        context: `composition[${i}]`,
      });
      if (err) throw httpError(err, 400);
      if (
        !isBoundedString(item.ingredientName, {
          min: PRESCRIPTION_LIMITS.INGREDIENT_NAME_MIN,
          max: PRESCRIPTION_LIMITS.INGREDIENT_NAME_MAX,
        }) ||
        !isBoundedString(item.strengthDescription, {
          min: PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MIN,
          max: PRESCRIPTION_LIMITS.INGREDIENT_STRENGTH_MAX,
        })
      ) {
        throw httpError(`composition[${i}] requires bounded ingredientName and strengthDescription strings.`, 400);
      }
    }
  }

  if (payload.prescriptionRequired !== undefined && !isRealBoolean(payload.prescriptionRequired)) {
    throw httpError('prescriptionRequired must be a boolean.', 400);
  }
  if (payload.isControlledMedicine !== undefined && !isRealBoolean(payload.isControlledMedicine)) {
    throw httpError('isControlledMedicine must be a boolean.', 400);
  }

  const optionalBounds = [
    ['genericName', PRESCRIPTION_LIMITS.GENERIC_NAME_MAX],
    ['brandName', PRESCRIPTION_LIMITS.BRAND_NAME_MAX],
    ['manufacturer', PRESCRIPTION_LIMITS.MANUFACTURER_MAX],
    ['description', PRESCRIPTION_LIMITS.MEDICINE_DESCRIPTION_MAX],
    ['customDosageFormDescription', PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX],
    ['otherRouteDescription', PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX],
    ['generalInstructions', PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX],
    ['precautions', PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX],
    ['contraindicationNotes', PRESCRIPTION_LIMITS.MEDICINE_REFERENCE_NOTES_MAX],
    ['storageInstructions', PRESCRIPTION_LIMITS.STORAGE_INSTRUCTIONS_MAX],
    ['referenceSource', PRESCRIPTION_LIMITS.REFERENCE_SOURCE_MAX],
  ];
  for (const [field, maxLen] of optionalBounds) {
    if (
      payload[field] !== undefined &&
      !isBoundedString(payload[field], { min: 0, max: maxLen, allowEmpty: true })
    ) {
      throw httpError(`${field} must be a string up to ${maxLen} characters.`, 400);
    }
  }
}

function validateMergedFormAndRoutes(candidate) {
  if (candidate.dosageForm === 'other') {
    if (
      !isBoundedString(candidate.customDosageFormDescription, {
        min: 1,
        max: PRESCRIPTION_LIMITS.CUSTOM_DOSAGE_FORM_DESC_MAX,
      })
    ) {
      throw httpError('customDosageFormDescription is required when dosageForm is other.', 400);
    }
  }
  if (Array.isArray(candidate.supportedRoutes) && candidate.supportedRoutes.includes('other')) {
    if (
      !isBoundedString(candidate.otherRouteDescription, {
        min: 1,
        max: PRESCRIPTION_LIMITS.OTHER_ROUTE_DESC_MAX,
      })
    ) {
      throw httpError('otherRouteDescription is required when supportedRoutes includes other.', 400);
    }
  }
}

async function resolveAndGuardActiveCategory(categoryIdentifier, session) {
  const catFilter = buildCategoryFilterFlexible(categoryIdentifier);
  const existing = await MedicineCategory.findOne(catFilter).select('_id isActive').session(session);
  if (!existing) {
    throw httpError('Referenced medicine category not found.', 404);
  }
  const guarded = await MedicineCategory.findOneAndUpdate(
    { _id: existing._id, isActive: true },
    { $inc: { catalogueGuardVersion: 1 } },
    { returnDocument: 'after', session }
  );
  if (!guarded) {
    throw httpError('Selected medicine category is inactive.', 409);
  }
  return guarded;
}

/**
 * 1. Create a new Medicine record inside a transaction with shared category concurrency guard and atomic audit.
 */
async function createMedicine(payload, actor, options = {}) {
  validateMedicineInput(payload, { isUpdate: false });

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);
    const activeCategory = await resolveAndGuardActiveCategory(payload.categoryId, session);

    const dosageForm = normalizeDosageForm(payload.dosageForm);
    const supportedRoutes = payload.supportedRoutes.map(normalizeAdministrationRoute);
    const strength = preserveStrengthDisplay(payload.strength);
    const medicineName = normalizeWhitespace(payload.medicineName);
    const genericName = payload.genericName !== undefined ? normalizeWhitespace(payload.genericName) : undefined;
    const brandName = payload.brandName !== undefined ? normalizeWhitespace(payload.brandName) : undefined;
    const manufacturer = payload.manufacturer !== undefined ? normalizeWhitespace(payload.manufacturer) : undefined;
    const customDosageFormDescription =
      dosageForm === 'other' && payload.customDosageFormDescription !== undefined
        ? normalizeWhitespace(payload.customDosageFormDescription)
        : undefined;
    const otherRouteDescription =
      supportedRoutes.includes('other') && payload.otherRouteDescription !== undefined
        ? normalizeWhitespace(payload.otherRouteDescription)
        : undefined;

    validateMergedFormAndRoutes({
      dosageForm,
      customDosageFormDescription,
      supportedRoutes,
      otherRouteDescription,
    });

    const catalogueIdentityKey = buildModelCatalogueIdentityKey({
      medicineName,
      brandName,
      manufacturer,
      dosageForm,
      customDosageFormDescription,
      strength,
    });

    const duplicate = await Medicine.findOne({ catalogueIdentityKey }).select('_id').session(session);
    if (duplicate) {
      throw httpError('A medicine with this exact normalized formulation already exists.', 409);
    }

    const doc = new Medicine({
      medicineName,
      genericName: genericName || undefined,
      brandName: brandName || undefined,
      manufacturer: manufacturer || undefined,
      categoryId: activeCategory._id,
      description: payload.description !== undefined ? normalizeWhitespace(payload.description) : undefined,
      dosageForm,
      customDosageFormDescription,
      strength,
      composition: Array.isArray(payload.composition)
        ? payload.composition.map((c) => ({
            ingredientName: normalizeWhitespace(c.ingredientName),
            strengthDescription: preserveStrengthDisplay(c.strengthDescription),
          }))
        : undefined,
      supportedRoutes,
      otherRouteDescription,
      generalInstructions:
        payload.generalInstructions !== undefined ? normalizeWhitespace(payload.generalInstructions) : undefined,
      precautions: payload.precautions !== undefined ? normalizeWhitespace(payload.precautions) : undefined,
      contraindicationNotes:
        payload.contraindicationNotes !== undefined ? normalizeWhitespace(payload.contraindicationNotes) : undefined,
      storageInstructions:
        payload.storageInstructions !== undefined ? normalizeWhitespace(payload.storageInstructions) : undefined,
      prescriptionRequired:
        payload.prescriptionRequired !== undefined ? payload.prescriptionRequired : true,
      isControlledMedicine:
        payload.isControlledMedicine !== undefined ? payload.isControlledMedicine : false,
      referenceSource:
        payload.referenceSource !== undefined ? normalizeWhitespace(payload.referenceSource) : undefined,
      normalizedGenericName: genericName ? normalizeGenericName(genericName) : undefined,
      isActive: true,
      createdBy: verifiedActor._id,
      updatedBy: verifiedActor._id,
    });

    await doc.save({ session });

    const formatted = formatMedicineResponse(doc, activeCategory, true);
    await recordCatalogueAudit(
      {
        entityType: 'Medicine',
        entityId: doc._id,
        action: 'create',
        actor: verifiedActor,
        changedFields: ['medicineName', 'categoryId', 'dosageForm', 'strength', 'supportedRoutes', 'isActive'],
        newValues: formatted,
      },
      session
    );

    return formatted;
  }, options.session);
}

async function queryMedicinesWithPipeline(query, verifiedActor, { forceActiveOnly = false, lockedCategoryObjectId = null } = {}) {
  const isAdmin = verifiedActor.role === 'admin';
  const enforceActive = forceActiveOnly || !isAdmin;

  const pageCheck = validatePaginationParams(query, {
    defaultLimit: PAGINATION_LIMITS.DEFAULT_CATALOGUE_LIMIT,
  });
  if (!pageCheck.valid) throw httpError(pageCheck.message, 400);

  const sortCheck = validateSortParams(query, ALLOWED_SORT_FIELDS.MEDICINE, {
    defaultSortBy: 'medicineName',
    defaultSortOrder: 'asc',
  });
  if (!sortCheck.valid) throw httpError(sortCheck.message, 400);

  const searchCheck = validateSafeSearchQuery(query.search);
  if (!searchCheck.valid) throw httpError(searchCheck.message, 400);

  const medMatch = {};

  if (query.isActive !== undefined) {
    const activeBool =
      query.isActive === true || query.isActive === 'true'
        ? true
        : query.isActive === false || query.isActive === 'false'
          ? false
          : null;
    if (activeBool === null) throw httpError('isActive filter must be true or false.', 400);
    if (enforceActive && activeBool === false) {
      throw httpError('Inactive medicine records cannot be accessed in this view.', 403);
    }
    medMatch.isActive = activeBool;
  } else if (enforceActive) {
    medMatch.isActive = true;
  }

  if (lockedCategoryObjectId) {
    medMatch.categoryId = lockedCategoryObjectId;
  } else if (query.categoryId !== undefined) {
    const catFilter = buildCategoryFilterFlexible(query.categoryId);
    const catDoc = await MedicineCategory.findOne(catFilter).select('_id isActive').lean();
    if (!catDoc || (enforceActive && catDoc.isActive !== true)) {
      return {
        medicines: [],
        pagination: {
          page: pageCheck.page,
          limit: pageCheck.limit,
          totalRecords: 0,
          totalPages: 0,
        },
      };
    }
    medMatch.categoryId = catDoc._id;
  }

  if (query.dosageForm !== undefined) {
    const form = normalizeDosageForm(query.dosageForm);
    if (typeof query.dosageForm !== 'string' || !DOSAGE_FORMS.includes(form)) {
      throw httpError(`dosageForm must be one of: ${DOSAGE_FORMS.join(', ')}.`, 400);
    }
    medMatch.dosageForm = form;
  }

  if (query.route !== undefined) {
    const route = normalizeAdministrationRoute(query.route);
    if (typeof query.route !== 'string' || !SUPPORTED_ROUTES.includes(route)) {
      throw httpError(`route must be one of: ${SUPPORTED_ROUTES.join(', ')}.`, 400);
    }
    medMatch.supportedRoutes = route;
  }

  if (query.prescriptionRequired !== undefined) {
    const reqBool =
      query.prescriptionRequired === true || query.prescriptionRequired === 'true'
        ? true
        : query.prescriptionRequired === false || query.prescriptionRequired === 'false'
          ? false
          : null;
    if (reqBool === null) throw httpError('prescriptionRequired filter must be true or false.', 400);
    medMatch.prescriptionRequired = reqBool;
  }

  if (query.isControlledMedicine !== undefined) {
    const ctrlBool =
      query.isControlledMedicine === true || query.isControlledMedicine === 'true'
        ? true
        : query.isControlledMedicine === false || query.isControlledMedicine === 'false'
          ? false
          : null;
    if (ctrlBool === null) throw httpError('isControlledMedicine filter must be true or false.', 400);
    medMatch.isControlledMedicine = ctrlBool;
  }

  if (searchCheck.value) {
    const regex = { $regex: escapeRegex(searchCheck.value), $options: 'i' };
    medMatch.$or = [
      { medicineId: regex },
      { medicineName: regex },
      { genericName: regex },
      { brandName: regex },
      { manufacturer: regex },
      { strength: regex },
    ];
  }

  const sortDir = sortCheck.sortOrder === 'desc' ? -1 : 1;
  const sortStage = { [sortCheck.sortBy]: sortDir, _id: sortDir };

  const pipeline = [
    { $match: medMatch },
    {
      $lookup: {
        from: 'medicinecategories',
        localField: 'categoryId',
        foreignField: '_id',
        as: 'category',
      },
    },
    { $unwind: '$category' },
  ];

  // Enforce active-category filtering inside MongoDB BEFORE pagination counting and slicing
  if (enforceActive) {
    pipeline.push({ $match: { 'category.isActive': true } });
  }

  pipeline.push({
    $facet: {
      total: [{ $count: 'count' }],
      items: [
        { $sort: sortStage },
        { $skip: pageCheck.skip },
        { $limit: pageCheck.limit },
        {
          $project: {
            normalizedName: 0,
            normalizedGenericName: 0,
            catalogueIdentityKey: 0,
            catalogueGuardVersion: 0,
            __v: 0,
            'category.normalizedName': 0,
            'category.catalogueGuardVersion': 0,
            'category.__v': 0,
          },
        },
      ],
    },
  });

  const [aggResult] = await Medicine.aggregate(pipeline);
  const totalRecords = aggResult?.total?.[0]?.count || 0;
  const items = (aggResult?.items || []).map((doc) => formatMedicineResponse(doc, doc.category, isAdmin));

  return {
    medicines: items,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 2. Search and filter paginated medicines. Dentist view excludes inactive medicines and inactive categories before pagination.
 */
async function getMedicines(query = {}, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: [
      'page',
      'limit',
      'search',
      'categoryId',
      'dosageForm',
      'route',
      'isActive',
      'prescriptionRequired',
      'isControlledMedicine',
      'sortBy',
      'sortOrder',
    ],
    context: 'getMedicines query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  return queryMedicinesWithPipeline(query, verifiedActor, { forceActiveOnly: false });
}

/**
 * 3. Retrieve a single medicine by ObjectId or MED-* identifier with category details.
 */
async function getMedicineById(identifier, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });
  const filter = buildMedicineFilterByIdentifier(identifier);

  const med = await Medicine.findOne(filter)
    .select('-normalizedName -normalizedGenericName -catalogueIdentityKey -catalogueGuardVersion -__v')
    .lean();

  if (!med) {
    throw httpError('Medicine not found.', 404);
  }

  const category = await MedicineCategory.findById(med.categoryId)
    .select('_id categoryId categoryName slug isActive')
    .lean();

  if (verifiedActor.role === 'dentist') {
    if (med.isActive !== true || !category || category.isActive !== true) {
      throw httpError('Medicine not found.', 404);
    }
  }

  return formatMedicineResponse(med, category, verifiedActor.role === 'admin');
}

/**
 * 4. Update Medicine formulation/reference fields atomically. (Admin only; never mutates historical prescription snapshots.)
 */
async function updateMedicine(identifier, payload, actor, options = {}) {
  const filter = buildMedicineFilterByIdentifier(identifier);
  validateMedicineInput(payload, { isUpdate: true });

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);

    const medicine = await Medicine.findOneAndUpdate(
      filter,
      { $inc: { catalogueGuardVersion: 1 } },
      { returnDocument: 'after', session }
    );
    if (!medicine) {
      throw httpError('Medicine not found.', 404);
    }

    const beforePlain = toPlain(medicine);

    let targetCategory;
    if (payload.categoryId !== undefined) {
      targetCategory = await resolveAndGuardActiveCategory(payload.categoryId, session);
      medicine.categoryId = targetCategory._id;
    } else if (medicine.isActive) {
      targetCategory = await resolveAndGuardActiveCategory(medicine.categoryId, session);
    } else {
      targetCategory = await MedicineCategory.findById(medicine.categoryId)
        .select('_id categoryId categoryName slug isActive')
        .session(session);
    }

    if (payload.medicineName !== undefined) medicine.medicineName = normalizeWhitespace(payload.medicineName);
    if (payload.genericName !== undefined) {
      const gn = normalizeWhitespace(payload.genericName);
      medicine.genericName = gn || undefined;
    }
    if (payload.brandName !== undefined) {
      const bn = normalizeWhitespace(payload.brandName);
      medicine.brandName = bn || undefined;
    }
    if (payload.manufacturer !== undefined) {
      const mf = normalizeWhitespace(payload.manufacturer);
      medicine.manufacturer = mf || undefined;
    }
    if (payload.description !== undefined) medicine.description = normalizeWhitespace(payload.description);
    if (payload.dosageForm !== undefined) {
      const nextForm = normalizeDosageForm(payload.dosageForm);
      medicine.dosageForm = nextForm;
      if (nextForm !== 'other' && payload.customDosageFormDescription === undefined) {
        medicine.customDosageFormDescription = undefined;
      }
    }
    if (payload.customDosageFormDescription !== undefined) {
      const desc = normalizeWhitespace(payload.customDosageFormDescription);
      medicine.customDosageFormDescription = desc || undefined;
    }
    if (payload.strength !== undefined) medicine.strength = preserveStrengthDisplay(payload.strength);
    if (payload.composition !== undefined) {
      medicine.composition = payload.composition.map((c) => ({
        ingredientName: normalizeWhitespace(c.ingredientName),
        strengthDescription: preserveStrengthDisplay(c.strengthDescription),
      }));
    }
    if (payload.supportedRoutes !== undefined) {
      const nextRoutes = payload.supportedRoutes.map(normalizeAdministrationRoute);
      medicine.supportedRoutes = nextRoutes;
      if (!nextRoutes.includes('other') && payload.otherRouteDescription === undefined) {
        medicine.otherRouteDescription = undefined;
      }
    }
    if (payload.otherRouteDescription !== undefined) {
      const rDesc = normalizeWhitespace(payload.otherRouteDescription);
      medicine.otherRouteDescription = rDesc || undefined;
    }
    if (payload.generalInstructions !== undefined) {
      medicine.generalInstructions = normalizeWhitespace(payload.generalInstructions);
    }
    if (payload.precautions !== undefined) medicine.precautions = normalizeWhitespace(payload.precautions);
    if (payload.contraindicationNotes !== undefined) {
      medicine.contraindicationNotes = normalizeWhitespace(payload.contraindicationNotes);
    }
    if (payload.storageInstructions !== undefined) {
      medicine.storageInstructions = normalizeWhitespace(payload.storageInstructions);
    }
    if (payload.prescriptionRequired !== undefined) medicine.prescriptionRequired = payload.prescriptionRequired;
    if (payload.isControlledMedicine !== undefined) medicine.isControlledMedicine = payload.isControlledMedicine;
    if (payload.referenceSource !== undefined) medicine.referenceSource = normalizeWhitespace(payload.referenceSource);

    validateMergedFormAndRoutes(medicine);

    const nextIdentityKey = buildModelCatalogueIdentityKey({
      medicineName: medicine.medicineName,
      brandName: medicine.brandName,
      manufacturer: medicine.manufacturer,
      dosageForm: medicine.dosageForm,
      customDosageFormDescription: medicine.customDosageFormDescription,
      strength: medicine.strength,
    });

    if (nextIdentityKey !== beforePlain.catalogueIdentityKey) {
      const duplicate = await Medicine.findOne({
        _id: { $ne: medicine._id },
        catalogueIdentityKey: nextIdentityKey,
      })
        .select('_id')
        .session(session);
      if (duplicate) {
        throw httpError('A medicine with this exact normalized formulation already exists.', 409);
      }
    }

    const afterCandidate = toPlain(medicine);
    const { changedFields, previousValues, newValues } = computeFieldDiff(
      beforePlain,
      afterCandidate,
      MEDICINE_MUTABLE_FIELDS
    );

    if (changedFields.length === 0) {
      return formatMedicineResponse(medicine, targetCategory, true);
    }

    medicine.updatedBy = verifiedActor._id;
    await medicine.save({ session });

    await recordCatalogueAudit(
      {
        entityType: 'Medicine',
        entityId: medicine._id,
        action: 'update',
        actor: verifiedActor,
        changedFields,
        previousValues,
        newValues,
      },
      session
    );

    return formatMedicineResponse(medicine, targetCategory, true);
  }, options.session);
}

/**
 * 5. Activate or deactivate a medicine record cleanly inside a transaction. (Admin only)
 */
async function updateMedicineStatus(identifier, payload, actor, options = {}) {
  const filter = buildMedicineFilterByIdentifier(identifier);

  const allowErr = findObjectAllowlistViolation(payload, {
    allowedFields: ['isActive', 'deactivationReason'],
    serverControlledFields: [
      ...MEDICINE_SERVER_CONTROLLED_FIELDS.filter((f) => f !== 'isActive' && f !== 'deactivationReason'),
      ...MEDICINE_MUTABLE_FIELDS,
    ],
    context: 'updateMedicineStatus payload',
  });
  if (allowErr) throw httpError(allowErr, 400);

  if (!isRealBoolean(payload.isActive)) {
    throw httpError('isActive must be a boolean.', 400);
  }
  if (payload.isActive === true && payload.deactivationReason !== undefined) {
    throw httpError('deactivationReason is only permitted when deactivating a medicine.', 400);
  }
  if (
    payload.deactivationReason !== undefined &&
    !isBoundedString(payload.deactivationReason, {
      min: 1,
      max: PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX,
    })
  ) {
    throw httpError(
      `deactivationReason must be a non-empty string up to ${PRESCRIPTION_LIMITS.DEACTIVATION_REASON_MAX} characters.`,
      400
    );
  }

  return withCatalogueTransaction(async (session) => {
    const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin'] }, session);

    const medicine = await Medicine.findOneAndUpdate(
      filter,
      { $inc: { catalogueGuardVersion: 1 } },
      { returnDocument: 'after', session }
    );
    if (!medicine) {
      throw httpError('Medicine not found.', 404);
    }

    let categoryDoc;
    if (payload.isActive === true) {
      categoryDoc = await resolveAndGuardActiveCategory(medicine.categoryId, session);
    } else {
      categoryDoc = await MedicineCategory.findById(medicine.categoryId)
        .select('_id categoryId categoryName slug isActive')
        .session(session);
    }

    // Idempotent no-op when status already matches
    if (medicine.isActive === payload.isActive) {
      return formatMedicineResponse(medicine, categoryDoc, true);
    }

    const prevStatus = medicine.isActive;
    if (payload.isActive === false) {
      medicine.isActive = false;
      medicine.deactivatedAt = new Date();
      medicine.deactivatedBy = verifiedActor._id;
      medicine.deactivationReason = payload.deactivationReason
        ? normalizeWhitespace(payload.deactivationReason)
        : undefined;
      medicine.updatedBy = verifiedActor._id;
    } else {
      medicine.isActive = true;
      medicine.deactivatedAt = undefined;
      medicine.deactivatedBy = undefined;
      medicine.deactivationReason = undefined;
      medicine.updatedBy = verifiedActor._id;
    }

    await medicine.save({ session });

    await recordCatalogueAudit(
      {
        entityType: 'Medicine',
        entityId: medicine._id,
        action: payload.isActive ? 'activate' : 'deactivate',
        actor: verifiedActor,
        changedFields: ['isActive'],
        previousValues: { isActive: prevStatus },
        newValues: { isActive: medicine.isActive },
        reason: payload.deactivationReason,
      },
      session
    );

    return formatMedicineResponse(medicine, categoryDoc, true);
  }, options.session);
}

/**
 * 6. Active-only clinical medicine selection catalogue (enforces active medicines + active categories).
 */
async function getActiveMedicines(query = {}, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: [
      'page',
      'limit',
      'search',
      'categoryId',
      'dosageForm',
      'route',
      'isActive',
      'prescriptionRequired',
      'isControlledMedicine',
      'sortBy',
      'sortOrder',
    ],
    context: 'getActiveMedicines query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  return queryMedicinesWithPipeline(query, verifiedActor, { forceActiveOnly: true });
}

/**
 * 7. Category-scoped medicine listing supporting ObjectId or MED-CAT-*.
 */
async function getMedicinesByCategory(categoryIdentifier, query = {}, actor) {
  const verifiedActor = await resolveCatalogueActor(actor, { allowedRoles: ['admin', 'dentist'] });
  const catFilter = buildCategoryFilterFlexible(categoryIdentifier);

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: [
      'page',
      'limit',
      'search',
      'dosageForm',
      'route',
      'isActive',
      'prescriptionRequired',
      'isControlledMedicine',
      'sortBy',
      'sortOrder',
    ],
    context: 'getMedicinesByCategory query',
  });
  if (qAllowErr) throw httpError(qAllowErr, 400);

  const category = await MedicineCategory.findOne(catFilter).select('_id isActive').lean();
  if (!category || (verifiedActor.role === 'dentist' && category.isActive !== true)) {
    throw httpError('Medicine category not found.', 404);
  }

  return queryMedicinesWithPipeline(query, verifiedActor, {
    forceActiveOnly: verifiedActor.role === 'dentist',
    lockedCategoryObjectId: category._id,
  });
}

/**
 * 8. Admin-only dynamic catalogue statistics (excludes billing/pharmacy inventory/patient metrics).
 */
async function getMedicineStats(actor) {
  await resolveCatalogueActor(actor, { allowedRoles: ['admin'] });

  const [totalsAgg, categoryAgg, dosageFormAgg] = await Promise.all([
    Medicine.aggregate([
      {
        $group: {
          _id: null,
          totalMedicines: { $sum: 1 },
          activeMedicines: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } },
          inactiveMedicines: { $sum: { $cond: [{ $eq: ['$isActive', false] }, 1, 0] } },
          prescriptionRequiredMedicines: {
            $sum: { $cond: [{ $eq: ['$prescriptionRequired', true] }, 1, 0] },
          },
          controlledMedicines: {
            $sum: { $cond: [{ $eq: ['$isControlledMedicine', true] }, 1, 0] },
          },
        },
      },
    ]),
    Medicine.aggregate([
      {
        $group: {
          _id: '$categoryId',
          totalMedicines: { $sum: 1 },
          activeMedicines: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } },
        },
      },
      {
        $lookup: {
          from: 'medicinecategories',
          localField: '_id',
          foreignField: '_id',
          as: 'cat',
        },
      },
      { $unwind: { path: '$cat', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          _id: 0,
          categoryObjectId: '$_id',
          categoryId: '$cat.categoryId',
          categoryName: '$cat.categoryName',
          categoryActive: '$cat.isActive',
          totalMedicines: 1,
          activeMedicines: 1,
        },
      },
      { $sort: { categoryName: 1, categoryObjectId: 1 } },
    ]),
    Medicine.aggregate([
      {
        $group: {
          _id: '$dosageForm',
          totalMedicines: { $sum: 1 },
          activeMedicines: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } },
        },
      },
      { $project: { _id: 0, dosageForm: '$_id', totalMedicines: 1, activeMedicines: 1 } },
      { $sort: { dosageForm: 1 } },
    ]),
  ]);

  const totals = totalsAgg[0] || {
    totalMedicines: 0,
    activeMedicines: 0,
    inactiveMedicines: 0,
    prescriptionRequiredMedicines: 0,
    controlledMedicines: 0,
  };

  return {
    totalMedicines: totals.totalMedicines,
    activeMedicines: totals.activeMedicines,
    inactiveMedicines: totals.inactiveMedicines,
    prescriptionRequiredMedicines: totals.prescriptionRequiredMedicines,
    controlledMedicines: totals.controlledMedicines,
    classificationNotice:
      'prescriptionRequiredMedicines and controlledMedicines reflect administrative catalogue flags only, not legal prescribing authorization.',
    categoryBreakdown: categoryAgg,
    dosageFormBreakdown: dosageFormAgg,
  };
}

/**
 * 9. Retrieve paginated administrative audit history for a Medicine record. (Admin only)
 */
async function getMedicineAuditHistory(identifier, query = {}, actor) {
  await resolveCatalogueActor(actor, { allowedRoles: ['admin'] });
  const idFilter = buildMedicineFilterByIdentifier(identifier);

  const secIssue = findPayloadSecurityIssue(query);
  if (secIssue) throw httpError(secIssue, 400);

  const qAllowErr = findObjectAllowlistViolation(query, {
    allowedFields: ['page', 'limit', 'action', 'fromDate', 'toDate', 'sortOrder'],
    context: 'getMedicineAuditHistory query',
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
  if (query.fromDate !== undefined && !parseStrictIsoDate(query.fromDate)) {
    throw httpError('fromDate must be a valid ISO 8601 date.', 400);
  }
  if (query.toDate !== undefined && !parseStrictIsoDate(query.toDate)) {
    throw httpError('toDate must be a valid ISO 8601 date.', 400);
  }
  if (query.fromDate !== undefined && query.toDate !== undefined && !isValidDateOrder(query.fromDate, query.toDate)) {
    throw httpError('toDate cannot precede fromDate.', 400);
  }

  const medicine = await Medicine.findOne(idFilter).select('_id medicineId medicineName').lean();
  if (!medicine) {
    throw httpError('Medicine not found.', 404);
  }

  const auditFilter = {
    entityType: 'Medicine',
    entityId: medicine._id,
  };
  if (query.action) auditFilter.action = query.action;
  if (query.fromDate || query.toDate) {
    auditFilter.performedAt = {};
    if (query.fromDate) auditFilter.performedAt.$gte = parseStrictIsoDate(query.fromDate);
    if (query.toDate) auditFilter.performedAt.$lte = parseStrictIsoDate(query.toDate);
  }

  const dir = query.sortOrder === 'asc' ? 1 : -1;
  const [auditLogs, totalRecords] = await Promise.all([
    PrescriptionAuditLog.find(auditFilter)
      .select('_id entityType entityId action performedBy performedByRole performedAt changedFields previousValues newValues reason')
      .sort({ performedAt: dir, _id: dir })
      .skip(pageCheck.skip)
      .limit(pageCheck.limit)
      .lean(),
    PrescriptionAuditLog.countDocuments(auditFilter),
  ]);

  return {
    medicine: { _id: medicine._id, medicineId: medicine.medicineId, medicineName: medicine.medicineName },
    auditLogs,
    pagination: {
      page: pageCheck.page,
      limit: pageCheck.limit,
      totalRecords,
      totalPages: Math.ceil(totalRecords / pageCheck.limit),
    },
  };
}

/**
 * 10. Internal reusable helper for future Step 8.4/8.5 prescription creation & medicine addition.
 * Verifies active dentist actor, active medicine + active category (with atomic write guards when session is supplied),
 * administration route compatibility, and constructs a server-controlled Prescription.medicineSnapshot object.
 */
async function resolveMedicineForPrescription(medicineIdentifier, options = {}) {
  const { actor, session, route } = options || {};
  const idFilter = buildMedicineFilterByIdentifier(medicineIdentifier);

  if (session !== undefined) {
    assertValidExternalSession(session, { requireActiveTransaction: true });
  }

  await resolveCatalogueActor(actor, { allowedRoles: ['dentist'] }, session);

  let foundMedQuery = Medicine.findOne(idFilter);
  if (session) foundMedQuery = foundMedQuery.session(session);
  const existingMed = await foundMedQuery;
  if (!existingMed) {
    throw httpError('Referenced medicine not found.', 404);
  }

  let activeMedicine;
  if (session) {
    activeMedicine = await Medicine.findOneAndUpdate(
      { _id: existingMed._id, isActive: true },
      { $inc: { catalogueGuardVersion: 1 } },
      { returnDocument: 'after', session }
    );
  } else {
    activeMedicine = existingMed.isActive ? existingMed : null;
  }

  if (!activeMedicine) {
    throw httpError('Selected medicine is inactive and cannot be prescribed.', 409);
  }

  let activeCategory;
  if (session) {
    activeCategory = await resolveAndGuardActiveCategory(activeMedicine.categoryId, session);
  } else {
    activeCategory = await MedicineCategory.findById(activeMedicine.categoryId);
    if (!activeCategory) {
      throw httpError('Referenced medicine category not found.', 404);
    }
    if (activeCategory.isActive !== true) {
      throw httpError('Selected medicine belongs to an inactive category.', 409);
    }
  }

  if (route !== undefined) {
    const normalizedRoute = normalizeAdministrationRoute(route);
    if (typeof route !== 'string' || !SUPPORTED_ROUTES.includes(normalizedRoute)) {
      throw httpError(`Invalid administration route. Allowed: ${SUPPORTED_ROUTES.join(', ')}.`, 400);
    }
    if (!Array.isArray(activeMedicine.supportedRoutes) || !activeMedicine.supportedRoutes.includes(normalizedRoute)) {
      throw httpError(
        `Administration route '${normalizedRoute}' is not supported for medicine '${activeMedicine.medicineId}'.`,
        400
      );
    }
  }

  const medicineSnapshot = {
    catalogueMedicineId: activeMedicine.medicineId,
    medicineName: activeMedicine.medicineName,
    ...(activeMedicine.genericName ? { genericName: activeMedicine.genericName } : {}),
    ...(activeMedicine.brandName ? { brandName: activeMedicine.brandName } : {}),
    ...(activeMedicine.manufacturer ? { manufacturer: activeMedicine.manufacturer } : {}),
    categoryName: activeCategory.categoryName,
    dosageForm:
      activeMedicine.dosageForm === 'other' && activeMedicine.customDosageFormDescription
        ? `other (${activeMedicine.customDosageFormDescription})`.slice(0, 60)
        : activeMedicine.dosageForm,
    strength: activeMedicine.strength,
    ...(Array.isArray(activeMedicine.composition) && activeMedicine.composition.length > 0
      ? {
          composition: activeMedicine.composition.map((c) => ({
            ingredientName: c.ingredientName,
            strengthDescription: c.strengthDescription,
          })),
        }
      : {}),
    capturedAt: new Date(),
  };

  return {
    medicine: {
      _id: activeMedicine._id,
      medicineId: activeMedicine.medicineId,
      medicineName: activeMedicine.medicineName,
      categoryId: activeCategory._id,
      supportedRoutes: [...activeMedicine.supportedRoutes],
      prescriptionRequired: activeMedicine.prescriptionRequired,
      isControlledMedicine: activeMedicine.isControlledMedicine,
    },
    category: {
      _id: activeCategory._id,
      categoryId: activeCategory.categoryId,
      categoryName: activeCategory.categoryName,
    },
    medicineSnapshot,
  };
}

module.exports = {
  createMedicine,
  getMedicines,
  getMedicineById,
  updateMedicine,
  updateMedicineStatus,
  getActiveMedicines,
  getMedicinesByCategory,
  getMedicineStats,
  getMedicineAuditHistory,
  resolveMedicineForPrescription,
};
