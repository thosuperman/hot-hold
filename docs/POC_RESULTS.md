# Proof of concept results

Updated 2026-12-28. Real Twilio calls were placed from a browser in Japan to the server in Virginia, with synthetic voice clips as the caller. No handset has been used and no person has listened yet.

**Architecture A works.** One ConversationRelay connection carries the narrator, both characters and the fake hold.

## Acceptance targets

| Target | Limit | Real calls | Result |
|---|---|---|---|
| Star switches the hold state | 30/30 | 30/30, in two separate calls | pass |
| Star to silence, p95 | under 1 s | 4 ms (n=28) | pass |
| Star to private talk, p95 | under 1 s | 352 ms (n=15) | pass |
| Star to return greeting, p95 | under 1 s | 794 ms (n=15), including a deliberate 600 ms pause | pass |
| Gap between characters, p95 | under 1.5 s | 188 ms (n=5) | pass, small sample |
| Barge-in by voice | under 700 ms | **1,213 to 1,672 ms (n=8)**, measured in the browser | **fail** |
| Caller speech reaching characters in hold | 0 | 0 of 2 sentences | pass, small sample |
| Private talk reacts to what was said | 9/10 | 1 of 1 | needs 9 more |
| Contradictions found | 9/10 | not tried | 10/10 in automated tests |
| False contradictions | 0 | not tried | 0/13 in automated tests |
| Knowledge leaks | 0 | none seen in one full game | 0 in 200 automated cases |
| Uncontrolled loops | 0 | 0 | pass |
| Right voice for each line | 30/30 | - | needs a listener |

Server times are measured from Twilio's own events. They leave out the network between Twilio and the caller. Barge-in was measured in the browser, so it includes the trip between Japan and the US and the time Twilio needs to detect speech.

## Earlier measurement

The first 30-switch call had a star-to-audio p95 of 1,794 ms, over the limit. Lines are now written ahead, and the pause after returning went from 1,000 to 600 ms.

## What real calls taught us

1. Speaker events look as we assumed: `{"type":"info","name":"agentSpeaking","value":"on"}`.
2. After a key press, Twilio sends `dtmf`, then `agentSpeaking off`, then `interrupt`. The late `interrupt` silenced the characters until we handled it.
3. Playback reports for a cut line can arrive after the next line was sent.
4. A completely silent browser microphone lost all 31 key presses. With faint noise, every press arrived.
5. The `language` way of switching voices works technically. `config` has not been needed.

## Next

- Bring barge-in under 700 ms. Try the Flux speech model, and measure from a US connection.
- Repeat the small samples, then test with a handset and a listener.
