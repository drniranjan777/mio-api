/**
 * Corrections of 30 Nov 2026: the doctor's daily maximum caps the available
 * MR slots, tick-box (several values) report filters, Mio Doctors social
 * media pages set by admins for MRs and doctors (MRs no longer save their own).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, bookableDay, login, loginAdmin, loginReceptionist, nextMobile, registeredDoctor, reset, setup, slot, teardown, validDoctorFinal } from './helpers.js';
import { seedCatalog } from '../scripts/catalog.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { DoctorProfile, MrProfile } from '../src/modules/profiles/profile.models.js';

before(setup);
after(teardown);
beforeEach(async () => {
  await reset();
  await seedCatalog();
});

const get = (who, p) => api().get(`${P}${p}`).set(auth(who.token));
const post = (who, p, body = {}) => api().post(`${P}${p}`).set(auth(who.token)).send(body);
const put = (who, p, body = {}) => api().put(`${P}${p}`).set(auth(who.token)).send(body);

const dayStr = () => {
  const [y, m, d] = bookableDay(1);
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** UTC ISO of an IST "HH:MM" on the test day. */
const atIst = (t) => {
  const [y, m, d] = bookableDay(1);
  return new Date(Date.UTC(y, m, d, Number(t.slice(0, 2)), Number(t.slice(3))) - 330 * 60_000).toISOString();
};

describe('Doctor Slot Management: no fixed intervals, MRs ask for a time', () => {
  it('weekly MR hours are one window; MRs ask for any minute; the maximum caps it', async () => {
    const doctor = await registeredDoctor();
    const [mr1, mr2, mr3] = await Promise.all([login('mr'), login('mr'), login('mr')]);
    const setCall = (mrCall) =>
      put(doctor, '/doctors/me/final', { ...validDoctorFinal(), mrCall: { ...validDoctorFinal().mrCall, ...mrCall } }).expect(200);
    const day = async () => (await get(mr1, `/doctors/${doctor.id}/slots?date=${dayStr()}`).expect(200)).body.data;

    // The client's example: 1:00–5:15 PM, 5 a day → one window of 5, not 17 slots.
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 5 });
    let d = await day();
    assert.deepEqual(d.windows.map((w) => [w.label, w.capacity, w.remaining]), [['01:00 PM - 05:15 PM', 5, 5]]);

    const a = (await post(mr1, '/appointments', { doctorId: doctor.id, startAt: atIst('13:07') }).expect(201)).body.data;
    assert.deepEqual([a.status, a.timeLabel], ['pending', '01:07 PM']);
    await post(mr2, '/appointments', { doctorId: doctor.id, startAt: atIst('16:52') }).expect(201);
    assert.equal((await post(mr3, '/appointments', { doctorId: doctor.id, startAt: atIst('17:15') }).expect(422)).body.error.code, 'SLOT_UNAVAILABLE');
    d = await day();
    assert.deepEqual([d.booked, d.available, d.busy.map((b) => b.label)], [2, 3, ['01:07 PM', '04:52 PM']]);

    // Maximum lowered to 2: no room left.
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 2 });
    d = await day();
    assert.deepEqual([d.available, d.windows[0].available], [0, false]);
    assert.equal((await post(mr3, '/appointments', { doctorId: doctor.id, startAt: atIst('14:00') }).expect(422)).body.error.code, 'DAY_FULL');

    // The doctor list card counts the same way (4 a day, 2 booked).
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 4 });
    const list = (await get(mr1, `/doctors?date=${dayStr()}`).expect(200)).body.data;
    assert.equal(list.find((x) => x.id === doctor.id).slotsLeft, 2);
  });

  it('the doctor sets their own windows for a date: create, edit, delete, day off', async () => {
    const doctor = await registeredDoctor();
    await put(doctor, '/doctors/me/final', { ...validDoctorFinal(), mrCall: { ...validDoctorFinal().mrCall, from: '08:00', to: '20:00' } }).expect(200);
    const [mr1, mr2] = await Promise.all([login('mr'), login('mr')]);
    const date = dayStr();
    const day = async () => (await get(mr1, `/doctors/${doctor.id}/slots?date=${date}`).expect(200)).body.data;

    // Own windows replace the weekly hours.
    let d = (await post(doctor, '/mr-slots', { date, from: '09:10', to: '09:50', capacity: 2 }).expect(201)).body.data;
    assert.deepEqual([d.custom, d.windows.map((w) => w.label)], [true, ['09:10 AM - 09:50 AM']]);
    d = (await post(doctor, '/mr-slots', { date, from: '18:00', to: '19:30', capacity: 1, note: 'After OPD' }).expect(201)).body.data;
    assert.equal(d.windows.length, 2);
    assert.equal((await post(doctor, '/mr-slots', { date, from: '09:40', to: '10:30', capacity: 1 }).expect(409)).body.error.code, 'SLOT_OVERLAP');
    await post(doctor, '/mr-slots', { date, from: '11:00', to: '10:00', capacity: 1 }).expect(400);
    await post(mr1, '/mr-slots', { doctorId: doctor.id, date, from: '12:00', to: '13:00', capacity: 1 }).expect(403);

    // The weekly 10:00 is gone; 09:23 and 18:45 are fine; the 18:00 window takes one.
    assert.equal((await post(mr1, '/appointments', { doctorId: doctor.id, startAt: atIst('10:00') }).expect(422)).body.error.code, 'SLOT_UNAVAILABLE');
    await post(mr1, '/appointments', { doctorId: doctor.id, startAt: atIst('09:23') }).expect(201);
    await post(mr2, '/appointments', { doctorId: doctor.id, startAt: atIst('18:45') }).expect(201);
    const [morning, evening] = (await day()).windows;
    assert.deepEqual([morning.remaining, evening.remaining, evening.available], [1, 0, false]);

    // Edits and deletes may not strand a booking.
    assert.equal((await put(doctor, `/mr-slots/${morning.id}`, { from: '09:30', to: '09:50', capacity: 2 }).expect(409)).body.error.code, 'SLOT_HAS_REQUESTS');
    assert.equal((await put(doctor, `/mr-slots/${evening.id}`, { from: '18:00', to: '19:30', capacity: 0 }).expect(400)).status, 400);
    await put(doctor, `/mr-slots/${morning.id}`, { from: '09:00', to: '10:15', capacity: 3 }).expect(200);
    assert.equal((await api().delete(`${P}/mr-slots/${evening.id}`).set(auth(doctor.token)).expect(409)).body.error.code, 'SLOT_HAS_REQUESTS');
    assert.equal((await post(doctor, '/mr-slots/day-off', { date, off: true }).expect(409)).body.error.code, 'SLOT_HAS_REQUESTS');

    // A date without bookings: deleting its only window leaves the day off (not the weekly hours).
    const other = (() => {
      const [y, m, dd] = bookableDay(2);
      return `${y}-${String(m + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    })();
    const w = (await post(doctor, '/mr-slots', { date: other, from: '15:00', to: '15:30', capacity: 1 }).expect(201)).body.data.windows[0];
    d = (await api().delete(`${P}/mr-slots/${w.id}`).set(auth(doctor.token)).expect(200)).body.data;
    assert.deepEqual([d.dayOff, d.windows.length], [true, 0]);
    d = (await post(doctor, '/mr-slots/day-off', { date: other, off: false }).expect(200)).body.data;
    assert.deepEqual([d.dayOff, d.custom, d.windows[0].label], [false, false, '08:00 AM - 08:00 PM']);

    // A receptionist allowed to book for the doctor may manage the windows too.
    const mobile = nextMobile();
    await post(doctor, '/doctors/me/receptionists', { name: 'Priya', mobile, permissions: ['view', 'book'] }).expect(201);
    const rec = await loginReceptionist(mobile);
    await post(rec, '/mr-slots', { doctorId: doctor.id, date: other, from: '12:00', to: '12:40', capacity: 2 }).expect(201);
  });

  it('numbered slots 1–4: each booked once, counts for both sides, availability and registered hours respected', async () => {
    const doctor = await registeredDoctor(); // MR hours 10:00–16:00
    const mrs = await Promise.all(Array.from({ length: 5 }, () => login('mr')));
    const date = dayStr();
    assert.equal((await post(doctor, '/mr-slots', { date, from: '09:00', to: '11:00', capacity: 4 }).expect(422)).body.error.code, 'OUTSIDE_HOURS');
    await post(doctor, '/mr-slots', { date, from: '13:00', to: '14:00', capacity: 4 }).expect(201);
    const view = async (who) => (await get(who, `/doctors/${doctor.id}/slots?date=${date}`).expect(200)).body.data.windows[0];
    const book = (mr, slotNumber) => post(mr, '/appointments', { doctorId: doctor.id, startAt: atIst('13:00'), wholeSlot: true, slotNumber });

    // Two MRs on slot 2 at the same moment: one gets it.
    const race = await Promise.all([book(mrs[0], 2), book(mrs[1], 2)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
    const loser = race[0].status === 409 ? mrs[0] : mrs[1];
    // The same MR tapping twice: one booking.
    const twice = await Promise.all([book(mrs[2], 1), book(mrs[2], 4)]);
    assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
    assert.equal(twice.find((r) => r.status === 409).body.error.code, 'ALREADY_BOOKED_TODAY');
    const first = twice.find((r) => r.status === 201).body.data.slotNumber;
    assert.equal((await book(loser, 5).expect(422)).body.error.code, 'SLOT_UNAVAILABLE');
    const last = (await book(loser, 3).expect(201)).body.data;
    for (const who of [mrs[3], doctor]) {
      const w = await view(who);
      assert.deepEqual([w.booked, w.capacity, w.remaining], [3, 4, 1]);
      assert.deepEqual(w.numbers.filter((n) => n.booked).map((n) => n.number), [first, 2, 3].sort());
    }

    // Unavailable: no booking, no new slots; moving an appointment is refused too.
    await DoctorProfile.updateOne({ user: doctor.id }, { availability: 'unavailable' });
    assert.equal((await book(mrs[3], first === 1 ? 4 : 1).expect(422)).body.error.code, 'DOCTOR_UNAVAILABLE');
    assert.equal((await post(doctor, '/mr-slots', { date, from: '15:00', to: '15:30', capacity: 1 }).expect(422)).body.error.code, 'DOCTOR_UNAVAILABLE');
    assert.equal((await post(loser, `/appointments/${last.id}/reschedule`, { startAt: atIst('13:00'), wholeSlot: true, slotNumber: first === 1 ? 4 : 1 }).expect(422)).body.error.code, 'DOCTOR_UNAVAILABLE');
    assert.equal((await view(mrs[3])).available, false);
    await DoctorProfile.updateOne({ user: doctor.id }, { availability: 'manual' });

    // Rejected: the slot opens again. Last one taken: full.
    await post(doctor, `/appointments/${last.id}/reject`, { reason: 'Busy' }).expect(200);
    assert.equal((await view(doctor)).numbers[2].booked, false);
    await book(mrs[3], 3).expect(201);
    await book(mrs[4]).expect(201);
    const w = await view(mrs[4]);
    assert.deepEqual([w.remaining, w.available], [0, false]);
    assert.equal((await book(loser, 1).expect(422)).body.error.code, 'DAY_FULL');
  });

  it('MRs book a whole slot without a time, only while it has room', async () => {
    const doctor = await registeredDoctor();
    const mrs = await Promise.all([login('mr'), login('mr'), login('mr')]);
    const date = dayStr();
    await post(doctor, '/mr-slots', { date, from: '10:20', to: '12:10', capacity: 2 }).expect(201);
    const book = (mr) => post(mr, '/appointments', { doctorId: doctor.id, startAt: atIst('10:20'), wholeSlot: true });

    // All three at once: two get in, the third does not.
    const res = await Promise.all(mrs.map(book));
    assert.deepEqual(res.map((r) => r.status).sort(), [201, 201, 422]);
    assert.equal(res.find((r) => r.status === 422).body.error.code, 'DAY_FULL');
    const ok = res.filter((r) => r.status === 201).map((r) => r.body.data);
    assert.deepEqual(ok.map((a) => [a.status, a.timeLabel]), Array(2).fill(['pending', '10:20 AM - 12:10 PM']));

    // A cancelled place is free again; a doctor's own time replaces the slot.
    const winner = mrs[res.findIndex((r) => r.status === 201)];
    const loser = mrs[res.findIndex((r) => r.status === 422)];
    await post(winner, `/appointments/${ok[0].id}/cancel`, {}).expect(200);
    const third = (await book(loser).expect(201)).body.data;
    const moved = (await post(doctor, `/appointments/${third.id}/reschedule`, { startAt: atIst('15:05') }).expect(200)).body.data;
    assert.equal(moved.timeLabel, '03:05 PM');
    const back = (await post(loser, `/appointments/${third.id}/reschedule`, { startAt: atIst('10:20'), wholeSlot: true }).expect(200)).body.data;
    assert.deepEqual([back.status, back.timeLabel], ['pending', '10:20 AM - 12:10 PM']);
    // Outside every slot: refused.
    const fourth = await login('mr');
    const off = await post(fourth, '/appointments', { doctorId: doctor.id, startAt: atIst('13:00'), wholeSlot: true }).expect(422);
    assert.equal(off.body.error.code, 'SLOT_UNAVAILABLE');
  });

  it('the doctor approves, rejects or sets another time; the MR may ask again', async () => {
    const doctor = await registeredDoctor();
    const [mr1, mr2] = await Promise.all([login('mr'), login('mr')]);
    const a = (await post(mr1, '/appointments', { doctorId: doctor.id, startAt: atIst('10:20') }).expect(201)).body.data;
    const b = (await post(mr2, '/appointments', { doctorId: doctor.id, startAt: atIst('11:05') }).expect(201)).body.data;

    assert.equal((await post(doctor, `/appointments/${b.id}/reject`, { reason: 'In surgery' }).expect(200)).body.data.status, 'rejected');
    // The doctor's side may pick any time (even outside the MR hours): confirmed at once.
    const moved = (await post(doctor, `/appointments/${a.id}/reschedule`, { startAt: atIst('17:40') }).expect(200)).body.data;
    assert.deepEqual([moved.status, moved.timeLabel, moved.can.complete], ['rescheduled', '05:40 PM', true]);
    // The MR asks for another time: back to pending, inside the MR hours only.
    assert.equal((await post(mr1, `/appointments/${a.id}/reschedule`, { startAt: atIst('17:50') })).status, 422);
    const again = (await post(mr1, `/appointments/${a.id}/reschedule`, { startAt: atIst('12:12') }).expect(200)).body.data;
    assert.deepEqual([again.status, again.timeLabel], ['pending', '12:12 PM']);
    await post(doctor, `/appointments/${a.id}/approve`).expect(200);
    const list = (await get(doctor, '/appointments?status=rejected').expect(200)).body.data;
    assert.deepEqual(list.map((x) => x.id), [b.id]);
  });
});

describe('One appointment per MR per doctor per day; MR bookings wait for approval', () => {
  it('refuses a second booking (or reschedule) on the same day; other days and doctors are fine', async () => {
    const [doctor, other] = await Promise.all([registeredDoctor({ availability: 'auto' }), registeredDoctor()]);
    const mr = await login('mr');
    const first = (await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0) }).expect(201)).body.data;
    assert.equal(first.status, 'pending', 'never confirmed automatically');

    const again = await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(2) }).expect(409);
    assert.equal(again.body.error.code, 'ALREADY_BOOKED_TODAY');
    await post(mr, '/appointments', { doctorId: other.id, startAt: slot(2) }).expect(201);
    const nextDay = (await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0, 2) }).expect(201)).body.data;

    // Moving the next-day booking onto the first day is refused too.
    const moved = await post(mr, `/appointments/${nextDay.id}/reschedule`, { startAt: slot(3) });
    assert.equal(moved.status, 409);
    assert.equal(moved.body.error.code, 'ALREADY_BOOKED_TODAY');

    // Once the first one is cancelled, the MR may book that day again.
    await post(mr, `/appointments/${first.id}/cancel`, { reason: 'Changed plan' }).expect(200);
    await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(4) }).expect(201);

    // Staff bookings for a walk-in: one per name per day as well; they are confirmed at once.
    const walkIn = (await post(doctor, '/appointments', { startAt: slot(6), visitor: { name: 'Ravi Kumar', company: 'Cipla' } }).expect(201)).body.data;
    assert.equal(walkIn.status, 'approved');
    await post(doctor, '/appointments', { startAt: slot(8), visitor: { name: 'ravi kumar ' } }).expect(409);

    // Only the doctor (or receptionist) approves; the MR cannot.
    await post(mr, `/appointments/${nextDay.id}/approve`).expect(403);
    assert.equal((await post(doctor, `/appointments/${nextDay.id}/approve`).expect(200)).body.data.status, 'approved');
  });
});

describe('Report filters with several values (tick boxes)', () => {
  it('company, specialty and state accept one or several values', async () => {
    const [a, b, c] = await Promise.all([
      registeredDoctor({ name: 'Dr. A', specialty: 'Cardiology' }),
      registeredDoctor({ name: 'Dr. B', specialty: 'Neurology', practice: { state: 'Karnataka' } }),
      registeredDoctor({ name: 'Dr. C', specialty: 'Dermatology', practice: { state: 'Kerala' } }),
    ]);
    const mr = await login('mr');
    const at = new Date(Date.now() - 2 * 86_400_000);
    const visit = (doctor, company, minutes) => ({
      doctor: doctor.id,
      mr: mr.id,
      visitor: { name: 'Arun', company },
      startAt: new Date(at.getTime() + minutes * 60_000),
      endAt: new Date(at.getTime() + (minutes + 15) * 60_000),
      status: 'approved',
    });
    await Appointment.insertMany([visit(a, 'Cipla', 0), visit(b, 'Sun Pharma', 15), visit(c, 'Abbott', 30)]);
    const admin = await loginAdmin();
    const total = async (q) => (await get(admin, `/reports/status-wise-mr?${q}`).expect(200)).body.data.rows.reduce((n, r) => n + r.total, 0);

    assert.equal(await total(''), 3);
    assert.equal(await total('state=Karnataka'), 1);
    assert.equal(await total('state=Karnataka&state=kerala'), 2);
    assert.equal(await total('specialty=Cardiology&specialty=Neurology'), 2);
    assert.equal(await total('company=Cipla&company=abbott'), 2);
    assert.equal(await total('company=Cipla&company=Abbott&state=Kerala'), 1);
    await get(admin, `/reports/status-wise-mr?${Array.from({ length: 51 }, (_, i) => `state=S${i}`).join('&')}`).expect(400);
  });
});

describe('Mio Doctors social media pages', () => {
  it('admins set the MR and doctor pages separately; each app gets its own; MRs no longer save their own', async () => {
    const admin = await loginAdmin();
    const [mr, doctor] = await Promise.all([login('mr'), registeredDoctor()]);

    const empty = (await get(mr, '/support/social').expect(200)).body.data;
    assert.deepEqual(empty, { whatsapp: null, youtube: null, linkedin: null, instagram: null, facebook: null });

    await put(admin, '/support/social', {
      mr: { instagram: 'https://instagram.com/miodoctors.mr', youtube: 'https://youtube.com/@miodoctors' },
      doctor: { instagram: 'https://instagram.com/miodoctors' },
    }).expect(200);
    await put(admin, '/support/social', { mr: { linkedin: 'https://www.linkedin.com/company/miodoctors' } }).expect(200);
    const mrPages = (await get(mr, '/support/social').expect(200)).body.data;
    assert.equal(mrPages.instagram, 'https://instagram.com/miodoctors.mr');
    assert.equal(mrPages.linkedin, 'https://www.linkedin.com/company/miodoctors', 'kept the earlier ones');
    assert.equal((await get(doctor, '/support/social').expect(200)).body.data.instagram, 'https://instagram.com/miodoctors');
    const panel = (await get(admin, '/admin/settings/social').expect(200)).body.data;
    assert.equal(panel.mr.youtube, 'https://youtube.com/@miodoctors');
    assert.equal(panel.doctor.youtube, null);

    await put(admin, '/support/social', { mr: { instagram: 'http://insecure.example.com' } }).expect(400);
    await put(admin, '/support/social', { mr: { instagram: null } }).expect(200);
    assert.equal((await get(mr, '/support/social').expect(200)).body.data.instagram, null, 'cleared');
    await put(mr, '/support/social', { mr: { instagram: 'https://x.com' } }).expect(403);

    // Older MR app builds still send their own links: saved without them.
    await put(mr, '/mrs/me/profile', {
      name: 'Rohit Verma',
      qualification: 'B.Pharm',
      gender: 'male',
      age: 28,
      dateOfBirth: '05/06',
      maritalStatus: 'Single',
      company: { name: 'Cipla', type: 'Pharmaceutical', address: 'Hyderabad' },
      joiningDate: '01/01/2025',
      employeeCode: 'E-1',
      designation: 'Medical Representative',
      email: 'rohit@gmail.com',
      specialties: ['Cardiology'],
      division: 'Cardio',
      hq: { name: 'HQ', class: 'Metro', city: 'Hyderabad', district: 'Hyderabad', state: 'Telangana', zone: 'East' },
      referralMobile: nextMobile(),
      social: { instagram: 'https://instagram.com/rohit' },
    }).expect(200);
    assert.equal((await MrProfile.findOne({ user: mr.id }).lean()).social, undefined);
  });
});
