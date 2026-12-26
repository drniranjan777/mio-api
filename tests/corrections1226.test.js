/**
 * Corrections of 26 Dec 2026: MRs book the open month only, appointments show
 * the MR's current name and company, and MRs see a doctor's social pages but
 * never the WhatsApp number.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, registeredDoctor, reset, setup, slot, teardown } from './helpers.js';
import { seedCatalog } from '../scripts/catalog.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { lastBookableDate } from '../src/modules/appointments/schedule.js';
import { DoctorProfile, MrProfile } from '../src/modules/profiles/profile.models.js';
import { User } from '../src/modules/users/user.model.js';

before(setup);
after(teardown);
beforeEach(async () => {
  await reset();
  await seedCatalog();
});

const get = (who, p) => api().get(`${P}${p}`).set(auth(who.token));
const post = (who, p, body = {}) => api().post(`${P}${p}`).set(auth(who.token)).send(body);

/** First Monday at least `n` months after this one, "YYYY-MM-DD". */
function mondayIn(n) {
  const now = new Date(Date.now() + 330 * 60_000);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1));
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const at = (date, hhmm) => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

describe('MR booking opens month by month', () => {
  it('the last open date is the end of the month in Indian time', () => {
    const last = (iso, ahead = 0) => lastBookableDate(new Date(iso), ahead);
    assert.equal(last('2026-12-26T10:00:00+05:30'), '2026-12-31');
    assert.equal(last('2027-01-31T23:59:00+05:30'), '2027-01-31');
    assert.equal(last('2027-02-01T00:00:00+05:30'), '2027-02-28', 'the next month opens at midnight on the 1st');
    assert.equal(last('2028-02-10T10:00:00+05:30'), '2028-02-29');
    assert.equal(last('2026-12-26T10:00:00+05:30', 1), '2027-01-31');
  });

  it('MRs cannot see free slots, book or move into a closed month; the doctor may', async () => {
    const doctor = await registeredDoctor();
    const mr = await login('mr');
    // Tests open one extra month (tests/helpers.js), so three ahead is closed.
    const date = mondayIn(3);
    const startAt = at(date, '10:00');

    const day = (await get(mr, `/doctors/${doctor.id}/slots?date=${date}`).expect(200)).body.data;
    assert.deepEqual([day.notOpen, day.available, day.windows[0].available, day.slots[0].available], [true, 0, false, false]);
    assert.equal(day.bookableUntil, lastBookableDate());
    const list = (await get(mr, `/doctors?date=${date}`).expect(200)).body.data;
    assert.equal(list.find((d) => d.id === doctor.id).slotsLeft, 0);

    for (const body of [{ startAt }, { startAt, wholeSlot: true, slotNumber: 1 }]) {
      const res = await post(mr, '/appointments', { doctorId: doctor.id, ...body }).expect(422);
      assert.equal(res.body.error.code, 'MONTH_NOT_OPEN');
    }
    const appt = (await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0) }).expect(201)).body.data;
    for (const body of [{ startAt }, { startAt, wholeSlot: true }]) {
      const res = await post(mr, `/appointments/${appt.id}/reschedule`, body).expect(422);
      assert.equal(res.body.error.code, 'MONTH_NOT_OPEN');
    }

    const mine = (await get(doctor, `/doctors/${doctor.id}/slots?date=${date}`).expect(200)).body.data;
    assert.deepEqual([mine.notOpen, mine.windows[0].available], [false, true]);
    await post(doctor, `/appointments/${appt.id}/reschedule`, { startAt }).expect(200);
    // The booking stays, also for the MR, who may still cancel it.
    const kept = (await get(mr, `/appointments/${appt.id}`).expect(200)).body.data;
    assert.equal(kept.date, date);
    await post(mr, `/appointments/${appt.id}/cancel`, {}).expect(200);
  });
});

describe("The MR's current details on appointments", () => {
  it('a changed name, company and division show on earlier bookings; reports keep the company', async () => {
    const doctor = await registeredDoctor();
    const mr = await login('mr');
    await User.updateOne({ _id: mr.id }, { name: '9700563143' });
    await MrProfile.findOneAndUpdate({ user: mr.id }, { $set: { company: { name: 'Nixon Webb' }, division: 'Other' } }, { upsert: true });
    const booked = (await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0) }).expect(201)).body.data;

    await User.updateOne({ _id: mr.id }, { name: 'Rohit Verma' });
    await MrProfile.updateOne({ user: mr.id }, { $set: { 'company.name': 'Fujifilm Healthcare', division: 'OPHTHAL' } });
    const now = { name: 'Rohit Verma', company: 'Fujifilm Healthcare', division: 'OPHTHAL' };
    for (const who of [doctor, mr]) {
      const [a] = (await get(who, '/appointments').expect(200)).body.data;
      assert.deepEqual(a.visitor, now);
      assert.deepEqual((await get(who, `/appointments/${booked.id}`).expect(200)).body.data.visitor, now);
    }
    // What was saved with the booking stays (reports use it).
    assert.equal((await Appointment.findById(booked.id).lean()).visitor.company, 'Nixon Webb');

    // Walk-ins and deleted accounts keep the saved name.
    const walkIn = (await post(doctor, '/appointments', { startAt: slot(4), visitor: { name: 'Ravi Kumar', company: 'Cipla' } }).expect(201)).body.data;
    assert.deepEqual([walkIn.visitor.name, walkIn.visitor.company], ['Ravi Kumar', 'Cipla']);
    await User.updateOne({ _id: mr.id }, { status: 'deleted', name: 'Deleted user' });
    const gone = (await get(doctor, `/appointments/${booked.id}`).expect(200)).body.data;
    assert.equal(gone.visitor.name, '9700563143');
  });
});

describe("A doctor's social pages for MRs", () => {
  it('pages the doctor filled in, never WhatsApp', async () => {
    const doctor = await registeredDoctor();
    const plain = await registeredDoctor({ name: 'Dr. NoPages' });
    const mr = await login('mr');
    await DoctorProfile.updateOne({ user: doctor.id }, { $set: { social: { whatsapp: '9876543210', instagram: 'https://instagram.com/drasha', youtube: 'https://youtube.com/@drasha' } } });
    await DoctorProfile.updateOne({ user: plain.id }, { $set: { social: { whatsapp: '9876543211' } } });
    const pages = { instagram: 'https://instagram.com/drasha', youtube: 'https://youtube.com/@drasha' };

    const list = (await get(mr, '/doctors').expect(200)).body.data;
    assert.deepEqual(list.find((d) => d.id === doctor.id).social, pages);
    assert.equal(list.find((d) => d.id === plain.id).social, undefined);
    assert.deepEqual((await get(mr, `/doctors/${doctor.id}`).expect(200)).body.data.social, pages);
    const appt = (await post(mr, '/appointments', { doctorId: doctor.id, startAt: slot(0) }).expect(201)).body.data;
    assert.deepEqual(appt.doctor.social, pages);
    for (const p of ['/doctors', `/doctors/${doctor.id}`, `/doctors/${plain.id}`, '/appointments', `/appointments/${appt.id}`]) {
      const res = await get(mr, p).expect(200);
      assert.doesNotMatch(JSON.stringify(res.body), /whatsapp|987654321[01]/i, p);
    }
    // The doctor still sees their own number.
    assert.equal((await get(doctor, `/doctors/${doctor.id}`).expect(200)).body.data.social.whatsapp, '9876543210');
  });
});
