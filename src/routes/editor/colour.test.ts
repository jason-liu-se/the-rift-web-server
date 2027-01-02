import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it
} from "vitest";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import * as mongoManager from "../../managers/mongo-manager.ts";
import { app } from "../../../test/app.ts";
import {
	clearDatabase,
	collection,
	startDatabase,
	stopDatabase
} from "../../../test/database.ts";
import { asEditor } from "../../../test/editor.ts";

beforeAll(startDatabase);
afterEach(clearDatabase);
afterAll(stopDatabase);

const IMAGE = "https://i.ibb.co/abc/banner.png";
const PHOTO = { hex: "#1a2b3c", source: "photo" };
const CHOSEN = { hex: "#ffcc00", source: "editor" };
const NO_COLOUR = { source: "editor" };
const OTHER_IMAGE = "https://i.ibb.co/abc/other.png";
const DIMENSION = { name: "Nether", imageUrl: IMAGE };
const MAP_DIMENSION = { ...DIMENSION, worldId: "nether", perspective: "" };
const DOWNLOAD = {
	collection: "art",
	title: "World",
	desc: "",
	downloadUrl: "https://example.com/world.zip"
};

// Seasons are unique.
let nextSeason = 1;

let editor: Awaited<ReturnType<typeof asEditor>>;
beforeEach(async () => {
	editor = await asEditor();
	for (const database of ["gallery", "downloads"]) {
		await collection(database, "collections").insertOne({
			slug: "art",
			title: "Art"
		});
	}
});

const TYPES = [
	{
		type: "news",
		items: "/editor/news",
		publicList: "/news",
		stored: () => collection("news", "posts"),
		fields: { title: "Title", content: "Body", imageUrl: IMAGE },
		seed: { title: "Title", content: "Body", date: new Date("2026-01-01") }
	},
	{
		type: "gallery",
		items: "/editor/gallery/images",
		publicList: "/gallery/art",
		stored: () => collection("gallery", "images"),
		fields: { collection: "art", caption: "Caption", imageUrl: IMAGE },
		seed: { collection: "art", caption: "Caption", imageUrl: IMAGE }
	},
	{
		type: "downloads",
		items: "/editor/downloads/items",
		publicList: "/downloads/art",
		stored: () => collection("downloads", "items"),
		fields: DOWNLOAD,
		seed: DOWNLOAD
	},
	{
		type: "maps",
		items: "/editor/maps/seasons",
		publicList: "/maps/seasons",
		stored: () => collection("maps", "seasons"),
		fields: { imageUrl: IMAGE },
		seed: { season: 0, imageUrl: IMAGE }
	}
] as const;

describe.each(TYPES)(
	"$type colour",
	({ type, items, publicList, stored, fields, seed }) => {
		const newFields = () => ({
			...fields,
			...(type === "maps" && { season: nextSeason++ })
		});
		const newItem = (extra: object = {}) => ({
			createId: randomUUID(),
			...newFields(),
			...extra
		});

		// A download's only images are its dimensions'.
		const withImage = (imageUrl: string) =>
			type === "downloads"
				? { dimensions: [{ ...DIMENSION, imageUrl }] }
				: { imageUrl };

		const create = async (extra: object = {}) =>
			(await editor.post(items, newItem(extra)).expect(201)).body;

		async function readEverywhere(id: string) {
			const one = await editor.get(`${items}/${id}`).expect(200);
			const list = await editor.get(items).expect(200);
			const open = await request(app).get(publicList).expect(200);
			return [
				one.body,
				list.body.items[0],
				(open.body.items ?? open.body)[0]
			];
		}

		it("is stored by a create and sent by every read", async () => {
			const item = await create({ colour: PHOTO });

			expect(item.colour).toEqual(PHOTO);
			for (const read of await readEverywhere(item.id)) {
				expect(read.colour).toEqual(PHOTO);
			}
		});

		it.each([
			["absent", {}],
			["null", { colour: null }]
		])("is left out when a create's is %s", async (_name, extra) => {
			const item = await create(extra);

			for (const read of [item, ...(await readEverywhere(item.id))]) {
				expect(read).not.toHaveProperty("colour");
			}
			const [document] = await stored().find().toArray();
			expect(document).not.toHaveProperty("colour");
		});

		it("is left out for items stored before colours", async () => {
			const _id = new Types.ObjectId();
			await stored().insertOne({ _id, ...seed });

			for (const read of await readEverywhere(_id.toHexString())) {
				expect(read.id).toBe(_id.toHexString());
				expect(read).not.toHaveProperty("colour");
			}
		});

		it("is changed, kept without one, and removed by null", async () => {
			const { id } = await create({ colour: PHOTO });
			const before = await mongoManager.getContentVersion();

			const changed = await editor
				.patch(`${items}/${id}`, {
					startingRevision: 1,
					colour: CHOSEN
				})
				.expect(200);
			expect(changed.body.colour).toEqual(CHOSEN);
			expect(await mongoManager.getContentVersion()).not.toBe(before);

			const kept = await editor
				.patch(`${items}/${id}`, {
					startingRevision: 2,
					...withImage(OTHER_IMAGE)
				})
				.expect(200);
			expect(kept.body.colour).toEqual(CHOSEN);

			const removed = await editor
				.patch(`${items}/${id}`, {
					startingRevision: 3,
					colour: null
				})
				.expect(200);
			expect(removed.body).not.toHaveProperty("colour");
			const [document] = await stored().find().toArray();
			expect(document).not.toHaveProperty("colour");
		});

		it.each([
			["a short hex", { hex: "#abc", source: "photo" }, "colour.hex"],
			["no #", { hex: "1a2b3c", source: "photo" }, "colour.hex"],
			["uppercase", { hex: "#1A2B3C", source: "photo" }, "colour.hex"],
			["a bad digit", { hex: "#1a2b3g", source: "photo" }, "colour.hex"],
			[
				"an unknown source",
				{ hex: "#1a2b3c", source: "x" },
				"colour.source"
			],
			["a sample with no hex", { source: "photo" }, "colour.hex"],
			["no source", { hex: "#1a2b3c" }, "colour.source"],
			["a string", "#1a2b3c", "colour"]
		])("refuses %s with 400", async (_name, colour, path) => {
			const { id } = await create();

			const created = await editor
				.post(items, newItem({ colour }))
				.expect(400);
			const updated = await editor
				.patch(`${items}/${id}`, { startingRevision: 1, colour })
				.expect(400);
			const drafted = await editor
				.put(`/editor/drafts/${randomUUID()}`, {
					type,
					fields: { colour }
				})
				.expect(400);

			expect(created.body.error).toContain(`${path}:`);
			expect(updated.body.error).toContain(`${path}:`);
			expect(drafted.body.error).toContain(`fields.${path}:`);
			expect(await stored().countDocuments()).toBe(1);
		});

		it("can be an editor's choice of no colour", async () => {
			const item = await create({ colour: NO_COLOUR });

			for (const read of [item, ...(await readEverywhere(item.id))]) {
				expect(read.colour).toEqual(NO_COLOUR);
			}
		});

		it.each([
			["a new image", OTHER_IMAGE, {}, undefined],
			["the same image", IMAGE, {}, PHOTO],
			[
				"a new image with its colour",
				OTHER_IMAGE,
				{ colour: { ...PHOTO, hex: "#abcdef" } },
				{ ...PHOTO, hex: "#abcdef" }
			]
		])(
			"follows %s when sampled",
			async (_name, imageUrl, changes, expected) => {
				const { id } = await create({
					...withImage(IMAGE),
					colour: PHOTO
				});

				const res = await editor
					.patch(`${items}/${id}`, {
						startingRevision: 1,
						...withImage(imageUrl),
						...changes
					})
					.expect(200);

				expect(res.body.colour).toEqual(expected);
			}
		);

		it("drops a key it doesn't have", async () => {
			await create({ colour: { ...PHOTO, extra: true } });

			const [document] = await stored().find().toArray();
			expect(document?.["colour"]).toEqual(PHOTO);
		});

		it("is kept by a draft and published with its new item", async () => {
			const id = randomUUID();
			const saved = await editor
				.put(`/editor/drafts/${id}`, {
					type,
					fields: { ...newFields(), colour: PHOTO }
				})
				.expect(201);
			const read = await editor.get(`/editor/drafts/${id}`).expect(200);
			const list = await editor.get("/editor/drafts").expect(200);

			for (const draft of [saved.body, read.body, list.body[0]]) {
				expect(draft.fields.colour).toEqual(PHOTO);
			}

			const published = await editor
				.post(`/editor/drafts/${id}/publish`, {})
				.expect(200);
			expect(published.body.colour).toEqual(PHOTO);
		});

		it.each([
			["changes", { colour: CHOSEN }, {}, CHOSEN],
			["keeps", {}, {}, PHOTO],
			["removes", { colour: null }, {}, undefined],
			["copies", { colour: CHOSEN }, { asNew: true }, CHOSEN]
		])(
			"%s the item's colour when an edit draft is published",
			async (_name, colour, options, expected) => {
				const item = await create({ colour: PHOTO });
				const id = randomUUID();
				await editor
					.put(`/editor/drafts/${id}`, {
						type,
						fields: { ...newFields(), ...colour },
						target: { id: item.id, startingRevision: 1 }
					})
					.expect(201);

				const published = await editor
					.post(`/editor/drafts/${id}/publish`, options)
					.expect(200);

				expect(published.body.colour).toEqual(expected);
			}
		);
	}
);

it("stores each image's colour from a bulk create", async () => {
	const image = { ...TYPES[1].fields };

	const res = await editor
		.post("/editor/gallery/images/bulk", {
			items: [
				{ ...image, createId: randomUUID(), colour: PHOTO },
				{ ...image, createId: randomUUID() },
				{ ...image, createId: randomUUID(), colour: { hex: "#000000" } }
			]
		})
		.expect(200);

	const [coloured, plain, bad] = res.body.results;
	expect(coloured.item.colour).toEqual(PHOTO);
	expect(plain.item).not.toHaveProperty("colour");
	expect(bad).toMatchObject({ outcome: "invalid" });
	expect(bad.reason).toContain("colour.source");
});

describe.each([
	["downloads", TYPES[2], DIMENSION],
	["maps", TYPES[3], MAP_DIMENSION]
] as const)("%s dimensions' colours", (_name, type, dimension) => {
	const create = async (extra: object) =>
		(
			await editor
				.post(type.items, {
					createId: randomUUID(),
					...type.seed,
					...extra
				})
				.expect(201)
		).body;

	it("are stored and sent", async () => {
		const dimensions = [
			{ ...dimension, colour: PHOTO },
			{ ...dimension, colour: NO_COLOUR },
			dimension
		];
		const item = await create({ dimensions });
		const open = await request(app).get(type.publicList).expect(200);

		expect(item.dimensions).toEqual(dimensions);
		expect(open.body[0].dimensions).toEqual(dimensions);
	});

	it.each([
		["sampled", PHOTO, undefined],
		["chosen", CHOSEN, CHOSEN]
	])(
		"changing the first image updates the item's %s colour",
		async (_source, colour, expected) => {
			const { id } = await create({ dimensions: [dimension], colour });

			const added = await editor
				.patch(`${type.items}/${id}`, {
					startingRevision: 1,
					dimensions: [
						dimension,
						{ ...dimension, imageUrl: OTHER_IMAGE }
					]
				})
				.expect(200);
			expect(added.body.colour).toEqual(colour);

			const changed = await editor
				.patch(`${type.items}/${id}`, {
					startingRevision: 2,
					dimensions: [{ ...dimension, imageUrl: OTHER_IMAGE }]
				})
				.expect(200);
			expect(changed.body.colour).toEqual(expected);
		}
	);
});

it("stores a gallery collection's dimensions' colours", async () => {
	const dimensions = [{ ...DIMENSION, colour: PHOTO }];

	const res = await editor
		.post("/editor/gallery/collections", {
			createId: randomUUID(),
			slug: "season5",
			title: "Season 5",
			dimensions
		})
		.expect(201);
	const open = await request(app).get("/gallery").expect(200);

	expect(res.body.dimensions).toEqual(dimensions);
	expect(open.body).toContainEqual(expect.objectContaining({ dimensions }));
});

it.each([
	["an editor's choice", CHOSEN, true],
	["an editor's choice of none", NO_COLOUR, true],
	["a first sample", PHOTO, false]
])(
	"only marks a live post edited when its colour changes: %s",
	async (_name, colour, isEdited) => {
		const _id = new Types.ObjectId();
		await collection("news", "posts").insertOne({ _id, ...TYPES[0].seed });

		const res = await editor
			.patch(`/editor/news/${_id.toHexString()}`, {
				startingRevision: 0,
				colour
			})
			.expect(200);

		expect(res.body.colour).toEqual(colour);
		expect("editedAt" in res.body).toBe(isEdited);
	}
);
