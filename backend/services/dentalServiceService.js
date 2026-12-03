const mongoose = require('mongoose');
const DentalService = require('../models/DentalService');
const ServiceCategory = require('../models/ServiceCategory');
const Dentist = require('../models/Dentist');
const Appointment = require('../models/Appointment');

function httpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function resolveIdentifier(identifier) {
  return mongoose.Types.ObjectId.isValid(identifier)
    ? { _id: identifier }
    : { $or: [{ serviceId: identifier }, { slug: identifier }] };
}

async function validateCategoryAndDentists(categoryId, assignedDentists = []) {
  if (!mongoose.Types.ObjectId.isValid(categoryId)) throw httpError('categoryId must be a valid ObjectId.', 400);
  const category = await ServiceCategory.findById(categoryId);
  if (!category) throw httpError('Service category not found.', 404);
  if (!category.isActive) throw httpError('Service category is inactive.', 400);

  if (assignedDentists.length) {
    const uniqueIds = [...new Set(assignedDentists.map(String))];
    const dentists = await Dentist.find({
      _id: { $in: uniqueIds },
      isActive: true,
    }).select('_id');
    if (dentists.length !== uniqueIds.length) {
      throw httpError('One or more assigned dentists were not found or are inactive.', 400);
    }
  }
  return category;
}

async function createDentalService(body, performedBy) {
  await validateCategoryAndDentists(body.categoryId, body.assignedDentists || []);
  const existing = await DentalService.findOne({
    categoryId: body.categoryId,
    serviceName: body.serviceName,
  }).collation({ locale: 'en', strength: 2 });
  if (existing) throw httpError('A dental service with this name already exists in the category.', 409);

  const service = await DentalService.create({
    ...body,
    createdBy: performedBy,
    updatedBy: performedBy,
  });
  return service.populate([
    { path: 'categoryId', select: 'categoryId categoryName slug isActive' },
    { path: 'assignedDentists', select: 'dentistId fullName specialization isActive' },
  ]);
}

function buildListFilter(query, publicOnly = false) {
  const filter = {};
  if (publicOnly || query.isActive !== undefined) {
    if (publicOnly) filter.isActive = true;
    else filter.isActive = query.isActive === true || query.isActive === 'true';
  }
  if (query.categoryId) filter.categoryId = query.categoryId;
  if (query.dentistId) filter.assignedDentists = query.dentistId;
  if (query.featured !== undefined) {
    filter.isFeatured = query.featured === true || query.featured === 'true';
  }
  if (query.minPrice !== undefined || query.maxPrice !== undefined) {
    filter.price = {};
    if (query.minPrice !== undefined) filter.price.$gte = Number(query.minPrice);
    if (query.maxPrice !== undefined) filter.price.$lte = Number(query.maxPrice);
  }
  if (query.search) {
    const safe = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { serviceId: { $regex: safe, $options: 'i' } },
      { serviceName: { $regex: safe, $options: 'i' } },
      { shortDescription: { $regex: safe, $options: 'i' } },
      { description: { $regex: safe, $options: 'i' } },
    ];
  }
  return filter;
}

async function listDentalServices(query, publicOnly = false) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10));
  const filter = buildListFilter(query, publicOnly);
  const sortField = ['serviceName', 'price', 'durationMinutes', 'displayOrder', 'createdAt', 'serviceId'].includes(query.sortBy)
    ? query.sortBy
    : 'displayOrder';
  const sort = { [sortField]: query.sortOrder === 'desc' ? -1 : 1 };

  const [services, total] = await Promise.all([
    DentalService.find(filter)
      .populate('categoryId', 'categoryId categoryName slug isActive')
      .populate('assignedDentists', 'dentistId fullName specialization isActive')
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    DentalService.countDocuments(filter),
  ]);
  return {
    services,
    pagination: {
      currentPage: page,
      totalPages: Math.ceil(total / limit),
      totalServices: total,
      limit,
    },
  };
}

async function getDentalService(identifier) {
  const service = await DentalService.findOne(resolveIdentifier(identifier))
    .populate('categoryId', 'categoryId categoryName slug isActive')
    .populate('assignedDentists', 'dentistId fullName specialization isActive')
    .lean();
  if (!service) throw httpError('Dental service not found.', 404);
  return service;
}

async function updateDentalService(identifier, updates, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const service = await DentalService.findOne(resolveIdentifier(identifier)).session(session);
    if (!service) throw httpError('Dental service not found.', 404);

    if (updates.categoryId !== undefined || updates.assignedDentists !== undefined) {
      await validateCategoryAndDentists(
        updates.categoryId || service.categoryId,
        updates.assignedDentists || service.assignedDentists
      );
    }
    if (updates.serviceName && updates.serviceName !== service.serviceName) {
      const duplicate = await DentalService.findOne({
        _id: { $ne: service._id },
        categoryId: updates.categoryId || service.categoryId,
        serviceName: updates.serviceName,
      }).collation({ locale: 'en', strength: 2 }).session(session);
      if (duplicate) throw httpError('A dental service with this name already exists in the category.', 409);
    }

    const allowed = [
      'serviceName', 'categoryId', 'shortDescription', 'description', 'price', 'currency',
      'durationMinutes', 'assignedDentists', 'benefits', 'precautions',
      'aftercareInstructions', 'imageUrl', 'isActive', 'isFeatured', 'displayOrder',
    ];
    for (const key of allowed) {
      if (updates[key] !== undefined) service[key] = updates[key];
    }
    service.updatedBy = performedBy;
    await service.save({ session });
    await session.commitTransaction();
    await service.populate([
      { path: 'categoryId', select: 'categoryId categoryName slug isActive' },
      { path: 'assignedDentists', select: 'dentistId fullName specialization isActive' },
    ]);
    return service;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function updateDentalServiceStatus(identifier, isActive, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const service = await DentalService.findOne(resolveIdentifier(identifier)).session(session);
    if (!service) throw httpError('Dental service not found.', 404);
    service.isActive = isActive;
    service.updatedBy = performedBy;
    await service.save({ session });
    await session.commitTransaction();
    return service;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function updateFeatured(identifier, isFeatured, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const service = await DentalService.findOne(resolveIdentifier(identifier)).session(session);
    if (!service) throw httpError('Dental service not found.', 404);
    service.isFeatured = isFeatured;
    service.updatedBy = performedBy;
    await service.save({ session });
    await session.commitTransaction();
    return service;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function updateDentistAssignments(identifier, assignedDentists, performedBy) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const service = await DentalService.findOne(resolveIdentifier(identifier)).session(session);
    if (!service) throw httpError('Dental service not found.', 404);
    await validateCategoryAndDentists(service.categoryId, assignedDentists);
    service.assignedDentists = [...new Set(assignedDentists.map(String))];
    service.updatedBy = performedBy;
    await service.save({ session });
    await session.commitTransaction();
    return service;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

async function deactivateDentalService(identifier, performedBy) {
  return updateDentalServiceStatus(identifier, false, performedBy);
}

async function getStats() {
  const [totals, byCategory, byFeatured] = await Promise.all([
    DentalService.aggregate([
      { $group: {
        _id: null,
        total: { $sum: 1 },
        active: { $sum: { $cond: ['$isActive', 1, 0] } },
        inactive: { $sum: { $cond: ['$isActive', 0, 1] } },
        averagePrice: { $avg: '$price' },
        averageDurationMinutes: { $avg: '$durationMinutes' },
      } },
    ]),
    DentalService.aggregate([
      { $group: { _id: '$categoryId', count: { $sum: 1 }, active: { $sum: { $cond: ['$isActive', 1, 0] } } } },
      { $lookup: { from: 'servicecategories', localField: '_id', foreignField: '_id', as: 'category' } },
      { $unwind: '$category' },
      { $project: { _id: 0, categoryId: '$category.categoryId', categoryName: '$category.categoryName', count: 1, active: 1 } },
      { $sort: { categoryName: 1 } },
    ]),
    DentalService.aggregate([
      { $group: { _id: '$isFeatured', count: { $sum: 1 } } },
    ]),
  ]);
  const first = totals[0] || {};
  return {
    totalServices: first.total || 0,
    activeServices: first.active || 0,
    inactiveServices: first.inactive || 0,
    averagePrice: first.averagePrice || 0,
    averageDurationMinutes: first.averageDurationMinutes || 0,
    featuredServices: (byFeatured.find((row) => row._id === true) || {}).count || 0,
    servicesByCategory: byCategory,
  };
}

module.exports = {
  createDentalService,
  listDentalServices,
  getDentalService,
  updateDentalService,
  updateDentalServiceStatus,
  updateFeatured,
  updateDentistAssignments,
  deactivateDentalService,
  getStats,
};
