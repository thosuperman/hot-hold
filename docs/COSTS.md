# Costs

List prices, not yet checked against a bill.

| Item | Price |
|---|---|
| ConversationRelay | $0.07 per minute |
| Incoming US local call | $0.0085 per minute |
| US local number | $1.15 per month |
| Claude Haiku 5.5 | $0.10 in, $0.50 out per million tokens |

A 4-minute call should cost about **$0.32**: $0.31 for Twilio and under $0.01 for the model (assuming 40 requests of 900 tokens in and 40 out). Measured cost: pending. Twilio had not priced the first calls when this was written.

Server: $7 per month (Lightsail, 1 GB). Tokens for browser calls and the Twilio app record are free.

Tests run on AWS CodeBuild's small machine, inside its free 100 minutes a month. Each run takes about one minute.

Fast interruption sends a copy of the caller's audio through Twilio Media Streams, listed at about $0.004 per minute. Check the first invoice, including whether Flux and the v4 voices cost extra.
