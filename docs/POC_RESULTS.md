# Hot Hold — Phase 1 PoC Validation Results (Gates H1–H6)

**Baseline Spec:** December 7, 2026 Technical & Product Commit Review  
**Epistemic Standard:** Every gate below strictly distinguishes:
- **Verified by documentation**
- **Verified by automated tests** (local unit & HTTP/WebSocket integration tests — **not** live telephony)
- **Verified by real Twilio calls**
- **Requires human verification**
- **Failed or unsupported**

Simulated or mocked tests are **never** presented as real-world Twilio verification. No Twilio credentials or physical handsets are present in this build environment, so all live PSTN/WebRTC checks remain **Requires human verification** until executed using [`docs/TEST_EVIDENCE.md`](TEST_EVIDENCE.md).

---

## Gate Summary Matrix

| Gate | Assumption Tested | Objective PASS Threshold (Unchanged) | Doc-Verified | Automated-Test-Verified | Real-Twilio-Verified | Current Status |
|---|---|---|---|---|---|---|
| **H1: `Muted=true` Audio Isolation** | Human cannot be heard while muted, yet hears both AI legs clearly | **10/10 calls** (5 PSTN + 5 WebRTC): **0** human-triggered `prompt` events on either AI leg; **100%** audibility of both AI legs | Yes (`<Conference muted="true">` & Participants API `Muted=true`) | Yes (prompt gating + bleed telemetry in `conversation-relay.test.ts` & `media-streams-fallback.test.ts`) | **Pending** | **Requires human verification** |
| **H2: PSTN DTMF While `Muted=true` *(MAKE-OR-BREAK)*** | `<Dial hangupOnStar="true" action="/webhooks/toggle-hold">` fires BOTH entering AND exiting `muted="true"` | **≥95% (≥19/20)** reliable enter+exit toggle on iPhone PSTN, Android PSTN, and WebRTC `sendDigits("*")`; **0** accidental drops; leave/rejoin gap **≤600 ms p95** | **Undocumented by Twilio** (highest untested risk) | Yes (webhook state flip, rejoin gap tracking, hangup cleanup, and Media Streams Fallback A `*` DTMF in `conference-routing.test.ts`, `media-streams-fallback.test.ts`, `poc-server.integration.test.ts`) | **Pending** | **Requires human verification (Test First)** |
| **H3: Unmute Latency & Mid-Sentence Barge-In** | Fast unmute + clean mid-sentence interruption with accurate `utteranceUntilInterrupt` truncation | Unmute-to-audio **≤500 ms** (REST) / **≤700 ms** (`hangupOnStar`) p95; TTS halts **≤500 ms**; `utteranceUntilInterrupt` accurate **≥9/10**; NPC reacts **≤1.5 s p95** | Partial (`interrupt` event & `preemptible` documented; no standalone `clear` in ConversationRelay) | Yes (REST mute latency capture, `interruptible` switching, dual-memory truncation in `conversation-relay.test.ts`) | **Pending** | **Requires human verification** |
| **H4: Autonomous AI-to-AI Turn-Taking** | Backend text-bus Director prevents overlapping speech and runaway loops | **0** AI-to-AI talk-over collisions; **0** echo/STT loops; inter-NPC pause **0.5–1.5 s**; hard turn cap halts cleanly **10/10** | Yes (Conference mixes all unmuted legs; `speaker` callback documented) | Yes (atomic floor lock, 0 overlaps, `StopSpeaking` + fallback timer, turn cap, 30s safety cap in `floor-control.test.ts`) | **Pending** | **Requires human verification** |
| **H5: Isolated Context & 65s Mute Stability** | NPCs maintain "caller was on hold" belief; 65s continuous mute does not trigger RTP timeout (`64108`) | **≥9/10** in-character shock/denial + deterministic `secret_confronted` transition; **0** `64108` RTP drops at 65s | Partial (60s RTP timeout documented; muted RTP flow inferred) | Yes (isolated `CharacterMemory`, `[CALLER ON HOLD]` tagging, deterministic confrontation & `64108` telemetry hook in `state-machine.test.ts` & `conversation-relay.test.ts`) | **Pending** | **Requires human verification** |
| **H6: PSTN/WebRTC Parity, 1-CPS Stagger & Cost** | Staggered `To=app:AP...` joins avoid 1-CPS errors and match projected pricing | **0** HTTP 429/CPS errors; both NPCs live **≤4.0 s**; actual Twilio billing within **±10%** of **$0.159/min** (PSTN) / **$0.154/min** (WebRTC) | Yes (Oct 2025 `To=app:AP...` docs, 1 CPS default, US pricing rates) | Yes (staggered spawn wiring, 429 telemetry, cost guardrail calculation in `state-machine.test.ts` & `poc-server.integration.test.ts`) | **Pending** | **Requires human verification** |

---

## Live Execution Decision Tree (Post-Gate H2)

1. **If Gate H2 PASSES on iPhone PSTN, Android PSTN, and WebRTC (≥19/20 toggles, ≤600 ms p95 gap, 0 drops):**
   - Continue through Gates H1, H3, H4, H5, and H6 on `AUDIO_ROUTING_MODE=conference`.
   - Once H1–H6 pass, proceed directly to Phase 2 (full game + web experience).
2. **If Gate H2 FAILS on PSTN (`hangupOnStar="true"` is ignored while `muted="true"`):**
   - Switch `.env` to `AUDIO_ROUTING_MODE=media-streams-fallback` and immediately re-test Gate H2 using the built-in `/ws/media-stream` Fallback A handler (native RFC 2833 `*` DTMF with 0 ms gap).
   - Document the measured failure mode and latency below before expanding Fallback A with BYO STT/TTS mixing.
3. **If both Hot Hold paths fail live acceptance thresholds:**
   - Pivot the audio-routing layer via `src/audio-routing/whisper-wire-seam.ts` (`Coaching=true -> false`).

---

## Live Run Log

*No live Twilio calls have been executed yet. Record each live run's date, device (iPhone PSTN / Android PSTN / WebRTC), `AUDIO_ROUTING_MODE`, and `/api/poc/sessions/:id/metrics` JSON output here.*
