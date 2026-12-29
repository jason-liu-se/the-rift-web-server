// What the site analytics (GET /editor/analytics) measure.

/** The site measured, in every deployment: development has no analytics. */
export const ANALYTICS_HOST = "riftsmp.ca";

/** Pages left out, as a LIKE pattern: the editors' own visits. */
export const ANALYTICS_EXCLUDED_PATHS = "/admin%";

/** How many entries each breakdown (pages, countries, ...) has at most. */
export const ANALYTICS_BREAKDOWN_LIMIT = 10;
