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
let jobConfig = { collectEmails: true, checkWhatsapp: true };

const statusText = document.getElementById("statusText");
const progressBar = document.getElementById("progressBar");
const resultsBody = document.getElementById("resultsBody");
const stopBtn = document.getElementById("stopBtn");
const exportBtn = document.getElementById("exportBtn");
const filterInput = document.getElementById("filterInput");

stopBtn.addEventListener("click", () => {
  stopRequested = true;
  stopBtn.disabled = true;
  statusText.textContent = "Stopping after current business...";
});

exportBtn.addEventListener("click", () => {
  downloadCSV(allLeads, jobConfig.collectEmails, jobConfig.checkWhatsapp);
});

filterInput.addEventListener("input", () => {
  renderTable(filterInput.value.trim().toLowerCase());
});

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
    } catch {
      // Tab closed or stale
    }
  }
  const tabs = await chrome.tabs.query({});
  return tabs.find((t) => t.url && /google\.[^/]+\/maps/.test(t.url)) || null;
}

function sendTabMessage(tabId, message, timeoutMs = 6000) {
  return withTimeout(
    new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve(response);
      });
    }),
    timeoutMs,
    `Message ${message.action}`
  );
}

async function ensureContentScript(tabId) {
  try {
    const ping = await sendTabMessage(tabId, { action: "PING" }, 2500);
    if (ping?.ok) return true;
  } catch {
    // Not injected yet
  }

  try {
    await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"]
      }),
      5000,
      "Script injection"
    );
    const ping = await sendTabMessage(tabId, { action: "PING" }, 3000);
    return Boolean(ping?.ok);
  } catch (err) {
    console.warn("ensureContentScript failed:", err);
    return false;
  }
}

async function init() {
  try {
    statusText.textContent = "Reading scrape job...";
    const { scrapeJob } = await withTimeout(
      chrome.storage.local.get("scrapeJob"),
      4000,
      "Storage read"
    );

    if (!scrapeJob) {
      statusText.textContent = "No active scrape job found. Start one from the popup.";
      stopBtn.disabled = true;
      return;
    }

    jobConfig = scrapeJob;

    statusText.textContent = "Locating Google Maps tab...";
    const mapsTab = await resolveMapsTab(scrapeJob.tabId);
    if (!mapsTab) {
      statusText.textContent = "No Google Maps tab found. Open Google Maps search results first.";
      stopBtn.disabled = true;
      return;
    }

    statusText.textContent = "Checking Google Maps DOM...";
    const [domCheck] = await chrome.scripting.executeScript({
      target: { tabId: mapsTab.id },
      func: () => ({
        url: location.href,
        hasFeed: Boolean(document.querySelector('div[role="feed"]')),
        placeLinks: document.querySelectorAll('a[href*="/maps/place/"]').length
      })
    });

    if (!domCheck?.result?.hasFeed) {
      statusText.textContent = `Connected to ${domCheck?.result?.url || "Maps"}, but no results feed was found. Search a niche/city first.`;
      stopBtn.disabled = true;
      return;
    }

    statusText.textContent = "Injecting & pinging Maps scraper...";
    const ready = await ensureContentScript(mapsTab.id);
    if (!ready) {
      statusText.textContent = "Could not connect to Google Maps tab. Refresh Maps and try again.";
      stopBtn.disabled = true;
      return;
    }

    statusText.textContent = `Scraping up to ${scrapeJob.limit} listings from Google Maps...`;
    progressBar.style.width = "10%";

    const response = await sendTabMessage(
      mapsTab.id,
      { action: "SCRAPE", limit: scrapeJob.limit },
      180000
    );

    if (!response || !response.data) {
      statusText.textContent = `Scrape returned no data (${response?.error || "empty response"}).`;
      stopBtn.disabled = true;
      return;
    }

    allLeads = response.data.map((lead) => ({
      ...lead,
      email: scrapeJob.collectEmails ? "Scanning..." : "Skipped",
      whatsapp: scrapeJob.checkWhatsapp ? "Checking..." : "Skipped",
      waLink: buildWaLink(lead.phone)
    }));

    updateStats();
    renderTable();
    exportBtn.disabled = allLeads.length === 0;

    if (scrapeJob.collectEmails || scrapeJob.checkWhatsapp) {
      for (let i = 0; i < allLeads.length; i++) {
        if (stopRequested) break;

        const lead = allLeads[i];
        const pct = Math.round(((i + 1) / allLeads.length) * 100);
        progressBar.style.width = `${pct}%`;
        statusText.textContent = `Enriching ${i + 1} of ${allLeads.length}: ${lead.name}`;

        const enriched = await enrichViaBackground(lead.website, lead.phone);
        if (scrapeJob.collectEmails) lead.email = enriched.email;
        if (scrapeJob.checkWhatsapp) lead.whatsapp = enriched.whatsapp;

        updateStats();
        renderTable(filterInput.value.trim().toLowerCase());
      }
    } else {
      progressBar.style.width = "100%";
    }

    stopBtn.disabled = true;
    statusText.textContent = stopRequested
      ? `Stopped. ${allLeads.length} leads ready to export.`
      : `Complete! Scanned ${allLeads.length} businesses.`;
  } catch (err) {
    console.error("Dashboard init error:", err);
    statusText.textContent = `Error: ${err?.message || "Failed to initialize scraper."}`;
    stopBtn.disabled = true;
  }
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

  const emailCount = allLeads.filter(
    (l) => l.email && l.email !== "N/A" && l.email !== "Scanning..." && l.email !== "Skipped"
  ).length;
  document.getElementById("statEmails").textContent = emailCount;

  const waCount = allLeads.filter((l) => String(l.whatsapp).startsWith("Yes")).length;
  document.getElementById("statWhatsapp").textContent = waCount;

  const ratings = allLeads
    .map((l) => parseFloat(l.rating))
    .filter((n) => !Number.isNaN(n));
  document.getElementById("statRating").textContent = ratings.length
    ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)
    : "—";
}

function renderTable(query = "") {
  const filtered = query
    ? allLeads.filter((l) =>
        [l.name, l.category, l.phone, l.email, l.website]
          .join(" ")
          .toLowerCase()
          .includes(query)
      )
    : allLeads;

  resultsBody.innerHTML = filtered
    .map((r, idx) => {
      const webCell =
        r.website && r.website !== "N/A"
          ? `<a href="${escapeAttr(r.website)}" target="_blank" rel="noopener">Visit</a>`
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
          <td>${escapeHtml(r.category)}</td>
          <td>${escapeHtml(r.rating)}</td>
          <td>${escapeHtml(r.phone)}</td>
          <td>${webCell}</td>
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

function downloadCSV(rows, includeEmails, includeWhatsapp) {
  const headers = ["Name", "Category", "Website", "Phone", "Rating"];
  if (includeEmails) headers.push("Email");
  if (includeWhatsapp) headers.push("WhatsApp", "WA Direct Link");

  const escapeCSV = (val) => `"${String(val || "").replace(/"/g, '""')}"`;
  const csvContent = [
    headers.join(","),
    ...rows.map((r) => {
      const cols = [r.name, r.category, r.website, r.phone, r.rating];
      if (includeEmails) cols.push(r.email || "N/A");
      if (includeWhatsapp) cols.push(r.whatsapp || "Not Detected", r.waLink || "N/A");
      return cols.map(escapeCSV).join(",");
    })
  ].join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "google_maps_leads.csv";
  a.click();
  URL.revokeObjectURL(url);
}

init();