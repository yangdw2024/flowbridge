let port = null;

function connectPort() {
  try {
    port = chrome.runtime.connect({ name: "flowbridge-tab-keepalive" });
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connectPort, 3000);
    });
  } catch {
    setTimeout(connectPort, 5000);
  }
}

connectPort();

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type === "FLOWBRIDGE_CAPTURED_REQUEST") {
    chrome.runtime.sendMessage({
      type: "captured_request",
      payload: event.data.payload,
    });
  }
});
