// Runs in the public status repo's workflow, with no dependencies. Reads
// services.json, calls each health URL and writes status.json in the schema
// of @treasure/utils/status (version, checkedAt, services[{id,state,latencyMs,parts}]).
// No free text: only ids, a state from the enum, a latency in ms and two booleans.
// The check itself is status-check.ts, the same file GET /api/status runs.
import { readFileSync, writeFileSync } from "node:fs";
import { checkServices } from "./status-check.ts";

// Per-service timeout in ms: an optional first argument (the tests use a short one).
const TIMEOUT_MS = Number(process.argv[2]) || 10_000;

const { services } = JSON.parse(readFileSync("services.json", "utf8"));
const report = {
	version: 1,
	checkedAt: new Date().toISOString(),
	services: await checkServices(services, TIMEOUT_MS, (id, reason) => {
		process.stdout.write(`${id} check failed: ${reason}\n`);
	}),
};
writeFileSync("status.json", `${JSON.stringify(report)}\n`);
