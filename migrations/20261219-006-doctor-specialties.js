/**
 * Practicing specialties supplied by the client (19 Dec 2026) for the doctor
 * profile's dropdown and banner targeting; admins maintain them under
 * Specialties. Names already present are kept. Down removes only what this
 * added. Doctors keep the specialty already saved on their profile.
 */
import { seedNames } from '../src/modules/namelists/nameList.js';
import { Specialty } from '../src/modules/specialties/specialty.model.js';
import { DOCTOR_SPECIALTIES } from './data/doctor-specialties-2026.js';

const NOTE = 'migration:20261219-doctor-specialties';

export async function up({ db, log }) {
  const { added, total } = await seedNames(Specialty, DOCTOR_SPECIALTIES);
  await db.collection('migration_notes').updateOne({ _id: NOTE }, { $set: { added, at: new Date() } }, { upsert: true });
  log(`  specialties: ${added.length} added, ${total - added.length} already present`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  const res = await Specialty.deleteMany({ _id: { $in: note.added ?? [] } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  removed ${res.deletedCount} specialty(ies)`);
}
