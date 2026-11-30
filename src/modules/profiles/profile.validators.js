import { z } from 'zod';

import { day, hhmm, mobile, text } from '../../utils/zod.js';
import { LANGUAGES } from '../users/languages.js';
import { FEE_RANGES } from './shared.schemas.js';

const req = (max = 120) => z.string().trim().min(1, 'Required').max(max);
/** Optional free text: an empty string becomes undefined, so cleared fields are not stored as "". */
const opt = (max = 120) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? undefined : v))
    .optional();
const gender = z.enum(['male', 'female', 'other']);
const age = z.coerce.number().int().min(18).max(100);
const dm = z.string().trim().regex(/^\d{2}\/\d{2}(\/\d{4})?$/, 'Use DD/MM or DD/MM/YYYY');
const optDm = z.union([dm, z.literal('').transform(() => undefined)]).optional();
const optMobile = z.union([mobile, z.literal('').transform(() => undefined)]).optional();
const email = z.string().trim().toLowerCase().email();
const pincode = z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit pin code');
/**
 * Optional web link (GPS / social). Corrections of 15 Nov 2026: an optional
 * field must never block the form, so "maps.app.goo.gl/x" gets "https://",
 * and anything that is still not a web link (or is blank) is left out.
 */
export function optionalLink(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text || text.length > 500) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const link = new URL(withScheme);
    const host = link.hostname;
    const looksReal = ['http:', 'https:'].includes(link.protocol) && /\.[a-z]{2,}$/i.test(host) && !/\s/.test(text);
    return looksReal && withScheme.length <= 500 ? withScheme : undefined;
  } catch {
    return undefined;
  }
}
const optUrl = z.preprocess(optionalLink, z.string().max(500).optional()).optional();
const companyType = z.enum(['all', 'mnc', 'startup']);
/**
 * One choice in the app's dropdown (All · MNC/Indian MNC only · Startup/New/PCD
 * only), sent as a one-item list; "all" with anything else collapses to "all".
 */
const companyTypes = z
  .array(companyType)
  .min(1, 'Select at least one')
  .transform((list) => (list.includes('all') ? ['all'] : [...new Set(list)]));
const otp = z.string().regex(/^\d{4}$/, 'Enter the 4 digit PIN');

/** Practicing place: hospital, clinic or both (UI change list, 11 Oct 2026). */
export const PLACE_TYPES = Object.freeze(['hospital', 'clinic', 'both']);

const social = z
  .object({
    linkedin: optUrl,
    youtube: optUrl,
    whatsapp: optMobile,
    facebook: optUrl,
    instagram: optUrl,
  })
  .partial();

const timeWindow = z
  .object({ days: z.array(day).min(1, 'Select at least one day'), from: hhmm, to: hhmm })
  .refine((v) => v.from < v.to, { message: 'From time must be before To time', path: ['to'] });

// ---- Doctor ------------------------------------------------------------------

export const doctorProfileBody = z.object({
  name: req(),
  qualification: req(),
  gender,
  age,
  dateOfBirth: optDm,
  dateOfMarriage: optDm,
  maritalStatus: req(40),
  specialty: req(),
  subSpecialty: opt(120),
  email,
  religion: req(40),
  councilRegNo: req(60),
  hprId: opt(60),
  practice: z.object({
    type: z.enum(PLACE_TYPES),
    clinicName: req(),
    preferredPlace: req(),
    address: req(300),
    city: req(),
    state: req(),
    /** Shown under Personal Information in the app; stored here for compatibility. */
    hometown: req(),
    pincode,
    /** "Practicing Location Type": Metro / Non-Metro. */
    locationType: req(40),
    /** "Clinic / Hospital Location Category": Within City / City Outskirts / Outside City Limits. */
    territoryClass: req(40),
    gpsLink: optUrl,
  }),
});

export const doctorFinalBody = z.object({
  mrCall: timeWindow.and(
    z.object({
      maxPerDay: z.coerce.number().int().min(1).max(100),
      companyTypes,
    }),
  ),
  /** Every clinic contact is optional. */
  contacts: z
    .object({
      receptionistName: opt(),
      receptionistMobile: optMobile,
      pharmacyName: opt(),
      pharmacistName: opt(),
      pharmacistMobile: optMobile,
    })
    .default({}),
  referralMobile: mobile.optional(),
  consultation: z
    .object({
      days: z.array(day).optional(),
      from: hhmm.optional(),
      to: hhmm.optional(),
      feeRupees: z.coerce.number().min(0).max(100000).optional(),
      feeRange: z.enum(FEE_RANGES).optional(),
      avgPatientsPerDay: z.coerce.number().int().min(1).max(100).optional(),
    })
    .optional(),
  social: social.optional(),
});

/** Older apps still send "auto": it now means plain "available" (30 Nov 2026). */
export const availabilityBody = z.object({
  availability: z.enum(['auto', 'manual', 'unavailable']).transform((v) => (v === 'auto' ? 'manual' : v)),
});

// ---- MR ------------------------------------------------------------------------

/**
 * Specialty coverage is multi-select. Older app builds still send a single
 * `specialty` string, so both shapes are accepted; the list is stored as
 * `specialties` plus a joined `specialty` (used by reports and the admin panel).
 */
export const mrProfileBody = z
  .object({
    name: req(),
    qualification: req(),
    gender,
    age,
    dateOfBirth: dm,
    dateOfMarriage: optDm,
    maritalStatus: req(40),
    company: z.object({ name: req(), type: req(60), address: req(300) }),
    /** Free text, e.g. "Senior Medical Representative". */
    designation: opt(80),
    /** Sent by app builds before 1.0.4 instead of `designation`. */
    employerStatus: opt(40),
    joiningDate: dm,
    /** Previous employer's last working date; freshers leave it empty. */
    lastWorkingDate: optDm,
    employeeCode: req(60),
    /** Personal email (replaces the official email of the first release). */
    email: email.optional(),
    officialEmail: email.optional(),
    specialties: z.array(req(80)).max(30).optional(),
    specialty: opt(),
    division: req(),
    hq: z.object({ name: req(), class: req(40), city: req(), district: req(), state: req(), zone: req(40) }),
    referralMobile: mobile,
    // No `social` for MRs since 30 Nov 2026: their profile buttons open the
    // Mio Doctors pages set in the admin panel. Older apps still sending it
    // have it dropped (unknown keys are stripped).
  })
  .superRefine((b, ctx) => {
    if (!b.specialties?.length && !b.specialty) {
      ctx.addIssue({ code: 'custom', path: ['specialties'], message: 'Select at least one specialty' });
    }
    if (!b.email && !b.officialEmail) ctx.addIssue({ code: 'custom', path: ['email'], message: 'Required' });
    if (!b.designation && !b.employerStatus) ctx.addIssue({ code: 'custom', path: ['designation'], message: 'Required' });
  })
  .transform(({ specialties, specialty, ...rest }) => {
    const list = [...new Set((specialties?.length ? specialties : [specialty]).filter(Boolean))];
    return { ...rest, specialties: list, specialty: list.join(', ') };
  });

// ---- Receptionist ------------------------------------------------------------------

export const receptionistProfileBody = z.object({
  name: req(),
  qualification: req(),
  gender,
  age,
  dateOfBirth: dm,
  maritalStatus: req(40),
  email,
  religion: req(40),
  practice: z.object({
    type: z.enum(PLACE_TYPES),
    clinicName: req(),
    address: req(300),
    city: req(),
    state: req(),
    district: req(),
    zone: req(40),
    pincode,
  }),
});

export const receptionistFinalBody = z.object({
  territoryClass: req(40),
  gpsLink: optUrl,
  pharmacyName: opt(),
  pharmacistName: opt(),
  pharmacistMobile: optMobile,
  mrCall: timeWindow.and(
    z.object({
      maxPerDay: z.coerce.number().int().min(1).max(100),
      companyTypes,
    }),
  ),
  referralMobile: mobile.optional(),
  consultation: z
    .object({
      days: z.array(day).optional(),
      from: hhmm.optional(),
      to: hhmm.optional(),
      feeRupees: z.coerce.number().min(0).max(100000).optional(),
      feeRange: z.enum(FEE_RANGES).optional(),
      avgPatientsPerDay: z.coerce.number().int().min(1).max(100).optional(),
    })
    .optional(),
});

export const registrationOptionsQuery = z.object({ company: z.string().trim().max(120).optional() });

/** Doctor's Mio code (DR00012) or 10-digit mobile. */
export const doctorAccessRequestBody = z.object({
  doctor: z
    .string()
    .trim()
    .min(1, "Enter the doctor's Mio code or mobile number")
    .max(20)
    .regex(/^([A-Za-z]{2}\d{3,8}|[5-9]\d{9})$/, 'Use a Mio code like DR00012 or a 10-digit mobile number'),
});

export const updateMeBody = z.object({ name: text(120) }).strict();
export const settingsBody = z
  .object({ notifications: z.boolean(), language: z.enum(LANGUAGES) })
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, 'Nothing to update');

/** Deleting an account needs the PIN sent to the registered mobile (POST /me/delete/otp). */
export const deleteMeBody = z.object({ confirm: z.literal(true), reason: text(200), otp });
export const changeMobileOtpBody = z.object({ mobile }).strict();
export const changeMobileBody = z.object({ mobile, otp }).strict();
