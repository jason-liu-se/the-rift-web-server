// A type's collections in the editor tools (/editor/gallery/collections,
// /editor/downloads/collections; every one needs a login): list, create,
// update (title, visibility, a gallery's dimensions), and delete with every
// item in it.
import express, { type Router } from "express";
import {
	editorOf,
	throwUnlessCollectionWritten,
	writtenCollection
} from "../../helpers/editor-actions.ts";
import * as collectionsManager from "../../managers/editor-collections.ts";
import type { CollectionTypeName } from "../../types/editor-content.ts";
import * as mongoManager from "../../managers/mongo-manager.ts";
import { revalidateEveryTime } from "../../middleware/cache-control.ts";
import { slugParams } from "../../api/query-schemas.ts";
import { COLLECTION_SCHEMAS } from "../../api/editor-requests.ts";
import { parseEditorCollections } from "../../api/response-schemas.ts";
import { startingRevisionQuery } from "../../api/write-schemas.ts";

export function editorCollectionsRouter(typeName: CollectionTypeName): Router {
	const router = express.Router();
	router.use(revalidateEveryTime);
	const schemas = COLLECTION_SCHEMAS[typeName];

	router.get("/", async (_req, res) => {
		res.json(
			parseEditorCollections(
				typeName,
				await collectionsManager.listCollections(typeName)
			)
		);
	});

	// 201 when it creates the collection, 200 for a repeated createId.
	router.post("/", async (req, res) => {
		const fields = schemas.create.parse(req.body);

		const result = await collectionsManager.createCollection(
			typeName,
			fields,
			editorOf(res)
		);
		const collection = writtenCollection(typeName, fields.slug, result);
		await mongoManager.updateContentVersion();
		res.status(
			result.outcome === "ok" && result.created === false ? 200 : 201
		).json(collection);
	});

	router.patch("/:slug", async (req, res) => {
		const { slug } = slugParams.parse(req.params);
		const { startingRevision, ...changes } = schemas.update.parse(req.body);

		const collection = writtenCollection(
			typeName,
			slug,
			await collectionsManager.updateCollection(
				typeName,
				slug,
				startingRevision,
				changes,
				editorOf(res)
			)
		);
		await mongoManager.updateContentVersion();
		res.json(collection);
	});

	router.delete("/:slug", async (req, res) => {
		const { slug } = slugParams.parse(req.params);
		const { startingRevision } = startingRevisionQuery.parse(req.query);

		throwUnlessCollectionWritten(
			typeName,
			slug,
			await collectionsManager.deleteCollection(
				typeName,
				slug,
				startingRevision
			)
		);
		await mongoManager.updateContentVersion();
		res.sendStatus(204);
	});

	return router;
}
