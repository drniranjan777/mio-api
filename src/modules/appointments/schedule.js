import { env } from '../../config/env.js';
import { ApiError } from '../../utils/ApiError.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MINUTE = 60_000;

/** No MR appointments on Sundays, whatever a doctor's saved days say (App Corrections, 18 Oct 2026). */
export const CLOSED_DAY = 'Sun';

/** Used when a doctor has not configured MR call hours yet (PDF: "10:00 AM to 04:00 PM"). */
export const DEFAULT_MR_CALL = Object.freeze({
  days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  from: '10:00',
  to: '16:00',
  maxPerDay: null,
});

const offsetMs = () => env.TZ_OFFSET_MINUTES * MINUTE;
export const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export function effectiveMrCall(profile) {
  const c = profile?.mrCall ?? {};
  return {
    days: (c.days?.length ? c.days : DEFAULT_MR_CALL.days).filter((d) => d !== CLOSED_DAY),
    from: c.from ?? DEFAULT_MR_CALL.from,
    to: c.to ?? DEFAULT_MR_CALL.to,
    maxPerDay: c.maxPerDay ?? DEFAULT_MR_CALL.maxPerDay,
  };
}

/** UTC instant of local midnight for a "YYYY-MM-DD" date. */
export function localMidnight(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - offsetMs());
}

/** Local calendar info for a UTC instant. */
export function localParts(date) {
  const local = new Date(date.getTime() + offsetMs());
  return {
    dateStr: local.toISOString().slice(0, 10),
    day: DAY_NAMES[local.getUTCDay()],
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
    seconds: local.getUTCSeconds(),
    ms: local.getUTCMilliseconds(),
  };
}

export function formatTime(date) {
  const { minutes } = localParts(date);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mon, 28 Sep · 10:00 AM" in local time (notification text). */
export function formatWhen(date) {
  const { dateStr, day } = localParts(date);
  const [, m, d] = dateStr.split('-').map(Number);
  return `${day}, ${d} ${MONTHS[m - 1]} · ${formatTime(date)}`;
}

/** A booking's time: the whole slot, the old fixed range, or a single time. */
export function bookingTime(appt) {
  const { startAt, endAt } = appt.slot?.startAt ? appt.slot : appt;
  return endAt ? `${formatTime(startAt)} - ${formatTime(endAt)}` : formatTime(startAt);
}

/** formatWhen() of a booking, with the whole slot when that is what was booked. */
export function bookingWhen(appt) {
  return appt.slot?.startAt ? `${formatWhen(appt.slot.startAt)} - ${formatTime(appt.slot.endAt)}` : formatWhen(appt.startAt);
}

export function dayBounds(dateStr) {
  const start = localMidnight(dateStr);
  return { start, end: new Date(start.getTime() + 24 * 60 * MINUTE) };
}

/** "13:05" → "01:05 PM". */
export function formatHhmm(hhmm) {
  const m = toMinutes(hhmm);
  const h = Math.floor(m / 60);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * MR time windows of a day (Doctor Slot Management, 1 Dec 2026). No fixed
 * intervals: a window is a stretch of time with a capacity (null = no
 * limit), and an MR asks for any minute inside it.
 *
 * The doctor's own windows for that date (`MrSlot`) replace the weekly MR
 * hours; a "day off" entry closes the day; with neither, the weekly MR hours
 * apply (capacity = the daily maximum).
 */
export function windowsFor(profile, customForDay, dateStr) {
  const start = localMidnight(dateStr);
  if (localParts(start).day === CLOSED_DAY) return { windows: [], dayOff: false, custom: false };
  if (customForDay?.length) {
    const dayOff = customForDay.some((c) => c.closed);
    const windows = dayOff
      ? []
      : customForDay
          .filter((c) => !c.closed)
          .sort((a, b) => toMinutes(a.from) - toMinutes(b.from))
          .map((c) => ({ id: c._id.toString(), from: c.from, to: c.to, capacity: c.capacity ?? null, note: c.note, source: 'custom' }));
    return { windows: windows.map((w) => withBounds({ ...w, outside: outsideHours(profile, dateStr, w) }, start)), dayOff, custom: true };
  }
  const call = effectiveMrCall(profile);
  if (!call.days.includes(localParts(start).day)) return { windows: [], dayOff: false, custom: false };
  const weekly = { id: null, from: call.from, to: call.to, capacity: call.maxPerDay ?? null, source: 'weekly' };
  return { windows: [withBounds(weekly, start)], dayOff: false, custom: false };
}

/** True when a window is not inside the MR days and hours the doctor registered (3 Dec 2026). */
export function outsideHours(profile, dateStr, w) {
  const c = profile?.mrCall ?? {};
  if (c.days?.length && !c.days.includes(localParts(localMidnight(dateStr)).day)) return true;
  return Boolean(c.from && c.to) && (toMinutes(w.from) < toMinutes(c.from) || toMinutes(w.to) > toMinutes(c.to));
}

/**
 * Slots 1…capacity of a window with which are booked. A booking without a
 * number (a time set by the doctor's side, older bookings) uses the first
 * free one. No numbers for a window without a limit.
 */
export function numberedSlots(w, takenOnDay) {
  if (w.capacity === null) return [];
  const booked = Array(w.capacity).fill(false);
  let loose = 0;
  for (const a of takenOnDay) {
    if (a.startAt < w.startAt || a.startAt >= w.endAt) continue;
    const i = (a.slot?.number ?? 0) - 1;
    if (i >= 0 && i < w.capacity && !booked[i]) booked[i] = true;
    else loose += 1;
  }
  for (let i = 0; i < w.capacity && loose > 0; i += 1) {
    if (!booked[i]) {
      booked[i] = true;
      loose -= 1;
    }
  }
  return booked.map((b, i) => ({ number: i + 1, booked: b }));
}

function withBounds(w, midnight) {
  const startAt = new Date(midnight.getTime() + toMinutes(w.from) * MINUTE);
  const endAt = new Date(midnight.getTime() + toMinutes(w.to) * MINUTE);
  return { ...w, startAt, endAt, label: `${formatHhmm(w.from)} - ${formatHhmm(w.to)}` };
}

/**
 * Last date ("YYYY-MM-DD") MRs may book: the end of the current month, so the
 * next month opens on its 1st (Corrections of 26 Dec 2026).
 */
export function lastBookableDate(now = new Date(), monthsAhead = env.MR_BOOKING_MONTHS_AHEAD) {
  const [y, m] = localParts(now).dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m + monthsAhead, 0)).toISOString().slice(0, 10);
}

/** Throws when `dateStr` is in a month that is not open for MRs yet. */
export function assertMonthOpen(dateStr, now = new Date()) {
  if (dateStr > lastBookableDate(now)) {
    throw ApiError.unprocessable('Booking for this month is not open yet. It opens on the 1st of that month.', 'MONTH_NOT_OPEN');
  }
}

/** Throws unless `startAt` is a future time (whole minute) that is not on a Sunday. */
export function assertFutureTime(startAt, now = new Date()) {
  if (startAt.getTime() <= now.getTime()) {
    throw ApiError.unprocessable('Please choose a future time', 'SLOT_IN_PAST');
  }
  const { day, seconds, ms } = localParts(startAt);
  if (day === CLOSED_DAY) {
    throw ApiError.unprocessable('MR appointments cannot be booked on Sundays', 'SUNDAY_CLOSED');
  }
  if (seconds !== 0 || ms !== 0) {
    throw ApiError.unprocessable('Please choose a time in whole minutes', 'SLOT_UNAVAILABLE');
  }
}

/** The window `startAt` falls in (from ≤ time < to), or a SLOT_UNAVAILABLE error. */
export function windowAt(windows, startAt) {
  const w = windows.find((x) => startAt >= x.startAt && startAt < x.endAt);
  if (!w) throw ApiError.unprocessable('The doctor does not take MR appointments at this time', 'SLOT_UNAVAILABLE');
  return w;
}
