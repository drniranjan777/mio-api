import { nameListRouters, nameListService } from '../namelists/nameList.js';
import { Specialty } from './specialty.model.js';

const service = nameListService(Specialty, { label: 'specialty' });
const { appRouter, adminRouter } = nameListRouters(service);

/** Active specialty names A–Z (also used by banner targeting). */
export const activeSpecialties = () => service.activeNames();

/** Mounted at /specialties — the doctor profile's Practicing Specialty list (any signed-in user). */
export const specialtiesRouter = appRouter;

/** Mounted at /admin/specialties — managed under the Settings permission. */
export const adminSpecialtiesRouter = adminRouter;
