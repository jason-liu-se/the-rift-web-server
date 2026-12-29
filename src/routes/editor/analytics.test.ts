import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type MockInstance,
	vi
} from "vitest";
import request from "supertest";
import {
	ANALYTICS_BREAKDOWN_LIMIT,
	ANALYTICS_EXCLUDED_PATHS,
	ANALYTICS_HOST
} from "../../config/analytics.ts";
import { app, testConfig } from "../../../test/app.ts";
import { sessionCookie } from "../../../test/session.ts";

const PATH = "/editor/analytics";

let cookie = "";
let cloudflare: MockInstance<typeof fetch>;

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-02T12:00Z") });
	cookie = await sessionCookie();
	cloudflare = vi.spyOn(globalThis, "fetch");
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function group(name: string, visits: number, pageViews: number) {
	return { count: pageViews, sum: { visits }, dimensions: { name } };
}

function answer(account: object) {
	cloudflare.mockResolvedValue(
		Response.json({
			data: {
				viewer: {
					accounts: [
						{
							totals: [],
							previousTotals: [],
							daily: [],
							pages: [],
							referrers: [],
							countries: [],
							devices: [],
							browsers: [],
							operatingSystems: [],
							pageFlows: [],
							...account
						}
					]
				}
			},
			errors: null
		})
	);
}

function total(sampleInterval: number) {
	return [{ count: 9, sum: { visits: 4 }, avg: { sampleInterval } }];
}

function getAnalytics(query = "") {
	return request(app).get(`${PATH}${query}`).set("Cookie", cookie);
}

// The variables of the GraphQL query sent to Cloudflare.
function sentVariables() {
	const body = cloudflare.mock.calls[0]?.[1]?.body;
	return JSON.parse(String(body)).variables;
}

describe("GET /editor/analytics", () => {
	it("answers 401 logged out, without asking Cloudflare", async () => {
		await request(app).get(PATH).expect(401);
		expect(cloudflare).not.toHaveBeenCalled();
	});

	it("sends the counts, with a zero for each day without visitors", async () => {
		answer({
			totals: total(1),
			previousTotals: total(10),
			daily: [group("2026-03-01", 1, 2), group("2026-02-24", 3, 7)],
			pages: [group("/", 4, 6)],
			referrers: [group("", 3, 3), group("discord.com", 1, 1)],
			countries: [group("CA", 4, 9)],
			devices: [group("desktop", 4, 9)],
			browsers: [group("Chrome", 4, 9)],
			operatingSystems: [group("Windows", 4, 9)],
			pageFlows: [
				{ count: 3, dimensions: { from: "/", to: "/gallery" } },
				{ count: 2, dimensions: { from: "/", to: "/" } }
			]
		});

		const res = await getAnalytics("?days=7").expect(200);

		expect(res.body).toEqual({
			isEstimate: false,
			totals: { visits: 4, pageViews: 9 },
			previousTotals: { isEstimate: true, visits: 4, pageViews: 9 },
			daily: [
				{ date: "2026-02-24", visits: 3, pageViews: 7 },
				{ date: "2026-02-25", visits: 0, pageViews: 0 },
				{ date: "2026-02-26", visits: 0, pageViews: 0 },
				{ date: "2026-02-27", visits: 0, pageViews: 0 },
				{ date: "2026-02-28", visits: 0, pageViews: 0 },
				{ date: "2026-03-01", visits: 1, pageViews: 2 },
				{ date: "2026-03-02", visits: 0, pageViews: 0 }
			],
			pages: [{ name: "/", visits: 4, pageViews: 6 }],
			referrers: [
				{ name: "", visits: 3, pageViews: 3 },
				{ name: "discord.com", visits: 1, pageViews: 1 }
			],
			countries: [{ name: "CA", visits: 4, pageViews: 9 }],
			devices: [{ name: "desktop", visits: 4, pageViews: 9 }],
			browsers: [{ name: "Chrome", visits: 4, pageViews: 9 }],
			operatingSystems: [{ name: "Windows", visits: 4, pageViews: 9 }],
			pageFlows: [{ from: "/", to: "/gallery", pageViews: 3 }]
		});
		expect(res.headers["cache-control"]).toBe("no-store");
	});

	it("asks Cloudflare for the public site's visitors over those days", async () => {
		answer({});

		await getAnalytics("?days=7").expect(200);

		expect(cloudflare.mock.calls[0]?.[1]?.headers).toMatchObject({
			Authorization: `Bearer ${testConfig.CLOUDFLARE_ANALYTICS_TOKEN}`
		});
		expect(sentVariables().accountId).toBe(
			testConfig.CLOUDFLARE_ACCOUNT_ID
		);
		expect(sentVariables().pageLoads).toEqual({
			date_geq: "2026-02-24",
			date_leq: "2026-03-02",
			requestHost: ANALYTICS_HOST,
			requestPath_notlike: ANALYTICS_EXCLUDED_PATHS,
			bot: 0
		});
		expect(sentVariables().previous).toMatchObject({
			date_geq: "2026-02-17",
			date_leq: "2026-02-23",
			requestPath_notlike: ANALYTICS_EXCLUDED_PATHS
		});
		expect(sentVariables().internal).toMatchObject({
			date_geq: "2026-02-24",
			refererHost: ANALYTICS_HOST,
			refererPath_notlike: ANALYTICS_EXCLUDED_PATHS
		});
		expect(sentVariables().external.refererHost_neq).toBe(ANALYTICS_HOST);
		expect(sentVariables().top).toBe(ANALYTICS_BREAKDOWN_LIMIT);
	});

	it("covers 30 days by default, all zeros when nobody visited", async () => {
		answer({});

		const res = await getAnalytics().expect(200);

		expect(res.body.daily).toHaveLength(30);
		expect(res.body.totals).toEqual({ visits: 0, pageViews: 0 });
		expect(res.body.isEstimate).toBe(false);
		expect(res.body.previousTotals).toEqual({
			isEstimate: false,
			visits: 0,
			pageViews: 0
		});
	});

	it("says when Cloudflare sampled the counts", async () => {
		answer({ totals: total(10) });

		const res = await getAnalytics("?days=90").expect(200);

		expect(res.body.isEstimate).toBe(true);
	});

	it.each(["8", "-7", "abc", ""])("answers 400 for days=%s", async (days) => {
		await getAnalytics(`?days=${days}`).expect(400);
		expect(cloudflare).not.toHaveBeenCalled();
	});

	it.each([
		[
			"a network failure",
			() => Promise.reject(new TypeError("fetch failed")),
			/request failed/
		],
		[
			"GraphQL errors",
			() =>
				Response.json({
					data: null,
					errors: [{ message: "not authorized for that account" }]
				}),
			/not authorized for that account/
		],
		[
			"an error status",
			() => new Response("<html>", { status: 503 }),
			/answered 503/
		],
		[
			"an unexpected body",
			() => Response.json({ data: {}, errors: null }),
			/unexpected body/
		],
		[
			"a body that isn't JSON",
			() => new Response("<html>"),
			/unexpected body/
		]
	])(
		"answers a generic 424 for %s, and logs why without the token",
		async (_failure, response, reason) => {
			const consoleError = vi
				.spyOn(console, "error")
				.mockImplementation(() => undefined);
			cloudflare.mockImplementation(async () => response());

			const res = await getAnalytics().expect(424);

			expect(res.body).toEqual({
				error: "ERROR: Cloudflare failed to answer; try again later"
			});
			const logged = consoleError.mock.calls.flat().map(String).join(" ");
			expect(logged).toMatch(reason);
			expect(logged).not.toContain(testConfig.CLOUDFLARE_ANALYTICS_TOKEN);
		}
	);
});
