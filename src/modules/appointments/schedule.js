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
    return { windows: windows.map((w) => withBounds(w, start)), dayOff, custom: true };
  }
  const call = effectiveMrCall(profile);
  if (!call.days.includes(localParts(start).day)) return { windows: [], dayOff: false, custom: false };
  const weekly = { id: null, from: call.from, to: call.to, capacity: call.maxPerDay ?? null, source: 'weekly' };
  return { windows: [withBounds(weekly, start)], dayOff: false, custom: false };
}

function withBounds(w, midnight) {
  const startAt = new Date(midnight.getTime() + toMinutes(w.from) * MINUTE);
  const endAt = new Date(midnight.getTime() + toMinutes(w.to) * MINUTE);
  return { ...w, startAt, endAt, label: `${formatHhmm(w.from)} - ${formatHhmm(w.to)}` };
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
