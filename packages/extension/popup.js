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

pairBtn.addEventListener("click", () => {
  pairBtn.disabled = true;
  msgEl.textContent = "正在发起后台短码配对并自动切到 Studio...";
  chrome.runtime.sendMessage(
    {
      type: "popup_start_pairing",
      daemonUrl: daemonUrlEl.value.trim() || "ws://127.0.0.1:18765/ws/extension",
    },
    (res) => {
      pairBtn.disabled = false;
      if (chrome.runtime.lastError || !res?.ok) {
        msgEl.textContent = "配对发起失败: " + (res?.error || chrome.runtime.lastError?.message || "请确认本地 Daemon 正在运行");
        return;
      }
      pairCodeEl.textContent = res.code;
      pairHintEl.textContent = "已自动切到 Studio：点顶部「允许配对」即可（关闭此弹窗不影响后台自动完成连接）";
      pairBox.classList.add("show");
      msgEl.textContent = "后台配对监听中，请点击 Studio 顶部「允许配对」...";
    }
  );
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
