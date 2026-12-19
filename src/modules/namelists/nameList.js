/**
 * Admin-maintained name lists offered in the app's type-ahead pickers
 * (Companies, Divisions). Each list is its own collection with the same
 * shape and rules; this module builds the model, service and routes.
 *
 * - App:   GET  /<path>            active names A–Z (any signed-in user)
 * - Admin: GET/POST /admin/<path>, PATCH/DELETE /admin/<path>/:id
 * Names are unique ignoring case; hidden (inactive) ones stay for history.
 * Profiles and visits store the name as text, so deleting breaks nothing.
 */
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';

import { authenticate, requireRole } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, created, noContent, ok, paging } from '../../utils/http.js';
import { idParam, pagination, plainText, text } from '../../utils/zod.js';
import { audit } from '../audit/audit.js';
import { adminCan } from '../staff/adminAccess.js';

export const NAME_STATUS = Object.freeze(['active', 'inactive']);
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function nameListModel(modelName) {
  const schema = new mongoose.Schema(
    {
      name: { type: String, required: true, trim: true, maxlength: 120 },
      status: { type: String, enum: NAME_STATUS, default: 'active' },
    },
    { timestamps: true },
  );
  schema.index({ name: 1 }, { unique: true, collation: CASE_INSENSITIVE });
  schema.index({ status: 1, name: 1 });
  return mongoose.model(modelName, schema);
}

/**
 * `label` is the singular as shown to people ("company", "HQ name"). Error
 * codes and audit actions are derived from it (COMPANY_EXISTS, hq_name.created);
 * the audit entity type is the model name.
 */
export function nameListService(Model, { label }) {
  const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const CODE = key.toUpperCase();
  const entityType = Model.modelName;
  const Label = label[0].toUpperCase() + label.slice(1);
  const present = (d) => ({ id: d._id.toString(), name: d.name, status: d.status, updatedAt: d.updatedAt });
  const duplicate = (err) => {
    if (err?.code === 11000) throw ApiError.conflict(`This ${label} already exists`, `${CODE}_EXISTS`);
    throw err;
  };
  const notFound = () => ApiError.notFound(`${Label} not found`, `${CODE}_NOT_FOUND`);

  return {
    /** App: active names A–Z (a couple of thousand short strings — sent whole, searched on the phone). */
    async activeNames() {
      const rows = await Model.find({ status: 'active' }).collation(CASE_INSENSITIVE).sort({ name: 1 }).select('name').lean();
      return rows.map((d) => d.name);
    },

    async list(query) {
      const filter = {};
      if (query.status) filter.status = query.status;
      if (query.q) filter.name = new RegExp(escapeRegex(query.q), 'i');
      const { skip, limit, meta } = paging(query);
      const [items, total] = await Promise.all([
        Model.find(filter).collation(CASE_INSENSITIVE).sort({ name: 1 }).skip(skip).limit(limit).lean(),
        Model.countDocuments(filter),
      ]);
      return { items: items.map(present), meta: meta(total) };
    },

    async create(admin, { name, status }, req) {
      const doc = await Model.create({ name, status: status ?? 'active' }).catch(duplicate);
      await audit({ actor: admin, action: `${key}.created`, module: 'settings', entityType, entityId: doc._id, after: { name }, req });
      return present(doc);
    },

    async update(admin, id, body, req) {
      const doc = await Model.findById(id);
      if (!doc) throw notFound();
      const before = { name: doc.name, status: doc.status };
      if (body.name !== undefined) doc.name = body.name;
      if (body.status !== undefined) doc.status = body.status;
      await doc.save().catch(duplicate);
      await audit({ actor: admin, action: `${key}.updated`, module: 'settings', entityType, entityId: doc._id, before, after: body, req });
      return present(doc);
    },

    async remove(admin, id, req) {
      const doc = await Model.findByIdAndDelete(id).lean();
      if (!doc) throw notFound();
      await audit({ actor: admin, action: `${key}.deleted`, module: 'settings', entityType, entityId: id, before: { name: doc.name }, req });
    },

  };
}

/** `{ appRouter, adminRouter }` for a list; admin routes need the Settings permission. */
export function nameListRouters(service) {
  const appRouter = Router();
  appRouter.use(authenticate);
  appRouter.get('/', asyncHandler(async (_req, res) => ok(res, await service.activeNames())));

  const fields = { name: plainText(2, 120), status: z.enum(NAME_STATUS).optional() };
  const adminRouter = Router();
  adminRouter.use(authenticate, requireRole('admin'), adminCan('settings'));
  adminRouter.get(
    '/',
    validate({
      query: z.object({
        ...pagination,
        limit: z.coerce.number().int().min(1).max(200).default(50),
        status: z.enum(NAME_STATUS).optional(),
        q: text(80),
      }),
    }),
    asyncHandler(async (req, res) => {
      const { items, meta } = await service.list(req.query);
      return ok(res, items, meta);
    }),
  );
  adminRouter.post(
    '/',
    validate({ body: z.object(fields).strict() }),
    asyncHandler(async (req, res) => created(res, await service.create(req.user, req.body, req))),
  );
  adminRouter.patch(
    '/:id',
    validate({ params: idParam, body: z.object(fields).partial().strict().refine((b) => Object.keys(b).length > 0, 'Nothing to update') }),
    asyncHandler(async (req, res) => ok(res, await service.update(req.user, req.params.id, req.body, req))),
  );
  adminRouter.delete(
    '/:id',
    validate({ params: idParam }),
    asyncHandler(async (req, res) => {
      await service.remove(req.user, req.params.id, req);
      return noContent(res);
    }),
  );
  return { appRouter, adminRouter };
}

/**
 * Migration helper: inserts names not already present (trimmed, spaces
 * collapsed, repeats ignoring case dropped, `skip` placeholders left out).
 * Returns `{ added: ids, total }` where total counts the distinct names.
 */
export async function seedNames(Model, names, skip = []) {
  await Model.syncIndexes();
  const skipKeys = new Set(skip.map((s) => s.toLowerCase()));
  const existing = new Set((await Model.find().select('name').lean()).map((d) => d.name.toLowerCase()));
  const seen = new Set();
  const fresh = [];
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase();
    if (!name || skipKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    if (!existing.has(key)) fresh.push({ name, status: 'active' });
  }
  const added = fresh.length ? await Model.insertMany(fresh, { ordered: false }) : [];
  return { added: added.map((d) => d._id), total: seen.size };
}
