import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { REDIS_KEEP_ALIVE_INTERVAL_MS } from "../config/timeouts.ts";
import { connect, disconnect } from "./redis-manager.ts";

const redisClient = vi.hoisted(() => ({
	on: vi.fn(),
	connect: vi.fn(),
	close: vi.fn(),
	set: vi.fn()
}));

vi.mock("redis", () => ({ createClient: () => redisClient }));

beforeEach(async () => {
	vi.useFakeTimers();
	vi.spyOn(console, "log").mockImplementation(() => undefined);
	await connect("redis://localhost");
});

afterEach(async () => {
	await disconnect();
	vi.useRealTimers();
	vi.restoreAllMocks();
	redisClient.set.mockReset();
});

test("writes to Redis every interval while connected", async () => {
	await vi.advanceTimersByTimeAsync(REDIS_KEEP_ALIVE_INTERVAL_MS * 2);

	expect(redisClient.set).toHaveBeenCalledTimes(2);
});

test("logs a failed write and tries again next interval", async () => {
	const logError = vi
		.spyOn(console, "error")
		.mockImplementation(() => undefined);
	redisClient.set.mockRejectedValueOnce(new Error("connection lost"));

	await vi.advanceTimersByTimeAsync(REDIS_KEEP_ALIVE_INTERVAL_MS * 2);

	expect(logError).toHaveBeenCalledOnce();
	expect(redisClient.set).toHaveBeenCalledTimes(2);
});

test("stops writing once disconnected", async () => {
	await disconnect();

	await vi.advanceTimersByTimeAsync(REDIS_KEEP_ALIVE_INTERVAL_MS);

	expect(redisClient.set).not.toHaveBeenCalled();
});
