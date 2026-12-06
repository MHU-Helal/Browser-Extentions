const timerTabBtn = document.getElementById("timerTabBtn");
const aboutTabBtn = document.getElementById("aboutTabBtn");
const timerView = document.getElementById("timerView");
const aboutView = document.getElementById("aboutView");
const extVersionSpan = document.getElementById("extVersion");

const tabSelect = document.getElementById("tabSelect");
const fixedGroup = document.getElementById("fixedGroup");
const randomGroup = document.getElementById("randomGroup");
const fixedSecondsInput = document.getElementById("fixedSeconds");
const minSecondsInput = document.getElementById("minSeconds");
const maxSecondsInput = document.getElementById("maxSeconds");
const conditionSelect = document.getElementById("conditionSelect");
const bypassCacheInput = document.getElementById("bypassCache");
const statusDiv = document.getElementById("status");
const modeRadios = document.querySelectorAll('input[name="mode"]');

let liveTimerId = null;
let hasHydratedFormForTab = false;

function setActiveView(viewName) {
  const isAbout = viewName === "about";
  aboutView.style.display = isAbout ? "block" : "none";
  timerView.style.display = isAbout ? "none" : "block";
  aboutTabBtn.classList.toggle("active", isAbout);
  timerTabBtn.classList.toggle("active", !isAbout);
}

timerTabBtn.addEventListener("click", () => setActiveView("timer"));
aboutTabBtn.addEventListener("click", () => setActiveView("about"));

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

async function init() {
  const manifestData = chrome.runtime.getManifest();
  if (extVersionSpan && manifestData?.version) {
    extVersionSpan.textContent = manifestData.version;
  }

  const tabs = await chrome.tabs.query({ currentWindow: true });
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};

  tabs.forEach((tab) => {
    const option = document.createElement("option");
    option.value = tab.id;
    const isRunning = Boolean(tasks[tab.id]);
    option.textContent = `${isRunning ? "🟢 " : ""}${tab.title.slice(0, 40)}`;
    if (tab.active) option.selected = true;
    tabSelect.appendChild(option);
  });

  await selectTab(Number(tabSelect.value));
  startLiveTicker();
}

async function selectTab(tabId) {
  hasHydratedFormForTab = false;
  await renderTabLiveStatus(tabId);
}

function getConditionLabel(condition) {
  if (condition === "idle") return "Idle (tab inactive)";
  if (condition === "active") return "Active (tab active)";
  return "Anytime";
}

async function renderTabLiveStatus(tabId) {
  const data = await chrome.storage.local.get("tasks");
  const tasks = data.tasks || {};
  const task = tasks[tabId];

  updateDropdownIndicator(tabId, Boolean(task));

  if (!task) {
    statusDiv.style.display = "none";
    statusDiv.classList.remove("paused");
    hasHydratedFormForTab = true;
    return;
  }

  if (!hasHydratedFormForTab) {
    document.querySelector(`input[name="mode"][value="${task.mode}"]`).checked = true;
    fixedGroup.style.display = task.mode === "fixed" ? "block" : "none";
    randomGroup.style.display = task.mode === "random" ? "block" : "none";

    fixedSecondsInput.value = task.fixedSeconds || 30;
    minSecondsInput.value = task.minSeconds || 10;
    maxSecondsInput.value = task.maxSeconds || 60;
    conditionSelect.value = task.condition || "anytime";
    bypassCacheInput.checked = Boolean(task.bypassCache);
    hasHydratedFormForTab = true;
  }

  const remainingMs = task.isPaused
    ? (task.pausedRemainingMs || 0)
    : Math.max(0, (task.nextRunTime || Date.now()) - Date.now());
  const remainingSec = Math.ceil(remainingMs / 1000);

  const modeLabel =
    task.mode === "random"
      ? `Random (${task.minSeconds}s–${task.maxSeconds}s)`
      : `Fixed (${task.fixedSeconds}s)`;

  const stateLabel = task.isPaused ? "Paused" : "Active";
  statusDiv.classList.toggle("paused", Boolean(task.isPaused));

  statusDiv.innerHTML = `
    <div><strong>${stateLabel}</strong> — ${modeLabel}</div>
    <div class="stat-row">
      <span class="stat-label">Condition:</span>
      <span class="stat-value">${getConditionLabel(task.condition)}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">Next reload in:</span>
      <span class="stat-value">${task.isPaused ? `${remainingSec}s (paused)` : `${remainingSec}s`}</span>
    </div>
    <div class="stat-row">
      <span class="stat-label">Times reloaded:</span>
      <span class="stat-value">${task.reloadCount || 0}</span>
    </div>
  `;
  statusDiv.style.display = "block";
}

function startLiveTicker() {
  if (liveTimerId) clearInterval(liveTimerId);
  liveTimerId = setInterval(() => {
    const selectedTabId = Number(tabSelect.value);
    if (selectedTabId) {
      renderTabLiveStatus(selectedTabId);
    }
  }, 1000);
}

tabSelect.addEventListener("change", () => {
  selectTab(Number(tabSelect.value));
});

document.getElementById("startBtn").addEventListener("click", () => {
  const tabId = Number(tabSelect.value);
  const mode = document.querySelector('input[name="mode"]:checked').value;
  const fixedSeconds = parseInt(fixedSecondsInput.value, 10) || 30;
  const minSeconds = parseInt(minSecondsInput.value, 10) || 10;
  const maxSeconds = parseInt(maxSecondsInput.value, 10) || 60;
  const condition = conditionSelect.value;
  const bypassCache = bypassCacheInput.checked;

  if (mode === "random" && minSeconds > maxSeconds) {
    showMessage("Error: Min seconds cannot exceed Max seconds.");
    return;
  }

  chrome.runtime.sendMessage(
    {
      action: "START_RELOAD",
      config: { tabId, mode, fixedSeconds, minSeconds, maxSeconds, condition, bypassCache }
    },
    () => {
      hasHydratedFormForTab = true;
      renderTabLiveStatus(tabId);
    }
  );
});

document.getElementById("stopBtn").addEventListener("click", () => {
  const tabId = Number(tabSelect.value);
  chrome.runtime.sendMessage({ action: "STOP_RELOAD", tabId }, () => {
    updateDropdownIndicator(tabId, false);
    showMessage("Auto-reload stopped for this tab.");
  });
});

function updateDropdownIndicator(tabId, isActive) {
  const option = tabSelect.querySelector(`option[value="${tabId}"]`);
  if (!option) return;
  const cleanTitle = option.textContent.replace(/^🟢\s/, "");
  option.textContent = isActive ? `🟢 ${cleanTitle}` : cleanTitle;
}

function showMessage(text) {
  statusDiv.classList.remove("paused");
  statusDiv.textContent = text;
  statusDiv.style.display = "block";
}

init();