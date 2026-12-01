import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * A doctor's own MR time window for one date (Doctor Slot Management,
 * 1 Dec 2026): any start and end time, no fixed interval, and how many MR
 * appointments it takes. A `closed` entry marks the whole date as a day off.
 * When a date has no entries the doctor's weekly MR hours apply.
 */
const mrSlotSchema = new Schema(
  {
    doctor: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Local calendar date "YYYY-MM-DD". */
    date: { type: String, required: true },
    from: String, // "HH:mm" local time
    to: String,
    /** Most MR appointments in this window; null = no limit. */
    capacity: { type: Number, default: null },
    note: { type: String, trim: true, maxlength: 200 },
    closed: { type: Boolean, default: false },
    createdBy: { user: { type: Schema.Types.ObjectId, ref: 'User' }, role: String },
  },
  { timestamps: true },
);

mrSlotSchema.index({ doctor: 1, date: 1 });

export const MrSlot = mongoose.model('MrSlot', mrSlotSchema);
