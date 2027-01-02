import { describe, expect, it } from "vitest";
import { changesColour } from "./colours.ts";

const PHOTO = { source: "photo", hex: "#111111" } as const;
const CHOSEN = { source: "editor", hex: "#111111" } as const;
const NO_COLOUR = { source: "editor" } as const;

describe("changesColour", () => {
	it.each([
		["a colour not sent", CHOSEN, undefined, false],
		["a first sample", undefined, PHOTO, false],
		["a removed sample", PHOTO, null, false],
		["the same sample", PHOTO, { ...PHOTO }, false],
		["a new image's sample", PHOTO, { ...PHOTO, hex: "#222222" }, true],
		["an editor choosing the sampled colour", PHOTO, CHOSEN, true],
		["an editor choosing none", CHOSEN, NO_COLOUR, true],
		["a choice made automatic again", CHOSEN, null, true]
	])("%s", (_name, stored, sent, expected) => {
		expect(changesColour(stored, sent)).toBe(expected);
	});
});
