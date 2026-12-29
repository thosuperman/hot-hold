![Hot Hold: never trust the hold music](media/cover.png)

# Hot Hold

**Never trust the hold music.**

A comedy game you play by phone. You are in a final job interview with two AI characters, Victoria and Greg. Press star to put them on hold. They think you can't hear them, so they talk about you. You hear every word. Press star again, and use it.

**Play it:** [hothold.hayaix.tech](https://hothold.hayaix.tech). No account needed. Use headphones.

**Watch it:** [the three-minute demo](https://youtu.be/lnVV-RIQmnE). It is one live call, cut for time. The caller is a computer voice.

Built for the Twilio Voice AI Hackathon, Track 2: The Voice-First NPC.

## For judges: a three-minute tour

1. Press **Call now** and allow the microphone. Press star (`*`) to skip the introduction.
2. Say something odd about yourself, such as "I once lost a chess game to a pigeon."
3. Press star. Listen to what they make of it, and wait for a secret.
4. Press star again. Ask about the secret, but don't say how you know.
5. Ask for more money and free weekends. Accept only when you like the terms.

To see the memory at work, say "I love working weekends" and later "I never work weekends."

## Why it has to be a phone call

The whole game is one rule of phone calls: when you're on hold, nobody is listening. Hot Hold breaks that rule. There is nothing to read and nothing to choose from. You listen, you interrupt, and your voice is the only controller.

## How it works

![One call, two rooms](media/architecture.png)

- **One call.** A single Twilio ConversationRelay connection carries three voices. "Hold" is a game rule, so switching takes well under a second.
- **Code decides, AI speaks.** Plain code owns the offer, the secrets, the memory and the endings. The model only finds the words.
- **Two minds.** Victoria and Greg are prompted apart, each with only what they have heard. If Greg mutters something alone, Victoria really doesn't know.
- **A real hold.** While you're on hold, your speech is dropped before anything reads it.
- **Nothing slips out.** Every sentence is checked for secrets and false promises before it is spoken.

## Run it

You need Node.js 20 or newer.

```bash
npm install
cp .env.example .env
npm run play
```

`npm run play` is a text version for the terminal. Type to speak, and enter `*` for hold. It works without any keys, using the authored lines. For real calls, see [DEPLOYMENT](docs/DEPLOYMENT.md).

```bash
npm run typecheck
npm test
```

## Read more

- [Architecture](docs/ARCHITECTURE.md)
- [Game design](docs/GAME_DESIGN.md)
- [Test evidence](docs/TEST_EVIDENCE.md), including what missed its target
- [Security and privacy](docs/SECURITY.md)
- [Costs](docs/COSTS.md)

## License

Code and artwork: MIT, see [LICENSE](LICENSE). Fonts: SIL Open Font License, see [public/site/fonts](public/site/fonts).
