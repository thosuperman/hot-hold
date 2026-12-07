# Hot Hold — System Architecture

## 1. Design Principles

1. **Telephony-first gameplay:** The fake-hold mechanic (`Muted=true` while continuing to hear two AI participants conspire, then unmuting mid-sentence) is implemented at the telephony media-routing layer rather than faked in a browser-only audio widget.
2. **Strict module boundaries:** Telephony, audio routing, floor control, NPC orchestration, character memory, game state, scenario definitions, and observability live in separate modules so fallback pivots do not require rewriting the game engine.
3. **Deterministic game progression:** LLM/scripted dialogue never controls win/loss outcomes directly; a server-side `GameStateMachine` owns secret discovery, suspicion scoring, alliance state, and deterministic ending resolution.
4. **Abuse & budget safety:** Every entry point enforces concurrency limits, call duration caps, daily spend caps, Twilio webhook signature verification, signed WebSocket tokens, and automatic conference cleanup on caller hangup.

## 2. Module Map

```text
src/
├── config.ts                        # Zod-validated environment configuration & guardrails
├── index.ts                         # Process entry point & graceful shutdown
├── server.ts                        # HTTP + WebSocket server wiring
├── observability/
│   └── logger.ts                    # Privacy-conscious structured JSON logger (redacts tokens & E.164 PII)
├── telephony/
│   ├── types.ts                     # TelephonyAdapter interface & webhook types
│   ├── twiml-builder.ts             # Conference, ConversationRelay, Media Streams, and reject TwiML
│   ├── twilio-adapter.ts            # Twilio REST API wrapper (1-CPS stagger, Mute, cleanup, WebRTC JWT)
│   └── webhook-security.ts          # X-Twilio-Signature validation, HMAC WS tokens, idempotency guard
├── audio-routing/
│   ├── types.ts                     # Swappable AudioRoutingAdapter interface
│   ├── conference-mute-adapter.ts   # Primary Hot Hold Conference adapter (hangupOnStar + REST Muted)
│   ├── media-streams-fallback.ts    # Fallback A: single-leg bidirectional <Connect><Stream>
│   └── whisper-wire-seam.ts         # Final fallback architectural seam (Coaching=true -> false)
├── floor-control/
│   ├── store.ts                     # RedisFloorControlStore (Lua atomic release) + InMemoryFloorControlStore
│   └── turn-manager.ts              # Backend text-bus Director (speaker mutex, turn cap, 30s safety cap)
├── npc/
│   ├── conversation-relay.ts        # Typed ConversationRelay WebSocket protocol messages
│   ├── memory.ts                    # Isolated CharacterMemory (public vs private_hold transcript)
│   └── orchestrator.ts              # ConversationRelay WS handler, H1 gating, H3 truncation, H4 text-bus
├── game/
│   ├── scenario-apex.ts             # Scenario #1: Final Round at Apex Corp (Victoria + Greg)
│   └── state-machine.ts             # Deterministic GameStateMachine & SessionGuardrails
└── poc/
    └── telemetry.ts                 # Gate H1-H6 latency, isolation, and stability telemetry collector
```

## 3. Primary Audio-Routing Architecture (`AUDIO_ROUTING_MODE=conference`)

```text
PSTN (+1 US Number) / WebRTC (@twilio/voice-sdk)
        │
        ▼
POST /webhooks/voice
  └─► <Dial hangupOnStar="true" action="/webhooks/toggle-hold?session=...">
        <Conference beep="false" endConferenceOnExit="false" muted="false"
                    statusCallback="/webhooks/conference-events?session=...">
        │
        ├─► Staggered >=1.1s (1 CPS safe): POST /Participants To=app:AP...?role=npc_a
        │     └─► POST /webhooks/twiml-app -> <Connect><ConversationRelay url="wss://.../ws/conversation-relay?token=...">
        └─► Staggered >=1.1s (1 CPS safe): POST /Participants To=app:AP...?role=npc_b
              └─► POST /webhooks/twiml-app -> <Connect><ConversationRelay url="wss://.../ws/conversation-relay?token=...">
```

### Critical Twilio Conference Rules Enforced
- **Never use `Hold=true`:** `Hold=true` removes the caller from the conference audio mix and plays `HoldUrl`, breaking eavesdropping. Hot Hold exclusively uses `Muted=true/false`.
- **First-participant `statusCallback`:** Twilio honors `statusCallback` and `statusCallbackEvent` only from the first participant to join, so they are attached on initial human join and omitted on `hangupOnStar` rejoins.
- **`hangupOnStar="true"` safety:** `beep="false"` suppresses join/leave tones and `endConferenceOnExit="false"` ensures pressing `*` does not terminate the conference. Actual caller hangup (`CallStatus=completed`) triggers `POST /Conferences/{Sid} Status=completed` cleanup.
- **No `unmute` event:** Twilio emits `participant-mute` with `Muted=true` or `Muted=false` for both transitions; `ConferenceMuteAdapter.handleConferenceEvent` reconciles local state against `event.muted`.

### Backend Text-Bus AI-to-AI Director (`TurnManager`)
During `FAKE_HOLD`:
1. Both ConversationRelay legs receive `{ type: "config", interruptible: "none", reportInputDuringAgentSpeech: "none" }`.
2. Any unexpected inbound `prompt` frames while `humanMuted=true` are logged as Gate H1 bleed and discarded.
3. `TurnManager` acquires an atomic per-session floor lock (`FloorControlStore`), dispatches one NPC turn over the backend text bus into both characters' isolated memories, and sends TTS tokens only to the speaking leg.
4. Floor advances strictly on Conference `participant-speech-stop` (with a duration fallback timer), bounded by `MAX_HOLD_TURNS` and `HOLD_SAFETY_TIMEOUT_MS` (30s).

## 4. Technical Fallback Architecture

### Fallback A: Single-Leg Bidirectional Media Streams (`AUDIO_ROUTING_MODE=media-streams-fallback`)
If live PSTN testing fails **Gate H2** (`hangupOnStar="true"` does not fire while `muted="true"` on real PSTN handsets):
- Flip `AUDIO_ROUTING_MODE=media-streams-fallback`.
- Human connects directly to `<Connect><Stream url="wss://.../ws/media-stream?token=...">`.
- Twilio delivers native RFC 2833 `{ "event": "dtmf", "dtmf": { "digit": "*" } }` JSON frames for all keys with **0 ms leave/rejoin gap**.
- `MediaStreamsFallbackAdapter` drops inbound 8 kHz mono `audio/x-mulaw` frames while `humanMuted=true`, keeps outbound NPC TTS streaming uninterrupted, and emits `{ "event": "clear" }` on unmute for immediate barge-in.
- Trade-off: lower Twilio media cost (~$0.0044/min vs ~$0.14/min for 2× ConversationRelay), but requires wiring BYO STT (Deepgram) + TTS (ElevenLabs) + software audio mixing in Phase 2.

### Final Fallback: WhisperWire Seam (`src/audio-routing/whisper-wire-seam.ts`)
If both Hot Hold architectures prove unreliable in live telephony tests, the `AudioRoutingAdapter` boundary allows swapping to WhisperWire's `Coaching=true -> false` topology while reusing ~80–85% of the engine (telephony entry, `app:AP...` legs, Redis floor control, isolated character memory, and game state machine).

## 5. Security & Reliability Controls

- **Webhook signature validation:** `createTwilioSignatureMiddleware` verifies `X-Twilio-Signature` using `twilio.validateRequest` against `PUBLIC_BASE_URL + req.originalUrl`.
- **WebSocket authentication:** Every `/ws/conversation-relay` and `/ws/media-stream` upgrade requires a short-lived HMAC-SHA256 token verified with `crypto.timingSafeEqual`.
- **Idempotency:** Conference webhooks are deduplicated via `FloorControlStore.claimCallbackKey` (`ConferenceSid + SequenceNumber + StatusCallbackEvent + CallSid`).
- **Session isolation & guardrails:** `SessionGuardrails` enforces `MAX_CONCURRENT_SESSIONS`, `MAX_CALL_DURATION_SECONDS`, and `DAILY_SPEND_CAP_USD`. Public API snapshots never expose undiscovered secrets or hidden NPC prompts.
