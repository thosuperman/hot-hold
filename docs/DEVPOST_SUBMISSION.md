# Hot Hold — Devpost Hackathon Submission Package

*Prepared for Twilio Voice AI Hackathon (`https://twilio.devpost.com/`), Track 2: The Voice-First NPC. Sections marked `[Pending Phase 2 / Live Verification]` will be populated after Gates H1–H6 pass and Phase 2 completes.*

---

## Project Title
**Hot Hold**

## Tagline
**Never trust the hold music.**

## Inspiration
Everyone has wondered what people say the second you put them on hold — and call-center lore is full of people muting their mic instead of hitting true hold. Hot Hold turns that universal telephony instinct into a real-time interactive dark comedy game that could only feel this natural over a live phone call.

## What It Does
You dial a real US phone number (or click **Call Now** in the browser) for your final-round job interview at **Apex Corp** with **Victoria** (Hiring VP) and **Greg** (Principal Engineer). Press `*` at any moment to trigger a **fake hold**: your mic is muted while you continue hearing Victoria and Greg drop their corporate masks and plot behind your back. Press `*` again to unmute mid-sentence, confront them with their own secrets, manage their rising Suspicion Meter, and steer the call to one of four deterministic endings.

## How We Built It
- **Telephony & Audio Routing:** Twilio Programmable Voice `<Dial hangupOnStar="true"><Conference>` + 2× `To=app:AP...` ConversationRelay AI legs (with a Media Streams `<Connect><Stream>` Fallback A adapter).
- **Floor Control & Orchestration:** Redis-backed atomic speaker mutex (`TurnManager`), backend text-bus AI-to-AI routing during fake hold, and isolated per-character memory (`public_transcript` vs `[CALLER ON HOLD — CALLER CANNOT HEAR THIS]`).
- **Deterministic Game Engine:** Server-side `GameStateMachine` managing randomized hidden secrets, suspicion scoring, alliance fracture, and four deterministic endings, wrapped in concurrency, duration, and daily spend guardrails.

## Challenges We Ran Into
- `[Pending Live Gate H2 Results]` — Documenting empirical PSTN `hangupOnStar="true"` behavior while `Muted=true`, leave/rejoin latency, and AI-to-AI floor control tuning.

## Accomplishments We're Proud Of
- Clean, modular TypeScript architecture separating telephony, audio routing, floor control, NPC orchestration, and game state from day one.
- `[Pending Phase 2]`

## What We Learned
- `[Pending Live Gates H1–H6 & Phase 2]`

## What's Next
- Additional scenarios on the same reusable engine (e.g., Hotel Reception, Cancel My Subscription).

## Technology Stack
- TypeScript, Node.js, Express, WebSockets (`ws`)
- Twilio Programmable Voice (`<Conference>`, `To=app:AP...`, `<ConversationRelay>`, `<Stream>`, `@twilio/voice-sdk`)
- Redis (`ioredis`)
- Vitest

## Links & Assets
- **Public Repository:** `[Pending flip back to public / submission]` (`https://github.com/thosuperman/hot-hold`)
- **Live Demo URL:** `[Pending Phase 2 Deployment]`
- **Real Testing Phone Number:** `[Pending Twilio Provisioning]`
- **Demo Video (< 3 minutes):** `[Pending Live Call Recording — must show fake-hold interaction in first 10–15 seconds]`
- **Screenshots & Storyboard:** `[Pending Phase 2 Web Experience]`
