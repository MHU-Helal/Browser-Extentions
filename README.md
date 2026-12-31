# DecodeMH LeadPro

DecodeMH LeadPro is a Chrome extension for collecting Google Maps leads, enriching them with website contacts, cleaning the lead list, exporting CSV, and running Gmail/WhatsApp outreach.

## Main Features

### Google Maps Lead Extraction

- Open or search Google Maps from the extension.
- Extract business name, type, rating, badge, Maps URL, niche, city/state, and country.
- Scroll through search results and collect leads.
- Fetch details from place panels for website and phone/WhatsApp.
- Keep sponsored listings or hide them.
- Stop extraction at any time.
- New leads are added to the current stored list instead of replacing it.
- Existing leads are deduplicated by business name, website, email, and phone.

### Website Email/Contact Scanning

- Scan a lead's website for email addresses, WhatsApp links, and phone numbers.
- Scan only newly collected leads during a new extraction.
- Scan only leads with a website and missing email from the Dashboard.
- Search raw HTML and regular visible text elements for email addresses.
- Detect standard emails and obfuscated forms such as `[at]`, `(at)`, ` at `, `[dot]`, `(dot)`, ` dot `, `&#64;`, `&#x40;`, `&commat;`, `&#46;`, `&#x2e;`, and `&period;`.
- Detect `mailto:` links, JSON-LD email fields, Cloudflare `data-cfemail` values, and plain-text emails.
- Prioritize contact pages before about/support pages.
- Support contact-page URL variants including:
  - `/contact/`
  - `/contact-us/`
  - `/contact_us/`
  - `/contactus/`
  - `/reach/`
  - `/connect/`
- Follow same-domain contact/about/support/reach/connect links when the homepage has no email.
- Also scan a prioritized contact URL when the homepage already has email, so additional contact-page emails can be collected.
- Ignore common non-contact domains and file-like email values.
- Use configurable concurrency for simultaneous website scans.

### Lead Dashboard

- View and edit every stored lead field.
- Search across business, type, rating, website, email, phone, badge, niche, location, Maps URL, and email status.
- Edit email status directly from a dropdown.
- Available email statuses:
  - Not sent
  - Pending
  - Queued
  - Sending
  - Sent
  - Resent
  - Failed
- Send or resend email from an individual dashboard row.
- Remove individual leads.
- Scan missing emails for dashboard rows with a website and no email.
- Check duplicates by normalized business name, website, email, or phone.
- Highlight duplicate rows for manual cleanup.
- Open the dashboard in a full-size browser tab.
- Open the dashboard in a default-size popup window.
- Export the stored master lead list to CSV.
- Export includes Email Status and Email Sent At.

### Gmail Outreach

- Send Gmail to email leads through a local Node/Nodemailer server.
- Configure subject, sender name, Gmail HTML template, and placeholders.
- Filter outreach by a single email status:
  - All statuses
  - Not sent
  - Pending
  - Queued
  - Sending
  - Sent
  - Resent
  - Failed
- Queue email sends instead of sending all messages immediately.
- Retry failed sends up to three attempts.
- Track queued, processing, sent, failed, pending, resent, and waiting-server states.
- Use send delay settings for bulk Gmail outreach.
- Force resend when a status is reset to Not sent, Pending, or Failed.
- Track Sent/Resent after a successful send.
- Show mini status counts in Outreach:
  - Sent
  - Resent
  - Queued
  - Not sent
- Download the master CSV automatically when the Gmail queue finishes.

### WhatsApp Outreach

- Generate WhatsApp Web links from stored phone numbers.
- Use a default country code when a number has no country code.
- Limit the number of generated links.
- Open generated WhatsApp Web links in browser tabs.
- Use a customizable WhatsApp message template.

### Templates

- Customize Gmail HTML template.
- Customize WhatsApp message template.
- Use placeholders for business name, type, niche, city/state, country, sender name, and greeting.

### CSV Merge and Export

- Merge a master CSV with one or more additional CSV files.
- Use current stored leads as the master when no master file is selected.
- Import Email Status and Email Sent At from CSV.
- Deduplicate merged rows by phone/email and business contact keys.
- Export current leads to CSV.
- Export master leads with status fields.

### Settings and Local Server

- Configure extraction options:
  - Scan websites
  - Fetch details
  - Keep sponsored listings
- Configure scrolls, detail limit, concurrency, and card selection delay.
- Configure Gmail send delay.
- Save settings automatically.
- Start the local Node server with the Windows Start Local Server button through Native Messaging.
- Use the local server only on `127.0.0.1:3000`.

## Installation

### 1. Load the Chrome Extension

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click **Load unpacked**.
4. Select this project folder.
5. Reload the extension after code changes.

### 2. Install Node Dependencies

```powershell
npm install
```

### 3. Configure Gmail

Create a `.env` file in the project folder:

```env
GMAIL_USER=your-gmail-address@gmail.com
GMAIL_APP_PASSWORD=your-google-app-password
PORT=3000
```

Use a Google App Password for the Gmail account. Do not place a regular Gmail password in `.env`.

### 4. Start the Local Server

Run:

```powershell
npm start
```

The server listens on `127.0.0.1:3000`.

Keep it running while sending Gmail outreach.

## Windows Native Messaging Start Button

The Settings tab can start the local server through Windows Native Messaging.

1. Install Python 3 and ensure `py` is available from the Windows command line.
2. Run `install-native-host.bat`.
3. Reload the extension in `chrome://extensions`.
4. Open Settings and click **Start Local Server**.

The Native Messaging host starts `node server.js` in the project folder and keeps it running.

The `com.leadextractor.server.json` allowed origin is configured for the extension ID currently listed in that file. If the extension ID changes after loading the unpacked extension, update the allowed origin in the Native Messaging manifest and rerun `install-native-host.bat`.

## Typical Workflow

1. Open the Scrapping tab.
2. Enter niche, city/state, and country.
3. Open/Search Google Maps.
4. Click Extract & Scan.
5. Review the scrapping preview.
6. Open the Dashboard.
7. Search, edit, scan missing emails, check duplicates, and clean rows.
8. Change email statuses before outreach.
9. Open Outreach.
10. Select an email status filter.
11. Send Gmail through the local server.
12. Use WhatsApp links for manual WhatsApp outreach.
13. Export master CSV when finished.
