const DEFAULT_DAEMON_URL = "ws://127.0.0.1:18765/ws/extension";
let ws = null;
let reconnectTimer = null;
let captureEnabled = false;
let pairingPollTimer = null;
let activePairing = null;

function wsUrlToHttpBase(wsUrl) {
  try {
    const u = new URL(wsUrl || DEFAULT_DAEMON_URL);
    return (u.protocol === "wss:" ? "https:" : "http:") + "//" + u.host;
  } catch {
    return "http://127.0.0.1:18765";
  }
}

function stopBackgroundPairing() {
  if (pairingPollTimer) {
    clearInterval(pairingPollTimer);
    pairingPollTimer = null;
  }
  activePairing = null;
}

async function focusOrOpenStudio(httpBase) {
  try {
    const tabs = await chrome.tabs.query({ url: [httpBase + "/*"] });
    if (tabs.length > 0 && tabs[0].id) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId) {
        try { await chrome.windows.update(tabs[0].windowId, { focused: true }); } catch {}
      }
      return;
    }
    await chrome.tabs.create({ url: httpBase, active: true });
  } catch {}
}

async function startBackgroundPairing(daemonUrl) {
  stopBackgroundPairing();
  const targetWsUrl = (daemonUrl || DEFAULT_DAEMON_URL).trim();
  const httpBase = wsUrlToHttpBase(targetWsUrl);
  const reqRes = await fetch(httpBase + "/api/pairing/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ extensionVersion: chrome.runtime.getManifest().version, browser: "chrome" }),
  });
  const reqJson = await reqRes.json();
  if (!reqRes.ok || !reqJson.requestId || !reqJson.code) {
    throw new Error(reqJson.error || "HTTP " + reqRes.status);
  }
  const { requestId, code } = reqJson;
  activePairing = { requestId, code, daemonUrl: targetWsUrl, httpBase, startedAt: Date.now() };
  await focusOrOpenStudio(httpBase);

  pairingPollTimer = setInterval(async () => {
    if (!activePairing) return;
    if (Date.now() - activePairing.startedAt > 120000) {
      stopBackgroundPairing();
      return;
    }
    try {
      const claimRes = await fetch(activePairing.httpBase + "/api/pairing/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ requestId: activePairing.requestId, code: activePairing.code }),
      });
      const claimJson = await claimRes.json();
      if (claimRes.status === 200 && claimJson.approved && claimJson.token) {
        const finalWsUrl = activePairing.daemonUrl;
        stopBackgroundPairing();
        await chrome.storage.local.set({ daemonUrl: finalWsUrl, token: claimJson.token });
        if (ws) {
          try { ws.close(); } catch {}
          ws = null;
        }
        connect();
      } else if (claimRes.status === 403) {
        stopBackgroundPairing();
      }
    } catch {}
  }, 1200);

  return { ok: true, requestId, code };
}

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

async function wakeTabIfDiscarded(tabId) {
  const t = await chrome.tabs.get(tabId);
  if (!t.discarded) return;
  await new Promise((resolve) => {
    const onUpd = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.reload(tabId).catch(() => resolve());
    setTimeout(() => { chrome.tabs.onUpdated.removeListener(onUpd); resolve(); }, 15000);
  });
}

async function runInMainWorld(tabId, method, params) {
  await wakeTabIfDiscarded(tabId);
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
  let tabs = await findFlowTabs();
  if (!tabs.length) {
    const created = await chrome.tabs.create({ url: "https://flow.google.com/project/6a9d458c-dae0-4770-b31f-fe6cb308af8b", active: false });
    if (created?.id) {
      await new Promise((resolve) => {
        const onUpd = (id, info) => { if (id === created.id && info.status === "complete") { chrome.tabs.onUpdated.removeListener(onUpd); resolve(); } };
        chrome.tabs.onUpdated.addListener(onUpd);
        setTimeout(() => { chrome.tabs.onUpdated.removeListener(onUpd); resolve(); }, 15000);
      });
      await new Promise((r) => setTimeout(r, 2500));
      tabs = await findFlowTabs();
    }
    if (!tabs.length) {
      throw Object.assign(
        new Error("No Google Flow tab is open. Please open https://flow.google.com in Chrome."),
        { code: "NO_FLOW_TAB" }
      );
    }
  }
  const nonChat = tabs.filter((t) => !(t.url || "").includes("/chat/"));
  const pool = nonChat.length ? nonChat : tabs;
  return pool.find((t) => t.active) || pool[0];
}

async function clickPointTrusted(tabId, x, y) {
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  } finally {
    try { await chrome.debugger.detach(target); } catch {}
  }
}

async function pressEnterTrusted(tabId) {
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch {
      // ignore detach race
    }
  }
}

async function handleRpc(req) {
  try {
    if (req.method === "get_status") {
      const tabs = await findFlowTabs();
      const tabInfos = [];
      for (const tab of tabs) {
        if (!tab.id) continue;
        if (tab.discarded) {
          tabInfos.push({ tabId: tab.id, url: tab.url || "", loggedIn: true, hasRecaptcha: false, discarded: true });
          continue;
        }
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

    if (req.method === "reload_extension") {
      sendWs({ type: "rpc_response", id: req.id, ok: true, result: { reloading: true } });
      setTimeout(() => chrome.runtime.reload(), 150);
      return;
    }

    if (req.method === "fetch_media_blob") {
      const rawUrl = String(req.params?.url || "");
      const isFifeVideo = rawUrl.includes("lh3.googleusercontent.com/asb/") && /=(?:dv|mm,[\d,]+)$/i.test(rawUrl);
      const baseFife = isFifeVideo ? rawUrl.replace(/=(?:dv|mm,[\d,]+)$/i, "") : rawUrl;
      const candidates = isFifeVideo
        ? [baseFife + "=mm,22,18,15", baseFife + "=mm,18,15", baseFife + "=m37", baseFife + "=m22", baseFife + "=m18", baseFife + "=dv", baseFife + "=d"]
        : rawUrl.includes("lh3.googleusercontent.com/asb/") && !/=(?:[sw]\d+|d|dv|m\d+)$/i.test(rawUrl)
          ? [rawUrl + "=s0", rawUrl]
          : [rawUrl];
      let lastErr = null;
      let fallbackResult = null;
      for (const targetUrl of candidates) {
        try {
          const resp = await fetch(targetUrl, { credentials: "include", redirect: "follow" });
          if (!resp.ok) throw new Error(`SW media fetch HTTP ${resp.status}`);
          const mimeType = resp.headers.get("content-type") || "application/octet-stream";
          const buf = new Uint8Array(await resp.arrayBuffer());
          let bin = "";
          const chunk = 0x8000;
          for (let i = 0; i < buf.length; i += chunk) {
            bin += String.fromCharCode(...buf.subarray(i, i + chunk));
          }
          const resObj = { base64: btoa(bin), mimeType };
          if (isFifeVideo && !mimeType.toLowerCase().startsWith("video/") && buf.length < 500_000) {
            fallbackResult = resObj;
            continue;
          }
          sendWs({ type: "rpc_response", id: req.id, ok: true, result: resObj });
          return;
        } catch (e) {
          lastErr = e;
        }
      }
      if (fallbackResult) {
        sendWs({ type: "rpc_response", id: req.id, ok: true, result: fallbackResult });
        return;
      }
      throw lastErr || new Error("SW fetch_media_blob failed");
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
    if (req.method === "submit_generation") {
      const adapter = req.params?.adapter;
      const job = req.params?.job;
      const ep = job?.mode === "video" ? adapter?.endpoints?.video : adapter?.endpoints?.image;
      if (adapter?.driverMode === "dom" || !ep) {
        const { beforeUrls, submitPoint } = await runInMainWorld(tab.id, "dom_fill_prompt", { job });
        await new Promise((r) => setTimeout(r, 250));
        if (submitPoint && submitPoint.x > 0 && submitPoint.y > 0) {
          await clickPointTrusted(tab.id, submitPoint.x, submitPoint.y);
        } else {
          await pressEnterTrusted(tab.id);
        }
        const result = await runInMainWorld(tab.id, "dom_wait_for_media", { job, beforeUrls });
        sendWs({ type: "rpc_response", id: req.id, ok: true, result });
        return;
      }
    }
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

  if (msg.type === "popup_start_pairing") {
    startBackgroundPairing(msg.daemonUrl)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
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

function detectKindFromWebRequest(url, bodyStr) {
  const u = (url || "").toLowerCase();
  const b = (bodyStr || "").toLowerCase();
  if (u.includes("video") || b.includes("veo") || u.includes("batchasyncgeneratevideo")) return "video";
  if (u.includes("image") || b.includes("imagen") || u.includes("generateimage") || b.includes("nano")) return "image";
  if (u.includes("check") || u.includes("status") || u.includes("operation")) return "poll";
  if (u.includes("history") || u.includes("workflow") || u.includes("media")) return "history";
  return "unknown";
}

if (chrome.webRequest?.onBeforeRequest) {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (!captureEnabled) return;
      if (details.method !== "POST") return;
      const url = details.url || "";
      if (!url.includes("flow.google.com/") && !url.includes("aisandbox-pa.googleapis.com/")) return;
      if (url.includes("play.google.com/log") || url.includes("analytics")) return;

      let rawBody = "";
      if (details.requestBody?.raw?.length) {
        try {
          const decoder = new TextDecoder("utf-8");
          rawBody = details.requestBody.raw
            .map((part) => (part.bytes ? decoder.decode(part.bytes) : ""))
            .join("");
        } catch {
          rawBody = "";
        }
      } else if (details.requestBody?.formData) {
        rawBody = JSON.stringify(details.requestBody.formData);
      }

      let parsedBody = undefined;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = rawBody.slice(0, 2000);
        }
      }

      const isFormData = Boolean(details.requestBody?.formData);
      sendWs({
        type: "captured_request",
        payload: {
          id: `cap_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
          captured_at: new Date().toISOString(),
          tab_url: details.initiator || url,
          url,
          method: details.method,
          headers: {
            "content-type": isFormData ? "application/x-www-form-urlencoded" : "application/json",
          },
          body: parsedBody,
          detected_kind: detectKindFromWebRequest(url, rawBody),
        },
      });
    },
    {
      urls: [
        "https://*.googleapis.com/*",
        "https://*.google.com/*"
      ],
    },
    ["requestBody"]
  );
}

connect();
