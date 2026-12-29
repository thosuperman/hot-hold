# Architecture

![One call, two rooms](../media/architecture.png)

One caller, one Twilio ConversationRelay connection, three voices: narrator, Victoria and Greg.

| Part | File | Job |
|---|---|---|
| Rules | `src/engine/game.ts` | Decides who speaks next and what the line must achieve. Owns offers, trust, suspicion, secrets and endings |
| Case file | `src/engine/scenario.ts` | Builds a random but repeatable case from a seed |
| Memory | `src/engine/ledger.ts` | Append-only record of statements, with exact quotes and the contradiction rules |
| Fast reading | `src/engine/interpreter.ts` | Word rules. Instant, and the only way to say a binding "yes" |
| Close reading | `src/dialogue/reader.ts` | Six small model questions in parallel: five kinds of claim, and what the player wants. A seventh looks for a clash with anything said earlier. Nobody is accused until a second reading of both sentences agrees |
| Words | `src/dialogue/writer.ts` | Asks the model to phrase one line, given only what that character has heard |
| Output check | `src/dialogue/guard.ts` | Checks each sentence before it is spoken. Falls back to an authored line |
| Call | `src/session/call-session.ts` | Hold, interruptions, voices, writing ahead and silence |
| Entry | `src/session/relay-gateway.ts` | Tokens, signatures, limits, cleanup and run reports |
| Live page | `src/session/rooms.ts` | Links a browser to its own call, with an id that works once |

## How the fake hold works

The audio connection never changes. Pressing star tells the app to:

1. stop the current line and keep only the part that was heard;
2. ask Twilio to report only the keypad while the characters speak;
3. drop any transcript that still arrives, before it reaches the game;
4. start the private conversation.

Speech that began during hold can be transcribed after the caller returns, so that is dropped too. `Game.onPlayer` also throws if it is called during hold.

A sentence spoken just before star may be lost if its transcript arrives after the key press. We chose losing a sentence over leaking one.

## One owner of the floor

`CallSession.generation` rises each time something takes the floor. Work started under an older number stops before it can speak. Private talk comes from a finite queue of at most eight lines, and the last one always returns the call to public.

## Fast enough to be funny

- **Writing ahead:** the first private line is prepared while the player is still talking. Each later line is written while the one before it plays.
- **Interruptions:** Twilio stops a voice once it has recognised words. Media Streams sends us a copy of the caller's audio, a small detector hears speech after about 0.1 s, and 0.1 s of silence makes Twilio drop the line.
- **Second look:** small talk waits up to 0.9 s for the close reading. If the sentence turns out to be a lie, an offer or an accusation, a better reply replaces the first one before anything is heard.

## Knowledge

Each line in the transcript lists who heard it. A character's prompt is built from `Game.heardBy(character)` and nothing else. The fact behind a secret enters a prompt only on the line where the rules schedule it, and only for a character who knows it.

## Voices

ElevenLabs voices, through ConversationRelay. We also tried Deepgram Aura-2 on a real call. ConversationRelay can only play it as an audio file per sentence, and that took 1.0 to 1.2 s to start, against 0.2 s (medians of four or five tries).
