// The one health check of the public status page (TRE-2617), run by the public
// repo's check workflow and by GET /api/status. No imports and only erasable
// TypeScript: scripts/status/publish.sh copies this file beside check.mjs,
// where Node runs it as it is.

export type CheckedService<Id extends string> =
	| { id: Id; state: "up"; latencyMs: number; parts?: Parts }
	| { id: Id; state: "down"; parts?: Parts };

/** Whether the app's database and its sign-in service answered. */
type Parts = { db: boolean; auth: boolean };

/** The health answer's two flags as booleans, nothing else from the body. */
async function partsOf(res: Response): Promise<{ parts?: Parts }> {
	try {
		const { checks } = await res.json();
		const [db, auth] = [checks.db.ok, checks.auth.ok];
		return typeof db === "boolean" && typeof auth === "boolean"
			? { parts: { db, auth } }
			: {};
	} catch {
		return {};
	}
}

async function check<Id extends string>(
	{ id, url }: { id: Id; url: string },
	timeoutMs: number,
): Promise<CheckedService<Id>> {
	const started = Date.now();
	try {
		const res = await fetch(url, {
			signal: AbortSignal.timeout(timeoutMs),
			// A redirect (to a login page, say) must not read as up: it is a 3xx, so not ok.
			redirect: "manual",
			cache: "no-store",
		});
		const latencyMs = Date.now() - started;
		const parts = await partsOf(res);
		return res.ok
			? { id, state: "up", latencyMs, ...parts }
			: { id, state: "down", ...parts };
	} catch {
		// Timeout, DNS and connection errors all mean the service did not answer.
		return { id, state: "down" };
	}
}

/** Calls every service's URL at once. Never throws. */
export function checkServices<Id extends string>(
	services: readonly { id: Id; url: string }[],
	timeoutMs = 10_000,
): Promise<CheckedService<Id>[]> {
	return Promise.all(services.map((service) => check(service, timeoutMs)));
}
