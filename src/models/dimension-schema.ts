import mongoose from "mongoose";
import { colourSchema } from "./colour-schema.ts";
import type { ItemColour } from "../contract/api-responses.ts";

/** A world of a gallery, download, or map season, with its image. */
export interface Dimension {
	readonly name: string;
	readonly imageUrl: string;
	readonly colour?: ItemColour;
}

// Shared with map dimensions, which add their own fields to these.
export const dimensionFields = {
	name: { type: String, required: true },
	imageUrl: { type: String, required: true },
	colour: { type: colourSchema }
} as const;

export const dimensionSchema = new mongoose.Schema<Dimension>(dimensionFields, {
	_id: false
});
