document.getElementById("searchBtn").addEventListener("click", () => {
  const niche = document.getElementById("niche").value.trim();
  const city = document.getElementById("city").value.trim();
  if (!niche || !city) {
    setStatus("Please enter both a niche and a city.");
    return;
  }

  const query = encodeURIComponent(`${niche} in ${city}`);
  const url = `https://www.google.com/maps/search/${query}`;
  chrome.tabs.create({ url });
  setStatus("Maps opened. Wait for results to load, then click Export.");
});

document.getElementById("exportBtn").addEventListener("click", async () => {
  const limit = parseInt(document.getElementById("limit").value, 10) || 20;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab.url || !tab.url.includes("google.com/maps")) {
    setStatus("Please run this on a Google Maps search results tab.");
    return;
  }

  setStatus(`Scanning up to ${limit} listings... Keep this tab open.`);

  chrome.tabs.sendMessage(tab.id, { action: "SCRAPE", limit }, (response) => {
    if (chrome.runtime.lastError) {
      setStatus("Refresh the Google Maps page and try again.");
      return;
    }
    if (!response || !response.data || response.data.length === 0) {
      setStatus("No listings found. Make sure search results are visible.");
      return;
    }

    downloadCSV(response.data);
    setStatus(`Done! Exported ${response.data.length} businesses.`);
  });
});

function setStatus(msg) {
  document.getElementById("status").textContent = msg;
}

function downloadCSV(rows) {
  const headers = ["Name", "Category", "Website", "Phone", "Rating"];
  const escapeCSV = (val) => `"${String(val || "").replace(/"/g, '""')}"`;

  const csvContent = [
    headers.join(","),
    ...rows.map((r) =>
      [r.name, r.category, r.website, r.phone, r.rating].map(escapeCSV).join(",")
    )
  ].join("\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "google_maps_leads.csv";
  a.click();
  URL.revokeObjectURL(url);
}