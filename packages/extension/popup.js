const statusBadge = document.getElementById("statusBadge");
const daemonUrlEl = document.getElementById("daemonUrl");
const tokenEl = document.getElementById("token");
const captureBtn = document.getElementById("captureBtn");
const pairBtn = document.getElementById("pairBtn");
const pairBox = document.getElementById("pairBox");
const pairCodeEl = document.getElementById("pairCode");
const pairHintEl = document.getElementById("pairHint");
const msgEl = document.getElementById("msg");

let pairingPollTimer = null;

function getDaemonHttpBase() {
  const wsUrl = daemonUrlEl.value.trim() || "ws://127.0.0.1:18765/ws/extension";
  return wsUrl.replace(/^ws/, "http").replace(/\/ws\/extension.*$/, "");
}

function stopPairingPoll() {
  if (pairingPollTimer) {
    clearInterval(pairingPollTimer);
    pairingPollTimer = null;
  }
}

function render(state) {
  statusBadge.textContent = state.connected ? "Connected" : "Offline";
  statusBadge.className = "badge " + (state.connected ? "ok" : "off");
  if (state.daemonUrl) daemonUrlEl.value = state.daemonUrl;
  if (state.token) tokenEl.value = state.token;
  captureBtn.textContent = state.captureEnabled ? "停止录制 (Recording...)" : "开启接口录制校准";
  captureBtn.className = state.captureEnabled ? "rec" : "";
}

chrome.runtime.sendMessage({ type: "popup_get_state" }, (state) => {
  if (state) render(state);
});

document.getElementById("saveBtn").addEventListener("click", () => {
  stopPairingPoll();
  chrome.runtime.sendMessage(
    {
      type: "popup_save_settings",
      daemonUrl: daemonUrlEl.value.trim(),
      token: tokenEl.value.trim(),
    },
    () => {
      msgEl.textContent = "已保存，正在尝试连接本地 Daemon...";
      setTimeout(() => {
        chrome.runtime.sendMessage({ type: "popup_get_state" }, (state) => {
          if (state) render(state);
        });
      }, 1000);
    }
  );
});

pairBtn.addEventListener("click", async () => {
  stopPairingPoll();
  const baseUrl = getDaemonHttpBase();
  pairBtn.disabled = true;
  msgEl.textContent = "正在向本地 Daemon 发起配对请求...";

  try {
    const reqRes = await fetch(`${baseUrl}/api/pairing/request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const reqJson = await reqRes.json();
    if (!reqRes.ok || !reqJson.requestId || !reqJson.code) {
      throw new Error(reqJson.error || `HTTP ${reqRes.status}`);
    }

    const { requestId, code } = reqJson;
    pairCodeEl.textContent = code;
    pairHintEl.textContent = "请在 FlowBridge Studio 顶部横幅核对短码并点击「批准配对」...";
    pairBox.classList.add("show");
    msgEl.textContent = "等待 Studio 面板批准（2 分钟内有效）...";

    const startedAt = Date.now();
    pairingPollTimer = setInterval(async () => {
      if (Date.now() - startedAt > 120000) {
        stopPairingPoll();
        pairBtn.disabled = false;
        pairHintEl.textContent = "配对已超时，请重新点击一键短码配对。";
        return;
      }

      try {
        const claimRes = await fetch(`${baseUrl}/api/pairing/claim`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestId, code }),
        });
        const claimJson = await claimRes.json();
        if (claimRes.status === 200 && claimJson.approved && claimJson.token) {
          stopPairingPoll();
          pairBtn.disabled = false;
          tokenEl.value = claimJson.token;
          pairHintEl.textContent = "配对成功，已自动保存 Token 并连接！";
          chrome.runtime.sendMessage(
            {
              type: "popup_save_settings",
              daemonUrl: daemonUrlEl.value.trim() || "ws://127.0.0.1:18765/ws/extension",
              token: claimJson.token,
            },
            () => {
              msgEl.textContent = "一键配对完成，正在连接本地 Daemon...";
              setTimeout(() => {
                chrome.runtime.sendMessage({ type: "popup_get_state" }, (state) => {
                  if (state) render(state);
                });
              }, 800);
            }
          );
        } else if (claimRes.status === 403) {
          stopPairingPoll();
          pairBtn.disabled = false;
          pairHintEl.textContent = "配对请求已过期或被取消，请重试。";
        }
      } catch (err) {
        msgEl.textContent = `轮询配对状态失败: ${err instanceof Error ? err.message : String(err)}`;
      }
    }, 1500);
  } catch (err) {
    pairBtn.disabled = false;
    msgEl.textContent = `配对发起失败，请确认本地 Daemon 已启动: ${err instanceof Error ? err.message : String(err)}`;
  }
});

document.getElementById("openUiBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: getDaemonHttpBase() });
});

captureBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "popup_toggle_capture" }, (res) => {
    if (res?.ok) {
      captureBtn.textContent = res.captureEnabled ? "停止录制 (Recording...)" : "开启接口录制校准";
      captureBtn.className = res.captureEnabled ? "rec" : "";
      msgEl.textContent = res.captureEnabled
        ? "录制已开启：现在去 flow.google.com 手动点一次生成，然后回 Studio 面板一键应用。"
        : "录制已关闭。";
    }
  });
});

window.addEventListener("unload", () => {
  stopPairingPoll();
});
