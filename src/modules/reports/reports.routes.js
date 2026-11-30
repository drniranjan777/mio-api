import { Router } from 'express';
import { z } from 'zod';

import { authenticate, requireRole } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { objectId, text } from '../../utils/zod.js';
import { isoDate } from '../appointments/appointments.routes.js';
import { REPORTS } from './reports.service.js';
import * as reports from './reports.service.js';
import { adminCan } from '../staff/adminAccess.js';

/**
 * One value or several (`?state=A&state=B`): the panel's tick-box filters
 * (Corrections of 30 Nov 2026); the apps still send one.
 */
const oneOrMany = (max) =>
  z
    .union([z.string(), z.array(z.string()).max(50)])
    .optional()
    .transform((v) => {
      const list = (v === undefined ? [] : [].concat(v)).map((s) => s.trim().slice(0, max)).filter(Boolean);
      return list.length ? list : undefined;
    });

const filters = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  company: oneOrMany(120),
  doctorId: objectId.optional(),
  mrId: objectId.optional(),
  specialty: oneOrMany(80),
  city: text(80),
  state: oneOrMany(80),
};

export const reportsRouter = Router();
reportsRouter.use(authenticate, requireRole('mr', 'doctor', 'receptionist', 'admin'), adminCan('reports'));

reportsRouter.get('/filters', asyncHandler(async (req, res) => ok(res, await reports.filterOptions(req.user))));

reportsRouter.get(
  '/summary',
  validate({ query: z.object(filters) }),
  asyncHandler(async (req, res) => ok(res, await reports.summary(req.user, req.query))),
);

reportsRouter.get(
  '/:type',
  validate({
    params: z.object({ type: z.enum(Object.keys(REPORTS)) }),
    // Downloads are Excel or PDF only (UI change list, 11 Oct 2026).
    query: z.object({ ...filters, format: z.enum(['json', 'xlsx', 'pdf']).default('json') }),
  }),
  asyncHandler(async (req, res) => {
    const report = await reports.runReport(req.user, req.params.type, req.query);
    if (req.query.format === 'json') return ok(res, report);
    const base = `${report.type}_${report.from}_${report.to}`;
    res.set('Cache-Control', 'no-store');
    if (req.query.format === 'xlsx') {
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.set('Content-Disposition', `attachment; filename="${base}.xlsx"`);
      return res.send(await reports.toXlsx(report));
    }
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${base}.pdf"`);
    return res.send(await reports.toPdf(report));
  }),
);
