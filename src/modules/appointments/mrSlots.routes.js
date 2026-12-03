import { Router } from 'express';
import { z } from 'zod';

import { authenticate, requireRole } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler, created, ok } from '../../utils/http.js';
import { idParam, objectId, text } from '../../utils/zod.js';
import { receptionistCan } from '../access/access.service.js';
import { audit } from '../audit/audit.js';
import { DoctorProfile } from '../profiles/profile.models.js';
import { User } from '../users/user.model.js';
import { ACTIVE_STATUSES, Appointment } from './appointment.model.js';
import { isoDate } from './appointments.routes.js';
import { daySlots } from './appointments.service.js';
import { MrSlot } from './mrSlot.model.js';
import { CLOSED_DAY, dayBounds, localMidnight, localParts, outsideHours, toMinutes } from './schedule.js';

/**
 * Doctor Slot Management (1 Dec 2026): a doctor (or a receptionist allowed
 * to book for them) sets MR time windows for a date — any start and end
 * time, with how many MR appointments each takes — or marks the date as a
 * day off. Without either, the weekly MR hours apply.
 */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const capacity = z.coerce.number().int().min(1).max(100);
const windowBody = z
  .object({ from: hhmm, to: hhmm, capacity, note: text(200) })
  .refine((b) => toMinutes(b.from) < toMinutes(b.to), { message: 'End time must be after start time', path: ['to'] });

const createBody = z.object({ doctorId: objectId.optional(), date: isoDate }).and(windowBody);
const dayOffBody = z.object({ doctorId: objectId.optional(), date: isoDate, off: z.boolean() });

export const mrSlotsRouter = Router();
mrSlotsRouter.use(authenticate, requireRole('doctor', 'receptionist', 'admin'));

/** The doctor whose windows `actor` may change. */
async function doctorFor(actor, doctorId) {
  const id = actor.role === 'doctor' ? actor.id : doctorId;
  if (!id) throw ApiError.badRequest('doctorId is required', undefined, 'VALIDATION_ERROR');
  if (actor.role === 'doctor' && doctorId && doctorId !== actor.id) throw ApiError.forbidden();
  if (actor.role === 'receptionist' && !(await receptionistCan(actor._id, id, 'book'))) {
    throw ApiError.forbidden('You are not allowed to manage this doctor\'s slots', 'BOOK_FORBIDDEN');
  }
  if (!(await User.exists({ _id: id, role: 'doctor', status: 'active' }))) throw ApiError.notFound('Doctor not found', 'DOCTOR_NOT_FOUND');
  return id;
}

function assertEditableDate(date) {
  const today = localParts(new Date()).dateStr;
  if (date < today) throw ApiError.unprocessable('Past dates cannot be changed', 'DATE_IN_PAST');
  if (localParts(localMidnight(date)).day === CLOSED_DAY) {
    throw ApiError.unprocessable('MR appointments cannot be booked on Sundays', 'SUNDAY_CLOSED');
  }
}

/** Slots may only be set while the doctor is available, inside their registered MR days and hours (3 Dec 2026). */
async function assertWithinProfile(doctor, date, w) {
  const profile = await DoctorProfile.findOne({ user: doctor }).select('availability mrCall').lean();
  if (profile?.availability === 'unavailable') {
    throw ApiError.unprocessable('Not Available: set yourself as Available before adding slots.', 'DOCTOR_UNAVAILABLE');
  }
  if (outsideHours(profile, date, w)) {
    throw ApiError.unprocessable('This time is outside the MR days and hours in your profile.', 'OUTSIDE_HOURS');
  }
}

const span = (w) => [toMinutes(w.from), toMinutes(w.to)];
const overlaps = (a, b) => span(a)[0] < span(b)[1] && span(b)[0] < span(a)[1];

/** Windows of the date other than `exceptId` (day-off markers excluded). */
const others = (doctor, date, exceptId) => MrSlot.find({ doctor, date, closed: false, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();

async function assertNoOverlap(doctor, date, w, exceptId) {
  if ((await others(doctor, date, exceptId)).some((o) => overlaps(o, w))) {
    throw ApiError.conflict('This time overlaps another slot on the same day', 'SLOT_OVERLAP');
  }
}

/** Active appointments of the date: [{ startAt, minutes }] in local minutes. */
async function bookingsOn(doctor, date) {
  const { start, end } = dayBounds(date);
  const list = await Appointment.find({ doctor, status: { $in: ACTIVE_STATUSES }, startAt: { $gte: start, $lt: end } }).select('startAt').lean();
  return list.map((a) => localParts(a.startAt).minutes);
}

/**
 * Throws when the new windows of a date would leave an active appointment
 * outside every window, or put more in a window than it takes.
 */
async function assertKeepsBookings(doctor, date, windows) {
  const minutes = await bookingsOn(doctor, date);
  if (!minutes.length) return;
  const homeless = minutes.some((m) => !windows.some((w) => m >= toMinutes(w.from) && m < toMinutes(w.to)));
  const over = windows.some((w) => w.capacity && minutes.filter((m) => m >= toMinutes(w.from) && m < toMinutes(w.to)).length > w.capacity);
  if (homeless || over) {
    throw ApiError.conflict(
      'MR appointments are already booked at these times. Cancel or reschedule them first.',
      'SLOT_HAS_REQUESTS',
    );
  }
}

/**
 * Adding the first own window of a date replaces the weekly MR hours, so the
 * bookings already made in those hours must fit the new windows.
 */
async function firstWindowCheck(doctor, date, next) {
  const existing = await others(doctor, date);
  await assertKeepsBookings(doctor, date, [...existing, next]);
}

const day = (actor, doctor, date) => daySlots(actor, doctor, date);

mrSlotsRouter.post(
  '/',
  validate({ body: createBody }),
  asyncHandler(async (req, res) => {
    const doctor = await doctorFor(req.user, req.body.doctorId);
    const { date, from, to, capacity: cap, note } = req.body;
    assertEditableDate(date);
    await assertWithinProfile(doctor, date, { from, to });
    await assertNoOverlap(doctor, date, { from, to });
    await firstWindowCheck(doctor, date, { from, to, capacity: cap });
    // A new window reopens a day that was marked off.
    await MrSlot.deleteMany({ doctor, date, closed: true });
    const slot = await MrSlot.create({ doctor, date, from, to, capacity: cap, note, createdBy: { user: req.user._id, role: req.user.role } });
    await audit({ actor: req.user, action: 'mr_slot.created', module: 'appointments', entityType: 'MrSlot', entityId: slot._id, after: { date, from, to, capacity: cap }, req });
    return created(res, await day(req.user, doctor, date));
  }),
);

mrSlotsRouter.put(
  '/:id',
  validate({ params: idParam, body: windowBody }),
  asyncHandler(async (req, res) => {
    const slot = await MrSlot.findById(req.params.id);
    if (!slot || slot.closed) throw ApiError.notFound('Slot not found', 'SLOT_NOT_FOUND');
    const doctor = await doctorFor(req.user, slot.doctor.toString());
    assertEditableDate(slot.date);
    const { from, to, capacity: cap, note } = req.body;
    await assertWithinProfile(doctor, slot.date, { from, to });
    await assertNoOverlap(doctor, slot.date, { from, to }, slot._id);
    await assertKeepsBookings(doctor, slot.date, [...(await others(doctor, slot.date, slot._id)), { from, to, capacity: cap }]);
    const before = { from: slot.from, to: slot.to, capacity: slot.capacity };
    Object.assign(slot, { from, to, capacity: cap, note });
    await slot.save();
    await audit({ actor: req.user, action: 'mr_slot.updated', module: 'appointments', entityType: 'MrSlot', entityId: slot._id, before, after: { from, to, capacity: cap }, req });
    return ok(res, await day(req.user, doctor, slot.date));
  }),
);

mrSlotsRouter.delete(
  '/:id',
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    const slot = await MrSlot.findById(req.params.id);
    if (!slot || slot.closed) throw ApiError.notFound('Slot not found', 'SLOT_NOT_FOUND');
    const doctor = await doctorFor(req.user, slot.doctor.toString());
    assertEditableDate(slot.date);
    const rest = await others(doctor, slot.date, slot._id);
    // Deleting the last window would bring back the weekly hours: keep the
    // day closed instead, so a deleted slot really is gone.
    if (rest.length) await assertKeepsBookings(doctor, slot.date, rest);
    else if ((await bookingsOn(doctor, slot.date)).length) await assertKeepsBookings(doctor, slot.date, []);
    await slot.deleteOne();
    if (!rest.length) await MrSlot.create({ doctor, date: slot.date, closed: true, createdBy: { user: req.user._id, role: req.user.role } });
    await audit({ actor: req.user, action: 'mr_slot.deleted', module: 'appointments', entityType: 'MrSlot', entityId: slot._id, before: { date: slot.date, from: slot.from, to: slot.to }, req });
    return ok(res, await day(req.user, doctor, slot.date));
  }),
);

/**
 * Day off on (no MR appointments that date) or off again (back to the
 * weekly MR hours; the date's own windows are removed).
 */
mrSlotsRouter.post(
  '/day-off',
  validate({ body: dayOffBody }),
  asyncHandler(async (req, res) => {
    const doctor = await doctorFor(req.user, req.body.doctorId);
    const { date, off } = req.body;
    assertEditableDate(date);
    if (off) {
      await assertKeepsBookings(doctor, date, []);
      await MrSlot.deleteMany({ doctor, date });
      await MrSlot.create({ doctor, date, closed: true, createdBy: { user: req.user._id, role: req.user.role } });
    } else {
      const profile = await DoctorProfile.findOne({ user: doctor }).select('mrCall').lean();
      const mc = profile?.mrCall;
      if (mc?.from && mc?.to) await assertKeepsBookings(doctor, date, [{ from: mc.from, to: mc.to, capacity: mc.maxPerDay }]);
      await MrSlot.deleteMany({ doctor, date });
    }
    await audit({ actor: req.user, action: off ? 'mr_slot.day_off' : 'mr_slot.day_on', module: 'appointments', entityType: 'User', entityId: doctor, after: { date }, req });
    return ok(res, await day(req.user, doctor, date));
  }),
);
