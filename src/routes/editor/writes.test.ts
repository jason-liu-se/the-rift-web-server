import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi
} from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import mongoose, { Types } from "mongoose";
import { MAX_DIMENSIONS } from "../../config/content-limits.ts";
import * as mongoManager from "../../managers/mongo-manager.ts";
import { app, testConfig } from "../../../test/app.ts";
import {
	clearDatabase,
	collection,
	startDatabase,
	stopDatabase
} from "../../../test/database.ts";
import { raceCreateWithDelete } from "../../../test/create-race.ts";
import { asEditor } from "../../../test/editor.ts";
import { EDITOR, sessionCookie } from "../../../test/session.ts";

beforeAll(startDatabase);
afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	await clearDatabase();
});
afterAll(stopDatabase);

const IMAGE = "https://i.ibb.co/abc/banner.png";
const PAST = new Date("2026-01-01T00:00:00.000Z");
const IN_A_DAY = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

let editor: Awaited<ReturnType<typeof asEditor>>;
beforeEach(async () => {
	editor = await asEditor();
});

const posts = () => collection("news", "posts");

function newPost(fields: object = {}) {
	return {
		createId: randomUUID(),
		title: "A *new* season",
		content: "Season 8 starts **now**.",
		imageUrl: IMAGE,
		...fields
	};
}

// A stored post, live since PAST unless fields say otherwise.
async function seedPost(fields: object = {}) {
	const _id = new Types.ObjectId();
	await posts().insertOne({
		_id,
		title: "Live",
		content: "Old text",
		date: PAST,
		...fields
	});
	return _id.toHexString();
}

describe("editor writes, refused", () => {
	const id = new Types.ObjectId().toHexString();

	it.each([
		["post", "/editor/news"],
		["patch", `/editor/news/${id}`],
		["delete", `/editor/news/${id}?startingRevision=0`],
		["post", "/editor/gallery/collections"],
		["patch", "/editor/gallery/collections/season5"],
		["delete", "/editor/downloads/collections/worlds?startingRevision=0"],
		["post", "/editor/maps/seasons"]
	] as const)(
		"answer %s %s with 401 when logged out",
		async (method, url) => {
			const res = await request(app)
				[method](url)
				.set("Origin", testConfig.FRONTEND_URL)
				.expect(401);

			expect(res.body).toEqual({ error: "ERROR: not logged in" });
		}
	);

	it.each([
		["post", "/editor/news"],
		["patch", `/editor/news/${id}`],
		["delete", `/editor/news/${id}?startingRevision=0`]
	] as const)(
		"answer %s %s with 403 without the website's Origin",
		async (method, url) => {
			await request(app)
				[method](url)
				.set("Cookie", await sessionCookie())
				.expect(403);
		}
	);

	it("lets browsers send PATCH and DELETE", async () => {
		const res = await request(app).options("/editor/news").expect(204);

		expect(res.headers["access-control-allow-methods"]).toBe(
			"GET,POST,PUT,PATCH,DELETE,OPTIONS"
		);
	});
});

describe("POST /editor/news", () => {
	it("creates a live post at revision 1, dated now", async () => {
		const before = await mongoManager.getContentVersion();
		const body = newPost();

		const res = await editor.post("/editor/news", body).expect(201);

		expect(res.body).toMatchObject({
			title: body.title,
			content: body.content,
			imageUrl: IMAGE,
			visible: true,
			revision: 1,
			status: "live",
			createdBy: EDITOR,
			lastUpdatedBy: EDITOR
		});
		expect(Date.now() - Date.parse(res.body.date)).toBeLessThan(5000);
		expect(res.body.createdAt).toBeDefined();
		expect(res.body).not.toHaveProperty("createId");
		const [stored] = await posts().find().toArray();
		expect(stored).toMatchObject({
			createId: body.createId,
			wasPublic: true
		});
		expect(await mongoManager.getContentVersion()).not.toBe(before);
	});

	it("returns the same post for a repeated createId", async () => {
		const body = newPost();
		const first = await editor.post("/editor/news", body).expect(201);

		const repeat = await editor
			.post("/editor/news", { ...body, title: "Changed" })
			.expect(200);

		expect(repeat.body).toEqual(first.body);
		expect(await posts().countDocuments()).toBe(1);
	});

	it("returns a repeat's post, and changes the version, without checking it again", async () => {
		const body = newPost();
		await editor.post("/editor/news", body).expect(201);
		const before = await mongoManager.getContentVersion();

		// A date in the past is refused now, but the post already exists.
		await editor
			.post("/editor/news", { ...body, date: "2020-01-01T00:00:00Z" })
			.expect(200);

		expect(await mongoManager.getContentVersion()).not.toBe(before);
	});

	it("schedules a post with a future date, or hides one", async () => {
		const date = IN_A_DAY().toISOString();

		const [scheduled, hidden] = await Promise.all([
			editor.post("/editor/news", newPost({ date })).expect(201),
			editor.post("/editor/news", newPost({ visible: false })).expect(201)
		]);

		expect(scheduled.body).toMatchObject({ date, status: "scheduled" });
		expect(hidden.body).toMatchObject({ visible: false, status: "hidden" });
		expect(await posts().countDocuments({ wasPublic: false })).toBe(2);
	});

	it.each([
		[
			"a past date",
			{ date: "2020-01-01T00:00:00.000Z" },
			/date: must be now/
		],
		["raw HTML", { content: "<script>x</script>" }, /content: raw HTML/],
		["no createId", { createId: undefined }, /createId/],
		["a bad image URL", { imageUrl: "https://x.example/a.png" }, /imageUrl/]
	])("refuses %s with 400", async (_name, fields, message) => {
		const res = await editor
			.post("/editor/news", newPost(fields))
			.expect(400);

		expect(res.body.error).toMatch(message);
		expect(await posts().countDocuments()).toBe(0);
	});
});

describe("PATCH /editor/news/:id", () => {
	it("updates the fields sent, from the current revision", async () => {
		const id = await seedPost({ revision: 2, imageUrl: IMAGE });
		const before = await mongoManager.getContentVersion();

		const res = await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 2,
				title: "New title",
				imageUrl: null
			})
			.expect(200);

		expect(res.body).toMatchObject({
			id,
			title: "New title",
			content: "Old text",
			date: PAST.toISOString(),
			revision: 3,
			lastUpdatedBy: EDITOR
		});
		expect(res.body).not.toHaveProperty("imageUrl");
		expect(res.body.editedAt).toBeDefined();
		expect(await mongoManager.getContentVersion()).not.toBe(before);
	});

	it("replaces the last editor, avatar and all", async () => {
		const id = await seedPost({ revision: 1, lastUpdatedBy: EDITOR });
		const noAvatar = { id: "456", username: "other" };

		const res = await (
			await asEditor(noAvatar)
		)
			.patch(`/editor/news/${id}`, { startingRevision: 1, title: "New" })
			.expect(200);

		expect(res.body.lastUpdatedBy).toEqual(noAvatar);
		const [stored] = await posts().find().toArray();
		expect(stored?.["lastUpdatedBy"]).toEqual(noAvatar);
	});

	it("counts a missing revision as 0", async () => {
		const id = await seedPost();

		const res = await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 0,
				content: "New"
			})
			.expect(200);

		expect(res.body.revision).toBe(1);
	});

	it("doesn't set editedAt on a post that's never been public", async () => {
		const id = await seedPost({ visible: false, revision: 1 });

		const res = await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 1,
				content: "New"
			})
			.expect(200);

		expect(res.body).not.toHaveProperty("editedAt");
	});

	it("keeps a live post's original date, and refuses another past one", async () => {
		const id = await seedPost({ revision: 1 });

		await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 1,
				date: PAST.toISOString()
			})
			.expect(200);
		const res = await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 2,
				date: "2025-06-01T00:00:00.000Z"
			})
			.expect(400);

		expect(res.body.error).toMatch(/date: must be now/);
	});

	it("moves a live post's date into the future, scheduling it", async () => {
		const id = await seedPost({ revision: 1 });
		const date = IN_A_DAY().toISOString();

		const res = await editor
			.patch(`/editor/news/${id}`, { startingRevision: 1, date })
			.expect(200);

		expect(res.body).toMatchObject({ date, status: "scheduled" });
		expect(await posts().findOne()).toMatchObject({ date: new Date(date) });
	});

	it.each([
		["title", "title: is required"],
		["content", "content: is required"],
		["imageUrl", "imageUrl: must start with an allowed image host"]
	])("refuses an empty %s with 400", async (field, problem) => {
		const id = await seedPost({ revision: 1 });

		const res = await editor
			.patch(`/editor/news/${id}`, { startingRevision: 1, [field]: "" })
			.expect(400);

		expect(res.body).toEqual({
			error: `ERROR: invalid request parameters (${problem})`
		});
		expect(await posts().findOne()).toMatchObject({ revision: 1 });
	});

	it("hides a live post, and shows a hidden one, by visible", async () => {
		const [liveId, hiddenId] = await Promise.all([
			seedPost({ revision: 1 }),
			seedPost({ revision: 1, visible: false })
		]);

		const [hidden, shown] = await Promise.all([
			editor
				.patch(`/editor/news/${liveId}`, {
					startingRevision: 1,
					visible: false
				})
				.expect(200),
			editor
				.patch(`/editor/news/${hiddenId}`, {
					startingRevision: 1,
					visible: true
				})
				.expect(200)
		]);

		expect(hidden.body).toMatchObject({ visible: false, status: "hidden" });
		expect(shown.body).toMatchObject({ visible: true, status: "live" });
	});

	it("marks a post wasPublic once shown, so later edits set editedAt even when hidden", async () => {
		const id = await seedPost({
			revision: 1,
			visible: false,
			wasPublic: false
		});

		await editor
			.patch(`/editor/news/${id}`, { startingRevision: 1, visible: true })
			.expect(200);
		expect(await posts().findOne()).toMatchObject({ wasPublic: true });
		await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 2,
				visible: false
			})
			.expect(200);
		const res = await editor
			.patch(`/editor/news/${id}`, {
				startingRevision: 3,
				content: "New"
			})
			.expect(200);

		expect(res.body.editedAt).toBeDefined();
		expect(await posts().findOne()).toMatchObject({ wasPublic: true });
	});

	it("answers 409 when the revision is ahead of the stored one", async () => {
		const id = await seedPost({ revision: 2 });

		const res = await editor
			.patch(`/editor/news/${id}`, { startingRevision: 3, title: "Mine" })
			.expect(409);

		expect(res.body.current).toMatchObject({ id, revision: 2 });
		expect(await posts().findOne()).toMatchObject({ title: "Live" });
	});

	it("answers 409 with the current post when the revision is stale", async () => {
		const id = await seedPost({ revision: 4, title: "Saved elsewhere" });

		const res = await editor
			.patch(`/editor/news/${id}`, { startingRevision: 3, title: "Mine" })
			.expect(409);

		expect(res.body).toEqual({
			error: `ERROR: news post '${id}' changed since you read it`,
			current: expect.objectContaining({
				id,
				title: "Saved elsewhere",
				revision: 4
			})
		});
		expect(await posts().findOne()).toMatchObject({
			title: "Saved elsewhere"
		});
	});

	it("answers 404 for a missing post", async () => {
		const id = new Types.ObjectId().toHexString();

		await editor
			.patch(`/editor/news/${id}`, { startingRevision: 0, title: "x" })
			.expect(404);
	});

	it("needs a startingRevision", async () => {
		const id = await seedPost();

		const res = await editor
			.patch(`/editor/news/${id}`, { title: "x" })
			.expect(400);

		expect(res.body.error).toMatch(/startingRevision/);
	});
});

describe("DELETE /editor/news/:id", () => {
	it("deletes the post at the current revision", async () => {
		const id = await seedPost({ revision: 2 });
		const before = await mongoManager.getContentVersion();

		await editor
			.delete(`/editor/news/${id}?startingRevision=2`)
			.expect(204);

		expect(await posts().countDocuments()).toBe(0);
		expect(await mongoManager.getContentVersion()).not.toBe(before);
	});

	it("answers 409 for a stale revision, deleting nothing", async () => {
		const id = await seedPost({ revision: 2 });
		const before = await mongoManager.getContentVersion();

		const res = await editor
			.delete(`/editor/news/${id}?startingRevision=1`)
			.expect(409);

		expect(res.body.current).toMatchObject({ id, revision: 2 });
		expect(await posts().countDocuments()).toBe(1);
		expect(await mongoManager.getContentVersion()).toBe(before);
	});

	it("answers 404 for a missing post", async () => {
		const id = new Types.ObjectId().toHexString();

		await editor
			.delete(`/editor/news/${id}?startingRevision=0`)
			.expect(404);
	});

	it.each(["", "?startingRevision=abc", "?startingRevision=-1"])(
		"answers 400 without a valid revision (%s)",
		async (query) => {
			const id = await seedPost();

			await editor.delete(`/editor/news/${id}${query}`).expect(400);
		}
	);
});

describe("gallery images", () => {
	beforeEach(async () => {
		await collection("gallery", "collections").insertOne({
			slug: "season5",
			title: "Season 5"
		});
	});

	it("creates an image with normalised tags", async () => {
		const res = await editor
			.post("/editor/gallery/images", {
				createId: randomUUID(),
				collection: "season5",
				caption: "Spawn",
				imageUrl: IMAGE,
				tags: ["Spawn", " build", "spawn"]
			})
			.expect(201);

		expect(res.body).toMatchObject({
			collection: "season5",
			tags: ["build", "spawn"],
			status: "live"
		});
	});

	it("refuses a collection that doesn't exist", async () => {
		const res = await editor
			.post("/editor/gallery/images", {
				createId: randomUUID(),
				collection: "missing",
				caption: "x",
				imageUrl: IMAGE
			})
			.expect(400);

		expect(res.body.error).toBe("ERROR: collection: no such collection");
	});

	it("answers 404 for a repeated create whose image was deleted meanwhile", async () => {
		const image = {
			createId: randomUUID(),
			collection: "season5",
			caption: "x",
			imageUrl: IMAGE
		};
		raceCreateWithDelete("gallery", "images", image);

		const res = await editor
			.post("/editor/gallery/images", image)
			.expect(404);

		expect(res.body).toEqual({
			error: `ERROR: gallery image '${image.createId}' not found`
		});
		expect(await collection("gallery", "images").countDocuments()).toBe(0);
	});

	it("makes the image again for a create repeated after it was deleted", async () => {
		// Rare (a retry landing after another editor's delete), so the editor
		// just deletes it again; lastUpdatedBy shows who made it.
		const image = {
			createId: randomUUID(),
			collection: "season5",
			caption: "x",
			imageUrl: IMAGE
		};
		const first = await editor
			.post("/editor/gallery/images", image)
			.expect(201);
		await editor
			.delete(
				`/editor/gallery/images/${first.body.id}?startingRevision=1`
			)
			.expect(204);

		const repeat = await editor
			.post("/editor/gallery/images", image)
			.expect(201);

		expect(repeat.body).toMatchObject({ caption: "x", revision: 1 });
		expect(repeat.body.id).not.toBe(first.body.id);
		expect(await collection("gallery", "images").countDocuments()).toBe(1);
	});

	it("moves an image to another existing collection", async () => {
		await collection("gallery", "collections").insertOne({
			slug: "season6",
			title: "Season 6"
		});
		const { insertedId } = await collection("gallery", "images").insertOne({
			collection: "season5",
			caption: "c",
			imageUrl: IMAGE
		});

		const res = await editor
			.patch(`/editor/gallery/images/${insertedId.toHexString()}`, {
				startingRevision: 0,
				collection: "season6"
			})
			.expect(200);

		expect(res.body.collection).toBe("season6");
	});

	it("doesn't create an image whose collection is deleted meanwhile", async () => {
		raceWriteWithCollectionDelete(mongoose.Model, "insertMany", "season5");

		const res = await editor
			.post("/editor/gallery/images", {
				createId: randomUUID(),
				collection: "season5",
				caption: "x",
				imageUrl: IMAGE
			})
			.expect(400);

		expect(res.body.error).toBe("ERROR: collection: no such collection");
		expect(await collection("gallery", "images").countDocuments()).toBe(0);
	});

	it("deletes an image moved to a collection deleted meanwhile", async () => {
		await collection("gallery", "collections").insertOne({
			slug: "season6",
			title: "Season 6"
		});
		const { insertedId } = await collection("gallery", "images").insertOne({
			collection: "season5",
			caption: "c",
			imageUrl: IMAGE
		});
		const before = await mongoManager.getContentVersion();
		raceWriteWithCollectionDelete(
			mongoose.Connection.prototype,
			"bulkWrite",
			"season6"
		);

		await editor
			.patch(`/editor/gallery/images/${insertedId.toHexString()}`, {
				startingRevision: 0,
				collection: "season6"
			})
			.expect(404);

		expect(await collection("gallery", "images").countDocuments()).toBe(0);
		expect(await mongoManager.getContentVersion()).not.toBe(before);
	});
});

// Deletes the gallery collection `slug` just before the next call to `method`
// writes, after the route has checked the collection exists.
function raceWriteWithCollectionDelete(
	target: object,
	method: string,
	slug: string
): void {
	const original = (target as Record<string, (...a: unknown[]) => unknown>)[
		method
	];
	vi.spyOn(
		target as Record<string, () => unknown>,
		method
	).mockImplementationOnce(async function (
		this: unknown,
		...args: unknown[]
	) {
		await collection("gallery", "collections").deleteOne({ slug });
		return original?.apply(this, args);
	} as never);
}

describe("map seasons", () => {
	function newSeason(season: number) {
		return {
			createId: randomUUID(),
			season,
			imageUrl: IMAGE,
			dimensions: [
				{
					name: "overworld",
					imageUrl: IMAGE,
					worldId: `s${season}_overworld`,
					perspective: ":0:0:0:1500:0:0:0:0:"
				}
			]
		};
	}

	it("creates a season with its dimensions", async () => {
		const res = await editor
			.post("/editor/maps/seasons", newSeason(8))
			.expect(201);

		expect(res.body).toMatchObject({
			season: 8,
			dimensions: [{ name: "overworld", worldId: "s8_overworld" }]
		});
	});

	it("creates a season without dimensions", async () => {
		// JSON leaves out the undefined dimensions.
		const res = await editor
			.post("/editor/maps/seasons", {
				...newSeason(8),
				dimensions: undefined
			})
			.expect(201);

		expect(res.body).toMatchObject({ season: 8, dimensions: [] });
	});

	it("updates a season stored without dimensions", async () => {
		const { insertedId } = await collection("maps", "seasons").insertOne({
			season: 7
		});

		const res = await editor
			.patch(`/editor/maps/seasons/${insertedId.toHexString()}`, {
				startingRevision: 0,
				imageUrl: IMAGE
			})
			.expect(200);

		expect(res.body).toMatchObject({ season: 7, imageUrl: IMAGE });
		expect(res.body).not.toHaveProperty("dimensions");
	});

	it("creates a season without an image, and removes one with null", async () => {
		// JSON leaves out the undefined imageUrl.
		const created = await editor
			.post("/editor/maps/seasons", {
				...newSeason(8),
				imageUrl: undefined
			})
			.expect(201);
		expect(created.body).not.toHaveProperty("imageUrl");

		await editor
			.patch(`/editor/maps/seasons/${created.body.id}`, {
				startingRevision: 1,
				imageUrl: IMAGE
			})
			.expect(200);
		const removed = await editor
			.patch(`/editor/maps/seasons/${created.body.id}`, {
				startingRevision: 2,
				imageUrl: null
			})
			.expect(200);

		expect(removed.body).not.toHaveProperty("imageUrl");
		const [stored] = await collection("maps", "seasons").find().toArray();
		expect(stored).not.toHaveProperty("imageUrl");
	});

	it("answers 409 for a season that already exists", async () => {
		await editor.post("/editor/maps/seasons", newSeason(8)).expect(201);

		const res = await editor
			.post("/editor/maps/seasons", newSeason(8))
			.expect(409);

		expect(res.body).toEqual({
			error: "ERROR: a map season with that season already exists"
		});
	});

	it("answers 404, not 409, for a repeated create whose season was deleted meanwhile", async () => {
		const season = newSeason(8);
		raceCreateWithDelete("maps", "seasons", season);

		await editor.post("/editor/maps/seasons", season).expect(404);
	});

	it("answers 409 for a taken season in a create that raced a delete", async () => {
		await editor.post("/editor/maps/seasons", newSeason(8)).expect(201);
		const season = newSeason(8);
		raceCreateWithDelete("maps", "seasons", { createId: season.createId });

		await editor.post("/editor/maps/seasons", season).expect(409);
	});

	it("answers 409 for an update to a taken season", async () => {
		await editor.post("/editor/maps/seasons", newSeason(8)).expect(201);
		const nine = await editor
			.post("/editor/maps/seasons", newSeason(9))
			.expect(201);

		await editor
			.patch(`/editor/maps/seasons/${nine.body.id}`, {
				startingRevision: 1,
				season: 8
			})
			.expect(409);
	});
});

describe("download item dimensions", () => {
	const dimensions = [
		{ name: "Nether", imageUrl: IMAGE },
		{ name: "Overworld", imageUrl: IMAGE }
	];

	async function newItem(fields: object) {
		await collection("downloads", "collections").insertOne({
			slug: "worlds"
		});
		return {
			createId: randomUUID(),
			collection: "worlds",
			title: "World",
			desc: "",
			downloadUrl: "https://example.com/world.zip",
			imageUrl: IMAGE,
			...fields
		};
	}

	it("creates them, keeps them when absent, and removes them with []", async () => {
		const created = await editor
			.post("/editor/downloads/items", await newItem({ dimensions }))
			.expect(201);
		const url = `/editor/downloads/items/${created.body.id}`;

		const kept = await editor
			.patch(url, { startingRevision: 1, title: "Kept" })
			.expect(200);
		const publicRead = await editor.get("/downloads/worlds").expect(200);
		const removed = await editor
			.patch(url, { startingRevision: 2, dimensions: [] })
			.expect(200);

		expect(created.body.dimensions).toEqual(dimensions);
		expect(kept.body.dimensions).toEqual(dimensions);
		expect(publicRead.body[0].dimensions).toEqual(dimensions);
		expect(removed.body.dimensions).toEqual([]);
	});

	it("refuses an image outside the allowlist, in a create and an update", async () => {
		const refused = [
			{ name: "Nether", imageUrl: "https://example.com/n.png" }
		];
		const fields = await newItem({ dimensions });
		const created = await editor
			.post("/editor/downloads/items", fields)
			.expect(201);

		const responses = await Promise.all([
			editor
				.post("/editor/downloads/items", {
					...fields,
					createId: randomUUID(),
					dimensions: refused
				})
				.expect(400),
			editor
				.patch(`/editor/downloads/items/${created.body.id}`, {
					startingRevision: 1,
					dimensions: refused
				})
				.expect(400)
		]);

		for (const { body } of responses) {
			expect(body.error).toContain(
				"dimensions.0.imageUrl: must start with an allowed image host"
			);
		}
		expect(
			await collection("downloads", "items").find().toArray()
		).toMatchObject([{ dimensions }]);
	});
});

describe("blank text", () => {
	it.each([
		[
			"gallery/images",
			{ collection: "art", caption: "", imageUrl: IMAGE },
			{ caption: "" }
		],
		[
			"downloads/items",
			{
				collection: "art",
				title: "Pack",
				desc: "",
				downloadUrl: "https://example.com/pack.zip",
				imageUrl: IMAGE
			},
			{ desc: "" }
		],
		[
			"maps/seasons",
			{
				season: 1,
				imageUrl: IMAGE,
				dimensions: [
					{
						name: "overworld",
						imageUrl: IMAGE,
						worldId: "s1_overworld",
						perspective: ""
					}
				]
			},
			{ dimensions: [expect.objectContaining({ perspective: "" })] }
		]
	])(
		"creates %s with a field that may be blank left blank",
		async (path, fields, blank) => {
			await Promise.all([
				collection("gallery", "collections").insertOne({ slug: "art" }),
				collection("downloads", "collections").insertOne({
					slug: "art"
				})
			]);

			const res = await editor
				.post(`/editor/${path}`, { createId: randomUUID(), ...fields })
				.expect(201);

			expect(res.body).toMatchObject(blank);
		}
	);
});

describe("collections", () => {
	const collections = () => collection("downloads", "collections");

	it("creates a collection at revision 1", async () => {
		const res = await editor
			.post("/editor/downloads/collections", {
				createId: randomUUID(),
				slug: "worlds",
				title: "Worlds"
			})
			.expect(201);

		expect(res.body).toMatchObject({
			slug: "worlds",
			title: "Worlds",
			visible: true,
			revision: 1,
			itemCount: 0,
			createdBy: EDITOR
		});
	});

	const galleries = () => collection("gallery", "collections");

	it("creates a gallery with its dimensions, in order and repeatable", async () => {
		const dimensions = [
			{ name: "Nether", imageUrl: IMAGE },
			{ name: "Overworld", imageUrl: IMAGE },
			{ name: "Nether", imageUrl: IMAGE }
		];

		const res = await editor
			.post("/editor/gallery/collections", {
				createId: randomUUID(),
				slug: "worlds",
				title: "Worlds",
				dimensions
			})
			.expect(201);

		expect(res.body.dimensions).toEqual(dimensions);
		expect(await galleries().findOne({ slug: "worlds" })).toMatchObject({
			dimensions
		});
	});

	it("replaces a gallery's dimensions, keeping them when absent", async () => {
		await galleries().insertOne({
			slug: "worlds",
			title: "W",
			dimensions: [{ name: "Nether", imageUrl: IMAGE }]
		});

		await editor
			.patch("/editor/gallery/collections/worlds", {
				startingRevision: 0,
				title: "Worlds"
			})
			.expect(200);
		const res = await editor
			.patch("/editor/gallery/collections/worlds", {
				startingRevision: 1,
				dimensions: [{ name: "End", imageUrl: IMAGE }]
			})
			.expect(200);

		expect(res.body).toMatchObject({
			title: "Worlds",
			dimensions: [{ name: "End", imageUrl: IMAGE }],
			revision: 2
		});
	});

	it.each([
		[
			"an image outside the allowlist",
			[{ name: "Nether", imageUrl: "https://example.com/n.png" }],
			"dimensions.0.imageUrl: must start with an allowed image host"
		],
		[
			"a blank name",
			[{ name: " ", imageUrl: IMAGE }],
			"dimensions.0.name: is required"
		],
		[
			"too many dimensions",
			Array.from({ length: MAX_DIMENSIONS + 1 }, () => ({
				name: "Nether",
				imageUrl: IMAGE
			})),
			`dimensions: at most ${MAX_DIMENSIONS} dimensions`
		]
	])(
		"refuses a gallery's dimensions with %s",
		async (_, dimensions, error) => {
			await galleries().insertOne({ slug: "worlds", title: "W" });

			const [created, updated] = await Promise.all([
				editor
					.post("/editor/gallery/collections", {
						createId: randomUUID(),
						slug: "new",
						title: "New",
						dimensions
					})
					.expect(400),
				editor
					.patch("/editor/gallery/collections/worlds", {
						startingRevision: 0,
						dimensions
					})
					.expect(400)
			]);

			expect(created.body.error).toContain(error);
			expect(updated.body.error).toContain(error);
			expect(await galleries().countDocuments()).toBe(1);
		}
	);

	it("ignores dimensions sent for a download collection, and never sends or deletes stored ones", async () => {
		const stored = [{ name: "Nether", imageUrl: IMAGE }];
		await collections().insertOne({
			slug: "worlds",
			title: "W",
			dimensions: stored
		});

		const created = await editor
			.post("/editor/downloads/collections", {
				createId: randomUUID(),
				slug: "new",
				title: "New",
				dimensions: [{ name: "End", imageUrl: "not checked" }]
			})
			.expect(201);
		const updated = await editor
			.patch("/editor/downloads/collections/worlds", {
				startingRevision: 0,
				title: "Worlds",
				dimensions: []
			})
			.expect(200);
		const listed = await editor
			.get("/editor/downloads/collections")
			.expect(200);

		for (const body of [created.body, updated.body, ...listed.body]) {
			expect(body).not.toHaveProperty("dimensions");
		}
		expect(await collections().findOne({ slug: "new" })).not.toHaveProperty(
			"dimensions"
		);
		expect(await collections().findOne({ slug: "worlds" })).toMatchObject({
			title: "Worlds",
			dimensions: stored
		});
	});

	it("answers 409 for a taken slug", async () => {
		await collections().insertOne({ slug: "worlds", title: "W" });

		const res = await editor
			.post("/editor/downloads/collections", {
				createId: randomUUID(),
				slug: "worlds",
				title: "Other"
			})
			.expect(409);

		expect(res.body.error).toMatch(/slug already exists/);
	});

	it.each([
		["without a createId", {}],
		["with a createId that isn't a UUID", { createId: "abc" }]
	])("refuses a collection %s", async (_, extra) => {
		const res = await editor
			.post("/editor/downloads/collections", {
				slug: "worlds",
				title: "Worlds",
				...extra
			})
			.expect(400);

		expect(res.body.error).toContain("createId");
		expect(await collections().countDocuments()).toBe(0);
	});

	it("returns the collection a repeated createId made, unchanged", async () => {
		const createId = randomUUID();
		const body = { slug: "worlds", title: "Worlds", createId };

		const first = await editor
			.post("/editor/downloads/collections", body)
			.expect(201);
		const repeat = await editor
			.post("/editor/downloads/collections", { ...body, title: "Other" })
			.expect(200);

		expect(repeat.body).toEqual(first.body);
		expect(await collections().countDocuments()).toBe(1);
	});

	it("answers 404 for a repeated createId whose collection was deleted meanwhile", async () => {
		const body = {
			slug: "worlds",
			title: "Worlds",
			createId: randomUUID()
		};
		raceCreateWithDelete("downloads", "collections", body, "create");

		const res = await editor
			.post("/editor/downloads/collections", body)
			.expect(404);

		expect(res.body).toEqual({
			error: "ERROR: downloads collection 'worlds' not found"
		});
		expect(await collections().countDocuments()).toBe(0);
	});

	it("makes the collection again for a create repeated after it was deleted", async () => {
		const body = {
			slug: "worlds",
			title: "Worlds",
			createId: randomUUID()
		};
		await editor.post("/editor/downloads/collections", body).expect(201);
		await editor
			.delete("/editor/downloads/collections/worlds?startingRevision=1")
			.expect(204);

		await editor.post("/editor/downloads/collections", body).expect(201);

		expect(await collections().countDocuments()).toBe(1);
	});

	it("renames and hides a collection, keeping its slug", async () => {
		await collections().insertOne({ slug: "worlds", title: "W" });

		const res = await editor
			.patch("/editor/downloads/collections/worlds", {
				startingRevision: 0,
				title: "Worlds",
				visible: false,
				slug: "ignored"
			})
			.expect(200);

		expect(res.body).toMatchObject({
			slug: "worlds",
			title: "Worlds",
			visible: false,
			revision: 1
		});
	});

	it("deletes a collection with every item in it", async () => {
		await Promise.all([
			collections().insertOne({
				slug: "worlds",
				title: "W",
				revision: 2
			}),
			collection("downloads", "items").insertMany([
				{ collection: "worlds", title: "a" },
				{ collection: "worlds", title: "b" },
				{ collection: "other", title: "c" }
			])
		]);

		await editor
			.delete("/editor/downloads/collections/worlds?startingRevision=2")
			.expect(204);

		expect(await collections().countDocuments()).toBe(0);
		expect(
			await collection("downloads", "items")
				.find({}, { projection: { _id: 0, title: 1 } })
				.toArray()
		).toEqual([{ title: "c" }]);
	});

	it("deletes nothing for a stale revision", async () => {
		await Promise.all([
			collections().insertOne({
				slug: "worlds",
				title: "W",
				revision: 2
			}),
			collection("downloads", "items").insertOne({ collection: "worlds" })
		]);

		const res = await editor
			.delete("/editor/downloads/collections/worlds?startingRevision=1")
			.expect(409);

		expect(res.body.current).toMatchObject({
			slug: "worlds",
			revision: 2,
			itemCount: 1
		});
		expect(await collection("downloads", "items").countDocuments()).toBe(1);
	});

	it("refuses a save that races the delete, then deletes", async () => {
		await Promise.all([
			collections().insertOne({
				slug: "worlds",
				title: "W",
				revision: 2
			}),
			collection("downloads", "items").insertOne({ collection: "worlds" })
		]);
		let raceStatus: number | undefined;
		const deleteMany = mongoose.Model.deleteMany;
		vi.spyOn(mongoose.Model, "deleteMany").mockImplementationOnce(
			async function (this: unknown, ...args: unknown[]) {
				raceStatus = (
					await editor.patch("/editor/downloads/collections/worlds", {
						startingRevision: 2,
						title: "Renamed"
					})
				).status;
				return (deleteMany as (...a: unknown[]) => unknown).apply(
					this,
					args
				);
			} as never
		);

		await editor
			.delete("/editor/downloads/collections/worlds?startingRevision=2")
			.expect(204);

		expect(raceStatus).toBe(409);
		expect(await collections().countDocuments()).toBe(0);
		expect(await collection("downloads", "items").countDocuments()).toBe(0);
	});

	it("deletes an item created while the collection is deleted", async () => {
		await collections().insertOne({ slug: "worlds", title: "W" });
		const deleteOne = mongoose.Model.deleteOne;
		vi.spyOn(mongoose.Model, "deleteOne").mockImplementationOnce(
			async function (this: unknown, ...args: unknown[]) {
				await collection("downloads", "items").insertOne({
					collection: "worlds"
				});
				return (deleteOne as (...a: unknown[]) => unknown).apply(
					this,
					args
				);
			} as never
		);

		await editor
			.delete("/editor/downloads/collections/worlds?startingRevision=0")
			.expect(204);

		expect(await collection("downloads", "items").countDocuments()).toBe(0);
	});

	it("answers 404 for a missing collection", async () => {
		await editor
			.patch("/editor/gallery/collections/missing", {
				startingRevision: 0
			})
			.expect(404);
	});
});
