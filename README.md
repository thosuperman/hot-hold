# Hot Hold

**Never trust the hold music.**

A phone game. You are in a final job interview with two artificial interviewers, Victoria and Greg. Press star to put them on hold. They think you are gone, so they talk. You hear every word. Press star again and use it.

Built for the Twilio Voice AI Hackathon, Track 2: The Voice-First NPC.

**Status:** the game runs on real Twilio calls from a browser. A phone number is not connected yet. See [POC_RESULTS](docs/POC_RESULTS.md).

## Run it

```bash
npm install
cp .env.example .env
npm run play
```

`npm run play` is a text version for the terminal. Type to speak and enter `*` for hold. For real calls, see [DEPLOYMENT](docs/DEPLOYMENT.md).

```bash
npm run typecheck
npm test
npm run poc:report
```

## How it works

Code decides what happens. The model only finds the words. Each character is prompted with only what it has heard, and every sentence is checked before it is spoken.

- [ARCHITECTURE](docs/ARCHITECTURE.md)
- [GAME_DESIGN](docs/GAME_DESIGN.md)
- [TEST_EVIDENCE](docs/TEST_EVIDENCE.md)
- [SECURITY](docs/SECURITY.md)
- [COSTS](docs/COSTS.md)
- [PROGRESS](docs/PROGRESS.md)

## License

MIT, see [LICENSE](LICENSE).
