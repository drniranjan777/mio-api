/**
 * Corrections of 19 Dec 2026: the MR app's map pin opens Google Maps for the
 * doctor's practice, so appointments and directory cards carry its address
 * and GPS link.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { P, api, auth, login, registeredDoctor, reset, setup, slot, teardown } from './helpers.js';
import { seedCatalog } from '../scripts/catalog.js';

before(setup);
after(teardown);
beforeEach(async () => {
  await reset();
  await seedCatalog();
});

describe('Practice location for the map pin', () => {
  it('appointments, the directory and My MCL send the address and GPS link', async () => {
    const doctor = await registeredDoctor({ practice: { gpsLink: 'https://maps.app.goo.gl/apollo' } });
    const plain = await registeredDoctor({ name: 'Dr. NoGps' });
    const mr = await login('mr');
    const where = { address: 'A-102, Green Park', city: 'Hyderabad', state: 'Telangana', pincode: '500034' };

    await api().post(`${P}/appointments`).set(auth(mr.token)).send({ doctorId: doctor.id, startAt: slot(0) }).expect(201);
    const [appt] = (await api().get(`${P}/appointments`).set(auth(mr.token)).expect(200)).body.data;
    assert.deepEqual(
      { address: appt.doctor.address, city: appt.doctor.city, state: appt.doctor.state, pincode: appt.doctor.pincode, gpsLink: appt.doctor.gpsLink },
      { ...where, gpsLink: 'https://maps.app.goo.gl/apollo' },
    );

    const cards = (await api().get(`${P}/doctors`).set(auth(mr.token)).expect(200)).body.data;
    const card = cards.find((d) => d.id === doctor.id);
    assert.deepEqual([card.address, card.pincode, card.gpsLink], [where.address, where.pincode, 'https://maps.app.goo.gl/apollo']);
    assert.equal(cards.find((d) => d.id === plain.id).gpsLink, undefined, 'no GPS link: the app searches the address');

    await api().put(`${P}/mrs/me/mcl/${doctor.id}`).set(auth(mr.token)).expect((r) => assert.ok(r.status < 300, r.text));
    const mcl = (await api().get(`${P}/mrs/me/mcl`).set(auth(mr.token)).expect(200)).body.data;
    assert.equal(mcl.find((d) => d.id === doctor.id).gpsLink, 'https://maps.app.goo.gl/apollo');
  });
});
