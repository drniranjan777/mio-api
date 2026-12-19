import { nameListRouters, nameListService } from '../namelists/nameList.js';
import { Company } from './company.model.js';

const { appRouter, adminRouter } = nameListRouters(nameListService(Company, { label: 'company' }));

/** Mounted at /companies — the app's Company picker list (any signed-in user). */
export const companiesRouter = appRouter;

/** Mounted at /admin/companies — managed under the Settings permission. */
export const adminCompaniesRouter = adminRouter;
