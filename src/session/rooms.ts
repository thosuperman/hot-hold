import crypto from "node:crypto";
import type { LiveView } from "./call-session.js";

const UNUSED_MS = 3 * 60_000;
const KEEP_MS = 30 * 60_000;
const MAX_ROOMS = 300;

interface Room {
  used: boolean;
  view: LiveView | null;
  watchers: Set<(view: LiveView) => void>;
  expires: number;
}

/**
 * Links a browser to its own call. The page asks for a room, passes the id
 * through Twilio, and can then follow that call. An id admits one call only and
 * cannot be guessed. Rooms live in memory and are forgotten after half an hour.
 */
export class Rooms {
  private readonly rooms = new Map<string, Room>();

  /** Returns null when too many people are asking at once. */
  open(nowMs = Date.now()): string | null {
    for (const [id, r] of this.rooms) if (r.expires < nowMs && r.watchers.size === 0) this.rooms.delete(id);
    if (this.rooms.size >= MAX_ROOMS) return null;
    const id = crypto.randomBytes(16).toString("base64url");
    this.rooms.set(id, { used: false, view: null, watchers: new Set(), expires: nowMs + UNUSED_MS });
    return id;
  }

  /** Uses the room for a call. False if it is unknown, too old or already used. */
  claim(id: string, nowMs = Date.now()): boolean {
    const room = this.rooms.get(id);
    if (!room || room.used || room.expires < nowMs) return false;
    room.used = true;
    room.expires = nowMs + KEEP_MS;
    return true;
  }

  publish(id: string, view: LiveView): void {
    const room = this.rooms.get(id);
    if (!room) return;
    room.view = view;
    for (const tell of room.watchers) tell(view);
  }

  /** Returns a function that stops watching, or null if there is no such room. */
  watch(id: string, tell: (view: LiveView) => void): (() => void) | null {
    const room = this.rooms.get(id);
    if (!room || room.watchers.size >= 4) return null;
    room.watchers.add(tell);
    if (room.view) tell(room.view);
    return () => room.watchers.delete(tell);
  }
}
