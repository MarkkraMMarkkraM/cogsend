import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY
} from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { newId, type AppDb } from '#lib/server/db/client.js';
import { connections, draftMedia, drafts, publishTargets, users } from '#lib/server/db/schema.js';
import { createTestDb, createTestMedia, TEST_ENV } from '#lib/server/db/test.js';
import { APPROVED_CONTENT_LOCKED } from '#lib/server/publish-plan.js';
import { consumePublishJob } from '#lib/server/scheduler.js';
import { PATCH as patchDraft, DELETE as deleteDraft } from '../src/routes/api/drafts/[id]/+server';
import { POST as duplicateDraft } from '../src/routes/api/drafts/[id]/duplicate/+server';
import { PATCH as patchMedia } from '../src/routes/api/drafts/[id]/media/+server';
import { PUT as putVariant } from '../src/routes/api/drafts/[id]/variants/+server';
import { POST as mcpPOST } from '../src/routes/api/mcp/+server';

describe('a key cannot change what an approved delivery will send', () => {
	let db: AppDb;
	let close: () => void;
	let userId: string;
	let connId: string;
	const media = createTestMedia();
	const actor = {
		email: 'lock@localhost',
		timezone: 'UTC',
		totpEnabled: true,
		mfaVerified: true
	};

	const locals = (authMethod: 'session' | 'bearer') => ({
		db,
		env: TEST_ENV,
		media,
		authMethod,
		apiKeyScopes: authMethod === 'bearer' ? ['read', 'write'] : null,
		user: { id: userId, ...actor }
	});

	async function call(
		handler: (event: never) => Promise<Response> | Response,
		authMethod: 'session' | 'bearer',
		init: { params?: Record<string, string>; body?: unknown; method?: string; query?: string }
	) {
		const res = (await handler({
			params: init.params ?? {},
			url: new URL(`http://localhost/api/drafts/x${init.query ?? ''}`),
			request: new Request(`http://localhost/api/drafts/x${init.query ?? ''}`, {
				method: init.method ?? 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: init.body === undefined ? undefined : JSON.stringify(init.body)
			}),
			locals: locals(authMethod)
		} as never)) as Response;
		return { status: res.status, body: (await res.json()) as Record<string, unknown> };
	}

	async function draftWith(
		status: string,
		extra: Partial<typeof publishTargets.$inferInsert> = {}
	) {
		const now = new Date();
		const id = newId();
		await db.insert(drafts).values({
			id,
			userId,
			baseBody: 'approved text',
			status: 'scheduled',
			createdAt: now,
			updatedAt: now
		});
		const targetId = newId();
		await db.insert(publishTargets).values({
			id: targetId,
			draftId: id,
			connectionId: connId,
			status,
			scheduledFor: new Date(now.getTime() + 60 * 60 * 1000),
			attemptCount: 0,
			createdAt: now,
			updatedAt: now,
			...extra
		});
		return { id, targetId };
	}

	const storedBody = async (id: string) =>
		(await db.select().from(drafts).where(eq(drafts.id, id)))[0]?.baseBody;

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
			handle: 'lock@mastodon.test',
			credentialsEncrypted: '{}',
			metaJson: '{}',
			status: 'active',
			createdAt: now,
			updatedAt: now
		});
	});
	afterAll(() => close());

	it('refuses a bearer edit of a scheduled, pending, or retrying draft and leaves the text', async () => {
		for (const status of ['scheduled', 'pending'] as const) {
			const { id } = await draftWith(status, {
				scheduledFor: status === 'pending' ? null : new Date(Date.now() + 60 * 60 * 1000),
				attemptCount: status === 'scheduled' ? 2 : 0,
				errorMessage: status === 'scheduled' ? 'rate limited' : null
			});
			const refused = await call(patchDraft, 'bearer', {
				params: { id },
				method: 'PATCH',
				body: { baseBody: 'rewritten by the key' }
			});
			expect(refused.status).toBe(403);
			expect(refused.body.error).toBe(APPROVED_CONTENT_LOCKED);
			expect(await storedBody(id)).toBe('approved text');
		}
	});

	it('lets a session edit a scheduled draft, and lets a key edit one with nothing left to send', async () => {
		const scheduled = await draftWith('scheduled');
		const sessionEdit = await call(patchDraft, 'session', {
			params: { id: scheduled.id },
			method: 'PATCH',
			body: { baseBody: 'owner changed the approved text' }
		});
		expect(sessionEdit.status).toBe(200);
		expect(await storedBody(scheduled.id)).toBe('owner changed the approved text');

		const failed = await draftWith('failed', { scheduledFor: null, errorMessage: 'no' });
		const keyEdit = await call(patchDraft, 'bearer', {
			params: { id: failed.id },
			method: 'PATCH',
			body: { baseBody: 'fixed before a session retries' }
		});
		expect(keyEdit.status).toBe(200);
		expect(await storedBody(failed.id)).toBe('fixed before a session retries');

		const openId = newId();
		const now = new Date();
		await db.insert(drafts).values({
			id: openId,
			userId,
			baseBody: 'still a draft',
			status: 'draft',
			createdAt: now,
			updatedAt: now
		});
		const openEdit = await call(patchDraft, 'bearer', {
			params: { id: openId },
			method: 'PATCH',
			body: { baseBody: 'key edit of an unscheduled draft' }
		});
		expect(openEdit.status).toBe(200);
	});

	it('refuses bearer variant, media, and delete changes on a scheduled draft', async () => {
		const { id } = await draftWith('scheduled');
		const mediaId = newId();
		await db.insert(draftMedia).values({
			id: mediaId,
			draftId: id,
			storageKey: '1700000000000-aaaaaaaaaaaaaaaa.png',
			mime: 'image/png',
			size: 4,
			sortOrder: 0,
			segmentIndex: 0,
			createdAt: new Date()
		});

		expect(
			(
				await call(putVariant, 'bearer', {
					params: { id },
					method: 'PUT',
					body: { platform: 'mastodon', body: 'variant rewrite', options: {} }
				})
			).status
		).toBe(403);
		expect(
			(
				await call(patchMedia, 'bearer', {
					params: { id },
					method: 'PATCH',
					body: { mediaId, altText: 'changed alt' }
				})
			).status
		).toBe(403);
		const deleted = await call(deleteDraft, 'bearer', { params: { id }, method: 'DELETE' });
		expect(deleted.status).toBe(403);
		expect(deleted.body.error).toBe(APPROVED_CONTENT_LOCKED);
		expect(await storedBody(id)).toBe('approved text');
		const [row] = await db.select().from(publishTargets).where(eq(publishTargets.draftId, id));
		expect(row.status).toBe('scheduled');
	});

	it('duplicates a scheduled draft without carrying the schedule over', async () => {
		const { id } = await draftWith('scheduled');
		const copy = await call(duplicateDraft, 'bearer', { params: { id } });
		expect(copy.status).toBe(201);
		const draft = copy.body.draft as { id: string; targets: unknown[]; status: string };
		expect(draft.targets).toEqual([]);
		expect(draft.status).toBe('draft');
		expect(
			await db.select().from(publishTargets).where(eq(publishTargets.draftId, draft.id))
		).toEqual([]);
		const edited = await call(patchDraft, 'bearer', {
			params: { id: draft.id },
			method: 'PATCH',
			body: { baseBody: 'copy is editable' }
		});
		expect(edited.status).toBe(200);
	});

	it('refuses the matching MCP tools for a scheduled draft and still allows an unscheduled edit', async () => {
		const { id } = await draftWith('scheduled');
		for (const tool of [
			{ name: 'update_draft', arguments: { draftId: id, baseBody: 'mcp rewrite' } },
			{
				name: 'set_draft_variant',
				arguments: { draftId: id, platform: 'mastodon', body: 'mcp variant' }
			},
			{ name: 'delete_draft', arguments: { draftId: id } }
		]) {
			const result = await mcpCall(tool.name, tool.arguments);
			expect(result.isError).toBe(true);
			expect(result.structuredContent).toMatchObject({
				error: APPROVED_CONTENT_LOCKED,
				status: 403
			});
		}
		expect(await storedBody(id)).toBe('approved text');

		const openId = newId();
		const now = new Date();
		await db.insert(drafts).values({
			id: openId,
			userId,
			baseBody: 'open',
			status: 'draft',
			createdAt: now,
			updatedAt: now
		});
		const edited = await mcpCall('update_draft', { draftId: openId, baseBody: 'mcp open edit' });
		expect(edited.isError).toBeFalsy();
		expect(await storedBody(openId)).toBe('mcp open edit');
	});

	it('does not send a cancelled or not yet due target through the internal publish path', async () => {
		const cancelled = await draftWith('cancelled', { scheduledFor: null });
		const posted: string[] = [];
		const fetchImpl = async (input: RequestInfo | URL) => {
			posted.push(String(input instanceof Request ? input.url : input));
			return new Response('unexpected', { status: 500 });
		};
		const cancelledResult = await consumePublishJob(
			db,
			TEST_ENV,
			media,
			cancelled.targetId,
			fetchImpl
		);
		expect(cancelledResult).toMatchObject({ status: 'cancelled' });
		const [cancelledRow] = await db
			.select()
			.from(publishTargets)
			.where(eq(publishTargets.id, cancelled.targetId));
		expect(cancelledRow.status).toBe('cancelled');

		const future = await draftWith('scheduled');
		const futureResult = await consumePublishJob(db, TEST_ENV, media, future.targetId, fetchImpl);
		expect(futureResult.skipped).toBe(true);
		const [futureRow] = await db
			.select()
			.from(publishTargets)
			.where(eq(publishTargets.id, future.targetId));
		expect(futureRow.status).toBe('scheduled');
		expect(posted).toEqual([]);
	});

	async function mcpCall(name: string, args: Record<string, unknown>) {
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
			locals: locals('bearer')
		} as never);
		const payload = (await response.json()) as {
			result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
		};
		return payload.result ?? {};
	}
});
