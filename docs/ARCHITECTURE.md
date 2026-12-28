# Architecture

One caller, one Twilio ConversationRelay connection, three voices (narrator, Victoria, Greg).

```
Phone -> Twilio number -> POST /webhooks/voice -> TwiML <ConversationRelay>
Phone <-> Twilio (speech to text, text to speech, keypad) <-> wss /ws/relay/<token>
                                                               |
                                                          CallSession   who has the floor, hold, timing
                                                          /    |    \
                                                       Game  Writer  Guard
                                                      rules  words   output check
```

| Part | File | Job |
|---|---|---|
| Rules | `src/engine/game.ts` | Decides who speaks next and what the line must achieve. Owns offers, trust, suspicion, secrets and endings. |
| Case file | `src/engine/scenario.ts` | Builds a random but repeatable case from a seed. |
| Ledger | `src/engine/ledger.ts` | Append-only record of statements, with exact quotes, and the contradiction rules. |
| Player reading | `src/engine/interpreter.ts` | Rule-based reading of the player's sentence. The only input that can change the game. |
| Words | `src/dialogue/writer.ts` | Asks the model to phrase one line, given only what that character has heard. |
| Output check | `src/dialogue/guard.ts` | Checks each sentence before it is spoken. Falls back to an authored line. |
| Call | `src/session/call-session.ts` | Fake hold, interruptions, voice choice, lookahead and silence. |
| Entry | `src/session/relay-gateway.ts` | Tokens, signatures, limits, cleanup and run reports. |

## How fake hold works

The audio connection never changes. Pressing star tells the app to:

1. stop the current line and keep only the part that was heard;
2. ask Twilio to report only keypad input while characters speak;
3. discard any transcript that still arrives, before it reaches the game;
4. start the private conversation.

Speech that began during hold can be transcribed after the caller returns. The app tracks when the caller started speaking and drops that transcript too. `Game.onPlayer` also throws if it is called during hold.

A sentence spoken just before star may be dropped if its transcript arrives after the key press. We chose losing a sentence over leaking one.

## One owner of the floor

`CallSession.generation` rises each time something takes the floor. Work started under an older number stops before it can speak. Private talk comes from a finite queue of at most eight lines, the last of which always returns the call to public.

## Knowledge

Each line in the transcript lists who heard it. A character's prompt is built from `Game.heardBy(character)` and nothing else. The fact behind a secret enters a prompt only on the line where the rules schedule it, and only for a character who knows it.

## Fallbacks

The earlier conference design and the Media Streams design remain in the repository. See [ARCHITECTURE_CONFERENCE.md](ARCHITECTURE_CONFERENCE.md). Select one with `AUDIO_ROUTING_MODE`. They use the older game code in `src/game` and `src/npc`.
