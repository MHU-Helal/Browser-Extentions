const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_EXT = /\.(png|jpg|jpeg|gif|webp|svg|css|js|woff2?|ttf|map)$/i;
const IGNORED_DOMAINS = ["sentry.io", "wixpress.com", "example.com", "domain.com"];
const WHATSAPP_REGEX = /(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/send\?phone=|chat\.whatsapp\.com\/)([0-9+]+)/gi;
const PHONE_REGEX = /(?:tel:|phone[:\s]*|whatsapp[:\s]*)?\+?[\d().\-\s]{8,20}\d/g;
const GMAIL_QUEUE_KEY = "gmailQueueState";
const GMAIL_ALARM = "gmailQueueAlarm";
const STORAGE_KEY = "gmaps_leads_v2";

function randomDelay(minimum, maximum) {
  const min = Math.max(0, Number(minimum) || 0);
  const max = Math.max(min, Number(maximum) || min);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function getQueueState() {
  const data = await chrome.storage.local.get(GMAIL_QUEUE_KEY);
  return data[GMAIL_QUEUE_KEY] || {
    queue: [],
    sentEmails: {},
    processing: false,
    lastError: "",
    nextAllowedAt: 0
  };
}

async function saveQueueState(state) {
  await chrome.storage.local.set({ [GMAIL_QUEUE_KEY]: state });
  chrome.runtime.sendMessage({ type: "GMAIL_STATUS", state }).catch(() => {});
}

async function updateLeadEmailStatus(email, status, sentAt) {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const leads = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  let changed = false;
  for (const lead of leads) {
    const leadEmail = String(lead.email || "").split(";")[0].trim().toLowerCase();
    if (leadEmail === email) {
      lead.email_status = status;
      lead.email_sent_at = sentAt;
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ [STORAGE_KEY]: leads });
}

function csvEscape(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

async function downloadMasterCsv() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const leads = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  const headers = [
    "Business Name", "Type", "Rating", "Website", "Email", "Phone / WhatsApp",
    "Sponsored Badge", "Niche", "City / State", "Country", "Maps URL",
    "Email Status", "Email Sent At"
  ];
  const rows = leads.map((lead) => [
    lead.business_name, lead.type, lead.rating, lead.website, lead.email,
    lead.phone_whatsapp, lead.badge, lead.niche, lead.city_state, lead.country,
    lead.maps_url, lead.email_status, lead.email_sent_at
  ]);
  const csv = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map(csvEscape).join(","))
  ].join("\n");
  const date = new Date().toISOString().slice(0, 10);
  const base64 = btoa(unescape(encodeURIComponent("\uFEFF" + csv)));
  await chrome.downloads.download({
    url: `data:text/csv;charset=utf-8;base64,${base64}`,
    filename: `master-leads-${date}.csv`,
    saveAs: false
  });
}

function queueCounts(state) {
  const queue = state.queue || [];
  return {
    queued: queue.filter((item) => item.status === "queued" || item.status === "waiting-server").length,
    processing: queue.filter((item) => item.status === "processing").length,
    sent: Object.keys(state.sentEmails || {}).length,
    failed: queue.filter((item) => item.status === "failed").length
  };
}

async function enqueueGmail(payload) {
  const state = await getQueueState();
  const items = Array.isArray(payload.recipients) ? payload.recipients : [payload];
  let queued = 0;
  let skipped = 0;
  for (const item of items) {
    const email = String(item.email || "").trim().toLowerCase();
    if (!email) {
      skipped++;
      continue;
    }
    const force = Boolean(payload.force || item.force);
    const alreadySent = Boolean(state.sentEmails[email]) ||
      /^(Sent|Resent)$/i.test(item.data?.email_status || "");
    const inQueue = state.queue.some((queuedItem) =>
      queuedItem.email === email &&
      queuedItem.status !== "sent" &&
      queuedItem.status !== "failed"
    );
    if ((alreadySent && !force) || inQueue) {
      skipped++;
      continue;
    }
    state.queue.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      email,
      data: item.data || {},
      subject: payload.subject || "",
      htmlTemplate: payload.htmlTemplate || "",
      fromName: payload.fromName || "",
      delayMin: Number(payload.emailSendDelayMin) || 0,
      delayMax: Number(payload.emailSendDelayMax) || 0,
      force,
      status: "queued",
      attempts: 0,
      createdAt: Date.now(),
      scheduledAt: 0,
      error: ""
    });
    await updateLeadEmailStatus(email, "Queued", "");
    queued++;
  }
  await saveQueueState(state);
  chrome.alarms.create(GMAIL_ALARM, { periodInMinutes: 0.02 });
  return { ok: true, queued, skipped, counts: queueCounts(state) };
}

async function processGmailQueue() {
  const state = await getQueueState();
  if (state.processing) return;
  const now = Date.now();
  const item = state.queue.find((queuedItem) =>
    (queuedItem.status === "queued" || queuedItem.status === "waiting-server") &&
    (queuedItem.scheduledAt || 0) <= now &&
    (state.nextAllowedAt || 0) <= now
  );
  if (!item) return;
  state.processing = true;
  item.status = "processing";
  item.attempts += 1;
  await saveQueueState(state);
  await updateLeadEmailStatus(item.email, "Sending", "");
  try {
    const response = await fetch("http://127.0.0.1:3000/send-gmail", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subject: item.subject,
        htmlTemplate: item.htmlTemplate,
        fromName: item.fromName,
        emailSendDelayMin: 0,
        emailSendDelayMax: 0,
        recipients: [{ email: item.email, data: item.data }]
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (result.sent !== 1) throw new Error(result.errors?.[0] || "Send did not complete.");
    state.sentEmails[item.email] = {
      sentAt: Date.now(),
      attempts: item.attempts,
      resend: Boolean(item.force)
    };
    item.status = "sent";
    item.sentAt = Date.now();
    item.error = "";
    await updateLeadEmailStatus(item.email, item.force ? "Resent" : "Sent", item.sentAt);
  } catch (error) {
    item.status = item.attempts >= 3 ? "failed" : "waiting-server";
    item.error = String(error.message || error);
    item.scheduledAt = Date.now() + 5000;
    state.lastError = item.error;
    await updateLeadEmailStatus(item.email, item.status === "failed" ? "Failed" : "Pending", "");
  }

  state.processing = false;
  const nextDelay = randomDelay(item.delayMin, item.delayMax);
  state.nextAllowedAt = Date.now() + nextDelay;
  await saveQueueState(state);
  const queueDone = !state.queue.some((queuedItem) =>
    queuedItem.status === "queued" ||
    queuedItem.status === "waiting-server" ||
    queuedItem.status === "processing"
  );
  if (queueDone) await downloadMasterCsv();
  chrome.alarms.create(GMAIL_ALARM, { periodInMinutes: 0.02 });
}

async function clearGmailHistory() {
  const state = {
    queue: [],
    sentEmails: {},
    processing: false,
    lastError: "",
    nextAllowedAt: 0
  };
  await saveQueueState(state);
  await chrome.alarms.clear(GMAIL_ALARM);
  return { ok: true, state };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === GMAIL_ALARM) processGmailQueue().catch(() => {});
});

function normalizeEmail(raw = "") {
  const email = raw.trim().toLowerCase().replace(/^[.,;:]+|[.,;:]+$/g, "");
  if (!email || IGNORED_EMAIL_EXT.test(email)) return null;
  const domain = email.split("@")[1] || "";
  if (IGNORED_DOMAINS.some((d) => domain.endsWith(d))) return null;
  return email;
}

function decodeCfEmail(encoded = "") {
  try {
    const key = parseInt(encoded.slice(0, 2), 16);
    let out = "";
    for (let i = 2; i < encoded.length; i += 2) {
      out += String.fromCharCode(parseInt(encoded.slice(i, i + 2), 16) ^ key);
    }
    return out;
  } catch (_) {
    return "";
  }
}

function extractContactsFromHtml(html, baseUrl) {
  const emails = new Set();
  const whatsapp = new Set();
  const phones = new Set();

  for (const m of html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/g)) {
    const clean = normalizeEmail(decodeCfEmail(m[1]));
    if (clean) emails.add(clean);
  }

  for (const m of html.matchAll(/href=["']mailto:([^"'?]+)/gi)) {
    try {
      const clean = normalizeEmail(decodeURIComponent(m[1]));
      if (clean) emails.add(clean);
    } catch (_) {}
  }

  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const em of m[1].matchAll(/"email"\s*:\s*"([^"]+)"/gi)) {
      const clean = normalizeEmail(em[1]);
      if (clean) emails.add(clean);
    }
    for (const ph of m[1].matchAll(/"telephone"\s*:\s*"([^"]+)"/gi)) {
      phones.add(ph[1].trim());
    }
  }

  const decoded = html
    .replace(/&#64;|&#x40;|&commat;|\[at\]|\(at\)|\s+at\s+/gi, "@")
    .replace(/&#46;|&#x2e;|&period;|\[dot\]|\(dot\)|\s+dot\s+/gi, ".");
  for (const m of decoded.match(EMAIL_REGEX) || []) {
    const clean = normalizeEmail(m);
    if (clean) emails.add(clean);
  }

  for (const m of html.matchAll(WHATSAPP_REGEX)) {
    whatsapp.add(m[0].startsWith("http") ? m[0] : `https://${m[0]}`);
  }

  const textOnly = decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  for (const m of textOnly.match(EMAIL_REGEX) || []) {
    const clean = normalizeEmail(m);
    if (clean) emails.add(clean);
  }

  for (const m of textOnly.match(PHONE_REGEX) || []) {
    const digits = m.replace(/\D/g, "");
    if (digits.length >= 9 && digits.length <= 15) {
      phones.add(m.trim().replace(/\s+/g, " "));
    }
  }

  const prioritySubUrls = new Set();
  const secondarySubUrls = new Set();
  try {
    const base = new URL(baseUrl);
    for (const m of html.matchAll(/href=["']([^"'#]+)["']/gi)) {
      const resolved = new URL(m[1], base).toString();
      if (new URL(resolved).origin !== base.origin) continue;
      if (/contact(?:-us|_us|us)?|reach|connect/i.test(m[1])) prioritySubUrls.add(resolved);
      else if (/about|support/i.test(m[1])) secondarySubUrls.add(resolved);
    }
  } catch (_) {}

  return {
    emails: [...emails],
    whatsapp: [...whatsapp],
    phones: [...phones],
    subUrls: [...prioritySubUrls, ...secondarySubUrls].slice(0, 3)
  };
}

async function fetchWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { Accept: "text/html,application/xhtml+xml,*/*" }
    });
    if (!res.ok) return "";
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/html") && !contentType.includes("text/plain")) return "";
    return (await res.text()).slice(0, 600_000);
  } catch (_) {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

async function scanWebsite(websiteUrl) {
  if (!websiteUrl) return { emails: [], whatsapp: [], phones: [] };
  let normalizedUrl = websiteUrl.trim();
  if (!/^https?:\/\//i.test(normalizedUrl)) normalizedUrl = `https://${normalizedUrl}`;

  const homeHtml = await fetchWithTimeout(normalizedUrl);
  const homeData = extractContactsFromHtml(homeHtml, normalizedUrl);

  const emailSet = new Set(homeData.emails);
  const waSet = new Set(homeData.whatsapp);
  const phoneSet = new Set(homeData.phones);

  const hasPriorityContactUrl = homeData.subUrls.some((url) =>
    /contact(?:-us|_us|us)?|reach|connect/i.test(url)
  );
  if (homeData.subUrls.length > 0 && (emailSet.size === 0 || hasPriorityContactUrl)) {
    for (const subUrl of homeData.subUrls.slice(0, 2)) {
      const subHtml = await fetchWithTimeout(subUrl);
      const subData = extractContactsFromHtml(subHtml, subUrl);
      subData.emails.forEach((e) => emailSet.add(e));
      subData.whatsapp.forEach((w) => waSet.add(w));
      subData.phones.forEach((p) => phoneSet.add(p));
      if (emailSet.size > 0) break;
    }
  }

  return { emails: [...emailSet], whatsapp: [...waSet], phones: [...phoneSet] };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "ENQUEUE_GMAIL") {
    enqueueGmail(message)
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "GET_GMAIL_STATUS") {
    getQueueState()
      .then((state) => sendResponse({ ok: true, state, counts: queueCounts(state) }))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "CLEAR_GMAIL_HISTORY") {
    clearGmailHistory()
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (message?.type === "SCAN_WEBSITE") {
    scanWebsite(message.url)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === "DOWNLOAD_CSV") {
    const utf8Bom = "\uFEFF" + message.csv;
    const base64 = btoa(unescape(encodeURIComponent(utf8Bom)));
    const url = `data:text/csv;charset=utf-8;base64,${base64}`;
    chrome.downloads.download(
      { url, filename: message.filename || "gmaps-leads.csv", saveAs: true },
      (downloadId) => {
        sendResponse({
          ok: Boolean(downloadId),
          downloadId,
          error: chrome.runtime.lastError?.message || ""
        });
      }
    );
    return true;
  }
});