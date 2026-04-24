// Kalshi Weather Bot — Content Script
// Runs on kalshi.com pages, listens for bot commands

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "NAVIGATE_TO_MARKET") {
    window.location.href = msg.url;
    sendResponse({ ok: true });
  }
});

// Signal to background that a Kalshi tab is open
chrome.runtime.sendMessage({ type: "KALSHI_TAB_READY", url: window.location.href });
