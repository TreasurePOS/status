// The parsers for stored history. Copied into the public status repo beside
// status-history.ts and run by Node as is, so its only import is types, which
// Node erases.
import type { HealthParts, HistoryCheck, HistoryDay } from "./status-history";

const STATES: readonly string[] = ["up", "degraded", "down"];
export const DAY_STATES: readonly string[] = [...STATES, "none"];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

export const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(v).every((k) => keys.includes(k));

export const isIso = (v: unknown): v is string =>
	typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v));

/** Shape of a stored id: removed services stay readable, never free text. */
const STORED_ID = /^[a-z0-9-]{1,40}$/;

const isParts = (v: unknown): v is HealthParts =>
	isRecord(v) &&
	onlyKeys(v, ["db", "auth"]) &&
	typeof v.db === "boolean" &&
	typeof v.auth === "boolean";

/** Strict with `ids` (new checks); without (stored history), any well-shaped id passes. */
export function parseHistoryCheck(
	raw: unknown,
	ids?: readonly string[],
): HistoryCheck | null {
	if (
		!isRecord(raw) ||
		!onlyKeys(raw, ["checkedAt", "services"]) ||
		!isIso(raw.checkedAt) ||
		!Array.isArray(raw.services)
	) {
		return null;
	}
	const seen = new Set<string>();
	for (const s of raw.services) {
		if (
			!isRecord(s) ||
			!onlyKeys(s, ["id", "state", "latencyMs", "parts"]) ||
			(s.parts !== undefined && !isParts(s.parts)) ||
			typeof s.id !== "string" ||
			!(ids ? ids.includes(s.id) : STORED_ID.test(s.id)) ||
			seen.has(s.id) ||
			typeof s.state !== "string" ||
			!STATES.includes(s.state) ||
			(s.latencyMs !== undefined &&
				!(
					Number.isInteger(s.latencyMs) &&
					(s.latencyMs as number) >= 0
				))
		) {
			return null;
		}
		seen.add(s.id);
	}
	return raw as unknown as HistoryCheck;
}

/** Stored day files keep checks for services since removed: they are ignored by rollups, not rejected. */
export function parseHistoryDay(raw: unknown): HistoryDay | null {
	if (
		!isRecord(raw) ||
		!onlyKeys(raw, ["version", "day", "checks"]) ||
		raw.version !== 1 ||
		typeof raw.day !== "string" ||
		!DAY.test(raw.day) ||
		!Array.isArray(raw.checks)
	) {
		return null;
	}
	for (const c of raw.checks) {
		const check = parseHistoryCheck(c);
		if (!check || !check.checkedAt.startsWith(raw.day)) {
			return null;
		}
	}
	return raw as unknown as HistoryDay;
}
