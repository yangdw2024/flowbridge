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

async function waitTabComplete(tabId, timeoutMs = 15000) {
  await new Promise((resolve) => {
    const onUpd = (id, info) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(onUpd);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve();
    }, timeoutMs);
  });
}

async function reloadTabAndWait(tabId) {
  const p = waitTabComplete(tabId, 15000);
  await chrome.tabs.reload(tabId).catch(() => undefined);
  await p;
}

async function replaceRefusedTabInBackground(tab) {
  const targetUrl = String(tab?.url || "https://flow.google.com/");
  const createOpts = { url: targetUrl, active: tab?.active !== false };
  if (typeof tab?.windowId === "number") createOpts.windowId = tab.windowId;
  const fresh = await chrome.tabs.create(createOpts);
  if (!fresh?.id) {
    await reloadTabAndWait(tab.id);
    return tab;
  }
  await waitTabComplete(fresh.id, 18000);
  await new Promise((r) => setTimeout(r, 2600));
  if (tab?.id && tab.id !== fresh.id) {
    await chrome.tabs.remove(tab.id).catch(() => undefined);
  }
  return await chrome.tabs.get(fresh.id).catch(() => fresh);
}

async function wakeTabIfDiscarded(tabId) {
  const t = await chrome.tabs.get(tabId);
  if (!t.discarded) return;
  await reloadTabAndWait(tabId);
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

async function ensureTabInProject(tab) {
  const url = String(tab?.url || "");
  const m = url.match(/\/project\/([0-9a-f-]{36})/i);
  if (m) {
    await chrome.storage.local.set({ lastProjectId: m[1] }).catch(() => undefined);
    return tab;
  }
  if (!url.startsWith("https://flow.google.com")) return tab;

  // 1) Check runtime-cached lastProjectId in this Chrome profile
  const stored = await chrome.storage.local.get(["lastProjectId"]).catch(() => ({}));
  let targetProjectUrl =
    typeof stored?.lastProjectId === "string" && /^[0-9a-f-]{36}$/i.test(stored.lastProjectId)
      ? `https://flow.google.com/project/${stored.lastProjectId}`
      : "";

  // 2) Otherwise discover the most recent project link (or click New project) from the Flow dashboard DOM
  if (!targetProjectUrl) {
    const probe = await chrome.scripting
      .executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: async () => {
          const findHref = () => {
            const a = Array.from(document.querySelectorAll('a[href*="/project/"]')).find((el) =>
              /\/project\/[0-9a-f-]{36}/i.test(el.getAttribute("href") || "")
            );
            return a ? new URL(a.getAttribute("href"), location.origin).toString() : "";
          };
          let href = findHref();
          if (href) return { href, clickedNew: false };
          // Also check project list RPC or click first project card / New project button
          const card = Array.from(document.querySelectorAll("a, button, [role='button'], [role='link']")).find((el) => {
            const t = (el.innerText || el.textContent || "").trim();
            return /new project/i.test(t);
          });
          if (card) {
            card.click();
            return { href: "", clickedNew: true };
          }
          return { href: "", clickedNew: false };
        },
      })
      .catch(() => []);
    const res = probe?.[0]?.result;
    if (res?.href) {
      targetProjectUrl = res.href;
    } else if (res?.clickedNew) {
      await new Promise((r) => setTimeout(r, 3500));
      const updated = await chrome.tabs.get(tab.id).catch(() => tab);
      const m2 = String(updated?.url || "").match(/\/project\/([0-9a-f-]{36})/i);
      if (m2) {
        await chrome.storage.local.set({ lastProjectId: m2[1] }).catch(() => undefined);
      }
      return updated;
    }
  }

  if (targetProjectUrl) {
    const p = waitTabComplete(tab.id, 15000);
    await chrome.tabs.update(tab.id, { url: targetProjectUrl });
    await p;
    await new Promise((r) => setTimeout(r, 2500));
    const updated = await chrome.tabs.get(tab.id).catch(() => tab);
    const m3 = String(updated?.url || "").match(/\/project\/([0-9a-f-]{36})/i);
    if (m3) {
      await chrome.storage.local.set({ lastProjectId: m3[1] }).catch(() => undefined);
    }
    return updated;
  }
  return tab;
}

async function getPrimaryFlowTab(preferredProjectId) {
  let tabs = await findFlowTabs();
  const initialUrl =
    typeof preferredProjectId === "string" && /^[0-9a-f-]{36}$/i.test(preferredProjectId)
      ? `https://flow.google.com/project/${preferredProjectId}`
      : "https://flow.google.com/";
  if (!tabs.length) {
    const created = await chrome.tabs.create({ url: initialUrl, active: false });
    if (created?.id) {
      await waitTabComplete(created.id, 15000);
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
  const projectTabs = pool.filter((t) => /\/project\/[0-9a-f-]{36}/i.test(t.url || ""));
  const chosen =
    (projectTabs.length ? projectTabs.find((t) => t.active) || projectTabs[0] : null) ||
    pool.find((t) => t.active) ||
    pool[0];
  if (preferredProjectId && /^[0-9a-f-]{36}$/i.test(preferredProjectId) && !/\/project\/[0-9a-f-]{36}/i.test(chosen.url || "")) {
    await chrome.storage.local.set({ lastProjectId: preferredProjectId }).catch(() => undefined);
  }
  return await ensureTabInProject(chosen);
}

async function cdpInsertPromptAndClickSubmit(tabId, text, inputPoint, clearBeforeInsert = false) {
  const target = { tabId };
  await chrome.debugger.attach(target, "1.3");
  try {
    if (inputPoint && inputPoint.x > 0 && inputPoint.y > 0) {
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: Math.round(inputPoint.x),
        y: Math.round(inputPoint.y),
        button: "left",
        clickCount: 1,
      });
      await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: Math.round(inputPoint.x),
        y: Math.round(inputPoint.y),
        button: "left",
        clickCount: 1,
      });
      await new Promise((r) => setTimeout(r, 120));
    }
    if (clearBeforeInsert) {
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await chrome.debugger.sendCommand(target, "Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await new Promise((r) => setTimeout(r, 80));
    }
    await chrome.debugger.sendCommand(target, "Input.insertText", { text });
    await new Promise((r) => setTimeout(r, 450));

    // Query exact coordinates of `button[aria-label="Start generation"]:not([disabled])` (never matching random arrow_forward buttons!)
    const submitTarget = await runInMainWorld(tabId, "click_video_submit_dom", {});
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: Math.round(submitTarget.point.x),
      y: Math.round(submitTarget.point.y),
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: Math.round(submitTarget.point.x),
      y: Math.round(submitTarget.point.y),
      button: "left",
      clickCount: 1,
    });
    await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: Math.round(submitTarget.point.x),
      y: Math.round(submitTarget.point.y),
      button: "left",
      clickCount: 1,
    });
    await new Promise((r) => setTimeout(r, 250));
    return submitTarget;
  } finally {
    try {
      await chrome.debugger.detach(target);
    } catch {
      // ignore detach race
    }
  }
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

    const tab = await getPrimaryFlowTab(req.params?.job?.remote_project_id);
    if (req.method === "submit_generation" && req.params?.job?.mode === "video") {
      // Try pure direct-HTTP batchexecute first (zero UI clicks, zero debugger attach, 100% background-safe for i2v & t2v!)
      let activeTab = tab;
      let directRes = await runInMainWorld(activeTab.id, "try_direct_http_video", req.params);
      if (directRes && !directRes.handled && directRes.needsTabReload) {
        activeTab = await replaceRefusedTabInBackground(activeTab);
        directRes = await runInMainWorld(activeTab.id, "try_direct_http_video", req.params);
      }
      if (directRes && directRes.handled) {
        sendWs({ type: "rpc_response", id: req.id, ok: true, result: directRes.result });
        return;
      }
      const prep = await runInMainWorld(activeTab.id, "prepare_video_composer", req.params);
      await cdpInsertPromptAndClickSubmit(activeTab.id, prep.textToInsert, prep.inputPoint, prep.clearBeforeInsert);
      const result = await runInMainWorld(activeTab.id, "await_video_submit_capture", {
        job: req.params.job,
        prep,
      });
      sendWs({ type: "rpc_response", id: req.id, ok: true, result });
      return;
    }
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
    let result;
    try {
      result = await runInMainWorld(tab.id, req.method, req.params);
    } catch (err) {
      if (
        err?.code === "RECAPTCHA_UNUSUAL_ACTIVITY" ||
        /PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(String(err?.message || ""))
      ) {
        const freshTab = await replaceRefusedTabInBackground(tab);
        result = await runInMainWorld(freshTab.id, req.method, req.params);
      } else {
        throw err;
      }
    }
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
