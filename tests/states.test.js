/** Client state list (19 Dec 2026): app dropdown data and admin add / edit / delete. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, loginAdmin, reset, setup, teardown } from './helpers.js';
import { runMigrations } from '../scripts/migrate.js';
import { CLIENT_STATES } from '../migrations/20261219-001-client-state-list.js';
import { Banner } from '../src/modules/banners/banner.model.js';
import { Location } from '../src/modules/locations/location.model.js';
import { resolveDoctorLocation } from '../src/modules/locations/locations.service.js';

before(setup);
after(teardown);
beforeEach(async () => {
  await reset();
  await runMigrations('up', { quiet: true });
});

const get = (who, p) => api().get(`${P}${p}`).set(auth(who.token));

describe('State list', () => {
  it('the app gets exactly the 31 client states, A–Z, in the client spelling', async () => {
    const mr = await login('mr');
    const states = (await get(mr, '/locations/states').expect(200)).body.data;
    assert.deepEqual(
      states.map((s) => s.name),
      CLIENT_STATES.map(([n]) => n).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
    );
    assert.equal(states.length, 31);
    assert.ok(states.some((s) => s.name === 'Delhi (NCT)') && states.some((s) => s.name === 'Jammu & Kashmir'));
    await api().get(`${P}/locations/states`).expect(401);
  });

  it('keeps old spellings matching and only deactivates the rest', async () => {
    const delhi = await resolveDoctorLocation({ state: 'Delhi' });
    assert.equal(delhi.state?.name, 'Delhi (NCT)');
    const jk = await resolveDoctorLocation({ state: 'Jammu and Kashmir' });
    assert.equal(jk.state?.name, 'Jammu & Kashmir');
    const ladakh = await Location.findOne({ type: 'state', name: 'Ladakh' }).lean();
    assert.equal(ladakh.status, 'inactive');
    assert.equal(await Location.countDocuments({ type: 'state' }), 36, 'nothing deleted');
  });

  it('migration rolls back cleanly', async () => {
    await runMigrations('down', { quiet: true }); // specialties
    await runMigrations('down', { quiet: true }); // HQ names
    await runMigrations('down', { quiet: true }); // divisions
    await runMigrations('down', { quiet: true }); // companies
    await runMigrations('down', { quiet: true }); // districts
    await runMigrations('down', { quiet: true }); // state list
    assert.ok(await Location.exists({ type: 'state', name: 'Delhi', status: 'active' }));
    assert.equal(await Location.countDocuments({ type: 'state', status: 'active' }), 36);
    await runMigrations('up', { quiet: true });
    assert.equal(await Location.countDocuments({ type: 'state', status: 'active' }), 31);
  });

  it('every client district is a city of its state; the app gets them by state name', async () => {
    const { INDIA_DISTRICTS } = await import('../migrations/data/india-districts-2026.js');
    const mr = await login('mr');
    const tg = (await get(mr, '/locations/cities?state=Telangana').expect(200)).body.data.map((c) => c.name);
    for (const d of INDIA_DISTRICTS.Telangana) assert.ok(tg.includes(d), `Telangana: ${d}`);
    assert.deepEqual(tg, [...tg].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), 'A–Z');
    // Old spelling of a state still finds its districts.
    const delhi = (await get(mr, '/locations/cities?state=Delhi').expect(200)).body.data.map((c) => c.name);
    assert.ok(delhi.includes('Shahdara') && delhi.includes('New Delhi'));
    // A district already seeded is not duplicated.
    const india = await Location.findOne({ type: 'country' }).lean();
    const telangana = await Location.findOne({ type: 'state', parent: india._id, name: 'Telangana' }).lean();
    assert.equal(await Location.countDocuments({ parent: telangana._id, keys: 'hyderabad' }), 1);
    // Every district of every state is there.
    for (const [state, districts] of Object.entries(INDIA_DISTRICTS)) {
      const s = await Location.findOne({ type: 'state', keys: state.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() }).lean();
      const keys = new Set((await Location.find({ parent: s._id }).select('keys').lean()).flatMap((c) => c.keys));
      for (const d of districts) assert.ok(keys.has(d.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()), `${state}: ${d}`);
    }
    assert.deepEqual((await get(mr, '/locations/cities?state=Atlantis').expect(200)).body.data, []);
    await get(mr, '/locations/cities').expect(400);
  });

  it('admin adds, renames, deactivates and deletes a state (with its cities)', async () => {
    const admin = await loginAdmin();
    const mr = await login('mr');
    const india = await Location.findOne({ type: 'country' }).lean();

    const made = await api()
      .post(`${P}/admin/locations`)
      .set(auth(admin.token))
      .send({ type: 'state', name: 'Ladakh UT' }) // parent defaults to India, as the admin form sends it
      .expect(201);
    const id = made.body.data.id;
    await api().post(`${P}/admin/locations`).set(auth(admin.token)).send({ type: 'city', name: 'Leh Town', parentId: id }).expect(201);
    let names = (await get(mr, '/locations/states').expect(200)).body.data.map((s) => s.name);
    assert.ok(names.includes('Ladakh UT'));

    await api().patch(`${P}/admin/locations/${id}`).set(auth(admin.token)).send({ name: 'Leh-Ladakh' }).expect(200);
    await api().patch(`${P}/admin/locations/${id}`).set(auth(admin.token)).send({ status: 'inactive' }).expect(200);
    names = (await get(mr, '/locations/states').expect(200)).body.data.map((s) => s.name);
    assert.ok(!names.includes('Leh-Ladakh'));

    // A banner targeting it blocks the delete; removing the banner lets it through.
    const banner = await Banner.create({ title: 'x', imageKey: 'banners/x.png', targeting: 'state', locations: [id], status: 'draft' });
    const blocked = await api().delete(`${P}/admin/locations/${id}`).set(auth(admin.token)).expect(409);
    assert.equal(blocked.body.error.code, 'LOCATION_IN_USE');
    await banner.deleteOne();
    await api().delete(`${P}/admin/locations/${id}`).set(auth(admin.token)).expect(204);
    assert.equal(await Location.countDocuments({ $or: [{ _id: id }, { parent: id }] }), 0, 'state and its city removed');

    await api().delete(`${P}/admin/locations/${india._id}`).set(auth(admin.token)).expect(403);
  });
});
