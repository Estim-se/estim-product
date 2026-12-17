import { assertEquals } from "jsr:@std/assert@1";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.119.0";
import { channelAutoReplyHandlesThread, enqueueCompletedChannelAutoReplyEdge } from "./channel-autoreply-enqueue.ts";

function fakeDb(handlers: Record<string, (args: Record<string, unknown>) => unknown>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const db = {
    rpc(name: string, args: Record<string, unknown> = {}) {
      calls.push({ name, args });
      if (!(name in handlers)) return Promise.resolve({ data: null, error: { message: `missing ${name}` } });
      return Promise.resolve({ data: handlers[name]!(args), error: null });
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

const CAPS = {
  version: 1,
  atomicSend: true,
  senderVerification: true,
  threadPermissions: true,
  documentReservations: true,
};

const NOW = new Date("2026-12-04T12:00:00.000Z");

async function withFlag(value: string | undefined, fn: () => Promise<void>) {
  const prev = Deno.env.get("CHANNEL_AUTOREPLY");
  if (value === undefined) Deno.env.delete("CHANNEL_AUTOREPLY");
  else Deno.env.set("CHANNEL_AUTOREPLY", value);
  try {
    await fn();
  } finally {
    if (prev === undefined) Deno.env.delete("CHANNEL_AUTOREPLY");
    else Deno.env.set("CHANNEL_AUTOREPLY", prev);
  }
}

Deno.test("enqueueCompletedChannelAutoReplyEdge does nothing when flag is off", async () => {
  await withFlag(undefined, async () => {
    const { db, calls } = fakeDb({});
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    assertEquals(out, { action: "disabled" });
    assertEquals(calls.length, 0);
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge fails closed when runtime SQL is absent", async () => {
  await withFlag("1", async () => {
    const { db, calls } = fakeDb({});
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    assertEquals(out, { action: "unavailable" });
    assertEquals(calls.map((c) => c.name), ["estim_channel_autoreply_capabilities"]);
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge enqueues verified email on deadline schedule", async () => {
  await withFlag("1", async () => {
    const { db, calls } = fakeDb({
      estim_channel_autoreply_capabilities: () => CAPS,
      estim_channel_autoreply_source: () => ({
        job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m1" },
        channel: "email",
        setting: { channel: "email", mode: "deadline", leadMinutes: null, waitMinutes: 45 },
        threadOverride: null,
        latestCustomerMessageId: "m1",
        lastCustomerAt: "2026-12-04T11:50:00.000Z",
        repliedSinceCustomer: false,
        draftSafe: true,
        senderEvidence: {
          message_id: "m1",
          checked: true,
          status: "verified",
          checked_at: "2026-12-04T11:50:01.000Z",
        },
      }),
      estim_channel_autoreply_enqueue: () => true,
    });
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    assertEquals(out, { action: "enqueue", dueAt: "2026-12-04T12:35:00.000Z", expiresAt: null });
    assertEquals(calls.at(-1)?.name, "estim_channel_autoreply_enqueue");
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge leaves an unverified sender's draft for the manual flow, unchanged", async () => {
  await withFlag("1", async () => {
    const { db, calls } = fakeDb({
      estim_channel_autoreply_capabilities: () => CAPS,
      estim_channel_autoreply_source: () => ({
        job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m1" },
        channel: "email",
        setting: { channel: "email", mode: "always", leadMinutes: null, waitMinutes: null },
        threadOverride: true,
        latestCustomerMessageId: "m1",
        lastCustomerAt: "2026-12-04T11:55:00.000Z",
        repliedSinceCustomer: false,
        draftSafe: true,
        senderEvidence: { message_id: "m1", checked: false, status: "unknown", checked_at: "2026-12-04T11:55:01.000Z" },
      }),
      estim_channel_autoreply_require_approval: () => null,
    });
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    assertEquals(out, { action: "draft", reason: "unverified-sender" });
    assertEquals(calls.map((c) => c.name), ["estim_channel_autoreply_capabilities", "estim_channel_autoreply_source"]);
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge mode off touches no draft, verified or not", async () => {
  await withFlag("email", async () => {
    for (const evidence of [undefined, { message_id: "m1", checked: true, status: "verified", checked_at: "2026-12-04T11:55:01.000Z" }]) {
      const { db, calls } = fakeDb({
        estim_channel_autoreply_capabilities: () => CAPS,
        estim_channel_autoreply_source: () => ({
          job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m1" },
          channel: "email",
          setting: { channel: "email", mode: "off", leadMinutes: null, waitMinutes: null },
          threadOverride: null,
          latestCustomerMessageId: "m1",
          lastCustomerAt: "2026-12-04T11:55:00.000Z",
          repliedSinceCustomer: false,
          draftSafe: true,
          senderEvidence: evidence,
        }),
      });
      const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
      assertEquals(out, { action: "draft", reason: "off" });
      assertEquals(calls.map((c) => c.name), ["estim_channel_autoreply_capabilities", "estim_channel_autoreply_source"]);
    }
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge leaves WhatsApp alone when only email is listed", async () => {
  await withFlag("email", async () => {
    const { db, calls } = fakeDb({
      estim_channel_autoreply_capabilities: () => CAPS,
      estim_channel_autoreply_source: () => ({
        job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m1" },
        channel: "whatsapp",
        setting: { channel: "whatsapp", mode: "always", leadMinutes: 120, waitMinutes: null },
        threadOverride: null,
        latestCustomerMessageId: "m1",
        lastCustomerAt: "2026-12-04T11:50:00.000Z",
        repliedSinceCustomer: false,
        draftSafe: true,
      }),
      estim_channel_autoreply_enqueue: () => true,
    });
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    assertEquals(out, { action: "disabled" });
    assertEquals(calls.some((c) => c.name === "estim_channel_autoreply_enqueue" || c.name === "estim_channel_autoreply_require_approval"), false);
  });
});

function threadDb(channel: string | null, live: unknown, threadError: unknown = null) {
  const rpcCalls: string[] = [];
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: () => Promise.resolve({ data: channel === null ? null : { channel }, error: threadError }),
  };
  const db = {
    from: () => chain,
    rpc(name: string) {
      rpcCalls.push(name);
      return Promise.resolve(name === "estim_channel_autoreply_worker_live" ? { data: live, error: null } : { data: null, error: { message: "missing" } });
    },
  } as unknown as SupabaseClient;
  return { db, rpcCalls };
}

Deno.test("channelAutoReplyHandlesThread: only a listed channel with a live worker leaves the existing send", async () => {
  await withFlag(undefined, async () => {
    const { db, rpcCalls } = threadDb("email", true);
    assertEquals(await channelAutoReplyHandlesThread(db, "t1", "c1"), false);
    assertEquals(rpcCalls, []);
  });
  await withFlag("email", async () => {
    assertEquals(await channelAutoReplyHandlesThread(threadDb("email", true).db, "t1", "c1"), true);
    assertEquals(await channelAutoReplyHandlesThread(threadDb("email", false).db, "t1", "c1"), false);
    const wa = threadDb("wa", true);
    assertEquals(await channelAutoReplyHandlesThread(wa.db, "t1", "c1"), false);
    assertEquals(wa.rpcCalls, []);
    assertEquals(await channelAutoReplyHandlesThread(threadDb("email", true, { code: "x" }).db, "t1", "c1"), false);
  });
  await withFlag("email,whatsapp", async () => {
    assertEquals(await channelAutoReplyHandlesThread(threadDb("wa", true).db, "t1", "c1"), true);
  });
});

Deno.test("enqueueCompletedChannelAutoReplyEdge moves a night-time reply to the end of the quiet hours", async () => {
  await withFlag("email", async () => {
    const { db, calls } = fakeDb({
      estim_channel_autoreply_capabilities: () => CAPS,
      estim_channel_autoreply_source: () => ({
        job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m1" },
        channel: "email",
        setting: { channel: "email", mode: "always", leadMinutes: null, waitMinutes: 120, quietFrom: 1260, quietTo: 420 },
        threadOverride: null,
        latestCustomerMessageId: "m1",
        lastCustomerAt: "2026-12-06T22:00:00.000Z",
        repliedSinceCustomer: false,
        draftSafe: true,
        senderEvidence: { message_id: "m1", checked: true, status: "verified", checked_at: "2026-12-06T22:00:01.000Z" },
      }),
      estim_channel_autoreply_enqueue: () => true,
    });
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", new Date("2026-12-06T22:05:00.000Z"));
    assertEquals(out, { action: "enqueue", dueAt: "2026-12-07T06:00:00.000Z", expiresAt: null });
    assertEquals(calls.at(-1)?.args["p_due_at"], "2026-12-07T06:00:00.000Z");
  });
});

// AUTOREPLY_NATURAL_DELAY (plan item 2): "AI svarar på alla" waits 2-5 minutes after the customer's message.
import { dueTime, naturalDelayMs, NATURAL_DELAY_MINUTES } from "./channel-autoreply-timing.ts";

function alwaysSource(channel: "email" | "whatsapp", lastCustomerAt: string) {
  return {
    job: { id: "job-1", companyId: "c1", threadId: "t1", triggerMessageId: "m-natural-1" },
    channel,
    setting: { channel, mode: "always", leadMinutes: null, waitMinutes: null },
    threadOverride: null, latestCustomerMessageId: "m-natural-1", lastCustomerAt, repliedSinceCustomer: false, draftSafe: true,
    senderEvidence: { message_id: "m-natural-1", status: "verified", checked: true, checked_at: lastCustomerAt },
  };
}

async function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
  try { await fn(); } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) Deno.env.delete(k); else Deno.env.set(k, v); }
  }
}

Deno.test("natural delay: between 2 and 5 minutes, the same for the same message", () => {
  for (const seed of ["a", "m-natural-1", "3f2c", "0000-1111-2222", "x".repeat(40)]) {
    const ms = naturalDelayMs(seed);
    assertEquals(ms >= NATURAL_DELAY_MINUTES.min * 60_000 && ms <= NATURAL_DELAY_MINUTES.max * 60_000, true);
    assertEquals(ms, naturalDelayMs(seed));
    assertEquals(ms % 1000, 0);
  }
  const last = new Date("2026-12-04T12:00:00.000Z");
  // Never earlier than now: an AI job that finished late goes out at once.
  assertEquals(dueTime({ channel: "email", mode: "always", lastCustomerAt: last, now: new Date("2026-12-04T12:10:00.000Z"), waitMinutes: 120, leadMinutes: null, naturalDelayMs: 180_000 }).toISOString(), "2026-12-04T12:10:00.000Z");
  // The wait for a manual reply is not touched.
  assertEquals(dueTime({ channel: "email", mode: "deadline", lastCustomerAt: last, now: last, waitMinutes: 15, leadMinutes: null, naturalDelayMs: 180_000 }).toISOString(), "2026-12-04T12:15:00.000Z");
});

Deno.test("AUTOREPLY_NATURAL_DELAY on for the channel: the reply is queued 2-5 minutes after the customer's message", async () => {
  await withEnv({ CHANNEL_AUTOREPLY: "email", AUTOREPLY_NATURAL_DELAY: "email" }, async () => {
    const { db, calls } = fakeDb({
      estim_channel_autoreply_capabilities: () => CAPS,
      estim_channel_autoreply_source: () => alwaysSource("email", "2026-12-04T11:59:30.000Z"),
      estim_channel_autoreply_enqueue: () => true,
    });
    const out = await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW);
    const expected = new Date(Date.parse("2026-12-04T11:59:30.000Z") + naturalDelayMs("m-natural-1")).toISOString();
    assertEquals(out, { action: "enqueue", dueAt: expected, expiresAt: null });
    assertEquals(calls.at(-1)?.args["p_due_at"], expected);
  });
});

Deno.test("AUTOREPLY_NATURAL_DELAY off, or on for another channel: the reply goes at once as before", async () => {
  for (const vars of [{ CHANNEL_AUTOREPLY: "email" }, { CHANNEL_AUTOREPLY: "email", AUTOREPLY_NATURAL_DELAY: "whatsapp" }] as Record<string, string>[]) {
    await withEnv(vars, async () => {
      const { db } = fakeDb({
        estim_channel_autoreply_capabilities: () => CAPS,
        estim_channel_autoreply_source: () => alwaysSource("email", "2026-12-04T11:59:30.000Z"),
        estim_channel_autoreply_enqueue: () => true,
      });
      assertEquals(await enqueueCompletedChannelAutoReplyEdge(db, "job-1", NOW), { action: "enqueue", dueAt: NOW.toISOString(), expiresAt: null });
    });
  }
});
