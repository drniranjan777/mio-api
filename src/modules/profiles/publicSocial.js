/** Pages of a doctor that MRs may open. WhatsApp is left out on purpose. */
const PUBLIC = ['instagram', 'youtube', 'facebook', 'linkedin'];

/**
 * The doctor's social pages for MRs (Corrections of 26 Dec 2026), or
 * undefined when none is filled in.
 */
export function publicSocial(profile) {
  const pages = PUBLIC.filter((k) => profile?.social?.[k]).map((k) => [k, profile.social[k]]);
  return pages.length ? Object.fromEntries(pages) : undefined;
}
