# Hot Hold — Deployment Guide

## 1. Local Development & Phase 1 PoC Tunnel

For Phase 1 live telephony validation (Gates H1–H6), run the Node.js server locally behind an HTTPS/WSS tunnel:

```bash
npm install
cp .env.example .env
# Populate Twilio credentials and PUBLIC_BASE_URL
npm run dev
```

Expose port `3000` with either `ngrok` or Cloudflare Tunnel:

```bash
# Option A: ngrok
ngrok http 3000

# Option B: cloudflared
cloudflared tunnel --url http://localhost:3000
```

Copy the resulting `https://...` URL into `PUBLIC_BASE_URL` in `.env`, restart `npm run dev`, and point:
- Twilio Phone Number Voice webhook → `POST https://<PUBLIC_BASE_URL>/webhooks/voice`
- Twilio Phone Number Status Callback → `POST https://<PUBLIC_BASE_URL>/webhooks/call-status`
- Twilio TwiML Application Voice Request URL → `POST https://<PUBLIC_BASE_URL>/webhooks/twiml-app`

## 2. Production Deployment (Hackathon-Friendly Target)

Recommended production target: **Fly.io** or **Render** (single always-warm Node.js 20+ container with native WebSocket support + managed Redis for `REDIS_URL`).

### Build & Run Commands
```bash
npm ci
npm run build
NODE_ENV=production node dist/index.js
```

### Required Production Environment Variables
- `NODE_ENV=production`
- `PORT=3000` (or platform-assigned port)
- `PUBLIC_BASE_URL=https://<your-production-domain>`
- `WS_AUTH_SECRET=<32+ byte random hex>`
- `VALIDATE_TWILIO_SIGNATURE=true`
- `REDIS_URL=redis://<host>:<port>` (required for multi-instance floor control and callback deduplication)
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY`, `TWILIO_API_SECRET`, `TWILIO_TWIML_APP_SID`, `TWILIO_PHONE_NUMBER`
- `MAX_CONCURRENT_SESSIONS`, `MAX_CALL_DURATION_SECONDS`, `DAILY_SPEND_CAP_USD`

> **Note:** No paid cloud infrastructure has been provisioned automatically. Provisioning a live host or purchasing a Twilio number requires explicit user authorization and credentials.
