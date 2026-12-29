# LeadMarket

LeadMarket is a Chrome extension and local Node.js relay. It searches Google Maps
for a niche and country/state, collects listings until the results end (or an
optional target is reached), enriches them, and upserts them into one local CSV
file. Once collection finishes, you can send the included template to leads
individually or confirm sending to all eligible unsent leads.

## Setup

1. Install Node.js 18 or later.
2. Load this folder as an unpacked extension from `chrome://extensions`.
3. Copy the extension ID shown by Chrome.
4. In `smtp-relay`, copy `.env.sample` to `.env` and configure:
   - `RELAY_TOKEN`: a unique secret of at least 32 characters.
   - `RELAY_ALLOWED_ORIGINS`: `chrome-extension://` followed by the copied ID.
   - `SMTP_USER` and `SMTP_PASS` to send template emails from the dashboard or use `/send`.

   Generate a relay token with `openssl rand -hex 32`.
5. Start the local relay:

   ```sh
   cd smtp-relay
   npm ci
   npm start
   ```

6. In the extension popup, enter the same relay token and search details.
   Email extraction and WhatsApp-link checks prompt for optional website access.
   If access is declined, turn both checks off to collect listing details only.
7. Click **Search Maps & Collect Leads**. The extension opens Maps and the
   dashboard automatically. Leave the local relay running while collecting.

The country field includes common locations and a manual option. The state /
province field offers all 50 US states and accepts free-form locations.
Leaving the minimum lead count blank scans until the Maps results reach the
bottom; entering a number from 1 to 1,000 stops after that many listings when
available.

## Local lead file and email relay

Collected leads are merged by lead key into `smtp-relay/data/leads.csv`.
Existing sent statuses are preserved when an existing lead is encountered.
The CSV is created on relay startup and ignored by Git so collected business
data stays on the local machine. A downloadable CSV is also produced by the
dashboard.

The relay binds only to `127.0.0.1`. API endpoints other than `/health` require
the `x-relay-token` header. The dashboard uses
`email-template/template-01.html`; its subject combines the business name and
searched niche, and `{{category}}` in the template is filled with that niche.
It sends to the first valid extracted email address for each lead. Use the
per-row **Send** action or confirm **Send All Eligible**; nothing is sent
automatically during scraping. Email statuses are written back to the same CSV.
The `/send` endpoint remains available for manually supplied message content.

## Development checks

```sh
cd smtp-relay
npm test
```

JavaScript syntax can be checked from the repository root with:

```sh
node --check popup.js
node --check dashboard.js
node --check content.js
node --check background.js
node --check smtp-relay/server.js
```