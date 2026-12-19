/**
 * Districts of every state / UT (client list, 19 Dec 2026) added as cities
 * under their state, so the app's District dropdowns follow the chosen state
 * and admins can edit them in States & Cities.
 *
 * A district that already exists under its state (same name or alias, e.g.
 * the earlier "Hyderabad") is left as it is. States are found by name or
 * alias ("Delhi" → "Delhi (NCT)"); one that is missing is reported, not made.
 *
 * Down removes only the cities this migration added, unless a banner now
 * targets one (those are kept and reported).
 */
import { Banner } from '../src/modules/banners/banner.model.js';
import { Location, locationKey } from '../src/modules/locations/location.model.js';
import { INDIA_DISTRICTS } from './data/india-districts-2026.js';

const NOTE = 'migration:20261219-india-districts';

export async function up({ db, log }) {
  const country = await Location.findOne({ type: 'country', code: 'IN' }).lean();
  if (!country) return log('  no locations yet — nothing to add');

  const added = [];
  const missingStates = [];
  let existing = 0;
  for (const [stateName, districts] of Object.entries(INDIA_DISTRICTS)) {
    const state = await Location.findOne({ type: 'state', parent: country._id, keys: locationKey(stateName) }).lean();
    if (!state) {
      missingStates.push(stateName);
      continue;
    }
    const have = new Set(
      (await Location.find({ type: 'city', parent: state._id }).select('keys').lean()).flatMap((c) => c.keys ?? []),
    );
    const fresh = districts.filter((d) => !have.has(locationKey(d)));
    existing += districts.length - fresh.length;
    if (!fresh.length) continue;
    const docs = await Location.create(fresh.map((name) => ({ name, type: 'city', parent: state._id, status: 'active' })));
    added.push(...docs.map((d) => d._id));
  }

  await db.collection('migration_notes').updateOne({ _id: NOTE }, { $set: { added, at: new Date() } }, { upsert: true });
  log(`  districts: ${added.length} added, ${existing} already present${missingStates.length ? `; state not found: ${missingStates.join(', ')}` : ''}`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  const used = new Set((await Banner.distinct('locations', { locations: { $in: note.added } })).map(String));
  const remove = note.added.filter((id) => !used.has(String(id)));
  await Location.deleteMany({ _id: { $in: remove } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  removed ${remove.length} district(s)${used.size ? `, kept ${used.size} used by banners` : ''}`);
}
