// Parses the editor's list queries, and create and update bodies into what's
// stored. Shared by single and bulk writes.
import * as z from "zod";
import type {
	CollectionTypeName,
	ContentTypeName,
	FieldChanges,
	StoredItem
} from "../types/editor-content.ts";
import { colourUpdateFields } from "../helpers/colours.ts";
import { newsCreateFields, newsUpdateFields } from "../helpers/news-dates.ts";
import {
	collectionCreateRequest,
	collectionUpdateRequest,
	createOptions,
	downloadItemFields,
	galleryCollectionCreateRequest,
	galleryCollectionUpdateRequest,
	galleryImageFields,
	mapSeasonFields,
	newsDateOption,
	newsPostFields,
	updateOptions
} from "./write-schemas.ts";

export const FIELD_SCHEMAS = {
	news: newsPostFields,
	gallery: galleryImageFields,
	downloads: downloadItemFields,
	maps: mapSeasonFields
} as const;

export const COLLECTION_SCHEMAS = {
	gallery: {
		create: galleryCollectionCreateRequest,
		update: galleryCollectionUpdateRequest
	},
	downloads: {
		create: collectionCreateRequest,
		update: collectionUpdateRequest
	}
} as const satisfies Record<CollectionTypeName, object>;

// What a create body stores, beyond createId and the audit fields.
export function parseCreate(
	typeName: ContentTypeName,
	body: unknown,
	now: Date
): { createId: string; fields: FieldChanges } {
	const fields = FIELD_SCHEMAS[typeName].full;
	if (typeName !== "news") {
		const { createId, ...parsed } = z
			.intersection(createOptions, fields)
			.parse(body);
		return { createId, fields: parsed };
	}
	const { createId, date, ...parsed } = z
		.intersection(z.intersection(createOptions, newsDateOption), fields)
		.parse(body);
	return {
		createId,
		fields: { ...parsed, ...newsCreateFields({ ...parsed, date }, now) }
	};
}

// What an update body changes, given the stored item.
export function parseUpdate(
	typeName: ContentTypeName,
	body: unknown,
	now: Date
): {
	startingRevision: number;
	fields: FieldChanges;
	changesFor: (current: StoredItem) => FieldChanges;
} {
	const fields = FIELD_SCHEMAS[typeName].patch;
	if (typeName !== "news") {
		const { startingRevision, ...parsed } = z
			.intersection(updateOptions, fields)
			.parse(body);
		return {
			startingRevision,
			fields: parsed,
			changesFor: (current) => ({
				...parsed,
				...colourUpdateFields(current, parsed)
			})
		};
	}
	const { startingRevision, date, ...parsed } = z
		.intersection(z.intersection(updateOptions, newsDateOption), fields)
		.parse(body);
	return {
		startingRevision,
		fields: parsed,
		changesFor: (current) => ({
			...parsed,
			...colourUpdateFields(current, parsed),
			...newsUpdateFields(current, { ...parsed, date }, now)
		})
	};
}
