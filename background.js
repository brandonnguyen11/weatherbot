// ─────────────────────────────────────────────────────────────────────────────
// Kalshi Weather Bot v2 — Background Service Worker
// ─────────────────────────────────────────────────────────────────────────────

const BASE_URL = "https://api.elections.kalshi.com/trade-api/v2";
const LA_COORDS = { lat: 34.0522, lon: -118.2437 };

let state = {
  running: false, dailySpend: 0, dailyLimit: 75, betCents: 50,
  autoTrade: true, toastOn: true, scanInterval: 5,
  apiKey: null, balance: null, trades: [], opportunities: [],
  lastForecast: null, lastScan: null, log: [],
};

function addLog(msg, type = "info") {
  const entry = { time: new Date().toLocaleTimeString(), msg, type };
  state.log.unshift(entry);
  if (state.log.length > 100) state.log.pop();
  chrome.storage.local.set({ botLog: state.log });
  broadcast();
}

function broadcast() {
  chrome.runtime.sendMessage({ type: "STATE_UPDATE", state: getPublicState() }).catch(() => {});
}

async function fetchLAForecast() {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LA_COORDS.lat}&longitude=${LA_COORDS.lon}&daily=temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&forecast_days=1&timezone=America%2FLos_Angeles`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Weather fetch failed: ${r.status}`);
  const data = await r.json();
  return { high: data.daily.temperature_2m_max[0], low: data.daily.temperature_2m_min[0], fetchedAt: new Date().toISOString() };
}

async function fetchLAMarkets() {
  let all = [];
  for (const s of ["KXHIGHLA", "KXHIGHSF"]) {
    try { const r = await fetch(`${BASE_URL}/markets?series_ticker=${s}&status=open`); if (r.ok) { const d = await r.json(); all = all.concat(d.markets || []); } } catch {}
  }
  try {
    const r = await fetch(`${BASE_URL}/markets?status=open&limit=200`);
    if (r.ok) { const d = await r.json(); all = all.concat((d.markets||[]).filter(m => (m.title||"").toLowerCase().includes("los angeles"))); }
  } catch {}
  const seen = new Set();
  return all.filter(m => { if (seen.has(m.ticker)) return false; seen.add(m.ticker); return true; });
}

function normCDF(x, mu, sigma) { return 0.5 * (1 + erf((x - mu) / (sigma * Math.SQRT2))); }
function erf(x) {
  const sign = x >= 0 ? 1 : -1; x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  return sign * (1 - (((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x));
}
function parseTempRange(title) {
  let m;
  m = title.match(/(\d+)\s*[-–]\s*(\d+)\s*°?[Ff]/); if (m) return [+m[1], +m[2]];
  m = title.match(/above\s+(\d+)/i);       if (m) return [+m[1], Infinity];
  m = title.match(/at least\s+(\d+)/i);    if (m) return [+m[1], Infinity];
  m = title.match(/(\d+)\s+or\s+higher/i); if (m) return [+m[1], Infinity];
  m = title.match(/below\s+(\d+)/i);       if (m) return [-Infinity, +m[1]];
  m = title.match(/under\s+(\d+)/i);       if (m) return [-Infinity, +m[1]];
  return null;
}
function estimatePYes(h, low, high) {
  const s = 3.0;
  if (low === -Infinity && high === Infinity) return 0.5;
  if (low === -Infinity) return normCDF(high+0.5, h, s);
  if (high === Infinity) return 1 - normCDF(low-0.5, h, s);
  return normCDF(high+0.5, h, s) - normCDF(low-0.5, h, s);
}
function analyzeMarkets(markets, forecastHigh) {
  const opps = [];
  for (const m of markets) {
    const range = parseTempRange(m.title || ""); if (!range) continue;
    const [low, high] = range;
    const pYes = estimatePYes(forecastHigh, low, high);
    const myp = parseFloat(m.yes_ask_dollars ?? m.yes_bid_dollars ?? 0.5);
    const mnp = 1 - myp;
    const ey = pYes - myp, en = (1-pYes) - mnp;
    const best = ey >= en ? { side:"yes", edge:ey, ourProb:pYes, marketPrice:myp } : { side:"no", edge:en, ourProb:1-pYes, marketPrice:mnp };
    if (best.edge >= 0.06) opps.push({ ticker:m.ticker, title:m.title, ...best });
  }
  return opps.sort((a,b) => b.edge - a.edge);
}

async function executeTrade(opp) {
  const betDollars = state.betCents / 100;
  const budget = Math.min(betDollars, state.dailyLimit - state.dailySpend);
  if (budget < 0.01) { addLog("Daily limit reached.", "warn"); return; }
  const count = Math.max(1, Math.floor(budget / Math.max(opp.marketPrice, 0.01)));
  const cost  = count * opp.marketPrice;

  if (state.toastOn) {
    const tabs = await chrome.tabs.query({ url: "https://kalshi.com/*" }).catch(() => []);
    if (tabs[0]) chrome.scripting.executeScript({ target:{tabId:tabs[0].id}, func: showToast, args:[opp,count,cost] }).catch(()=>{});
  }

  if (state.apiKey && state.autoTrade) {
    addLog(`📤 AUTO: BUY ${count}x ${opp.side.toUpperCase()} ${opp.ticker} ~$${cost.toFixed(2)} — navigating to market`, "success");
    const tabs = await chrome.tabs.query({ url: "https://kalshi.com/*" }).catch(() => []);
    if (tabs[0]) {
      chrome.scripting.executeScript({
        target:{tabId:tabs[0].id},
        func:(t) => { window.location.href = `https://kalshi.com/markets/${t.split('-')[0].toLowerCase()}/${t}`; },
        args:[opp.ticker]
      }).catch(()=>{});
    }
  } else {
    addLog(`Signal: BUY ${opp.side.toUpperCase()} ${opp.ticker} — add API key to auto-navigate`, "warn");
  }

  state.dailySpend += cost;
  state.trades.unshift({ time:new Date().toLocaleTimeString(), ticker:opp.ticker, side:opp.side, count, cost:cost.toFixed(2), edge:(opp.edge*100).toFixed(1)+"¢", status:state.apiKey?"navigated":"signal" });
}

function showToast(opp, count, cost) {
  const old = document.getElementById("kbot-toast"); if (old) old.remove();
  const d = document.createElement("div"); d.id = "kbot-toast";
  d.style.cssText = "position:fixed;bottom:24px;right:24px;z-index:999999;background:#0d1117;border:1.5px solid #00d084;border-radius:16px;padding:16px 18px;color:#e2e8f0;font-family:sans-serif;font-size:13px;box-shadow:0 8px 40px rgba(0,208,132,0.25);max-width:290px;";
  d.innerHTML = `
    <div style="font-weight:800;color:#00d084;margin-bottom:8px;">🤖 KalshiBot Signal</div>
    <div style="font-size:11px;color:#718096;margin-bottom:8px;">${opp.ticker}</div>
    <div style="display:flex;gap:8px;margin-bottom:12px;">
      <div style="flex:1;background:#181c22;border-radius:8px;padding:6px;text-align:center;">
        <div style="font-size:9px;color:#4a5568;">ACTION</div>
        <div style="font-size:13px;font-weight:800;color:${opp.side==='yes'?'#00d084':'#ff3b5c'};">BUY ${opp.side.toUpperCase()}</div>
      </div>
      <div style="flex:1;background:#181c22;border-radius:8px;padding:6px;text-align:center;">
        <div style="font-size:9px;color:#4a5568;">EDGE</div>
        <div style="font-size:13px;font-weight:800;color:#00d084;">+${(opp.edge*100).toFixed(1)}¢</div>
      </div>
      <div style="flex:1;background:#181c22;border-radius:8px;padding:6px;text-align:center;">
        <div style="font-size:9px;color:#4a5568;">BET</div>
        <div style="font-size:13px;font-weight:800;">$${cost.toFixed(2)}</div>
      </div>
    </div>
    <div style="display:flex;gap:8px;">
      <a href="https://kalshi.com/markets/${opp.ticker.split('-')[0].toLowerCase()}/${opp.ticker}" style="flex:1;background:#00d084;color:#000;padding:8px;border-radius:10px;text-decoration:none;font-weight:800;font-size:12px;text-align:center;display:block;">Trade Now →</a>
      <button onclick="document.getElementById('kbot-toast').remove()" style="background:#181c22;border:1px solid #1f2730;color:#718096;padding:8px 12px;border-radius:10px;cursor:pointer;font-size:12px;">✕</button>
    </div>`;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 25000);
}

async function runScan() {
  if (!state.running) return;
  addLog("Scanning LA weather markets…", "info");
  try {
    const forecast = await fetchLAForecast();
    state.lastForecast = forecast;
    addLog(`LA forecast high: ${forecast.high.toFixed(1)}°F`, "info");
    const markets = await fetchLAMarkets();
    addLog(`Found ${markets.length} open market(s)`, "info");
    const opps = analyzeMarkets(markets, forecast.high);
    state.opportunities = opps;
    state.lastScan = new Date().toISOString();
    if (opps.length === 0) { addLog("No edges above 6¢ found.", "info"); }
    else { addLog(`${opps.length} signal(s) found!`, "success"); await executeTrade(opps[0]); }
  } catch (e) { addLog(`Scan error: ${e.message}`, "error"); }
  await chrome.storage.local.set({ botState: { running:state.running, dailySpend:state.dailySpend, dailyLimit:state.dailyLimit, betCents:state.betCents, lastForecast:state.lastForecast, lastScan:state.lastScan, opportunities:state.opportunities, trades:state.trades.slice(0,50), balance:state.balance } });
  broadcast();
}

function getPublicState() {
  return { running:state.running, dailySpend:state.dailySpend, dailyLimit:state.dailyLimit, betCents:state.betCents, balance:state.balance, lastForecast:state.lastForecast, lastScan:state.lastScan, opportunities:state.opportunities.slice(0,5), trades:state.trades.slice(0,20), log:state.log.slice(0,40) };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case "GET_STATE":    sendResponse(getPublicState()); break;
      case "MANUAL_SCAN": await runScan(); sendResponse({ok:true}); break;
      case "SET_BET":     state.betCents = msg.betCents; addLog(`Bet size: $${(msg.betCents/100).toFixed(2)}`,"info"); sendResponse({ok:true}); break;
      case "SET_API_KEY": state.apiKey = msg.key; addLog("API key saved. Auto-navigation enabled.","success"); sendResponse({ok:true}); break;
      case "UPDATE_SETTINGS":
        const s = msg.settings||{};
        if (s.dailyLimit  != null) state.dailyLimit  = s.dailyLimit;
        if (s.autoTrade   != null) state.autoTrade   = s.autoTrade;
        if (s.toastOn     != null) state.toastOn     = s.toastOn;
        if (s.scanInterval!= null) { state.scanInterval = s.scanInterval; if(state.running){chrome.alarms.clear("botScan"); chrome.alarms.create("botScan",{periodInMinutes:s.scanInterval});} }
        addLog("Settings updated.","info"); sendResponse({ok:true}); break;
      case "START_BOT":
        if (msg.betCents) state.betCents = msg.betCents;
        state.running = true;
        chrome.storage.local.set({botRunning:true});
        addLog("Bot started.","success");
        await runScan();
        chrome.alarms.create("botScan",{periodInMinutes:state.scanInterval});
        sendResponse(getPublicState()); break;
      case "STOP_BOT":
        state.running = false;
        chrome.alarms.clear("botScan");
        chrome.storage.local.set({botRunning:false});
        addLog("Bot stopped.","warn");
        sendResponse(getPublicState()); break;
    }
  })();
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name==="botScan") runScan(); });

chrome.storage.local.get(["botRunning","botState","botLog","kalshiApiKey","betCents","dailyLimit","autoTrade","toastOn","scanInterval"], data => {
  if (data.botState) Object.assign(state, { dailySpend:data.botState.dailySpend||0, trades:data.botState.trades||[], lastForecast:data.botState.lastForecast||null, lastScan:data.botState.lastScan||null, opportunities:data.botState.opportunities||[], balance:data.botState.balance||null });
  if (data.botLog)       state.log          = data.botLog;
  if (data.kalshiApiKey) state.apiKey       = data.kalshiApiKey;
  if (data.betCents)     state.betCents     = data.betCents;
  if (data.dailyLimit)   state.dailyLimit   = data.dailyLimit;
  if (data.autoTrade  != null) state.autoTrade   = data.autoTrade;
  if (data.toastOn    != null) state.toastOn     = data.toastOn;
  if (data.scanInterval) state.scanInterval = data.scanInterval;
  if (data.botRunning) { state.running = true; chrome.alarms.create("botScan",{periodInMinutes:state.scanInterval||5}); addLog("Bot resumed.","info"); runScan(); }
});
