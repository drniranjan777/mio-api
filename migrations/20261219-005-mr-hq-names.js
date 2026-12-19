/**
 * MR headquarters (HQ) names supplied by the client (19 Dec 2026) for the
 * MR profile's HQ Name picker; admins maintain them under HQ Names. Names
 * already present are kept. Down removes only what this added.
 */
import { HqName } from '../src/modules/hqnames/hqName.model.js';
import { seedNames } from '../src/modules/namelists/nameList.js';
import { MR_HQ_NAMES } from './data/mr-hq-names-2026.js';

const NOTE = 'migration:20261219-mr-hq-names';

export async function up({ db, log }) {
  const { added, total } = await seedNames(HqName, MR_HQ_NAMES);
  await db.collection('migration_notes').updateOne({ _id: NOTE }, { $set: { added, at: new Date() } }, { upsert: true });
  log(`  HQ names: ${added.length} added, ${total - added.length} already present`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  const res = await HqName.deleteMany({ _id: { $in: note.added ?? [] } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  removed ${res.deletedCount} HQ name(s)`);
}
