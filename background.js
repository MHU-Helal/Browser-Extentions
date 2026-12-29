chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "ENRICH_LEAD") {
    enrichLead(msg.website, msg.phone)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ email: "N/A", whatsapp: "Not Detected" }));
    return true;
  }
});

async function fetchPageWithTimeout(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });
    clearTimeout(timer);
    if (!res.ok) return "";
    return await res.text();
  } catch {
    clearTimeout(timer);
    return "";
  }
}

function decodeEntities(str) {
  return str
    .replace(/&#64;|&#x40;|&commat;/gi, "@")
    .replace(/&#46;|&#x2e;/gi, ".")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\\u0040/gi, "@");
}

function normalizeObfuscatedEmails(input) {
  return input
    .replace(/\s*\[\s*at\s*\]\s*|\s*\(\s*at\s*\)\s*|\s+\bat\b\s+/gi, "@")
    .replace(/\s*\[\s*dot\s*\]\s*|\s*\(\s*dot\s*\)\s*|\s+\bdot\b\s+/gi, ".")
    .replace(/([a-zA-Z0-9._%+-]+)\s*@\s*([a-zA-Z0-9.-]+)\s*\.\s*([a-zA-Z]{2,15})/g, "$1@$2.$3");
}

function extractEmailsFromText(htmlOrText) {
  if (!htmlOrText) return [];

  const decoded = decodeEntities(htmlOrText);

  const mailtoMatches = [];
  const mailtoRegex = /mailto:([^\s"'<>?#]+)/gi;
  let m;
  while ((m = mailtoRegex.exec(decoded)) !== null) {
    mailtoMatches.push(decodeURIComponent(m[1]));
  }

  const visibleText = decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  const normalizedRaw = normalizeObfuscatedEmails(decoded);
  const normalizedText = normalizeObfuscatedEmails(visibleText);

  const combined = [
    ...mailtoMatches,
    ...(normalizedText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,15}/g) || []),
    ...(normalizedRaw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,15}/g) || [])
  ];

  const ignored = [
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".css", ".js", ".woff", ".woff2",
    "sentry.io", "example.com", "wixpress", "yourdomain", "domain.com", "email.com",
    "schema.org", "w3.org", "noreply", "no-reply", "2x.", "3x."
  ];

  const cleaned = combined
    .map((e) =>
      e
        .replace(/^mailto:/i, "")
        .replace(/^[^a-zA-Z0-9._%+-]+|[.,;:!?)\]}]+$/g, "")
        .trim()
        .toLowerCase()
    )
    .filter((email) => {
      if (!email.includes("@") || email.length < 6 || email.length > 70) return false;
      if (ignored.some((bad) => email.includes(bad))) return false;
      const [local, domain] = email.split("@");
      if (!local || !domain || !domain.includes(".")) return false;
      return true;
    });

  return [...new Set(cleaned)];
}

function detectWhatsApp(text) {
  if (!text) return false;
  const lower = decodeEntities(text).toLowerCase();
  return (
    lower.includes("wa.me/") ||
    lower.includes("api.whatsapp.com/send") ||
    lower.includes("web.whatsapp.com/send") ||
    lower.includes("chat.whatsapp.com/") ||
    lower.includes("whatsapp")
  );
}

async function enrichLead(website, phone) {
  const emails = new Set();
  let hasWhatsApp = false;

  if (website && website !== "N/A") {
    let baseUrl;
    try {
      baseUrl = new URL(website);
    } catch {
      return { email: "N/A", whatsapp: "Not Detected" };
    }
    if (
      !["http:", "https:"].includes(baseUrl.protocol) ||
      baseUrl.username ||
      baseUrl.password
    ) {
      return { email: "N/A", whatsapp: "Not Detected" };
    }

    const origin = baseUrl.origin;
    const pagesToCheck = [
      baseUrl.href,
      `${origin}/contact`,
      `${origin}/contact-us`,
      `${origin}/about`,
      `${origin}/about-us`
    ];

    for (const url of [...new Set(pagesToCheck)]) {
      const html = await fetchPageWithTimeout(url);
      if (!html) continue;

      extractEmailsFromText(html).forEach((e) => emails.add(e));
      if (detectWhatsApp(html)) hasWhatsApp = true;

      if (emails.size >= 3 && hasWhatsApp) break;
    }
  }

  return {
    email: emails.size > 0 ? [...emails].slice(0, 3).join("; ") : "N/A",
    whatsapp: hasWhatsApp ? "Yes (Website Link)" : "Not Detected"
  };
}