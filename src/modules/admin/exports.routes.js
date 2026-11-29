import { Router } from 'express';
import { z } from 'zod';

import { authenticate, requireRole } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, ok } from '../../utils/http.js';
import { mobile, objectId, text } from '../../utils/zod.js';
import { isoDate } from '../appointments/appointments.routes.js';
import { localParts } from '../appointments/schedule.js';
import { PARTICIPATION } from '../conferences/conference.models.js';
import { toPdf, toXlsx } from '../reports/reports.service.js';
import { adminAccessFor, adminCan } from '../staff/adminAccess.js';
import { USER_STATUS } from '../users/user.model.js';
import * as exportsService from './exports.service.js';

/**
 * Admin downloads (Corrections of 15 Nov 2026). Mounted at /admin/exports.
 * Complete-profile downloads carry mobile numbers and dates of birth, so they
 * are Super Admin only: the role is checked here on every request, never
 * trusted from the panel. Every download is written to the audit log.
 */
export const adminExportsRouter = Router();
adminExportsRouter.use(authenticate, requireRole('admin'));

const superAdminOnly = async (req, _res, next) => {
  try {
    if (!(await adminAccessFor(req.user)).isSuper) {
      throw ApiError.forbidden('Only a Super Admin can download this', 'SUPER_ADMIN_ONLY');
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

const profileFilters = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  state: text(80),
  status: z.enum(USER_STATUS).optional(),
};
const format = (...allowed) => ({ format: z.enum(allowed).default(allowed[0]) });

const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

/** JSON for the panel's preview, or an Excel / PDF file. */
function sendReport(name) {
  return asyncHandler(async (req, res) => {
    const report = req.report;
    await exportsService.auditDownload(req.user, name, req.query, report, req);
    if (req.query.format === 'json') return ok(res, report);
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', MIME[req.query.format]);
    res.set('Content-Disposition', `attachment; filename="${name}_${localParts(new Date()).dateStr}.${req.query.format}"`);
    if (req.query.format === 'xlsx') return res.send(await toXlsx(report));
    const capped = (t) =>
      t.rows.length > exportsService.MAX_PDF_ROWS ? { ...t, rows: t.rows.slice(0, exportsService.MAX_PDF_ROWS), truncated: true } : t;
    return res.send(await toPdf({ ...capped(report), sheets: report.sheets?.map(capped) }));
  });
}
const build = (fn) =>
  asyncHandler(async (req, _res, next) => {
    req.report = await fn(req);
    next();
  });

adminExportsRouter.get(
  '/conference-participation',
  adminCan('conferences'),
  validate({
    query: z.object({
      conferenceId: objectId.optional(),
      status: z.enum(PARTICIPATION).optional(),
      when: z.enum(['upcoming', 'all']).default('upcoming'),
      ...format('xlsx', 'json'),
    }),
  }),
  build(async (req) => exportsService.conferenceParticipation(req.query, { withContacts: (await adminAccessFor(req.user)).isSuper })),
  sendReport('conference-participation'),
);

adminExportsRouter.get(
  '/profiles/:role',
  adminCan('users'),
  superAdminOnly,
  validate({ params: z.object({ role: z.enum(['doctor', 'mr', 'receptionist']) }), query: z.object({ ...profileFilters, ...format('xlsx') }) }),
  build((req) => exportsService.completeProfiles(req.params.role, req.query)),
  (req, res, next) => sendReport(`${req.params.role}-profiles`)(req, res, next),
);

adminExportsRouter.get(
  '/sm-referrals',
  adminCan('reports'),
  validate({ query: z.object({ ...profileFilters, ...format('json', 'xlsx', 'pdf') }) }),
  build((req) => exportsService.smReferralSummary(req.query)),
  sendReport('sm-referrals'),
);

adminExportsRouter.get(
  '/sm-referrals/doctors',
  adminCan('reports'),
  superAdminOnly,
  validate({ query: z.object({ ...profileFilters, sm: mobile.optional(), ...format('xlsx') }) }),
  build((req) => exportsService.smReferralDoctors(req.query)),
  sendReport('sm-referral-doctors'),
);

adminExportsRouter.get(
  '/consultation',
  adminCan('reports'),
  superAdminOnly,
  validate({ query: z.object({ ...profileFilters, ...format('json', 'xlsx', 'pdf') }) }),
  build((req) => exportsService.consultationReport(req.query)),
  sendReport('consultation-fee-patient-flow'),
);
