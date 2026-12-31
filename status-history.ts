// Erasable TypeScript, importing only types: the public status repo copies this file next
// to record.mjs and Node runs it as is. Holds only ids, timestamps, states and
// latency numbers, never free text; readers validate with status-history-parse.ts.

import type { HistoryIncident, HistorySummary } from "./status-history-types";

export type * from "./status-history-types";

export type HistoryState = "up" | "degraded" | "down";
export type DayState = HistoryState | "none";

/** Which part of an app's own health answer failed: two booleans, never its text. */
export interface HealthParts {
	db: boolean;
	auth: boolean;
}

export interface HistoryCheck {
	checkedAt: string;
	services: {
		id: string;
		state: HistoryState;
		latencyMs?: number;
		parts?: HealthParts;
	}[];
}

export interface HistoryDay {
	version: 1;
	day: string;
	checks: HistoryCheck[];
}

export type DayCounts = Record<HistoryState, number>;

export const HISTORY_DAYS = 90;
export const HISTORY_DIR = "history";
export const HISTORY_SUMMARY_PATH = "history-summary.json";
export const MAX_INCIDENTS = 500;
/** Identical checks in a row that make a state real: one failure is a blip. */
const MIN_RUN = 2;

const DAY_MS = 86_400_000;

/** Midnight UTC of `YYYY-MM-DD`, in ms. */
export const dayStartMs = (day: string): number => {
	const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
	return Date.UTC(y, m - 1, d);
};

export const historyDayFile = (day: string): string =>
	`${HISTORY_DIR}/${day}.json`;

/** The UTC day of an ISO timestamp. */
export const dayOf = (checkedAt: string): string => checkedAt.slice(0, 10);

/** Sign-in is a component with no health URL: it is read from these apps' answers. */
export const SIGN_IN_ID = "signin";
const SIGN_IN_SOURCES: readonly string[] = ["pos", "vendor"];

/** The real sign-in probe went live (release cc61b5d188); before, auth meant reachability. */
const SIGN_IN_SINCE_MS = Date.parse("2026-12-31T20:40:00Z");

/** Adds a sign-in row, down if either app said so. None if neither said, or before the probe. */
export function withSignIn(check: HistoryCheck): HistoryCheck {
	const answers = check.services.flatMap((s) =>
		SIGN_IN_SOURCES.includes(s.id) && s.parts ? [s.parts.auth] : [],
	);
	if (
		answers.length === 0 ||
		Date.parse(check.checkedAt) < SIGN_IN_SINCE_MS
	) {
		return check;
	}
	const state = answers.every(Boolean) ? "up" : "down";
	return {
		...check,
		services: [...check.services, { id: SIGN_IN_ID, state }],
	};
}

const byCheckedAt = (a: HistoryCheck, b: HistoryCheck) =>
	Date.parse(a.checkedAt) - Date.parse(b.checkedAt);

/** Adds a check, time-ordered and de-duplicated by checkedAt (existing wins). */
export function appendCheck(
	day: HistoryDay | undefined,
	check: HistoryCheck,
): HistoryDay {
	const key = dayOf(check.checkedAt);
	if (day && day.day !== key) {
		throw new Error(`${check.checkedAt} is not in ${day.day}`);
	}
	const existing = day?.checks ?? [];
	const checks = existing.some((c) => c.checkedAt === check.checkedAt)
		? [...existing]
		: [...existing, check].sort(byCheckedAt);
	return { version: 1, day: key, checks };
}

export function rollupDay(
	checks: readonly HistoryCheck[],
	id: string,
): DayCounts {
	const counts: DayCounts = { up: 0, degraded: 0, down: 0 };
	for (const check of checks) {
		const row = check.services.find((s) => s.id === id);
		if (row) {
			counts[row.state] += 1;
		}
	}
	return counts;
}

/**
 * A day's colour from its own checks, by the incident rule (confirmedStates):
 * one failure is a blip beside up checks, but a day with no up check is not.
 */
export function dayState(
	checks: readonly HistoryCheck[],
	id: string,
): DayState {
	const rows = rowsFor(checks, id);
	if (rows.length === 0) {
		return "none";
	}
	const states = rows.some((r) => r.state === "up")
		? confirmedStates(rows)
		: rows.map((r) => r.state);
	if (states.includes("down")) {
		return "down";
	}
	return states.includes("degraded") ? "degraded" : "up";
}

/** Percent of checks up or degraded, floored to 2 decimals (never 100 with downtime). */
export function uptimePct(counts: readonly DayCounts[]): number | null {
	const sum = (f: (c: DayCounts) => number) =>
		counts.reduce((n, c) => n + f(c), 0);
	const available = sum((c) => c.up + c.degraded);
	const total = sum((c) => c.up + c.degraded + c.down);
	return total === 0 ? null : Math.floor((available * 10_000) / total) / 100;
}

/** The middle response time of the timed checks, null when there are none. */
export function medianLatency(
	checks: readonly HistoryCheck[],
	id: string,
): number | null {
	const sorted = checks
		.flatMap((c) => c.services.find((s) => s.id === id)?.latencyMs ?? [])
		.sort((a, b) => a - b);
	return sorted[Math.floor((sorted.length - 1) / 2)] ?? null;
}

type Row = { at: string; state: HistoryState };

/** One service's checks as rows, oldest first. */
function rowsFor(checks: readonly HistoryCheck[], id: string): Row[] {
	return [...checks].sort(byCheckedAt).flatMap((c) => {
		const row = c.services.find((s) => s.id === id);
		return row ? [{ at: c.checkedAt, state: row.state }] : [];
	});
}

/** Each row's state once confirmed: it changes only after MIN_RUN in a row. */
function confirmedStates(rows: readonly Row[]): HistoryState[] {
	const out: HistoryState[] = [];
	let confirmed: HistoryState = "up";
	for (let i = 0; i < rows.length; ) {
		let j = i;
		while (rows[j]?.state === rows[i]?.state) {
			j += 1;
		}
		confirmed =
			j - i >= MIN_RUN ? (rows[i]?.state ?? confirmed) : confirmed;
		for (let k = i; k < j; k++) {
			out.push(confirmed);
		}
		i = j;
	}
	return out;
}

function incidentsFor(id: string, rows: readonly Row[]): HistoryIncident[] {
	const confirmed = confirmedStates(rows);
	const found: HistoryIncident[] = [];
	let open: HistoryIncident | undefined;
	rows.forEach((row, k) => {
		const state = confirmed[k];
		if (state === "up" || state === undefined) {
			if (open) {
				open.endedAt = row.at;
				found.push(open);
				open = undefined;
			}
		} else if (open) {
			open.state = state === "down" ? "down" : open.state;
		} else {
			open = {
				service: id,
				state,
				startedAt: row.at,
				endedAt: null,
				durationMs: 0,
			};
		}
	});
	if (open) {
		found.push(open);
	}
	const lastAt = rows[rows.length - 1]?.at ?? "";
	for (const inc of found) {
		inc.durationMs =
			Date.parse(inc.endedAt ?? lastAt) - Date.parse(inc.startedAt);
	}
	return found;
}

/**
 * Incidents from state transitions only. A service is bad once it has the same
 * non-up state for MIN_RUN checks in a row, and up again after MIN_RUN up
 * checks, so flapping makes no incident. An incident runs from its first bad
 * check to the first check of the confirmed recovery, and takes the worst
 * state seen. Missing checks are not outages. Newest first.
 */
export function deriveIncidents(
	checks: readonly HistoryCheck[],
	ids: readonly string[],
): HistoryIncident[] {
	return ids
		.flatMap((id) => incidentsFor(id, rowsFor(checks, id)))
		.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * The 90-day window ending on the UTC day of `now`: a state per service per day,
 * the uptime over the window, the incidents that touched it and the last day's
 * checks in full. Sign-in is added when `ids` holds an app it is read from.
 */
export function buildSummary(
	days: readonly HistoryDay[],
	ids: readonly string[],
	now: Date,
): HistorySummary {
	const endMs = dayStartMs(dayOf(now.toISOString()));
	const keys = Array.from({ length: HISTORY_DAYS }, (_, i) =>
		dayOf(new Date(endMs + (i + 1 - HISTORY_DAYS) * DAY_MS).toISOString()),
	);
	const byDay = new Map(
		days.map((d) => [d.day, { ...d, checks: d.checks.map(withSignIn) }]),
	);
	const components = ids.some((id) => SIGN_IN_SOURCES.includes(id))
		? [...ids, SIGN_IN_ID]
		: ids;
	const inWindow = keys.flatMap((k) => byDay.get(k)?.checks ?? []);
	return {
		version: 1,
		generatedAt: now.toISOString(),
		startDay: keys[0] ?? "",
		services: components.map((id) => {
			const counts = keys.map((k) =>
				rollupDay(byDay.get(k)?.checks ?? [], id),
			);
			return {
				id,
				uptimePct: uptimePct(counts),
				days: keys.map((k) => dayState(byDay.get(k)?.checks ?? [], id)),
				counts: counts.map((c) => [c.up, c.degraded, c.down]),
				latencyMs: keys.map((k) =>
					medianLatency(byDay.get(k)?.checks ?? [], id),
				),
			};
		}),
		incidents: deriveIncidents(inWindow, components).slice(
			0,
			MAX_INCIDENTS,
		),
		recent: inWindow
			.filter((c) => now.getTime() - Date.parse(c.checkedAt) <= DAY_MS)
			.map((c) => ({
				checkedAt: c.checkedAt,
				services: c.services.filter((s) => components.includes(s.id)),
			})),
	};
}
