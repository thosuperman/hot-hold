# Security and privacy

- **Webhooks:** Twilio's signature is required. Production refuses to start with the check off or with the default token secret.
- **WebSocket:** needs a signed token that lasts two minutes and works once, plus Twilio's signature.
- **Browser calls:** each call needs a fresh one-time ticket. A ticket admits one call and expires in three minutes.
- **Live page:** follows only its own call, by an id that cannot be guessed. It never receives a secret the player has not heard. Kept in memory for half an hour.
- **Limits:** calls at once, calls per caller and per visitor per hour, call length and estimated daily spend.
- **Pages:** a content policy allows only our own files and Twilio. Everything said on a call is shown as text, never as markup.
- **Repeated webhooks:** the same call always gets the same answer and one session.
- **Prompt injection:** the model only writes words. It has no tools and cannot change the offer or the ending. Each sentence is checked for undiscovered secrets, invented salaries and promises before it is spoken.
- **Audio:** never recorded or stored by this app.
- **Transcripts:** held in memory during the call and then dropped. `LOG_TRANSCRIPTS=true` saves them only for calls from our own test page, never for visitors.
- **Phone and network addresses:** numbers are masked in logs. The hourly limits keep a keyed hash, in memory.
- **Who processes speech:** Twilio, its speech providers (Deepgram and ElevenLabs), and Anthropic for the text. The website says so.
- **Disclosure:** the introduction says that both characters are fictional and artificial.
- **Test page:** `/test` does not exist unless `TEST_CALL_CODE` is set, and calls from it need the code.

Known gap: the spend limit is an estimate held in memory, so a restart resets it. Set a usage trigger in Twilio as well.
