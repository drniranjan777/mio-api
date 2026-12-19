/** MR division list (19 Dec 2026): app picker data and admin add / edit / delete. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, loginAdmin, reset, setup, teardown } from './helpers.js';
import { runMigrations } from '../scripts/migrate.js';
import { DIVISION_PLACEHOLDERS, MR_DIVISIONS } from '../migrations/data/mr-divisions-2026.js';
import { Division } from '../src/modules/divisions/division.model.js';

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

describe('Divisions', () => {
  it('seeds the client list without placeholders or repeats', async () => {
    const names = new Set(MR_DIVISIONS.map((n) => n.replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean));
    for (const p of DIVISION_PLACEHOLDERS) names.delete(p.toLowerCase());
    assert.equal(await Division.countDocuments(), names.size);
    assert.ok(await Division.exists({ name: 'SUN ONCO A' }));
    assert.ok(await Division.exists({ name: 'BIOS LAB' }), 'double space collapsed');
    assert.ok(!(await Division.exists({ name: 'OTHERS' })));
  });

  it('MRs get active names; admin adds, renames, hides and deletes', async () => {
    const mr = as(await login('mr'));
    const admin = as(await loginAdmin());
    assert.ok((await mr.get('/divisions').expect(200)).body.data.includes('ABBOTT SPECTRA'));

    const made = (await admin.post('/admin/divisions', { name: 'Mio Cardio Team' }).expect(201)).body.data;
    assert.equal((await admin.post('/admin/divisions', { name: 'MIO CARDIO TEAM' }).expect(409)).body.error.code, 'DIVISION_EXISTS');
    assert.deepEqual((await admin.get('/admin/divisions?q=mio cardio').expect(200)).body.data.map((d) => d.name), ['Mio Cardio Team']);
    await admin.patch(`/admin/divisions/${made.id}`, { status: 'inactive' }).expect(200);
    assert.ok(!(await mr.get('/divisions').expect(200)).body.data.includes('Mio Cardio Team'));
    await admin.del(`/admin/divisions/${made.id}`).expect(204);
    await mr.post('/admin/divisions', { name: 'Nope' }).expect(403);
  });

  it('migration rolls back only what it added', async () => {
    await Division.create({ name: 'Added By Admin Later' });
    await runMigrations('down', { quiet: true }); // specialties (newest)
    await runMigrations('down', { quiet: true }); // HQ names
    await runMigrations('down', { quiet: true }); // divisions
    assert.deepEqual((await Division.find().lean()).map((d) => d.name), ['Added By Admin Later']);
    await runMigrations('up', { quiet: true });
  });
});
