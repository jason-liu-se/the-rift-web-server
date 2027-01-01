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

let editor: Awaited<ReturnType<typeof asEditor>>;
beforeEach(async () => {
	editor = await asEditor();
	await collection("gallery", "collections").insertOne({
		slug: "art",
		title: "Art"
	});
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
	}
] as const;

describe.each(TYPES)(
	"$type colour",
	({ type, items, publicList, stored, fields, seed }) => {
		const newItem = (extra: object = {}) => ({
			createId: randomUUID(),
			...fields,
			...extra
		});

		const create = async (extra: object = {}) =>
			(await editor.post(items, newItem(extra)).expect(201)).body;

		async function readEverywhere(id: string) {
			const one = await editor.get(`${items}/${id}`).expect(200);
			const list = await editor.get(items).expect(200);
			const open = await request(app).get(publicList).expect(200);
			return [one.body, list.body.items[0], open.body.items[0]];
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
					imageUrl: "https://i.ibb.co/abc/other.png"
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
			["no hex", { source: "photo" }, "colour.hex"],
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
					fields: { ...fields, colour: PHOTO }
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
						fields: { ...fields, ...colour },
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

it("doesn't set editedAt when only a live post's colour changes", async () => {
	const _id = new Types.ObjectId();
	await collection("news", "posts").insertOne({ _id, ...TYPES[0].seed });

	const res = await editor
		.patch(`/editor/news/${_id.toHexString()}`, {
			startingRevision: 0,
			title: "Title",
			colour: PHOTO
		})
		.expect(200);

	expect(res.body.colour).toEqual(PHOTO);
	expect(res.body).not.toHaveProperty("editedAt");
});
