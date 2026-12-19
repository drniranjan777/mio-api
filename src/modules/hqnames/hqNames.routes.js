import { nameListRouters, nameListService } from '../namelists/nameList.js';
import { HqName } from './hqName.model.js';

const { appRouter, adminRouter } = nameListRouters(nameListService(HqName, { label: 'HQ name' }));

/** Mounted at /hq-names — the MR profile's HQ Name picker list (any signed-in user). */
export const hqNamesRouter = appRouter;

/** Mounted at /admin/hq-names — managed under the Settings permission. */
export const adminHqNamesRouter = adminRouter;
