/**
 * MR division names supplied by the client (19 Dec 2026) for MR
 * registration's Division Name picker; admins maintain them under Divisions.
 * Names already present are kept. Down removes only what this added.
 */
import { Division } from '../src/modules/divisions/division.model.js';
import { seedNames } from '../src/modules/namelists/nameList.js';
import { DIVISION_PLACEHOLDERS, MR_DIVISIONS } from './data/mr-divisions-2026.js';

const NOTE = 'migration:20261219-mr-divisions';

export async function up({ db, log }) {
  const { added, total } = await seedNames(Division, MR_DIVISIONS, DIVISION_PLACEHOLDERS);
  await db.collection('migration_notes').updateOne({ _id: NOTE }, { $set: { added, at: new Date() } }, { upsert: true });
  log(`  divisions: ${added.length} added, ${total - added.length} already present`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  const res = await Division.deleteMany({ _id: { $in: note.added ?? [] } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  removed ${res.deletedCount} division(s)`);
}
