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

describe('Available MR slots follow the doctor\'s daily maximum', () => {
  it('caps the count at the maximum minus bookings, and follows a changed maximum', async () => {
    const doctor = await registeredDoctor({ availability: 'auto' });
    const mr = await login('mr');
    const setMax = (maxPerDay) =>
      put(doctor, '/doctors/me/final', { ...validDoctorFinal(), mrCall: { ...validDoctorFinal().mrCall, maxPerDay } }).expect(200);
    const slots = async () => (await get(mr, `/doctors/${doctor.id}/slots?date=${dayStr()}`).expect(200)).body.data;

    // 10:00–16:00 in 15-minute slots = 24 slots, maximum 20.
    let day = await slots();
    assert.equal(day.slots.length, 24);
    assert.equal(day.available, 20);

    await setMax(5);
    day = await slots();
    assert.deepEqual([day.maxPerDay, day.available], [5, 5]);

    await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0) }).expect(201);
    await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(1) }).expect(201);
    day = await slots();
    assert.deepEqual([day.booked, day.available], [2, 3]);

    await setMax(2);
    day = await slots();
    assert.equal(day.available, 0);
    assert.ok(day.slots.every((s) => !s.available), 'a full day locks every slot');

    // Raising it well above the hours is capped by the free slots (24 - 2 booked).
    await setMax(50);
    assert.equal((await slots()).available, 22);

    // The doctor list card says the same.
    await setMax(4);
    const list = (await get(mr, `/doctors?date=${dayStr()}`).expect(200)).body.data;
    assert.equal(list.find((d) => d.id === doctor.id).slotsLeft, 2);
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
