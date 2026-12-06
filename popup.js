const tabSelect = document.getElementById("tabSelect");
const fixedGroup = document.getElementById("fixedGroup");
const randomGroup = document.getElementById("randomGroup");
const fixedSecondsInput = document.getElementById("fixedSeconds");
const minSecondsInput = document.getElementById("minSeconds");
const maxSecondsInput = document.getElementById("maxSeconds");
const bypassCacheInput = document.getElementById("bypassCache");
const statusDiv = document.getElementById("status");
const modeRadios = document.querySelectorAll('input[name="mode"]');

// Toggle UI inputs between Fixed and Random
modeRadios.forEach((radio) => {
  radio.addEventListener("change", (e) => {
    if (e.target.value === "random") {
      fixedGroup.style.display = "none";
      randomGroup.style.display = "block";
    } else {
      fixedGroup.style.display = "block";
      randomGroup.style.display = "none";
    }
  });
});

// Initialize popup: list all tabs and highlight the currently active one
async function init() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};

  tabs.forEach((tab) => {
    const option = document.createElement("option");
    option.value = tab.id;
    const isRunning = Boolean(tasks[tab.id]);
    option.textContent = `${isRunning ? "🟢 " : ""}${tab.title.slice(0, 38)}`;
    if (tab.active) option.selected = true;
    tabSelect.appendChild(option);
  });

  loadTabState(Number(tabSelect.value));
}

// Populate saved settings if the selected tab already has an active timer
async function loadTabState(tabId) {
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const task = tasks[tabId];

  if (task) {
    document.querySelector(`input[name="mode"][value="${task.mode}"]`).checked = true;
    fixedGroup.style.display = task.mode === "fixed" ? "block" : "none";
    randomGroup.style.display = task.mode === "random" ? "block" : "none";

    fixedSecondsInput.value = task.fixedSeconds || 30;
    minSecondsInput.value = task.minSeconds || 10;
    maxSecondsInput.value = task.maxSeconds || 60;
    bypassCacheInput.checked = Boolean(task.bypassCache);

    const remaining = Math.max(0, Math.round((task.nextRunTime - Date.now()) / 1000));
    showStatus(`Active (${task.mode}). Next reload in ~${remaining}s.`);
  } else {
    statusDiv.style.display = "none";
  }
}

tabSelect.addEventListener("change", () => {
  loadTabState(Number(tabSelect.value));
});

// Start reloading
document.getElementById("startBtn").addEventListener("click", () => {
  const tabId = Number(tabSelect.value);
  const mode = document.querySelector('input[name="mode"]:checked').value;
  const fixedSeconds = parseInt(fixedSecondsInput.value, 10) || 30;
  const minSeconds = parseInt(minSecondsInput.value, 10) || 10;
  const maxSeconds = parseInt(maxSecondsInput.value, 10) || 60;
  const bypassCache = bypassCacheInput.checked;

  if (mode === "random" && minSeconds > maxSeconds) {
    showStatus("Error: Min seconds cannot exceed Max seconds.");
    return;
  }

  chrome.runtime.sendMessage(
    {
      action: "START_RELOAD",
      config: { tabId, mode, fixedSeconds, minSeconds, maxSeconds, bypassCache }
    },
    () => {
      updateDropdownIndicator(tabId, true);
      showStatus(
        mode === "random"
          ? `Started random reload (${minSeconds}s – ${maxSeconds}s).`
          : `Started fixed reload every ${fixedSeconds}s.`
      );
    }
  );
});

// Stop reloading
document.getElementById("stopBtn").addEventListener("click", () => {
  const tabId = Number(tabSelect.value);
  chrome.runtime.sendMessage({ action: "STOP_RELOAD", tabId }, () => {
    updateDropdownIndicator(tabId, false);
    showStatus("Auto-reload stopped for this tab.");
  });
});

function updateDropdownIndicator(tabId, isActive) {
  const option = tabSelect.querySelector(`option[value="${tabId}"]`);
  if (!option) return;
  const cleanTitle = option.textContent.replace(/^🟢\s/, "");
  option.textContent = isActive ? `🟢 ${cleanTitle}` : cleanTitle;
}

function showStatus(text) {
  statusDiv.textContent = text;
  statusDiv.style.display = "block";
}

init();