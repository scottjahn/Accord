/** The seats this browser holds. Losing them loses the way into a game, so each can be copied as a link. */
import { browserStorage } from '../persistence';
import type { SeatGrant } from './protocol';

const KEY = 'accord.online';

type Store = ReturnType<typeof browserStorage>;

const isSeat = (v: unknown): v is SeatGrant =>
  typeof v === 'object' && v !== null && typeof (v as SeatGrant).code === 'string' && typeof (v as SeatGrant).token === 'string';

export function listSeats(storage: Store = browserStorage()): SeatGrant[] {
  try {
    const list = JSON.parse(storage?.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter(isSeat) : [];
  } catch {
    return [];
  }
}

function write(storage: Store, seats: SeatGrant[]): void {
  try {
    storage?.setItem(KEY, JSON.stringify(seats));
  } catch {
    // The seat is still usable while the page is open.
  }
}

export function keepSeat(seat: SeatGrant, storage: Store = browserStorage()): void {
  write(storage, [seat, ...listSeats(storage).filter((s) => s.code !== seat.code || s.token !== seat.token)]);
}

export function forgetSeat(seat: SeatGrant, storage: Store = browserStorage()): void {
  write(
    storage,
    listSeats(storage).filter((s) => s.code !== seat.code || s.token !== seat.token),
  );
}

/** The private link for a seat: everything after the # stays in the browser and is never sent to a server. */
export const seatLink = (page: string, seat: SeatGrant): string => `${page.split('#')[0]}#seat=${seat.code}.${seat.token}`;
export const inviteLink = (page: string, code: string): string => `${page.split('#')[0]}#join=${code}`;

/** Reads a private link, or what follows its #. */
export function parseSeatLink(text: string): SeatGrant | null {
  const match = /(?:^|#)seat=([A-Za-z0-9]{6})\.([A-Za-z0-9_-]+)\s*$/.exec(text.trim());
  return match ? { code: match[1].toUpperCase(), token: match[2] } : null;
}

export function parseInvite(hash: string): string | null {
  return /^#join=([A-Za-z0-9]{6})$/.exec(hash)?.[1].toUpperCase() ?? null;
}
