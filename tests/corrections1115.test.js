/**
 * Corrections of 15 Nov 2026: renamed doctor / receptionist and MR ("My MCL")
 * reports, state filter, receptionist-managed availability, lenient optional
 * links, more languages, conference logos, admin downloads.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import ExcelJS from 'exceljs';
import mongoose from 'mongoose';

import {
  P,
  api,
  auth,
  login,
  loginAdmin,
  loginReceptionist,
  nextMobile,
  registeredDoctor,
  reset,
  setup,
  teardown,
  validDoctorFinal,
  validDoctorProfile,
} from './helpers.js';
import { seedCatalog } from '../scripts/catalog.js';
import { makePng } from '../scripts/lib/png.js';
import { runMigrations } from '../scripts/migrate.js';
import { ReceptionistAccess } from '../src/modules/access/receptionistAccess.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { AuditLog } from '../src/modules/audit/audit.js';
import { ConferenceParticipation } from '../src/modules/conferences/conference.models.js';
import { McLEntry } from '../src/modules/mcl/mcl.model.js';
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

async function roleId(owner, name) {
  const { roles } = (await get(owner, '/admin/roles').expect(200)).body.data;
  return roles.find((r) => r.name === name).id;
}

/** A signed-in admin team member with one of the starter roles. */
async function staffMember(owner, roleName) {
  const email = `staff${nextMobile()}@example.com`;
  const res = (await post(owner, '/admin/staff', { name: 'Team Member', email, roleId: await roleId(owner, roleName) }).expect(201)).body.data;
  const signIn = (await api().post(`${P}/auth/admin/login`).send({ email, password: res.temporaryPassword }).expect(200)).body.data;
  const changed = (
    await post({ token: signIn.tokens.accessToken }, '/auth/admin/change-password', { currentPassword: res.temporaryPassword, newPassword: 'A-new-password-42' }).expect(200)
  ).body.data;
  return { id: res.staff.id, token: changed.tokens.accessToken };
}

/** Receptionist approved by `doctor` and signed in. */
async function receptionistOf(doctor, permissions = ['view'], name = 'Priya') {
  const mobile = nextMobile();
  await post(doctor, '/doctors/me/receptionists', { name, mobile, permissions }).expect(201);
  return loginReceptionist(mobile);
}

/** IST 10:30 on `day` plus `minutes`. */
const at = (day, minutes = 0) => new Date(Date.parse(`${day}T05:00:00Z`) + minutes * 60_000);

/**
 * Two months of visits for the report tests:
 *   Arun (Pharmaceutical) → Dr. One: 05 Oct approved, 12 Oct completed, 03 Nov approved,
 *     10 Nov cancelled by MR, 17 Nov pending; → Dr. Two: 20 Oct approved.
 *   Bala (Nutraceutical) → Dr. One: 05 Oct completed, 03 Nov cancelled by the doctor.
 *   Walk-in "Walk In" (no Mio account) → Dr. One: 20 Nov approved.
 * Arun's My MCL: Dr. One and Dr. Three from 01 Sep, Dr. Two from 15 Nov.
 */
async function reportData() {
  const [d1, d2, d3] = await Promise.all([
    registeredDoctor({ name: 'Dr. One' }),
    registeredDoctor({ name: 'Dr. Two', practice: { state: 'Karnataka', city: 'Bengaluru' } }),
    registeredDoctor({ name: 'Dr. Three' }),
  ]);
  const [arun, bala] = await Promise.all([login('mr'), login('mr')]);
  await User.updateOne({ _id: arun.id }, { $set: { name: 'Arun' } });
  await User.updateOne({ _id: bala.id }, { $set: { name: 'Bala' } });
  await MrProfile.updateOne({ user: arun.id }, { $set: { 'company.type': 'Pharmaceutical' } }, { upsert: true });
  await MrProfile.updateOne({ user: bala.id }, { $set: { 'company.type': 'Nutraceutical' } }, { upsert: true });
  const A = { name: 'Arun', company: 'Cipla', division: 'Cardio' };
  const B = { name: 'Bala', company: 'Himalaya', division: 'Wellness' };
  const appt = (doctor, mr, visitor, startAt, status, cancelRole) => ({
    doctor: doctor.id,
    mr: mr?.id,
    visitor,
    startAt,
    endAt: new Date(startAt.getTime() + 15 * 60_000),
    status,
    ...(cancelRole && { cancel: { role: cancelRole, at: startAt } }),
  });
  await Appointment.insertMany([
    appt(d1, arun, A, at('2026-10-05'), 'approved'),
    appt(d1, arun, A, at('2026-10-12'), 'completed'),
    appt(d1, arun, A, at('2026-11-03'), 'approved'),
    appt(d1, arun, A, at('2026-11-10'), 'cancelled', 'mr'),
    appt(d1, arun, A, at('2026-11-17'), 'pending'),
    appt(d2, arun, A, at('2026-10-20'), 'approved'),
    appt(d1, bala, B, at('2026-10-05', 60), 'completed'),
    appt(d1, bala, B, at('2026-11-03', 60), 'cancelled', 'doctor'),
    appt(d1, null, { name: 'Walk In', company: 'Zydus' }, at('2026-11-20'), 'approved'),
  ]);
  // Raw insert keeps the "added on" dates (the model would stamp today).
  await McLEntry.collection.insertMany([
    { mr: toId(arun.id), doctor: toId(d1.id), createdAt: new Date('2026-09-01T00:00:00Z') },
    { mr: toId(arun.id), doctor: toId(d3.id), createdAt: new Date('2026-09-01T00:00:00Z') },
    { mr: toId(arun.id), doctor: toId(d2.id), createdAt: new Date('2026-11-15T00:00:00Z') },
  ]);
  return { d1, d2, d3, arun, bala };
}
const toId = (id) => new McLEntry.base.Types.ObjectId(id);
const PERIOD = '?from=2026-10-01&to=2026-11-30';
const rowsOf = async (who, type, extra = '') => (await get(who, `/reports/${type}${PERIOD}${extra}`).expect(200)).body.data;

describe('Reports renamed (15 Nov 2026)', () => {
  it('lists the five new reports per app, in order, with the client\'s names', async () => {
    const doctor = await registeredDoctor();
    const mr = await login('mr');
    const receptionist = await receptionistOf(doctor);
    const titles = async (who) => (await get(who, '/reports/filters').expect(200)).body.data.reports.map((r) => r.title);
    const doctorTitles = [
      'MR-Month-No of Visits & Date of visits',
      'MR-Month-Highest no of Visits',
      'Month-Company-Division-MR wise Visit Summary',
      'Company Type Wise-MR Visit Report',
      'Appointment Status Wise-MR Report',
    ];
    assert.deepEqual(await titles(doctor), doctorTitles);
    assert.deepEqual(await titles(receptionist), doctorTitles);
    assert.deepEqual(await titles(mr), [
      'Month-Doctor-No of Visits & Date of visits',
      'Month-MY MCL Visit Report Summary',
      'Month-MY MCL Missed Calls Report',
      'Month-Date Wise – No of Doctors Met',
      'Month-Doctor-Appointment Status Report',
    ]);
    // The panel keeps every report and can group them.
    const admin = await loginAdmin();
    const all = (await get(admin, '/reports/filters').expect(200)).body.data.reports;
    assert.equal(all.length, 22);
    assert.deepEqual(all.find((r) => r.type === 'monitoring'), { type: 'monitoring', title: 'Appointment Monitoring Reports', audience: 'doctor', panelOnly: true });
    assert.deepEqual(all.find((r) => r.type === 'mcl-missed'), { type: 'mcl-missed', title: 'Month-MY MCL Missed Calls Report', audience: 'mr', panelOnly: false });
    await get(doctor, `/reports/monitoring${PERIOD}`).expect(403);
    await get(admin, `/reports/monitoring${PERIOD}`).expect(200);
  });

  it('doctor reports: visits and dates per MR and month, ranking, company / division, company type, status', async () => {
    const { d1 } = await reportData();

    const visits = await rowsOf(d1, 'mr-month-visits');
    assert.deepEqual(visits.columns.map((c) => c.label), ['Month', 'MR Name', 'Company', 'Division', 'No. of Visits', 'Dates of Visits']);
    assert.deepEqual(
      visits.rows.map((r) => [r.month, r.mr, r.visits, r.dates]),
      [
        ['Oct 2026', 'Arun', 2, '05, 12'],
        ['Oct 2026', 'Bala', 1, '05'],
        ['Nov 2026', 'Arun', 1, '03'],
        ['Nov 2026', 'Walk In', 1, '20'],
      ],
    );

    const top = await rowsOf(d1, 'mr-month-top');
    assert.deepEqual(
      top.rows.map((r) => [r.month, r.rank, r.mr]),
      [
        ['Oct 2026', 1, 'Arun'],
        ['Oct 2026', 2, 'Bala'],
        ['Nov 2026', 1, 'Arun'],
        ['Nov 2026', 1, 'Walk In'],
      ],
    );

    const summary = await rowsOf(d1, 'month-company-division-mr');
    assert.equal(summary.rows.length, 5);
    const balaNov = summary.rows.find((r) => r.month === 'Nov 2026' && r.mr === 'Bala');
    assert.deepEqual(
      { company: balaNov.company, division: balaNov.division, visits: balaNov.visits, cancelled: balaNov.cancelled, total: balaNov.total },
      { company: 'Himalaya', division: 'Wellness', visits: 0, cancelled: 1, total: 1 },
    );

    const types = await rowsOf(d1, 'company-type-mr');
    assert.deepEqual(
      types.rows.map((r) => [r.type, r.mrs, r.visits, r.pending, r.cancelled, r.total]),
      [
        ['Pharmaceutical', 1, 3, 1, 1, 5],
        ['Nutraceutical', 1, 1, 0, 1, 2],
        ['Walk-in (not on Mio)', 1, 1, 0, 0, 1],
      ],
    );

    const status = await rowsOf(d1, 'status-wise-mr');
    const arun = status.rows.find((r) => r.mr === 'Arun');
    const bala = status.rows.find((r) => r.mr === 'Bala');
    assert.deepEqual(
      [arun.approved, arun.completed, arun.pending, arun.cancelledMr, arun.cancelledDoctor, arun.total],
      [2, 1, 1, 1, 0, 5],
    );
    assert.deepEqual([bala.completed, bala.cancelledMr, bala.cancelledDoctor, bala.cancelledOther, bala.total], [1, 0, 1, 0, 2]);
  });

  it('MR "My MCL" reports: visits and dates per doctor, coverage, missed calls, doctors met, status', async () => {
    const { arun, bala } = await reportData();

    const visits = await rowsOf(arun, 'doctor-month-visits');
    assert.deepEqual(
      visits.rows.map((r) => [r.month, r.doctor, r.visits, r.dates]),
      [
        ['Oct 2026', 'Dr. One', 2, '05, 12'],
        ['Oct 2026', 'Dr. Two', 1, '20'],
        ['Nov 2026', 'Dr. One', 1, '03'],
      ],
    );
    assert.ok(!visits.columns.some((c) => c.key === 'mr'), 'an MR sees only their own rows');

    // Dr. Two joined the list on 15 Nov, so his October visit is outside My MCL.
    const mcl = await rowsOf(arun, 'mcl-summary');
    assert.deepEqual(
      mcl.rows.map((r) => [r.month, r.inMcl, r.visited, r.notVisited, r.visits, r.coverage]),
      [
        ['Oct 2026', 2, 1, 1, 2, 50],
        ['Nov 2026', 3, 1, 2, 1, 33.3],
      ],
    );

    const missed = await rowsOf(arun, 'mcl-missed');
    assert.deepEqual(
      missed.rows.map((r) => [r.month, r.doctor, r.lastVisit, r.cancelled]),
      [
        ['Oct 2026', 'Dr. Three', 'Never', 0],
        ['Nov 2026', 'Dr. Three', 'Never', 0],
        ['Nov 2026', 'Dr. Two', '2026-10-20', 0],
      ],
    );

    const met = await rowsOf(arun, 'date-doctors-met');
    assert.deepEqual(
      met.rows.map((r) => [r.date, r.met, r.visits, r.pending, r.cancelled]),
      [
        ['2026-10-05', 1, 1, 0, 0],
        ['2026-10-12', 1, 1, 0, 0],
        ['2026-10-20', 1, 1, 0, 0],
        ['2026-11-03', 1, 1, 0, 0],
        ['2026-11-10', 0, 0, 0, 1],
        ['2026-11-17', 0, 0, 1, 0],
      ],
    );

    const status = await rowsOf(arun, 'doctor-month-status');
    const novOne = status.rows.find((r) => r.month === 'Nov 2026' && r.doctor === 'Dr. One');
    assert.deepEqual([novOne.approved, novOne.pending, novOne.cancelled, novOne.total], [1, 1, 1, 3]);

    // Bala has no My MCL: months with zero doctors.
    const empty = await rowsOf(bala, 'mcl-summary');
    assert.deepEqual(empty.rows.map((r) => [r.inMcl, r.coverage]), [[0, 0], [0, 0]]);

    // The panel runs MR reports across MRs, with an MR column.
    const admin = await loginAdmin();
    const all = await rowsOf(admin, 'mcl-summary');
    assert.deepEqual(all.rows.map((r) => [r.month, r.mr, r.inMcl]), [['Oct 2026', 'Arun', 2], ['Nov 2026', 'Arun', 3]]);
    const one = await rowsOf(admin, 'doctor-month-visits', `&mrId=${arun.id}`);
    assert.equal(one.columns[1].key, 'mr');
    assert.equal(one.rows.length, 3);
  });

  it('state filter: narrows every report, lists states, never widens a receptionist\'s scope', async () => {
    const { d1 } = await reportData();
    const admin = await loginAdmin();
    const filters = (await get(admin, '/reports/filters').expect(200)).body.data;
    assert.deepEqual(filters.states, ['Karnataka', 'Telangana']);

    const karnataka = await rowsOf(admin, 'status-wise-mr', '&state=karnataka');
    assert.deepEqual(karnataka.rows.map((r) => [r.mr, r.total]), [['Arun', 1]]);
    const telangana = await rowsOf(admin, 'status-wise-mr', '&state=Telangana');
    assert.equal(telangana.rows.reduce((a, r) => a + r.total, 0), 8);

    const receptionist = await receptionistOf(d1);
    assert.equal((await rowsOf(receptionist, 'status-wise-mr', '&state=Karnataka')).rows.length, 0);
    assert.equal((await rowsOf(receptionist, 'status-wise-mr', '&state=Telangana')).rows.length, 3);
  });
});

const patch = (who, p, body = {}) => api().patch(`${P}${p}`).set(auth(who.token)).send(body);
const put = (who, p, body = {}) => api().put(`${P}${p}`).set(auth(who.token)).send(body);
const profileOf = async (who) => (await get(who, '/me').expect(200)).body.data.profile;

describe('Receptionist changes the doctor\'s availability', () => {
  it('needs the "availability" permission on an active link; the doctor is told and the audit log names the receptionist', async () => {
    const doctor = await registeredDoctor({ name: 'Dr. One', availability: 'auto' });
    const other = await registeredDoctor({ name: 'Dr. Other' });
    const allowed = await receptionistOf(doctor, ['view', 'availability'], 'Thiru');
    const viewOnly = await receptionistOf(doctor, ['view'], 'Meena');

    const mine = (await get(allowed, '/receptionists/me/doctors').expect(200)).body.data;
    assert.deepEqual([mine[0].availability, mine[0].permissions.includes('availability')], ['manual', true]);

    const url = `/receptionists/me/doctors/${doctor.id}/availability`;
    assert.deepEqual((await patch(allowed, url, { availability: 'unavailable' }).expect(200)).body.data, { availability: 'unavailable' });
    assert.equal((await profileOf(doctor)).availability, 'unavailable');
    const notes = (await get(doctor, '/notifications').expect(200)).body.data;
    const note = notes.find((n) => n.type === 'availability.changed');
    assert.equal(note.body, 'Thiru (receptionist) set you to Unavailable (Out of clinic)');
    const log = await AuditLog.findOne({ action: 'doctor.availability_changed', 'actor.role': 'receptionist' }).lean();
    assert.ok(log, 'audit entry by the receptionist');

    // Same status again: saved, no second notification.
    await patch(allowed, url, { availability: 'unavailable' }).expect(200);
    const again = (await get(doctor, '/notifications').expect(200)).body.data.filter((n) => n.type === 'availability.changed');
    assert.equal(again.length, 1);

    assert.equal((await patch(viewOnly, url, { availability: 'auto' }).expect(403)).body.error.code, 'AVAILABILITY_FORBIDDEN');
    await patch(allowed, `/receptionists/me/doctors/${other.id}/availability`, { availability: 'auto' }).expect(403);
    await patch(allowed, url, { availability: 'sometimes' }).expect(400);
    await patch(doctor, url, { availability: 'auto' }).expect(403);

    // The doctor switches the permission off, or removes the receptionist.
    await patch(doctor, `/doctors/me/receptionists/${allowed.id}`, { permissions: ['view'] }).expect(200);
    await patch(allowed, url, { availability: 'auto' }).expect(403);
    await patch(doctor, `/doctors/me/receptionists/${allowed.id}`, { permissions: ['view', 'availability'] }).expect(200);
    await patch(allowed, url, { availability: 'manual' }).expect(200);
    await patch(doctor, `/doctors/me/receptionists/${allowed.id}`, { status: 'inactive' }).expect(200);
    await patch(allowed, url, { availability: 'auto' }).expect(403);
    assert.equal((await profileOf(doctor)).availability, 'manual');
  });

  it('requests start with the permission on; the migration adds it to existing links and rolls back', async () => {
    const [d1, d2] = await Promise.all([registeredDoctor(), registeredDoctor()]);
    const receptionist = await receptionistOf(d1);
    await post(receptionist, '/receptionists/me/doctor-access', { doctor: (await profileOf(d2)).code }).expect(200);
    const pending = await ReceptionistAccess.findOne({ doctor: d2.id, receptionist: receptionist.id }).lean();
    assert.deepEqual([pending.status, pending.permissions], ['pending', ['view', 'availability']]);

    const db = mongoose.connection.db;
    await ReceptionistAccess.updateMany({}, { $set: { permissions: ['view', 'book'] } });
    await db.collection('migrations').deleteMany({});
    const before = ['20261004-001-locations-and-banners.js', '20261015-001-ui-changes-oct-2026.js', '20261018-001-app-corrections.js', '20261111-001-plans-quarterly.js'];
    for (const [i, name] of before.entries()) await db.collection('migrations').insertOne({ name, appliedAt: new Date(i) });
    await runMigrations('up', { quiet: true });
    for (const g of await ReceptionistAccess.find().lean()) assert.deepEqual(g.permissions, ['view', 'book', 'availability']);
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 specialties (newest)
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 HQ names
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 divisions
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 companies
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 districts
    await runMigrations('down', { quiet: true }); // 19 Dec 2026 client state list
    await runMigrations('down', { quiet: true }); // 1 Dec 2026
    await runMigrations('down', { quiet: true }); // 30 Nov 2026
    await runMigrations('down', { quiet: true });
    for (const g of await ReceptionistAccess.find().lean()) assert.deepEqual(g.permissions, ['view', 'book']);
  });
});

describe('Optional links never block a form', () => {
  it('completes links without https://, leaves out text that is not a link, saves the rest', async () => {
    const doctor = await login('doctor');
    const profile = validDoctorProfile();
    await put(doctor, '/doctors/me/profile', { ...profile, practice: { ...profile.practice, gpsLink: 'dudjdjj' } }).expect(200);
    let saved = await profileOf(doctor);
    assert.equal(saved.practice.gpsLink, undefined);
    assert.equal(saved.practice.city, 'Hyderabad');

    await put(doctor, '/doctors/me/profile', { ...profile, practice: { ...profile.practice, gpsLink: ' maps.app.goo.gl/AbC123 ' } }).expect(200);
    assert.equal((await profileOf(doctor)).practice.gpsLink, 'https://maps.app.goo.gl/AbC123');

    const social = { instagram: 'www.instagram.com/dr.one', youtube: 'my channel', linkedin: 'https://linkedin.com/in/drone', facebook: '' };
    await put(doctor, '/doctors/me/final', { ...validDoctorFinal(), social }).expect(200);
    saved = await profileOf(doctor);
    assert.deepEqual(
      { ...saved.social },
      { instagram: 'https://www.instagram.com/dr.one', linkedin: 'https://linkedin.com/in/drone' },
    );
  });
});

describe('Languages', () => {
  it('accepts the other Indian languages and refuses unknown codes', async () => {
    const mr = await login('mr');
    for (const language of ['ta', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'or', 'as', 'ur', 'hi', 'te', 'en']) {
      assert.equal((await patch(mr, '/me/settings', { language }).expect(200)).body.data.settings?.language ?? language, language);
    }
    assert.equal((await get(mr, '/me').expect(200)).body.data.user.settings.language, 'en');
    await patch(mr, '/me/settings', { language: 'fr' }).expect(400);
  });
});

describe('Conference logo', () => {
  const upload = (who, buf, purpose = 'logo') =>
    api().post(`${P}/admin/uploads/images?purpose=${purpose}`).set(auth(who.token)).set('Content-Type', 'image/png').send(buf);
  const conference = { title: 'ANCIPS 2027', startDate: '2027-01-07', endDate: '2027-01-10', city: 'Madurai', status: 'draft' };

  it('uploads a logo, swaps it for a link, removes it; only admins with Conferences may upload', async () => {
    const admin = await loginAdmin();
    const key = (await upload(admin, makePng(400, 200)).expect(201)).body.data.key;
    assert.match(key, /^logos\/[a-f0-9]{32}\.png$/);
    const c = (await post(admin, '/conferences', { ...conference, logoKey: key }).expect(201)).body.data;
    assert.match(c.logoUrl, /^http:\/\/localhost:\d+\/uploads\/logos\/[a-f0-9]{32}\.png$/);
    await api().get(new URL(c.logoUrl).pathname).expect(200);

    const linked = (await patch(admin, `/conferences/${c.id}`, { logoUrl: 'https://example.com/logo.png' }).expect(200)).body.data;
    assert.deepEqual([linked.logoUrl, linked.logoKey], ['https://example.com/logo.png', undefined]);
    const removed = (await patch(admin, `/conferences/${c.id}`, { logoUrl: null }).expect(200)).body.data;
    assert.deepEqual([removed.logoUrl, removed.logoKey], [undefined, undefined]);

    await patch(admin, `/conferences/${c.id}`, { logoKey: 'banners/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png' }).expect(400);
    assert.equal((await upload(admin, makePng(800, 100)).expect(400)).body.error.code, 'UPLOAD_RATIO');
    assert.equal((await upload(admin, makePng(40, 40)).expect(400)).body.error.code, 'UPLOAD_TOO_SMALL');

    const finance = await staffMember(admin, 'Finance');
    await upload(finance, makePng(400, 200)).expect(403);
    const operations = await staffMember(admin, 'Operations');
    await upload(operations, makePng(400, 200)).expect(201);
  });
});

describe('Admin downloads (15 Nov 2026)', () => {
  const binary = (res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };
  const download = (who, p) => api().get(`${P}${p}`).set(auth(who.token)).buffer(true).parse(binary);
  const sheetsOf = async (buf) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    return wb.worksheets;
  };
  /** Header labels (row 4) and data rows of a worksheet, as plain values. */
  const table = (ws) => {
    const values = (r) => ws.getRow(r).values.slice(1);
    const rows = [];
    for (let r = 5; r <= ws.rowCount; r++) rows.push(values(r));
    return { header: values(4), rows };
  };

  /** SM = an MR on Mio (Ravi) for two doctors, an unknown number for one, none for one. */
  async function enrolled() {
    const ravi = await login('mr');
    await User.updateOne({ _id: ravi.id }, { $set: { name: 'Ravi' } });
    const d = await Promise.all([
      registeredDoctor({ name: 'Dr. A' }),
      registeredDoctor({ name: 'Dr. B', practice: { state: 'Karnataka', city: 'Bengaluru' } }),
      registeredDoctor({ name: 'Dr. C' }),
      registeredDoctor({ name: 'Dr. D' }),
    ]);
    const unknown = nextMobile();
    await DoctorProfile.updateOne({ user: d[0].id }, { $set: { referralMobile: ravi.mobile } });
    await DoctorProfile.updateOne({ user: d[1].id }, { $set: { referralMobile: ravi.mobile } });
    await DoctorProfile.updateOne({ user: d[2].id }, { $set: { referralMobile: unknown } });
    return { ravi, d, unknown };
  }

  it('complete profiles, SM detail and consultation report are Super Admin only; summaries follow section permissions', async () => {
    const owner = await loginAdmin();
    await enrolled();
    const operations = await staffMember(owner, 'Operations');
    const finance = await staffMember(owner, 'Finance');
    for (const p of ['/admin/exports/profiles/doctor', '/admin/exports/profiles/mr', '/admin/exports/sm-referrals/doctors', '/admin/exports/consultation']) {
      assert.equal((await get(operations, p).expect(403)).body.error.code, 'SUPER_ADMIN_ONLY', p);
      await download(owner, p).expect(200);
    }
    await get(operations, '/admin/exports/sm-referrals').expect(200);
    await get(finance, '/admin/exports/conference-participation?format=json').expect(403);
    await get(operations, '/admin/exports/conference-participation?format=json').expect(200);
    const mr = await login('mr');
    await get(mr, '/admin/exports/sm-referrals').expect(403);
    // Every download is logged with its row count.
    const logs = await AuditLog.find({ action: 'export.downloaded' }).lean();
    assert.ok(logs.some((l) => l.entityId === 'doctor-profiles' && l.after.rows === 4));
  });

  it('doctor profiles: the client\'s 35 fields in order, readable values, filters', async () => {
    const owner = await loginAdmin();
    const { ravi, d } = await enrolled();
    const res = await download(owner, '/admin/exports/profiles/doctor').expect(200);
    assert.match(res.headers['content-disposition'], /attachment; filename="doctor-profiles_\d{4}-\d{2}-\d{2}\.xlsx"/);
    const [ws] = await sheetsOf(res.body);
    const { header, rows } = table(ws);
    assert.deepEqual(header.slice(0, 39), [
      'Mio Code', 'Doctor Name', 'Qualification', 'Gender', 'Age', 'Mobile Number', 'DOB', 'DOM', 'Marital Status', 'Email ID',
      'Practicing Specialty', 'Sub-Specialty', 'Home Town', 'Practicing Place Type', 'Preferred Place for MR Appointment', 'Address',
      'Zone', 'State', 'Practicing Location Type', 'Clinic/Hospital Location Category', 'MR Calls Available On',
      'MR Call Appointment Time Slot', 'Maximum Number of Appointments', 'Pharma Company Type (Allowed for Making Calls)',
      'Receptionist Name', 'Receptionist Contact No', 'Pharmacy Name', 'Pharmacist/In charge Name', 'Pharmacist/In charge Mobile No',
      'Referral SM Mobile No', 'Patient Consultation Days', 'Patient Consultation Timings', 'New Patient Consultation Fees',
      'Average Number of Patient Flow/Day', 'WhatsApp', 'YouTube', 'LinkedIn', 'Instagram', 'Facebook',
    ]);
    assert.equal(rows.length, 4);
    const a = Object.fromEntries(header.map((h, i) => [h, rows.find((r) => r[1] === 'Dr. A')[i]]));
    assert.equal(a['Mobile Number'], `+91 ${d[0].mobile}`);
    assert.equal(a.Gender, 'Male');
    assert.equal(a['MR Calls Available On'], 'Mon, Tue, Wed, Thu, Fri, Sat, Sun');
    assert.equal(a['MR Call Appointment Time Slot'], '10:00 AM – 04:00 PM');
    assert.equal(a['Maximum Number of Appointments'], 24);
    assert.equal(a['Pharma Company Type (Allowed for Making Calls)'], 'All');
    assert.equal(a['New Patient Consultation Fees'], '₹800');
    assert.equal(a['Average Number of Patient Flow/Day'], 60);
    assert.equal(a['Referral SM Mobile No'], ravi.mobile);
    assert.equal(a.Religion, 'Hindu');

    const karnataka = await download(owner, '/admin/exports/profiles/doctor?state=karnataka').expect(200);
    assert.deepEqual(table((await sheetsOf(karnataka.body))[0]).rows.map((r) => r[1]), ['Dr. B']);
    await User.updateOne({ _id: d[3].id }, { $set: { status: 'deleted' } });
    const live = await download(owner, '/admin/exports/profiles/doctor').expect(200);
    assert.equal(table((await sheetsOf(live.body))[0]).rows.length, 3);
    const future = await download(owner, '/admin/exports/profiles/doctor?from=2099-01-01').expect(200);
    assert.equal(table((await sheetsOf(future.body))[0]).rows.length, 0);
    await get(owner, '/admin/exports/profiles/doctor?from=2026-02-01&to=2026-01-01').expect(400);
    await get(owner, '/admin/exports/profiles/admin').expect(400);
  });

  it('MR and receptionist profiles', async () => {
    const owner = await loginAdmin();
    const doctor = await registeredDoctor({ name: 'Dr. A' });
    await receptionistOf(doctor, ['view'], 'Priya');
    const mr = await login('mr');
    await MrProfile.updateOne(
      { user: mr.id },
      { $set: { code: 'MR00001', company: { name: 'Cipla', type: 'Pharmaceutical' }, division: 'Cardio', hq: { state: 'Telangana' }, social: { linkedin: 'https://linkedin.com/in/x' } } },
      { upsert: true },
    );
    const mrs = table((await sheetsOf((await download(owner, '/admin/exports/profiles/mr').expect(200)).body))[0]);
    const row = Object.fromEntries(mrs.header.map((h, i) => [h, mrs.rows[0][i]]));
    assert.deepEqual([row['Company Name'], row['Company Type'], row.Division, row.LinkedIn], ['Cipla', 'Pharmaceutical', 'Cardio', 'https://linkedin.com/in/x']);

    const recs = table((await sheetsOf((await download(owner, '/admin/exports/profiles/receptionist').expect(200)).body))[0]);
    const tagged = recs.header.indexOf('Tagged Doctors');
    assert.match(recs.rows[0][tagged], /^DR\d+ \(Active\)$/);
  });

  it('SM summary for admins (JSON, Excel, PDF) and SM detail for the Super Admin', async () => {
    const owner = await loginAdmin();
    const { ravi, unknown } = await enrolled();
    const summary = (await get(owner, '/admin/exports/sm-referrals').expect(200)).body.data;
    assert.deepEqual(
      summary.rows.map((r) => [r.sm, r.name, r.doctors]),
      [
        [`+91 ${ravi.mobile}`, 'Ravi (MR)', 2],
        [`+91 ${unknown}`, 'Not on Mio', 1],
        ['No SM number given', '—', 1],
      ],
    );
    assert.equal(summary.total, 4);
    const ka = (await get(owner, '/admin/exports/sm-referrals?state=Karnataka').expect(200)).body.data;
    assert.deepEqual(ka.rows.map((r) => r.doctors), [1]);
    const pdf = await download(owner, '/admin/exports/sm-referrals?format=pdf').expect(200);
    assert.equal(pdf.body.subarray(0, 5).toString('latin1'), '%PDF-');
    await download(owner, '/admin/exports/sm-referrals?format=xlsx').expect(200);

    const detail = table((await sheetsOf((await download(owner, '/admin/exports/sm-referrals/doctors').expect(200)).body))[0]);
    assert.deepEqual(detail.header.slice(0, 4), ['SM Mobile No', 'SM Name (if on Mio)', 'Mio Code', 'Doctor Name']);
    assert.equal(detail.rows.length, 3, 'doctors without an SM number are left out');
    const one = table((await sheetsOf((await download(owner, `/admin/exports/sm-referrals/doctors?sm=${unknown}`).expect(200)).body))[0]);
    assert.deepEqual(one.rows.map((r) => r[3]), ['Dr. C']);
  });

  it('consultation fee & patient flow: one row per doctor plus counts per fee range and flow band', async () => {
    const owner = await loginAdmin();
    const { d } = await enrolled();
    await DoctorProfile.updateOne({ user: d[1].id }, { $set: { consultation: { feeRange: 'above-10000', avgPatientsPerDay: 10 } } });
    await DoctorProfile.updateOne({ user: d[2].id }, { $unset: { consultation: '' } });
    const report = (await get(owner, '/admin/exports/consultation?format=json').expect(200)).body.data;
    assert.equal(report.rows.length, 4);
    assert.deepEqual(report.sheets[0].rows.map((r) => [r.band, r.doctors, r.share]), [
      ['₹501 – ₹1,000', 2, 50],
      ['More than ₹10,000', 1, 25],
      ['Not given', 1, 25],
    ]);
    assert.deepEqual(report.sheets[1].rows.map((r) => [r.band, r.doctors]), [
      ['1 – 10', 1],
      ['51 – 75', 2],
      ['Not given', 1],
    ]);
    const sheets = await sheetsOf((await download(owner, '/admin/exports/consultation?format=xlsx').expect(200)).body);
    assert.deepEqual(sheets.map((s) => s.name), ['Doctor Consultation Fee & Avera', 'Doctors by Consultation Fee', 'Doctors by Patient Flow']);
    const pdf = await download(owner, '/admin/exports/consultation?format=pdf').expect(200);
    assert.equal(pdf.body.subarray(0, 5).toString('latin1'), '%PDF-');
  });

  it('conference participation plan: doctor details and status; mobile and email only for the Super Admin', async () => {
    const owner = await loginAdmin();
    const [a, b] = await Promise.all([registeredDoctor({ name: 'Dr. A' }), registeredDoctor({ name: 'Dr. B' })]);
    const conf = (await post(owner, '/conferences', { title: 'ANCIPS 2027', startDate: '2099-01-07', endDate: '2099-01-10', venue: 'The Residency', city: 'Madurai' }).expect(201)).body.data;
    const past = (await post(owner, '/conferences', { title: 'Old Meet', startDate: '2020-01-07', endDate: '2020-01-08' }).expect(201)).body.data;
    await put(a, `/conferences/${conf.id}/participation`, { status: 'planning' }).expect(200);
    await put(b, `/conferences/${conf.id}/participation`, { status: 'registered' }).expect(200);
    await ConferenceParticipation.create({ conference: past.id, doctor: a.id, status: 'more_info' });

    const full = (await get(owner, '/admin/exports/conference-participation?format=json').expect(200)).body.data;
    assert.deepEqual(
      full.rows.map((r) => [r.conference, r.doctor, r.participation, r.mobile]),
      [
        ['ANCIPS 2027', 'Dr. B', 'Already Registered', `+91 ${b.mobile}`],
        ['ANCIPS 2027', 'Dr. A', 'Planning to Attend', `+91 ${a.mobile}`],
      ],
    );
    assert.equal(full.rows[0].venue, 'The Residency, Madurai');
    const all = (await get(owner, '/admin/exports/conference-participation?format=json&when=all').expect(200)).body.data;
    assert.equal(all.rows.length, 3);
    const planning = (await get(owner, `/admin/exports/conference-participation?format=json&conferenceId=${conf.id}&status=planning`).expect(200)).body.data;
    assert.deepEqual(planning.rows.map((r) => r.doctor), ['Dr. A']);

    const operations = await staffMember(owner, 'Operations');
    const limited = (await get(operations, '/admin/exports/conference-participation?format=json').expect(200)).body.data;
    assert.ok(!limited.columns.some((c) => c.key === 'mobile' || c.key === 'email'));
    assert.ok(!JSON.stringify(limited.rows).includes(a.mobile));
    const xlsx = await download(owner, '/admin/exports/conference-participation').expect(200);
    assert.match(xlsx.headers['content-type'], /spreadsheetml/);
  });
});
