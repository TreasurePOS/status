// Runs in the public status repo's workflow, with no dependencies. Reads
// services.json, calls each health URL and writes status.json in the schema
// of @treasure/utils/status (version, checkedAt, services[{id,state,latencyMs}]).
// No free text: only ids, a state from the enum and a latency in ms.
import { readFileSync, writeFileSync } from "node:fs";

// Per-service timeout in ms: an optional first argument (the tests use a short one).
const TIMEOUT_MS = Number(process.argv[2]) || 10_000;

async function check({ id, url }) {
	const started = Date.now();
	try {
		const res = await fetch(url, {
			signal: AbortSignal.timeout(TIMEOUT_MS),
			// A redirect (to a login page, say) must not read as up: it is a 3xx, so not ok.
			redirect: "manual",
			cache: "no-store",
		});
		const latencyMs = Date.now() - started;
		return res.ok ? { id, state: "up", latencyMs } : { id, state: "down" };
	} catch {
		// Timeout, DNS and connection errors all mean the service did not answer.
		return { id, state: "down" };
	}
}

const { services } = JSON.parse(readFileSync("services.json", "utf8"));
const report = {
	version: 1,
	checkedAt: new Date().toISOString(),
	services: await Promise.all(services.map(check)),
};
writeFileSync("status.json", `${JSON.stringify(report)}\n`);
