// ── State ─────────────────────────────────────────────────
let currentState = {};
let betCents = 50; // default $0.50
let dailyLimit = 75;
let apiKeySaved = false;

// ── Tabs ──────────────────────────────────────────────────
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("panel-" + tab.dataset.tab).classList.add("active");
  });
});

// ── Bet Slider ─────────────────────────────────────────────
const slider = document.getElementById("bet-slider");
const betDisplay = document.getElementById("bet-display");

function updateBetDisplay(cents) {
  betCents = cents;
  betDisplay.textContent = "$" + (cents / 100).toFixed(2);
  document.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", parseInt(c.dataset.val, 10) === cents);
  });
  slider.value = cents;
  saveBetSize(cents);
}

slider.addEventListener("input", () => updateBetDisplay(parseInt(slider.value, 10)));

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => updateBetDisplay(parseInt(chip.dataset.val, 10)));
});

document.querySelectorAll(".tick").forEach((tick) => {
  tick.addEventListener("click", () => updateBetDisplay(parseInt(tick.dataset.val, 10)));
});

// ── API Key ────────────────────────────────────────────────
const keyInput = document.getElementById("api-key-input");
const eyeBtn = document.getElementById("eye-btn");
const apiStatus = document.getElementById("api-status");

eyeBtn.addEventListener("click", () => {
  const show = keyInput.type === "password";
  keyInput.type = show ? "text" : "password";
  eyeBtn.textContent = show ? "🙈" : "👁";
});

document.getElementById("btn-save-key").addEventListener("click", () => {
  const key = keyInput.value.trim();
  if (!key) {
    setApiStatus("err", "✗ Please enter a key");
    return;
  }
  chrome.storage.local.set({ kalshiApiKey: key }, () => {
    apiKeySaved = true;
    setApiStatus("ok", "✓ API key saved — auto-trading enabled");
    chrome.runtime.sendMessage({ type: "SET_API_KEY", key });
  });
});

function setApiStatus(type, msg) {
  apiStatus.className = "api-status " + type;
  apiStatus.textContent = msg;
}

// ── Settings ───────────────────────────────────────────────
document.getElementById("btn-save-settings").addEventListener("click", () => {
  const limit = parseInt(document.getElementById("daily-limit-input").value, 10) || 75;
  const interval = parseInt(document.getElementById("scan-interval").value, 10) || 5;
  const autoTrade = document.getElementById("toggle-auto").checked;
  const toastOn = document.getElementById("toggle-toast").checked;
  chrome.storage.local.set({ dailyLimit: limit, scanInterval: interval, autoTrade, toastOn });
  chrome.runtime.sendMessage({
    type: "UPDATE_SETTINGS",
    settings: { dailyLimit: limit, scanInterval: interval, autoTrade, toastOn },
  });
  document.getElementById("btn-save-settings").textContent = "✓ Saved!";
  setTimeout(() => (document.getElementById("btn-save-settings").textContent = "Save Settings"), 1500);
});

// ── Buttons ────────────────────────────────────────────────
document.getElementById("btn-start").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "START_BOT", betCents }, renderState);
});
document.getElementById("btn-stop").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_BOT" }, renderState);
});
document.getElementById("btn-scan").addEventListener("click", () => {
  document.getElementById("btn-scan").textContent = "↻ Scanning…";
  chrome.runtime.sendMessage({ type: "MANUAL_SCAN" });
  setTimeout(() => (document.getElementById("btn-scan").textContent = "↻ Manual Scan Now"), 3000);
});

// ── Render ─────────────────────────────────────────────────
function renderState(s) {
  if (!s) return;
  currentState = s;

  const running = s.running;
  document.getElementById("status-dot").className = "status-dot" + (running ? " on" : "");
  document.getElementById("status-text").textContent = running ? "LIVE" : "IDLE";
  document.getElementById("pill-status").className = "pill-status" + (running ? " on" : "");

  document.getElementById("btn-start").disabled = running;
  document.getElementById("btn-stop").disabled = !running;

  if (s.balance != null) {
    document.getElementById("port-value").textContent = "$" + s.balance.toFixed(2);
  }

  document.getElementById("stat-trades").textContent = (s.trades || []).length;
  document.getElementById("stat-spent").textContent = "$" + (s.dailySpend || 0).toFixed(2);
  document.getElementById("stat-opps").textContent = (s.opportunities || []).length;

  const limit = s.dailyLimit || 75;
  const spent = s.dailySpend || 0;
  const pct = Math.min(100, (spent / limit) * 100);
  document.getElementById("limit-label").textContent = `$${spent.toFixed(2)} / $${limit.toFixed(0)}`;
  document.getElementById("limit-fill").style.width = pct + "%";
  document.getElementById("limit-fill").style.background =
    pct > 80 ? "var(--red)" : pct > 50 ? "var(--amber)" : "var(--green)";

  if (s.lastForecast) {
    const f = s.lastForecast;
    document.getElementById("forecast-bar").style.display = "flex";
    document.getElementById("fc-temp").textContent = f.high.toFixed(1) + "°F";
    document.getElementById("fc-icon").textContent =
      f.high > 90 ? "🔥" : f.high > 75 ? "☀️" : f.high > 60 ? "⛅" : "🌧️";
    document.getElementById("fc-updated").textContent =
      "Updated " + new Date(f.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  const opps = s.opportunities || [];
  const oppList = document.getElementById("opp-list");
  if (opps.length === 0) {
    oppList.innerHTML = `<div class="empty-opps"><span class="icon">📡</span>${
      running ? "No edges found above 6¢ threshold" : "Start the bot to scan for signals"
    }</div>`;
  } else {
    oppList.innerHTML = opps
      .map(
        (o) => `
      <div class="opp-item ${o.side}">
        <div class="opp-row1">
          <span class="opp-ticker">${o.ticker}</span>
          <span class="opp-badge ${o.side}">BUY ${o.side.toUpperCase()}</span>
        </div>
        <div class="opp-title">${o.title || ""}</div>
        <div class="opp-metrics">
          <div class="opp-metric">
            <div class="opp-metric-label">OUR P</div>
            <div class="opp-metric-val">${(o.ourProb * 100).toFixed(0)}%</div>
          </div>
          <div class="opp-metric">
            <div class="opp-metric-label">MKT P</div>
            <div class="opp-metric-val">${(o.marketPrice * 100).toFixed(0)}%</div>
          </div>
          <div class="opp-metric">
            <div class="opp-metric-label">EDGE</div>
            <div class="opp-metric-val edge">+${(o.edge * 100).toFixed(1)}¢</div>
          </div>
        </div>
      </div>
    `
      )
      .join("");
  }

  const log = s.log || [];
  const logScroll = document.getElementById("log-scroll");
  if (log.length === 0) {
    logScroll.innerHTML = `<div class="empty-log"><span class="icon">📋</span>No activity yet</div>`;
  } else {
    logScroll.innerHTML = log
      .map(
        (e) => `
      <div class="log-item">
        <div class="log-dot ${e.type}"></div>
        <div class="log-body">
          <div class="log-msg">${e.msg}</div>
          <div class="log-time">${e.time}</div>
        </div>
      </div>
    `
      )
      .join("");
  }
}

// ── Storage helpers ────────────────────────────────────────
function saveBetSize(cents) {
  chrome.storage.local.set({ betCents: cents });
  chrome.runtime.sendMessage({ type: "SET_BET", betCents: cents }, () => void chrome.runtime.lastError);
}

// ── Init ───────────────────────────────────────────────────
chrome.storage.local.get(
  ["betCents", "kalshiApiKey", "dailyLimit", "scanInterval", "autoTrade", "toastOn"],
  (data) => {
    if (data.betCents) updateBetDisplay(data.betCents);
    if (data.kalshiApiKey) {
      keyInput.value = data.kalshiApiKey;
      apiKeySaved = true;
      setApiStatus("ok", "✓ API key saved — auto-trading enabled");
    }
    if (data.dailyLimit) {
      document.getElementById("daily-limit-input").value = data.dailyLimit;
      document.getElementById("max-display").textContent = "$" + data.dailyLimit;
    }
    if (data.scanInterval) document.getElementById("scan-interval").value = data.scanInterval;
    if (data.autoTrade != null) document.getElementById("toggle-auto").checked = data.autoTrade;
    if (data.toastOn != null) document.getElementById("toggle-toast").checked = data.toastOn;
  }
);

document.getElementById("daily-limit-input").addEventListener("input", (e) => {
  document.getElementById("max-display").textContent = "$" + (e.target.value || 75);
});

chrome.runtime.sendMessage({ type: "GET_STATE" }, renderState);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "STATE_UPDATE") renderState(msg.state);
});
