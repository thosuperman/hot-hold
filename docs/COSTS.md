# Costs

## Measured

Twilio's usage records for December 2026 showed 206 call minutes for ¥1,300: about **¥6.3 a minute, or ¥25 for a four-minute call**. Some charges may arrive later, so check the invoice.

## List prices

| Item | Price |
|---|---|
| ConversationRelay | $0.07 per minute |
| Media Streams | about $0.004 per minute |
| Incoming US local call | $0.0085 per minute |
| US local number | $1.15 per month |
| Claude Haiku 5.5 | $0.10 in, $0.50 out per million tokens |
| Server (Lightsail, 1 GB) | $7 per month |

By list price a four-minute call is about $0.34, plus the model. Plan with this higher figure.

## Limits

The server stops taking calls when its daily spending estimate reaches `DAILY_SPEND_CAP_USD`. Twilio's prepaid balance is the hard limit: when it runs out, the line goes dead.
