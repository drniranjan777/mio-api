import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import PDFDocument from 'pdfkit';

import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';
import { grantedDoctorIds } from '../access/access.service.js';
import { Appointment } from '../appointments/appointment.model.js';
import { dayBounds, formatTime, localParts } from '../appointments/schedule.js';
import { McLEntry } from '../mcl/mcl.model.js';
import { DoctorProfile, MrProfile } from '../profiles/profile.models.js';
import { User } from '../users/user.model.js';

const { ObjectId } = mongoose.Types;
const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const MAX_ROWS = 2000;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Any of the chosen values, ignoring case; a single string still works (30 Nov 2026). */
const anyOf = (v) => ({ $in: [].concat(v).map((x) => new RegExp(`^${escapeRegex(x)}$`, 'i')) });

/**
 * Report catalogue, in the order the apps list them. `audience` decides who
 * may run it; `adminOnly` reports are hidden from that audience in the apps
 * but stay in the panel. Corrections of 15 Nov 2026: the five doctor /
 * receptionist and five MR ("My MCL") reports below replaced the earlier
 * ones in the apps, which are now panel-only.
 */
export const REPORTS = Object.freeze({
  // Doctor / receptionist reports
  'mr-month-visits': { audience: 'doctor', title: 'MR-Month-No of Visits & Date of visits' },
  'mr-month-top': { audience: 'doctor', title: 'MR-Month-Highest no of Visits' },
  'month-company-division-mr': { audience: 'doctor', title: 'Month-Company-Division-MR wise Visit Summary' },
  'company-type-mr': { audience: 'doctor', title: 'Company Type Wise-MR Visit Report' },
  'status-wise-mr': { audience: 'doctor', title: 'Appointment Status Wise-MR Report' },
  // MR reports ("My MCL")
  'doctor-month-visits': { audience: 'mr', title: 'Month-Doctor-No of Visits & Date of visits' },
  'mcl-summary': { audience: 'mr', title: 'Month-MY MCL Visit Report Summary' },
  'mcl-missed': { audience: 'mr', title: 'Month-MY MCL Missed Calls Report' },
  'date-doctors-met': { audience: 'mr', title: 'Month-Date Wise – No of Doctors Met' },
  'doctor-month-status': { audience: 'mr', title: 'Month-Doctor-Appointment Status Report' },
  // Earlier reports, panel only
  'company-visits': { audience: 'doctor', adminOnly: true, title: 'Company Visit Reports' },
  compliance: { audience: 'doctor', adminOnly: true, title: 'Appointment Compliance Reports' },
  'time-management': { audience: 'doctor', adminOnly: true, title: 'Doctor Time Management Reports' },
  monitoring: { audience: 'doctor', adminOnly: true, title: 'Appointment Monitoring Reports' },
  'mr-wise': { audience: 'doctor', adminOnly: true, title: 'Other Reports — MR-Wise Visits' },
  'visit-frequency': { audience: 'mr', adminOnly: true, title: 'MR Wise Date-Wise Visit Frequency Report' },
  'company-summary': { audience: 'mr', adminOnly: true, title: 'Company & Employee-Wise Visit Summary Report' },
  'monthly-visit-dates': { audience: 'mr', adminOnly: true, title: 'Monthly Employee-Wise Total Visit Dates Report' },
  'confirmation-cancellation': { audience: 'mr', adminOnly: true, title: 'Appointment Confirmation & MR Cancellation Report' },
  'high-visit': { audience: 'mr', adminOnly: true, title: 'Company & Division-Wise High Visit MR Report' },
  performance: { audience: 'mr', adminOnly: true, title: 'MR Visit Performance & Activity Report' },
  'doctor-visits': { audience: 'mr', adminOnly: true, title: 'Doctor Visit Details Report' },
});

const audienceOf = (role) => (role === 'mr' ? 'mr' : role === 'admin' ? 'any' : 'doctor');

/** The panel also gets each report's audience, so it can group the list. */
export function catalogue(actor) {
  const audience = audienceOf(actor.role);
  return Object.entries(REPORTS)
    .filter(([, r]) => audience === 'any' || (r.audience === audience && !r.adminOnly))
    .map(([type, r]) =>
      audience === 'any' ? { type, title: r.title, audience: r.audience, panelOnly: Boolean(r.adminOnly) } : { type, title: r.title },
    );
}

// ---- Scope & filters ------------------------------------------------------------

function range(query) {
  const shift = (days) => localParts(new Date(Date.now() + days * DAY_MS)).dateStr;
  const from = query.from ?? shift(-30);
  const to = query.to ?? shift(30);
  if (to < from) throw ApiError.badRequest('"To" date must be on or after "From" date', undefined, 'VALIDATION_ERROR');
  const start = dayBounds(from).start;
  const end = dayBounds(to).end;
  if ((end - start) / DAY_MS > MAX_RANGE_DAYS) {
    throw ApiError.badRequest(`Reports cover at most ${MAX_RANGE_DAYS} days`, undefined, 'VALIDATION_ERROR');
  }
  return { from, to, start, end };
}

/** Base Mongo filter: what this user is allowed to see, never widened by the query. */
async function scopeFilter(actor, query) {
  const filter = {};
  if (actor.role === 'mr') filter.mr = actor._id;
  if (actor.role === 'doctor') filter.doctor = actor._id;
  if (actor.role === 'receptionist') {
    const allowed = await grantedDoctorIds(actor._id);
    if (query.doctorId && !allowed.includes(query.doctorId)) {
      throw ApiError.forbidden('You do not have access to this doctor', 'DOCTOR_FORBIDDEN');
    }
    filter.doctor = { $in: (query.doctorId ? [query.doctorId] : allowed).map((id) => new ObjectId(id)) };
  }
  if (actor.role === 'admin') {
    if (query.doctorId) filter.doctor = new ObjectId(query.doctorId);
    if (query.mrId) filter.mr = new ObjectId(query.mrId);
  }
  if (actor.role === 'mr' && query.doctorId) filter.doctor = new ObjectId(query.doctorId);
  if (['doctor', 'receptionist'].includes(actor.role) && query.mrId) filter.mr = new ObjectId(query.mrId);
  return filter;
}

async function buildFilter(actor, query) {
  const filter = await scopeFilter(actor, query);
  const { start, end, from, to } = range(query);
  filter.startAt = { $gte: start, $lt: end };
  const dates = { from, to, start, end };
  // An MR's reports cover only their own visits, so there is no company choice for them.
  if (query.company && actor.role !== 'mr') filter['visitor.company'] = anyOf(query.company);
  if (query.specialty || query.city || query.state) {
    const pf = {};
    if (query.specialty) pf.specialty = anyOf(query.specialty);
    if (query.city) pf['practice.city'] = new RegExp(`^${escapeRegex(query.city)}$`, 'i');
    // Corrections of 15 Nov 2026: state of the doctor's clinic / hospital.
    if (query.state) pf['practice.state'] = anyOf(query.state);
    const ids = await DoctorProfile.find(pf).distinct('user');
    filter.doctor = filter.doctor ? { $in: ids.filter((id) => matchesDoctor(filter.doctor, id)) } : { $in: ids };
  }
  return { filter, ...dates };
}

function matchesDoctor(current, id) {
  if (current instanceof ObjectId) return current.equals(id);
  if (current?.$in) return current.$in.some((d) => d.toString() === id.toString());
  return current?.toString() === id.toString();
}

/** Dropdown values for the report filter card, limited to the user's own data. */
export async function filterOptions(actor) {
  const base = await scopeFilter(actor, {});
  base.startAt = { $gte: new Date(Date.now() - 365 * DAY_MS) };
  const [companies, mrIds, doctorIds] = await Promise.all([
    actor.role === 'mr' ? [] : Appointment.distinct('visitor.company', base),
    actor.role === 'mr' ? [] : Appointment.distinct('mr', base),
    Appointment.distinct('doctor', base),
  ]);
  const [mrs, doctors, profiles] = await Promise.all([
    User.find({ _id: { $in: mrIds }, status: { $ne: 'deleted' } }).select('name').sort({ name: 1 }).lean(),
    User.find({ _id: { $in: doctorIds }, status: { $ne: 'deleted' } }).select('name').sort({ name: 1 }).lean(),
    DoctorProfile.find({ user: { $in: doctorIds } }).select('specialty practice.city practice.state').lean(),
  ]);
  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    reports: catalogue(actor),
    companies: uniq(companies),
    mrs: mrs.map((u) => ({ id: u._id.toString(), name: u.name })),
    doctors: doctors.map((u) => ({ id: u._id.toString(), name: u.name })),
    specialties: uniq(profiles.map((p) => p.specialty)),
    cities: uniq(profiles.map((p) => p.practice?.city)),
    states: uniq(profiles.map((p) => p.practice?.state)),
  };
}

// ---- Report builders --------------------------------------------------------------

/**
 * Report columns group the newer statuses (1 Dec 2026): a time moved by the
 * doctor's side ("rescheduled") is confirmed, so it counts as approved; a
 * rejected request counts with the cancelled ones, as it always did.
 */
const STATUS_GROUP = { approved: ['approved', 'rescheduled'], cancelled: ['cancelled', 'rejected'] };
const statusIn = (s) => ({ $in: ['$status', STATUS_GROUP[s] ?? [s]] });

const statusCounts = {
  visits: { $sum: 1 },
  approved: { $sum: { $cond: [statusIn('approved'), 1, 0] } },
  pending: { $sum: { $cond: [statusIn('pending'), 1, 0] } },
  completed: { $sum: { $cond: [statusIn('completed'), 1, 0] } },
  cancelled: { $sum: { $cond: [statusIn('cancelled'), 1, 0] } },
};
const statusColumns = [
  ['visits', 'Visits'],
  ['approved', 'Approved'],
  ['pending', 'Pending'],
  ['completed', 'Completed'],
  ['cancelled', 'Cancelled'],
];
/** Mongo `timezone` for the configured local offset, e.g. "+05:30". */
function tz() {
  const off = env.TZ_OFFSET_MINUTES;
  const abs = Math.abs(off);
  return `${off < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const cols = (pairs) => pairs.map(([key, label]) => ({ key, label }));

async function groupBy(filter, id, sort = { visits: -1 }) {
  return Appointment.aggregate([{ $match: filter }, { $group: { _id: id, ...statusCounts } }, { $sort: sort }, { $limit: MAX_ROWS }]);
}

async function namesFor(ids) {
  const users = await User.find({ _id: { $in: ids.filter(Boolean) } }).select('name status').lean();
  return new Map(users.map((u) => [u._id.toString(), u.status === 'deleted' ? 'Former user' : u.name]));
}

/**
 * Doctor details allowed in any report or export: name, specialty,
 * clinic/hospital and city/area. Mobile numbers, dates of birth and marriage
 * dates are never read here, so they cannot leak into a download.
 */
const doctorColumns = [
  ['doctor', 'Doctor Name'],
  ['specialty', 'Specialty'],
  ['clinic', 'Clinic / Hospital'],
  ['city', 'City / Area'],
];

async function doctorDetails(ids) {
  const profiles = await DoctorProfile.find({ user: { $in: ids.filter(Boolean) } })
    .select('user specialty practice.clinicName practice.city')
    .lean();
  return new Map(profiles.map((p) => [p.user.toString(), p]));
}

function doctorCells(id, names, byDoc) {
  const p = byDoc.get(id?.toString());
  return {
    doctor: names.get(id?.toString()) ?? '—',
    specialty: p?.specialty ?? '—',
    clinic: p?.practice?.clinicName ?? '—',
    city: p?.practice?.city ?? '—',
  };
}

// ---- Corrections of 15 Nov 2026 -------------------------------------------------------
//
// A "visit" is an approved or completed appointment; pending and cancelled
// ones are shown in their own columns but never counted as visits.

const VISIT = ['approved', 'rescheduled', 'completed'];
const isVisit = { $in: ['$status', VISIT] };
const monthOf = () => ({ $dateToString: { format: '%Y-%m', date: '$startAt', timezone: tz() } });
const dayOf = () => ({ $dateToString: { format: '%Y-%m-%d', date: '$startAt', timezone: tz() } });
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-11" → "Nov 2026". */
export const monthLabel = (ym) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
/** ["2026-11-24", "2026-11-03"] → "03, 24" (day of the month, in order). */
const dayList = (days) => [...new Set(days)].sort().map((d) => d.slice(8)).join(', ');
const when = (cond) => ({ $sum: { $cond: [cond, 1, 0] } });
const hasStatus = statusIn;

const visitCounts = {
  visits: when(isVisit),
  approved: when(hasStatus('approved')),
  completed: when(hasStatus('completed')),
  pending: when(hasStatus('pending')),
  cancelled: when(hasStatus('cancelled')),
  total: { $sum: 1 },
};
const visitColumns = [
  ['visits', 'Visits'],
  ['approved', 'Approved'],
  ['completed', 'Completed'],
  ['pending', 'Pending'],
  ['cancelled', 'Cancelled'],
  ['total', 'Total Appointments'],
];
/** An MR booked through the app has an id; a walk-in is known by name only. */
const visitorKey = { $ifNull: ['$mr', '$visitor.name'] };
const latestVisitor = {
  name: { $last: '$visitor.name' },
  company: { $last: '$visitor.company' },
  division: { $last: '$visitor.division' },
};
const dash = (v) => (v === null || v === undefined || v === '' ? '—' : v);
const doctorAllowed = (scope, id) => !scope || matchesDoctor(scope, id);

/** An admin runs MR reports across MRs, so those rows also say which MR. */
const perMr = (ctx) => ctx.actor.role === 'admin';
const mrColumn = (ctx) => (perMr(ctx) ? [['mr', 'MR Name']] : []);

/** Months of the period with the end of each (for "in My MCL by then"). */
function monthsIn(from, to) {
  const out = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > last) break;
    const monthEnd = `${key}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    out.push({ key, end: dayBounds(monthEnd < to ? monthEnd : to).end });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Visits per month and MR, with the dates. Shared by the first two doctor reports. */
function mrMonthVisits(filter) {
  return Appointment.aggregate([
    { $match: { ...filter, status: { $in: VISIT } } },
    { $sort: { startAt: 1 } },
    { $group: { _id: { m: monthOf(), who: visitorKey }, ...latestVisitor, visits: { $sum: 1 }, days: { $addToSet: dayOf() } } },
    { $sort: { '_id.m': 1, visits: -1, name: 1 } },
    { $limit: MAX_ROWS },
  ]);
}

/** The MRs whose "My MCL" a report covers, and their entries up to the end of the period. */
async function mclEntries(filter, ctx) {
  let mrIds;
  if (ctx.actor.role === 'mr') mrIds = [ctx.actor._id];
  else if (filter.mr) mrIds = [filter.mr];
  else mrIds = await McLEntry.distinct('mr', { createdAt: { $lt: ctx.end } });
  const entries = await McLEntry.find({ mr: { $in: mrIds }, createdAt: { $lt: ctx.end } })
    .select('mr doctor createdAt')
    .lean();
  return { mrIds, entries: entries.filter((e) => doctorAllowed(filter.doctor, e.doctor)) };
}

const NEW_BUILDERS = {
  async 'mr-month-visits'(filter) {
    const rows = await mrMonthVisits(filter);
    return {
      columns: cols([
        ['month', 'Month'],
        ['mr', 'MR Name'],
        ['company', 'Company'],
        ['division', 'Division'],
        ['visits', 'No. of Visits'],
        ['dates', 'Dates of Visits'],
      ]),
      rows: rows.map((r) => ({
        month: monthLabel(r._id.m),
        mr: dash(r.name),
        company: dash(r.company),
        division: dash(r.division),
        visits: r.visits,
        dates: dayList(r.days),
      })),
    };
  },

  /** MRs ranked by visits within each month; equal visits share a rank. */
  async 'mr-month-top'(filter) {
    const rows = await mrMonthVisits(filter);
    let month = null;
    let rank = 0;
    let previous = null;
    let seen = 0;
    return {
      columns: cols([
        ['month', 'Month'],
        ['rank', 'Rank'],
        ['mr', 'MR Name'],
        ['company', 'Company'],
        ['division', 'Division'],
        ['visits', 'No. of Visits'],
      ]),
      rows: rows.map((r) => {
        if (r._id.m !== month) {
          month = r._id.m;
          seen = 0;
          previous = null;
        }
        seen += 1;
        if (r.visits !== previous) rank = seen;
        previous = r.visits;
        return { month: monthLabel(r._id.m), rank, mr: dash(r.name), company: dash(r.company), division: dash(r.division), visits: r.visits };
      }),
    };
  },

  async 'month-company-division-mr'(filter) {
    const rows = await Appointment.aggregate([
      { $match: filter },
      { $sort: { startAt: 1 } },
      {
        $group: {
          _id: { m: monthOf(), company: '$visitor.company', division: '$visitor.division', who: visitorKey },
          name: { $last: '$visitor.name' },
          ...visitCounts,
        },
      },
      { $sort: { '_id.m': 1, '_id.company': 1, '_id.division': 1, visits: -1, name: 1 } },
      { $limit: MAX_ROWS },
    ]);
    return {
      columns: cols([['month', 'Month'], ['company', 'Company'], ['division', 'Division'], ['mr', 'MR Name'], ...visitColumns]),
      rows: rows.map(({ _id, name, ...r }) => ({
        month: monthLabel(_id.m),
        company: dash(_id.company),
        division: dash(_id.division),
        mr: dash(name),
        ...r,
      })),
    };
  },

  /** Company type comes from the MR's profile (Pharmaceutical, Nutraceutical, …). */
  async 'company-type-mr'(filter) {
    const perVisitor = await Appointment.aggregate([
      { $match: filter },
      { $group: { _id: '$mr', names: { $addToSet: '$visitor.name' }, ...visitCounts } },
    ]);
    const profiles = await MrProfile.find({ user: { $in: perVisitor.map((r) => r._id).filter(Boolean) } })
      .select('user company.type')
      .lean();
    const typeOf = new Map(profiles.map((p) => [p.user.toString(), p.company?.type]));
    const byType = new Map();
    for (const { _id, names, ...counts } of perVisitor) {
      const type = _id ? typeOf.get(_id.toString()) || 'Not given' : 'Walk-in (not on Mio)';
      const t = byType.get(type) ?? { type, mrs: 0, visits: 0, approved: 0, completed: 0, pending: 0, cancelled: 0, total: 0 };
      t.mrs += _id ? 1 : names.length;
      for (const k of Object.keys(counts)) t[k] += counts[k];
      byType.set(type, t);
    }
    return {
      columns: cols([['type', 'Company Type'], ['mrs', 'MRs'], ...visitColumns]),
      rows: [...byType.values()].sort((a, b) => b.visits - a.visits || a.type.localeCompare(b.type)),
    };
  },

  async 'status-wise-mr'(filter) {
    const cancelledBy = (role) => when({ $and: [hasStatus('cancelled'), { $eq: ['$cancel.role', role] }] });
    const rows = await Appointment.aggregate([
      { $match: filter },
      { $sort: { startAt: 1 } },
      {
        $group: {
          _id: visitorKey,
          name: { $last: '$visitor.name' },
          company: { $last: '$visitor.company' },
          approved: when(hasStatus('approved')),
          completed: when(hasStatus('completed')),
          pending: when(hasStatus('pending')),
          cancelledMr: cancelledBy('mr'),
          cancelledDoctor: cancelledBy('doctor'),
          cancelledReceptionist: cancelledBy('receptionist'),
          cancelled: when(hasStatus('cancelled')),
          total: { $sum: 1 },
        },
      },
      { $sort: { total: -1, name: 1 } },
      { $limit: MAX_ROWS },
    ]);
    return {
      columns: cols([
        ['mr', 'MR Name'],
        ['company', 'Company'],
        ['approved', 'Approved'],
        ['completed', 'Completed'],
        ['pending', 'Pending'],
        ['cancelledMr', 'Cancelled by MR'],
        ['cancelledDoctor', 'Cancelled by Doctor'],
        ['cancelledReceptionist', 'Cancelled by Receptionist'],
        ['cancelledOther', 'Cancelled (Admin / System)'],
        ['total', 'Total Appointments'],
      ]),
      rows: rows.map(({ _id, name, company, cancelled, ...r }) => ({
        mr: dash(name),
        company: dash(company),
        ...r,
        cancelledOther: cancelled - r.cancelledMr - r.cancelledDoctor - r.cancelledReceptionist,
      })),
    };
  },

  async 'doctor-month-visits'(filter, ctx) {
    const rows = await Appointment.aggregate([
      { $match: { ...filter, status: { $in: VISIT } } },
      {
        $group: {
          _id: { m: monthOf(), doctor: '$doctor', ...(perMr(ctx) && { mr: '$mr' }) },
          visits: { $sum: 1 },
          days: { $addToSet: dayOf() },
        },
      },
      { $sort: { '_id.m': 1, visits: -1 } },
      { $limit: MAX_ROWS },
    ]);
    const ids = rows.flatMap((r) => [r._id.doctor, r._id.mr]);
    const [names, byDoc] = await Promise.all([namesFor(ids), doctorDetails(ids)]);
    return {
      columns: cols([['month', 'Month'], ...mrColumn(ctx), ...doctorColumns, ['visits', 'No. of Visits'], ['dates', 'Dates of Visits']]),
      rows: rows.map(({ _id, visits, days }) => ({
        month: monthLabel(_id.m),
        ...(perMr(ctx) && { mr: names.get(_id.mr?.toString()) ?? '—' }),
        ...doctorCells(_id.doctor, names, byDoc),
        visits,
        dates: dayList(days),
      })),
    };
  },

  async 'mcl-summary'(filter, ctx) {
    const { mrIds, entries } = await mclEntries(filter, ctx);
    const visits = await Appointment.aggregate([
      { $match: { ...filter, status: { $in: VISIT } } },
      { $group: { _id: { m: monthOf(), mr: '$mr', doctor: '$doctor' }, n: { $sum: 1 } } },
    ]);
    const visited = new Map(visits.map((v) => [`${v._id.m}|${v._id.mr}|${v._id.doctor}`, v.n]));
    const names = perMr(ctx) ? await namesFor(mrIds) : new Map();
    const rows = [];
    for (const month of monthsIn(ctx.from, ctx.to)) {
      for (const mr of mrIds) {
        const mcl = entries.filter((e) => e.mr.equals(mr) && e.createdAt < month.end);
        if (!mcl.length && perMr(ctx)) continue;
        const counts = mcl.map((e) => visited.get(`${month.key}|${mr}|${e.doctor}`) ?? 0);
        const met = counts.filter((n) => n > 0).length;
        rows.push({
          month: monthLabel(month.key),
          ...(perMr(ctx) && { mr: names.get(mr.toString()) ?? '—' }),
          inMcl: mcl.length,
          visited: met,
          notVisited: mcl.length - met,
          visits: counts.reduce((a, n) => a + n, 0),
          coverage: pct(met, mcl.length),
        });
      }
    }
    return {
      columns: cols([
        ['month', 'Month'],
        ...mrColumn(ctx),
        ['inMcl', 'Doctors in My MCL'],
        ['visited', 'Doctors Visited'],
        ['notVisited', 'Not Visited'],
        ['visits', 'Visits to MCL Doctors'],
        ['coverage', 'Coverage %'],
      ]),
      rows: rows.slice(0, MAX_ROWS),
    };
  },

  /** My MCL doctors with no visit in the month, with the last visit before it. */
  async 'mcl-missed'(filter, ctx) {
    const { mrIds, entries } = await mclEntries(filter, ctx);
    const doctorIds = [...new Set(entries.map((e) => e.doctor.toString()))].map((id) => new ObjectId(id));
    const [inPeriod, history] = await Promise.all([
      Appointment.aggregate([
        { $match: filter },
        { $group: { _id: { m: monthOf(), mr: '$mr', doctor: '$doctor' }, visits: when(isVisit), cancelled: when(hasStatus('cancelled')) } },
      ]),
      Appointment.aggregate([
        { $match: { mr: { $in: mrIds }, doctor: { $in: doctorIds }, status: { $in: VISIT }, startAt: { $lt: ctx.end } } },
        { $group: { _id: { m: monthOf(), mr: '$mr', doctor: '$doctor' }, last: { $max: '$startAt' } } },
      ]),
    ]);
    const period = new Map(inPeriod.map((v) => [`${v._id.m}|${v._id.mr}|${v._id.doctor}`, v]));
    const lastVisit = (m, mr, doctor) =>
      history
        .filter((h) => h._id.m < m && h._id.mr.equals(mr) && h._id.doctor.equals(doctor))
        .reduce((a, h) => (!a || h.last > a ? h.last : a), null);
    const [names, byDoc] = await Promise.all([namesFor([...mrIds, ...doctorIds]), doctorDetails(doctorIds)]);
    const rows = [];
    for (const month of monthsIn(ctx.from, ctx.to)) {
      for (const e of entries) {
        if (e.createdAt >= month.end) continue;
        const p = period.get(`${month.key}|${e.mr}|${e.doctor}`);
        if (p?.visits) continue;
        const last = lastVisit(month.key, e.mr, e.doctor);
        rows.push({
          month: monthLabel(month.key),
          ...(perMr(ctx) && { mr: names.get(e.mr.toString()) ?? '—' }),
          ...doctorCells(e.doctor, names, byDoc),
          lastVisit: last ? localParts(last).dateStr : 'Never',
          cancelled: p?.cancelled ?? 0,
        });
      }
    }
    // Rows are built month by month; within a month, by MR then doctor.
    const order = monthsIn(ctx.from, ctx.to).map((m) => monthLabel(m.key));
    rows.sort(
      (a, b) =>
        order.indexOf(a.month) - order.indexOf(b.month) || (a.mr ?? '').localeCompare(b.mr ?? '') || a.doctor.localeCompare(b.doctor),
    );
    return {
      columns: cols([['month', 'Month'], ...mrColumn(ctx), ...doctorColumns, ['lastVisit', 'Last Visit'], ['cancelled', 'Cancelled Bookings']]),
      rows: rows.slice(0, MAX_ROWS),
    };
  },

  async 'date-doctors-met'(filter, ctx) {
    const rows = await Appointment.aggregate([
      { $match: filter },
      {
        $group: {
          _id: { d: dayOf(), ...(perMr(ctx) && { mr: '$mr' }) },
          met: { $addToSet: { $cond: [isVisit, '$doctor', null] } },
          visits: when(isVisit),
          pending: when(hasStatus('pending')),
          cancelled: when(hasStatus('cancelled')),
        },
      },
      { $sort: { '_id.d': 1 } },
      { $limit: MAX_ROWS },
    ]);
    const names = perMr(ctx) ? await namesFor(rows.map((r) => r._id.mr)) : new Map();
    return {
      columns: cols([
        ['month', 'Month'],
        ['date', 'Date'],
        ...mrColumn(ctx),
        ['met', 'No. of Doctors Met'],
        ['visits', 'Visits'],
        ['pending', 'Pending'],
        ['cancelled', 'Cancelled'],
      ]),
      rows: rows.map(({ _id, met, ...r }) => ({
        month: monthLabel(_id.d.slice(0, 7)),
        date: _id.d,
        ...(perMr(ctx) && { mr: names.get(_id.mr?.toString()) ?? '—' }),
        met: met.filter(Boolean).length,
        ...r,
      })),
    };
  },

  async 'doctor-month-status'(filter, ctx) {
    const rows = await Appointment.aggregate([
      { $match: filter },
      { $group: { _id: { m: monthOf(), doctor: '$doctor', ...(perMr(ctx) && { mr: '$mr' }) }, ...visitCounts } },
      { $sort: { '_id.m': 1, total: -1 } },
      { $limit: MAX_ROWS },
    ]);
    const ids = rows.flatMap((r) => [r._id.doctor, r._id.mr]);
    const [names, byDoc] = await Promise.all([namesFor(ids), doctorDetails(ids)]);
    return {
      columns: cols([['month', 'Month'], ...mrColumn(ctx), ...doctorColumns, ...visitColumns]),
      rows: rows.map(({ _id, ...r }) => ({
        month: monthLabel(_id.m),
        ...(perMr(ctx) && { mr: names.get(_id.mr?.toString()) ?? '—' }),
        ...doctorCells(_id.doctor, names, byDoc),
        ...r,
      })),
    };
  },
};

const BUILDERS = {
  ...NEW_BUILDERS,
  async 'visit-frequency'(filter) {
    const rows = await groupBy(filter, { $dateToString: { format: '%Y-%m-%d', date: '$startAt', timezone: tz() } }, { _id: 1 });
    return {
      columns: cols([['date', 'Date'], ...statusColumns]),
      rows: rows.map(({ _id, ...r }) => ({ date: _id, ...r })),
    };
  },

  async 'company-summary'(filter) {
    const rows = await groupBy(filter, '$doctor');
    const [names, byDoc] = await Promise.all([namesFor(rows.map((r) => r._id)), doctorDetails(rows.map((r) => r._id))]);
    return {
      columns: cols([...doctorColumns, ...statusColumns]),
      rows: rows.map(({ _id, ...r }) => ({ ...doctorCells(_id, names, byDoc), ...r })),
    };
  },

  /** One row per visit with the doctor's public practice details only. */
  async 'doctor-visits'(filter) {
    const appts = await Appointment.find(filter).sort({ startAt: 1 }).limit(MAX_ROWS).select('doctor startAt status').lean();
    const ids = appts.map((a) => a.doctor);
    const [names, byDoc] = await Promise.all([namesFor(ids), doctorDetails(ids)]);
    return {
      columns: cols([['date', 'Date'], ['time', 'Time'], ...doctorColumns, ['status', 'Status']]),
      rows: appts.map((a) => ({
        date: localParts(a.startAt).dateStr,
        time: formatTime(a.startAt),
        ...doctorCells(a.doctor, names, byDoc),
        status: a.status[0].toUpperCase() + a.status.slice(1),
      })),
    };
  },

  async 'monthly-visit-dates'(filter) {
    const rows = await Appointment.aggregate([
      { $match: { ...filter, status: { $nin: ['cancelled', 'rejected'] } } },
      {
        $group: {
          _id: {
            m: { $dateToString: { format: '%Y-%m', date: '$startAt', timezone: tz() } },
            d: { $dateToString: { format: '%Y-%m-%d', date: '$startAt', timezone: tz() } },
          },
          n: { $sum: 1 },
        },
      },
      { $group: { _id: '$_id.m', visitDates: { $sum: 1 }, visits: { $sum: '$n' } } },
      { $sort: { _id: 1 } },
    ]);
    return {
      columns: cols([['month', 'Month'], ['visitDates', 'Visit Dates'], ['visits', 'Visits']]),
      rows: rows.map(({ _id, ...r }) => ({ month: _id, ...r })),
    };
  },

  async 'confirmation-cancellation'(filter) {
    const rows = await Appointment.aggregate([
      { $match: filter },
      { $group: { _id: { s: '$status', by: '$cancel.role' }, n: { $sum: 1 } } },
    ]);
    const total = rows.reduce((a, r) => a + r.n, 0);
    const label = (s, by) =>
      s === 'cancelled' ? `Cancelled by ${by === 'mr' ? 'MR' : by ? by[0].toUpperCase() + by.slice(1) : 'system'}` : s[0].toUpperCase() + s.slice(1);
    return {
      columns: cols([['outcome', 'Outcome'], ['count', 'Appointments'], ['share', 'Share %']]),
      rows: rows
        .map((r) => ({ outcome: label(r._id.s, r._id.by), count: r.n, share: pct(r.n, total) }))
        .sort((a, b) => b.count - a.count),
    };
  },

  async 'high-visit'(filter) {
    const rows = await groupBy(filter, { company: '$visitor.company', division: '$visitor.division' });
    return {
      columns: cols([['company', 'Company'], ['division', 'Division'], ...statusColumns]),
      rows: rows.map(({ _id, ...r }) => ({ company: _id.company ?? '—', division: _id.division ?? '—', ...r })),
    };
  },

  async performance(filter) {
    const [totals] = await Appointment.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          ...statusCounts,
          doctors: { $addToSet: '$doctor' },
          days: { $addToSet: { $dateToString: { format: '%Y-%m-%d', date: '$startAt', timezone: tz() } } },
        },
      },
    ]);
    const t = totals ?? { visits: 0, approved: 0, pending: 0, completed: 0, cancelled: 0, doctors: [], days: [] };
    const rows = [
      ['Total appointments', t.visits],
      ['Approved', t.approved],
      ['Pending', t.pending],
      ['Completed visits', t.completed],
      ['Cancelled', t.cancelled],
      ['Distinct doctors', t.doctors.length],
      ['Active days', t.days.length],
      ['Avg. appointments per active day', t.days.length ? Math.round((t.visits / t.days.length) * 10) / 10 : 0],
      ['Completion rate %', pct(t.completed, t.visits - t.cancelled - t.pending)],
      ['Cancellation rate %', pct(t.cancelled, t.visits)],
    ];
    return { columns: cols([['metric', 'Metric'], ['value', 'Value']]), rows: rows.map(([metric, value]) => ({ metric, value })) };
  },

  async 'company-visits'(filter) {
    const rows = await Appointment.aggregate([
      { $match: filter },
      { $group: { _id: '$visitor.company', ...statusCounts, mrs: { $addToSet: '$visitor.name' } } },
      { $sort: { visits: -1 } },
      { $limit: MAX_ROWS },
    ]);
    return {
      columns: cols([['company', 'Company'], ['mrs', 'MRs'], ...statusColumns]),
      rows: rows.map(({ _id, mrs, ...r }) => ({ company: _id ?? '—', mrs: mrs.length, ...r })),
    };
  },

  async compliance(filter) {
    return BUILDERS['confirmation-cancellation'](filter);
  },

  async 'time-management'(filter) {
    const rows = await Appointment.aggregate([
      { $match: { ...filter, status: { $nin: ['cancelled', 'rejected'] } } },
      { $group: { _id: { $hour: { date: '$startAt', timezone: tz() } }, visits: { $sum: 1 }, minutes: { $sum: { $divide: [{ $subtract: ['$endAt', '$startAt'] }, 60000] } } } },
      { $sort: { _id: 1 } },
    ]);
    const hour = (h) => `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:00 ${h < 12 ? 'AM' : 'PM'}`;
    return {
      columns: cols([['slot', 'Time Slot'], ['visits', 'Visits'], ['minutes', 'Minutes Given']]),
      rows: rows.map((r) => ({ slot: `${hour(r._id)} - ${hour((r._id + 1) % 24)}`, visits: r.visits, minutes: Math.round(r.minutes) })),
    };
  },

  async monitoring(filter) {
    const appts = await Appointment.find(filter).sort({ startAt: 1 }).limit(MAX_ROWS).populate('doctor', 'name').lean();
    return {
      columns: cols([
        ['date', 'Date'],
        ['time', 'Time'],
        ['doctor', 'Doctor'],
        ['mr', 'MR'],
        ['company', 'Company'],
        ['status', 'Status'],
        ['bookedBy', 'Booked By'],
        ['lastAction', 'Last Action'],
      ]),
      rows: appts.map((a) => {
        const last = a.history?.at(-1);
        return {
          date: localParts(a.startAt).dateStr,
          time: formatTime(a.startAt),
          doctor: a.doctor?.name ?? '—',
          mr: a.visitor?.name ?? '—',
          company: a.visitor?.company ?? '—',
          status: a.status,
          bookedBy: a.createdBy?.role ?? '—',
          lastAction: last ? `${last.action} (${last.role})` : '—',
        };
      }),
    };
  },

  async 'mr-wise'(filter) {
    const rows = await groupBy(filter, { name: '$visitor.name', company: '$visitor.company' });
    return {
      columns: cols([['mr', 'MR Name'], ['company', 'Company'], ...statusColumns]),
      rows: rows.map(({ _id, ...r }) => ({ mr: _id.name ?? '—', company: _id.company ?? '—', ...r })),
    };
  },
};

export async function runReport(actor, type, query) {
  const def = REPORTS[type];
  if (!def) throw ApiError.notFound('Unknown report', 'REPORT_NOT_FOUND');
  const audience = audienceOf(actor.role);
  if (audience !== 'any' && (def.audience !== audience || def.adminOnly)) {
    throw ApiError.forbidden('This report is not available for your role', 'REPORT_FORBIDDEN');
  }

  const { filter, from, to, start, end } = await buildFilter(actor, query);
  const { columns, rows } = await BUILDERS[type](filter, { actor, from, to, start, end });
  return { type, title: def.title, from, to, generatedAt: new Date(), columns, rows, truncated: rows.length >= MAX_ROWS };
}

/** Quick counters for each report tile (one aggregate for the whole range). */
export async function summary(actor, query) {
  const { filter, from, to } = await buildFilter(actor, query);
  const [t] = await Appointment.aggregate([{ $match: filter }, { $group: { _id: null, ...statusCounts } }]);
  const { _id, ...counts } = t ?? { _id: null, visits: 0, approved: 0, pending: 0, completed: 0, cancelled: 0 };
  return { from, to, ...counts, reports: catalogue(actor) };
}

// ---- PDF ------------------------------------------------------------------------------

const PDF_BRAND = '#0864AC';
const PDF_MARGIN = 36;
const periodLine = (report) => report.period ?? `Period: ${report.from} to ${report.to}`;
/** The main table first, then any extra tables (`report.sheets`, 15 Nov 2026). */
const tablesOf = (report) => [report, ...(report.sheets ?? [])];

/**
 * A4 landscape tables: title, period, repeating blue header row, zebra rows
 * and page numbers. Columns share the width in proportion to their content.
 * Built in memory; callers cap the rows so the size stays bounded.
 */
export function toPdf(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: PDF_MARGIN, bufferPages: true, info: { Title: report.title, Author: 'Mio Doctors' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const width = doc.page.width - PDF_MARGIN * 2;
    const bottom = doc.page.height - PDF_MARGIN - 18;
    const text = (v) => (v === null || v === undefined ? '' : String(v));
    const pad = 4;

    tablesOf(report).forEach((table, t) => {
      if (t > 0) doc.addPage();
      const weights = table.columns.map((c) =>
        Math.min(Math.max(c.label.length, ...table.rows.slice(0, 200).map((r) => text(r[c.key]).length), 6), 40),
      );
      const total = weights.reduce((a, b) => a + b, 0) || 1;
      const widths = weights.map((w) => (w / total) * width);
      const fontSize = table.columns.length > 12 ? 6.5 : table.columns.length > 8 ? 7.5 : 9;

      const rowHeight = (cells, font) => {
        doc.font(font).fontSize(fontSize);
        return Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: widths[i] - pad * 2 }))) + pad * 2;
      };
      const drawRow = (cells, y, { font, fill, color }) => {
        const h = rowHeight(cells, font);
        if (fill) doc.rect(PDF_MARGIN, y, width, h).fill(fill);
        let x = PDF_MARGIN;
        doc.font(font).fontSize(fontSize).fillColor(color);
        cells.forEach((c, i) => {
          doc.text(c, x + pad, y + pad, { width: widths[i] - pad * 2 });
          x += widths[i];
        });
        return y + h;
      };
      const header = table.columns.map((c) => c.label);
      const drawHeader = (y) => drawRow(header, y, { font: 'Helvetica-Bold', fill: PDF_BRAND, color: '#FFFFFF' });

      doc.font('Helvetica-Bold').fontSize(15).fillColor(PDF_BRAND).text(table.title, PDF_MARGIN, PDF_MARGIN);
      doc.font('Helvetica').fontSize(9).fillColor('#555555').text(`${periodLine(report)}    Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
      let y = drawHeader(doc.y + 8);

      if (!table.rows.length) {
        doc.font('Helvetica').fontSize(10).fillColor('#333333').text('No data for this period.', PDF_MARGIN, y + 10);
      }
      table.rows.forEach((r, i) => {
        const cells = table.columns.map((c) => text(r[c.key]));
        if (y + rowHeight(cells, 'Helvetica') > bottom) {
          doc.addPage();
          y = drawHeader(PDF_MARGIN);
        }
        y = drawRow(cells, y, { font: 'Helvetica', fill: i % 2 ? '#F2F7FC' : null, color: '#222222' });
      });
      if (table.truncated) {
        doc.font('Helvetica-Oblique').fontSize(8).fillColor('#555555').text(`Only the first ${table.rows.length} rows are included. Narrow the dates for the rest.`, PDF_MARGIN, y + 6);
      }
    });

    const range = doc.bufferedPageRange();
    for (let p = range.start; p < range.start + range.count; p++) {
      doc.switchToPage(p);
      doc.font('Helvetica').fontSize(8).fillColor('#888888').text(`Mio Doctors · Page ${p + 1} of ${range.count}`, PDF_MARGIN, doc.page.height - PDF_MARGIN, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

// ---- Excel ----------------------------------------------------------------------------

/**
 * Real .xlsx: title + period, bold frozen header with filters, numbers kept
 * as numbers; one worksheet per table. Text is written as plain string cells,
 * which Excel never runs as formulas, so no CSV-style escaping is needed here.
 */
export async function toXlsx(report) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Mio Doctors';
  wb.created = new Date();
  const used = new Set();

  for (const table of tablesOf(report)) {
    // Sheet names: max 31 chars, none of \ / ? * [ ] :, unique.
    let name = table.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    for (let n = 2; used.has(name); n++) name = `${name.slice(0, 28)} ${n}`;
    used.add(name);
    const ws = wb.addWorksheet(name);

    ws.addRow([table.title]).font = { bold: true, size: 14 };
    ws.addRow([periodLine(report), '', `Generated: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`]);
    ws.addRow([]);
    const header = ws.addRow(table.columns.map((c) => c.label));
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0864AC' } };
    });
    for (const row of table.rows) {
      ws.addRow(table.columns.map((c) => {
        const v = row[c.key];
        return typeof v === 'number' ? v : v === null || v === undefined ? '' : String(v);
      }));
    }
    if (table.truncated) ws.addRow([`Only the first ${table.rows.length} rows are included. Narrow the dates for the rest.`]);

    const headerRow = header.number;
    ws.views = [{ state: 'frozen', ySplit: headerRow }];
    if (table.rows.length) {
      ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow + table.rows.length, column: table.columns.length } };
    }
    table.columns.forEach((c, i) => {
      const longest = Math.max(c.label.length, ...table.rows.slice(0, 2000).map((r) => String(r[c.key] ?? '').length));
      ws.getColumn(i + 1).width = Math.min(Math.max(longest + 2, 10), 50);
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
