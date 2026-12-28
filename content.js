const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "SCRAPE") {
    scrapeListings(msg.limit).then((data) => sendResponse({ data }));
    return true; // Keeps the message channel open for async response
  }
});

async function scrapeListings(limit) {
  const feed = document.querySelector('div[role="feed"]');
  if (!feed) return [];

  // 1. Scroll the feed to load enough listings
  let links = [];
  let attempts = 0;
  while (links.length < limit && attempts < 10) {
    feed.scrollBy(0, 1200);
    await sleep(1200);
    links = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
    attempts++;
  }

  const targets = links.slice(0, limit);
  const results = [];
  const seenNames = new Set();

  // 2. Click each listing to open its details panel and extract fields
  for (const link of targets) {
    link.scrollIntoView({ behavior: "smooth", block: "center" });
    link.click();
    await sleep(1800); // Allow the side panel to populate

    const name =
      document.querySelector("h1.DUwDvf")?.innerText.trim() ||
      link.getAttribute("aria-label") ||
      "";

    if (!name || seenNames.has(name)) continue;
    seenNames.add(name);

    // Category button usually sits directly below the title
    const category =
      document.querySelector('button[jsaction*="category"]')?.innerText.trim() ||
      "N/A";

    // Rating
    const ratingEl = document.querySelector('div.F7nice span[aria-hidden="true"]');
    const rating = ratingEl ? ratingEl.innerText.trim() : "N/A";

    // Website link
    const websiteEl = document.querySelector('a[data-item-id="authority"]');
    const website = websiteEl ? websiteEl.href : "N/A";

    // Phone number (extracted via data-item-id or aria-label)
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