import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI ??= 'mongodb://placeholder';
process.env.JWT_ACCESS_SECRET ??= 'x'.repeat(48);
process.env.OTP_PEPPER ??= 'y'.repeat(24);

const { localMidnight, windowAt, windowsFor } = await import('../src/modules/appointments/schedule.js');

const weekly = { mrCall: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], from: '13:00', to: '17:15', maxPerDay: 5 } };
const at = (date, hhmm) => new Date(localMidnight(date).getTime() + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000);

describe('MR windows (no fixed intervals)', () => {
  it('weekly MR hours are one window with the daily maximum as its capacity', () => {
    const { windows, custom, dayOff } = windowsFor(weekly, [], '2026-12-07'); // Monday
    assert.deepEqual([custom, dayOff], [false, false]);
    assert.equal(windows.length, 1);
    assert.deepEqual([windows[0].from, windows[0].to, windows[0].capacity, windows[0].label], ['13:00', '17:15', 5, '01:00 PM - 05:15 PM']);
    assert.equal(windowsFor(weekly, [], '2026-12-06').windows.length, 0, 'Sunday');
    assert.equal(windowsFor({ mrCall: { ...weekly.mrCall, days: ['Tue'] } }, [], '2026-12-07').windows.length, 0, 'not a weekly MR day');
  });

  it("the date's own windows replace the weekly hours; a day off closes the day", () => {
    const own = [
      { _id: 'b', date: '2026-12-07', from: '16:10', to: '16:40', capacity: 1 },
      { _id: 'a', date: '2026-12-07', from: '09:05', to: '11:20', capacity: 3 },
    ];
    const { windows, custom } = windowsFor(weekly, own, '2026-12-07');
    assert.equal(custom, true);
    assert.deepEqual(windows.map((w) => [w.id, w.from, w.to, w.capacity]), [['a', '09:05', '11:20', 3], ['b', '16:10', '16:40', 1]]);
    const off = windowsFor(weekly, [{ _id: 'x', date: '2026-12-07', closed: true }], '2026-12-07');
    assert.deepEqual([off.windows.length, off.dayOff], [0, true]);
  });

  it('any minute inside a window can be asked for; the end time is not', () => {
    const { windows } = windowsFor(weekly, [], '2026-12-07');
    for (const t of ['13:00', '13:07', '14:59', '17:14']) assert.equal(windowAt(windows, at('2026-12-07', t)).from, '13:00', t);
    for (const t of ['12:59', '17:15', '18:00']) assert.throws(() => windowAt(windows, at('2026-12-07', t)), /does not take MR appointments/, t);
  });
});
