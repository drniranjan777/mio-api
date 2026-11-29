/**
 * Admin panel downloads (Corrections of 15 Nov 2026):
 *  - Conference Participation Plan (admins with the Conferences section);
 *  - complete profiles of doctors, MRs and receptionists (Super Admin only);
 *  - doctor registrations by SM (referral) mobile number: summary for admins
 *    with Reports, doctor-level detail for the Super Admin;
 *  - doctor consultation fee & average patient flow (Super Admin only).
 *
 * Each returns a report object `{ title, period, columns, rows, sheets? }`
 * that the reports module writes as Excel or PDF.
 */
import { ApiError } from '../../utils/ApiError.js';
import { ReceptionistAccess } from '../access/receptionistAccess.model.js';
import { dayBounds, localParts } from '../appointments/schedule.js';
import { audit } from '../audit/audit.js';
import { Subscription } from '../billing/billing.models.js';
import { Conference, ConferenceParticipation } from '../conferences/conference.models.js';
import { DoctorProfile, MrProfile, ReceptionistProfile } from '../profiles/profile.models.js';
import { FEE_RANGES } from '../profiles/shared.schemas.js';
import { User } from '../users/user.model.js';

/** Excel holds far more, but a download has to stay a sensible size. */
export const MAX_EXPORT_ROWS = 20_000;
/** PDFs are for reading, not for the whole database. */
export const MAX_PDF_ROWS = 2_000;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (s) => new RegExp(`^${escapeRegex(s.trim())}$`, 'i');
const cols = (pairs) => pairs.map(([key, label]) => ({ key, label }));
const dash = (v) => (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) ? '—' : v);
const today = () => localParts(new Date()).dateStr;
const dateOf = (d) => (d ? localParts(d).dateStr : '—');

// ---- Labels (same wording as the app and panel) ----------------------------------------

export const FEE_LABEL = Object.freeze({
  'upto-100': 'Upto ₹100',
  '101-500': '₹101 – ₹500',
  '501-1000': '₹501 – ₹1,000',
  '1001-2000': '₹1,001 – ₹2,000',
  '2001-3000': '₹2,001 – ₹3,000',
  '3001-4000': '₹3,001 – ₹4,000',
  '4001-5000': '₹4,001 – ₹5,000',
  '5001-10000': '₹5,001 – ₹10,000',
  'above-10000': 'More than ₹10,000',
});
const COMPANY_TYPE_LABEL = { all: 'All', mnc: 'MNC/Indian MNC Calls only', startup: 'Startup/New/PCD Company Calls only' };
const PLACE_LABEL = { hospital: 'Hospital', clinic: 'Clinic', both: 'Clinic & Hospital' };
const PARTICIPATION_LABEL = { planning: 'Planning to Attend', registered: 'Already Registered', more_info: 'Need More Info' };
const ROLE_LABEL = { doctor: 'Doctor', mr: 'MR', receptionist: 'Receptionist', admin: 'Admin' };
const titleCase = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "HH:mm" → "10:00 AM". */
function time12(hhmm) {
  if (!/^\d{2}:\d{2}$/.test(hhmm ?? '')) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
const timeRange = (block) => (block?.from && block?.to ? `${time12(block.from)} – ${time12(block.to)}` : '—');
const days = (block) => dash((block?.days ?? []).join(', '));

/** Fee as chosen (range) or as typed by builds before 1.0.4 (exact amount). */
export function feeLabel(consultation) {
  if (consultation?.feeRange) return FEE_LABEL[consultation.feeRange] ?? consultation.feeRange;
  if (typeof consultation?.feePaise === 'number') return `₹${Math.round(consultation.feePaise / 100).toLocaleString('en-IN')}`;
  return '—';
}
/** Range key for an exact fee, so old and new profiles group together. */
function feeRangeOf(consultation) {
  if (consultation?.feeRange) return consultation.feeRange;
  if (typeof consultation?.feePaise !== 'number') return null;
  const rupees = consultation.feePaise / 100;
  const bounds = [100, 500, 1000, 2000, 3000, 4000, 5000, 10000];
  const i = bounds.findIndex((b) => rupees <= b);
  return i === -1 ? 'above-10000' : FEE_RANGES[i];
}
/** The app's "Average Number of Patients Flow/Day" choices. */
const FLOW_BANDS = [
  [10, '1 – 10'],
  [25, '11 – 25'],
  [50, '26 – 50'],
  [75, '51 – 75'],
  [100, '76 – 100'],
];
const flowBand = (n) => (typeof n === 'number' ? (FLOW_BANDS.find(([max]) => n <= max)?.[1] ?? 'More than 100') : null);

const socialColumns = [
  ['whatsapp', 'WhatsApp'],
  ['youtube', 'YouTube'],
  ['linkedin', 'LinkedIn'],
  ['instagram', 'Instagram'],
  ['facebook', 'Facebook'],
];
const socialCells = (social) => Object.fromEntries(socialColumns.map(([k]) => [`social_${k}`, dash(social?.[k])]));
const socialCols = socialColumns.map(([k, label]) => [`social_${k}`, label]);

// ---- Shared filters ------------------------------------------------------------------------

/** "Registered from / to" on the profile's creation date, plus a readable period line. */
function registeredBetween(query) {
  const filter = {};
  if (query.from && query.to && query.to < query.from) {
    throw ApiError.badRequest('"To" date must be on or after "From" date', undefined, 'VALIDATION_ERROR');
  }
  if (query.from) filter.$gte = dayBounds(query.from).start;
  if (query.to) filter.$lt = dayBounds(query.to).end;
  const period =
    query.from || query.to ? `Registered: ${query.from ?? 'start'} to ${query.to ?? today()}` : `All registrations up to ${today()}`;
  return { createdAt: Object.keys(filter).length ? filter : undefined, period };
}

/** Users of a role with their profiles, filtered by registration date, state and account status. */
async function profilesOf(Model, role, query, stateField) {
  const { createdAt, period } = registeredBetween(query);
  const pf = {};
  if (createdAt) pf.createdAt = createdAt;
  if (query.state) pf[stateField] = exact(query.state);
  const profiles = await Model.find(pf).sort({ createdAt: 1 }).limit(MAX_EXPORT_ROWS + 1).lean();
  const users = await User.find({
    _id: { $in: profiles.map((p) => p.user) },
    role,
    status: query.status ? query.status : { $ne: 'deleted' },
  })
    .select('name mobile status createdAt')
    .lean();
  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  const rows = profiles.filter((p) => byId.has(p.user.toString())).map((p) => ({ p, u: byId.get(p.user.toString()) }));
  return { rows: rows.slice(0, MAX_EXPORT_ROWS), truncated: rows.length > MAX_EXPORT_ROWS, period };
}

const personal = (p, u) => ({
  name: dash(u.name),
  mobile: u.mobile ? `+91 ${u.mobile}` : '—',
  gender: dash(titleCase(p.gender)),
  age: p.age ?? '—',
  dob: dash(p.dateOfBirth),
  dom: dash(p.dateOfMarriage),
  marital: dash(p.maritalStatus),
  religion: dash(p.religion),
  email: dash(p.email),
});
const account = (u, p) => ({ status: titleCase(u.status), registeredOn: dateOf(p.createdAt ?? u.createdAt) });

// ---- Doctors -------------------------------------------------------------------------------

/** The client's list (p14 of the 15 Nov 2026 corrections), in that order, then the rest. */
export const DOCTOR_COLUMNS = [
  ['code', 'Mio Code'],
  ['name', 'Doctor Name'],
  ['qualification', 'Qualification'],
  ['gender', 'Gender'],
  ['age', 'Age'],
  ['mobile', 'Mobile Number'],
  ['dob', 'DOB'],
  ['dom', 'DOM'],
  ['marital', 'Marital Status'],
  ['email', 'Email ID'],
  ['specialty', 'Practicing Specialty'],
  ['subSpecialty', 'Sub-Specialty'],
  ['hometown', 'Home Town'],
  ['placeType', 'Practicing Place Type'],
  ['preferredPlace', 'Preferred Place for MR Appointment'],
  ['address', 'Address'],
  ['zone', 'Zone'],
  ['state', 'State'],
  ['locationType', 'Practicing Location Type'],
  ['territoryClass', 'Clinic/Hospital Location Category'],
  ['mrDays', 'MR Calls Available On'],
  ['mrTime', 'MR Call Appointment Time Slot'],
  ['mrMax', 'Maximum Number of Appointments'],
  ['companyTypes', 'Pharma Company Type (Allowed for Making Calls)'],
  ['receptionistName', 'Receptionist Name'],
  ['receptionistMobile', 'Receptionist Contact No'],
  ['pharmacyName', 'Pharmacy Name'],
  ['pharmacistName', 'Pharmacist/In charge Name'],
  ['pharmacistMobile', 'Pharmacist/In charge Mobile No'],
  ['referralMobile', 'Referral SM Mobile No'],
  ['consultDays', 'Patient Consultation Days'],
  ['consultTime', 'Patient Consultation Timings'],
  ['fee', 'New Patient Consultation Fees'],
  ['patientsPerDay', 'Average Number of Patient Flow/Day'],
  ...socialCols,
  ['religion', 'Religion'],
  ['clinicName', 'Clinic/Hospital Name'],
  ['city', 'City'],
  ['pincode', 'Pin Code'],
  ['gpsLink', 'Clinic/Hospital GPS Link'],
  ['councilRegNo', 'Medical Council Reg. No'],
  ['hprId', 'HPR/HP ID No'],
  ['availability', 'Availability'],
  ['status', 'Account Status'],
  ['registeredOn', 'Registered On'],
];

const AVAILABILITY = { auto: 'Available (Auto)', manual: 'Available (Manual)', unavailable: 'Unavailable' };

function doctorRow(p, u) {
  const pr = p.practice ?? {};
  const c = p.contacts ?? {};
  return {
    code: dash(p.code),
    ...personal(p, u),
    qualification: dash(p.qualification),
    specialty: dash(p.specialty),
    subSpecialty: dash(p.subSpecialty),
    hometown: dash(pr.hometown),
    placeType: dash(PLACE_LABEL[pr.type]),
    preferredPlace: dash(pr.preferredPlace),
    address: dash([pr.address, pr.city, pr.state, pr.pincode].filter(Boolean).join(', ')),
    zone: dash(pr.zone),
    state: dash(pr.state),
    locationType: dash(pr.locationType),
    territoryClass: dash(pr.territoryClass),
    mrDays: days(p.mrCall),
    mrTime: timeRange(p.mrCall),
    mrMax: p.mrCall?.maxPerDay ?? '—',
    companyTypes: dash((p.mrCall?.companyTypes ?? []).map((t) => COMPANY_TYPE_LABEL[t] ?? t).join(', ')),
    receptionistName: dash(c.receptionistName),
    receptionistMobile: dash(c.receptionistMobile),
    pharmacyName: dash(c.pharmacyName),
    pharmacistName: dash(c.pharmacistName),
    pharmacistMobile: dash(c.pharmacistMobile),
    referralMobile: dash(p.referralMobile),
    consultDays: days(p.consultation),
    consultTime: timeRange(p.consultation),
    fee: feeLabel(p.consultation),
    patientsPerDay: p.consultation?.avgPatientsPerDay ?? '—',
    ...socialCells(p.social),
    clinicName: dash(pr.clinicName),
    city: dash(pr.city),
    pincode: dash(pr.pincode),
    gpsLink: dash(pr.gpsLink),
    councilRegNo: dash(p.councilRegNo),
    hprId: dash(p.hprId),
    availability: dash(AVAILABILITY[p.availability]),
    ...account(u, p),
  };
}

// ---- MRs -----------------------------------------------------------------------------------

const MR_COLUMNS = [
  ['code', 'Mio Code'],
  ['name', 'MR Name'],
  ['mobile', 'Mobile Number'],
  ['gender', 'Gender'],
  ['age', 'Age'],
  ['dob', 'DOB'],
  ['dom', 'DOM'],
  ['marital', 'Marital Status'],
  ['religion', 'Religion'],
  ['email', 'Email ID'],
  ['qualification', 'Qualification'],
  ['companyName', 'Company Name'],
  ['companyType', 'Company Type'],
  ['companyAddress', 'Company Address'],
  ['division', 'Division'],
  ['designation', 'Designation'],
  ['employeeCode', 'Employee Code'],
  ['joiningDate', 'Joining Date'],
  ['lastWorkingDate', 'Previous Employer Last Working Date'],
  ['specialties', 'Specialties Covered'],
  ['hqName', 'HQ Name'],
  ['hqClass', 'HQ Class'],
  ['hqCity', 'HQ City'],
  ['hqDistrict', 'HQ District'],
  ['hqState', 'HQ State'],
  ['hqZone', 'HQ Zone'],
  ['referralMobile', 'Referral SM Mobile No'],
  ...socialCols,
  ['plan', 'Subscription'],
  ['planEnds', 'Subscription Ends'],
  ['status', 'Account Status'],
  ['registeredOn', 'Registered On'],
];

/** Each user's current subscription, in one query. */
async function currentPlans(userIds) {
  const now = new Date();
  const subs = await Subscription.find({
    user: { $in: userIds },
    status: 'active',
    startsAt: { $lte: now },
    $or: [{ endsAt: null }, { endsAt: { $gt: now } }],
  })
    .sort({ endsAt: 1 })
    .lean();
  // Sorted by end date, so the longest-running one wins (lifetime = null sorts first, set it last).
  const map = new Map();
  for (const s of subs) if (s.endsAt) map.set(s.user.toString(), s);
  for (const s of subs) if (!s.endsAt) map.set(s.user.toString(), s);
  return map;
}

function mrRow(p, u, sub) {
  const co = p.company ?? {};
  const hq = p.hq ?? {};
  return {
    code: dash(p.code),
    ...personal(p, u),
    email: dash(p.email ?? p.officialEmail),
    qualification: dash(p.qualification),
    companyName: dash(co.name),
    companyType: dash(co.type),
    companyAddress: dash(co.address),
    division: dash(p.division),
    designation: dash(p.designation ?? p.employerStatus),
    employeeCode: dash(p.employeeCode),
    joiningDate: dash(p.joiningDate),
    lastWorkingDate: dash(p.lastWorkingDate),
    specialties: dash((p.specialties?.length ? p.specialties : [p.specialty].filter(Boolean)).join(', ')),
    hqName: dash(hq.name),
    hqClass: dash(hq.class),
    hqCity: dash(hq.city),
    hqDistrict: dash(hq.district),
    hqState: dash(hq.state),
    hqZone: dash(hq.zone),
    referralMobile: dash(p.referralMobile),
    ...socialCells(p.social),
    plan: dash(sub?.planSnapshot?.name),
    planEnds: sub ? (sub.endsAt ? dateOf(sub.endsAt) : 'Lifetime') : '—',
    ...account(u, p),
  };
}

// ---- Receptionists ---------------------------------------------------------------------------

const RECEPTIONIST_COLUMNS = [
  ['code', 'Mio Code'],
  ['name', 'Receptionist Name'],
  ['mobile', 'Mobile Number'],
  ['gender', 'Gender'],
  ['age', 'Age'],
  ['dob', 'DOB'],
  ['marital', 'Marital Status'],
  ['religion', 'Religion'],
  ['email', 'Email ID'],
  ['clinicName', 'Clinic/Hospital Name'],
  ['placeType', 'Practicing Place Type'],
  ['address', 'Address'],
  ['city', 'City'],
  ['state', 'State'],
  ['pincode', 'Pin Code'],
  ['zone', 'Zone'],
  ['locationType', 'Practicing Location Type'],
  ['territoryClass', 'Clinic/Hospital Location Category'],
  ['gpsLink', 'Clinic/Hospital GPS Link'],
  ['pharmacyName', 'Pharmacy Name'],
  ['pharmacistName', 'Pharmacist/In charge Name'],
  ['pharmacistMobile', 'Pharmacist/In charge Mobile No'],
  ['referralMobile', 'Referral SM Mobile No'],
  ['doctors', 'Tagged Doctors'],
  ['status', 'Account Status'],
  ['registeredOn', 'Registered On'],
];

/** "DR00012 (Active), DR00031 (Pending)" per receptionist, in two queries. */
async function taggedDoctors(receptionistIds) {
  const grants = await ReceptionistAccess.find({ receptionist: { $in: receptionistIds }, status: { $in: ['active', 'pending'] } })
    .select('receptionist doctor status')
    .lean();
  const profiles = await DoctorProfile.find({ user: { $in: grants.map((g) => g.doctor) } }).select('user code').lean();
  const codeOf = new Map(profiles.map((p) => [p.user.toString(), p.code]));
  const out = new Map();
  for (const g of grants.sort((a, b) => a.status.localeCompare(b.status))) {
    const key = g.receptionist.toString();
    out.set(key, [...(out.get(key) ?? []), `${codeOf.get(g.doctor.toString()) ?? '—'} (${titleCase(g.status)})`]);
  }
  return out;
}

function receptionistRow(p, u, doctors) {
  const pr = p.practice ?? {};
  const f = p.final ?? {};
  return {
    code: dash(p.code),
    ...personal(p, u),
    clinicName: dash(pr.clinicName),
    placeType: dash(PLACE_LABEL[pr.type]),
    address: dash(pr.address),
    city: dash(pr.city),
    state: dash(pr.state),
    pincode: dash(pr.pincode),
    zone: dash(pr.zone),
    locationType: dash(pr.locationType),
    territoryClass: dash(f.territoryClass ?? pr.territoryClass),
    gpsLink: dash(f.gpsLink ?? pr.gpsLink),
    pharmacyName: dash(f.pharmacyName),
    pharmacistName: dash(f.pharmacistName),
    pharmacistMobile: dash(f.pharmacistMobile),
    referralMobile: dash(f.referralMobile),
    doctors: dash((doctors ?? []).join(', ')),
    ...account(u, p),
  };
}

// ---- Downloads -------------------------------------------------------------------------------

const PROFILE_TITLE = { doctor: 'Complete Doctor Profiles', mr: 'Complete MR Profiles', receptionist: 'Complete Receptionist Profiles' };

/** Super Admin: every field of every doctor, MR or receptionist. */
export async function completeProfiles(role, query) {
  if (role === 'doctor') {
    const { rows, truncated, period } = await profilesOf(DoctorProfile, 'doctor', query, 'practice.state');
    return { title: PROFILE_TITLE.doctor, period, columns: cols(DOCTOR_COLUMNS), rows: rows.map(({ p, u }) => doctorRow(p, u)), truncated };
  }
  if (role === 'mr') {
    const { rows, truncated, period } = await profilesOf(MrProfile, 'mr', query, 'hq.state');
    const plans = await currentPlans(rows.map(({ u }) => u._id));
    return {
      title: PROFILE_TITLE.mr,
      period,
      columns: cols(MR_COLUMNS),
      rows: rows.map(({ p, u }) => mrRow(p, u, plans.get(u._id.toString()))),
      truncated,
    };
  }
  const { rows, truncated, period } = await profilesOf(ReceptionistProfile, 'receptionist', query, 'practice.state');
  const doctors = await taggedDoctors(rows.map(({ u }) => u._id));
  return {
    title: PROFILE_TITLE.receptionist,
    period,
    columns: cols(RECEPTIONIST_COLUMNS),
    rows: rows.map(({ p, u }) => receptionistRow(p, u, doctors.get(u._id.toString()))),
    truncated,
  };
}

/** Names of the people behind SM mobile numbers that are Mio accounts. */
async function smNames(mobiles) {
  const users = await User.find({ mobile: { $in: mobiles }, status: { $ne: 'deleted' } })
    .select('name mobile role')
    .lean();
  return new Map(users.map((u) => [u.mobile, `${u.name || 'No name'} (${ROLE_LABEL[u.role] ?? u.role})`]));
}

/** Admins with Reports: how many doctors each SM mobile number enrolled. */
export async function smReferralSummary(query) {
  const { createdAt, period } = registeredBetween(query);
  const match = {};
  if (createdAt) match.createdAt = createdAt;
  if (query.state) match['practice.state'] = exact(query.state);
  const live = await User.find({ role: 'doctor', status: { $ne: 'deleted' } }).distinct('_id');
  const groups = await DoctorProfile.aggregate([
    { $match: { ...match, user: { $in: live } } },
    {
      $group: {
        _id: { $ifNull: ['$referralMobile', ''] },
        doctors: { $sum: 1 },
        first: { $min: '$createdAt' },
        last: { $max: '$createdAt' },
      },
    },
    { $sort: { doctors: -1, _id: 1 } },
  ]);
  const names = await smNames(groups.map((g) => g._id).filter(Boolean));
  const rows = groups.map((g) => ({
    sm: g._id ? `+91 ${g._id}` : 'No SM number given',
    name: g._id ? (names.get(g._id) ?? 'Not on Mio') : '—',
    doctors: g.doctors,
    first: dateOf(g.first),
    last: dateOf(g.last),
  }));
  // Doctors without a number go last.
  rows.sort((a, b) => (a.sm === 'No SM number given') - (b.sm === 'No SM number given'));
  return {
    title: 'Doctor Registrations by SM Mobile No',
    period,
    columns: cols([
      ['sm', 'SM Mobile No'],
      ['name', 'SM Name (if on Mio)'],
      ['doctors', 'Doctors Enrolled'],
      ['first', 'First Enrolment'],
      ['last', 'Last Enrolment'],
    ]),
    rows,
    total: rows.reduce((a, r) => a + r.doctors, 0),
  };
}

/** Super Admin: each doctor's complete profile with the SM number that enrolled them. */
export async function smReferralDoctors(query) {
  const { rows, truncated, period } = await profilesOf(DoctorProfile, 'doctor', query, 'practice.state');
  const withSm = rows.filter(({ p }) => p.referralMobile && (!query.sm || p.referralMobile === query.sm));
  const names = await smNames([...new Set(withSm.map(({ p }) => p.referralMobile))]);
  withSm.sort((a, b) => a.p.referralMobile.localeCompare(b.p.referralMobile) || a.p.createdAt - b.p.createdAt);
  return {
    title: 'Doctor Profiles with SM Mobile No',
    period,
    columns: cols([['sm', 'SM Mobile No'], ['smName', 'SM Name (if on Mio)'], ...DOCTOR_COLUMNS.filter(([k]) => k !== 'referralMobile')]),
    rows: withSm.map(({ p, u }) => ({
      sm: `+91 ${p.referralMobile}`,
      smName: names.get(p.referralMobile) ?? 'Not on Mio',
      ...doctorRow(p, u),
    })),
    truncated,
  };
}

/** Super Admin: fee and patient flow per doctor, with counts per fee range and per flow band. */
export async function consultationReport(query) {
  const { rows, truncated, period } = await profilesOf(DoctorProfile, 'doctor', query, 'practice.state');
  const share = (n) => (rows.length ? Math.round((n / rows.length) * 1000) / 10 : 0);
  const count = (keyOf, order, labelOf) => {
    const counts = new Map();
    for (const { p } of rows) {
      const k = keyOf(p) ?? 'not-given';
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return [...order, 'not-given']
      .filter((k) => counts.has(k))
      .map((k) => ({ band: k === 'not-given' ? 'Not given' : labelOf(k), doctors: counts.get(k), share: share(counts.get(k)) }));
  };
  const bandColumns = (label) => cols([['band', label], ['doctors', 'Doctors'], ['share', '% of Doctors']]);
  return {
    title: 'Doctor Consultation Fee & Average Patient Flow',
    period,
    columns: cols([
      ['code', 'Mio Code'],
      ['name', 'Doctor Name'],
      ['specialty', 'Specialty'],
      ['city', 'City'],
      ['state', 'State'],
      ['fee', 'New Patient Consultation Fee'],
      ['consultDays', 'Consultation Days'],
      ['consultTime', 'Consultation Timings'],
      ['patientsPerDay', 'Average Patients / Day'],
    ]),
    rows: rows.map(({ p, u }) => ({
      code: dash(p.code),
      name: dash(u.name),
      specialty: dash(p.specialty),
      city: dash(p.practice?.city),
      state: dash(p.practice?.state),
      fee: feeLabel(p.consultation),
      consultDays: days(p.consultation),
      consultTime: timeRange(p.consultation),
      patientsPerDay: p.consultation?.avgPatientsPerDay ?? '—',
    })),
    truncated,
    sheets: [
      {
        title: 'Doctors by Consultation Fee',
        columns: bandColumns('New Patient Consultation Fee'),
        rows: count((p) => feeRangeOf(p.consultation), FEE_RANGES, (k) => FEE_LABEL[k]),
      },
      {
        title: 'Doctors by Patient Flow',
        columns: bandColumns('Average Patients / Day'),
        rows: count(
          (p) => flowBand(p.consultation?.avgPatientsPerDay),
          [...FLOW_BANDS.map(([, l]) => l), 'More than 100'],
          (k) => k,
        ),
      },
    ],
  };
}

/**
 * Conference Participation Plan: one row per doctor per conference. Doctor
 * mobile and email only for the Super Admin.
 */
export async function conferenceParticipation(query, { withContacts }) {
  const cf = {};
  if (query.conferenceId) cf._id = query.conferenceId;
  else if (query.when !== 'all') cf.endDate = { $gte: today() };
  const conferences = await Conference.find(cf).sort({ startDate: 1, title: 1 }).lean();
  const pf = { conference: { $in: conferences.map((c) => c._id) } };
  if (query.status) pf.status = query.status;
  const plans = await ConferenceParticipation.find(pf).limit(MAX_EXPORT_ROWS + 1).lean();
  const doctorIds = plans.map((p) => p.doctor);
  const [users, profiles] = await Promise.all([
    User.find({ _id: { $in: doctorIds }, status: { $ne: 'deleted' } }).select('name mobile').lean(),
    DoctorProfile.find({ user: { $in: doctorIds } })
      .select('user code qualification specialty email practice.clinicName practice.city practice.state')
      .lean(),
  ]);
  const userOf = new Map(users.map((u) => [u._id.toString(), u]));
  const profileOf = new Map(profiles.map((p) => [p.user.toString(), p]));
  const order = new Map(conferences.map((c, i) => [c._id.toString(), i]));
  const byId = new Map(conferences.map((c) => [c._id.toString(), c]));
  const statusOrder = ['registered', 'planning', 'more_info'];

  const rows = plans
    .filter((pl) => userOf.has(pl.doctor.toString()))
    .sort(
      (a, b) =>
        order.get(a.conference.toString()) - order.get(b.conference.toString()) ||
        statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status) ||
        (userOf.get(a.doctor.toString()).name ?? '').localeCompare(userOf.get(b.doctor.toString()).name ?? ''),
    )
    .map((pl) => {
      const c = byId.get(pl.conference.toString());
      const u = userOf.get(pl.doctor.toString());
      const p = profileOf.get(pl.doctor.toString()) ?? {};
      return {
        conference: c.title,
        dates: c.startDate === c.endDate ? c.startDate : `${c.startDate} to ${c.endDate}`,
        venue: dash([c.venue, c.city].filter(Boolean).join(', ')),
        confSpecialty: dash(c.specialty),
        code: dash(p.code),
        doctor: dash(u.name),
        specialty: dash(p.specialty),
        qualification: dash(p.qualification),
        clinic: dash(p.practice?.clinicName),
        city: dash(p.practice?.city),
        state: dash(p.practice?.state),
        ...(withContacts && { mobile: u.mobile ? `+91 ${u.mobile}` : '—', email: dash(p.email) }),
        participation: PARTICIPATION_LABEL[pl.status] ?? pl.status,
        updatedOn: dateOf(pl.updatedAt),
      };
    });
  return {
    title: 'Conference Participation Plan',
    period: query.conferenceId ? `Conference: ${conferences[0]?.title ?? '—'}` : query.when === 'all' ? 'All conferences' : `Upcoming conferences from ${today()}`,
    columns: cols([
      ['conference', 'Conference'],
      ['dates', 'Dates'],
      ['venue', 'Venue'],
      ['confSpecialty', 'Conference Specialty'],
      ['code', 'Doctor Code'],
      ['doctor', 'Doctor Name'],
      ['specialty', 'Specialty'],
      ['qualification', 'Qualification'],
      ['clinic', 'Clinic/Hospital'],
      ['city', 'City'],
      ['state', 'State'],
      ...(withContacts ? [['mobile', 'Mobile Number'], ['email', 'Email ID']] : []),
      ['participation', 'Participation Status'],
      ['updatedOn', 'Updated On'],
    ]),
    rows: rows.slice(0, MAX_EXPORT_ROWS),
    truncated: rows.length > MAX_EXPORT_ROWS,
  };
}

/** Every download is written to the audit log: who, what, which filters, how many rows. */
export function auditDownload(actor, name, query, report, req) {
  return audit({
    actor,
    action: 'export.downloaded',
    module: 'exports',
    entityType: 'Export',
    entityId: name,
    after: { filters: query, rows: report.rows.length },
    req,
  });
}
