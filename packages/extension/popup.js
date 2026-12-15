const statusBadge = document.getElementById("statusBadge");
const daemonUrlEl = document.getElementById("daemonUrl");
const tokenEl = document.getElementById("token");
const captureBtn = document.getElementById("captureBtn");
const msgEl = document.getElementById("msg");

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

document.getElementById("openUiBtn").addEventListener("click", () => {
  const wsUrl = daemonUrlEl.value.trim() || "ws://127.0.0.1:18765/ws/extension";
  const httpUrl = wsUrl.replace(/^ws/, "http").replace(/\/ws\/extension.*$/, "");
  chrome.tabs.create({ url: httpUrl });
});

captureBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "popup_toggle_capture" }, (res) => {
    if (res?.ok) {
      captureBtn.textContent = res.captureEnabled ? "停止录制 (Recording...)" : "开启接口录制校准";
      captureBtn.className = res.captureEnabled ? "rec" : "";
      msgEl.textContent = res.captureEnabled
        ? "录制已开启：现在去 flow.google.com 手动点一次生成，然后回 Web 面板一键应用。"
        : "录制已关闭。";
    }
  });
});
