import { hasApiScope, type ApiScope } from '#lib/domain/api-scopes.js';
import { anySecretMatches, extractBearerToken } from '#lib/domain/bearer.js';
import { ApiOperationError } from './api/operation-error';
import { isFullyVerified, type SessionUser } from './auth';
import { unauthorized } from './http';
import { verifyTickToken } from './tick-token';
import type { AppDb } from './db/client';

/**
 * Bearer callers are already signed in as the operator, so a missing session
 * here is a refusal, not a logged-out request. The tick that sends a post a
 * session already scheduled is a different path and does not use this check.
 */
export const PUBLISH_SESSION_REQUIRED =
	'Scheduling and publishing require a signed-in session. API keys can create and edit drafts, but they cannot publish, schedule, reschedule, retry, or cancel a delivery.';

export function requireUser(user: SessionUser | null): SessionUser {
	if (!isFullyVerified(user)) unauthorized();
	return user!;
}

/** Session-only: rejects bearer credentials (API_TOKEN machine user, API
 *  keys). Use for credential/key management — connection OAuth flows,
 *  disconnects, key rotation — which must never be reachable by a leaked
 *  token that already impersonates the user. */
export function requireSession(
	user: SessionUser | null,
	authMethod: 'session' | 'bearer' | null
): SessionUser {
	if (authMethod !== 'session' || !isFullyVerified(user)) unauthorized();
	return user!;
}

/**
 * The approval for a post to go out, or for its time to change. Reuses
 * requireSession for a real browser login and for anyone who is not signed
 * in at all. A bearer credential that already acts as the operator is
 * refused with 403: it is authenticated, and it still may not send.
 */
export function requirePublishSession(
	user: SessionUser | null,
	authMethod: 'session' | 'bearer' | null
): SessionUser {
	if (authMethod !== 'session' && isFullyVerified(user)) {
		throw new ApiOperationError(PUBLISH_SESSION_REQUIRED, 403);
	}
	return requireSession(user, authMethod);
}

export function assertScheduler(
	request: Request,
	env: { AUTH_SECRET: string; SCHEDULER_SECRET?: string; API_TOKEN?: string }
) {
	const token = extractBearerToken(request.headers);
	// Least privilege: the session-signing AUTH_SECRET must never travel as a
	// bearer credential. Scheduler callers use SCHEDULER_SECRET (preferred) or
	// the long-lived API_TOKEN that GitHub Actions already holds.
	if (!anySecretMatches(token, [env.SCHEDULER_SECRET, env.API_TOKEN])) {
		unauthorized();
	}
}

/**
 * The tick route admits one credential beyond assertScheduler's two: the
 * Settings-minted tick token. The hook already scopes it to
 * /api/internal/tick (never /api/internal/publish), and the docs hand this
 * token to external pingers (cron-job.org, UptimeRobot) — so refusing it
 * here would 401 the documented path one layer after the hook approved it.
 * Same wire contract as the hook's check: SCHEDULER_SECRET and API_TOKEN
 * still work, AUTH_SECRET never does.
 */
export async function assertSchedulerOrTickToken(
	request: Request,
	env: { AUTH_SECRET: string; SCHEDULER_SECRET?: string; API_TOKEN?: string },
	db: AppDb
) {
	const token = extractBearerToken(request.headers);
	if (anySecretMatches(token, [env.SCHEDULER_SECRET, env.API_TOKEN])) return;
	if (await verifyTickToken(db, token)) return;
	unauthorized();
}

export function requireScope(locals: { apiKeyScopes?: string[] | null }, scope: ApiScope): void {
	const scopes = locals.apiKeyScopes;
	if (!scopes) return;
	if (!hasApiScope(scopes as ApiScope[], scope)) {
		throw Object.assign(new Error('Insufficient scope'), { status: 403 });
	}
}
