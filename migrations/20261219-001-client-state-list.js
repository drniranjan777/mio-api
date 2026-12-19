/**
 * State list given by the client on 19 Dec 2026: the app's State dropdowns
 * offer exactly these 31 (admin can add, edit, deactivate or delete later).
 *
 * - Existing states are matched by ISO code or name/alias and renamed to the
 *   client's spelling; the old spelling stays as an alias, so profiles and
 *   banners that use it still match ("Delhi" → "Delhi (NCT)").
 * - Missing ones are added under India.
 * - States/UTs not on the list are deactivated (not deleted): their cities,
 *   banners and history stay, and an admin can switch them back on.
 *
 * Down restores the earlier spellings and re-activates what this deactivated.
 */
import { Location, locationKey } from '../src/modules/locations/location.model.js';

// [client spelling, ISO 3166-2 code, earlier spellings kept as aliases]
export const CLIENT_STATES = [
  ['Andhra Pradesh', 'IN-AP', []],
  ['Arunachal Pradesh', 'IN-AR', []],
  ['Assam', 'IN-AS', []],
  ['Bihar', 'IN-BR', []],
  ['Chhattisgarh', 'IN-CT', []],
  ['Delhi (NCT)', 'IN-DL', ['Delhi', 'NCT of Delhi', 'New Delhi']],
  ['Goa', 'IN-GA', []],
  ['Gujarat', 'IN-GJ', []],
  ['Haryana', 'IN-HR', []],
  ['Himachal Pradesh', 'IN-HP', []],
  ['Jammu & Kashmir', 'IN-JK', ['Jammu and Kashmir', 'J&K']],
  ['Jharkhand', 'IN-JH', []],
  ['Karnataka', 'IN-KA', []],
  ['Kerala', 'IN-KL', []],
  ['Madhya Pradesh', 'IN-MP', []],
  ['Maharashtra', 'IN-MH', []],
  ['Manipur', 'IN-MN', []],
  ['Meghalaya', 'IN-ML', []],
  ['Mizoram', 'IN-MZ', []],
  ['Nagaland', 'IN-NL', []],
  ['Odisha', 'IN-OR', []],
  ['Puducherry', 'IN-PY', []],
  ['Punjab', 'IN-PB', []],
  ['Rajasthan', 'IN-RJ', []],
  ['Sikkim', 'IN-SK', []],
  ['Tamil Nadu', 'IN-TN', []],
  ['Telangana', 'IN-TG', []],
  ['Tripura', 'IN-TR', []],
  ['Uttar Pradesh', 'IN-UP', []],
  ['Uttarakhand', 'IN-UT', []],
  ['West Bengal', 'IN-WB', []],
];

/** What `down` needs to undo: renames (code → old name) and deactivated codes/ids. */
const NOTE = 'migration:20261219-client-state-list';

async function findState(country, name, code, aliases) {
  if (code) {
    const byCode = await Location.findOne({ type: 'state', code });
    if (byCode) return byCode;
  }
  const keys = [name, ...aliases].map(locationKey);
  return Location.findOne({ type: 'state', parent: country._id, keys: { $in: keys } });
}

export async function up({ db, log }) {
  const country = await Location.findOne({ type: 'country', code: 'IN' });
  // No locations at all (e.g. a database emptied after the seed): nothing to adjust.
  if (!country) return log('  no locations yet — nothing to adjust');

  const renamed = [];
  const keep = [];
  let added = 0;
  for (const [name, code, oldNames] of CLIENT_STATES) {
    const state = await findState(country, name, code, oldNames);
    if (state) {
      if (state.name !== name) {
        renamed.push({ id: state._id, from: state.name });
        state.aliases = [...new Set([...(state.aliases ?? []), state.name, ...oldNames])].filter((a) => a !== name);
        state.name = name;
      } else {
        state.aliases = [...new Set([...(state.aliases ?? []), ...oldNames])];
      }
      if (state.status !== 'active') state.status = 'active';
      await state.save();
      keep.push(state._id);
    } else {
      const created = await Location.create({ name, code, type: 'state', parent: country._id, aliases: oldNames, status: 'active' });
      keep.push(created._id);
      added += 1;
    }
  }

  const others = await Location.find({ type: 'state', status: 'active', _id: { $nin: keep } }).select('_id name').lean();
  await Location.updateMany({ _id: { $in: others.map((o) => o._id) } }, { $set: { status: 'inactive' } });

  await db.collection('migration_notes').updateOne(
    { _id: NOTE },
    { $set: { renamed, deactivated: others.map((o) => o._id), at: new Date() } },
    { upsert: true },
  );
  log(`  states: ${CLIENT_STATES.length} active (${added} added, ${renamed.length} renamed), ${others.length} deactivated: ${others.map((o) => o.name).join(', ') || 'none'}`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  for (const { id, from } of note.renamed ?? []) {
    const state = await Location.findById(id);
    if (!state) continue;
    state.aliases = (state.aliases ?? []).filter((a) => a !== from);
    state.name = from;
    await state.save();
  }
  await Location.updateMany({ _id: { $in: note.deactivated ?? [] } }, { $set: { status: 'active' } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  restored ${note.renamed?.length ?? 0} name(s), re-activated ${note.deactivated?.length ?? 0} state(s)`);
}
