const countrySelect = document.getElementById("countrySelect");
const countryManual = document.getElementById("countryManual");
const stateInput = document.getElementById("state");
const relayTokenInput = document.getElementById("relayToken");
const RELAY_URL = "http://127.0.0.1:3847";

countrySelect.addEventListener("change", () => {
  countryManual.style.display = countrySelect.value === "__manual__" ? "block" : "none";
});

function getSelectedLocation() {
  const country = countrySelect.value === "__manual__"
    ? countryManual.value.trim()
    : countrySelect.value;
  return { country, state: stateInput.value.trim() };
}

function setStatus(msg) {
  document.getElementById("status").textContent = msg;
}

function renderLiveState(state) {
  if (!state || !state.message) return;
  const counts =
    typeof state.total === "number"
      ? ` [${state.completed || 0}/${state.total} | Emails: ${state.emails || 0} | WA: ${state.whatsapp || 0}]`
      : "";
  setStatus(`${state.message}${counts}`);
}

chrome.storage.local.get(["liveScrapeState", "relayToken"], ({ liveScrapeState, relayToken }) => {
  renderLiveState(liveScrapeState);
  relayTokenInput.value = relayToken || "";
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.liveScrapeState) {
    renderLiveState(changes.liveScrapeState.newValue);
  }
});

document.getElementById("startBtn").addEventListener("click", async () => {
  const niche = document.getElementById("niche").value.trim();
  const { country, state } = getSelectedLocation();
  const targetText = document.getElementById("limit").value.trim();
  const token = relayTokenInput.value.trim();

  if (!niche || !country) {
    setStatus("Please enter a niche and select or type a country.");
    return;
  }

  const targetCount = targetText ? Number(targetText) : null;
  if (targetText && (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > 1000)) {
    setStatus("Minimum leads must be a whole number from 1 to 1,000, or left blank.");
    return;
  }
  if (token.length < 32) {
    setStatus("Enter the relay token configured in smtp-relay/.env (at least 32 characters).");
    return;
  }

  const locationStr = [state, country].filter(Boolean).join(", ");
  const searchTerm = `${niche} in ${locationStr}`;
  const url = `https://www.google.com/maps/search/${encodeURIComponent(searchTerm)}`;
  const collectEmails = document.getElementById("collectEmails").checked;
  const checkWhatsapp = document.getElementById("checkWhatsapp").checked;

  try {
    if (collectEmails || checkWhatsapp) {
      const origins = ["http://*/*", "https://*/*"];
      if (!(await chrome.permissions.request({ origins }))) {
        throw new Error("Website access is required for email or WhatsApp checks. Disable both checks to continue without it.");
      }
    }

    await chrome.storage.local.set({ relayToken: token });
    let health;
    try {
      health = await fetch(`${RELAY_URL}/health`);
    } catch {
      throw new Error("Cannot reach the local relay. Start smtp-relay and verify RELAY_ALLOWED_ORIGINS in its .env file.");
    }
    if (!health.ok) throw new Error(`Local relay returned HTTP ${health.status}`);

    const startedAt = Date.now();
    const scrapeJob = {
      niche,
      searchTerm,
      country,
      state,
      targetCount,
      collectEmails,
      checkWhatsapp,
      relayToken: token,
      startedAt
    };
    await chrome.storage.local.set({
      scrapeJob,
      liveScrapeState: {
        running: true,
        searchTerm,
        message: "Opening Google Maps search...",
        updatedAt: startedAt
      }
    });

    const tab = await chrome.tabs.create({ url });
    scrapeJob.tabId = tab.id;
    await chrome.storage.local.set({ scrapeJob });
    setStatus(`Opening Maps for "${searchTerm}"...`);
    await waitForTabLoad(tab.id);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  } catch (err) {
    setStatus(err?.message || "Could not start the search and collection job.");
  }
});

async function waitForTabLoad(tabId) {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(new Error("Google Maps did not finish loading in time."));
    }, 60000);

    function onUpdated(updatedTabId, changeInfo) {
      if (updatedTabId !== tabId || changeInfo.status !== "complete") return;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.status === "complete") onUpdated(tabId, { status: "complete" });
    }).catch((err) => {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(err);
    });
  });
}