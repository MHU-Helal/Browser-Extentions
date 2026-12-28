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
let jobConfig = { collectEmails: true, checkWhatsapp: true, searchTerm: "", limit: 200 };

const statusText = document.getElementById("statusText");
const progressBar = document.getElementById("progressBar");
const resultsBody = document.getElementById("resultsBody");
const stopBtn = document.getElementById("stopBtn");
const exportBtn = document.getElementById("exportBtn");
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
  try {
    const ping = await withTimeout(chrome.tabs.sendMessage(tabId, { action: "PING" }), 2500, "PING");
    if (ping?.ok) return true;
  } catch {}

  try {
    await withTimeout(
      chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }),
      5000,
      "Injection"
    );
    const ping = await withTimeout(chrome.tabs.sendMessage(tabId, { action: "PING" }), 3000, "PING2");
    return Boolean(ping?.ok);
  } catch {
    return false;
  }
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

    if (msg.action === "SCRAPE_PROGRESS") {
      const pct = Math.min(35, Math.round((msg.loaded / Math.max(1, msg.target)) * 35));
      progressBar.style.width = `${pct}%`;
      publishStatus(`Scrolling Maps feed: loaded ${msg.loaded} / ${msg.target} listings...`, {
        running: true,
        completed: 0,
        total: msg.target,
        emails: 0,
        whatsapp: 0
      });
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
      exportBtn.disabled = allLeads.length === 0;

      const pct = 35 + Math.min(25, Math.round((allLeads.length / Math.max(1, jobConfig.limit)) * 25));
      progressBar.style.width = `${pct}%`;

      const counts = updateStats();
      publishStatus(`Scraped ${allLeads.length} listings (batch ${msg.index}/${msg.total})...`, {
        running: true,
        completed: allLeads.length,
        total: jobConfig.limit,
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
      searchSubtitle.textContent = `Search: ${scrapeJob.searchTerm || "Google Maps"} (Limit: ${scrapeJob.limit})`;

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

      publishStatus(`Streaming up to ${scrapeJob.limit} listings from Google Maps...`, { running: true });
      await chrome.tabs.sendMessage(mapsTab.id, {
        action: "START_SCRAPE_STREAM",
        jobId: activeJobId,
        limit: scrapeJob.limit
      });

      const scrapeOutcome = await scrapeDonePromise;
      if (scrapeOutcome?.error) {
        publishStatus(`Scrape error: ${scrapeOutcome.error}`, { running: false });
        stopBtn.disabled = true;
        return;
      }

      await enrichAllLeads();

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
      (res) => resolve(res || { email: "N/A", whatsapp: "Not Detected" })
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

  const waCount = allLeads.filter((l) => String(l.whatsapp).startsWith("Yes")).length;
  document.getElementById("statWhatsapp").textContent = waCount;

  const ratings = allLeads.map((l) => parseFloat(l.rating)).filter((n) => !Number.isNaN(n));
  document.getElementById("statRating").textContent = ratings.length
    ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)
    : "—";

  return { emailCount, waCount };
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
        r.website && r.website !== "N/A"
          ? `<a href="${escapeAttr(r.website)}" target="_blank" rel="noopener">Visit</a>`
          : "N/A";
      const mapsCell =
        r.mapsUrl && r.mapsUrl !== "N/A"
          ? `<a href="${escapeAttr(r.mapsUrl)}" target="_blank" rel="noopener">Maps</a>`
          : "N/A";
      const isWa = String(r.whatsapp).startsWith("Yes");
      const waBadge = `<span class="badge ${isWa ? "badge-yes" : "badge-no"}">${escapeHtml(r.whatsapp)}</span>`;
      const waLink =
        r.waLink && r.waLink !== "N/A"
          ? ` <a href="${escapeAttr(r.waLink)}" target="_blank" rel="noopener">Check</a>`
          : "";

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

function sanitizeFilenameTerm(term) {
  return (term || "google_maps_leads")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "google_maps_leads";
}

function downloadCSV(rows, includeEmails, includeWhatsapp) {
  const headers = ["Name", "Sponsored", "Category", "Website", "Google Maps Link", "Phone", "Rating"];
  if (includeEmails) headers.push("Email");
  if (includeWhatsapp) headers.push("WhatsApp", "WA Direct Link");

  const escapeCSV = (val) => `"${String(val || "").replace(/"/g, '""')}"`;
  const csvContent = [
    headers.join(","),
    ...rows.map((r) => {
      const cols = [
        r.name,
        r.sponsored ? "Yes" : "No",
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