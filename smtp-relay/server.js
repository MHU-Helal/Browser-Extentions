import "dotenv/config";
import fs from "fs";
import cors from "cors";
import path from "path";
import express from "express";
import nodemailer from "nodemailer";

const app = express();
const PORT = process.env.PORT || 3847;
const RELAY_TOKEN = process.env.RELAY_TOKEN || "change-me-token";

const DATA_DIR = path.join(process.cwd(), "data");
const MASTER_CSV = path.join(DATA_DIR, "leads.csv");

const HEADERS = [
  "Lead Key",
  "Name",
  "Sponsored",
  "Has Website",
  "Has Email",
  "Category",
  "Website",
  "Google Maps Link",
  "Phone",
  "Rating",
  "Email",
  "WhatsApp",
  "WA Direct Link",
  "Email Status",
  "Sent At",
  "Last Error"
];

app.use(cors());
app.use(express.json({ limit: "2mb" }));

function requireRelayToken(req, res, next) {
  const token = req.get("x-relay-token");
  if (!RELAY_TOKEN || token !== RELAY_TOKEN) {
    return res.status(401).json({ ok: false, error: "Unauthorized relay token" });
  }
  next();
}

let writeQueue = Promise.resolve();
function enqueueWrite(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

function ensureMasterCsv() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(MASTER_CSV)) {
    fs.writeFileSync(MASTER_CSV, HEADERS.join(",") + "\n", "utf8");
  }
}

function csvEscape(val = "") {
  const s = String(val ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes && ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function readMasterLeads() {
  ensureMasterCsv();
  const raw = fs.readFileSync(MASTER_CSV, "utf8").trim();
  if (!raw) return [];
  const [headerLine, ...lines] = raw.split(/\r?\n/);
  const cols = parseCsvLine(headerLine);
  return lines.filter(Boolean).map((line) => {
    const vals = parseCsvLine(line);
    return Object.fromEntries(cols.map((c, idx) => [c, vals[idx] ?? ""]));
  });
}

function writeMasterLeads(rows) {
  ensureMasterCsv();
  const lines = [HEADERS.join(",")];
  for (const r of rows) {
    lines.push(HEADERS.map((h) => csvEscape(r[h] ?? "")).join(","));
  }
  const tmp = `${MASTER_CSV}.tmp`;
  fs.writeFileSync(tmp, lines.join("\n") + "\n", "utf8");
  fs.renameSync(tmp, MASTER_CSV);
}

function makeLeadKey(lead) {
  const email = String(lead["Email"] || lead.email || "").split(/[;,]/)[0].trim().toLowerCase();
  const phone = String(lead["Phone"] || lead.phone || "").replace(/\D+/g, "");
  const name = String(lead["Name"] || lead.name || "").trim().toLowerCase();
  const website = String(lead["Website"] || lead.website || "").trim().toLowerCase();
  return email || phone || (name && website ? `${name}|${website}` : name);
}

function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}

function countSentToday(rows) {
  const today = todayIsoDate();
  return rows.filter(
    (r) =>
      String(r["Email Status"] || "").toLowerCase() === "sent" &&
      String(r["Sent At"] || "").startsWith(today)
  ).length;
}

function normalizeIncomingLead(raw = {}) {
  const email = String(raw["Email"] ?? raw.email ?? "").trim();
  const phone = String(raw["Phone"] ?? raw.phone ?? "").trim();
  const website = String(raw["Website"] ?? raw.website ?? "").trim();
  const name = String(raw["Name"] ?? raw.name ?? "").trim();

  const record = {
    "Lead Key": String(raw["Lead Key"] ?? raw.leadKey ?? "").trim(),
    "Name": name,
    "Sponsored": String(raw["Sponsored"] ?? (raw.sponsored ? "Yes" : "No")),
    "Has Website": String(raw["Has Website"] ?? (website && website !== "N/A" ? "Yes" : "No")),
    "Has Email": String(raw["Has Email"] ?? (email && email !== "N/A" ? "Yes" : "No")),
    "Category": String(raw["Category"] ?? raw.category ?? ""),
    "Website": website || "N/A",
    "Google Maps Link": String(raw["Google Maps Link"] ?? raw.mapsUrl ?? ""),
    "Phone": phone,
    "Rating": String(raw["Rating"] ?? raw.rating ?? ""),
    "Email": email,
    "WhatsApp": String(raw["WhatsApp"] ?? raw.whatsapp ?? ""),
    "WA Direct Link": String(raw["WA Direct Link"] ?? raw.waLink ?? ""),
    "Email Status": String(raw["Email Status"] ?? raw.status ?? "pending").toLowerCase(),
    "Sent At": String(raw["Sent At"] ?? raw.sentAt ?? ""),
    "Last Error": String(raw["Last Error"] ?? raw.error ?? "")
  };

  if (!record["Lead Key"]) record["Lead Key"] = makeLeadKey(record);
  return record;
}

function createTransport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || "smtp.gmail.com",
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURE !== "false",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
}

app.get("/health", (req, res) => {
  res.json({ ok: true, masterCsv: MASTER_CSV });
});

app.get("/leads", requireRelayToken, (req, res) => {
  try {
    const all = readMasterLeads();
    const pendingOnly = req.query.pendingOnly === "1" || req.query.pendingOnly === "true";
    const leads = pendingOnly
      ? all.filter((r) => String(r["Email Status"] || "").toLowerCase() !== "sent")
      : all;

    res.json({
      ok: true,
      total: all.length,
      pending: all.filter((r) => String(r["Email Status"] || "").toLowerCase() !== "sent").length,
      sentToday: countSentToday(all),
      leads
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/leads/upsert", requireRelayToken, async (req, res) => {
  const incoming = Array.isArray(req.body?.leads) ? req.body.leads : [];
  const forceStatus = Boolean(req.body?.forceStatus);

  try {
    const result = await enqueueWrite(() => {
      const existing = readMasterLeads();
      const byKey = new Map();
      const order = [];

      for (const row of existing) {
        const key = row["Lead Key"] || makeLeadKey(row);
        if (!key) continue;
        row["Lead Key"] = key;
        if (!byKey.has(key)) order.push(key);
        byKey.set(key, row);
      }

      let added = 0;
      let updated = 0;

      for (const raw of incoming) {
        const next = normalizeIncomingLead(raw);
        if (!next["Lead Key"]) continue;

        const prev = byKey.get(next["Lead Key"]);
        if (!prev) {
          byKey.set(next["Lead Key"], next);
          order.push(next["Lead Key"]); // Append new niche leads at bottom
          added++;
          continue;
        }

        const prevSent = String(prev["Email Status"] || "").toLowerCase() === "sent";
        const merged = {
          ...prev,
          "Name": next["Name"] || prev["Name"],
          "Sponsored": next["Sponsored"] || prev["Sponsored"],
          "Has Website": next["Has Website"] || prev["Has Website"],
          "Has Email": next["Has Email"] || prev["Has Email"],
          "Category": next["Category"] || prev["Category"],
          "Website": next["Website"] && next["Website"] !== "N/A" ? next["Website"] : prev["Website"],
          "Google Maps Link": next["Google Maps Link"] || prev["Google Maps Link"],
          "Phone": next["Phone"] || prev["Phone"],
          "Rating": next["Rating"] || prev["Rating"],
          "Email": next["Email"] || prev["Email"],
          "WhatsApp": next["WhatsApp"] || prev["WhatsApp"],
          "WA Direct Link": next["WA Direct Link"] || prev["WA Direct Link"],
          "Email Status": forceStatus || !prevSent ? next["Email Status"] : prev["Email Status"],
          "Sent At": forceStatus || !prevSent ? next["Sent At"] : prev["Sent At"],
          "Last Error": forceStatus || !prevSent ? next["Last Error"] : prev["Last Error"]
        };

        byKey.set(next["Lead Key"], merged);
        updated++;
      }

      const rows = order.map((k) => byKey.get(k));
      writeMasterLeads(rows);

      return { total: rows.length, added, updated, sentToday: countSentToday(rows) };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/leads/status", requireRelayToken, async (req, res) => {
  const leadKey = String(req.body?.leadKey || "").trim();
  const status = String(req.body?.status || "").trim().toLowerCase();
  const error = String(req.body?.error || "").trim();

  if (!leadKey || !["pending", "sending", "sent", "failed", "skipped"].includes(status)) {
    return res.status(400).json({ ok: false, error: "Invalid leadKey or status" });
  }

  try {
    const result = await enqueueWrite(() => {
      const rows = readMasterLeads();
      const target = rows.find((r) => (r["Lead Key"] || makeLeadKey(r)) === leadKey);
      if (!target) return null;

      target["Email Status"] = status;
      if (status === "sent") {
        target["Sent At"] = new Date().toISOString();
        target["Last Error"] = "";
      } else if (status === "failed") {
        target["Last Error"] = error || "Send failed";
      }

      writeMasterLeads(rows);
      return { leadKey, status, sentAt: target["Sent At"], sentToday: countSentToday(rows) };
    });

    if (!result) return res.status(404).json({ ok: false, error: "Lead not found" });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/leads/reset", requireRelayToken, async (req, res) => {
  if (req.body?.confirm !== true) {
    return res.status(400).json({ ok: false, error: "Pass { confirm: true } to reset leads.csv" });
  }

  try {
    const result = await enqueueWrite(() => {
      ensureMasterCsv();
      let backupFile = null;
      if (req.body?.backup !== false) {
        backupFile = `leads-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
        fs.copyFileSync(MASTER_CSV, path.join(DATA_DIR, backupFile));
      }
      writeMasterLeads([]);
      return { backupFile };
    });

    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post("/send", requireRelayToken, async (req, res) => {
  const { to, subject, html, text, fromName, fromEmail, dryRun } = req.body || {};
  if (!to || !subject || (!html && !text)) {
    return res.status(400).json({ ok: false, error: "Missing to, subject, or body" });
  }

  if (dryRun) {
    return res.json({ ok: true, dryRun: true, messageId: `dry-${Date.now()}` });
  }

  try {
    const transporter = createTransport();
    const senderEmail = fromEmail || process.env.SMTP_USER;
    const info = await transporter.sendMail({
      from: fromName ? `"${fromName}" <${senderEmail}>` : senderEmail,
      to,
      subject,
      html,
      text: text || html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
    });
    res.json({ ok: true, messageId: info.messageId });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  ensureMasterCsv();
  console.log(`DecodeMH SMTP Relay listening on http://127.0.0.1:${PORT}`);
});