(() => {
  let stopRequested = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const BLOCKED_HOSTS = [
    "google.", "gstatic.com", "ggpht.com", "googleapis.com", "schema.org", "w3.org",
    "facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com",
    "youtube.com", "tiktok.com", "wa.me", "api.whatsapp.com", "yelp.com", "zocdoc.com"
  ];

  const NON_CATEGORY_LABELS = new Set([
    "book online", "website", "directions", "call", "save", "share",
    "send to phone", "menu", "order online", "sponsored", "ad",
    "open", "closed", "temporarily closed", "visited link"
  ]);

  function cleanBusinessName(raw = "") {
    return raw
      .replace(/\s*[·•|]\s*visited link\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeMatch(s = "") {
    return cleanBusinessName(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function namesMatch(a = "", b = "") {
    const na = normalizeMatch(a);
    const nb = normalizeMatch(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    const shortA = na.split(" ").slice(0, 2).join(" ");
    const shortB = nb.split(" ").slice(0, 2).join(" ");
    return shortA.length >= 5 && (nb.includes(shortA) || na.includes(shortB));
  }

  function isReviewQuote(str = "") {
    const s = str.trim();
    if (!s) return false;
    if (/^[“"'].*[”"']$/.test(s)) return true;
    if (
      /\b(best|top|great|awesome|amazing|incredible|painless|friendly|recommend|staff|hygienists?|filling|dentist in)\b/i.test(s) &&
      s.split(/\s+/).length >= 4
    ) {
      return true;
    }
    return false;
  }

  function isJunkType(label = "") {
    const clean = label.trim().toLowerCase();
    if (!clean || clean.length < 3 || clean.length > 40) return true;
    if (isReviewQuote(label)) return true;
    if (NON_CATEGORY_LABELS.has(clean)) return true;
    if (/^(book|order|reserve|get|view|see|open|closed|reviews?)\b/i.test(clean)) return true;
    if (/\d/.test(clean)) return true;
    return false;
  }

  function unwrapUrl(rawHref = "") {
    if (!rawHref) return "";
    try {
      const u = new URL(rawHref, location.origin);
      if (u.hostname.includes("google.") && (u.pathname === "/url" || u.pathname === "/aclk")) {
        const target = u.searchParams.get("q") || u.searchParams.get("url") || u.searchParams.get("adurl");
        if (target) return unwrapUrl(target);
      }
      return u.toString();
    } catch (_) {
      return "";
    }
  }

  function isBusinessWebsite(urlStr) {
    try {
      const u = new URL(urlStr);
      if (!/^https?:$/.test(u.protocol)) return false;
      const host = u.hostname.toLowerCase();
      return !BLOCKED_HOSTS.some(
        (b) => host === b || host.endsWith("." + b) || (b === "google." && host.includes("google."))
      );
    } catch (_) {
      return false;
    }
  }

  function extractWebsiteStrict(root) {
    if (!root) return "";
    const prioritySelectors = [
      'a[data-item-id="authority"]',
      'a[aria-label*="Website" i]',
      'a[data-tooltip*="website" i]'
    ];
    for (const sel of prioritySelectors) {
      for (const el of root.querySelectorAll(sel)) {
        const unwrapped = unwrapUrl(el.getAttribute("href") || el.href || "");
        if (isBusinessWebsite(unwrapped)) return unwrapped;
      }
    }
    for (const el of root.querySelectorAll('a[href^="http"], a[href^="/url"]')) {
      const text = (el.textContent || "").trim().toLowerCase();
      if (text === "website" || text.startsWith("website ")) {
        const unwrapped = unwrapUrl(el.getAttribute("href") || el.href || "");
        if (isBusinessWebsite(unwrapped)) return unwrapped;
      }
    }
    return "";
  }

  function cleanPhone(raw = "") {
    const candidate = raw.replace(/^tel:/i, "").trim();
    const digits = candidate.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return "";
    if (/^\d{1,2}[./-]\d{1,2}([./-]\d{2,4})?$/.test(candidate)) return "";
    return candidate.replace(/\s+/g, " ");
  }

  function extractPhoneStrict(root) {
    if (!root) return "";
    const telEl = root.querySelector('a[href^="tel:"]');
    if (telEl) {
      const p = cleanPhone(telEl.getAttribute("href") || "");
      if (p) return p;
    }
    const btnSelectors = [
      'button[data-item-id^="phone"]',
      'a[data-item-id^="phone"]',
      'button[aria-label*="Phone" i]',
      'a[aria-label*="Phone" i]'
    ];
    for (const sel of btnSelectors) {
      const el = root.querySelector(sel);
      if (el) {
        const raw = el.getAttribute("aria-label") || el.textContent || "";
        const p = cleanPhone(raw.replace(/^(phone|call)[:\s]*/i, ""));
        if (p) return p;
      }
    }
    for (const line of (root.innerText || "").split("\n")) {
      if (/\b(phone|tel|mobile|whatsapp)\b/i.test(line)) {
        const m = line.match(/\+?\d[\d().\-\s]{6,18}\d/);
        if (m) {
          const p = cleanPhone(m[0]);
          if (p) return p;
        }
      }
    }
    return "";
  }

  function extractRating(root) {
    if (!root) return "";
    const ariaEl = root.querySelector('[aria-label*="stars" i], [aria-label*="rating" i]');
    if (ariaEl) {
      const aria = ariaEl.getAttribute("aria-label") || "";
      const m = aria.match(/([0-5](?:[.,]\d)?)\s*(?:stars?|★)/i);
      if (m) return m[1].replace(",", ".");
    }
    const m = (root.innerText || "").match(/\b([0-5]\.\d)\s*(?:\(\d[\d,]*\)|reviews?)?/i);
    return m ? m[1] : "";
  }

  function extractTypeFromDetails(pane, businessName = "") {
    if (!pane) return "";
    const candidates = [
      ...pane.querySelectorAll('button[jsaction*="category"], button[aria-label*="category" i], span.DkEaL')
    ];
    for (const el of candidates) {
      const txt = (el.textContent || "").trim();
      if (txt && !namesMatch(txt, businessName) && !isJunkType(txt)) return txt;
    }
    const headerBlock = pane.querySelector("h1")?.parentElement?.parentElement;
    if (headerBlock) {
      for (const btn of headerBlock.querySelectorAll("button")) {
        const txt = (btn.textContent || "").trim();
        if (!namesMatch(txt, businessName) && !isJunkType(txt)) return txt;
      }
    }
    return "";
  }

  function isSponsoredCard(card) {
    const aria = (card.querySelector('[aria-label*="Sponsored" i], [aria-label*="Ad" i]')?.getAttribute("aria-label") || "").toLowerCase();
    if (/\bsponsored\b|\bad\b/.test(aria)) return true;
    const lines = (card.innerText || "").split("\n").map((s) => s.trim().toLowerCase());
    return lines.some((l) => l === "sponsored" || l === "ad" || l.startsWith("sponsored ·"));
  }

  function parseCards(meta) {
    const feed = document.querySelector('div[role="feed"]');
    const container = feed || document;
    const links = [...container.querySelectorAll('a[href*="/maps/place/"]')];
    const seen = new Set();
    const rows = [];

    for (const a of links) {
      const card = a.closest('div[role="article"]') || a.parentElement?.parentElement;
      if (!card || seen.has(a.href)) continue;
      seen.add(a.href);

      const rawName = a.getAttribute("aria-label") || card.querySelector('[class*="fontHeadlineSmall"], h2, h3')?.textContent || "";
      const name = cleanBusinessName(rawName);
      if (!name) continue;

      const lines = (card.innerText || "").split("\n").map((l) => l.trim()).filter(Boolean);
      const cardType =
        lines.find((l) => !namesMatch(l, name) && !isJunkType(l)) || "";

      rows.push({
        business_name: name,
        type: cardType,
        rating: extractRating(card),
        website: "",
        email: "",
        phone_whatsapp: "",
        badge: isSponsoredCard(card) ? "Sponsored" : "Organic",
        maps_url: a.href,
        niche: meta?.niche || "",
        city_state: meta?.cityState || "",
        country: meta?.country || ""
      });
    }
    return rows;
  }

  async function waitForPane(expectedName, previousH1, cardSelectionDelay = 400) {
    for (let w = 0; w < 10; w++) {
      await sleep(cardSelectionDelay);
      const panes = [...document.querySelectorAll('div[role="main"]')];
      for (const p of panes) {
        const h1 = cleanBusinessName(p.querySelector("h1")?.textContent || "");
        if (h1 && h1 !== previousH1 && namesMatch(h1, expectedName)) {
          return { pane: p, h1 };
        }
      }
    }
    return { pane: null, h1: previousH1 };
  }

  async function enrichFromDetailsPanel(rows, maxDetails = 80, cardSelectionDelay = 400) {
    const feed = document.querySelector('div[role="feed"]');
    const links = [...(feed || document).querySelectorAll('a[href*="/maps/place/"]')];
    const byUrl = new Map(links.map((a) => [a.href, a]));

    let lastH1 = cleanBusinessName(document.querySelector('div[role="main"] h1')?.textContent || "");
    const limit = Math.min(rows.length, maxDetails);

    for (let i = 0; i < limit; i++) {
      if (stopRequested) break;
      const row = rows[i];
      const link = byUrl.get(row.maps_url);
      if (!link) continue;

      row.website = "";
      row.phone_whatsapp = "";

      link.scrollIntoView({ block: "center" });
      link.click();

      const { pane, h1 } = await waitForPane(row.business_name, lastH1, cardSelectionDelay);
      if (!pane) continue;
      lastH1 = h1;

      const site = extractWebsiteStrict(pane);
      const phone = extractPhoneStrict(pane);
      const rating = extractRating(pane);
      const detailType = extractTypeFromDetails(pane, row.business_name);
      const waMatch = (pane.innerHTML || "").match(/https?:\/\/(?:wa\.me|api\.whatsapp\.com)\/[^"'<\s&]+/i);

      if (site) row.website = site;
      if (phone) row.phone_whatsapp = phone;
      if (rating) row.rating = rating;
      if (detailType) row.type = detailType;
      else if (isJunkType(row.type)) row.type = "";

      if (waMatch) {
        const wa = waMatch[0].replace(/&amp;/g, "&");
        if (!row.phone_whatsapp.includes(wa)) {
          row.phone_whatsapp = row.phone_whatsapp ? `${row.phone_whatsapp} | ${wa}` : wa;
        }
      }

      chrome.runtime.sendMessage({
        type: "PARTIAL_LEADS",
        leads: rows,
        round: `details ${i + 1}/${limit}`,
        maxScrolls: limit
      });
      if (cardSelectionDelay > 0) await sleep(cardSelectionDelay);
    }
  }

  async function scrollAndCollect({ maxScrolls = 15, fetchDetails = true, maxDetails = 80, meta = {}, cardSelectionDelay = 400 }) {
    stopRequested = false;
    const feed = document.querySelector('div[role="feed"]');
    let lastCount = 0;
    let idleRounds = 0;

    for (let i = 0; i < maxScrolls; i++) {
      if (stopRequested) break;
      const current = parseCards(meta);
      chrome.runtime.sendMessage({
        type: "PARTIAL_LEADS",
        leads: current,
        round: i + 1,
        maxScrolls
      });

      if (current.length === lastCount) {
        idleRounds++;
        if (idleRounds >= 3) break;
      } else {
        idleRounds = 0;
        lastCount = current.length;
      }

      if (feed) feed.scrollTop = feed.scrollHeight;
      else window.scrollBy(0, 900);
      await sleep(1800);
    }

    const rows = parseCards(meta);
    if (fetchDetails && !stopRequested && maxDetails > 0) {
      await enrichFromDetailsPanel(rows, maxDetails, cardSelectionDelay);
    }
    return rows;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "STOP_EXTRACTION") {
      stopRequested = true;
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "START_EXTRACTION") {
      scrollAndCollect(message.options || {})
        .then((leads) => sendResponse({ ok: true, leads }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
  });
})();