import mongoose from "mongoose";
import type { ItemColour } from "../contract/api-responses.ts";

export const COLOUR_SOURCES = [
	"photo",
	"editor"
] as const satisfies readonly ItemColour["source"][];

export const colourSchema = new mongoose.Schema<ItemColour>(
	{
		hex: { type: String, required: true },
		source: { type: String, enum: COLOUR_SOURCES, required: true }
	},
	{ _id: false, id: false }
);
