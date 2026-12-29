(() => {
  if (window.__LEAD_EXPORTER_LOADED__) return;
  window.__LEAD_EXPORTER_LOADED__ = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let stopFlag = false;

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "PING") {
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "STOP_SCRAPE") {
      stopFlag = true;
      sendResponse({ ok: true });
      return false;
    }

    if (msg.action === "START_SCRAPE_STREAM") {
      stopFlag = false;
      const requestedCount = Number(msg.limit);
      const targetCount =
        Number.isInteger(requestedCount) && requestedCount > 0
          ? Math.min(requestedCount, 1000)
          : null;
      runStreamScrape(targetCount, String(msg.jobId || ""));
      sendResponse({ ok: true });
      return false;
    }
  });

  function isSponsoredCard(linkEl) {
    const card =
      linkEl.closest('div[jsaction*="mouseover"]') ||
      linkEl.closest('div[role="article"]') ||
      linkEl.parentElement?.parentElement?.parentElement;
    if (!card) return false;

    const text = (card.innerText || "").toLowerCase();
    const aria = (card.getAttribute("aria-label") || "").toLowerCase();

    if (/\bsponsored\b|\bad\b\s*·|\bpromoted\b/.test(text)) return true;
    if (/\bsponsored\b|\bad\b/.test(aria)) return true;
    if (card.querySelector('[data-ad], [aria-label*="Sponsored" i], [aria-label*="Ad" i]')) {
      return true;
    }
    return false;
  }

  function emit(action, payload) {
    try {
      chrome.runtime.sendMessage({ action, ...payload }, () => {
        void chrome.runtime.lastError;
      });
    } catch {}
  }

  async function saveBuffer(jobId, patch) {
    if (!jobId) return;
    const key = `streamBuffer_${jobId}`;
    try {
      const current = (await chrome.storage.local.get(key))[key] || { items: [] };
      const next = {
        ...current,
        ...patch,
        items: patch.appendItems
          ? [...(current.items || []), ...patch.appendItems]
          : current.items || [],
        updatedAt: Date.now()
      };
      delete next.appendItems;
      await chrome.storage.local.set({ [key]: next });
    } catch {}
  }

  async function runStreamScrape(targetCount, jobId) {
    const feed = document.querySelector('div[role="feed"]');
    if (!feed) {
      await saveBuffer(jobId, { status: "error", error: "Results feed not found on Google Maps." });
      emit("SCRAPE_ERROR", { jobId, error: "Results feed not found on Google Maps." });
      return;
    }

    await saveBuffer(jobId, {
      status: "scrolling",
      loaded: 0,
      target: targetCount,
      items: []
    });

    let links = [];
    let stagnantRounds = 0;
    let scrollAttempts = 0;
    const maxScrollAttempts = 300;

    while (
      (!targetCount || links.length < targetCount) &&
      scrollAttempts < maxScrollAttempts &&
      !stopFlag
    ) {
      const prevCount = links.length;
      feed.scrollTop = feed.scrollHeight;
      feed.scrollBy(0, 1800);
      await sleep(1000);

      links = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
      const loaded = targetCount ? Math.min(links.length, targetCount) : links.length;
      await saveBuffer(jobId, { status: "scrolling", loaded, target: targetCount });
      emit("SCRAPE_HEARTBEAT", { jobId, phase: "scrolling", loaded, target: targetCount });

      if (links.length === prevCount) {
        stagnantRounds++;
        if (stagnantRounds >= 4) break;
      } else {
        stagnantRounds = 0;
      }
      scrollAttempts++;
    }

    const targets = targetCount ? links.slice(0, targetCount) : links;
    if (targets.length === 0) {
      await saveBuffer(jobId, { status: "complete", stopped: stopFlag, items: [] });
      emit("SCRAPE_COMPLETE", { jobId, stopped: stopFlag });
      return;
    }

    const seen = new Set();
    let batch = [];

    for (let i = 0; i < targets.length; i++) {
      if (stopFlag) break;

      try {
        const link = targets[i];
        const hrefSnapshot = link.href || "";
        const sponsored = isSponsoredCard(link);

        link.scrollIntoView({ behavior: "instant", block: "center" });
        link.click();
        await sleep(850);

        const name =
          document.querySelector("h1.DUwDvf")?.innerText.trim() ||
          link.getAttribute("aria-label") ||
          "";

        const dedupeKey = `${name.toLowerCase()}|${hrefSnapshot.split("?")[0]}`;
        if (name && !seen.has(dedupeKey)) {
          seen.add(dedupeKey);

          const category =
            document.querySelector('button[jsaction*="category"]')?.innerText.trim() || "N/A";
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
          const mapsUrl = hrefSnapshot || "N/A";

          batch.push({ name, category, website, phone, rating, mapsUrl, sponsored });
        }

        if (i % 3 === 0) {
          emit("SCRAPE_HEARTBEAT", { jobId, phase: "parsing", loaded: i + 1, target: targets.length });
        }

        if (batch.length >= 5 || i === targets.length - 1) {
          if (batch.length > 0) {
            await saveBuffer(jobId, { status: "streaming", appendItems: batch });
            emit("SCRAPE_BATCH", { jobId, items: batch, index: i + 1, total: targets.length });
            batch = [];
          }
        }
      } catch {
        // Skip single broken card and continue
      }
    }

    if (batch.length > 0) {
      await saveBuffer(jobId, { status: "streaming", appendItems: batch });
      emit("SCRAPE_BATCH", { jobId, items: batch, index: targets.length, total: targets.length });
    }

    await saveBuffer(jobId, { status: "complete", stopped: stopFlag });
    emit("SCRAPE_COMPLETE", { jobId, stopped: stopFlag });
  }
})();