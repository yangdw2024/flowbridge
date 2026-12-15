const DEFAULT_DAEMON_URL = "ws://127.0.0.1:18765/ws/extension";
let ws = null;
let reconnectTimer = null;
let captureEnabled = false;

async function getSettings() {
  const res = await chrome.storage.local.get(["daemonUrl", "token"]);
  return {
    daemonUrl: res.daemonUrl || DEFAULT_DAEMON_URL,
    token: res.token || "",
  };
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

async function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const { daemonUrl, token } = await getSettings();
  if (!token) return;

  const url = `${daemonUrl}?token=${encodeURIComponent(token)}`;
  try {
    ws = new WebSocket(url);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    sendWs({
      type: "hello",
      extensionVersion: chrome.runtime.getManifest().version,
      browser: "chrome",
    });
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === "rpc_request") {
      await handleRpc(msg);
    }
  };

  ws.onclose = () => {
    ws = null;
    scheduleReconnect();
  };

  ws.onerror = () => {
    // Reconnect is scheduled in onclose
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 4000);
}

async function findFlowTabs() {
  return chrome.tabs.query({
    url: ["https://flow.google.com/*", "https://labs.google/*"],
  });
}

async function runInMainWorld(tabId, method, params) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    files: ["page_driver.js"],
  });

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async (m, p) => {
      try {
        const value = await window.__FLOWBRIDGE_DRIVER__.handle(m, p);
        return { ok: true, value };
      } catch (err) {
        return {
          ok: false,
          code: err?.code || "DRIVER_ERROR",
          message: err?.message || String(err),
        };
      }
    },
    args: [method, params || {}],
  });

  const outcome = results?.[0]?.result;
  if (!outcome) throw Object.assign(new Error("Empty result from page driver"), { code: "EMPTY_DRIVER_RESULT" });
  if (!outcome.ok) {
    throw Object.assign(new Error(outcome.message), { code: outcome.code });
  }
  return outcome.value;
}

async function getPrimaryFlowTab() {
  const tabs = await findFlowTabs();
  if (!tabs.length) {
    throw Object.assign(
      new Error("No Google Flow tab is open. Please open https://flow.google.com in Chrome."),
      { code: "NO_FLOW_TAB" }
    );
  }
  return tabs.find((t) => t.active) || tabs[0];
}

async function handleRpc(req) {
  try {
    if (req.method === "get_status") {
      const tabs = await findFlowTabs();
      const tabInfos = [];
      for (const tab of tabs) {
        if (!tab.id) continue;
        try {
          const info = await runInMainWorld(tab.id, "get_tab_info", {});
          tabInfos.push({ tabId: tab.id, ...info });
        } catch {
          tabInfos.push({ tabId: tab.id, url: tab.url || "", loggedIn: false, hasRecaptcha: false });
        }
      }
      sendWs({
        type: "rpc_response",
        id: req.id,
        ok: true,
        result: { tabs: tabInfos, captureEnabled },
      });
      return;
    }

    if (req.method === "set_capture_mode") {
      captureEnabled = Boolean(req.params?.enabled);
      const tabs = await findFlowTabs();
      for (const tab of tabs) {
        if (tab.id) {
          await runInMainWorld(tab.id, "set_capture_mode", { enabled: captureEnabled });
        }
      }
      sendWs({ type: "rpc_response", id: req.id, ok: true, result: { captureEnabled } });
      return;
    }

    const tab = await getPrimaryFlowTab();
    const result = await runInMainWorld(tab.id, req.method, req.params);
    sendWs({ type: "rpc_response", id: req.id, ok: true, result });
  } catch (err) {
    sendWs({
      type: "rpc_response",
      id: req.id,
      ok: false,
      error: {
        code: err?.code || "EXTENSION_ERROR",
        message: err?.message || String(err),
      },
    });
  }
}

chrome.alarms.create("flowbridge-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "flowbridge-keepalive") {
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendWs({ type: "ping", ts: Date.now() });
    } else {
      connect();
    }
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "flowbridge-tab-keepalive") {
    connect();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "captured_request") {
    sendWs({ type: "captured_request", payload: msg.payload });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "popup_get_state") {
    getSettings().then((settings) => {
      sendResponse({
        connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
        captureEnabled,
        ...settings,
      });
    });
    return true;
  }

  if (msg.type === "popup_save_settings") {
    chrome.storage.local.set({ daemonUrl: msg.daemonUrl, token: msg.token }).then(() => {
      if (ws) {
        try { ws.close(); } catch {}
        ws = null;
      }
      connect();
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === "popup_toggle_capture") {
    captureEnabled = !captureEnabled;
    findFlowTabs().then(async (tabs) => {
      for (const tab of tabs) {
        if (tab.id) {
          try {
            await runInMainWorld(tab.id, "set_capture_mode", { enabled: captureEnabled });
          } catch {}
        }
      }
      sendResponse({ ok: true, captureEnabled });
    });
    return true;
  }

  return false;
});

connect();
