// Every call to Cloudflare's GraphQL Analytics API, which holds the site's Web
// Analytics (https://developers.cloudflare.com/analytics/graphql-api/). Any
// failure (network, non-2xx, GraphQL errors, or an unexpected body) throws
// CloudflareApiError.
import * as z from "zod";
import {
	ANALYTICS_BREAKDOWN_LIMIT,
	ANALYTICS_EXCLUDED_PATHS,
	ANALYTICS_HOST
} from "../config/analytics.ts";
import { CLOUDFLARE_TIMEOUT_MS } from "../config/timeouts.ts";
import type {
	AnalyticsCounts,
	SiteAnalytics
} from "../contract/api-responses.ts";

export interface CloudflareConfig {
	readonly CLOUDFLARE_ANALYTICS_TOKEN: string;
	readonly CLOUDFLARE_ACCOUNT_ID: string;
}

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const DAY_MS = 24 * 60 * 60 * 1000;
const NO_COUNTS: AnalyticsCounts = { visits: 0, pageViews: 0 };

export class CloudflareApiError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = "CloudflareApiError";
	}
}

// `count` is page views. `external` ones came from outside the site (its own
// pages are never a visit's referrer), `internal` ones from another of its pages.
const SITE_ANALYTICS_QUERY = `
query SiteAnalytics(
	$accountId: string!
	$pageLoads: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!
	$previous: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!
	$external: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!
	$internal: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!
	$days: uint64!
	$top: uint64!
) {
	viewer {
		accounts(filter: { accountTag: $accountId }) {
			totals: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: 1) {
				count sum { visits } avg { sampleInterval }
			}
			previousTotals: rumPageloadEventsAdaptiveGroups(filter: $previous, limit: 1) {
				count sum { visits } avg { sampleInterval }
			}
			daily: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $days) {
				count sum { visits } dimensions { name: date }
			}
			pages: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $top, orderBy: [count_DESC]) {
				count sum { visits } dimensions { name: requestPath }
			}
			referrers: rumPageloadEventsAdaptiveGroups(filter: $external, limit: $top, orderBy: [sum_visits_DESC]) {
				count sum { visits } dimensions { name: refererHost }
			}
			countries: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $top, orderBy: [sum_visits_DESC]) {
				count sum { visits } dimensions { name: countryName }
			}
			devices: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $top, orderBy: [sum_visits_DESC]) {
				count sum { visits } dimensions { name: deviceType }
			}
			browsers: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $top, orderBy: [sum_visits_DESC]) {
				count sum { visits } dimensions { name: userAgentBrowser }
			}
			operatingSystems: rumPageloadEventsAdaptiveGroups(filter: $pageLoads, limit: $top, orderBy: [sum_visits_DESC]) {
				count sum { visits } dimensions { name: userAgentOs }
			}
			pageFlows: rumPageloadEventsAdaptiveGroups(filter: $internal, limit: $top, orderBy: [count_DESC]) {
				count dimensions { from: refererPath to: requestPath }
			}
		}
	}
}`;

const counts = z.object({
	count: z.number(),
	sum: z.object({ visits: z.number() })
});

const breakdown = z.array(
	counts
		.extend({ dimensions: z.object({ name: z.string() }) })
		.transform((group) => ({
			name: group.dimensions.name,
			...toCounts(group)
		}))
);

// One group, or none when nobody visited.
const totals = z
	.array(counts.extend({ avg: z.object({ sampleInterval: z.number() }) }))
	.max(1)
	.transform(([total]) => ({
		isEstimate: total !== undefined && total.avg.sampleInterval > 1,
		...(total ? toCounts(total) : NO_COUNTS)
	}));

// Reloads and links to the same page aren't moves between pages.
const pageFlows = z
	.array(
		z.object({
			count: z.number(),
			dimensions: z.object({ from: z.string(), to: z.string() })
		})
	)
	.transform((groups) =>
		groups
			.filter(({ dimensions: { from, to } }) => from !== to)
			.map(({ count, dimensions }) => ({
				...dimensions,
				pageViews: count
			}))
	);

const siteAnalyticsResponse = z.object({
	data: z.object({
		viewer: z.object({
			accounts: z.tuple([
				z.object({
					totals,
					previousTotals: totals,
					daily: breakdown,
					pages: breakdown,
					referrers: breakdown,
					countries: breakdown,
					devices: breakdown,
					browsers: breakdown,
					operatingSystems: breakdown,
					pageFlows
				})
			])
		})
	})
});

// GraphQL reports a failed query in the body of a 200.
const errorResponse = z.object({
	errors: z.array(z.object({ message: z.string() })).min(1)
});

/** The site's analytics for the last `days` days (UTC), today included. */
export async function getSiteAnalytics(
	config: CloudflareConfig,
	days: number
): Promise<SiteAnalytics> {
	const datesWithPrevious = lastDates(2 * days);
	const previousDates = datesWithPrevious.slice(0, days);
	const dates = datesWithPrevious.slice(days);
	const publicPages = {
		requestHost: ANALYTICS_HOST,
		requestPath_notlike: ANALYTICS_EXCLUDED_PATHS,
		bot: 0
	};
	const pageLoads = { ...publicPages, ...datesFilter(dates) };
	const body = await runGraphqlQuery(
		config.CLOUDFLARE_ANALYTICS_TOKEN,
		SITE_ANALYTICS_QUERY,
		{
			accountId: config.CLOUDFLARE_ACCOUNT_ID,
			pageLoads,
			previous: { ...publicPages, ...datesFilter(previousDates) },
			external: { ...pageLoads, refererHost_neq: ANALYTICS_HOST },
			internal: {
				...pageLoads,
				refererHost: ANALYTICS_HOST,
				refererPath_notlike: ANALYTICS_EXCLUDED_PATHS
			},
			days,
			top: ANALYTICS_BREAKDOWN_LIMIT
		}
	);

	const result = siteAnalyticsResponse.safeParse(body);
	if (!result.success) {
		throw new CloudflareApiError(
			`Cloudflare sent an unexpected body:\n${z.prettifyError(result.error)}`
		);
	}
	const [account] = result.data.data.viewer.accounts;
	const { totals, daily, ...rest } = account;
	const { isEstimate, ...currentTotals } = totals;
	const countsByDate = new Map(
		daily.map(({ name, ...dayCounts }) => [name, dayCounts])
	);

	return {
		isEstimate,
		totals: currentTotals,
		// Cloudflare leaves out days without page views.
		daily: dates.map((date) => ({
			date,
			...(countsByDate.get(date) ?? NO_COUNTS)
		})),
		...rest
	};
}

function toCounts({ count, sum }: z.infer<typeof counts>): AnalyticsCounts {
	return { visits: sum.visits, pageViews: count };
}

function datesFilter(dates: readonly string[]) {
	return { date_geq: dates[0], date_leq: dates.at(-1) };
}

// The last `days` dates (UTC, YYYY-MM-DD), oldest first, ending today.
function lastDates(days: number): string[] {
	const now = Date.now();
	return Array.from({ length: days }, (_, index) =>
		new Date(now - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10)
	);
}

async function runGraphqlQuery(
	apiToken: string,
	graphql: string,
	variables: Record<string, unknown>
): Promise<unknown> {
	let response: Response;
	try {
		response = await fetch(GRAPHQL_URL, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiToken}`,
				"Content-Type": "application/json"
			},
			body: JSON.stringify({ query: graphql, variables }),
			signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS)
		});
	} catch (error) {
		throw new CloudflareApiError("Cloudflare request failed", {
			cause: error
		});
	}

	// An error page or a cut-off body isn't JSON; the checks below report it.
	const body: unknown = await response.json().catch(() => undefined);
	const failure = errorResponse.safeParse(body);
	if (!response.ok || failure.success) {
		const reasons = failure.data?.errors.map(({ message }) => message);
		throw new CloudflareApiError(
			`Cloudflare answered ${response.status}: ${reasons?.join("; ") ?? "no reason given"}`
		);
	}
	return body;
}
