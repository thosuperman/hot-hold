// Creates or updates the free Twilio app record that browser calls use. Buys nothing.
import fs from "node:fs";
import "dotenv/config";
import twilio from "twilio";

const base = `https://${process.env.HOT_HOLD_HOST ?? "hothold.hayaix.tech"}`;
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
const settings = {
  friendlyName: "hot-hold",
  voiceUrl: `${base}/webhooks/twiml-app`,
  voiceMethod: "POST",
  statusCallback: `${base}/webhooks/call-status`,
  statusCallbackMethod: "POST"
};
const [existing] = await client.applications.list({ friendlyName: settings.friendlyName, limit: 1 });
const app = existing
  ? await client.applications(existing.sid).update(settings)
  : await client.applications.create(settings);
const env = fs.readFileSync(".env", "utf8");
fs.writeFileSync(".env", env.replace(/^TWILIO_TWIML_APP_SID=.*$/m, `TWILIO_TWIML_APP_SID=${app.sid}`));
console.log(existing ? "Updated" : "Created", "the Twilio app and saved its ID in .env");
