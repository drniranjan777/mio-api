import { nameListRouters, nameListService } from '../namelists/nameList.js';
import { Division } from './division.model.js';

const { appRouter, adminRouter } = nameListRouters(nameListService(Division, { label: 'division' }));

/** Mounted at /divisions — MR registration's Division picker list (any signed-in user). */
export const divisionsRouter = appRouter;

/** Mounted at /admin/divisions — managed under the Settings permission. */
export const adminDivisionsRouter = adminRouter;
