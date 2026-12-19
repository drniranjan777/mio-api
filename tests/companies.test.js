/** Company master list (19 Dec 2026): app picker data and admin add / edit / delete. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, loginAdmin, reset, setup, teardown } from './helpers.js';
import { runMigrations } from '../scripts/migrate.js';
import { PHARMA_COMPANIES } from '../migrations/data/pharma-companies-2026.js';
import { Company } from '../src/modules/companies/company.model.js';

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

describe('Companies', () => {
  it('seeds the client list once: trimmed, no repeats, no "Other(s)"', async () => {
    const unique = new Set(PHARMA_COMPANIES.map((n) => n.trim().toLowerCase()));
    unique.delete('other(s)');
    assert.equal(await Company.countDocuments(), unique.size);
    assert.equal(await Company.countDocuments({ name: 'Wellbeing Nutrition' }), 1);
    assert.ok(await Company.exists({ name: 'Barco' }), 'trailing space trimmed');
    assert.ok(!(await Company.exists({ name: 'Other(s)' })));
  });

  it('the app gets active names A–Z', async () => {
    const mr = as(await login('mr'));
    const names = (await mr.get('/companies').expect(200)).body.data;
    assert.ok(names.includes('Cipla Ltd.') && names.includes('Zydus Healthcare Ltd.'));
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    const doctor = as(await login('doctor'));
    await doctor.get('/companies').expect(200);
    await api().get(`${P}/companies`).expect(401);
  });

  it('admin adds, searches, renames, hides and deletes a company', async () => {
    const admin = as(await loginAdmin());
    const mr = as(await login('mr'));

    const made = (await admin.post('/admin/companies', { name: 'Mio Test Pharma Pvt Ltd' }).expect(201)).body.data;
    const dup = await admin.post('/admin/companies', { name: 'mio test pharma pvt ltd' }).expect(409);
    assert.equal(dup.body.error.code, 'COMPANY_EXISTS');

    const found = (await admin.get('/admin/companies?q=mio test').expect(200)).body.data;
    assert.deepEqual(found.map((c) => c.name), ['Mio Test Pharma Pvt Ltd']);

    await admin.patch(`/admin/companies/${made.id}`, { name: 'Mio Test Pharma Ltd' }).expect(200);
    await admin.patch(`/admin/companies/${made.id}`, { status: 'inactive' }).expect(200);
    assert.ok(!(await mr.get('/companies').expect(200)).body.data.includes('Mio Test Pharma Ltd'));

    await admin.del(`/admin/companies/${made.id}`).expect(204);
    await admin.del(`/admin/companies/${made.id}`).expect(404);
    await mr.post('/admin/companies', { name: 'Nope' }).expect(403);
  });

  it('migration rolls back only what it added', async () => {
    await Company.create({ name: 'Added By Admin Later' });
    await runMigrations('down', { quiet: true }); // specialties (newest)
    await runMigrations('down', { quiet: true }); // HQ names
    await runMigrations('down', { quiet: true }); // divisions
    await runMigrations('down', { quiet: true }); // companies
    assert.deepEqual((await Company.find().lean()).map((c) => c.name), ['Added By Admin Later']);
    await runMigrations('up', { quiet: true });
  });
});
