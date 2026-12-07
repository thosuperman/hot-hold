import { Redis } from "ioredis";

export interface FloorLock {
  sessionId: string;
  holder: string;
  token: string;
  acquiredAtMs: number;
  expiresAtMs: number;
}

export interface FloorControlStore {
  acquireFloor(sessionId: string, holder: string, ttlMs: number): Promise<FloorLock | null>;
  releaseFloor(sessionId: string, token: string): Promise<boolean>;
  forceReleaseFloor(sessionId: string): Promise<void>;
  getFloorHolder(sessionId: string): Promise<FloorLock | null>;
  claimCallbackKey(key: string, ttlMs: number): Promise<boolean>;
  close(): Promise<void>;
}

export class InMemoryFloorControlStore implements FloorControlStore {
  private readonly locks = new Map<string, FloorLock>();
  private readonly callbackKeys = new Map<string, number>();

  async acquireFloor(
    sessionId: string,
    holder: string,
    ttlMs: number
  ): Promise<FloorLock | null> {
    const now = Date.now();
    const existing = this.locks.get(sessionId);
    if (existing && existing.expiresAtMs > now) {
      return null;
    }

    const lock: FloorLock = {
      sessionId,
      holder,
      token: `${holder}:${now}:${Math.random().toString(36).slice(2, 10)}`,
      acquiredAtMs: now,
      expiresAtMs: now + ttlMs
    };
    this.locks.set(sessionId, lock);
    return lock;
  }

  async releaseFloor(sessionId: string, token: string): Promise<boolean> {
    const existing = this.locks.get(sessionId);
    if (!existing || existing.token !== token) {
      return false;
    }
    this.locks.delete(sessionId);
    return true;
  }

  async forceReleaseFloor(sessionId: string): Promise<void> {
    this.locks.delete(sessionId);
  }

  async getFloorHolder(sessionId: string): Promise<FloorLock | null> {
    const existing = this.locks.get(sessionId);
    if (!existing) return null;
    if (existing.expiresAtMs <= Date.now()) {
      this.locks.delete(sessionId);
      return null;
    }
    return existing;
  }

  async claimCallbackKey(key: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const expires = this.callbackKeys.get(key);
    if (expires && expires > now) {
      return false;
    }
    this.callbackKeys.set(key, now + ttlMs);
    return true;
  }

  async close(): Promise<void> {
    this.locks.clear();
    this.callbackKeys.clear();
  }
}

const RELEASE_LOCK_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export class RedisFloorControlStore implements FloorControlStore {
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: true
    });
  }

  private floorKey(sessionId: string): string {
    return `hothold:floor:${sessionId}`;
  }

  private callbackKey(key: string): string {
    return `hothold:cb:${key}`;
  }

  async acquireFloor(
    sessionId: string,
    holder: string,
    ttlMs: number
  ): Promise<FloorLock | null> {
    const now = Date.now();
    const token = `${holder}:${now}:${Math.random().toString(36).slice(2, 10)}`;
    const payload = JSON.stringify({ holder, token, acquiredAtMs: now, expiresAtMs: now + ttlMs });

    const ok = await this.redis.set(this.floorKey(sessionId), payload, "PX", ttlMs, "NX");
    if (ok !== "OK") {
      return null;
    }

    return {
      sessionId,
      holder,
      token,
      acquiredAtMs: now,
      expiresAtMs: now + ttlMs
    };
  }

  async releaseFloor(sessionId: string, token: string): Promise<boolean> {
    const currentRaw = await this.redis.get(this.floorKey(sessionId));
    if (!currentRaw) return false;
    try {
      const parsed = JSON.parse(currentRaw) as { token?: string };
      if (parsed.token !== token) return false;
    } catch {
      return false;
    }
    const deleted = await this.redis.eval(RELEASE_LOCK_LUA, 1, this.floorKey(sessionId), currentRaw);
    return Number(deleted) === 1;
  }

  async forceReleaseFloor(sessionId: string): Promise<void> {
    await this.redis.del(this.floorKey(sessionId));
  }

  async getFloorHolder(sessionId: string): Promise<FloorLock | null> {
    const raw = await this.redis.get(this.floorKey(sessionId));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Omit<FloorLock, "sessionId">;
      return { sessionId, ...parsed };
    } catch {
      return null;
    }
  }

  async claimCallbackKey(key: string, ttlMs: number): Promise<boolean> {
    const ok = await this.redis.set(this.callbackKey(key), "1", "PX", ttlMs, "NX");
    return ok === "OK";
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

export function createFloorControlStore(redisUrl: string): FloorControlStore {
  if (redisUrl.trim()) {
    return new RedisFloorControlStore(redisUrl.trim());
  }
  return new InMemoryFloorControlStore();
}
