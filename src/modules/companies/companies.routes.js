import { Router } from 'express';
import { z } from 'zod';

import { authenticate, requireRole } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler, created, noContent, ok } from '../../utils/http.js';
import { idParam, pagination, plainText, text } from '../../utils/zod.js';
import { adminCan } from '../staff/adminAccess.js';
import { COMPANY_STATUS } from './company.model.js';
import * as companies from './companies.service.js';

/** Mounted at /companies — the app's Company picker list (any signed-in user). */
export const companiesRouter = Router();
companiesRouter.use(authenticate);
companiesRouter.get('/', asyncHandler(async (_req, res) => ok(res, await companies.activeCompanyNames())));

const fields = { name: plainText(2, 120), status: z.enum(COMPANY_STATUS).optional() };

/** Mounted at /admin/companies — master list managed under Settings permission. */
export const adminCompaniesRouter = Router();
adminCompaniesRouter.use(authenticate, requireRole('admin'), adminCan('settings'));

adminCompaniesRouter.get(
  '/',
  validate({
    query: z.object({
      ...pagination,
      limit: z.coerce.number().int().min(1).max(200).default(50),
      status: z.enum(COMPANY_STATUS).optional(),
      q: text(80),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await companies.listCompanies(req.query);
    return ok(res, items, meta);
  }),
);
adminCompaniesRouter.post(
  '/',
  validate({ body: z.object(fields).strict() }),
  asyncHandler(async (req, res) => created(res, await companies.createCompany(req.user, req.body, req))),
);
adminCompaniesRouter.patch(
  '/:id',
  validate({ params: idParam, body: z.object(fields).partial().strict().refine((b) => Object.keys(b).length > 0, 'Nothing to update') }),
  asyncHandler(async (req, res) => ok(res, await companies.updateCompany(req.user, req.params.id, req.body, req))),
);
adminCompaniesRouter.delete(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await companies.deleteCompany(req.user, req.params.id, req);
    return noContent(res);
  }),
);
