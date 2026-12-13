import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY
} from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { newId, type AppDb } from '#lib/server/db/client.js';
import { connections, drafts, publishTargets, users } from '#lib/server/db/schema.js';
import { createTestDb, createTestMedia, TEST_ENV } from '#lib/server/db/test.js';
import { PUBLISH_SESSION_REQUIRED } from '#lib/server/require.js';
import * as publish from '#lib/server/publish.js';
import { POST as createDraft } from '../src/routes/api/drafts/+server';
import { GET as getDraft, PATCH as patchDraft } from '../src/routes/api/drafts/[id]/+server';
import { POST as publishPOST } from '../src/routes/api/drafts/[id]/publish/+server';
import { POST as schedulePOST } from '../src/routes/api/drafts/[id]/schedule/+server';
import { POST as mcpPOST } from '../src/routes/api/mcp/+server';
import { POST as tickTestPOST } from '../src/routes/api/scheduler/test/+server';
import { POST as bulkPOST } from '../src/routes/api/targets/bulk/+server';
import { POST as cancelPOST } from '../src/routes/api/targets/[id]/cancel/+server';
import { POST as reschedulePOST } from '../src/routes/api/targets/[id]/reschedule/+server';
import { POST as retryPOST } from '../src/routes/api/targets/[id]/retry/+server';

/**
 * A Read + write key may draft. Sending a post, or changing when one goes
 * out, is refused unless the caller is the signed-in session.
 */
describe('session-only approval for sending and timing', () => {
	let db: AppDb;
	let close: () => void;
	let userId: string;
	let connId: string;
	const media = createTestMedia();
	const actor = {
		email: 'gate@localhost',
		timezone: 'UTC',
		totpEnabled: true,
		mfaVerified: true
	};

	const locals = (authMethod: 'session' | 'bearer') => ({
		db,
		env: TEST_ENV,
		media,
		queue: null,
		authMethod,
		apiKeyScopes: authMethod === 'bearer' ? ['read', 'write'] : null,
		user: { id: userId, ...actor }
	});

	async function call(
		handler: (event: never) => Promise<Response> | Response,
		authMethod: 'session' | 'bearer',
		init: { params?: Record<string, string>; body?: unknown; method?: string } = {}
	) {
		const res = (await handler({
			params: init.params ?? {},
			request: new Request('http://localhost/api/gated', {
				method: init.method ?? 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: init.body === undefined ? undefined : JSON.stringify(init.body)
			}),
			locals: locals(authMethod)
		} as never)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	beforeAll(async () => {
		({ db, close } = await createTestDb());
		const now = new Date();
		userId = newId();
		await db.insert(users).values({
			id: userId,
			email: actor.email,
			passwordHash: 'x',
			timezone: 'UTC',
			createdAt: now,
			updatedAt: now
		});
		connId = newId();
		await db.insert(connections).values({
			id: connId,
			userId,
			platform: 'mastodon',
			handle: 'gate@mastodon.test',
			credentialsEncrypted: '{}',
			metaJson: '{}',
			status: 'active',
			createdAt: now,
			updatedAt: now
		});
	});
	afterAll(() => close());

	it('lets a bearer key create, edit, and read a draft, including a proposed time', async () => {
		const proposedAt = '2026-12-14T15:00:00.000Z';
		const created = await call(createDraft, 'bearer', {
			body: { title: 'Later', baseBody: 'from the key', proposedAt }
		});
		expect(created.status).toBe(201);
		const draft = created.body.draft as { id: string; proposedAt: string };
		expect(draft.proposedAt).toBe(proposedAt);
		expect(
			await db.select().from(publishTargets).where(eq(publishTargets.draftId, draft.id))
		).toEqual([]);

		const next = '2026-12-15T09:30:00.000Z';
		const patched = await call(patchDraft, 'bearer', {
			params: { id: draft.id },
			body: { proposedAt: next }
		});
		expect(patched.status).toBe(200);

		const read = await call(getDraft, 'bearer', { params: { id: draft.id }, method: 'GET' });
		expect(read.status).toBe(200);
		expect((read.body.draft as { proposedAt: string }).proposedAt).toBe(next);

		const bad = await call(createDraft, 'bearer', { body: { proposedAt: 'next tuesday' } });
		expect(bad.status).toBe(400);
		expect(bad.body.error).toBe('proposedAt must be an ISO datetime');
	});

	it('refuses every bearer path that would send a post or change when it sends', async () => {
		const now = new Date();
		const draftId = newId();
		await db.insert(drafts).values({
			id: draftId,
			userId,
			baseBody: 'do not send',
			proposedAt: new Date('2026-12-14T15:00:00.000Z'),
			status: 'scheduled',
			createdAt: now,
			updatedAt: now
		});
		const targetId = newId();
		const scheduledFor = new Date(now.getTime() + 2 * 60 * 60 * 1000);
		await db.insert(publishTargets).values({
			id: targetId,
			draftId,
			connectionId: connId,
			status: 'scheduled',
			scheduledFor,
			attemptCount: 0,
			createdAt: now,
			updatedAt: now
		});
		const runAt = new Date(now.getTime() + 3 * 60 * 60 * 1000).toISOString();
		const refused = async (
			handler: (event: never) => Promise<Response> | Response,
			params: Record<string, string>,
			body?: unknown
		) => {
			const res = await call(handler, 'bearer', { params, body });
			expect(res.status).toBe(403);
			expect(res.body.error).toBe(PUBLISH_SESSION_REQUIRED);
		};

		await refused(schedulePOST, { id: draftId }, { connectionIds: [connId], runAt });
		await refused(publishPOST, { id: draftId }, { connectionIds: [connId] });
		await refused(retryPOST, { id: targetId });
		await refused(reschedulePOST, { id: targetId }, { runAt });
		await refused(cancelPOST, { id: targetId });
		await refused(bulkPOST, {}, { op: 'retry', ids: [targetId] });
		await refused(bulkPOST, {}, { op: 'reschedule', ids: [targetId], runAt });
		await refused(bulkPOST, {}, { op: 'cancel', ids: [targetId] });
		await refused(tickTestPOST, {});

		const [row] = await db.select().from(publishTargets).where(eq(publishTargets.id, targetId));
		expect(row.status).toBe('scheduled');
		expect(row.scheduledFor?.toISOString()).toBe(scheduledFor.toISOString());
	});

	it('still lets a signed-in session schedule, move, cancel, retry, and publish', async () => {
		const publishTarget = vi
			.spyOn(publish, 'publishTarget')
			.mockResolvedValue({ status: 'published', remotePostId: 'remote-1' } as never);
		const runAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
		const scheduled = await call(schedulePOST, 'session', {
			params: { id: await draftId('session schedule') },
			body: { connectionIds: [connId], runAt }
		});
		expect(scheduled.status).toBe(200);
		expect(scheduled.body.scheduledFor).toBe(runAt);
		const targetId = (scheduled.body.targets as Array<{ id: string }>)[0].id;

		const movedTo = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
		const moved = await call(reschedulePOST, 'session', {
			params: { id: targetId },
			body: { runAt: movedTo }
		});
		expect(moved.status).toBe(200);
		expect(moved.body.scheduledFor).toBe(movedTo);

		const bulkMovedTo = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
		const bulk = await call(bulkPOST, 'session', {
			body: { op: 'reschedule', ids: [targetId], runAt: bulkMovedTo }
		});
		expect(bulk.status).toBe(200);
		expect(bulk.body.failed).toEqual([]);

		const cancelled = await call(cancelPOST, 'session', { params: { id: targetId } });
		expect(cancelled.status).toBe(200);

		const failedId = newId();
		const now = new Date();
		const retryDraft = await draftId('session retry');
		await db.insert(publishTargets).values({
			id: failedId,
			draftId: retryDraft,
			connectionId: connId,
			status: 'failed',
			errorMessage: 'earlier',
			attemptCount: 1,
			createdAt: now,
			updatedAt: now
		});
		const retried = await call(retryPOST, 'session', { params: { id: failedId } });
		expect(retried.status).toBe(200);
		expect(retried.body.status).toBe('published');

		const published = await call(publishPOST, 'session', {
			params: { id: await draftId('session publish') },
			body: { connectionIds: [connId] }
		});
		expect(published.status).toBe(200);
		expect(publishTarget).toHaveBeenCalled();

		const tick = await call(tickTestPOST, 'session');
		expect(tick.status).toBe(200);
		expect(tick.body.ok).toBe(true);
		publishTarget.mockRestore();
	});

	it('returns a tool error for bearer MCP calls and still schedules for a session', async () => {
		const draft = await draftId('mcp gate');
		const runAt = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString();
		const tools = [
			{ name: 'schedule_draft', arguments: { draftId: draft, connectionIds: [connId], runAt } },
			{ name: 'publish_draft', arguments: { draftId: draft, connectionIds: [connId] } },
			{ name: 'retry_delivery', arguments: { targetId: draft } },
			{ name: 'reschedule_delivery', arguments: { targetId: draft, runAt } },
			{ name: 'cancel_delivery', arguments: { targetId: draft } }
		];
		for (const tool of tools) {
			const result = await mcpCall('bearer', tool.name, tool.arguments);
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: PUBLISH_SESSION_REQUIRED,
				status: 403
			});
		}
		expect(await db.select().from(publishTargets).where(eq(publishTargets.draftId, draft))).toEqual(
			[]
		);

		const scheduled = await mcpCall('session', 'schedule_draft', {
			draftId: draft,
			connectionIds: [connId],
			runAt
		});
		expect(scheduled.isError).toBeFalsy();
		expect(scheduled.structuredContent?.scheduledFor).toBe(runAt);
	});

	async function draftId(body: string) {
		const now = new Date();
		const id = newId();
		await db.insert(drafts).values({
			id,
			userId,
			baseBody: body,
			status: 'draft',
			createdAt: now,
			updatedAt: now
		});
		return id;
	}

	async function mcpCall(
		authMethod: 'session' | 'bearer',
		name: string,
		args: Record<string, unknown>
	) {
		const request = new Request('https://cogsend.example/api/mcp', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2026-07-28',
				'mcp-method': 'tools/call',
				'mcp-name': name
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					name,
					arguments: args,
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: '2026-07-28',
						[CLIENT_CAPABILITIES_META_KEY]: {}
					}
				}
			})
		});
		const response = await mcpPOST({
			request,
			url: new URL(request.url),
			locals: locals(authMethod)
		} as never);
		const payload = (await response.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: Record<string, unknown>;
			};
		};
		return payload.result ?? {};
	}
});
