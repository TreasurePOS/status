// Import-free, erasable TypeScript: the public status repo copies this file next
// to record.mjs and Node runs it as is. Holds only ids, timestamps, states and
// latency numbers, never free text; readers validate with the parsers below.

export type HistoryState = "up" | "degraded" | "down";
export type DayState = HistoryState | "none";

export interface HistoryCheck {
	checkedAt: string;
	services: { id: string; state: HistoryState; latencyMs?: number }[];
}

export interface HistoryDay {
	version: 1;
	day: string;
	checks: HistoryCheck[];
}

export interface HistoryIncident {
	service: string;
	state: "degraded" | "down";
	startedAt: string;
	/** null while open; the duration then runs to the service's last check. */
	endedAt: string | null;
	durationMs: number;
}

export interface HistorySummary {
	version: 1;
	generatedAt: string;
	startDay: string; // the UTC day of days[0]
	services: { id: string; uptimePct: number | null; days: DayState[] }[];
	/** Newest first. */
	incidents: HistoryIncident[];
}

export type DayCounts = Record<HistoryState, number>;

export const HISTORY_DAYS = 90;
export const HISTORY_DIR = "history";
export const HISTORY_SUMMARY_PATH = "history-summary.json";
export const MAX_INCIDENTS = 50;
/** Identical checks in a row that make a state real: one failure is a blip. */
const MIN_RUN = 2;

const DAY_MS = 86_400_000;
const STATES: readonly string[] = ["up", "degraded", "down"];
export const DAY_STATES: readonly string[] = [...STATES, "none"];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight UTC of `YYYY-MM-DD`, in ms. */
export const dayStartMs = (day: string): number => {
	const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
	return Date.UTC(y, m - 1, d);
};

export const historyDayFile = (day: string): string =>
	`${HISTORY_DIR}/${day}.json`;

/** The UTC day of an ISO timestamp. */
export const dayOf = (checkedAt: string): string => checkedAt.slice(0, 10);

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

export function dayState(counts: DayCounts): DayState {
	if (counts.up + counts.degraded + counts.down === 0) {
		return "none";
	}
	// One bad check is a blip beside up checks, but a day with no up check at all is not.
	const confirmed = (n: number) => n >= MIN_RUN || (n > 0 && counts.up === 0);
	if (confirmed(counts.down)) {
		return "down";
	}
	return confirmed(counts.degraded + counts.down) ? "degraded" : "up";
}

/** Percent of checks up or degraded, floored to 2 decimals (never 100 with downtime). */
export function uptimePct(counts: readonly DayCounts[]): number | null {
	const sum = (f: (c: DayCounts) => number) =>
		counts.reduce((n, c) => n + f(c), 0);
	const available = sum((c) => c.up + c.degraded);
	const total = sum((c) => c.up + c.degraded + c.down);
	return total === 0 ? null : Math.floor((available * 10_000) / total) / 100;
}

type Row = { at: string; state: HistoryState };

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
	const sorted = [...checks].sort(byCheckedAt);
	return ids
		.flatMap((id) =>
			incidentsFor(
				id,
				sorted.flatMap((c) => {
					const row = c.services.find((s) => s.id === id);
					return row ? [{ at: c.checkedAt, state: row.state }] : [];
				}),
			),
		)
		.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * The 90-day window ending on the UTC day of `now`: a state per service per day,
 * the uptime over the window and the incidents that touched it.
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
	const byDay = new Map(days.map((d) => [d.day, d]));
	const inWindow = keys.flatMap((k) => byDay.get(k)?.checks ?? []);
	return {
		version: 1,
		generatedAt: now.toISOString(),
		startDay: keys[0] ?? "",
		services: ids.map((id) => {
			const counts = keys.map((k) =>
				rollupDay(byDay.get(k)?.checks ?? [], id),
			);
			return {
				id,
				uptimePct: uptimePct(counts),
				days: counts.map(dayState),
			};
		}),
		incidents: deriveIncidents(inWindow, ids).slice(0, MAX_INCIDENTS),
	};
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

export const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(v).every((k) => keys.includes(k));

export const isIso = (v: unknown): v is string =>
	typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v));

/** Shape of a stored id: removed services stay readable, never free text. */
const STORED_ID = /^[a-z0-9-]{1,40}$/;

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
			!onlyKeys(s, ["id", "state", "latencyMs"]) ||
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
		if (!check || dayOf(check.checkedAt) !== raw.day) {
			return null;
		}
	}
	return raw as unknown as HistoryDay;
}
