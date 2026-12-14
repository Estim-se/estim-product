// ROT_ROOM in the browser and the app server (parts per thread channel, off by default; shared rules in
// supabase/functions/_shared/rot-room.ts, SQL in docs/channels/rot-room.sql). Pure and browser-safe.
// With the flag off for a thread every payload and text is today's: 1 or 2 owners and no room.
import { threadChannel } from '../../supabase/functions/_shared/feature-flag';
import {
  parseRotPeople,
  parseRotRoom,
  ROT_ROOM_FLAG,
  ROT_ROOM_MAX_PEOPLE,
  ROT_ROOM_PER_PERSON,
} from '../../supabase/functions/_shared/rot-room';
import { featurePartVisible } from './feature-flag';
import type { Quote } from './quote';

export { parseRotPeople, parseRotRoom, ROT_ROOM_FLAG, ROT_ROOM_MAX_PEOPLE, ROT_ROOM_PER_PERSON };
export { rotPeopleText, ROT_ROOM_TERM } from '../../supabase/functions/_shared/rot-room';

type WithParts = { features?: { on: string[]; parts?: Record<string, string[]>; testCompany: boolean; testCompanies: boolean } | undefined } | null | undefined;

/** Whether the flag covers a conversation in the browser: its channel ("wa" is WhatsApp) is one of the flag's parts. */
export function rotRoomOn(data: WithParts, storedChannel: unknown): boolean {
  const part = threadChannel(storedChannel);
  return Boolean(part && featurePartVisible({ data: data ?? null }, ROT_ROOM_FLAG, part));
}

/** Every person starts with the full 50 000 kr. */
export function defaultRotRoom(people: number): number[] {
  return Array.from({ length: people }, () => ROT_ROOM_PER_PERSON);
}

/** The room for another number of people (1-20): kept amounts stay, a new person gets 50 000 kr. */
export function resizeRotRoom(room: readonly number[] | null | undefined, people: number): number[] {
  const n = Math.min(ROT_ROOM_MAX_PEOPLE, Math.max(1, Math.round(people)));
  const base = room ?? [];
  return Array.from({ length: n }, (_, i) => base[i] ?? ROT_ROOM_PER_PERSON);
}

/** The room a quote stands for, one amount per owner: its own, else 50 000 kr for each owner (today's rule). */
export function quoteRotRoom(q: { owners: number; rotRoom?: readonly number[] | null | undefined }): number[] {
  const people = parseRotPeople(q.owners) ?? 1;
  const room = parseRotRoom(q.rotRoom);
  return room && room.length === people ? room : resizeRotRoom(room, people);
}

export const ROT_ROOM_INPUT_ERROR = 'Ange ett belopp mellan 0 och 50 000 kr.';

/** A typed amount in whole kronor (spaces allowed, "kr" allowed), 0-50 000; otherwise null. */
export function parseRotRoomInput(text: string): number | null {
  const clean = text.replace(/[\s  ]/g, '').replace(/kr$/i, '');
  if (!/^\d{1,5}$/.test(clean)) return null;
  const n = Number(clean);
  return n <= ROT_ROOM_PER_PERSON ? n : null;
}

/** A choice or a quote that only ROT_ROOM may carry: more than two owners, or a room at all. */
export function needsRotRoom(value: { owners?: number | null | undefined; rotRoom?: unknown }): boolean {
  return (typeof value.owners === 'number' && value.owners > 2) || value.rotRoom !== undefined;
}

/** A room that fits its owners: valid, and one amount per person. */
export function rotRoomFits(owners: number, rotRoom: unknown): boolean {
  const room = parseRotRoom(rotRoom);
  return Boolean(room && room.length === owners);
}

/**
 * The drawer's quote payload for estim_quote. With the flag on for the thread: the number of people (1-20) and the
 * room, always sent (prefilled 50 000 kr each). With it off: exactly today's payload, 1 or 2 owners and no room.
 */
export function quoteSavePayload(q: Quote, roomOn: boolean) {
  const prisform = q.prisform === 'fast' ? ('fast' as const) : ('ungefar' as const);
  const lines = q.lines.map((l) => ({
    ...l,
    typ: l.typ === 'arbete' ? ('arbete' as const) : l.typ === 'material' ? ('material' as const) : ('resa' as const),
  }));
  if (roomOn) {
    const rotRoom = quoteRotRoom(q);
    return { nr: q.nr, owners: rotRoom.length, rotRoom, addOn: q.addOn, prisform, lines };
  }
  const { rotRoom: _room, ...today } = q;
  return { ...today, owners: q.owners >= 2 ? (2 as const) : (1 as const), prisform, lines };
}

/** A saved quote row's room for the browser's quote, spread into it: only while the flag covers the thread and the row
 * has a valid room, so with the flag off the quote (and every total) is today's. */
export function rotRoomOfRow(row: { owners: number; rot_room?: unknown }, on: boolean): { rotRoom?: number[] } {
  const room = on ? parseRotRoom(row.rot_room) : null;
  return room && room.length === row.owners ? { rotRoom: room } : {};
}
