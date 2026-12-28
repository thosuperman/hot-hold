import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import twilio from "twilio";
import type { AppConfig } from "../config.js";

export interface WsTokenPayload {
  sessionId: string;
  role: "npc_a" | "npc_b" | "media_stream" | "caller";
  exp: number;
}

export function signWsToken(
  payload: Omit<WsTokenPayload, "exp">,
  secret: string,
  ttlSeconds = 600
): string {
  const fullPayload: WsTokenPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyWsToken(token: string, secret: string): WsTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(encoded)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as WsTokenPayload;
    if (!parsed.sessionId || !parsed.role || typeof parsed.exp !== "number") {
      return null;
    }
    if (parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function buildExternalWebhookUrl(req: Request, publicBaseUrl: string): string {
  const base = publicBaseUrl.replace(/\/+$/, "");
  return `${base}${req.originalUrl}`;
}

export function createTwilioSignatureMiddleware(config: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!config.VALIDATE_TWILIO_SIGNATURE) {
      next();
      return;
    }

    if (!config.TWILIO_AUTH_TOKEN) {
      res.status(503).json({
        error: "TWILIO_AUTH_TOKEN is required when VALIDATE_TWILIO_SIGNATURE=true"
      });
      return;
    }

    const signature = req.header("x-twilio-signature") ?? "";
    if (!signature) {
      res.status(403).json({ error: "Missing X-Twilio-Signature header" });
      return;
    }

    const url = buildExternalWebhookUrl(req, config.PUBLIC_BASE_URL);
    const params =
      req.body && typeof req.body === "object"
        ? (req.body as Record<string, string>)
        : {};

    const valid = twilio.validateRequest(
      config.TWILIO_AUTH_TOKEN,
      signature,
      url,
      params
    );

    if (!valid) {
      res.status(403).json({ error: "Invalid Twilio webhook signature" });
      return;
    }

    next();
  };
}

export class IdempotencyGuard {
  private readonly seen = new Map<string, number>();

  constructor(private readonly ttlMs = 120_000) {}

  /**
   * Returns true if this key is fresh (not seen within ttlMs), false if duplicate.
   */
  claim(key: string, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    if (this.seen.has(key)) {
      return false;
    }
    this.seen.set(key, nowMs + this.ttlMs);
    return true;
  }

  private prune(nowMs: number): void {
    for (const [k, expiresAt] of this.seen.entries()) {
      if (expiresAt <= nowMs) {
        this.seen.delete(k);
      }
    }
  }
}
