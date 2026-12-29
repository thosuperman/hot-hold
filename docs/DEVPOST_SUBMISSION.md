# Devpost submission

Copy for https://twilio.devpost.com/, Track 2: The Voice-First NPC. Anything in `<angle brackets>` does not exist yet.

## Title

Hot Hold

## Tagline

Never trust the hold music. Put two AI interviewers on hold and hear what they really think of you.

## Short description

A comedy game you play by phone. Two AI characters interview you for a job. Press star and they think they're on hold, so they talk about you. You hear every word. Press star again, and use it.

## Inspiration

Everyone has wondered what people say about them after "can you hold for a second?"

Phone calls run on trust in that little click. When you're on hold, nobody is listening. We wanted to break that one rule and see what happens. It turns out you get a comedy, a negotiation and a spy story in four minutes, with no screen at all.

## What it does

You're in the final interview at Apex Corp. Victoria is the hiring director, all charm. Greg is the engineering manager, and he hasn't slept.

Press star and they believe the line is on hold. Now they talk about you: the odd thing you just said, the nickname they've picked, the salary they're hiding. Come back too early and you miss the secret. Stay too long and they act without you.

Press star again and use what you know. Ask a clever question and Victoria scrambles. Say too much and they realise you were listening, so next time they plant a lie to catch you.

- **They remember.** Say you love weekends, then say you never work them, and Victoria quotes both sentences back to you.
- **They don't share a brain.** What Greg mutters while Victoria is out of the room, Victoria doesn't know.
- **You decide the ending.** There are ten, from The Dream Offer to Busted. You can win the job, turn it down, win Greg over, or take his job.
- **It changes every time.** Secrets, salaries, motives and traps are dealt again for each call.

In the browser, a live page shows captions, your notebook and, after the call, everything they said while you were "on hold".

## Why it's a game, and why it has to be a voice

There's no menu and no "right" sentence. Winning takes listening, timing and nerve. The rules live in ordinary code: what each side knows, what's on the table, how suspicious they are. The AI gives the characters their words, never the outcome. You can't talk the model into a win.

In a text chat, being on hold means nothing. On a phone, everybody knows exactly what it means.

## How we built it

- **Twilio ConversationRelay** carries the whole game on one call: speech recognition, three voices, the star key and interruptions.
- **The hold is a game rule.** The audio never moves. Our server drops the player's speech before anything can read it, and lets the characters talk to each other. That's why switching takes well under a second.
- **Twilio Media Streams** sends a copy of the player's audio to a small speech detector, so characters stop talking sooner when you cut in.
- **Twilio Voice SDK** lets anyone play from the browser, with no account.
- **Claude Haiku 5.5** writes the lines. Each character gets a separate prompt, with only what that character has heard. Six small parallel questions work out what the player claimed and wants. A second check has to agree before a character calls the player a liar.
- **A plain TypeScript rules engine** owns the secrets, the offer, the memory and the endings. A deal closes only after the terms are read out and the player says yes.
- **An output check** tests each sentence for secrets and false promises before it is spoken.

Voices are by ElevenLabs and speech recognition is Deepgram Flux, both through ConversationRelay.

## Challenges

- **Our first design was wrong.** We planned a conference with separate AI participants. One connection with a strict "who has the floor" rule turned out simpler and faster, so we deleted the rest.
- **Comedy needs timing.** The first private line is written while you're still talking, so it's ready when you press star.
- **Interruptions were slow.** From Japan to a US server, a character took 1.2 to 1.7 seconds to stop. With our own speech detector the median is about 0.5 seconds. Our target was 0.7 seconds for 95% of interruptions, and we measured 0.75.
- **People don't talk in keywords.** Simple word rules caught 3 lies out of 10 on real calls, and accused honest callers 3 times. Reading for meaning caught 38 of 50 over five later sets of new calls, and 9 of 10 in the latest set, with 2 wrong accusations in all. A character now has to get a second opinion before accusing anyone.

## Accomplishments

- A fake hold that feels instant: 30 out of 30 switches worked in each of two real calls.
- Two characters with separate knowledge, enforced in code and covered by tests.
- Private talk that picks up on what you actually said. It did so in every scored test call.
- We publish what missed its target, next to what passed.

## What we learned

- The funniest moments come from the player. The game's job is to set them up and remember them.
- Let the model be charming and let code be strict.
- Test on real calls early. Silent microphones, late events and half-heard sentences never showed up in our simulator.

## What's next

- More calls to eavesdrop on: a hotel front desk, a landlord, a "cancel my subscription" line.
- A two-player version, where a friend is the one being talked about.
- Practice for real conversations. Negotiating pay is easier once you've done it with Victoria.

## Built with

twilio, conversationrelay, twilio-voice-sdk, media-streams, twiml, typescript, node.js, express, websockets, claude, elevenlabs, deepgram, aws-lightsail, caddy, vitest

## Testing instructions for judges

1. **Phone:** call <PHONE NUMBER>. **Browser:** open https://hothold.hayaix.tech and press Call now. No account or app is needed. Use headphones in the browser.
2. Press star once to skip the introduction.
3. Tell them something odd, such as "I got fired from my last job by a horse."
4. Press star. Listen until you hear a secret.
5. Press star again. Ask about the secret, but don't say how you know.
6. Ask for more money and free weekends. When they read out the terms, say "yes".

To see the memory at work, say "I love working weekends" and later "I never work weekends."

A call lasts three to five minutes. If the line is busy, try again in a minute: a daily limit protects the running cost.

## Links

- Play: https://hothold.hayaix.tech
- Code: https://github.com/thosuperman/hot-hold
- Video: https://youtu.be/lnVV-RIQmnE

## Images

| Use | File |
|---|---|
| Cover, 3:2 | `media/cover.png` |
| Video thumbnail, 16:9 | `media/thumbnail.png` |
| Diagram | `media/architecture.png` |
| Characters | `media/characters.png` |
| Logo | `media/logo.png` |
| Screenshots | `media/screenshots/` |
| Video source | `media/src/video/` |

## Disclosures

- The project was started and built during the submission period.
- Both characters are AI and fictional, and the call says so at the start. Apex Corp is invented.
- Calls are not recorded.
- Code and artwork are MIT. The fonts are under the SIL Open Font License.
- The test calls behind these numbers used synthetic caller voices. So does the demo video, and it says so on screen: it is one live Twilio call placed from a browser, cut for time. The caller is a computer voice with an opening line we wrote and most of the rest improvised by a second AI as the call went along. Victoria and Greg heard it through ConversationRelay and answered live. Nothing they say was recorded in advance or edited in from another call.
