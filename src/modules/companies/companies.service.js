import { ApiError } from '../../utils/ApiError.js';
import { paging } from '../../utils/http.js';
import { audit } from '../audit/audit.js';
import { Company } from './company.model.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };

const present = (c) => ({ id: c._id.toString(), name: c.name, status: c.status, updatedAt: c.updatedAt });

function duplicate(err) {
  if (err?.code === 11000) throw ApiError.conflict('A company with this name already exists', 'COMPANY_EXISTS');
  throw err;
}

/** App: active company names A–Z (about 1,400 short strings — sent whole, searched on the phone). */
export async function activeCompanyNames() {
  const rows = await Company.find({ status: 'active' }).collation(CASE_INSENSITIVE).sort({ name: 1 }).select('name').lean();
  return rows.map((c) => c.name);
}

export async function listCompanies(query) {
  const filter = {};
  if (query.status) filter.status = query.status;
  if (query.q) filter.name = new RegExp(escapeRegex(query.q), 'i');
  const { skip, limit, meta } = paging(query);
  const [items, total] = await Promise.all([
    Company.find(filter).collation(CASE_INSENSITIVE).sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Company.countDocuments(filter),
  ]);
  return { items: items.map(present), meta: meta(total) };
}

export async function createCompany(admin, { name, status }, req) {
  const company = await Company.create({ name, status: status ?? 'active' }).catch(duplicate);
  await audit({ actor: admin, action: 'company.created', module: 'settings', entityType: 'Company', entityId: company._id, after: { name }, req });
  return present(company);
}

export async function updateCompany(admin, id, body, req) {
  const company = await Company.findById(id);
  if (!company) throw ApiError.notFound('Company not found', 'COMPANY_NOT_FOUND');
  const before = { name: company.name, status: company.status };
  if (body.name !== undefined) company.name = body.name;
  if (body.status !== undefined) company.status = body.status;
  await company.save().catch(duplicate);
  await audit({ actor: admin, action: 'company.updated', module: 'settings', entityType: 'Company', entityId: company._id, before, after: body, req });
  return present(company);
}

/** Profiles and appointments store the company as text, so deleting never breaks them. */
export async function deleteCompany(admin, id, req) {
  const company = await Company.findByIdAndDelete(id).lean();
  if (!company) throw ApiError.notFound('Company not found', 'COMPANY_NOT_FOUND');
  await audit({ actor: admin, action: 'company.deleted', module: 'settings', entityType: 'Company', entityId: id, before: { name: company.name }, req });
}
