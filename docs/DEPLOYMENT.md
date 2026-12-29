# Deployment

The game runs on one small AWS Lightsail server in Virginia, near Twilio's US systems. It costs $7 a month.

| Item | Name |
|---|---|
| Server | `hot-hold`, Ubuntu 24.04, 1 GB, us-east-1a |
| Fixed address | `hot-hold-ip` |
| Domain | `hothold.hayaix.tech` |
| HTTPS | Caddy, automatic certificate |
| Service | `hot-hold` (systemd), runs as its own user with no login |
| Settings | `/etc/hot-hold/env`, readable only by root and the service |
| Run reports | `/var/lib/hot-hold` |

Ports 80 and 443 are public. SSH is open to one address only.

## Deploy

Commit first, then:

```bash
scripts/deploy.sh
```

It copies the committed code and the local `.env`, builds, restarts and checks health. If the new version does not start, it goes back to the previous one. A restart ends any call in progress.

## Twilio

Browser calls need no phone number:

```bash
node scripts/setup-twilio-app.mjs
```

Deploy, then open the site and press Call now. For the test page, set `TEST_CALL_CODE` in `.env` and open `/test#<code>`.

For a phone number, put it in `TWILIO_PHONE_NUMBER` so that the website shows it. Set its voice webhook to `POST https://hothold.hayaix.tech/webhooks/voice` and its status callback to `POST https://hothold.hayaix.tech/webhooks/call-status`.

## Remove everything

Delete the Lightsail server, the fixed address, the SSH key pair `hot-hold-key` and the DNS record.
