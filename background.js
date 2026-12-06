const ICON_SIZE = 32;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "START_RELOAD") {
    startReloadTask(message.config, { resetCount: true }).then(() =>
      sendResponse({ status: "started" })
    );
    return true;
  }

  if (message.action === "STOP_RELOAD") {
    stopReloadTask(message.tabId).then(() => sendResponse({ status: "stopped" }));
    return true;
  }

  if (message.action === "TICK") {
    handleTick().then(() => sendResponse({ status: "ticked" }));
    return true;
  }
});

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  if ("getContexts" in chrome.runtime) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl]
    });
    if (contexts.length > 0) return;
  }

  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["DOM_PARSER"],
      justification: "Run a 1-second interval to update the toolbar counter icon and evaluate active/idle reload states."
    });
  } catch (err) {
    // Ignore if already created concurrently
    if (!String(err).includes("Only a single offscreen")) {
      console.error("Failed to create offscreen document:", err);
    }
  }
}

function calculateNextDelaySeconds(mode, fixedSeconds, minSeconds, maxSeconds) {
  if (mode === "random") {
    const min = Math.max(1, Number(minSeconds));
    const max = Math.max(min, Number(maxSeconds));
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }
  return Math.max(1, Number(fixedSeconds));
}

async function isTabCurrentlyActive(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || !tab.active) return false;
    const win = await chrome.windows.get(tab.windowId);
    return Boolean(win && win.focused);
  } catch {
    return false;
  }
}

function shouldRunNow(condition, isTabActive) {
  if (condition === "idle") return !isTabActive;
  if (condition === "active") return isTabActive;
  return true; // "anytime"
}

// Start or schedule the next countdown for a tab
async function startReloadTask(config, options = {}) {
  const { resetCount = false } = options;
  const {
    tabId,
    mode,
    fixedSeconds,
    minSeconds,
    maxSeconds,
    condition = "anytime",
    bypassCache = false
  } = config;

  const alarmName = `reload_${tabId}`;
  await chrome.alarms.clear(alarmName);

  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const existingTask = tasks[tabId];
  const reloadCount = resetCount ? 0 : (existingTask?.reloadCount ?? 0);

  const delaySeconds = calculateNextDelaySeconds(mode, fixedSeconds, minSeconds, maxSeconds);
  const delayMs = delaySeconds * 1000;
  const tabActive = await isTabCurrentlyActive(tabId);
  const canTick = shouldRunNow(condition, tabActive);

  const taskState = {
    ...config,
    condition,
    reloadCount,
    isPaused: !canTick,
    pausedRemainingMs: canTick ? null : delayMs,
    nextRunTime: canTick ? Date.now() + delayMs : null
  };

  tasks[tabId] = taskState;
  await chrome.storage.local.set({ tasks });

  if (canTick) {
    chrome.alarms.create(alarmName, { when: taskState.nextRunTime });
  }

  await ensureOffscreenDocument();
  await syncAllIconsAndTimers();
}

async function stopReloadTask(tabId) {
  const alarmName = `reload_${tabId}`;
  await chrome.alarms.clear(alarmName);

  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  delete tasks[tabId];
  await chrome.storage.local.set({ tasks });

  await resetTabIcon(tabId);
  await syncAllIconsAndTimers();
}

// Format compact label drawn onto the icon (e.g., 45s, 2m, 1h, or || when paused)
function formatCounterText(seconds, isPaused) {
  if (isPaused) return "||";
  if (seconds <= 0) return "0s";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  return `${Math.ceil(seconds / 3600)}h`;
}

// Replace the extension logo with a rendered counter badge on the active icon slot
function createCounterImageData(label, isPaused) {
  const canvas = new OffscreenCanvas(ICON_SIZE, ICON_SIZE);
  const ctx = canvas.getContext("2d");

  // Background rounded tile replacing the default logo
  ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
  ctx.fillStyle = isPaused ? "#5a626a" : "#0078d4";
  ctx.beginPath();
  ctx.roundRect(1, 1, ICON_SIZE - 2, ICON_SIZE - 2, 6);
  ctx.fill();

  // Subtle border for contrast against light/dark Edge toolbars
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  // Counter text
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = label.length >= 4 ? "bold 11px sans-serif" : "bold 13px sans-serif";
  ctx.fillText(label, ICON_SIZE / 2, ICON_SIZE / 2 + 0.5);

  return ctx.getImageData(0, 0, ICON_SIZE, ICON_SIZE);
}

async function setTabCounterIcon(tabId, label, isPaused) {
  try {
    const imageData = createCounterImageData(label, isPaused);
    await chrome.action.setIcon({ tabId, imageData });
    await chrome.action.setBadgeText({ tabId, text: "" });
  } catch {
    // Tab may no longer exist
  }
}

async function resetTabIcon(tabId) {
  try {
    await chrome.action.setIcon({ tabId });
    await chrome.action.setBadgeText({ tabId, text: "" });
  } catch {
    // Tab may no longer exist
  }
}

async function triggerReloadForTask(tabId, task, tasks) {
  try {
    await chrome.tabs.get(tabId);
    await chrome.tabs.reload(tabId, { bypassCache: Boolean(task.bypassCache) });

    const updatedTask = {
      ...task,
      reloadCount: (task.reloadCount || 0) + 1
    };
    tasks[tabId] = updatedTask;
    await chrome.storage.local.set({ tasks });

    await startReloadTask(updatedTask, { resetCount: false });
  } catch {
    await stopReloadTask(tabId);
  }
}

// Re-evaluate pause/resume state when tab focus or active tab changes, and update icon
async function syncAllIconsAndTimers() {
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const tabIds = Object.keys(tasks).map(Number);

  if (tabIds.length === 0) {
    chrome.runtime.sendMessage({ action: "STOP_TICKER" }).catch(() => {});
    return;
  }

  let changed = false;
  const now = Date.now();

  for (const tabId of tabIds) {
    const task = tasks[tabId];
    if (!task) continue;

    let tabExists = true;
    try {
      await chrome.tabs.get(tabId);
    } catch {
      tabExists = false;
    }

    if (!tabExists) {
      delete tasks[tabId];
      await chrome.alarms.clear(`reload_${tabId}`);
      changed = true;
      continue;
    }

    const tabActive = await isTabCurrentlyActive(tabId);
    const shouldBeRunning = shouldRunNow(task.condition, tabActive);

    if (shouldBeRunning && task.isPaused) {
      // Resume from paused remaining time
      const remainingMs = Math.max(1000, task.pausedRemainingMs ?? 1000);
      task.isPaused = false;
      task.pausedRemainingMs = null;
      task.nextRunTime = now + remainingMs;
      chrome.alarms.create(`reload_${tabId}`, { when: task.nextRunTime });
      changed = true;
    } else if (!shouldBeRunning && !task.isPaused) {
      // Pause countdown and preserve remaining time
      const remainingMs = Math.max(1000, (task.nextRunTime || now) - now);
      task.isPaused = true;
      task.pausedRemainingMs = remainingMs;
      task.nextRunTime = null;
      await chrome.alarms.clear(`reload_${tabId}`);
      changed = true;
    }

    if (!task.isPaused && task.nextRunTime && now >= task.nextRunTime) {
      await triggerReloadForTask(tabId, task, tasks);
      continue;
    }

    const remainingSec = task.isPaused
      ? Math.max(0, Math.ceil((task.pausedRemainingMs || 0) / 1000))
      : Math.max(0, Math.ceil(((task.nextRunTime || now) - now) / 1000));

    const label = formatCounterText(remainingSec, task.isPaused);
    await setTabCounterIcon(tabId, label, task.isPaused);
  }

  if (changed) {
    await chrome.storage.local.set({ tasks });
  }
}

async function handleTick() {
  await syncAllIconsAndTimers();
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith("reload_")) return;

  const tabId = parseInt(alarm.name.replace("reload_", ""), 10);
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const task = tasks[tabId];

  if (!task) return;
  await triggerReloadForTask(tabId, task, tasks);
});

chrome.tabs.onActivated.addListener(() => {
  syncAllIconsAndTimers();
});

chrome.windows.onFocusChanged.addListener(() => {
  syncAllIconsAndTimers();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  stopReloadTask(tabId);
});

chrome.runtime.onInstalled.addListener(() => {
  ensureOffscreenDocument().then(syncAllIconsAndTimers);
});

chrome.runtime.onStartup.addListener(() => {
  ensureOffscreenDocument().then(syncAllIconsAndTimers);
});