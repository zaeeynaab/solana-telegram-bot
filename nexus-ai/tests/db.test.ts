// Database tests. Run against a separate, migrated test database:
//   TEST_DATABASE_URL=postgres://... npm test
// They are skipped when TEST_DATABASE_URL is not set. Never point this at production.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
if (url) {
  process.env.DATABASE_URL = url;
  process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 3).toString("base64");
}

describe.skipIf(!url)("database (RLS, guardrails, reply effects)", async () => {
  const { sqlAdmin, withUser } = await import("@/lib/db");
  const { createUser } = await import("@/lib/bootstrap");
  const { checkSendable } = await import("@/lib/engine/outbox");
  const { applyReplyEffects } = await import("@/lib/engine/inbox");
  const { loadSettings } = await import("@/lib/data");

  const tag = Date.now().toString(36);
  let a: string, b: string, projectId: string, contactId: string;

  beforeAll(async () => {
    a = (await createUser(`a-${tag}@test.local`, "password-123456", "A")).id;
    b = (await createUser(`b-${tag}@test.local`, "password-123456", "B")).id;
    await withUser(a, async (tx) => {
      projectId = (await tx<{ id: string }[]>`insert into projects (user_id, name, dedupe_key, status) values (${a}, 'Acme', ${"n:acme-" + tag}, 'contacted') returning id`)[0].id;
      contactId = (await tx<{ id: string }[]>`insert into contacts (user_id, project_id, email) values (${a}, ${projectId}, 'hello@acme.xyz') returning id`)[0].id;
    });
  });
  afterAll(async () => {
    await sqlAdmin()`delete from users where id in (${a}, ${b})`;
    await sqlAdmin().end();
  });

  const msg = (over: Partial<Record<string, unknown>> = {}) => ({
    id: "00000000-0000-0000-0000-000000000000", project_id: projectId, contact_id: contactId, conversation_id: null, reply_to_message_id: null,
    channel: "email", kind: "pitch", status: "approved", subject: "Hi", body: `Hello ${tag}`, to_address: "hello@acme.xyz", template_name: null,
    followup_number: 0, auto_sent: false, approved_at: new Date(), ...over,
  }) as Parameters<typeof checkSendable>[2];

  it("isolates each user's data with row-level security", async () => {
    const seen = await withUser(b, (tx) => tx`select id from projects where id = ${projectId}`);
    expect(seen).toHaveLength(0);
    await expect(withUser(b, (tx) => tx`insert into projects (user_id, name, dedupe_key) values (${a}, 'Sneaky', 'n:sneaky')`)).rejects.toThrow();
  });

  it("starts in approval mode and allows an approved email", async () => {
    await withUser(a, async (tx) => {
      const s = await loadSettings(tx, a);
      expect(s.outreach_mode).toBe("approval");
      expect(await checkSendable(tx, a, msg(), s, false)).toEqual({ ok: true });
    });
  });

  it("blocks sending on emergency stop, manual mode, unapproved and X messages", async () => {
    await withUser(a, async (tx) => {
      const s = await loadSettings(tx, a);
      expect(await checkSendable(tx, a, msg(), { ...s, emergency_stop: true }, false)).toMatchObject({ ok: false, retryLater: true });
      expect(await checkSendable(tx, a, msg(), { ...s, outreach_mode: "manual" }, false)).toMatchObject({ ok: false });
      expect(await checkSendable(tx, a, msg({ status: "awaiting_approval" }), s, false)).toMatchObject({ ok: false });
      expect(await checkSendable(tx, a, msg({ channel: "x", to_address: "acme" }), s, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/manually/) });
      expect(await checkSendable(tx, a, msg(), { ...s, daily_send_limit: 0 }, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/limit/) });
    });
  });

  it("blocks Telegram without a started chat and WhatsApp without opt-in", async () => {
    await withUser(a, async (tx) => {
      const s = await loadSettings(tx, a);
      expect(await checkSendable(tx, a, msg({ channel: "telegram", to_address: "999" }), s, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/started a chat/) });
      expect(await checkSendable(tx, a, msg({ channel: "whatsapp", to_address: "2348000000000" }), s, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/opt-in/) });
    });
  });

  it("blocks a second first-contact pitch to the same person", async () => {
    await withUser(a, async (tx) => {
      await tx`insert into messages (user_id, project_id, contact_id, channel, direction, kind, status, body, to_address, sent_at) values (${a}, ${projectId}, ${contactId}, 'email', 'out', 'pitch', 'sent', 'earlier', 'hello@acme.xyz', now() - interval '3 days')`;
      const s = await loadSettings(tx, a);
      expect(await checkSendable(tx, a, msg(), s, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/already sent/) });
      expect(await checkSendable(tx, a, msg({ kind: "followup", followup_number: 1 }), s, false)).toEqual({ ok: true });
    });
  });

  it("an unsubscribe reply records the opt-out, cancels pending messages and blocks further sends", async () => {
    await withUser(a, async (tx) => {
      const [pending] = await tx<{ id: string }[]>`insert into messages (user_id, project_id, contact_id, channel, direction, kind, status, body, to_address) values (${a}, ${projectId}, ${contactId}, 'email', 'out', 'followup', 'awaiting_approval', 'nudge', 'hello@acme.xyz') returning id`;
      await applyReplyEffects(tx, a, { projectId, contactId, channel: "email", from: "Hello@Acme.xyz", category: "unsubscribe" });
      const [m] = await tx<{ status: string }[]>`select status from messages where id = ${pending.id}`;
      expect(m.status).toBe("rejected");
      const [p] = await tx<{ status: string }[]>`select status from projects where id = ${projectId}`;
      expect(p.status).toBe("opted_out");
      const s = await loadSettings(tx, a);
      expect(await checkSendable(tx, a, msg({ kind: "followup", contact_id: null }), s, false)).toMatchObject({ ok: false, reason: expect.stringMatching(/opted out/) });
    });
  });
});
