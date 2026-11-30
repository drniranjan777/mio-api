/**
 * Corrections of 30 Nov 2026 — MR bookings are never confirmed automatically:
 * the doctor or receptionist approves each one. "Available (Auto Mode)" is
 * retired, so doctors on it become plain "Available" (manual).
 *
 * Down cannot tell who was on Auto before, so it leaves availability as is.
 */
export async function up({ db, log }) {
  const res = await db
    .collection('doctorprofiles')
    .updateMany({ availability: 'auto' }, { $set: { availability: 'manual', updatedAt: new Date() } });
  log(`doctors moved from Auto Mode to Available: ${res.modifiedCount}`);
}

export async function down({ log }) {
  log('Nothing to undo: earlier Auto Mode choices are not recorded.');
}
