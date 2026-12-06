let tickInterval = null;

function startTicker() {
  if (tickInterval) return;
  tickInterval = setInterval(() => {
    chrome.runtime.sendMessage({ action: "TICK" }).catch(() => {
      // Service worker may be starting up; ignore transient send errors
    });
  }, 1000);
}

function stopTicker() {
  if (tickInterval) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "START_TICKER") {
    startTicker();
  } else if (message.action === "STOP_TICKER") {
    stopTicker();
  }
});

// Start immediately when offscreen document loads
startTicker();