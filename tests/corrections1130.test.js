/**
 * Corrections of 30 Nov 2026: the doctor's daily maximum caps the available
 * MR slots, tick-box (several values) report filters, Mio Doctors social
 * media pages set by admins for MRs and doctors (MRs no longer save their own).
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, bookableDay, login, loginAdmin, nextMobile, registeredDoctor, reset, setup, slot, teardown, validDoctorFinal } from './helpers.js';
import { seedCatalog } from '../scripts/catalog.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { MrProfile } from '../src/modules/profiles/profile.models.js';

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

/** IST "HH:MM" of a slot. */
const hhmm = (iso) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(11, 16);

describe('MR slots: as many as the doctor\'s daily maximum, spread over the MR hours', () => {
  it('shows exactly the maximum, spread out; bookings use those times; count follows bookings and changes', async () => {
    const doctor = await registeredDoctor();
    const [mr1, mr2, mr3] = await Promise.all([login('mr'), login('mr'), login('mr')]);
    const setCall = (mrCall) =>
      put(doctor, '/doctors/me/final', { ...validDoctorFinal(), mrCall: { ...validDoctorFinal().mrCall, ...mrCall } }).expect(200);
    const slots = async () => (await get(mr1, `/doctors/${doctor.id}/slots?date=${dayStr()}`).expect(200)).body.data;

    // The client's example: 1:00–5:15 PM, 5 a day → 5 slots, not 17.
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 5 });
    let day = await slots();
    assert.deepEqual(day.slots.map((s) => hhmm(s.startAt)), ['13:00', '13:51', '14:42', '15:33', '16:24']);
    assert.equal(day.available, 5);

    // Only those times can be booked.
    const off = new Date(new Date(day.slots[0].startAt).getTime() + 15 * 60_000).toISOString();
    assert.equal((await post(mr1, '/appointments', { doctorId: doctor.id, startAt: off }).expect(422)).body.error.code, 'SLOT_UNAVAILABLE');
    await post(mr1, '/appointments', { doctorId: doctor.id, startAt: day.slots[0].startAt }).expect(201);
    await post(mr2, '/appointments', { doctorId: doctor.id, startAt: day.slots[2].startAt }).expect(201);
    day = await slots();
    assert.deepEqual([day.booked, day.available], [2, 3]);
    assert.deepEqual(day.slots.map((s) => s.available), [false, true, false, true, true]);

    // Maximum lowered to 2: the day is full.
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 2 });
    day = await slots();
    assert.equal(day.available, 0);
    assert.ok(day.slots.every((s) => !s.available));
    await post(mr3, '/appointments', { doctorId: doctor.id, startAt: day.slots[1].startAt }).expect(422);

    // 9 AM–5 PM, 20 a day: every 24 minutes over the whole window, 20 slots.
    await setCall({ from: '09:00', to: '17:00', maxPerDay: 20 });
    day = await slots();
    assert.equal(day.slots.length, 20);
    assert.deepEqual([hhmm(day.slots[1].startAt), hhmm(day.slots[19].startAt)], ['09:24', '16:36']);
    const beyond = new Date(new Date(day.slots[19].startAt).getTime() + 24 * 60_000).toISOString();
    assert.equal((await post(mr3, '/appointments', { doctorId: doctor.id, startAt: beyond }).expect(422)).body.error.code, 'SLOT_UNAVAILABLE');

    // A maximum above what fits in 15-minute steps: every 15 minutes, as before.
    await setCall({ from: '10:00', to: '11:00', maxPerDay: 10 });
    day = await slots();
    assert.deepEqual(day.slots.map((s) => hhmm(s.startAt)), ['10:00', '10:15', '10:30', '10:45']);

    // The doctor list card counts the same way (4 a day, 2 booked).
    await setCall({ from: '13:00', to: '17:15', maxPerDay: 4 });
    const list = (await get(mr1, `/doctors?date=${dayStr()}`).expect(200)).body.data;
    assert.equal(list.find((d) => d.id === doctor.id).slotsLeft, 2);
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
