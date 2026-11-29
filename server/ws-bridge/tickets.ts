// Phase 4 (arch-simplify): WS ticket issue/consume for the /ws upgrade
// handshake. Split out of server/ws-bridge.ts; behaviour unchanged.
// Tickets stay module-private state: one live map, 30s TTL, single use.
import crypto from 'node:crypto';
import {hasActiveSession, hashSessionToken, type PublicUser} from '../db.ts';

export interface TicketEntry {
  userId: number;
  sessionHash: string;
  expiresAt: number;
}

const TICKET_TTL_MS = 30_000;

const tickets = new Map<string, TicketEntry>();

export function issueWsTicket(user: PublicUser, token: string): string {
  const now = Date.now();
  for (const [k, entry] of tickets.entries()) {
    if (entry.expiresAt <= now) tickets.delete(k);
  }
  const ticket = crypto.randomBytes(24).toString('hex');
  tickets.set(ticket, {userId: user.id, sessionHash: hashSessionToken(token), expiresAt: now + TICKET_TTL_MS});
  return ticket;
}

export function consumeWsTicket(ticket: string): TicketEntry | null {
  if (!ticket) return null;
  const entry = tickets.get(ticket);
  if (!entry) return null;
  tickets.delete(ticket);
  if (entry.expiresAt <= Date.now() || !hasActiveSession(entry.sessionHash, entry.userId)) return null;
  return entry;
}

export function revokeWsTickets(sessionHash: string): void {
  for (const [ticket, entry] of tickets) {
    if (entry.sessionHash === sessionHash) tickets.delete(ticket);
  }
}
