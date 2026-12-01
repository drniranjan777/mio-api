/**
 * Doctor Slot Management, 1 Dec 2026 — no fixed MR slot intervals. MRs ask
 * for any time inside a doctor's window, so the double-booking guard covers
 * the new "rescheduled" status too, and doctors' own date windows get an
 * index. Existing appointments are left exactly as they are.
 *
 * Down puts back the old guard and maps the new statuses onto the old ones
 * (rescheduled → approved, rejected → cancelled); own windows are kept.
 */
const OLD = { name: 'uniq_active_slot', statuses: ['pending', 'approved'] };
const NEW = { name: 'uniq_active_time', statuses: ['pending', 'approved', 'rescheduled'] };

async function swapIndex(db, from, to) {
  const col = db.collection('appointments');
  // A fresh database has no appointments collection yet.
  const names = (await col.indexes().catch((err) => (err?.code === 26 ? [] : Promise.reject(err)))).map((i) => i.name);
  if (names.includes(from.name)) await col.dropIndex(from.name);
  if (!names.includes(to.name)) {
    await col.createIndex(
      { doctor: 1, startAt: 1 },
      { unique: true, name: to.name, partialFilterExpression: { status: { $in: to.statuses } } },
    );
  }
}

export async function up({ db, log }) {
  await swapIndex(db, OLD, NEW);
  await db.collection('mrslots').createIndex({ doctor: 1, date: 1 });
  log('double-booking guard now covers rescheduled appointments; mrslots index created');
}

export async function down({ db, log }) {
  const col = db.collection('appointments');
  const a = await col.updateMany({ status: 'rescheduled' }, { $set: { status: 'approved' } });
  const b = await col.updateMany({ status: 'rejected' }, { $set: { status: 'cancelled' } });
  await swapIndex(db, NEW, OLD);
  log(`statuses mapped back: ${a.modifiedCount} rescheduled → approved, ${b.modifiedCount} rejected → cancelled`);
}
