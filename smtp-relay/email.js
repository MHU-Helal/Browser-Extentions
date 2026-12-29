export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderLeadEmail(template, lead) {
  const name = lead["Name"] || lead.name || "there";
  const niche = lead["Niche"] || lead.niche || lead["Search Term"] || lead.category || "";
  const rawWebsite = lead["Website"] || lead.website || "";
  let website = "N/A";
  try {
    const parsed = new URL(rawWebsite);
    if (
      ["http:", "https:"].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password
    ) {
      website = parsed.href;
    }
  } catch {
    // The template can still be sent when a lead has no valid website.
  }

  const values = {
    greeting: `Hello ${name},`,
    name,
    category: niche,
    website
  };

  return template.replace(/\{\{(greeting|name|category|website)\}\}/g, (_match, key) =>
    escapeHtml(values[key])
  );
}

export function createLeadSubject(lead) {
  const name = String(lead["Name"] || lead.name || "Business").replace(/[\r\n]+/g, " ").trim();
  const niche = String(
    lead["Niche"] || lead.niche || lead["Search Term"] || lead.category || "Business"
  ).replace(/[\r\n]+/g, " ").trim();
  return `${name} - ${niche}`.slice(0, 200);
}

export function firstEmailAddress(value) {
  const email = String(value ?? "").split(/[;,]/)[0].trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}
