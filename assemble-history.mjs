// Runs in the public status repo's workflow: `node assemble-history.mjs <data dir> <site dir>`
// copies the history day files into the site, and only those that parseHistoryDay
// accepts and whose name is their day. Anything else is skipped and logged, so a
// stray or malformed file on the `data` branch is never published.
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import path from "node:path";
import { HISTORY_DIR } from "./status-history.ts";
import { parseHistoryDay } from "./status-history-parse.ts";

const [data, site] = process.argv.slice(2);
if (!data || !site) {
	throw new Error("usage: node assemble-history.mjs <data dir> <site dir>");
}
const from = path.join(data, HISTORY_DIR);
const to = path.join(site, HISTORY_DIR);
mkdirSync(to, { recursive: true });
for (const name of existsSync(from) ? readdirSync(from) : []) {
	let day = null;
	try {
		day = parseHistoryDay(
			JSON.parse(readFileSync(path.join(from, name), "utf8")),
		);
	} catch {}
	if (day && name === `${day.day}.json`) {
		copyFileSync(path.join(from, name), path.join(to, name));
	} else {
		process.stdout.write(
			`skipped ${HISTORY_DIR}/${name}: not a valid day file\n`,
		);
	}
}
