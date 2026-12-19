import mongoose from 'mongoose';

export const COMPANY_STATUS = Object.freeze(['active', 'inactive']);

/**
 * Pharma / healthcare companies offered in the app's Company pickers (MR
 * registration, booking an MR visit). Maintained by admins; inactive ones
 * are hidden from the app but kept for history.
 */
const companySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    status: { type: String, enum: COMPANY_STATUS, default: 'active' },
  },
  { timestamps: true },
);
// One entry per name, ignoring case ("Abbott" = "ABBOTT").
companySchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
companySchema.index({ status: 1, name: 1 });

export const Company = mongoose.model('Company', companySchema);
