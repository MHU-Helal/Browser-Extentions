const http = require("http");
const nodemailer = require("nodemailer");

require("dotenv").config();

const port = Number(process.env.PORT) || 3000;
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.GMAIL_USER,
    pass: process.env.GMAIL_APP_PASSWORD
  }
});

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  });
  response.end(JSON.stringify(data));
}

function replaceTemplate(template, data) {
  return String(template).replace(/\{\{([a-z_]+)\}\}/gi, (_match, key) => {
    return data[key.toLowerCase()] ?? "";
  });
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function randomDelay(minimum, maximum) {
  const min = Math.max(0, Number(minimum) || 0);
  const max = Math.max(min, Number(maximum) || min);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function handleGmail(request, response) {
  let body = "";
  for await (const chunk of request) body += chunk;
  let payload;
  try {
    payload = JSON.parse(body);
  } catch (_) {
    sendJson(response, 400, { error: "Invalid JSON." });
    return;
  }
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    sendJson(response, 500, { error: "GMAIL_USER or GMAIL_APP_PASSWORD is missing in .env." });
    return;
  }
  if (!Array.isArray(payload.recipients) || !payload.recipients.length) {
    sendJson(response, 400, { error: "No recipients." });
    return;
  }
  let sent = 0;
  let failed = 0;
  const errors = [];
  const delayMin = Number(payload.emailSendDelayMin) || 0;
  const delayMax = Number(payload.emailSendDelayMax) || delayMin;
  for (let index = 0; index < payload.recipients.length; index++) {
    const recipient = payload.recipients[index];
    if (index > 0) {
      const sendDelay = randomDelay(delayMin, delayMax);
      if (sendDelay > 0) await sleep(sendDelay);
    }
    try {
      const data = { ...recipient.data, from_name: payload.fromName || "" };
      await transporter.sendMail({
        from: `"${payload.fromName || "Lead Outreach"}" <${process.env.GMAIL_USER}>`,
        to: recipient.email,
        subject: replaceTemplate(payload.subject || "", data),
        html: replaceTemplate(payload.htmlTemplate || "", data)
      });
      sent++;
    } catch (error) {
      failed++;
      errors.push(`${recipient.email}: ${error.message}`);
    }
  }
  sendJson(response, 200, { sent, failed, errors });
}

const server = http.createServer((request, response) => {
  if (request.method === "OPTIONS") {
    sendJson(response, 204, {});
    return;
  }
  if (request.method === "POST" && request.url === "/send-gmail") {
    handleGmail(request, response);
    return;
  }
  sendJson(response, 404, { error: "Not found." });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Lead extractor outreach server listening at http://127.0.0.1:${port}`);
});
