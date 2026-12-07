# Hot Hold — Test Evidence & Live Call Execution Guide

## 1. Automated Test Suite Evidence (`Verified by automated tests`)

Executed locally on Node `v24.22.3` with `vitest@2.1.9` and strict `tsc --noEmit`:

- **Typecheck (`npm run typecheck`):** PASS (0 errors)
- **Build (`npm run build`):** PASS (0 errors)
- **Automated Tests (`npm test`):** **8 test files passed, 23 tests passed (0 failed)**

| Test File | Scope Verified (Automated — Local/Mocked Telephony) | Result |
|---|---|---|
| `tests/twiml-builder.test.ts` | `<Dial hangupOnStar="true">`, `<Conference beep="false" endConferenceOnExit="false" muted="true/false">`, first-participant `statusCallback`, `<ConversationRelay>`, `<Connect><Stream>` fallback, reject TwiML | 5/5 PASS |
| `tests/webhook-security.test.ts` | HMAC-SHA256 WS token signing/expiry/tamper rejection, Twilio `X-Twilio-Signature` validation (missing/invalid/valid), callback idempotency TTL | 3/3 PASS |
| `tests/conference-routing.test.ts` | `hangupOnStar` enter + exit `muted="true"` toggle, leave/rejoin gap tracking, caller hangup conference cleanup, REST `Muted=true/false` toggle, `participant-mute` reconciliation | 3/3 PASS |
| `tests/media-streams-fallback.test.ts` | Fallback A RFC 2833 `*` DTMF toggle (0 ms gap), inbound 160-byte µ-law frame gating while muted, outbound audio continuity, `{ event: "clear" }` on unmute | 1/1 PASS |
| `tests/floor-control.test.ts` | Atomic floor lock acquisition/release/expiry, AI-to-AI turn alternation with 0 overlaps, `StopSpeaking` handoff, hard turn cap, 30s safety timeout | 3/3 PASS |
| `tests/conversation-relay.test.ts` | H1 muted prompt gating + bleed counter, `interruptible` config toggle, H2 AI-leg DTMF control check, H3 `utteranceUntilInterrupt` dual-memory truncation, H5 isolated belief-state prompt tagging | 1/1 PASS |
| `tests/state-machine.test.ts` | Scenario init, randomized secrets, secret discovery gating, smooth vs verbatim confrontation, suspicion meter, all 4 deterministic endings, concurrency/duration/spend guardrails | 5/5 PASS |
| `tests/poc-server.integration.test.ts` | Full HTTP + WebSocket integration across `/health`, `/webhooks/voice`, `/webhooks/toggle-hold`, `/webhooks/conference-events` deduplication, `/ws/conversation-relay` auth, `/api/poc/sessions/:id/mute`, `/api/poc/sessions/:id/metrics`, and `/ws/media-stream` Fallback A | 2/2 PASS |

> **Important:** Automated tests verify code logic, TwiML generation, webhook security, state transitions, and WebSocket protocol handling. They do **not** verify live Twilio carrier/media behavior.

---

## 2. Exact Live-Call Execution Instructions (`Requires human verification`)

Because no Twilio credentials or physical handsets are stored in this environment, run the following live PoC sequence to empirically validate **Gates H1–H6** (starting with **Gate H2**).

### Prerequisites
1. **Paid Twilio Account** (free trial accounts cannot run this PoC due to trial preamble audio, 5-call limit, and verified-number restrictions).
2. **1 US Local Twilio Phone Number** (`$1.15/mo`).
3. **1 Twilio TwiML Application** (`AP...`).
4. **1 Twilio API Key & Secret** (`SK...`) for browser WebRTC tokens.
5. **1 Public HTTPS/WSS Tunnel** (`ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`).
6. **2 Physical Phones** (1 iPhone + 1 Android) + 1 Desktop Browser (Chrome or Safari).
7. Optional: Redis instance (`REDIS_URL=redis://...`) to test Redis-backed floor control under production conditions.

### Step 1 — Start the PoC Harness Locally

```bash
cp .env.example .env
```

Edit `.env` with your live values:
- `PUBLIC_BASE_URL=https://<your-ngrok-or-cloudflared-host>`
- `WS_AUTH_SECRET=<random-32-byte-hex>`
- `TWILIO_ACCOUNT_SID=AC...`
- `TWILIO_AUTH_TOKEN=...`
- `TWILIO_API_KEY=SK...`
- `TWILIO_API_SECRET=...`
- `TWILIO_TWIML_APP_SID=AP...`
- `TWILIO_PHONE_NUMBER=+1...`
- `VALIDATE_TWILIO_SIGNATURE=true`
- `AUDIO_ROUTING_MODE=conference`

Start the server:
```bash
npm run dev
```

Verify readiness:
```bash
curl -s http://localhost:3000/health | jq
```
Confirm `"twilioCoreReady": true` and `"twilioWebRtcReady": true`.

### Step 2 — Configure Twilio Console Webhooks

1. **US Phone Number (`TWILIO_PHONE_NUMBER`) → Voice Configuration:**
   - **A call comes in:** Webhook `POST https://<PUBLIC_BASE_URL>/webhooks/voice`
   - **Call status changes:** Webhook `POST https://<PUBLIC_BASE_URL>/webhooks/call-status`
2. **TwiML Application (`TWILIO_TWIML_APP_SID`) → Voice Configuration:**
   - **Request URL:** `POST https://<PUBLIC_BASE_URL>/webhooks/twiml-app`

### Step 3 — Execute Gate H2 First (MAKE-OR-BREAK: PSTN DTMF While `Muted=true`)

1. Dial your US Twilio number from an **iPhone** (carrier PSTN), wait for Victoria's greeting (~3–4s).
2. Press `*` on the phone keypad **20 consecutive times** (alternating: 10× enter `muted=true`, 10× exit `muted=true` while muted), pausing ~2 seconds between presses.
3. Repeat from an **Android** phone (carrier PSTN).
4. Open `https://<PUBLIC_BASE_URL>/poc` in Chrome, click **Call Now (WebRTC)**, and click **Send DTMF '*' (Gate H2)** 20 times.
5. Fetch the telemetry for each session:
   ```bash
   curl -s http://localhost:3000/api/poc/sessions | jq
   curl -s http://localhost:3000/api/poc/sessions/<SESSION_ID>/metrics | jq
   ```
6. **Check PASS Criteria:**
   - `telemetry.h2.enterHoldCount >= 10` and `telemetry.h2.exitHoldWhileMutedCount >= 9` (≥19/20 total)
   - `telemetry.h2.accidentalConferenceDrops === 0`
   - `telemetry.computed.h2LeaveRejoinP95Ms <= 600`
   - Note control check `telemetry.h2.aiLegDtmfObservedWhileMuted` (expected `0`, confirming AI legs cannot be relied upon for unmute DTMF).
7. **If Gate H2 FAILS on PSTN (`exitHoldWhileMutedCount === 0`):**
   - Set `AUDIO_ROUTING_MODE=media-streams-fallback` in `.env`, restart `npm run dev`, dial in again, and press `*` 10× to verify Fallback A's native RFC 2833 `dtmf` toggle and `0 ms` gap.

### Step 4 — Execute Gates H1, H3, H4, H5, and H6

- **Gate H1 (Muted Audio Isolation):** Across 10 calls (5 PSTN + 5 WebRTC), press `*` to enter fake hold and speak loudly for 15 seconds while Victoria and Greg converse. Verify `telemetry.h1.mutedPromptBleedCount === 0` and both NPC voices remain 100% audible.
- **Gate H3 (Unmute Latency & Mid-Sentence Barge-In):** Across 10 trials, press `*` (or **Toggle REST Muted** on `/poc`) mid-NPC-sentence and immediately speak ("Wait — what's Project Glasshouse?"). Verify `h3RestMuteP95Ms <= 500`, `h3NpcReactionP95Ms <= 1500`, `interruptTruncationsSucceeded >= 9/10`, and subjective TTS stop ≤500 ms.
- **Gate H4 (Autonomous AI-to-AI Turn-Taking):** Run 10 consecutive 30s Fake Hold windows. Verify `aiOverlapCollisions === 0`, `h4InterNpcPauseP95Ms` between `500` and `1500` ms, and clean turn-cap stop 10/10.
- **Gate H5 (Isolated Context & 65s Mute Stability):** Run 2× continuous 65-second mute holds and verify `rtpTimeout64108Count === 0` and `longestContinuousMuteMs >= 65000`. Then switch `LLM_PROVIDER` to your live LLM in Phase 2 / H5 trials and run 10 confrontation checks.
- **Gate H6 (PSTN/WebRTC Parity, 1-CPS Stagger & Cost):** Run 10 call starts (5 PSTN + 5 WebRTC). Verify `cps429Errors === 0`, `bothNpcsLiveLatencyMs <= 4000`, and compare Twilio Console Usage logs against `$0.159/min` (PSTN) / `$0.154/min` (WebRTC) (±10%).
