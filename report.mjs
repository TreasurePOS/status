// Runs in the public status repo's workflow between check.mjs and record.mjs:
// `node report.mjs <data dir>`. A workflow_dispatch (from PostHog) reports a
// service as degraded, or clears it, through REPORT_SERVICE and REPORT_STATE.
// <dir>/reported.json holds only service id -> expiry; the expiry is the safety
// net for a clear that never arrives. Only an "up" service becomes "degraded".
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const TTL_MS = 6 * 3_600_000;
const dir = process.argv[2];
if (!dir) {
	throw new Error("usage: node report.mjs <data dir>");
}

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const file = path.join(dir, "reported.json");
const ids = read("services.json").services.map((s) => s.id);
const now = Date.now();

let stored;
try {
	stored = read(file);
} catch {
	// Missing or broken: nothing is reported, and the checks must go on.
}
const reported = new Map(
	Object.entries(stored ?? {}).filter(
		([id, until]) => ids.includes(id) && Date.parse(until) > now,
	),
);

// Anything but a known service with "degraded" or "clear" changes nothing.
const { REPORT_SERVICE: service, REPORT_STATE: state } = process.env;
if (ids.includes(service)) {
	if (state === "degraded") {
		reported.set(service, new Date(now + TTL_MS).toISOString());
	} else if (state === "clear") {
		reported.delete(service);
	}
}
writeFileSync(file, `${JSON.stringify(Object.fromEntries(reported))}\n`);

const status = read("status.json");
for (const row of status.services) {
	if (row.state === "up" && reported.has(row.id)) {
		row.state = "degraded";
	}
}
writeFileSync("status.json", `${JSON.stringify(status)}\n`);
