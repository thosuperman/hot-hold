import express from "express";
import http from "node:http";
import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import {
  createTwilioSignatureMiddleware,
  IdempotencyGuard,
  signWsToken,
  verifyWsToken
} from "../src/telephony/webhook-security.js";

describe("webhook-security", () => {
  it("signs and verifies WebSocket tokens and rejects tampered or expired tokens", () => {
    const secret = "test-secret-key-123456";
    const token = signWsToken({ sessionId: "hh-1", role: "npc_a" }, secret, 60);
    const verified = verifyWsToken(token, secret);
    expect(verified).not.toBeNull();
    expect(verified?.sessionId).toBe("hh-1");
    expect(verified?.role).toBe("npc_a");

    // Wrong secret
    expect(verifyWsToken(token, "wrong-secret-key-123456")).toBeNull();

    // Tampered token
    expect(verifyWsToken(`${token}x`, secret)).toBeNull();

    // Expired token
    const expired = signWsToken({ sessionId: "hh-1", role: "npc_a" }, secret, -10);
    expect(verifyWsToken(expired, secret)).toBeNull();
  });

  it("validates Twilio X-Twilio-Signature headers accurately", async () => {
    const authToken = "test_twilio_auth_token_987654321";
    const config = loadConfig({
      NODE_ENV: "test",
      PUBLIC_BASE_URL: "https://hot-hold.example.com",
      TWILIO_AUTH_TOKEN: authToken,
      VALIDATE_TWILIO_SIGNATURE: "true"
    });

    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.post("/webhooks/voice", createTwilioSignatureMiddleware(config), (_req, res) => {
      res.status(200).json({ ok: true });
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const params = { CallSid: "CA12345", From: "+14155551234" };
      const body = new URLSearchParams(params).toString();
      const expectedSig = twilio.getExpectedTwilioSignature(
        authToken,
        "https://hot-hold.example.com/webhooks/voice",
        params
      );

      // Missing signature -> 403
      const missingRes = await fetch(`http://127.0.0.1:${port}/webhooks/voice`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body
      });
      expect(missingRes.status).toBe(403);

      // Invalid signature -> 403
      const invalidRes = await fetch(`http://127.0.0.1:${port}/webhooks/voice`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": "invalid-sig"
        },
        body
      });
      expect(invalidRes.status).toBe(403);

      // Valid signature -> 200
      const validRes = await fetch(`http://127.0.0.1:${port}/webhooks/voice`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": expectedSig
        },
        body
      });
      expect(validRes.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("deduplicates repeated callback keys within TTL", () => {
    const guard = new IdempotencyGuard(1000);
    expect(guard.claim("ev-1", 100)).toBe(true);
    expect(guard.claim("ev-1", 500)).toBe(false);
    expect(guard.claim("ev-1", 1200)).toBe(true);
  });
});
