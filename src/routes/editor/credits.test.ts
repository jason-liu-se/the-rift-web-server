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

const ITEMS = "/editor/gallery/images";
const FIELDS = {
	collection: "art",
	caption: "Caption",
	imageUrl: "https://i.ibb.co/abc/banner.png"
};
const CREDITS = { builder: "Alex_Builds", photographer: "steve99" };

const stored = () => collection("gallery", "images");
const newImage = (extra: object = {}) => ({
	createId: randomUUID(),
	...FIELDS,
	...extra
});

let editor: Awaited<ReturnType<typeof asEditor>>;
beforeEach(async () => {
	editor = await asEditor();
	await collection("gallery", "collections").insertOne({
		slug: "art",
		title: "Art"
	});
});

const create = async (extra: object = {}) =>
	(await editor.post(ITEMS, newImage(extra)).expect(201)).body;

async function readEverywhere(id: string) {
	const one = await editor.get(`${ITEMS}/${id}`).expect(200);
	const list = await editor.get(ITEMS).expect(200);
	const open = await request(app).get("/gallery/art").expect(200);
	const single = await request(app)
		.get(`/gallery/art/images/${id}`)
		.expect(200);
	return [one.body, list.body.items[0], open.body.items[0], single.body];
}

function expectNoCredits(body: object) {
	expect(body).not.toHaveProperty("builder");
	expect(body).not.toHaveProperty("photographer");
}

describe("gallery image credits", () => {
	it("are stored by a create and sent by every read", async () => {
		const image = await create(CREDITS);

		for (const read of [image, ...(await readEverywhere(image.id))]) {
			expect(read).toMatchObject(CREDITS);
		}
	});

	it.each([
		["absent", {}],
		["null", { builder: null, photographer: null }]
	])("are left out when a create's are %s", async (_name, extra) => {
		const image = await create(extra);

		for (const read of [image, ...(await readEverywhere(image.id))]) {
			expectNoCredits(read);
		}
		const [document] = await stored().find().toArray();
		expectNoCredits(document ?? {});
	});

	it("are left out for images stored before them", async () => {
		const _id = new Types.ObjectId();
		await stored().insertOne({ _id, ...FIELDS });

		for (const read of await readEverywhere(_id.toHexString())) {
			expectNoCredits(read);
		}
	});

	it("are changed, kept when not sent, and removed by null", async () => {
		const { id } = await create(CREDITS);
		const before = await mongoManager.getContentVersion();

		const changed = await editor
			.patch(`${ITEMS}/${id}`, { startingRevision: 1, builder: "Sam" })
			.expect(200);
		expect(changed.body).toMatchObject({ ...CREDITS, builder: "Sam" });
		expect(await mongoManager.getContentVersion()).not.toBe(before);

		const kept = await editor
			.patch(`${ITEMS}/${id}`, { startingRevision: 2, caption: "New" })
			.expect(200);
		expect(kept.body).toMatchObject({ ...CREDITS, builder: "Sam" });

		const removed = await editor
			.patch(`${ITEMS}/${id}`, {
				startingRevision: 3,
				builder: null,
				photographer: null
			})
			.expect(200);
		expectNoCredits(removed.body);
		const [document] = await stored().find().toArray();
		expectNoCredits(document ?? {});
	});

	it.each([
		["a usual name", "Notch", "Notch"],
		["spaces around it", "  Notch ", "Notch"],
		["one character", "x", "x"],
		["an old name with a space", "Daniel B", "Daniel B"],
		["an old name with a period", "Cool.J", "Cool.J"],
		["an old name with a hyphen", "y-93", "y-93"],
		["the longest", "a".repeat(25), "a".repeat(25)]
	])("accept %s", async (_name, builder, expected) => {
		const image = await create({ builder });

		expect(image.builder).toBe(expected);
	});

	describe.each(["builder", "photographer"])("a malformed %s", (field) => {
		it.each([
			["an empty string", ""],
			["only spaces", "   "],
			["too long", "a".repeat(26)],
			["markup", "<b>"],
			["an @", "@Notch"],
			["two names", "Alex, Sam"],
			["a non-ASCII letter", "Zoë"],
			["a line break", "Ste\nve"],
			["not a string", 5]
		])("is refused with 400 for %s", async (_name, value) => {
			const { id } = await create();

			const created = await editor
				.post(ITEMS, newImage({ [field]: value }))
				.expect(400);
			const updated = await editor
				.patch(`${ITEMS}/${id}`, {
					startingRevision: 1,
					[field]: value
				})
				.expect(400);

			expect(created.body.error).toContain(`${field}:`);
			expect(updated.body.error).toContain(`${field}:`);
			expect(await stored().countDocuments()).toBe(1);
		});
	});

	it("are stored per image by a bulk create", async () => {
		const res = await editor
			.post(`${ITEMS}/bulk`, {
				items: [
					newImage(CREDITS),
					newImage(),
					newImage({ photographer: "no/slash" })
				]
			})
			.expect(200);

		const [credited, plain, bad] = res.body.results;
		expect(credited.item).toMatchObject(CREDITS);
		expectNoCredits(plain.item);
		expect(bad).toMatchObject({ outcome: "invalid" });
		expect(bad.reason).toContain("photographer:");
	});

	it("are kept by a draft and published with its new image", async () => {
		const id = randomUUID();
		const saved = await editor
			.put(`/editor/drafts/${id}`, {
				type: "gallery",
				fields: { ...FIELDS, ...CREDITS }
			})
			.expect(201);
		const read = await editor.get(`/editor/drafts/${id}`).expect(200);
		const list = await editor.get("/editor/drafts").expect(200);

		for (const draft of [saved.body, read.body, list.body[0]]) {
			expect(draft.fields).toMatchObject(CREDITS);
		}

		const published = await editor
			.post(`/editor/drafts/${id}/publish`, {})
			.expect(200);
		expect(published.body).toMatchObject(CREDITS);
	});

	it("are checked when a draft is published, not saved", async () => {
		const id = randomUUID();
		await editor
			.put(`/editor/drafts/${id}`, {
				type: "gallery",
				fields: { ...FIELDS, builder: "" }
			})
			.expect(201);

		const res = await editor
			.post(`/editor/drafts/${id}/publish`, {})
			.expect(400);

		expect(res.body.error).toContain("builder:");
		expect(await stored().countDocuments()).toBe(0);
	});

	it.each([
		["changes", { builder: "Sam" }, {}, "Sam"],
		["keeps", {}, {}, CREDITS.builder],
		["removes", { builder: null }, {}, undefined],
		["copies", { builder: "Sam" }, { asNew: true }, "Sam"]
	])(
		"%s the image's builder when an edit draft is published",
		async (_name, credit, options, expected) => {
			const image = await create(CREDITS);
			const id = randomUUID();
			await editor
				.put(`/editor/drafts/${id}`, {
					type: "gallery",
					fields: { ...FIELDS, ...credit },
					target: { id: image.id, startingRevision: 1 }
				})
				.expect(201);

			const published = await editor
				.post(`/editor/drafts/${id}/publish`, options)
				.expect(200);

			expect(published.body.builder).toBe(expected);
		}
	);
});
