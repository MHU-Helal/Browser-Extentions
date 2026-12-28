(() => {
  if (window.__LEAD_EXPORTER_LOADED__) return;
  window.__LEAD_EXPORTER_LOADED__ = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "PING") {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "SCRAPE") {
      scrapeListings(msg.limit || 20)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) =>
          sendResponse({ ok: false, error: err?.message || "Scrape failed", data: [] })
        );
      return true;
    }
  });

  async function scrapeListings(limit) {
    const feed = document.querySelector('div[role="feed"]');
    if (!feed) return [];

    let links = [];
    let attempts = 0;
    while (links.length < limit && attempts < 12) {
      feed.scrollBy(0, 1400);
      await sleep(1200);
      links = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
      attempts++;
    }

    const targets = links.slice(0, limit);
    const results = [];
    const seenNames = new Set();

    for (const link of targets) {
      link.scrollIntoView({ behavior: "smooth", block: "center" });
      link.click();
      await sleep(1800);

      const name =
        document.querySelector("h1.DUwDvf")?.innerText.trim() ||
        link.getAttribute("aria-label") ||
        "";

      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);

      const category =
        document.querySelector('button[jsaction*="category"]')?.innerText.trim() ||
        "N/A";

      const ratingEl = document.querySelector('div.F7nice span[aria-hidden="true"]');
      const rating = ratingEl ? ratingEl.innerText.trim() : "N/A";

      const websiteEl = document.querySelector('a[data-item-id="authority"]');
      const website = websiteEl ? websiteEl.href : "N/A";

      const phoneBtn = document.querySelector('button[data-item-id^="phone:"]');
      let phone = "N/A";
      if (phoneBtn) {
        const aria = phoneBtn.getAttribute("aria-label") || "";
        phone = aria.replace(/^Phone:\s*/i, "").trim() || phoneBtn.innerText.trim();
      }

      results.push({ name, category, website, phone, rating });
    }

    return results;
  }
})();