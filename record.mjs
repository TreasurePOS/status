// Runs in the public status repo's workflow after check.mjs: `node record.mjs <dir>`
// appends status.json to <dir>/history/<UTC day>.json and rewrites
// <dir>/history-summary.json (the last 90 days). Idempotent: a check already
// recorded changes nothing, so a retried run never duplicates or loses one.
// The logic is status-history.ts, the same file the page validates with.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	appendCheck,
	buildSummary,
	dayOf,
	HISTORY_DAYS,
	HISTORY_DIR,
	HISTORY_SUMMARY_PATH,
	historyDayFile,
} from "./status-history.ts";
import { parseHistoryCheck, parseHistoryDay } from "./status-history-parse.ts";

const DAY_MS = 86_400_000;
const dir = process.argv[2];
if (!dir) {
	throw new Error("usage: node record.mjs <history dir>");
}

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const ids = read("services.json").services.map((s) => s.id);

const { version, ...rest } = read("status.json");
const check = version === 1 ? parseHistoryCheck(rest, ids) : null;
if (!check) {
	throw new Error("status.json is not a valid report, nothing recorded");
}

mkdirSync(path.join(dir, HISTORY_DIR), { recursive: true });
const fileOf = (day) => path.join(dir, historyDayFile(day));
const load = (day) => {
	if (!existsSync(fileOf(day))) {
		return undefined;
	}
	const parsed = parseHistoryDay(read(fileOf(day)));
	if (!parsed) {
		// Never overwrite a file we cannot read: that would lose history.
		throw new Error(`${historyDayFile(day)} is not a valid day file`);
	}
	return parsed;
};

const today = appendCheck(load(dayOf(check.checkedAt)), check);
writeFileSync(fileOf(today.day), `${JSON.stringify(today)}\n`);

const now = new Date();
const days = [];
for (let i = 0; i < HISTORY_DAYS; i++) {
	const day = dayOf(new Date(now.getTime() - i * DAY_MS).toISOString());
	const loaded = day === today.day ? today : load(day);
	if (loaded) {
		days.push(loaded);
	}
}
writeFileSync(
	path.join(dir, HISTORY_SUMMARY_PATH),
	`${JSON.stringify(buildSummary(days, ids, now))}\n`,
);
