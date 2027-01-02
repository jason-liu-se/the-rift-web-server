import mongoose from "mongoose";
import { type Audited, auditedFields } from "./audit-fields.ts";
import { blankableText } from "./text-field.ts";
import { colourSchema } from "./colour-schema.ts";
import type { ItemColour } from "../contract/api-responses.ts";
import {
	COLLECTIONS_COLLECTION,
	type GalleryCollection,
	ITEM_SCHEMA_OPTIONS,
	galleryCollectionSchema
} from "./content-collection-schema.ts";

// One document per image, whatever its gallery; galleries are listed in
// `collections`. Newest first is by `_id`, which holds the creation time.
export interface GalleryImage extends Audited {
	/** The gallery's slug (`collections`). */
	readonly collection: string;
	readonly caption: string;
	readonly imageUrl: string;
	/** Lowercase, trimmed, and unique; missing on images stored before tags. */
	readonly tags?: string[];
	readonly colour?: ItemColour;
	/** Minecraft usernames; `builders` is missing on images stored before it. */
	readonly builders?: string[];
	readonly photographer?: string;
}

const galleryImageSchema = new mongoose.Schema<GalleryImage>(
	{
		collection: { type: String, required: true },
		caption: blankableText<GalleryImage>("caption"),
		imageUrl: { type: String, required: true },
		tags: { type: [String], default: undefined },
		colour: { type: colourSchema },
		builders: { type: [String], default: undefined },
		photographer: { type: String },
		...auditedFields
	},
	ITEM_SCHEMA_OPTIONS
);
// A gallery's public images, newest first, filtered by tags or not (no tags
// is every image), and its tags.
galleryImageSchema.index({ collection: 1, visible: 1, tags: 1, _id: -1 });

export const galleryDb = mongoose.connection.useDb("gallery");

// Collection names are passed explicitly: these models are compiled on import,
// before `connect` turns off Mongoose's pluralizer.
export const galleryImageModel = galleryDb.model<GalleryImage>(
	"GalleryImage",
	galleryImageSchema,
	"images"
);

export const galleryCollectionModel = galleryDb.model<GalleryCollection>(
	"GalleryCollection",
	galleryCollectionSchema,
	COLLECTIONS_COLLECTION
);
