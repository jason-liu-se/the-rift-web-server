// The site's visitor analytics (GET /editor/analytics; needs a login), read
// from Cloudflare here since the API token must stay secret.
import express, { type Router } from "express";
import type { AppConfig } from "../../config/env.ts";
import { getSiteAnalytics } from "../../managers/cloudflare.ts";
import { analyticsQuery } from "../../api/query-schemas.ts";
import { parseResponse, siteAnalytics } from "../../api/response-schemas.ts";

export function analyticsRouter(config: AppConfig): Router {
	const router = express.Router();

	router.get("/", async (req, res) => {
		const { days } = analyticsQuery.parse(req.query);
		const analytics = await getSiteAnalytics(config, days);
		res.json(parseResponse(siteAnalytics, analytics));
	});

	return router;
}
