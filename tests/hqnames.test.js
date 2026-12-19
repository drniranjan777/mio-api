/** MR HQ name list (19 Dec 2026): app picker data and admin add / edit / delete. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, loginAdmin, reset, setup, teardown } from './helpers.js';
import { runMigrations } from '../scripts/migrate.js';
import { MR_HQ_NAMES } from '../migrations/data/mr-hq-names-2026.js';
import { HqName } from '../src/modules/hqnames/hqName.model.js';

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

describe('HQ names', () => {
  it('seeds the client list', async () => {
    const names = new Set(MR_HQ_NAMES.map((n) => n.trim().toLowerCase()).filter(Boolean));
    assert.equal(await HqName.countDocuments(), names.size);
    assert.ok(await HqName.exists({ name: 'Hyderabad' }));
    assert.ok(await HqName.exists({ name: 'Zünheboto' }));
  });

  it('MRs get active names; admin adds, hides and deletes; clean error codes', async () => {
    const mr = as(await login('mr'));
    const admin = as(await loginAdmin());
    assert.ok((await mr.get('/hq-names').expect(200)).body.data.includes('Delhi NCR'));

    const made = (await admin.post('/admin/hq-names', { name: 'Secunderabad HQ' }).expect(201)).body.data;
    const dup = await admin.post('/admin/hq-names', { name: 'secunderabad hq' }).expect(409);
    assert.equal(dup.body.error.code, 'HQ_NAME_EXISTS');
    await admin.patch(`/admin/hq-names/${made.id}`, { status: 'inactive' }).expect(200);
    assert.ok(!(await mr.get('/hq-names').expect(200)).body.data.includes('Secunderabad HQ'));
    await admin.del(`/admin/hq-names/${made.id}`).expect(204);
    assert.equal((await admin.del(`/admin/hq-names/${made.id}`).expect(404)).body.error.code, 'HQ_NAME_NOT_FOUND');
    await mr.post('/admin/hq-names', { name: 'Nope' }).expect(403);
  });

  it('migration rolls back only what it added', async () => {
    await HqName.create({ name: 'Added By Admin Later' });
    await runMigrations('down', { quiet: true }); // specialties (newest)
    await runMigrations('down', { quiet: true }); // HQ names
    assert.deepEqual((await HqName.find().lean()).map((d) => d.name), ['Added By Admin Later']);
    await runMigrations('up', { quiet: true });
  });
});
