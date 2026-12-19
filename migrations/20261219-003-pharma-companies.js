/**
 * Company list supplied by the client (19 Dec 2026) for the app's Company
 * pickers; admins maintain it under Companies. Names are trimmed, repeats
 * (ignoring case) skipped, and the placeholder "Other(s)" left out — anyone
 * can still type a company that is not listed. Names already present are kept.
 *
 * Down removes only the companies this migration added.
 */
import { Company } from '../src/modules/companies/company.model.js';
import { PHARMA_COMPANIES } from './data/pharma-companies-2026.js';

const NOTE = 'migration:20261219-pharma-companies';
const SKIP = new Set(['other(s)', 'other', 'others']);

export async function up({ db, log }) {
  await Company.syncIndexes();
  const existing = new Set((await Company.find().select('name').lean()).map((c) => c.name.toLowerCase()));
  const seen = new Set();
  const fresh = [];
  for (const raw of PHARMA_COMPANIES) {
    const name = raw.replace(/\s+/g, ' ').trim();
    const key = name.toLowerCase();
    if (!name || SKIP.has(key) || seen.has(key)) continue;
    seen.add(key);
    if (!existing.has(key)) fresh.push({ name, status: 'active' });
  }
  const added = fresh.length ? await Company.insertMany(fresh, { ordered: false }) : [];
  await db.collection('migration_notes').updateOne(
    { _id: NOTE },
    { $set: { added: added.map((c) => c._id), at: new Date() } },
    { upsert: true },
  );
  log(`  companies: ${added.length} added, ${seen.size - added.length} already present`);
}

export async function down({ db, log }) {
  const note = await db.collection('migration_notes').findOne({ _id: NOTE });
  if (!note) return log('  nothing recorded to undo');
  const res = await Company.deleteMany({ _id: { $in: note.added ?? [] } });
  await db.collection('migration_notes').deleteOne({ _id: NOTE });
  log(`  removed ${res.deletedCount} company(ies)`);
}
