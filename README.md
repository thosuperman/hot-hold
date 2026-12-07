# Hot Hold

**Never trust the hold music.**

Hot Hold is a voice-first interactive dark comedy built for the Twilio Voice AI Hackathon (Track 2: The Voice-First NPC). You dial into a live final-round job interview with two AI interviewers — **Victoria** (Hiring VP) and **Greg** (Principal Engineer) — press `*` to trigger a **fake hold** (`Muted=true` while continuing to hear them conspire behind your back), then unmute mid-sentence to confront them with what you overheard.

## Current Phase

- **Section 1 (Repository Setup):** Complete (MIT license, modular TypeScript architecture, `.env.example`, required `docs/`, automated test suite).
- **Section 2 (Phase 1 Technical Validation Harness — Gates H1–H6):** Harness implemented and verified by automated tests; **live PSTN + WebRTC verification requires Twilio credentials and physical handsets** (see [`docs/POC_RESULTS.md`](docs/POC_RESULTS.md) and [`docs/TEST_EVIDENCE.md`](docs/TEST_EVIDENCE.md)).

## Architecture Overview

Core subsystems are strictly decoupled under `src/`:

- `src/telephony/` — Twilio REST adapter (`To=app:AP...` 1-CPS staggered joins, `Muted=true/false`, WebRTC `AccessToken`, conference cleanup), TwiML builders, `X-Twilio-Signature` validation, and idempotency guards.
- `src/audio-routing/` — Swappable routing adapters:
  - `conference-mute-adapter.ts`: Primary `<Dial hangupOnStar="true"><Conference beep="false" endConferenceOnExit="false">` + REST `Muted=true/false` path.
  - `media-streams-fallback.ts`: Fallback A single-leg bidirectional `<Connect><Stream>` with native RFC 2833 `*` DTMF events, inbound µ-law frame gating, and `clear`/`mark` barge-in.
  - `whisper-wire-seam.ts`: Architectural seam preserving final fallback compatibility without building a second product.
- `src/floor-control/` — Redis-backed (`ioredis`) and in-memory atomic speaker mutex (`FloorControlStore`) + backend text-bus `TurnManager` (hard turn cap, 30s safety timeout, `StopSpeaking` + duration fallback timer).
- `src/npc/` — Isolated `CharacterMemory` (`public_transcript` vs `[CALLER ON HOLD — CALLER CANNOT HEAR THIS]` private transcript), typed `ConversationRelay` protocol, and `NpcOrchestrator`.
- `src/game/` — Deterministic `GameStateMachine` (randomized secrets, suspicion meter, confrontation scoring, 4 endings), `SessionGuardrails` (concurrency, duration, daily spend cap), and the *Final Round at Apex Corp* scenario (`scenario-apex.ts`).
- `src/poc/` — Gate H1–H6 telemetry collector (`telemetry.ts`) + browser WebRTC dialer (`public/poc/index.html`).

## Quick Start

```bash
npm install
cp .env.example .env
# Fill in Twilio credentials and PUBLIC_BASE_URL in .env

npm run typecheck
npm test
npm run dev
```

When running locally with a tunnel (`ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`):

- Health check: `GET /health`
- Browser WebRTC PoC dialer: `GET /poc`
- Twilio Voice webhook (PSTN): `POST /webhooks/voice`
- Twilio TwiML App webhook (`To=app:AP...` + WebRTC): `POST /webhooks/twiml-app`
- Gate H1–H6 session telemetry: `GET /api/poc/sessions/:sessionId/metrics`

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Module boundaries, telephony topology, fallback architecture, and security controls.
- [`docs/POC_RESULTS.md`](docs/POC_RESULTS.md) — Gates H1–H6 verification matrix (strictly distinguishing doc-verified, automated-test-verified, real-Twilio-verified, and requires-human-verification).
- [`docs/TEST_EVIDENCE.md`](docs/TEST_EVIDENCE.md) — Automated test suite results and exact live-call execution protocol for Gates H1–H6.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Local tunnel + Twilio Console setup and production deployment guide.
- [`docs/DEVPOST_SUBMISSION.md`](docs/DEVPOST_SUBMISSION.md) — Hackathon submission package template.
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — Running milestone log.

## License

MIT — see [`LICENSE`](LICENSE).
