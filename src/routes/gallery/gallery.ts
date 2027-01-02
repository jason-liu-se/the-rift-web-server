import express from "express";
import { NotFoundError } from "../../errors/not-found-error.ts";
import { cacheByContentVersion } from "../../middleware/cache-control.ts";
import * as mongoManager from "../../managers/mongo-manager.ts";
import {
	collectionParams,
	galleryTagsQuery,
	idParams,
	paginationQuery
} from "../../api/query-schemas.ts";
import {
	countResponse,
	galleryCollections,
	galleryImage,
	galleryPage,
	galleryTags,
	parseResponse
} from "../../api/response-schemas.ts";

export const galleryRouter = express.Router();

// Parses the `:collection` path parameter and checks the collection is public.
// A hidden one is the same 404 as a missing one.
async function parsePublicCollection(params: unknown): Promise<string> {
	const { collection } = collectionParams.parse(params);

	if (!(await mongoManager.hasPublicGalleryCollection(collection))) {
		throw new NotFoundError(`gallery collection '${collection}'`);
	}
	return collection;
}

// Every visible gallery's slug and title, for listing the galleries.
galleryRouter.get("/", cacheByContentVersion, async (_req, res) => {
	res.json(
		parseResponse(
			galleryCollections,
			await mongoManager.getPublicGalleryCollections()
		)
	);
});

// A page of a gallery's public images, newest first, with the total for
// paginating; `tags` keeps only images with every tag.
galleryRouter.get("/:collection", cacheByContentVersion, async (req, res) => {
	const { startIndex, limit } = paginationQuery.parse(req.query);
	const { tags } = galleryTagsQuery.parse(req.query);
	const collection = await parsePublicCollection(req.params);

	const [items, total] = await Promise.all([
		mongoManager.getPublicGalleryImages(
			collection,
			tags,
			startIndex,
			limit
		),
		mongoManager.countPublicGalleryImages(collection, tags)
	]);
	res.json(parseResponse(galleryPage, { items, total }));
});

// Just the total, for callers that don't need any images.
galleryRouter.get(
	"/:collection/count",
	cacheByContentVersion,
	async (req, res) => {
		const { tags } = galleryTagsQuery.parse(req.query);
		const collection = await parsePublicCollection(req.params);

		res.json(
			parseResponse(countResponse, {
				total: await mongoManager.countPublicGalleryImages(
					collection,
					tags
				)
			})
		);
	}
);

// The tags on the gallery's public images, sorted, for its tag filter.
galleryRouter.get(
	"/:collection/tags",
	cacheByContentVersion,
	async (req, res) => {
		const collection = await parsePublicCollection(req.params);

		res.json(
			parseResponse(
				galleryTags,
				await mongoManager.getPublicGalleryTags(collection)
			)
		);
	}
);

// One public image, for a link to a photo outside the pages already loaded.
galleryRouter.get(
	"/:collection/images/:id",
	cacheByContentVersion,
	async (req, res) => {
		const { id } = idParams.parse(req.params);
		const collection = await parsePublicCollection(req.params);

		const image = await mongoManager.findPublicGalleryImage(collection, id);
		if (!image) {
			throw new NotFoundError(`gallery image '${id}'`);
		}
		res.json(parseResponse(galleryImage, image));
	}
);
