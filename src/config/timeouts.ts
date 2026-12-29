// Tunable timeouts, intervals, and retry delays, all in ms.

/** How long one Discord request may take, response body included. */
export const DISCORD_TIMEOUT_MS = 10_000;

/** How long one image upload to imgbb may take, response included. */
export const IMGBB_TIMEOUT_MS = 30_000;

/** How long one Cloudflare analytics query may take, response included. */
export const CLOUDFLARE_TIMEOUT_MS = 10_000;

/** How long a graceful shutdown may take before the process is killed. */
export const SHUTDOWN_TIMEOUT_MS = 10_000;

/** Redis reconnects back off exponentially from this delay... */
export const RECONNECT_BASE_DELAY_MS = 50;

/** ...up to this one. */
export const MAX_RECONNECT_DELAY_MS = 2000;

/**
 * How often to write to Redis so its host doesn't delete the database as
 * inactive (after 14 days on free plans).
 */
export const REDIS_KEEP_ALIVE_INTERVAL_MS = 60 * 60 * 1000;
