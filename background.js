// Listen for messages from the popup UI
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "START_RELOAD") {
    startReloadTask(message.config).then(() => sendResponse({ status: "started" }));
    return true; // Keeps message channel open for async response
  }

  if (message.action === "STOP_RELOAD") {
    stopReloadTask(message.tabId).then(() => sendResponse({ status: "stopped" }));
    return true;
  }
});

// Start or update a reload task for a specific tab
async function startReloadTask(config) {
  const { tabId, mode, fixedSeconds, minSeconds, maxSeconds, bypassCache } = config;
  const alarmName = `reload_${tabId}`;

  // Clear any existing alarm for this tab first
  await chrome.alarms.clear(alarmName);

  const delaySeconds = calculateNextDelay(mode, fixedSeconds, minSeconds, maxSeconds);
  const nextRunTime = Date.now() + delaySeconds * 1000;

  // Save task state in local storage
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  tasks[tabId] = {
    ...config,
    nextRunTime
  };
  await chrome.storage.local.set({ tasks });

  // Schedule the alarm (Chrome/Edge MV3 minimum delay is ~1s in dev, ~30s in packed production)
  chrome.alarms.create(alarmName, { when: nextRunTime });
}

// Stop a reload task and remove it from storage
async function stopReloadTask(tabId) {
  const alarmName = `reload_${tabId}`;
  await chrome.alarms.clear(alarmName);

  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  delete tasks[tabId];
  await chrome.storage.local.set({ tasks });
}

// Helper to calculate delay in seconds
function calculateNextDelay(mode, fixedSeconds, minSeconds, maxSeconds) {
  if (mode === "random") {
    const min = Math.max(1, Number(minSeconds));
    const max = Math.max(min, Number(maxSeconds));
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }
  return Math.max(1, Number(fixedSeconds));
}

// Triggered when an alarm fires
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith("reload_")) return;

  const tabId = parseInt(alarm.name.replace("reload_", ""), 10);
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const task = tasks[tabId];

  if (!task) return;

  try {
    // Verify the tab still exists before reloading
    await chrome.tabs.get(tabId);
    await chrome.tabs.reload(tabId, { bypassCache: Boolean(task.bypassCache) });

    // Schedule the next reload
    await startReloadTask(task);
  } catch (err) {
    // Tab was closed or is inaccessible; clean up task
    await stopReloadTask(tabId);
  }
});

// Clean up if the user manually closes a monitored tab
chrome.tabs.onRemoved.addListener((tabId) => {
  stopReloadTask(tabId);
});