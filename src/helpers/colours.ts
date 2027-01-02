// The rules for an item's `colour` on updates, as pure functions of what's
// stored and what the editor sent. No colour, or a sampled one (`photo`), is
// automatic: it follows the item's images. An editor's choice never changes
// unless an editor changes it.
import type { ItemColour } from "../contract/api-responses.ts";
import type { FieldChanges, StoredItem } from "../types/editor-content.ts";

function firstDimensionImage(dimensions: unknown): unknown {
	const [first] = (dimensions ?? []) as { imageUrl?: unknown }[];
	return first?.imageUrl;
}

// Whether an update changes an image the colour may be sampled from: the
// item's own, or its first dimension's.
function changesImage(current: StoredItem, changes: FieldChanges): boolean {
	return (
		(changes["imageUrl"] !== undefined &&
			(changes["imageUrl"] ?? undefined) !==
				(current["imageUrl"] ?? undefined)) ||
		(changes["dimensions"] !== undefined &&
			firstDimensionImage(changes["dimensions"]) !==
				firstDimensionImage(current["dimensions"]))
	);
}

// Removes a sampled colour whose image an update replaces without sending a
// new one, so the website samples again instead of showing the old image's.
export function colourUpdateFields(
	current: StoredItem,
	changes: FieldChanges
): { colour?: null } {
	const stored = current["colour"] as ItemColour | undefined;
	return changes["colour"] === undefined &&
		stored?.source === "photo" &&
		changesImage(current, changes)
		? { colour: null }
		: {};
}

// Whether an update changes the colour. Sampling one that was missing doesn't,
// nor does removing a sample: it's automatic before and after.
export function changesColour(
	stored: ItemColour | null | undefined,
	sent: ItemColour | null | undefined
): boolean {
	if (sent === undefined) {
		return false;
	}
	if (!stored || !sent) {
		return (stored ?? sent)?.source === "editor";
	}
	return stored.source !== sent.source || stored.hex !== sent.hex;
}
