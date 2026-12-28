# Security and privacy

- **Webhooks:** Twilio's signature is required. Production refuses to start with the check off or with the default token secret.
- **WebSocket:** needs a signed token that lasts two minutes and works once, plus Twilio's signature.
- **Limits:** calls at once, calls per caller per hour, call length and estimated daily spend.
- **Repeated webhooks:** the same call always gets the same answer and one session.
- **Prompt injection:** the model only writes words. It has no tools and cannot change the offer or the ending. Each sentence is checked for undiscovered secrets, invented salaries and promises before it is spoken.
- **Audio:** never recorded or stored by this app.
- **Transcripts:** held in memory during the call and then dropped. `LOG_TRANSCRIPTS=true` saves them locally, for test calls only.
- **Phone numbers:** masked in logs. The per-caller limit keeps a keyed hash for one hour.
- **Disclosure:** the introduction says that both characters are fictional and artificial.
- **Test routes:** `/api/poc` has no login and is closed unless `POC_API_ENABLED=true`.

Known gap: the spend limit is an estimate held in memory, so a restart resets it. Set a usage trigger in Twilio as well.
