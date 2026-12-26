import { ApiError } from '../../utils/ApiError.js';
import { paging } from '../../utils/http.js';
import { grantedDoctorIds, receptionistCan } from '../access/access.service.js';
import { ReceptionistAccess } from '../access/receptionistAccess.model.js';
import { audit } from '../audit/audit.js';
import { notify } from '../notifications/notifications.service.js';
import { DoctorProfile, MrProfile } from '../profiles/profile.models.js';
import { publicSocial } from '../profiles/publicSocial.js';
import { User } from '../users/user.model.js';
import { ACTIVE_STATUSES, Appointment, CONFIRMED_STATUSES } from './appointment.model.js';
import { MrSlot } from './mrSlot.model.js';
import { CLOSED_DAY, assertFutureTime, assertMonthOpen, bookingTime, bookingWhen, dayBounds, formatTime, lastBookableDate, localParts, numberedSlots, windowAt, windowsFor } from './schedule.js';

/**
 * Permission names map onto receptionist grants:
 *   view · book · reschedule (also approve/reject/complete) · cancel
 */
const STAFF_ACTION = { approve: 'reschedule', reject: 'reschedule', complete: 'reschedule', reschedule: 'reschedule', cancel: 'cancel' };

const TRANSITIONS = {
  approve: { from: ['pending'], to: 'approved' },
  reject: { from: ['pending'], to: 'rejected' },
  complete: { from: CONFIRMED_STATUSES, to: 'completed' },
  cancel: { from: ACTIVE_STATUSES, to: 'cancelled' },
  reschedule: { from: ACTIVE_STATUSES },
};

const PAST = { approve: 'approved', reject: 'rejected', complete: 'completed', cancel: 'cancelled', reschedule: 'rescheduled' };

const idOf = (v) => (v?._id ?? v)?.toString();

async function loadDoctor(doctorId) {
  const doctor = await User.findOne({ _id: doctorId, role: 'doctor', status: 'active' }).lean();
  if (!doctor) throw ApiError.notFound('Doctor not found', 'DOCTOR_NOT_FOUND');
  const profile = await DoctorProfile.findOne({ user: doctorId }).lean();
  return { doctor, profile };
}

/** Throws unless `actor` may perform `permission` on this appointment. */
async function assertCan(actor, appt, permission) {
  const doctorId = idOf(appt.doctor);
  switch (actor.role) {
    case 'admin':
      return;
    case 'doctor':
      if (doctorId === actor.id) return;
      break;
    case 'mr':
      if (idOf(appt.mr) === actor.id && ['view', 'cancel', 'reschedule'].includes(permission)) return;
      break;
    case 'receptionist':
      if (await receptionistCan(actor._id, doctorId, permission)) return;
      break;
    default:
      break;
  }
  throw ApiError.forbidden('You are not allowed to do this for this appointment', 'APPOINTMENT_FORBIDDEN');
}

/** What the current user may do with an appointment (drives app buttons). */
function capabilities(actor, appt, grantPerms) {
  const active = ACTIVE_STATUSES.includes(appt.status);
  const staff = actor.role === 'admin' || (actor.role === 'doctor' && idOf(appt.doctor) === actor.id);
  const perms = actor.role === 'receptionist' ? (grantPerms?.get(idOf(appt.doctor)) ?? []) : [];
  const own = actor.role === 'mr' && idOf(appt.mr) === actor.id;
  const has = (p) => staff || perms.includes(p);
  return {
    approve: appt.status === 'pending' && has('reschedule'),
    reject: appt.status === 'pending' && has('reschedule'),
    complete: CONFIRMED_STATUSES.includes(appt.status) && has('reschedule'),
    reschedule: active && (has('reschedule') || own),
    cancel: active && (has('cancel') || own),
  };
}

async function grantMapFor(actor) {
  if (actor.role !== 'receptionist') return undefined;
  const grants = await ReceptionistAccess.find({ receptionist: actor._id, status: 'active' }).lean();
  return new Map(grants.map((g) => [g.doctor.toString(), g.permissions]));
}

async function specialtiesFor(doctorIds) {
  const profiles = await DoctorProfile.find({ user: { $in: doctorIds } }).select('user specialty practice.clinicName practice.type practice.address practice.city practice.state practice.pincode practice.gpsLink social').lean();
  return new Map(profiles.map((p) => [p.user.toString(), p]));
}

/** Current company and division of the MRs, by user id. */
async function mrDetailsFor(mrIds) {
  const ids = [...new Set(mrIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await MrProfile.find({ user: { $in: ids } }).select('user company.name division').lean();
  return new Map(rows.map((r) => [r.user.toString(), r]));
}

/**
 * The MR as they are now (Corrections of 26 Dec 2026): a changed name or
 * company shows on earlier bookings too. Walk-ins and deleted accounts keep
 * what was saved with the booking; reports keep the company of the visit.
 */
function currentVisitor(appt, mrs) {
  const saved = appt.visitor ?? {};
  if (!appt.mr?.name || appt.mr.status === 'deleted') return saved;
  const p = mrs?.get(idOf(appt.mr));
  return { ...saved, name: appt.mr.name, company: p?.company?.name || saved.company, division: p?.division || saved.division };
}

function present(appt, actor, { profiles, grants, mrs, detail = false } = {}) {
  const doctor = appt.doctor ?? {};
  const profile = profiles?.get(idOf(doctor));
  const out = {
    id: appt._id.toString(),
    doctor: {
      id: idOf(doctor),
      name: doctor.name,
      photoUrl: doctor.photoUrl,
      specialty: profile?.specialty,
      clinicName: profile?.practice?.clinicName,
      placeType: profile?.practice?.type,
      // Where the visit is, for the map pin (19 Dec 2026).
      address: profile?.practice?.address,
      city: profile?.practice?.city,
      state: profile?.practice?.state,
      pincode: profile?.practice?.pincode,
      gpsLink: profile?.practice?.gpsLink,
      social: publicSocial(profile),
    },
    mr: appt.mr ? { id: idOf(appt.mr), name: appt.mr.name, photoUrl: appt.mr.photoUrl } : null,
    visitor: currentVisitor(appt, mrs),
    startAt: appt.startAt,
    endAt: appt.endAt,
    date: localParts(appt.startAt).dateStr,
    timeLabel: bookingTime(appt),
    slotNumber: appt.slot?.number,
    status: appt.status,
    purpose: appt.purpose,
    note: appt.note,
    createdBy: appt.createdBy?.role,
    cancel: appt.cancel?.at ? { role: appt.cancel.role, reason: appt.cancel.reason, at: appt.cancel.at } : undefined,
    can: capabilities(actor, appt, grants),
  };
  if (detail) out.history = appt.history?.map((h) => ({ action: h.action, role: h.role, at: h.at, from: h.from, to: h.to }));
  return out;
}

const populate = (q) => q.populate('doctor', 'name photoUrl').populate('mr', 'name photoUrl status');

async function presentOne(actor, id) {
  const appt = await populate(Appointment.findById(id)).lean();
  const [profiles, grants, mrs] = await Promise.all([specialtiesFor([idOf(appt.doctor)]), grantMapFor(actor), mrDetailsFor([idOf(appt.mr)])]);
  return present(appt, actor, { profiles, grants, mrs, detail: true });
}

// ---- Notifications -------------------------------------------------------------

/** Doctor plus every receptionist currently allowed to see the doctor's diary. */
async function staffRecipients(doctorId) {
  const grants = await ReceptionistAccess.find({ doctor: doctorId, status: 'active', permissions: 'view' }).select('receptionist').lean();
  return [idOf(doctorId), ...grants.map((g) => g.receptionist.toString())];
}

const NOTICE = {
  approve: ['appointment.approved', 'Appointment Confirmed'],
  reject: ['appointment.rejected', 'Appointment Request Declined'],
  cancel: ['appointment.cancelled', 'Appointment Cancelled'],
  reschedule: ['appointment.rescheduled', 'Appointment Rescheduled'],
  complete: ['appointment.completed', 'Visit Completed'],
};

async function notifyChange(actor, appt, action, doctorName) {
  const [type, title] = NOTICE[action];
  const data = { appointmentId: appt._id.toString(), doctorId: idOf(appt.doctor) };
  if (actor.role === 'mr') {
    // MR changed their own visit → tell the doctor's side, minus the actor.
    const to = (await staffRecipients(appt.doctor)).filter((id) => id !== actor.id);
    return notify(to, { type, title, body: `${actor.name || appt.visitor.name} · ${bookingWhen(appt)}`, data });
  }
  const to = [idOf(appt.mr)];
  if (actor.role === 'receptionist') to.push(idOf(appt.doctor));
  return notify(
    to.filter((id) => id && id !== actor.id),
    { type, title, body: `${doctorName ?? 'Doctor'} · ${bookingWhen(appt)}`, data },
  );
}

// ---- Queries -----------------------------------------------------------------

export async function listAppointments(actor, query) {
  const filter = {};
  if (actor.role === 'doctor') filter.doctor = actor._id;
  if (actor.role === 'mr') filter.mr = actor._id;
  if (actor.role === 'receptionist') {
    const allowed = await grantedDoctorIds(actor._id);
    if (query.doctorId && !allowed.includes(query.doctorId)) {
      throw ApiError.forbidden('You do not have access to this doctor', 'DOCTOR_FORBIDDEN');
    }
    filter.doctor = { $in: query.doctorId ? [query.doctorId] : allowed };
  } else if (query.doctorId && actor.role !== 'doctor') {
    filter.doctor = query.doctorId;
  }
  if (actor.role === 'admin' && query.mrId) filter.mr = query.mrId;
  if (query.status) filter.status = { $in: query.status };
  if (query.date) {
    const { start, end } = dayBounds(query.date);
    filter.startAt = { $gte: start, $lt: end };
  } else if (query.from || query.to) {
    filter.startAt = {};
    if (query.from) filter.startAt.$gte = dayBounds(query.from).start;
    if (query.to) filter.startAt.$lt = dayBounds(query.to).end;
  }

  const { skip, limit, meta } = paging(query);
  const sort = query.sort === 'latest' ? { startAt: -1 } : { startAt: 1 };
  const [items, total] = await Promise.all([
    populate(Appointment.find(filter).sort(sort).skip(skip).limit(limit)).lean(),
    Appointment.countDocuments(filter),
  ]);
  const [profiles, grants, mrs] = await Promise.all([
    specialtiesFor([...new Set(items.map((a) => idOf(a.doctor)))]),
    grantMapFor(actor),
    mrDetailsFor(items.map((a) => idOf(a.mr))),
  ]);
  return { items: items.map((a) => present(a, actor, { profiles, grants, mrs })), meta: meta(total) };
}

export async function getAppointment(actor, id) {
  const appt = await Appointment.findById(id).lean();
  if (!appt) throw ApiError.notFound('Appointment not found', 'APPOINTMENT_NOT_FOUND');
  await assertCan(actor, appt, 'view');
  return presentOne(actor, id);
}

/** The doctor's MR windows of a day (own windows, day off, or weekly hours). */
export async function dayWindows(doctorId, profile, dateStr) {
  const custom = await MrSlot.find({ doctor: doctorId, date: dateStr }).lean();
  return windowsFor(profile, custom, dateStr);
}

/** Active bookings of a doctor on a day (start times only). */
async function activeOnDay(doctorId, dateStr, excludeId) {
  const { start, end } = dayBounds(dateStr);
  const filter = { doctor: doctorId, status: { $in: ACTIVE_STATUSES }, startAt: { $gte: start, $lt: end } };
  if (excludeId) filter._id = { $ne: excludeId };
  return Appointment.find(filter).select('startAt status slot').lean();
}

const inWindow = (w) => (a) => a.startAt >= w.startAt && a.startAt < w.endAt;

/**
 * MR time windows of a day with what is left in each (Doctor Slot
 * Management, 1 Dec 2026): no fixed slots; the MR picks a window and asks
 * for any time inside it. `busy` lists times already requested or booked.
 */
export async function daySlots(actor, doctorId, dateStr) {
  const { profile } = await loadDoctor(doctorId);
  if (actor.role === 'doctor' && actor.id !== doctorId) throw ApiError.forbidden();
  if (actor.role === 'receptionist' && !(await receptionistCan(actor._id, doctorId, 'view'))) {
    throw ApiError.forbidden('You do not have access to this doctor', 'DOCTOR_FORBIDDEN');
  }
  const [{ windows, dayOff, custom }, taken] = await Promise.all([dayWindows(doctorId, profile, dateStr), activeOnDay(doctorId, dateStr)]);
  const now = Date.now();
  const off = profile?.availability === 'unavailable';
  // Only MRs wait for the month to open; the doctor's side plans ahead freely.
  const bookableUntil = lastBookableDate();
  const notOpen = actor.role === 'mr' && dateStr > bookableUntil;
  const out = windows.map((w) => {
    const numbers = numberedSlots(w, taken);
    const booked = taken.filter(inWindow(w)).length;
    const remaining = w.capacity === null ? null : Math.max(0, w.capacity - booked);
    return {
      id: w.id,
      from: w.from,
      to: w.to,
      startAt: w.startAt,
      endAt: w.endAt,
      label: w.label,
      capacity: w.capacity,
      booked,
      remaining,
      note: w.note,
      source: w.source,
      /** Slots 1, 2, 3…: booked ones cannot be picked. */
      numbers,
      /** Not inside the doctor's registered MR days and hours. */
      outside: w.outside === true,
      available: w.endAt.getTime() > now && remaining !== 0 && !off && !w.outside && !notOpen,
    };
  });
  const open = out.filter((w) => w.available);
  const available = open.some((w) => w.remaining === null) ? null : open.reduce((n, w) => n + w.remaining, 0);
  return {
    date: dateStr,
    /** Sundays are closed for MR appointments: the app shows a notice instead of slots. */
    closed: localParts(dayBounds(dateStr).start).day === CLOSED_DAY,
    /** For MRs: this month is not open for booking yet; `bookableUntil` is the last open date. */
    notOpen,
    bookableUntil,
    /** The doctor marked this date as a day off. */
    dayOff,
    /** The doctor set this date's own windows (otherwise the weekly MR hours apply). */
    custom,
    doctorAvailability: profile?.availability ?? 'manual',
    maxPerDay: profile?.mrCall?.maxPerDay ?? null,
    booked: taken.length,
    /** Appointments still open on the day; null = no limit. */
    available,
    windows: out,
    busy: taken.filter((a) => !a.slot?.number).map((a) => ({ startAt: a.startAt, label: formatTime(a.startAt) })).sort((x, y) => x.startAt - y.startAt),
    /** App builds before 1.0.13 show one button per window (asks for its first free minute). */
    slots: out.map((w, i) => ({ number: i + 1, startAt: firstFree(w, taken, now), label: w.label, available: w.available })),
  };
}

/** First whole minute of a window that is in the future and not taken. */
function firstFree(w, taken, now) {
  let t = Math.max(w.startAt.getTime(), Math.ceil((now + 60_000) / 60_000) * 60_000);
  const busy = new Set(taken.map((a) => a.startAt.getTime()));
  while (busy.has(t)) t += 60_000;
  return new Date(Math.min(t, w.endAt.getTime() - 60_000));
}

// ---- Commands ----------------------------------------------------------------

/** Throws when the doctor is not available, or the window is outside their registered MR hours. */
function assertOpen(profile, w) {
  if (profile?.availability === 'unavailable') {
    throw ApiError.unprocessable('The doctor is currently not available for MR appointments', 'DOCTOR_UNAVAILABLE');
  }
  if (w.outside) throw ApiError.unprocessable('The doctor does not take MR appointments at this time', 'SLOT_UNAVAILABLE');
}

/**
 * MR requests must fall inside one of the doctor's windows that still has
 * room. Staff (doctor, receptionist, admin) may set any future time.
 */
async function assertRequestable(actor, doctorId, profile, startAt, excludeId) {
  assertFutureTime(startAt);
  if (actor.role !== 'mr') return;
  const dateStr = localParts(startAt).dateStr;
  assertMonthOpen(dateStr);
  const [{ windows }, taken] = await Promise.all([dayWindows(doctorId, profile, dateStr), activeOnDay(doctorId, dateStr, excludeId)]);
  const w = windowAt(windows, startAt);
  assertOpen(profile, w);
  if (w.capacity !== null && taken.filter(inWindow(w)).length >= w.capacity) {
    throw ApiError.unprocessable('No more MR appointments are available in this slot', 'DAY_FULL');
  }
}

/**
 * One appointment per MR per doctor per day (Corrections of 30 Nov 2026). An
 * MR booked through the app is matched by account; a walk-in by name.
 */
async function assertOnePerDay(doctorId, mrId, visitorName, startAt, excludeId) {
  const { start, end } = dayBounds(localParts(startAt).dateStr);
  const filter = { doctor: doctorId, status: { $in: ACTIVE_STATUSES }, startAt: { $gte: start, $lt: end } };
  if (mrId) filter.mr = mrId;
  else filter['visitor.name'] = new RegExp(`^${visitorName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
  if (excludeId) filter._id = { $ne: excludeId };
  if (await Appointment.exists(filter)) {
    throw ApiError.conflict('This MR already has an appointment with the doctor on this day', 'ALREADY_BOOKED_TODAY');
  }
}

/**
 * An MR books slot `number` of a time range (the first free one when left
 * out), without choosing a time. `startAt` is the range's start plus the
 * number in milliseconds, so the unique start-time index lets each numbered
 * slot be booked once only, however many MRs try at the same moment.
 */
async function placeInSlot(doctorId, profile, at, number, excludeId) {
  const dateStr = localParts(at).dateStr;
  assertMonthOpen(dateStr);
  const [{ windows }, taken] = await Promise.all([dayWindows(doctorId, profile, dateStr), activeOnDay(doctorId, dateStr, excludeId)]);
  const w = windowAt(windows, at);
  if (w.endAt.getTime() <= Date.now()) throw ApiError.unprocessable('Please choose a future time', 'SLOT_IN_PAST');
  assertOpen(profile, w);
  const bounds = { startAt: w.startAt, endAt: w.endAt };
  const inside = taken.filter(inWindow(w));
  const numbers = numberedSlots(w, taken);
  if (numbers.length) {
    if (inside.length >= w.capacity) throw ApiError.unprocessable('No more MR appointments are available in this slot', 'DAY_FULL');
    const pick = number ? numbers[number - 1] : numbers.find((n) => !n.booked);
    if (!pick) throw ApiError.unprocessable('The doctor does not take MR appointments at this time', 'SLOT_UNAVAILABLE');
    if (pick.booked) throw ApiError.conflict('This slot is already booked. Please pick another slot.', 'SLOT_TAKEN');
    return { startAt: new Date(w.startAt.getTime() + pick.number), slot: { ...bounds, number: pick.number } };
  }
  const startAt = firstFree(w, taken, Date.now());
  if (startAt.getTime() <= Date.now() || taken.some((a) => a.startAt.getTime() === startAt.getTime())) {
    throw ApiError.unprocessable('No more MR appointments are available in this slot', 'DAY_FULL');
  }
  return { startAt, slot: bounds };
}

/** Saves a booking; when another MR took the same place meanwhile, tries the next one. */
async function saveInSlot(doc, doctorId, profile, at, number) {
  for (let left = 5; ; left -= 1) {
    const place = await placeInSlot(doctorId, profile, at, number, doc._id);
    doc.set(place);
    try {
      return await saveOrConflict(doc);
    } catch (err) {
      if (err?.code !== 'SLOT_TAKEN' || left <= 1) throw err;
    }
  }
}

async function saveOrConflict(doc) {
  try {
    return await doc.save();
  } catch (err) {
    if (err?.code === 11000 && err.keyPattern?.mrDay) {
      throw ApiError.conflict('This MR already has an appointment with the doctor on this day', 'ALREADY_BOOKED_TODAY');
    }
    if (err?.code === 11000) throw ApiError.conflict('This time is already booked with the doctor. Please pick another time.', 'SLOT_TAKEN');
    throw err;
  }
}

export async function createAppointment(actor, body, req) {
  const doctorId = actor.role === 'doctor' ? actor.id : body.doctorId;
  if (!doctorId) throw ApiError.badRequest('doctorId is required', undefined, 'VALIDATION_ERROR');
  if (actor.role === 'doctor' && body.doctorId && body.doctorId !== actor.id) throw ApiError.forbidden();
  if (actor.role === 'receptionist' && !(await receptionistCan(actor._id, doctorId, 'book'))) {
    throw ApiError.forbidden('You are not allowed to book for this doctor', 'BOOK_FORBIDDEN');
  }

  const { profile } = await loadDoctor(doctorId);
  if (profile?.availability === 'unavailable' && actor.role !== 'admin') {
    throw ApiError.unprocessable('The doctor is currently not available for MR appointments', 'DOCTOR_UNAVAILABLE');
  }
  const requested = new Date(body.startAt);
  const wholeSlot = actor.role === 'mr' && body.wholeSlot === true;
  if (wholeSlot) await placeInSlot(doctorId, profile, requested, body.slotNumber);
  else await assertRequestable(actor, doctorId, profile, requested);

  let visitor = body.visitor;
  let mr;
  if (actor.role === 'mr') {
    const mrProfile = await MrProfile.findOne({ user: actor._id }).lean();
    mr = actor._id;
    visitor = {
      name: actor.name || 'Medical Representative',
      company: mrProfile?.company?.name,
      division: mrProfile?.division,
    };
  } else if (!visitor?.name) {
    throw ApiError.badRequest('MR name is required', [{ path: 'visitor.name', message: 'Required' }], 'VALIDATION_ERROR');
  }
  await assertOnePerDay(doctorId, mr, visitor.name, requested);

  // 30 Nov 2026: an MR's booking always waits for the doctor or receptionist;
  // their own bookings are confirmed straight away.
  const status = actor.role === 'mr' ? 'pending' : 'approved';
  const draft = new Appointment({
    doctor: doctorId,
    mr,
    visitor,
    startAt: requested,
    mrDay: mr ? localParts(requested).dateStr : undefined,
    status,
    purpose: body.purpose,
    note: body.note,
    createdBy: { user: actor._id, role: actor.role },
    history: [{ action: 'created', by: actor._id, role: actor.role, to: { status, startAt: requested } }],
  });
  const appt = wholeSlot ? await saveInSlot(draft, doctorId, profile, requested, body.slotNumber) : await saveOrConflict(draft);
  const { startAt } = appt;
  await audit({
    actor,
    action: 'appointment.created',
    module: 'appointments',
    entityType: 'Appointment',
    entityId: appt._id,
    after: { doctor: doctorId, startAt, status },
    req,
  });
  const to = (await staffRecipients(doctorId)).filter((id) => id !== actor.id);
  await notify(to, {
    type: status === 'pending' ? 'appointment.requested' : 'appointment.booked',
    title: status === 'pending' ? 'New Appointment Request' : 'Appointment Booked',
    body: `${visitor.name}${visitor.company ? ` (${visitor.company})` : ''} · ${bookingWhen(appt)}`,
    data: { appointmentId: appt._id.toString(), doctorId },
  });
  return presentOne(actor, appt._id);
}

export async function transition(actor, id, action, body = {}, req) {
  const appt = await Appointment.findById(id);
  if (!appt) throw ApiError.notFound('Appointment not found', 'APPOINTMENT_NOT_FOUND');
  if (actor.role === 'mr' && ['approve', 'reject', 'complete'].includes(action)) throw ApiError.forbidden();
  await assertCan(actor, appt, STAFF_ACTION[action]);

  const rule = TRANSITIONS[action];
  if (!rule.from.includes(appt.status)) {
    throw ApiError.unprocessable(`A ${appt.status} appointment cannot be ${PAST[action]}`, 'INVALID_TRANSITION');
  }

  const before = { status: appt.status, startAt: appt.startAt };
  let slotProfile;
  if (action === 'reschedule') {
    const { profile } = await loadDoctor(appt.doctor);
    let startAt = new Date(body.startAt);
    let slot;
    if (actor.role === 'mr' && body.wholeSlot) {
      slotProfile = profile;
      ({ startAt, slot } = await placeInSlot(appt.doctor, profile, startAt, body.slotNumber, appt._id));
    } else {
      await assertRequestable(actor, appt.doctor, profile, startAt, appt._id);
    }
    await assertOnePerDay(appt.doctor, appt.mr, appt.visitor?.name ?? '', startAt, appt._id);
    appt.startAt = startAt;
    appt.endAt = undefined;
    appt.slot = slot;
    if (appt.mr) appt.mrDay = localParts(startAt).dateStr;
    // An MR asking for another time waits for approval again; a time set by
    // the doctor's side is confirmed at once ("rescheduled"), and a walk-in
    // (no MR to tell) is simply approved.
    appt.status = actor.role === 'mr' ? 'pending' : appt.mr ? 'rescheduled' : 'approved';
  } else {
    appt.status = rule.to;
  }
  if (action === 'cancel' || action === 'reject') {
    appt.cancel = { by: actor._id, role: actor.role, reason: body.reason ?? (action === 'reject' ? 'Rejected' : undefined), at: new Date() };
  }
  appt.history.push({ action, by: actor._id, role: actor.role, from: before, to: { status: appt.status, startAt: appt.startAt } });
  if (slotProfile) await saveInSlot(appt, appt.doctor, slotProfile, appt.startAt, body.slotNumber);
  else await saveOrConflict(appt);

  await audit({
    actor,
    action: `appointment.${PAST[action]}`,
    module: 'appointments',
    entityType: 'Appointment',
    entityId: appt._id,
    before,
    after: { status: appt.status, startAt: appt.startAt, reason: appt.cancel?.reason },
    req,
  });
  const doctor = await User.findById(appt.doctor).select('name').lean();
  await notifyChange(actor, appt, action, doctor?.name);
  return presentOne(actor, appt._id);
}

/** Used by account deletion: cancels the user's upcoming appointments. */
export async function cancelUpcomingFor(user, field, reason) {
  await Appointment.updateMany(
    { [field]: user._id, status: { $in: ACTIVE_STATUSES }, startAt: { $gte: new Date() } },
    {
      $set: { status: 'cancelled', cancel: { by: user._id, role: user.role, reason, at: new Date() } },
      $push: { history: { action: 'cancel', by: user._id, role: user.role, at: new Date(), to: { status: 'cancelled' } } },
    },
  );
}
