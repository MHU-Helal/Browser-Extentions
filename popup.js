const LOCATIONS = {
  "Bangladesh": ["Dhaka", "Chattogram", "Sylhet", "Rajshahi", "Khulna", "Gazipur", "Narayanganj"],
  "United States": ["New York", "Los Angeles", "Chicago", "Houston", "Austin", "Miami", "San Francisco"],
  "United Arab Emirates": ["Dubai", "Abu Dhabi", "Sharjah", "Ajman"],
  "United Kingdom": ["London", "Manchester", "Birmingham", "Leeds", "Glasgow"],
  "Canada": ["Toronto", "Vancouver", "Montreal", "Calgary", "Ottawa"],
  "Australia": ["Sydney", "Melbourne", "Brisbane", "Perth", "Adelaide"],
  "India": ["Mumbai", "Delhi", "Bengaluru", "Hyderabad", "Chennai", "Kolkata"],
  "Singapore": ["Singapore"],
  "Germany": ["Berlin", "Munich", "Frankfurt", "Hamburg"],
  "Saudi Arabia": ["Riyadh", "Jeddah", "Dammam", "Mecca"]
};

const countrySelect = document.getElementById("countrySelect");
const countryManual = document.getElementById("countryManual");
const citySelect = document.getElementById("citySelect");
const cityManual = document.getElementById("cityManual");

Object.keys(LOCATIONS).forEach((country) => {
  const opt = document.createElement("option");
  opt.value = country;
  opt.textContent = country;
  countrySelect.appendChild(opt);
});

countrySelect.addEventListener("change", () => {
  const val = countrySelect.value;
  countryManual.style.display = val === "__manual__" ? "block" : "none";

  citySelect.innerHTML = '<option value="">-- Select City --</option>';
  if (val && LOCATIONS[val]) {
    LOCATIONS[val].forEach((city) => {
      const opt = document.createElement("option");
      opt.value = city;
      opt.textContent = city;
      citySelect.appendChild(opt);
    });
  }
  const manualOpt = document.createElement("option");
  manualOpt.value = "__manual__";
  manualOpt.textContent = "Manual Input...";
  citySelect.appendChild(manualOpt);

  cityManual.style.display = "none";
});

citySelect.addEventListener("change", () => {
  cityManual.style.display = citySelect.value === "__manual__" ? "block" : "none";
});

function getSelectedLocation() {
  const country =
    countrySelect.value === "__manual__"
      ? countryManual.value.trim()
      : countrySelect.value;
  const city =
    citySelect.value === "__manual__"
      ? cityManual.value.trim()
      : citySelect.value;
  return { country, city };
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

// Show live scrape progress when reopening the popup
chrome.storage.local.get("liveScrapeState", ({ liveScrapeState }) => {
  renderLiveState(liveScrapeState);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.liveScrapeState) {
    renderLiveState(changes.liveScrapeState.newValue);
  }
});

document.getElementById("searchBtn").addEventListener("click", () => {
  const niche = document.getElementById("niche").value.trim();
  const { country, city } = getSelectedLocation();

  if (!niche || (!city && !country)) {
    setStatus("Please enter a niche and select or type a city/country.");
    return;
  }

  const locationStr = [city, country].filter(Boolean).join(", ");
  const searchTerm = `${niche} in ${locationStr}`;
  const url = `https://www.google.com/maps/search/${encodeURIComponent(searchTerm)}`;
  chrome.tabs.create({ url });
  setStatus(`Opened Maps for "${searchTerm}". Wait for results, then click Scrape.`);
});

document.getElementById("exportBtn").addEventListener("click", async () => {
  const niche = document.getElementById("niche").value.trim();
  const { country, city } = getSelectedLocation();
  const locationStr = [city, country].filter(Boolean).join(", ");
  const searchTerm = niche && locationStr ? `${niche} in ${locationStr}` : niche || locationStr || "google_maps_search";

  const limit = parseInt(document.getElementById("limit").value, 10) || 20;
  const collectEmails = document.getElementById("collectEmails").checked;
  const checkWhatsapp = document.getElementById("checkWhatsapp").checked;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !/google\.[^/]+\/maps/.test(tab.url)) {
    setStatus("Please run this on a Google Maps search results tab.");
    return;
  }

  const scrapeJob = {
    tabId: tab.id,
    searchTerm,
    limit,
    collectEmails,
    checkWhatsapp,
    startedAt: Date.now()
  };

  await chrome.storage.local.set({
    scrapeJob,
    liveScrapeState: {
      running: true,
      searchTerm,
      message: "Starting dashboard scraper...",
      updatedAt: Date.now()
    }
  });

  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
});