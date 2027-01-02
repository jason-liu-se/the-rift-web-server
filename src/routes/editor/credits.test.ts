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
const CREDITS = {
	builders: ["Alex_Builds", "notch"],
	photographer: "steve99"
};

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

// As sent: builders are always a list.
function expectNoCredits(body: object) {
	expect(body).toHaveProperty("builders", []);
	expect(body).not.toHaveProperty("photographer");
}

function expectNoneStored(document: object = {}) {
	expect(document).not.toHaveProperty("builders");
	expect(document).not.toHaveProperty("photographer");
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
		["empty", { builders: [], photographer: null }]
	])("are none when a create's are %s", async (name, extra) => {
		const image = await create(extra);

		for (const read of [image, ...(await readEverywhere(image.id))]) {
			expectNoCredits(read);
		}
		const [document] = await stored().find().toArray();
		expect(document?.["builders"]).toEqual(
			name === "empty" ? [] : undefined
		);
		expect(document).not.toHaveProperty("photographer");
	});

	it("are none for images stored before them", async () => {
		const _id = new Types.ObjectId();
		await stored().insertOne({ _id, ...FIELDS });

		for (const read of await readEverywhere(_id.toHexString())) {
			expectNoCredits(read);
		}
		const [document] = await stored().find().toArray();
		expectNoneStored(document);
	});

	it("are changed, kept when not sent, and removed", async () => {
		const { id } = await create(CREDITS);
		const before = await mongoManager.getContentVersion();

		const changed = await editor
			.patch(`${ITEMS}/${id}`, {
				startingRevision: 1,
				builders: ["Sam"]
			})
			.expect(200);
		expect(changed.body).toMatchObject({ ...CREDITS, builders: ["Sam"] });
		expect(await mongoManager.getContentVersion()).not.toBe(before);

		const kept = await editor
			.patch(`${ITEMS}/${id}`, { startingRevision: 2, caption: "New" })
			.expect(200);
		expect(kept.body).toMatchObject({ ...CREDITS, builders: ["Sam"] });

		const removed = await editor
			.patch(`${ITEMS}/${id}`, {
				startingRevision: 3,
				builders: [],
				photographer: null
			})
			.expect(200);
		expectNoCredits(removed.body);
		const [document] = await stored().find().toArray();
		expect(document?.["builders"]).toEqual([]);
		expect(document).not.toHaveProperty("photographer");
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
		const image = await create({
			builders: [builder],
			photographer: builder
		});

		expect(image.builders).toEqual([expected]);
		expect(image.photographer).toBe(expected);
	});

	it("keep the builders' order, dropping repeats ignoring case", async () => {
		const image = await create({
			builders: ["Zed", " alex ", "ZED", "Alex", "bo"]
		});

		expect(image.builders).toEqual(["Zed", "alex", "bo"]);
	});

	const names = (count: number) =>
		Array.from({ length: count }, (_, index) => `builder${index}`);

	it("take at most 10 builders, counted before repeats go", async () => {
		await create({ builders: names(10) });

		for (const builders of [names(11), Array<string>(11).fill("Sam")]) {
			const res = await editor
				.post(ITEMS, newImage({ builders }))
				.expect(400);
			expect(res.body.error).toContain("builders: at most 10 builders");
		}
	});

	it.each([
		["null", null, "builders:"],
		["a string", "Sam", "builders:"],
		["a bad entry", ["Sam", "sam", "<b>"], "builders.2:"],
		["an empty entry", [""], "builders.0:"]
	])("refuse builders as %s", async (_name, builders, path) => {
		const res = await editor
			.post(ITEMS, newImage({ builders }))
			.expect(400);

		expect(res.body.error).toContain(path);
	});

	describe.each([
		["builders", "builders.0", (name: unknown) => [name]],
		["photographer", "photographer", (name: unknown) => name]
	])("a malformed name in %s", (field, path, toValue) => {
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
		])("is refused with 400 for %s", async (_name, name) => {
			const { id } = await create();
			const value = toValue(name);

			const created = await editor
				.post(ITEMS, newImage({ [field]: value }))
				.expect(400);
			const updated = await editor
				.patch(`${ITEMS}/${id}`, {
					startingRevision: 1,
					[field]: value
				})
				.expect(400);

			expect(created.body.error).toContain(`${path}:`);
			expect(updated.body.error).toContain(`${path}:`);
			expect(await stored().countDocuments()).toBe(1);
		});
	});

	it.each([
		["asc", ["b", "a", "c"]],
		["desc", ["c", "a", "b"]]
	])("sort the editor list ignoring case (%s)", async (order, expected) => {
		for (const [caption, builders] of [
			["a", ["bob"]],
			["b", ["Alice"]],
			["c", ["Carol"]]
		] as const) {
			await create({ caption, builders });
		}

		const res = await editor
			.get(`${ITEMS}?sort=builders&order=${order}`)
			.expect(200);

		expect(
			res.body.items.map((item: { caption: string }) => item.caption)
		).toEqual(expected);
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
				fields: { ...FIELDS, builders: ["Sam", "@Sam"] }
			})
			.expect(201);

		const res = await editor
			.post(`/editor/drafts/${id}/publish`, {})
			.expect(400);

		expect(res.body.error).toContain("builders.1:");
		expect(await stored().countDocuments()).toBe(0);
	});

	it("can be cleared in an edit draft, read singly and in the list", async () => {
		const image = await create(CREDITS);
		const id = randomUUID();
		const cleared = { builders: [], photographer: null };

		await editor
			.put(`/editor/drafts/${id}`, {
				type: "gallery",
				fields: { ...FIELDS, ...cleared },
				target: { id: image.id, startingRevision: 1 }
			})
			.expect(201);
		const read = await editor.get(`/editor/drafts/${id}`).expect(200);
		const list = await editor.get("/editor/drafts").expect(200);

		expect(read.body.fields).toMatchObject(cleared);
		expect(list.body[0].fields).toMatchObject(cleared);
	});

	it.each([
		["changes", { builders: ["Sam"] }, {}, ["Sam"]],
		["keeps", {}, {}, CREDITS.builders],
		["removes", { builders: [] }, {}, []],
		["copies", { builders: ["Sam"] }, { asNew: true }, ["Sam"]]
	])(
		"%s the image's builders when an edit draft is published",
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

			expect(published.body.builders).toEqual(expected);
		}
	);
});
