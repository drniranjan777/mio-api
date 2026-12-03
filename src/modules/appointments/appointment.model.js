import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * pending → approved | rejected | rescheduled (doctor's side set another time:
 * confirmed at that time) → completed; cancelled at any active stage.
 */
export const APPOINTMENT_STATUS = Object.freeze(['pending', 'approved', 'rescheduled', 'rejected', 'cancelled', 'completed']);
export const ACTIVE_STATUSES = Object.freeze(['pending', 'approved', 'rescheduled']);
/** Confirmed by the doctor's side (approved, or moved by them to a new time). */
export const CONFIRMED_STATUSES = Object.freeze(['approved', 'rescheduled']);

const actorSchema = new Schema(
  { user: { type: Schema.Types.ObjectId, ref: 'User' }, role: String },
  { _id: false },
);

const appointmentSchema = new Schema(
  {
    doctor: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    mr: { type: Schema.Types.ObjectId, ref: 'User' },
    /** MR details as captured at booking (always present, also for walk-ins booked by staff). */
    visitor: {
      name: { type: String, required: true, trim: true },
      company: { type: String, trim: true },
      division: { type: String, trim: true },
    },
    /** The requested (or agreed) meeting time — any minute, no fixed grid. */
    startAt: { type: Date, required: true },
    /** The doctor's slot an MR booked as a whole (2 Dec 2026); `startAt` is then only its place in the queue. */
    /** `number`: which of the slots 1, 2, 3… of that time range (3 Dec 2026). */
    slot: { type: new Schema({ startAt: Date, endAt: Date, number: Number }, { _id: false }), default: undefined },
    /** Local date of an MR's booking, for the one-per-day guard below. */
    mrDay: String,
    /** Only on bookings made on the old fixed-length slots (before 1 Dec 2026). */
    endAt: Date,
    status: { type: String, enum: APPOINTMENT_STATUS, required: true },
    purpose: { type: String, trim: true, maxlength: 200 },
    note: { type: String, trim: true, maxlength: 500 },
    createdBy: actorSchema,
    cancel: {
      by: { type: Schema.Types.ObjectId, ref: 'User' },
      role: String,
      reason: String,
      at: Date,
    },
    history: [
      {
        _id: false,
        action: String,
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        role: String,
        at: { type: Date, default: Date.now },
        from: Schema.Types.Mixed,
        to: Schema.Types.Mixed,
      },
    ],
  },
  { timestamps: true },
);

appointmentSchema.index({ doctor: 1, startAt: 1 });
appointmentSchema.index({ mr: 1, startAt: 1 });
appointmentSchema.index({ status: 1, startAt: 1 });
// One active booking per doctor per start time — race-safe double-booking guard.
appointmentSchema.index(
  { doctor: 1, startAt: 1 },
  { unique: true, name: 'uniq_active_time', partialFilterExpression: { status: { $in: ['pending', 'approved', 'rescheduled'] } } },
);
// One active booking per MR per doctor per day, also when sent twice at once (3 Dec 2026).
appointmentSchema.index(
  { doctor: 1, mr: 1, mrDay: 1 },
  {
    unique: true,
    name: 'uniq_mr_day',
    partialFilterExpression: { status: { $in: ['pending', 'approved', 'rescheduled'] }, mrDay: { $exists: true } },
  },
);

export const Appointment = mongoose.model('Appointment', appointmentSchema);
