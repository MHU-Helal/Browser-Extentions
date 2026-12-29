window.addEventListener("error", (e) => {
  const el = document.getElementById("statusText");
  if (el) el.textContent = `JS Error: ${e.message} (${e.filename}:${e.lineno})`;
});

window.addEventListener("unhandledrejection", (e) => {
  const el = document.getElementById("statusText");
  if (el) el.textContent = `Promise Error: ${e.reason?.message || e.reason}`;
});

let allLeads = [];
let stopRequested = false;
let activeTabId = null;
let activeJobId = null;
let jobConfig = { collectEmails: true, checkWhatsapp: true, searchTerm: "", targetCount: null };
let persistenceQueue = Promise.resolve();
let persistenceError = null;
let sendingReady = false;
let sendingInProgress = false;
const RELAY_URL = "http://127.0.0.1:3847";

const statusText = document.getElementById("statusText");
const progressBar = document.getElementById("progressBar");
const resultsBody = document.getElementById("resultsBody");
const stopBtn = document.getElementById("stopBtn");
const exportBtn = document.getElementById("exportBtn");
const sendAllBtn = document.getElementById("sendAllBtn");
const filterInput = document.getElementById("filterInput");
const hideSponsored = document.getElementById("hideSponsored");
const searchSubtitle = document.getElementById("searchSubtitle");

stopBtn.addEventListener("click", async () => {
  stopRequested = true;
  stopBtn.disabled = true;
  publishStatus("Stopping scrape...", { running: true });
  if (activeTabId) {
    chrome.tabs.sendMessage(activeTabId, { action: "STOP_SCRAPE" }).catch(() => {});
  }
});

exportBtn.addEventListener("click", () => {
  downloadCSV(allLeads, jobConfig.collectEmails, jobConfig.checkWhatsapp);
});

sendAllBtn.addEventListener("click", async () => {
  const pending = allLeads.filter(isEligibleToSend);
  if (pending.length === 0) {
    publishStatus("No unsent leads with valid email addresses.", { running: false });
    return;
  }
  if (!window.confirm(`Send the template email to ${pending.length} eligible leads?`)) return;
  await sendTemplateEmails(pending);
});

resultsBody.addEventListener("click", async (event) => {
  const button = event.target.closest(".send-lead-btn");
  if (!button || button.disabled) return;
  const lead = allLeads.find((item) => item.leadKey === button.dataset.leadKey);
  if (lead) await sendTemplateEmails([lead]);
});

filterInput.addEventListener("input", applyFiltersAndRender);
hideSponsored.addEventListener("change", applyFiltersAndRender);

function applyFiltersAndRender() {
  renderTable(filterInput.value.trim().toLowerCase(), hideSponsored.checked);
}

function publishStatus(message, extra = {}) {
  statusText.textContent = message;
  chrome.storage.local.set({
    liveScrapeState: {
      searchTerm: jobConfig.searchTerm || "",
      message,
      updatedAt: Date.now(),
      ...extra
    }
  }).catch(() => {});
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    )
  ]);
}

async function resolveMapsTab(preferredTabId) {
  if (preferredTabId) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab && tab.url && /google\.[^/]+\/maps/.test(tab.url)) return tab;
    } catch {}
  }
  const tabs = await chrome.tabs.query({});
  return tabs.find((t) => t.url && /google\.[^/]+\/maps/.test(t.url)) || null;
}

async function ensureContentScript(tabId) {
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const ping = await withTimeout(chrome.tabs.sendMessage(tabId, { action: "PING" }), 1500, "PING");
      if (ping?.ok) return true;
    } catch {
      try {
        await withTimeout(
          chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }),
          3000,
          "Injection"
        );
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }
  return false;
}

function queueLeadSave(leads) {
  if (!leads.length) return persistenceQueue;
  persistenceQueue = persistenceQueue.catch(() => {}).then(async () => {
    for (let offset = 0; offset < leads.length; offset += 100) {
      const batch = leads.slice(offset, offset + 100).map((lead) => {
        const stableKey = getLeadKey(lead);
        lead.leadKey = stableKey;
        return {
          ...lead,
          leadKey: stableKey,
          country: jobConfig.country || "",
          state: jobConfig.state || "",
          niche: jobConfig.niche || "",
          email: ["Queued...", "Skipped"].includes(lead.email) ? "" : lead.email,
          whatsapp: ["Queued...", "Skipped"].includes(lead.whatsapp) ? "" : lead.whatsapp
        };
      });
      const response = await fetch(`${RELAY_URL}/leads/upsert`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-relay-token": jobConfig.relayToken
        },
        body: JSON.stringify({ leads: batch })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || `Local lead file returned HTTP ${response.status}`);
      }
    }
    persistenceError = null;
  });
  persistenceQueue.catch((err) => {
    persistenceError = err;
    publishStatus(`Local save failed: ${err.message}`, { running: true });
  });
  return persistenceQueue;
}

async function enrichAllLeads() {
  if (!jobConfig.collectEmails && !jobConfig.checkWhatsapp) {
    progressBar.style.width = "100%";
    return;
  }

  const concurrency = 4;
  let cursor = 0;
  let completed = 0;

  async function worker() {
    while (cursor < allLeads.length && !stopRequested) {
      const idx = cursor++;
      const lead = allLeads[idx];
      const enriched = await enrichViaBackground(lead.website, lead.phone);
      if (jobConfig.collectEmails) lead.email = enriched.email;
      if (jobConfig.checkWhatsapp) lead.whatsapp = enriched.whatsapp;
      lead._enriched = true;

      completed++;
      const pct = Math.min(100, Math.round((completed / allLeads.length) * 100));
      progressBar.style.width = `${pct}%`;

      const counts = updateStats();
      publishStatus(`Enriching ${completed} of ${allLeads.length}: ${lead.name}`, {
        running: true,
        completed,
        total: allLeads.length,
        emails: counts.emailCount,
        whatsapp: counts.waCount
      });
      applyFiltersAndRender();
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
}

function init() {
  let scrapeCompleteResolver;
  const scrapeDonePromise = new Promise((resolve) => {
    scrapeCompleteResolver = resolve;
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.jobId !== activeJobId) return;

    if (msg.action === "SCRAPE_HEARTBEAT") {
      if (msg.phase === "scrolling") {
        const pct = msg.target
          ? Math.min(35, Math.round((msg.loaded / msg.target) * 35))
          : 15;
        progressBar.style.width = `${pct}%`;
        const detail = msg.target
          ? `${msg.loaded} / ${msg.target}`
          : `${msg.loaded} loaded; scanning to the bottom`;
        publishStatus(`Scrolling Maps feed: ${detail} listings...`, {
          running: true,
          completed: 0,
          total: msg.target || undefined,
          emails: 0,
          whatsapp: 0
        });
      } else if (msg.phase === "parsing") {
        const pct = msg.target
          ? 35 + Math.round((msg.loaded / msg.target) * 25)
          : 50;
        progressBar.style.width = `${Math.min(60, pct)}%`;
      }
    }

    if (msg.action === "SCRAPE_BATCH") {
      const incoming = (msg.items || []).map((lead) => ({
        ...lead,
        sponsored: Boolean(lead.sponsored),
        mapsUrl: lead.mapsUrl || "N/A",
        email: jobConfig.collectEmails ? "Queued..." : "Skipped",
        whatsapp: jobConfig.checkWhatsapp ? "Queued..." : "Skipped",
        waLink: buildWaLink(lead.phone),
        _enriched: false
      }));

      allLeads.push(...incoming);
      void queueLeadSave(incoming);
      exportBtn.disabled = allLeads.length === 0;

      const pct = jobConfig.targetCount
        ? 35 + Math.min(25, Math.round((allLeads.length / jobConfig.targetCount) * 25))
        : 50;
      progressBar.style.width = `${pct}%`;

      const counts = updateStats();
      publishStatus(`Scraped ${allLeads.length} listings (batch ${msg.index}/${msg.total})...`, {
        running: true,
        completed: allLeads.length,
        total: jobConfig.targetCount || undefined,
        emails: counts.emailCount,
        whatsapp: counts.waCount
      });
      applyFiltersAndRender();
    }

    if (msg.action === "SCRAPE_COMPLETE") {
      scrapeCompleteResolver({ stopped: Boolean(msg.stopped) });
    }

    if (msg.action === "SCRAPE_ERROR") {
      scrapeCompleteResolver({ error: msg.error || "Scrape failed" });
    }
  });

  (async () => {
    try {
      publishStatus("Reading scrape job...", { running: true });
      const { scrapeJob } = await chrome.storage.local.get("scrapeJob");
      if (!scrapeJob) {
        publishStatus("No active scrape job found.", { running: false });
        stopBtn.disabled = true;
        return;
      }

      jobConfig = scrapeJob;
      activeJobId = String(scrapeJob.startedAt || Date.now());
      searchSubtitle.textContent = `Search: ${scrapeJob.searchTerm || "Google Maps"} (${
        scrapeJob.targetCount ? `Target: ${scrapeJob.targetCount}` : "Scanning to bottom"
      })`;

      const mapsTab = await resolveMapsTab(scrapeJob.tabId);
      if (!mapsTab) {
        publishStatus("No Google Maps tab found.", { running: false });
        stopBtn.disabled = true;
        return;
      }
      activeTabId = mapsTab.id;

      const ready = await ensureContentScript(mapsTab.id);
      if (!ready) {
        publishStatus("Could not connect to Google Maps tab. Refresh Maps and try again.", { running: false });
        stopBtn.disabled = true;
        return;
      }

      publishStatus(
        scrapeJob.targetCount
          ? `Collecting at least ${scrapeJob.targetCount} listings from Google Maps...`
          : "Collecting listings until the Maps results reach the bottom...",
        { running: true }
      );
      await chrome.tabs.sendMessage(mapsTab.id, {
        action: "START_SCRAPE_STREAM",
        jobId: activeJobId,
        limit: scrapeJob.targetCount
      });

      const scrapeOutcome = await scrapeDonePromise;
      if (scrapeOutcome?.error) {
        publishStatus(`Scrape error: ${scrapeOutcome.error}`, { running: false });
        stopBtn.disabled = true;
        return;
      }

      await enrichAllLeads();

      try {
        await queueLeadSave(allLeads);
        await persistenceQueue;
        if (persistenceError) throw persistenceError;
      } catch (err) {
        downloadCSV(allLeads, jobConfig.collectEmails, jobConfig.checkWhatsapp);
        publishStatus(`Local save failed: ${err.message}. A CSV backup was downloaded.`, {
          running: false
        });
        stopBtn.disabled = true;
        return;
      }

      try {
        await syncEmailStatuses();
      } catch (err) {
        publishStatus(`Leads were saved, but email statuses could not be loaded: ${err.message}`, {
          running: false
        });
        stopBtn.disabled = true;
        return;
      }
      sendingReady = true;
      updateSendControls();
      applyFiltersAndRender();

      const finalCounts = updateStats();
      stopBtn.disabled = true;

      if (allLeads.length > 0) {
        downloadCSV(allLeads, jobConfig.collectEmails, jobConfig.checkWhatsapp);
      }

      const finalMsg =
        stopRequested || scrapeOutcome?.stopped
          ? `Stopped & exported ${allLeads.length} leads.`
          : `Complete! Exported ${allLeads.length} businesses.`;

      publishStatus(finalMsg, {
        running: false,
        completed: allLeads.length,
        total: allLeads.length,
        emails: finalCounts.emailCount,
        whatsapp: finalCounts.waCount
      });
    } catch (err) {
      publishStatus(`Error: ${err?.message || "Failed to run scraper."}`, { running: false });
      stopBtn.disabled = true;
    }
  })();
}

function enrichViaBackground(website, phone) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { action: "ENRICH_LEAD", website, phone },
      (res) => {
        if (chrome.runtime.lastError) {
          resolve({ email: "N/A", whatsapp: "Not Detected" });
          return;
        }
        resolve(res || { email: "N/A", whatsapp: "Not Detected" });
      }
    );
  });
}

function buildWaLink(phone) {
  if (!phone || phone === "N/A") return "N/A";
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 ? `https://wa.me/${digits}` : "N/A";
}

function updateStats() {
  document.getElementById("statTotal").textContent = allLeads.length;
  document.getElementById("statSponsored").textContent = allLeads.filter((l) => l.sponsored).length;

  const emailCount = allLeads.filter(
    (l) => l.email && !["N/A", "Queued...", "Scanning...", "Skipped"].includes(l.email)
  ).length;
  document.getElementById("statEmails").textContent = emailCount;
  updateSendControls();

  const waCount = allLeads.filter((l) => String(l.whatsapp).startsWith("Yes")).length;
  document.getElementById("statWhatsapp").textContent = waCount;

  const ratings = allLeads.map((l) => parseFloat(l.rating)).filter((n) => !Number.isNaN(n));
  document.getElementById("statRating").textContent = ratings.length
    ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)
    : "—";

  return { emailCount, waCount };
}

function getLeadKey(lead) {
  const mapsUrl = lead.mapsUrl && lead.mapsUrl !== "N/A" ? lead.mapsUrl.split("?")[0] : "";
  if (mapsUrl) return `maps:${mapsUrl}`;
  const fallbackKey = `${lead.name || ""}|${lead.website || ""}|${lead.phone || ""}`.toLowerCase();
  return fallbackKey.replace(/\|/g, "") ? `lead:${fallbackKey}` : "";
}

function emailRecipient(lead) {
  const email = String(lead.email || "").split(/[;,]/)[0].trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

function isEligibleToSend(lead) {
  return Boolean(
    sendingReady &&
    !sendingInProgress &&
    emailRecipient(lead) &&
    !["sent", "sending"].includes(String(lead.emailStatus || "").toLowerCase())
  );
}

async function syncEmailStatuses() {
  const response = await fetch(`${RELAY_URL}/leads`, {
    headers: { "x-relay-token": jobConfig.relayToken }
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.error || `Could not load local email statuses (HTTP ${response.status})`);
  }
  const savedByKey = new Map(result.leads.map((lead) => [lead["Lead Key"], lead]));
  allLeads.forEach((lead) => {
    const savedLead = savedByKey.get(lead.leadKey);
    lead.emailStatus = savedLead?.["Email Status"] || "pending";
    if (!emailRecipient(lead) && emailRecipient({ email: savedLead?.Email })) {
      lead.email = savedLead.Email;
    }
  });
}

async function sendTemplateEmails(leads) {
  if (sendingInProgress || !sendingReady) return;
  const eligible = leads.filter(isEligibleToSend);
  if (eligible.length === 0) {
    publishStatus("No selected leads are eligible to send.", { running: false });
    return;
  }

  sendingInProgress = true;
  sendAllBtn.disabled = true;
  applyFiltersAndRender();
  publishStatus(`Sending template emails to ${eligible.length} lead(s)...`, { running: true });
  try {
    const response = await fetch(`${RELAY_URL}/leads/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-relay-token": jobConfig.relayToken
      },
      body: JSON.stringify({ leadKeys: eligible.map((lead) => lead.leadKey) })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(result.error || `Email relay returned HTTP ${response.status}`);
    }

    const resultByKey = new Map(result.results.map((item) => [item.leadKey, item]));
    for (const lead of eligible) {
      const outcome = resultByKey.get(lead.leadKey);
      if (outcome) {
        lead.emailStatus = outcome.status;
        lead.emailError = outcome.error || "";
      }
    }
    const failed = result.results.filter((item) => item.status === "failed").length;
    const firstError = result.results.find((item) => item.error)?.error;
    publishStatus(
      `Sent ${result.sent} of ${eligible.length} template email(s).${
        failed ? ` ${failed} failed. ${firstError || ""}` : ""
      }`,
      { running: false }
    );
  } catch (err) {
    publishStatus(`Email send failed: ${err.message}`, { running: false });
  } finally {
    sendingInProgress = false;
    updateSendControls();
    applyFiltersAndRender();
  }
}

function updateSendControls() {
  const eligibleCount = allLeads.filter(isEligibleToSend).length;
  sendAllBtn.disabled = eligibleCount === 0 || sendingInProgress;
  sendAllBtn.textContent = eligibleCount
    ? `Send All Eligible (${eligibleCount})`
    : "Send All Eligible";
}

function renderTable(query = "", skipSponsored = false) {
  const filtered = allLeads.filter((l) => {
    if (skipSponsored && l.sponsored) return false;
    if (!query) return true;
    return [l.name, l.category, l.phone, l.email, l.website, l.mapsUrl, l.sponsored ? "sponsored" : "organic"]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  resultsBody.innerHTML = filtered
    .map((r, idx) => {
      const tagBadge = r.sponsored
        ? `<span class="badge badge-ad">Sponsored</span>`
        : `<span class="badge badge-no">Organic</span>`;
      const webCell =
        safeHttpUrl(r.website)
          ? `<a href="${escapeAttr(safeHttpUrl(r.website))}" target="_blank" rel="noopener">Visit</a>`
          : "N/A";
      const mapsCell =
        safeHttpUrl(r.mapsUrl)
          ? `<a href="${escapeAttr(safeHttpUrl(r.mapsUrl))}" target="_blank" rel="noopener">Maps</a>`
          : "N/A";
      const isWa = String(r.whatsapp).startsWith("Yes");
      const waBadge = `<span class="badge ${isWa ? "badge-yes" : "badge-no"}">${escapeHtml(r.whatsapp)}</span>`;
      const waLink =
        r.waLink && r.waLink !== "N/A"
          ? ` <a href="${escapeAttr(r.waLink)}" target="_blank" rel="noopener">Check</a>`
          : "";
      const canSend = isEligibleToSend(r);
      const emailStatus = String(r.emailStatus || "").toLowerCase();
      const sendCell = emailRecipient(r)
        ? `<button class="send-lead-btn" data-lead-key="${escapeAttr(r.leadKey || getLeadKey(r))}" ${
            canSend ? "" : "disabled"
          }>${emailStatus === "sent" ? "Sent" : emailStatus === "sending" ? "Sending..." : "Send"}</button>`
        : "—";

      return `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(r.name)}</strong></td>
          <td>${tagBadge}</td>
          <td>${escapeHtml(r.category)}</td>
          <td>${escapeHtml(r.rating)}</td>
          <td>${escapeHtml(r.phone)}</td>
          <td>${webCell}</td>
          <td>${mapsCell}</td>
          <td>${escapeHtml(r.email)}</td>
          <td>${waBadge}${waLink}</td>
          <td>${sendCell}</td>
        </tr>
      `;
    })
    .join("");
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}

function safeHttpUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : "";
  } catch {
    return "";
  }
}

function sanitizeFilenameTerm(term) {
  return (term || "google_maps_leads")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "google_maps_leads";
}

function downloadCSV(rows, includeEmails, includeWhatsapp) {
  const headers = [
    "Name",
    "Sponsored",
    "Country",
    "State / Province",
    "Search Term",
    "Category",
    "Website",
    "Google Maps Link",
    "Phone",
    "Rating"
  ];
  if (includeEmails) headers.push("Email");
  if (includeWhatsapp) headers.push("WhatsApp", "WA Direct Link");

  const escapeCSV = (val) => {
    const value = String(val ?? "");
    const safeValue = /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
    return `"${safeValue.replace(/"/g, '""')}"`;
  };
  const csvContent = [
    headers.join(","),
    ...rows.map((r) => {
      const cols = [
        r.name,
        r.sponsored ? "Yes" : "No",
        r.country || jobConfig.country,
        r.state || jobConfig.state,
        jobConfig.searchTerm,
        r.category,
        r.website,
        r.mapsUrl || "N/A",
        r.phone,
        r.rating
      ];
      if (includeEmails) cols.push(r.email || "N/A");
      if (includeWhatsapp) cols.push(r.whatsapp || "Not Detected", r.waLink || "N/A");
      return cols.map(escapeCSV).join(",");
    })
  ].join("\n");

  const safeTerm = sanitizeFilenameTerm(jobConfig.searchTerm);
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `google_maps_leads_${safeTerm}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

init();