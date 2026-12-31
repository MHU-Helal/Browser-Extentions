const STORAGE_KEY = "gmaps_leads_v2";
let leads = [];
let isRunning = false;
let gmailQueueState = { queue: [], sentEmails: {}, processing: false };
let duplicateIndexes = new Set();

const els = {
  niche: document.getElementById("niche"),
  cityState: document.getElementById("cityState"),
  country: document.getElementById("country"),
  openSearchBtn: document.getElementById("openSearchBtn"),
  startBtn: document.getElementById("startBtn"),
  stopBtn: document.getElementById("stopBtn"),
  scanWebsites: document.getElementById("scanWebsites"),
  fetchDetails: document.getElementById("fetchDetails"),
  includeSponsored: document.getElementById("includeSponsored"),
  maxScrolls: document.getElementById("maxScrolls"),
  maxDetails: document.getElementById("maxDetails"),
  concurrency: document.getElementById("concurrency"),
  status: document.getElementById("status"),
  countBadge: document.getElementById("countBadge"),
  previewBody: document.getElementById("previewBody"),
  exportBtn: document.getElementById("exportBtn"),
  clearBtn: document.getElementById("clearBtn")
};

function setStatus(text) {
  els.status.textContent = text;
}

function mergeLeadRows(existing, incoming) {
  const merged = { ...existing };
  for (const [key, value] of Object.entries(incoming)) {
    if (!merged[key] && value) merged[key] = value;
  }
  return merged;
}

function deduplicateByPhoneEmail(items) {
  const byContact = new Map();
  const output = [];
  for (const raw of items) {
    const item = stampMeta(raw);
    const phoneKey = normalizePhone(item.phone_whatsapp);
    const emailKey = primaryEmail(item.email);
    const contactKeys = [
      phoneKey.length >= 7 ? `p:${phoneKey}` : "",
      emailKey ? `e:${emailKey}` : ""
    ].filter(Boolean);
    let existing = null;
    for (const key of contactKeys) {
      if (byContact.has(key)) {
        existing = byContact.get(key);
        break;
      }
    }
    if (!existing) {
      existing = { ...item };
      output.push(existing);
    } else {
      const merged = mergeLeadRows(existing, item);
      Object.assign(existing, merged);
    }
    for (const key of contactKeys) byContact.set(key, existing);
  }
  return output;
}

function escapeHtml(str = "") {
  return String(str).replace(/[&<>"']/g, (m) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[m]));
}

function cleanName(raw = "") {
  return String(raw)
    .replace(/\s*[·•|]\s*visited link\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isJunkTypeClient(label = "") {
  const s = String(label).trim();
  const clean = s.toLowerCase();
  if (!clean || clean.length < 3 || clean.length > 40) return true;
  if (/^[“"'].*[”"']$/.test(s)) return true;
  if (
    /\b(best|top|great|awesome|amazing|incredible|painless|friendly|recommend|staff|hygienists?|filling|dentist in)\b/i.test(clean) &&
    clean.split(/\s+/).length >= 4
  ) {
    return true;
  }
  if (["book online", "website", "directions", "call", "save", "share", "visited link"].includes(clean)) {
    return true;
  }
  return /\d/.test(clean);
}

function normalizeSite(url = "") {
  return String(url)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/[/?#]+.*$/, "");
}

function normalizePhone(raw = "") {
  const digits = String(raw).replace(/\D/g, "");
  return digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
}

function primaryEmail(raw = "") {
  return String(raw).split(";")[0].trim().toLowerCase();
}

function isValidEmail(raw = "") {
  const email = primaryEmail(raw);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function csvParseLine(line) {
  const values = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"' && quoted && line[i + 1] === '"') {
      value += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      values.push(value);
      value = "";
    } else {
      value += char;
    }
  }
  values.push(value);
  return values;
}

function parseCsv(text) {
  const normalized = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const headers = csvParseLine(lines.shift() || "").map((h) => h.trim().toLowerCase());
  return lines.filter((line) => line.trim()).map((line) => {
    const values = csvParseLine(line);
    const row = {};
    headers.forEach((header, index) => {
      row[header] = values[index] || "";
    });
    return row;
  });
}

function headerValue(row, candidates) {
  for (const candidate of candidates) {
    if (row[candidate] !== undefined) return row[candidate];
  }
  return "";
}

function mapCsvLead(row) {
  return stampMeta({
    business_name: headerValue(row, ["business name", "business_name", "name", "company"]),
    type: headerValue(row, ["type", "category", "industry"]),
    rating: headerValue(row, ["rating"]),
    website: headerValue(row, ["website", "url", "site"]),
    email: headerValue(row, ["email", "emails", "email address"]),
    phone_whatsapp: headerValue(row, ["phone / whatsapp", "phone_whatsapp", "phone", "whatsapp"]),
    badge: headerValue(row, ["sponsored badge", "badge"]) || "Organic",
    niche: headerValue(row, ["niche"]),
    city_state: headerValue(row, ["city / state", "city_state", "city"]),
    country: headerValue(row, ["country"]),
    maps_url: headerValue(row, ["maps url", "maps_url", "maps"]),
    email_status: headerValue(row, ["email status", "email_status"]),
    email_sent_at: headerValue(row, ["email sent at", "email_sent_at"])
  });
}

function templateReplace(template, data) {
  return String(template).replace(/\{\{([a-z_]+)\}\}/gi, (_match, key) => {
    return data[key.toLowerCase()] ?? "";
  });
}

function whatsappNumber(raw, defaultCode) {
  const waUrl = String(raw).match(/(?:wa\.me\/|phone=)(\d+)/i);
  let digits = waUrl ? waUrl[1] : String(raw).replace(/\D/g, "");
  if (!digits) return "";
  const code = String(defaultCode).replace(/\D/g, "");
  if (digits.length === 10 && code) digits = code + digits;
  return digits;
}

function stampMeta(row) {
  return {
    ...row,
    niche: row.niche || els.niche.value.trim(),
    city_state: row.city_state || els.cityState.value.trim(),
    country: row.country || els.country.value.trim()
  };
}

function deduplicate(items) {
  const byContact = new Map();
  const byName = new Map();

  for (const raw of items) {
    const businessName = cleanName(raw.business_name);
    if (!businessName) continue;

    const item = stampMeta({
      ...raw,
      business_name: businessName,
      type: isJunkTypeClient(raw.type) ? "" : String(raw.type || "").trim()
    });

    const phoneKey = normalizePhone(item.phone_whatsapp);
    const siteKey = normalizeSite(item.website);
    const emailKey = primaryEmail(item.email);
    const nameKey = businessName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

    const contactKeys = [
      phoneKey.length >= 7 ? `p:${phoneKey}` : "",
      siteKey ? `w:${siteKey}` : "",
      emailKey ? `e:${emailKey}` : ""
    ].filter(Boolean);

    let existing = byName.get(nameKey);
    for (const ck of contactKeys) {
      if (byContact.has(ck)) {
        existing = byContact.get(ck);
        break;
      }
    }

    if (!existing) {
      existing = { ...item };
    } else {
      existing = {
        ...existing,
        business_name: existing.business_name.length >= item.business_name.length
          ? existing.business_name
          : item.business_name,
        type: existing.type || item.type,
        rating: existing.rating || item.rating,
        website: existing.website || item.website,
        email: existing.email || item.email,
        phone_whatsapp: existing.phone_whatsapp || item.phone_whatsapp,
        badge: existing.badge === "Sponsored" || item.badge === "Sponsored" ? "Sponsored" : "Organic",
        maps_url: existing.maps_url || item.maps_url,
        niche: existing.niche || item.niche,
        city_state: existing.city_state || item.city_state,
        country: existing.country || item.country
      };
    }

    byName.set(nameKey, existing);
    for (const ck of contactKeys) {
      byContact.set(ck, existing);
    }
  }

  return [...new Set(byName.values())];
}

function render() {
  const visible = els.includeSponsored.checked
    ? leads
    : leads.filter((l) => l.badge !== "Sponsored");

  els.countBadge.textContent = `${visible.length} leads`;
  els.exportBtn.disabled = visible.length === 0;

  els.previewBody.innerHTML = visible
    .slice(0, 100)
    .map(
      (l) => `
      <tr>
        <td title="${escapeHtml(l.business_name)}">${escapeHtml(l.business_name)}</td>
        <td title="${escapeHtml(l.website)}">${escapeHtml(l.website)}</td>
        <td title="${escapeHtml(l.email)}">${escapeHtml(l.email)}</td>
        <td title="${escapeHtml(l.phone_whatsapp)}">${escapeHtml(l.phone_whatsapp)}</td>
      </tr>`
    )
    .join("");

  renderDashboard();
  updateOutreachMiniDashboard();
}

function updateOutreachMiniDashboard() {
  const counts = { sent: 0, resent: 0, queued: 0, notSent: 0 };
  for (const lead of leads) {
    const email = primaryEmail(lead.email);
    if (!email) continue;
    const sentRecord = gmailQueueState.sentEmails[email];
    const queuedRecord = gmailQueueState.queue?.find((item) =>
      item.email === email && item.status !== "sent" && item.status !== "failed"
    );
    const status = sentRecord
      ? (sentRecord.resend ? "Resent" : "Sent")
      : queuedRecord
        ? "Queued"
        : (lead.email_status || "Not sent");
    if (status === "Sent") counts.sent++;
    else if (status === "Resent") counts.resent++;
    else if (status === "Queued" || status === "Sending") counts.queued++;
    else if (status === "Not sent") counts.notSent++;
  }
  document.getElementById("outreachSentCount").textContent = counts.sent;
  document.getElementById("outreachResentCount").textContent = counts.resent;
  document.getElementById("outreachQueuedCount").textContent = counts.queued;
  document.getElementById("outreachNotSentCount").textContent = counts.notSent;
}

function renderDashboard() {
  const body = document.getElementById("dashboardBody");
  const count = document.getElementById("dashboardCount");
  const status = document.getElementById("dashboardStatus");
  const search = document.getElementById("dashboardSearch").value.trim().toLowerCase();
  const visibleLeads = leads
    .map((lead, index) => ({ lead, index }))
    .filter(({ lead }) => {
      if (!search) return true;
      const searchable = [
        lead.business_name,
        lead.type,
        lead.rating,
        lead.website,
        lead.email,
        lead.phone_whatsapp,
        lead.badge,
        lead.niche,
        lead.city_state,
        lead.country,
        lead.maps_url,
        getDashboardEmailStatus(lead)
      ].join(" ").toLowerCase();
      return searchable.includes(search);
    });
  count.textContent = search ? `${visibleLeads.length} of ${leads.length} rows` : `${leads.length} rows`;
  document.getElementById("dashboardExportBtn").disabled = leads.length === 0;
  status.textContent = leads.length
    ? "Click a cell and edit it. Changes save when you leave the field."
    : "No stored lead data.";

  const fields = [
    ["business_name", "Business"],
    ["type", "Type"],
    ["rating", "Rating"],
    ["website", "Website"],
    ["email", "Email"],
    ["phone_whatsapp", "Phone / WhatsApp"],
    ["badge", "Badge"],
    ["niche", "Niche"],
    ["city_state", "City / State"],
    ["country", "Country"],
    ["maps_url", "Maps URL"]
  ];
  body.innerHTML = visibleLeads.map(({ lead, index }) => {
    const emailValid = isValidEmail(lead.email);
    const emailStatus = getDashboardEmailStatus(lead);
    const emailAlreadySent = /^(Sent|Resent)$/i.test(emailStatus);
    const statusOptions = ["Not sent", "Pending", "Queued", "Sending", "Sent", "Resent", "Failed"];
    const statusSelect = emailValid
      ? `<select data-status-index="${index}" aria-label="Email status">
          ${statusOptions.map((option) =>
            `<option value="${option}" ${option === emailStatus ? "selected" : ""}>${option}</option>`
          ).join("")}
        </select>`
      : `<select disabled aria-label="Email status"><option>No email</option></select>`;
    return `
    <tr>
      ${fields.map(([field, label]) => `
        <td><input
          type="text"
          data-index="${index}"
          data-field="${field}"
          aria-label="${label}"
          value="${escapeHtml(lead[field] || "")}"
        /></td>
      `).join("")}
      <td>${statusSelect}</td>
      <td>
        <button class="dashboard-action" data-mail-index="${index}" type="button" ${emailValid ? "" : "disabled"}>${emailAlreadySent ? "Resend" : "Send Mail"}</button>
        <button class="dashboard-action remove" data-remove-index="${index}" type="button">Remove</button>
      </td>
    </tr>
  `;
  }).join("");
}

function getDashboardEmailStatus(lead) {
  const rawEmail = lead.email;
  const email = primaryEmail(rawEmail);
  if (!email) return "No email";
  if (lead.email_status) return lead.email_status;
  if (gmailQueueState.sentEmails[email]) {
    return gmailQueueState.sentEmails[email].resend ? "Resent" : "Sent";
  }
  const queued = gmailQueueState.queue?.find((item) =>
    item.email === email && item.status !== "sent" && item.status !== "failed"
  );
  if (queued) return queued.status === "processing" ? "Sending" : "Queued";
  return "Not sent";
}

async function saveState() {
  duplicateIndexes.clear();
  await chrome.storage.local.set({
    [STORAGE_KEY]: leads,
    queryMeta: {
      niche: els.niche.value.trim(),
      cityState: els.cityState.value.trim(),
      country: els.country.value.trim()
    }
  });
}

async function getActiveMapsTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.url && /google\.com\/maps|maps\.google\./.test(tab.url)) return tab;
  return null;
}

els.openSearchBtn.addEventListener("click", async () => {
  const niche = els.niche.value.trim();
  const city = els.cityState.value.trim();
  const country = els.country.value.trim();
  const pluralNiche = niche
    ? niche.replace(/\b([A-Za-z]+)\b$/, (word) => {
      const lower = word.toLowerCase();
      if (/s$/i.test(lower)) return word;
      if (/((x|z|ch|sh))$/i.test(lower)) return `${word}es`;
      if (/y$/i.test(lower) && !/[aeiou]y$/i.test(lower)) return `${word.slice(0, -1)}ies`;
      if (/ing$/i.test(lower) || /services$/i.test(lower) || /seo$/i.test(lower)) return word;
      return `${word}s`;
    })
    : "";
  const location = [city, country].filter(Boolean).join(", ");
  const query = pluralNiche
    ? location ? `${pluralNiche} in ${location}` : pluralNiche
    : location;
  if (!query) {
    setStatus("Enter at least a niche, city/state, or country.");
    return;
  }
  const url = `https://www.google.com/maps/search/${encodeURIComponent(query)}`;
  const tab = await getActiveMapsTab();
  if (tab) await chrome.tabs.update(tab.id, { url });
  else await chrome.tabs.create({ url });
  setStatus(`Opened Google Maps search for "${query}".`);
});

async function scanLeadsWithPool(items, concurrency, options = {}) {
  const shouldContinue = options.shouldContinue || (() => isRunning);
  const reportStatus = options.reportStatus || setStatus;
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      if (!shouldContinue()) break;
      const current = items[idx++];
      if (!current.website) continue;

      reportStatus(`Scanning websites (${idx}/${items.length}): ${current.business_name}`);
      const res = await chrome.runtime.sendMessage({
        type: "SCAN_WEBSITE",
        url: current.website
      });
      if (res?.ok && res.data) {
        if (res.data.emails?.length) current.email = res.data.emails.join("; ");
        const wa = res.data.whatsapp?.[0] || "";
        if (wa && !current.phone_whatsapp.includes(wa)) {
          current.phone_whatsapp = current.phone_whatsapp
            ? `${current.phone_whatsapp} | ${wa}`
            : wa;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
}

els.startBtn.addEventListener("click", async () => {
  const tab = await getActiveMapsTab();
  if (!tab) {
    setStatus("Switch to a Google Maps search tab first (or click Open / Search Maps).");
    return;
  }

  isRunning = true;
  els.startBtn.disabled = true;
  els.stopBtn.disabled = false;

  const meta = {
    niche: els.niche.value.trim(),
    cityState: els.cityState.value.trim(),
    country: els.country.value.trim()
  };

  setStatus("Scrolling and extracting leads from Google Maps...");
  const response = await chrome.tabs.sendMessage(tab.id, {
    type: "START_EXTRACTION",
    options: {
      maxScrolls: Number(els.maxScrolls.value) || 15,
      fetchDetails: els.fetchDetails.checked,
      maxDetails: Number(els.maxDetails.value) ?? 80,
      meta,
      cardSelectionDelay: Number(document.getElementById("cardSelectionDelay").value) || 400
    }
  });

  let newlyCollected = [];
  if (response?.ok && Array.isArray(response.leads)) {
    newlyCollected = response.leads.filter((lead) =>
      primaryEmail(lead.email) === "" && lead.website
    );
    leads = deduplicate([...leads, ...response.leads]);
    render();
    await saveState();
  }

  if (els.scanWebsites.checked && isRunning) {
    await scanLeadsWithPool(newlyCollected, Number(els.concurrency.value) || 4);
    leads = deduplicate(leads);
    render();
    await saveState();
  }

  isRunning = false;
  els.startBtn.disabled = false;
  els.stopBtn.disabled = true;
  setStatus(`Done. ${leads.length} unique leads ready.`);
});

els.stopBtn.addEventListener("click", async () => {
  isRunning = false;
  const tab = await getActiveMapsTab();
  if (tab) await chrome.tabs.sendMessage(tab.id, { type: "STOP_EXTRACTION" }).catch(() => {});
  els.startBtn.disabled = false;
  els.stopBtn.disabled = true;
  setStatus("Stopped.");
});

els.exportBtn.addEventListener("click", async () => {
  const rows = (els.includeSponsored.checked
    ? leads
    : leads.filter((l) => l.badge !== "Sponsored")
  ).map(stampMeta);

  const headers = [
    "Business Name",
    "Type",
    "Rating",
    "Website",
    "Email",
    "Phone / WhatsApp",
    "Sponsored Badge",
    "Niche",
    "City / State",
    "Country",
    "Maps URL",
    "Email Status",
    "Email Sent At"
  ];

  const csvEscape = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((r) =>
      [
        r.business_name,
        r.type,
        r.rating,
        r.website,
        r.email,
        r.phone_whatsapp,
        r.badge,
        r.niche,
        r.city_state,
        r.country,
        r.maps_url
      ]
        .map(csvEscape)
        .join(",")
    )
  ];

  const slug = [els.niche.value, els.cityState.value, els.country.value]
    .filter(Boolean)
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const res = await chrome.runtime.sendMessage({
    type: "DOWNLOAD_CSV",
    filename: `${slug || "gmaps-leads"}.csv`,
    csv: lines.join("\n")
  });

  if (!res?.ok) {
    setStatus(`CSV export failed: ${res?.error || "unknown error"}`);
  }
});

els.clearBtn.addEventListener("click", async () => {
  leads = [];
  await saveState();
  const response = await chrome.runtime.sendMessage({ type: "CLEAR_GMAIL_HISTORY" });
  if (response?.ok) gmailQueueState = response.state;
  render();
  document.getElementById("outreachQueueStatus").textContent =
    "Queue: 0 queued, 0 sent, 0 failed.";
  document.getElementById("dashboardQueueStatus").textContent =
    "Queue: 0 queued, 0 sent, 0 failed.";
  setStatus("Cleared saved leads.");
});

const masterCsvFile = document.getElementById("masterCsvFile");
const csvMergeFiles = document.getElementById("csvMergeFiles");
const mergeCsvBtn = document.getElementById("mergeCsvBtn");
const mergeStatus = document.getElementById("mergeStatus");
masterCsvFile.addEventListener("change", () => {
  mergeCsvBtn.disabled = !masterCsvFile.files.length && !csvMergeFiles.files.length;
  mergeStatus.textContent = masterCsvFile.files.length
    ? `Master: ${masterCsvFile.files[0].name}.`
    : "No master CSV selected; current stored leads will be the master.";
});
csvMergeFiles.addEventListener("change", () => {
  mergeCsvBtn.disabled = !masterCsvFile.files.length && !csvMergeFiles.files.length;
  mergeStatus.textContent = `${csvMergeFiles.files.length} additional CSV file(s) selected.`;
});
mergeCsvBtn.addEventListener("click", async () => {
  const files = [...csvMergeFiles.files];
  const masterFile = masterCsvFile.files[0];
  if (!masterFile && !files.length) return;
  let masterRows = masterFile ? [] : [...leads];
  if (masterFile) {
    try {
      masterRows = parseCsv(await masterFile.text()).map(mapCsvLead);
    } catch (error) {
      mergeStatus.textContent = `Failed to read master ${masterFile.name}: ${error.message}`;
      return;
    }
  }
  const additional = [];
  for (const file of files) {
    try {
      const rows = parseCsv(await file.text());
      additional.push(...rows.map(mapCsvLead));
    } catch (error) {
      mergeStatus.textContent = `Failed to read ${file.name}: ${error.message}`;
      return;
    }
  }
  leads = deduplicateByPhoneEmail([...masterRows, ...additional]);
  await saveState();
  render();
  mergeStatus.textContent = `Merged master + ${files.length} additional file(s). ${leads.length} unique leads by phone/email.`;
});

const gmailStatus = document.getElementById("gmailStatus");
document.getElementById("sendGmailBtn").addEventListener("click", async () => {
  const statusFilter = document.getElementById("gmailStatusFilter").value;
  const recipients = leads
    .filter((lead) => {
      const emailStatus = lead.email_status || "Not sent";
      return primaryEmail(lead.email) &&
        (statusFilter === "All statuses" || emailStatus === statusFilter);
    })
    .map((lead) => ({
      email: primaryEmail(lead.email),
      data: {
        business_name: lead.business_name,
        type: lead.type,
        niche: lead.niche || els.niche.value.trim(),
        city_state: lead.city_state || els.cityState.value.trim(),
        country: lead.country || els.country.value.trim(),
        from_name: document.getElementById("gmailFromName").value.trim(),
        greeting: `Hi ${lead.business_name}`,
        email_status: lead.email_status || ""
      },
      force: statusFilter === "All statuses"
        ? ["Pending", "Failed"].includes(lead.email_status) ||
          lead.email_status === "Not sent"
        : ["Not sent", "Pending", "Failed", "Sent", "Resent"].includes(lead.email_status || "Not sent")
    }));
  if (!recipients.length) {
    gmailStatus.textContent = `No leads with email addresses and status "${statusFilter}".`;
    return;
  }
  gmailStatus.textContent = `Queueing ${recipients.length} Gmail outreach message(s)...`;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "ENQUEUE_GMAIL",
      subject: document.getElementById("gmailSubject").value,
      htmlTemplate: document.getElementById("gmailTemplate").value,
      fromName: document.getElementById("gmailFromName").value.trim(),
      emailSendDelayMin: Number(document.getElementById("emailSendDelayMin").value) || 0,
      emailSendDelayMax: Number(document.getElementById("emailSendDelayMax").value) || 0,
      force: false,
      recipients
    });
    if (!result?.ok) throw new Error(result?.error || "Queue failed.");
    gmailStatus.textContent = `Queued ${result.queued}. Skipped ${result.skipped} already sent/in queue.`;
  } catch (error) {
    gmailStatus.textContent = `Gmail send failed: ${error.message}. Check the local server and .env.`;
  }
});

const whatsappStatus = document.getElementById("whatsappStatus");
document.getElementById("sendWhatsappBtn").addEventListener("click", async () => {
  const defaultCode = document.getElementById("whatsappCountryCode").value.trim();
  const maxLinks = Number(document.getElementById("whatsappMaxLinks").value) || 10;
  const template = document.getElementById("whatsappTemplate").value;
  const links = [];
  for (const lead of leads) {
    const number = whatsappNumber(lead.phone_whatsapp, defaultCode);
    if (!number) continue;
    const data = {
      business_name: lead.business_name,
      type: lead.type,
      niche: lead.niche || els.niche.value.trim(),
      city_state: lead.city_state || els.cityState.value.trim(),
      country: lead.country || els.country.value.trim()
    };
    links.push(`https://wa.me/${number}?text=${encodeURIComponent(templateReplace(template, data))}`);
    if (links.length >= maxLinks) break;
  }
  if (!links.length) {
    whatsappStatus.textContent = "No usable phone numbers found.";
    return;
  }
  for (const link of links) await chrome.tabs.create({ url: link, active: false });
  whatsappStatus.textContent = `Opened ${links.length} WhatsApp Web link(s). Send each message manually.`;
});

const settingsStatus = document.getElementById("settingsStatus");
const cardSelectionDelay = document.getElementById("cardSelectionDelay");
const emailSendDelayMin = document.getElementById("emailSendDelayMin");
const emailSendDelayMax = document.getElementById("emailSendDelayMax");
const gmailSubject = document.getElementById("gmailSubject");
const gmailFromName = document.getElementById("gmailFromName");
const gmailTemplate = document.getElementById("gmailTemplate");
const whatsappTemplate = document.getElementById("whatsappTemplate");
async function loadSettings() {
  const data = await chrome.storage.local.get("outreachSettings");
  const settings = data.outreachSettings || {};
  cardSelectionDelay.value = settings.cardSelectionDelay ?? 400;
  emailSendDelayMin.value = settings.emailSendDelayMin ?? 750;
  emailSendDelayMax.value = settings.emailSendDelayMax ?? 1500;
  els.scanWebsites.checked = settings.scanWebsites ?? true;
  els.fetchDetails.checked = settings.fetchDetails ?? true;
  els.includeSponsored.checked = settings.includeSponsored ?? true;
  els.maxScrolls.value = settings.maxScrolls ?? 15;
  els.maxDetails.value = settings.maxDetails ?? 80;
  els.concurrency.value = settings.concurrency ?? 4;
  gmailSubject.value = settings.gmailSubject ?? "Quick question for {{business_name}}";
  gmailFromName.value = settings.gmailFromName ?? "M.Helal";
  if (settings.gmailTemplate !== undefined) gmailTemplate.value = settings.gmailTemplate;
  whatsappTemplate.value = settings.whatsappTemplate ??
    "Hi {{business_name}}, I found your business in {{city_state}} and wanted to reach out. Would you be open to a quick conversation?";
}
async function saveSettings() {
  await chrome.storage.local.set({
    outreachSettings: {
      cardSelectionDelay: Math.max(0, Number(cardSelectionDelay.value) || 0),
      emailSendDelayMin: Math.max(0, Number(emailSendDelayMin.value) || 0),
      emailSendDelayMax: Math.max(0, Number(emailSendDelayMax.value) || 0),
      scanWebsites: els.scanWebsites.checked,
      fetchDetails: els.fetchDetails.checked,
      includeSponsored: els.includeSponsored.checked,
      maxScrolls: Number(els.maxScrolls.value) || 15,
      maxDetails: Number.isFinite(Number(els.maxDetails.value)) ? Number(els.maxDetails.value) : 80,
      concurrency: Number(els.concurrency.value) || 4,
      gmailSubject: gmailSubject.value,
      gmailFromName: gmailFromName.value,
      gmailTemplate: gmailTemplate.value,
      whatsappTemplate: whatsappTemplate.value
    }
  });
  settingsStatus.textContent = "Settings saved.";
}
cardSelectionDelay.addEventListener("change", saveSettings);
emailSendDelayMin.addEventListener("change", saveSettings);
emailSendDelayMax.addEventListener("change", saveSettings);
[
  els.scanWebsites,
  els.fetchDetails,
  els.includeSponsored,
  els.maxScrolls,
  els.maxDetails,
  els.concurrency
].forEach((control) => control.addEventListener("change", saveSettings));
[gmailSubject, gmailFromName, gmailTemplate, whatsappTemplate]
  .forEach((control) => control.addEventListener("change", saveSettings));

document.getElementById("startServerBtn").addEventListener("click", () => {
  const status = document.getElementById("serverStatus");
  status.textContent = "Starting local server...";
  chrome.runtime.sendNativeMessage(
    "com.leadextractor.server",
    { type: "START_SERVER" },
    (response) => {
      const error = chrome.runtime.lastError?.message;
      if (error) {
        status.textContent = `Server start failed: ${error}. Install the Native Messaging host first.`;
        return;
      }
      if (!response?.ok) {
        status.textContent = `Server start failed: ${response?.error || "unknown error"}.`;
        return;
      }
      status.textContent = response.alreadyRunning
        ? "Local server is already running."
        : "Local server started successfully.";
    }
  );
});

els.includeSponsored.addEventListener("change", render);

document.getElementById("dashboardBody").addEventListener("click", async (event) => {
  const mailButton = event.target.closest("[data-mail-index]");
  const removeButton = event.target.closest("[data-remove-index]");
  const status = document.getElementById("dashboardStatus");
  if (mailButton) {
    const lead = leads[Number(mailButton.dataset.mailIndex)];
    const email = primaryEmail(lead?.email);
    if (!email) {
      status.textContent = "This lead has no email address.";
      return;
    }
    const data = {
      business_name: lead.business_name,
      type: lead.type,
      niche: lead.niche || els.niche.value.trim(),
      city_state: lead.city_state || els.cityState.value.trim(),
      country: lead.country || els.country.value.trim(),
      from_name: document.getElementById("gmailFromName").value.trim(),
      email_status: lead.email_status || "",
      greeting: `Hi ${lead.business_name}`
    };
    const subject = templateReplace(document.getElementById("gmailSubject").value, data);
    const result = await chrome.runtime.sendMessage({
      type: "ENQUEUE_GMAIL",
      force: Boolean(gmailQueueState.sentEmails[email]) ||
        /^(Sent|Resent)$/i.test(lead.email_status || ""),
      subject,
      htmlTemplate: document.getElementById("gmailTemplate").value,
      fromName: document.getElementById("gmailFromName").value.trim(),
      emailSendDelayMin: 0,
      emailSendDelayMax: 0,
      recipients: [{ email, data }]
    });
    status.textContent = result?.ok && result.queued
      ? `Queued Gmail to ${email}.`
      : `Mail was not queued: ${result?.error || "already in queue"}`;
  }
  if (removeButton) {
    const index = Number(removeButton.dataset.removeIndex);
    const removed = leads[index]?.business_name || "lead";
    leads.splice(index, 1);
    await saveState();
    render();
    status.textContent = `Removed ${removed}.`;
  }
});

document.getElementById("dashboardBody").addEventListener("change", async (event) => {
  const statusSelect = event.target.closest("select[data-status-index]");
  if (statusSelect) {
    const index = Number(statusSelect.dataset.statusIndex);
    if (!Number.isInteger(index) || !leads[index]) return;
    leads[index].email_status = statusSelect.value;
    await saveState();
    render();
    document.getElementById("dashboardStatus").textContent =
      `Saved email status ${statusSelect.value} for ${leads[index].business_name || "lead"}.`;
    return;
  }
  const input = event.target.closest("input[data-index][data-field]");
  if (!input) return;
  const index = Number(input.dataset.index);
  const field = input.dataset.field;
  if (!Number.isInteger(index) || !leads[index] || !field) return;
  leads[index][field] = input.value.trim();
  await saveState();
  render();
  document.getElementById("dashboardStatus").textContent =
    `Saved ${field.replace(/_/g, " ")} for ${leads[index].business_name || "lead"}.`;
});

document.getElementById("dashboardSearch").addEventListener("input", renderDashboard);

document.getElementById("dashboardCheckDuplicatesBtn").addEventListener("click", () => {
  const parent = leads.map((_lead, index) => index);
  const find = (index) => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };
  const keyIndexes = new Map();
  leads.forEach((lead, index) => {
    const nameKey = cleanName(lead.business_name)
      .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const keys = [
      nameKey ? `n:${nameKey}` : "",
      normalizeSite(lead.website) ? `w:${normalizeSite(lead.website)}` : "",
      primaryEmail(lead.email) ? `e:${primaryEmail(lead.email)}` : "",
      normalizePhone(lead.phone_whatsapp).length >= 7
        ? `p:${normalizePhone(lead.phone_whatsapp)}`
        : ""
    ].filter(Boolean);
    for (const key of keys) {
      const prior = keyIndexes.get(key);
      if (prior !== undefined) union(index, prior);
      else keyIndexes.set(key, index);
    }
  });
  const groups = new Map();
  leads.forEach((_lead, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  });
  duplicateIndexes = new Set();
  let duplicateGroupCount = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    duplicateGroupCount++;
    group.forEach((index) => duplicateIndexes.add(index));
  }
  renderDashboard();
  document.getElementById("dashboardStatus").textContent =
    duplicateIndexes.size
      ? `Found ${duplicateIndexes.size} duplicate rows across ${duplicateGroupCount} groups. Highlighted rows are ready for cleanup.`
      : "No duplicate entries found.";
});

document.getElementById("dashboardExportBtn").addEventListener("click", async () => {
  const headers = [
    "Business Name",
    "Type",
    "Rating",
    "Website",
    "Email",
    "Phone / WhatsApp",
    "Sponsored Badge",
    "Niche",
    "City / State",
    "Country",
    "Maps URL",
    "Email Status",
    "Email Sent At"
  ];
  const csvEscape = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = leads.map((lead) => [
    lead.business_name,
    lead.type,
    lead.rating,
    lead.website,
    lead.email,
    lead.phone_whatsapp,
    lead.badge,
    lead.niche,
    lead.city_state,
    lead.country,
    lead.maps_url,
    lead.email_status,
    lead.email_sent_at
  ]);
  const csv = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map(csvEscape).join(","))
  ].join("\n");
  const date = new Date().toISOString().slice(0, 10);
  const response = await chrome.runtime.sendMessage({
    type: "DOWNLOAD_CSV",
    filename: `master-leads-${date}.csv`,
    csv
  });

  const status = document.getElementById("dashboardStatus");
  status.textContent = response?.ok
    ? `Exported ${leads.length} edited lead(s) to master CSV.`
    : `Master CSV export failed: ${response?.error || "unknown error"}`;
});

document.getElementById("dashboardScanMissingBtn").addEventListener("click", async () => {
  const button = document.getElementById("dashboardScanMissingBtn");
  const status = document.getElementById("dashboardStatus");
  const missing = leads.filter((lead) =>
    lead.website && !primaryEmail(lead.email)
  );
  if (!missing.length) {
    status.textContent = "No leads with a website and missing email.";
    return;
  }
  button.disabled = true;
  status.textContent = `Scanning ${missing.length} lead(s) with missing email...`;
  await scanLeadsWithPool(missing, Number(els.concurrency.value) || 4, {
    shouldContinue: () => true,
    reportStatus: (text) => {
      status.textContent = text;
    }
  });
  leads = deduplicate(leads);
  await saveState();
  render();
  button.disabled = false;
  status.textContent = `Finished scanning ${missing.length} lead(s) with missing email.`;
});

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    activateTab(tab.dataset.tab);
  });
});

function activateTab(tabName) {
  document.querySelectorAll(".tab").forEach((button) => {
    const active = button.dataset.tab === tabName;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.hidden = panel.id !== `tab-${tabName}`;
  });
}

document.getElementById("dashboardFullScreenBtn").addEventListener("click", async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL("popup.html#dashboard") });
});

document.getElementById("dashboardDefaultSizeBtn").addEventListener("click", async () => {
  await chrome.windows.create({
    url: chrome.runtime.getURL("popup.html#dashboard"),
    type: "popup",
    width: 600,
    height: 700,
    focused: true
  });
  chrome.tabs.getCurrent((tab) => {
    if (tab?.id) chrome.tabs.remove(tab.id);
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "GMAIL_STATUS" && msg.state) {
    gmailQueueState = msg.state;
    render();
    const counts = {
      queued: msg.state.queue?.filter((item) => item.status === "queued" || item.status === "waiting-server").length || 0,
      processing: msg.state.queue?.filter((item) => item.status === "processing").length || 0,
      sent: Object.keys(msg.state.sentEmails || {}).length,
      failed: msg.state.queue?.filter((item) => item.status === "failed").length || 0
    };
    document.getElementById("outreachQueueStatus").textContent =
      `Queue: ${counts.queued + counts.processing} queued, ${counts.sent} sent, ${counts.failed} failed.`;
    document.getElementById("dashboardQueueStatus").textContent =
      `Queue: ${counts.queued + counts.processing} queued, ${counts.sent} sent, ${counts.failed} failed.`;
  }
  if (msg?.type === "PARTIAL_LEADS" && Array.isArray(msg.leads)) {
    leads = deduplicate([...leads, ...msg.leads]);
    render();
    setStatus(`Progress ${msg.round}/${msg.maxScrolls} — ${leads.length} unique leads...`);
  }
});

(async function init() {
  const dashboardTabView = location.hash === "#dashboard";
  if (dashboardTabView) {
    document.body.classList.add("dashboard-tab-view");
    activateTab("dashboard");
    document.getElementById("dashboardFullScreenBtn").hidden = true;
  }
  try {
    const emailHtmlResponse = await fetch(chrome.runtime.getURL("email.html"));
    if (!emailHtmlResponse.ok) throw new Error(`HTTP ${emailHtmlResponse.status}`);
    const emailHtml = await emailHtmlResponse.text();
    document.getElementById("gmailTemplate").value = emailHtml
      .replace("{{greeting}}", "Hi {{business_name}}")
      .replace("<p style=\"margin:0;font-size:15px;font-weight:700;color:#0f172a;\">M.Helal</p>", "<p style=\"margin:0;font-size:15px;font-weight:700;color:#0f172a;\">{{from_name}}</p>");
  } catch (_) {
    document.getElementById("gmailTemplate").value =
      '<p>Hi {{business_name}},</p><p>I found your business in {{city_state}} and wanted to reach out.</p><p>Best,<br>{{from_name}}</p>';
  }
  await loadSettings();
  const gmailStatusResponse = await chrome.runtime.sendMessage({ type: "GET_GMAIL_STATUS" });
  if (gmailStatusResponse?.ok) {
    gmailQueueState = gmailStatusResponse.state;
    document.getElementById("outreachQueueStatus").textContent =
      `Queue: ${gmailStatusResponse.counts.queued + gmailStatusResponse.counts.processing} queued, ${gmailStatusResponse.counts.sent} sent, ${gmailStatusResponse.counts.failed} failed.`;
    document.getElementById("dashboardQueueStatus").textContent =
      `Queue: ${gmailStatusResponse.counts.queued + gmailStatusResponse.counts.processing} queued, ${gmailStatusResponse.counts.sent} sent, ${gmailStatusResponse.counts.failed} failed.`;
  }
  const data = await chrome.storage.local.get([STORAGE_KEY, "queryMeta"]);
  if (Array.isArray(data[STORAGE_KEY])) leads = deduplicate(data[STORAGE_KEY]);
  if (data.queryMeta) {
    els.niche.value = data.queryMeta.niche || "";
    els.cityState.value = data.queryMeta.cityState || "";
    els.country.value = data.queryMeta.country || "";
  }
  render();
})();