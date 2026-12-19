/** Doctor practicing specialties (19 Dec 2026): app dropdown data and admin add / edit / delete. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, loginAdmin, registeredDoctor, reset, setup, teardown } from './helpers.js';
import { runMigrations } from '../scripts/migrate.js';
import { DOCTOR_SPECIALTIES } from '../migrations/data/doctor-specialties-2026.js';
import { Specialty } from '../src/modules/specialties/specialty.model.js';

before(setup);
after(teardown);
beforeEach(async () => {
  await reset();
  await runMigrations('up', { quiet: true });
});

const as = (who) => ({
  get: (p) => api().get(`${P}${p}`).set(auth(who.token)),
  post: (p, b) => api().post(`${P}${p}`).set(auth(who.token)).send(b),
  patch: (p, b) => api().patch(`${P}${p}`).set(auth(who.token)).send(b),
  del: (p) => api().delete(`${P}${p}`).set(auth(who.token)),
});

const LONGEST = 'Orthopaedics (Joint Replacement & Arthroplasty/Spine Surgery/Sports Medicine & Arthroscopy/Trauma & General)';

describe('Specialties', () => {
  it('seeds the client list (trimmed, "Others" kept)', async () => {
    assert.equal(await Specialty.countDocuments(), DOCTOR_SPECIALTIES.length);
    assert.ok(await Specialty.exists({ name: 'ENT' }), 'trailing space trimmed');
    assert.ok(await Specialty.exists({ name: 'Others' }));
  });

  it('doctors get the list and can save any specialty on it, even the longest', async () => {
    const doctor = await registeredDoctor({ specialty: LONGEST });
    const me = (await as(doctor).get('/me').expect(200)).body.data.profile;
    assert.equal(me.specialty, LONGEST);
    assert.ok((await as(doctor).get('/specialties').expect(200)).body.data.includes(LONGEST));
  });

  it('admin adds, hides and deletes; banners can target the long names', async () => {
    const admin = as(await loginAdmin());
    const mr = as(await login('mr'));
    const made = (await admin.post('/admin/specialties', { name: 'Sports Medicine' }).expect(201)).body.data;
    assert.equal((await admin.post('/admin/specialties', { name: 'sports medicine' }).expect(409)).body.error.code, 'SPECIALTY_EXISTS');
    await admin.patch(`/admin/specialties/${made.id}`, { status: 'inactive' }).expect(200);
    assert.ok(!(await mr.get('/specialties').expect(200)).body.data.includes('Sports Medicine'));
    await admin.del(`/admin/specialties/${made.id}`).expect(204);

    const opts = (await admin.get('/admin/banners/options').expect(200)).body.data;
    assert.ok(opts.specialties.includes(LONGEST));
  });

  it('migration rolls back only what it added', async () => {
    await Specialty.create({ name: 'Added By Admin Later' });
    await runMigrations('down', { quiet: true });
    assert.deepEqual((await Specialty.find().lean()).map((d) => d.name), ['Added By Admin Later']);
    await runMigrations('up', { quiet: true });
  });
});
