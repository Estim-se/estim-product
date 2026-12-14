// ROT for any number of people, each with the room they have left this year (flag ROT_ROOM, parts per thread
// channel, off by default; SQL in docs/channels/rot-room.sql). Zero dependencies, so the app server, the browser and
// the Edge Functions run the same rules.
//
// The ROT deduction is 30 % of the labour cost including VAT, never more than the people's remaining room together.
// Each person has at most 50 000 kr a year minus what they already used. The law has no limit on the number of
// people; 1-20 people and 0-50 000 kr each are only a guard against typing errors, the same as the database's
// (estim_rot_room). No personal identity numbers are asked for.
//
// A quote without a room (rot_room NULL) means 50 000 kr per person, which is exactly today's rule.

export const ROT_ROOM_FLAG = 'ROT_ROOM' as const;
export const ROT_ROOM_MAX_PEOPLE = 20;
export const ROT_ROOM_PER_PERSON = 50000;

/** The room per person when it is 1-20 whole numbers 0-50 000 (estim_rot_room's rule), otherwise null. */
export function parseRotRoom(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > ROT_ROOM_MAX_PEOPLE) return null;
  for (const n of raw) {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > ROT_ROOM_PER_PERSON) return null;
  }
  return [...raw] as number[];
}

/** A number of people the app accepts (1-20), otherwise null. */
export function parseRotPeople(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= ROT_ROOM_MAX_PEOPLE ? raw : null;
}

/** "ROT för 1 person", "ROT för 3 personer". */
export function rotPeopleText(people: number): string {
  return `ROT för ${people} ${people === 1 ? 'person' : 'personer'}`;
}

/** The term shown with a deduction that was calculated from the remaining room per person. */
export const ROT_ROOM_TERM =
  'ROT-avdraget utgår från att varje person har det angivna utrymmet kvar i år (högst 50 000 kr per person och år, minus det som redan har använts).';

/** A sent snapshot with the key rot_room was sent while ROT_ROOM was on (null inside means 50 000 kr per person). */
export function snapshotHasRotRoom(snapshot: object): boolean {
  return Object.hasOwn(snapshot, 'rot_room');
}

/** The deduction row's label on the PDF and in the quote mail: today's "1 ägare"/"2 ägare" without ROT_ROOM. */
export function rotDeductionLabel(snapshot: { owners: number; rot_room?: unknown }): string {
  if (!snapshotHasRotRoom(snapshot)) return `ROT-avdrag 30 % (${snapshot.owners === 2 ? '2 ägare' : '1 ägare'})`;
  const room = parseRotRoom(snapshot.rot_room);
  return `ROT-avdrag (${rotPeopleText(room ? room.length : parseRotPeople(snapshot.owners) ?? 1)})`;
}
