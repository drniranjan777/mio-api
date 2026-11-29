/**
 * Corrections of 15 Nov 2026 — receptionists may change the doctor's
 * availability (Auto / Manual / Unavailable). The new "availability"
 * permission is on by default, so every existing doctor ↔ receptionist link
 * gets it; doctors can switch it off per receptionist.
 *
 * Down removes the permission from every link.
 */
export async function up({ db, log }) {
  const res = await db
    .collection('receptionistaccesses')
    .updateMany({ permissions: { $ne: 'availability' } }, { $addToSet: { permissions: 'availability' }, $set: { updatedAt: new Date() } });
  log(`receptionist links given "availability": ${res.modifiedCount}`);
}

export async function down({ db, log }) {
  const res = await db
    .collection('receptionistaccesses')
    .updateMany({ permissions: 'availability' }, { $pull: { permissions: 'availability' }, $set: { updatedAt: new Date() } });
  log(`receptionist links without "availability": ${res.modifiedCount}`);
}
