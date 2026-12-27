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

/**
 * The fetch error's code (ECONNREFUSED), else its name (TimeoutError). Never its
 * message: the public repo's logs print this.
 */
function errorCode(error: unknown): string {
	const { name, cause } = error as Error & { cause?: { code?: unknown } };
	const code = cause?.code;
	return typeof code === "string" && /^\w+$/.test(code) ? code : name;
}

/** Told of each failed attempt: the service and its HTTP status or error code. */
type OnFailure = (id: string, reason: string) => void;

async function check<Id extends string>(
	{ id, url }: { id: Id; url: string },
	timeoutMs: number,
	onFailure?: OnFailure,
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
		if (res.ok) {
			return { id, state: "up", latencyMs, ...parts };
		}
		onFailure?.(id, String(res.status));
		return { id, state: "down", ...parts };
	} catch (error) {
		// Timeout, DNS and connection errors all mean the service did not answer.
		onFailure?.(id, errorCode(error));
		return { id, state: "down" };
	}
}

/** Calls every service's URL at once. Never throws. */
export function checkServices<Id extends string>(
	services: readonly { id: Id; url: string }[],
	timeoutMs = 10_000,
	onFailure?: OnFailure,
): Promise<CheckedService<Id>[]> {
	return Promise.all(
		services.map((service) => check(service, timeoutMs, onFailure)),
	);
}
