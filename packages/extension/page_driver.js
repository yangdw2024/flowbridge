(function () {
  if (window.__FLOWBRIDGE_DRIVER_VER__ === "0.2.27") return;
  window.__FLOWBRIDGE_DRIVER_VER__ = "0.2.27";

  let captureEnabled = false;
  let originalFetch = null;

  function getByPath(obj, dotPath) {
    if (!obj || !dotPath) return undefined;
    return dotPath.split(".").reduce((acc, part) => {
      if (acc == null) return undefined;
      if (Array.isArray(acc) && /^\d+$/.test(part)) return acc[Number(part)];
      return acc[part];
    }, obj);
  }

  function refreshBatchexecuteUrl(rawUrl){try{const u=new URL(rawUrl);if(u.pathname.includes("batchexecute")&&window.WIZ_global_data){if(window.WIZ_global_data.cfb2h)u.searchParams.set("bl",String(window.WIZ_global_data.cfb2h));if(window.WIZ_global_data.FdrFJe)u.searchParams.set("f.sid",String(window.WIZ_global_data.FdrFJe));u.searchParams.set("_reqid",String(Math.floor(100000+Math.random()*899999)));}return u.toString();}catch{return rawUrl;}}

function deepReplace(template, vars) {
    if (typeof template === "string") {
      return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
        return vars[key] !== undefined ? String(vars[key]) : `{{${key}}}`;
      });
    }
    if (Array.isArray(template)) {
      return template.map((v) => deepReplace(v, vars));
    }
    if (template && typeof template === "object") {
      const out = {};
      for (const [k, v] of Object.entries(template)) {
        out[k] = deepReplace(v, vars);
      }
      return out;
    }
    return template;
  }

  function detectProjectId() {
    const m = location.pathname.match(/\/project\/([a-zA-Z0-9_-]+)/);
    return m ? m[1] : "";
  }

  function detectLoggedIn() {
    if (location.hostname.includes("accounts.google.com")) return false;
    const signInLinks = Array.from(document.querySelectorAll("a, button")).filter((el) =>
      /^\s*(sign in|登录)\s*$/i.test(el.textContent || "")
    );
    return signInLinks.length === 0;
  }

  function detectCreditsHint() {
    const text = document.body?.innerText || "";
    const m = text.match(/(\d[\d,]*)\s*(credits?|积分)/i);
    return m ? m[0] : undefined;
  }

  async function tryGetRecaptchaToken(siteKey, action) {
    try {
      const gre = window.grecaptcha?.enterprise || window.grecaptcha;
      if (!gre || !siteKey) return "";
      return await new Promise((resolve) => {
        gre.ready(async () => {
          try {
            const token = await gre.execute(siteKey, { action: action || "VIDEO_GENERATION" });
            resolve(token || "");
          } catch {
            resolve("");
          }
        });
      });
    } catch {
      return "";
    }
  }

  function detectRequestKind(url, bodyStr) {
    const u = (url || "").toLowerCase();
    const b = (bodyStr || "").toLowerCase();
    if (u.includes("video") || b.includes("veo") || u.includes("batchasyncgeneratevideo")) return "video";
    if (u.includes("image") || b.includes("imagen") || u.includes("generateimage")) return "image";
    if (u.includes("check") || u.includes("status") || u.includes("operation")) return "poll";
    if (u.includes("history") || u.includes("workflow") || u.includes("media")) return "history";
    return "unknown";
  }

  function sanitizeHeaders(rawHeaders) {
    const out = {};
    const entries =
      rawHeaders instanceof Headers
        ? Array.from(rawHeaders.entries())
        : Array.isArray(rawHeaders)
          ? rawHeaders
          : rawHeaders && typeof rawHeaders === "object"
            ? Object.entries(rawHeaders)
            : [];
    for (const [k, v] of entries) {
      const lk = k.toLowerCase();
      if (["content-type", "x-goog-api-key", "x-client-data"].includes(lk) || lk.startsWith("x-goog-")) {
        out[k] = String(v);
      }
    }
    if (!out["content-type"]) out["content-type"] = "application/json";
    return out;
  }

  let originalXhrOpen = null;
  let originalXhrSend = null;

  function shouldInspectRequest(url, method) {
    if (!captureEnabled || !url) return false;
    const u = url.toLowerCase();
    if (/\.(js|css|png|jpg|jpeg|webp|gif|svg|woff2?|ico)(\?|$)/i.test(u)) return false;
    if (u.includes("play.google.com/log") || u.includes("csp") || u.includes("analytics")) return false;
    if (method === "POST") return true;
    return (
      u.includes("aisandbox-pa.googleapis.com") ||
      u.includes("/fx/api/") ||
      u.includes("flow.google.com") ||
      u.includes("labs.google") ||
      u.includes("v1:batch") ||
      u.includes("generate") ||
      u.includes("operation")
    );
  }

  function emitCaptured(url, method, headers, rawBody, status, respText) {
    let parsedBody = undefined;
    if (typeof rawBody === "string") {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody.slice(0, 2000);
      }
    }
    let preview = undefined;
    if (typeof respText === "string") {
      try {
        preview = respText.length > 4000 ? respText.slice(0, 4000) : JSON.parse(respText);
      } catch {
        preview = respText.slice(0, 2000);
      }
    }
    window.postMessage(
      {
        type: "FLOWBRIDGE_CAPTURED_REQUEST",
        payload: {
          id: `cap_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
          captured_at: new Date().toISOString(),
          tab_url: location.href,
          url,
          method,
          headers: sanitizeHeaders(headers),
          body: parsedBody,
          response_status: status,
          response_preview: preview,
          detected_kind: detectRequestKind(url, typeof rawBody === "string" ? rawBody : ""),
        },
      },
      "*"
    );
  }

  function setCaptureMode(enabled) {
    captureEnabled = Boolean(enabled);
    if (captureEnabled && !originalFetch) {
      originalFetch = window.fetch.bind(window);
      window.fetch = async function (input, init) {
        const url = typeof input === "string" ? input : input?.url || "";
        const method = (init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
        const shouldInspect = shouldInspectRequest(url, method);

        const resp = await originalFetch(input, init);

        if (shouldInspect) {
          try {
            const cloned = resp.clone();
            const txt = await cloned.text().catch(() => undefined);
            emitCaptured(url, method, init?.headers, init?.body, resp.status, txt);
          } catch {
            // Never interfere with page fetch
          }
        }
        return resp;
      };
    }
    if (captureEnabled && !originalXhrOpen) {
      originalXhrOpen = XMLHttpRequest.prototype.open;
      originalXhrSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this.__fbMethod = String(method || "GET").toUpperCase();
        this.__fbUrl = String(url || "");
        return originalXhrOpen.call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function (body) {
        if (shouldInspectRequest(this.__fbUrl, this.__fbMethod)) {
          this.addEventListener("loadend", () => {
            try {
              const txt = typeof this.responseText === "string" ? this.responseText : undefined;
              emitCaptured(this.__fbUrl, this.__fbMethod, {}, body, this.status, txt);
            } catch {
              // ignore
            }
          });
        }
        return originalXhrSend.call(this, body);
      };
    }
    return { captureEnabled };
  }

  function encodeRequestBody(bodyObj, headers) {
    if (bodyObj === undefined) return undefined;
    const ct = String(headers?.["content-type"] || headers?.["Content-Type"] || "").toLowerCase();
    if (ct.includes("application/x-www-form-urlencoded") && bodyObj && typeof bodyObj === "object") {
      const usp = new URLSearchParams();
      for (const [k, v] of Object.entries(bodyObj)) {
        if (Array.isArray(v)) {
          for (const item of v) usp.append(k, String(item));
        } else if (v !== undefined && v !== null) {
          usp.append(k, String(v));
        }
      }
      return usp.toString();
    }
    return typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj);
  }

  function parseFlowResponse(text) {
    const cleaned = String(text || "").replace(/^\)\]\}'\s*\n?/, "");
    try {
      return JSON.parse(cleaned);
    } catch {
      return { rawText: cleaned };
    }
  }

  function extractMediaUrlsFromText(text) {
    const unescaped = String(text || "").replace(/\\\//g, "/").replace(/\\u003d/gi, "=").replace(/\\u0026/gi, "&");
    const matches = unescaped.match(/https:\/\/[^\s"'\\<>]+/g) || [];
    return Array.from(
      new Set(
        matches.filter((u) =>
          /(\.mp4|\.png|\.jpg|\.jpeg|\.webp|lh3\.googleusercontent\.com|storage\.googleapis\.com)/i.test(u)
        )
      )
    );
  }

  function extractMediaUrlsDeep(obj) {
    const urls = [];
    const visit = (v) => {
      if (typeof v === "string" && /^https?:\/\//.test(v)) {
        if (/(\.mp4|\.png|\.jpg|\.webp|googleusercontent.com|storage.googleapis.com)/i.test(v)) {
          urls.push(v);
        }
      } else if (Array.isArray(v)) {
        v.forEach(visit);
      } else if (v && typeof v === "object") {
        Object.values(v).forEach(visit);
      }
    };
    visit(obj);
    return Array.from(new Set(urls));
  }

  function extractInlineBase64Deep(obj) {
    const items = [];
    const visit = (v) => {
      if (v && typeof v === "object") {
        if (typeof v.encodedImage === "string" && v.encodedImage.length > 100) {
          items.push({ base64: v.encodedImage, mimeType: v.mimeType || "image/png" });
        } else if (typeof v.bytesBase64Encoded === "string" && v.bytesBase64Encoded.length > 100) {
          items.push({ base64: v.bytesBase64Encoded, mimeType: v.mimeType || "image/png" });
        }
        Object.values(v).forEach(visit);
      }
    };
    visit(obj);
    return items;
  }

  function collectVisibleMediaUrls(mode) {
    const urls = [];
    if (mode === "video") {
      for (const v of document.querySelectorAll("video")) {
        const src = v.currentSrc || v.src || v.querySelector("source")?.src;
        if (src) urls.push(src);
      }
    } else {
      for (const img of document.querySelectorAll("img")) {
        if (/video thumbnail/i.test(img.alt || "")) continue;
        const src = img.currentSrc || img.src;
        if (!src) continue;
        if (
          img.complete &&
          (img.naturalWidth >= 256 || /googleusercontent\.com|storage\.googleapis\.com|^blob:/i.test(src)) &&
          img.naturalWidth >= 128
        ) {
          urls.push(src);
        }
      }
    }
    return Array.from(new Set(urls));
  }

  async function urlToInlineBase64(url) {
    let resp;
    try {
      resp = await fetch(url, { credentials: "include" });
    } catch {
      resp = await fetch(url, { credentials: "omit" });
    }
    if (!resp.ok) throw new Error(`Media fetch HTTP ${resp.status}`);
    const blob = await resp.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) throw new Error("Failed to encode media blob as base64");
    return { mimeType: m[1], base64: m[2] };
  }

  function findPromptInput() {
    const candidates = Array.from(
      document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')
    ).filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 80 && rect.height > 16;
    });
    const preferred = candidates.find((el) => {
      const hint = (
        el.getAttribute("placeholder") ||
        el.getAttribute("aria-label") ||
        el.textContent ||
        ""
      ).toLowerCase();
      return /create|prompt|describe|want|generate/.test(hint);
    });
    return preferred || candidates[candidates.length - 1] || null;
  }

  function findSubmitButton(inputEl) {
    const direct = document.querySelector('button[aria-label="Start generation"]:not([disabled])');
    if (direct && direct.getAttribute("aria-disabled") !== "true") return direct;
    const inputRect = inputEl.getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll("button")).filter((btn) => {
      if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;
      const rect = btn.getBoundingClientRect();
      return (
        rect.width > 16 &&
        rect.height > 16 &&
        Math.abs(rect.top + rect.height / 2 - (inputRect.top + inputRect.height / 2)) < 90 &&
        rect.left >= inputRect.left
      );
    });
    return (
      buttons.find((btn) => {
        const label = (btn.getAttribute("aria-label") || btn.textContent || "").toLowerCase();
        return /create|generate|submit|send|arrow_forward/.test(label);
      }) || null
    );
  }

  async function submitViaDom(job) {
    const inputEl = findPromptInput();
    if (!inputEl) {
      throw Object.assign(new Error("Could not locate Flow prompt input box in DOM"), {
        code: "DOM_INPUT_NOT_FOUND",
      });
    }

    const hint=[inputEl.getAttribute("aria-label"),inputEl.getAttribute("placeholder"),inputEl.getAttribute("data-placeholder")].filter(Boolean).join(" ").toLowerCase();
    if(job.mode==="image"&&(hint.includes("describe your goal")||hint.includes("direct prompting"))){throw Object.assign(new Error("Flow input is in Agent Chat mode (defaults to paid video). Switch to / direct prompting or calibrate batchexecute RPC."),{code:"FLOW_AGENT_CHAT_GUARD"});}
    const beforeUrls = new Set(collectVisibleMediaUrls(job.mode));

    inputEl.focus();
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      const proto = inputEl.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(inputEl, job.prompt);
      else inputEl.value = job.prompt;
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
      inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(inputEl);
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.execCommand("insertText", false, job.prompt);
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
    }

    await new Promise((r) => setTimeout(r, 300));
    const submitBtn = findSubmitButton(inputEl);
    if (submitBtn) {
      // Reset any stale /video command chip so ProseMirror always starts in a clean, focus-ready state
    const remCmd = document.querySelector('button[aria-label="Remove command"]');
    if (remCmd && isVisible(remCmd)) {
      remCmd.click();
      await sleep(400);
    }
    if (hasAgentPill()) {
        throw Object.assign(new Error("Guard: composer reverted to Agent mode before click; aborting to avoid chat spend"), { code: "AGENT_MODE_GUARD" });
      }
      submitBtn.click();
    }
    for (const evtType of ["keydown", "keypress", "keyup"]) {
      inputEl.dispatchEvent(
        new KeyboardEvent(evtType, {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        })
      );
    }

    const deadline = Date.now() + 50_000;
    let newUrls = [];
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 900));
      const current = collectVisibleMediaUrls(job.mode);
      const diff = current.filter((u) => !beforeUrls.has(u));
      if (diff.length > 0) {
        await new Promise((r) => setTimeout(r, 1200));
        newUrls = collectVisibleMediaUrls(job.mode).filter((u) => !beforeUrls.has(u));
        break;
      }
    }

    if (!newUrls.length) {
      throw Object.assign(new Error("DOM submission timed out waiting for generated media"), {
        code: "DOM_GENERATION_TIMEOUT",
      });
    }

    const inlineBase64Media = [];
    const mediaUrls = [];
    for (const u of newUrls) {
      try {
        inlineBase64Media.push(await urlToInlineBase64(u));
      } catch {
        mediaUrls.push(u);
      }
    }

    return {
      remoteJobId: `dom_${Date.now()}`,
      remoteProjectId: detectProjectId() || undefined,
      mediaUrls,
      inlineBase64Media,
    };
  }


  function extractBatchPayload(rawText, rpcId) {
    const cleaned = String(rawText || "").replace(/^\)\]\}'\s*\n?/, "");
    for (const line of cleaned.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith("[")) continue;
      try {
        const arr = JSON.parse(t);
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
          if (Array.isArray(item) && item[0] === "wrb.fr" && item[1] === rpcId && typeof item[2] === "string") {
            return JSON.parse(item[2]);
          }
        }
      } catch {}
    }
    return null;
  }

  async function submitVideoViaSilentComposer(job) {
    // Unthrottled sleep for background tabs (Chrome throttles setTimeout to 60s in occluded tabs)
    const sleep = async (ms) => {
      if (ms > 2000) return new Promise((r) => setTimeout(r, ms));
      const end = performance.now() + ms;
      while (performance.now() < end) {
        await fetch("data:text/plain,").catch(() => {});
      }
    };
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 10 && r.height > 10;
    };
    const clickByText = async (regex) => {
      const nodes = Array.from(
        document.querySelectorAll('button, [role="option"], [role="menuitem"], [role="radio"], [role="tab"]')
      ).filter(isVisible);
      const match = nodes.find((el) => regex.test((el.textContent || "").replace(/\s+/g, " ").trim()));
      if (match) {
        match.click();
        await sleep(260);
        return true;
      }
      return false;
    };

    // Pick the Direct Prompting composer input (avoiding the Agent Chat side-panel input!)
    const allInputs = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 80 && r.height > 16;
    });
    const getHint = (el) =>
      [el.getAttribute("placeholder"), el.getAttribute("aria-label"), el.getAttribute("data-placeholder"), el.textContent]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
    // Prefer input that is NOT Agent Chat ("describe your goal")
    let inputEl =
      allInputs.find((el) => !/describe your goal|direct prompting/i.test(getHint(el))) ||
      allInputs[0] ||
      findPromptInput();

    // If Flow is currently in Agent mode ("Describe your goal" or "Direct prompting" button visible), switch to Direct Prompting!
    if (inputEl && /describe your goal|direct prompting/i.test(getHint(inputEl))) {
      // Check for a slash-mode or Direct prompting toggle button anywhere visible
      const directBtn = Array.from(document.querySelectorAll('button, [role="tab"], [role="menuitem"], a')).find((b) => {
        if (!isVisible(b)) return false;
        const t = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).trim();
        return /direct prompt/i.test(t) && t.length < 50;
      });
      if (directBtn) {
        directBtn.click();
        await sleep(400);
      } else {
        // Type "/" to open slash command menu -> select Video!
        inputEl.focus();
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(inputEl);
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.execCommand("delete", false, null);
        document.execCommand("insertText", false, "/");
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: "/", inputType: "insertText" }));
        await sleep(450);
        const pickedVideo = await clickByText(/^\s*(?:\/?video|create video|direct prompting)/i);
        if (!pickedVideo) {
          const slashOpts = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], button'))
            .filter(isVisible)
            .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
            .filter((t) => t.length > 0 && t.length < 50)
            .slice(-15);
          throw Object.assign(
            new Error(`In Agent mode; allInputs=${allInputs.length}, slashOpts=[${slashOpts.join(" | ")}]`),
            { code: "AGENT_MODE_ACTIVE" }
          );
        }
        await sleep(400);
      }
      // Re-acquire inputEl after switching to Direct Prompting
      const freshInputs = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 80 && r.height > 16;
      });
      inputEl = freshInputs.find((el) => !/describe your goal/i.test(getHint(el))) || freshInputs[0] || inputEl;
    }

    if (!inputEl) {
      throw Object.assign(new Error("Could not locate Flow prompt input box for video"), {
        code: "DOM_INPUT_NOT_FOUND",
      });
    }

    // 1. Ensure Direct Prompting mode (not Agent Chat) & configure Video + Aspect Ratio + Count silently
    const ir = inputEl.getBoundingClientRect();
    const findNearBtn = (re) => {
      const cands = Array.from(document.querySelectorAll("button")).filter((b) => {
        if (!isVisible(b)) return false;
        const r = b.getBoundingClientRect();
        if (Math.abs(r.top - ir.bottom) > 160 && Math.abs(r.bottom - ir.top) > 160) return false;
        const t = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).replace(/\s+/g, " ").trim();
        return re.test(t) && t.length < 120;
      });
      return cands[0] || null;
    };

    // Helper: click "Clear prompt" button if visible so editor is 100% empty
    const clearPromptIfPresent = async () => {
      const clr = document.querySelector('button[aria-label="Clear prompt"]');
      if (clr && isVisible(clr)) {
        clr.click();
        await sleep(220);
      }
    };

    // Detect Agent mode document-wide (whenever "Agent settings" pill is visible)
    const hasAgentPill = () =>
      Array.from(document.querySelectorAll("button")).some((b) => {
        if (!isVisible(b)) return false;
        const t = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).replace(/\s+/g, " ").trim();
        return /Agent settings|Deep thinking/i.test(t);
      });

    if (hasAgentPill()) {
      await clearPromptIfPresent();
      inputEl.focus();
      // Type "/" via real keyboard/beforeinput events (NOT paste!) to trigger ProseMirror slashCommand plugin
      const sel0 = window.getSelection();
      const rng0 = document.createRange();
      rng0.selectNodeContents(inputEl);
      sel0?.removeAllRanges();
      sel0?.addRange(rng0);
      document.execCommand("delete", false, null);
      inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "/", code: "Slash", keyCode: 191, which: 191, bubbles: true, cancelable: true }));
      inputEl.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, data: "/", inputType: "insertText" }));
      document.execCommand("insertText", false, "/");
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: "/", inputType: "insertText" }));
      inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: "/", code: "Slash", keyCode: 191, which: 191, bubbles: true, cancelable: true }));
      await sleep(500);
      // Click "Video" or "Direct prompting" inside the slash popover (exclude top "Videos" tab!)
      const slashNodes = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="listbox"] *, [role="menu"] *')).filter(isVisible);
      const videoOpt = slashNodes.find((el) => /\bvideo\b|direct prompt/i.test((el.textContent || "").trim()) && (el.textContent || "").trim().length < 60);
      if (videoOpt) {
        videoOpt.click();
        await sleep(450);
      } else {
        // Fallback: type "video" + Enter
        document.execCommand("insertText", false, "video");
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: "video", inputType: "insertText" }));
        await sleep(300);
        inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
        await sleep(450);
      }
      if (hasAgentPill()) {
        const menuDump = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="listbox"] button, [role="menu"] button'))
          .filter(isVisible)
          .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
          .filter((t) => t.length > 0 && t.length < 60)
          .slice(0, 15);
        throw Object.assign(
          new Error(`Could not exit Agent mode via slash command (input="${(inputEl.textContent || "").slice(0, 30)}", slashMenu=[${menuDump.join(" | ")}])`),
          { code: "AGENT_MODE_EXIT_FAILED" }
        );
      }
    }

    const pillBtn = findNearBtn(/Settings trigger|Nano Banana|Omni|Veo|9:16|16:9|Video/i);
    if (pillBtn) {
      const cnt = Math.min(4, Math.max(1, Number(job.count || 2)));
      const pillTxt = (pillBtn.textContent || "").replace(/\s+/g, " ").trim();
      const wantArRe = job.aspect_ratio === "9:16" ? /9[:_]16|Portrait/i : /16[:_]9|Landscape/i;
      const isPopoverOpen = () => Array.from(document.querySelectorAll("button")).some(
        (b) => isVisible(b) && /^\s*x4\s*$/i.test((b.textContent || "").trim())
      );
      const alreadyConfigured = /Omni|Veo/i.test(pillTxt) && wantArRe.test(pillTxt) && new RegExp("\\bx" + cnt + "\\b", "i").test(pillTxt);
      if (!alreadyConfigured || isPopoverOpen()) {
        if (!isPopoverOpen()) {
          pillBtn.click();
          await sleep(320);
        }
        await clickByText(/^\s*Video\s*$/i);
        await clickByText(job.aspect_ratio === "9:16" ? /9:16|Portrait/i : /16:9|Landscape/i);
        await clickByText(new RegExp("^\\s*x" + cnt + "\\s*$", "i"));
        if (isPopoverOpen()) {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
          await sleep(120);
          if (isPopoverOpen()) {
            pillBtn.click();
            await sleep(250);
          }
        }
      }
    }

    // 2. Fill prompt silently without stealing OS focus (paste event works in background tabs for Slate/ProseMirror)
    inputEl.focus();
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      const proto = inputEl.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(inputEl, job.prompt);
      else inputEl.value = job.prompt;
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
      inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      // Place caret inside inner <p> WITHOUT wiping the /video command chip
      const targetNode = inputEl.querySelector("p") || inputEl;
      inputEl.click();
      inputEl.focus();
      await sleep(80);
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(targetNode);
      if ((targetNode.textContent || "").trim().length > 0) {
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.execCommand("delete", false, null);
        await sleep(60);
      } else {
        range.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(range);
        // Prime empty ProseMirror state so paste enables Start generation reliably
        document.execCommand("insertText", false, "x");
        await sleep(50);
        const rPrime = document.createRange();
        rPrime.selectNodeContents(targetNode);
        sel?.removeAllRanges();
        sel?.addRange(rPrime);
        document.execCommand("delete", false, null);
        await sleep(60);
      }
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", job.prompt);
        inputEl.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
      } catch {}
      await sleep(250);
      const getStartBtn = () => document.querySelector('button[aria-label="Start generation"]');
      let btnCheck = getStartBtn();
      if (!(inputEl.textContent || "").includes(job.prompt.slice(0, 20))) {
        inputEl.click();
        inputEl.focus();
        await sleep(80);
        document.execCommand("insertText", false, job.prompt);
        inputEl.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, data: job.prompt, inputType: "insertText" }));
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
        await sleep(250);
      }
      // If Start generation is still disabled, nudge ProseMirror with a space + delete or clean re-insert
      btnCheck = getStartBtn();
      if (btnCheck && btnCheck.disabled) {
        inputEl.click();
        inputEl.focus();
        await sleep(80);
        const pNode = inputEl.querySelector("p") || inputEl;
        const s2 = window.getSelection();
        const r2 = document.createRange();
        r2.selectNodeContents(pNode);
        r2.collapse(false);
        s2?.removeAllRanges();
        s2?.addRange(r2);
        inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", keyCode: 32, which: 32, bubbles: true, cancelable: true }));
        document.execCommand("insertText", false, " ");
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: " ", inputType: "insertText" }));
        inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space", keyCode: 32, which: 32, bubbles: true, cancelable: true }));
        await sleep(300);
      }
      // If STILL disabled, clear via Clear prompt button and re-paste cleanly
      btnCheck = getStartBtn();
      if (btnCheck && btnCheck.disabled) {
        await clearPromptIfPresent();
        inputEl.click();
        inputEl.focus();
        await sleep(120);
        const dt2 = new DataTransfer();
        dt2.setData("text/plain", job.prompt);
        inputEl.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt2 }));
        await sleep(300);
      }
      // Wait up to 1.8s for React/ProseMirror to enable Start generation
      for (let w = 0; w < 12; w++) {
        btnCheck = getStartBtn();
        if (btnCheck && !btnCheck.disabled) break;
        await sleep(150);
      }
    }
    await sleep(200);

    // 3. Temporarily wrap fetch & XHR to capture YhhmEf response UUIDs
    const prevFetch = window.fetch;
    const prevXhrOpen = XMLHttpRequest.prototype.open;
    const prevXhrSend = XMLHttpRequest.prototype.send;
    let resolveCapture;
    let captured = false;
    const capturePromise = new Promise((r) => {
      resolveCapture = r;
    });
    const seenRpcs = [];
    const capturedTexts = [];
    const targetCnt = Math.min(4, Math.max(1, Number(job.count || 2)));
    let settleDone = false;
    const promptProbe = String(job.prompt || "").slice(0, 28).toLowerCase();
    const isVideoSubmit = (u, b) =>
      /YhhmEf|MZZa6b|eb1hJf|nprQif/i.test(String(u || "") + " " + String(b || ""));
    const extractIdsFromIfxMud = (txt) => {
      try {
        const inner = extractBatchPayload(txt, "iFxMud");
        const entries = Array.isArray(inner?.[0]) ? inner[0] : [];
        const matched = [];
        for (const e of entries) {
          const jid = typeof e?.[0] === "string" ? e[0] : "";
          const eStr = JSON.stringify(e || "").toLowerCase();
          if (/^[0-9a-f]{8}-/i.test(jid) && promptProbe && eStr.includes(promptProbe)) {
            if (!matched.includes(jid)) matched.push(jid);
          }
        }
        return matched;
      } catch {
        return [];
      }
    };
    const pushCaptured = (status, txt) => {
      if (settleDone) return;
      capturedTexts.push(txt);
      if (capturedTexts.length >= targetCnt) {
        settleDone = true;
        captured = true;
        resolveCapture({ status, text: capturedTexts.join("\n") });
      } else if (capturedTexts.length === 1) {
        // Wait briefly for remaining parallel as29s calls to resolve
        sleep(1800).then(() => {
          if (!settleDone) {
            settleDone = true;
            captured = true;
            resolveCapture({ status, text: capturedTexts.join("\n") });
          }
        });
      }
    };

    window.fetch = async function (input, init) {
      const url = typeof input === "string" ? input : input?.url || "";
      const method = (init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
      if (url.includes("batchexecute")) {
        seenRpcs.push("F:" + (url.match(/rpcids=([^&]+)/)?.[1] || "batch"));
      } else if (method === "POST" && !url.includes("play.google.com")) {
        seenRpcs.push("P:" + url.replace(/^https?:\/\//, "").slice(0, 65));
      }
      const resp = await prevFetch.apply(this, arguments);
      if (!settleDone && isVideoSubmit(url, init?.body)) {
        try {
          const txt = await resp.clone().text();
          pushCaptured(resp.status, txt);
        } catch {}
      } else if (!settleDone && /rpcids=WuwhI/i.test(url)) {
        try {
          const txt = await resp.clone().text();
          const projId = (detectProjectId() || "").toLowerCase();
          const uuids = (txt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [])
            .filter((u) => u.toLowerCase() !== projId);
          if (uuids.length > 0) {
            pushCaptured(resp.status, txt);
          }
        } catch {}
      } else if (!settleDone && /rpcids=(?:iFxMud|vrrFtb|bOKtO)/i.test(url)) {
        try {
          const txt = await resp.clone().text();
          if (url.includes("iFxMud")) {
            const matched = extractIdsFromIfxMud(txt);
            if (matched.length > 0) {
              settleDone = true;
              captured = true;
              resolveCapture({ status: resp.status, text: matched.join(" ") });
            }
          } else if (promptProbe && txt.toLowerCase().includes(promptProbe)) {
            // Find UUID immediately preceding our prompt string inside vrrFtb/bOKtO
            const low = txt.toLowerCase();
            const matched = [];
            let pos = 0;
            while ((pos = low.indexOf(promptProbe, pos)) !== -1) {
              const ctx = txt.slice(Math.max(0, pos - 240), pos);
              const uuids = ctx.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
              const jid = uuids.find((u) => u.toLowerCase() !== detectProjectId().toLowerCase());
              if (jid && !matched.includes(jid)) matched.push(jid);
              pos += promptProbe.length;
            }
            if (matched.length > 0) {
              settleDone = true;
              captured = true;
              resolveCapture({ status: resp.status, text: matched.join(" ") });
            }
          }
        } catch {}
      }
      return resp;
    };
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__fbvUrl = String(url || "");
      if (this.__fbvUrl.includes("batchexecute")) seenRpcs.push("X:" + (this.__fbvUrl.match(/rpcids=([^&]+)/)?.[1] || "batch"));
      return prevXhrOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (!settleDone && isVideoSubmit(this.__fbvUrl, body)) {
        this.addEventListener("loadend", () => {
          pushCaptured(this.status, String(this.responseText || ""));
        });
      }
      return prevXhrSend.call(this, body);
    };

    let captureRes = null;
    try {
      const findVideoSubmitBtn = () => {
        const allBtns = Array.from(document.querySelectorAll("button")).filter((b) => {
          if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
          const r = b.getBoundingClientRect();
          return r.width >= 16 && r.height >= 16;
        });
        const arrow = allBtns.find((b) => /arrow_forward|start generation/i.test((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")));
        if (arrow) return arrow;
        const direct = findSubmitButton(inputEl);
        if (direct) return direct;
        return null;
      };
      let submitBtn = findVideoSubmitBtn();
      if (!submitBtn) {
        // Nudge ProseMirror dirty state by clicking inner <p>, collapsing caret to end, and pasting a space
        const pNode = inputEl.querySelector("p") || inputEl;
        pNode.click();
        inputEl.focus();
        await sleep(100);
        const s2 = window.getSelection();
        const r2 = document.createRange();
        r2.selectNodeContents(pNode);
        r2.collapse(false);
        s2?.removeAllRanges();
        s2?.addRange(r2);
        try {
          const dt2 = new DataTransfer();
          dt2.setData("text/plain", " ");
          inputEl.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt2 }));
        } catch {}
        document.execCommand("insertText", false, " ");
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: " ", inputType: "insertText" }));
        await sleep(350);
        submitBtn = findVideoSubmitBtn();
      }
      if (!submitBtn) {
        const dbgBtns = Array.from(document.querySelectorAll("button"))
          .filter((b) => b.getBoundingClientRect().width > 10)
          .map((b) => `${(b.getAttribute("aria-label") || b.textContent || "").trim().slice(0, 28)}[dis=${b.disabled}/${b.getAttribute("aria-disabled")}]`)
          .slice(-12)
          .join(" | ");
        throw Object.assign(
          new Error(`Could not locate Flow submit button for video (input="${(inputEl.textContent || inputEl.value || "").slice(0, 40)}", btns=${dbgBtns})`),
          { code: "DOM_SUBMIT_NOT_FOUND" }
        );
      }
      const clickedLabel = ((submitBtn.getAttribute("aria-label") || "") + " " + (submitBtn.textContent || "")).trim().slice(0, 40);
      submitBtn.click();
      captureRes = await Promise.race([capturePromise, sleep(30000).then(() => null)]);
      if (!captureRes || !captureRes.text) {
        throw Object.assign(
          new Error(`Video composer submit timed out waiting for YhhmEf (clicked="${clickedLabel}", pill="${(pillBtn?.textContent || "").trim().slice(0, 40)}", seenRpcs=[${seenRpcs.join(",")}])`),
          { code: "VIDEO_SUBMIT_TIMEOUT" }
        );
      }
    } finally {
      window.fetch = prevFetch;
      XMLHttpRequest.prototype.open = prevXhrOpen;
      XMLHttpRequest.prototype.send = prevXhrSend;
    }

    if (!captureRes || !captureRes.text) {
      throw Object.assign(new Error("Video composer submit timed out waiting for YhhmEf"), {
        code: "VIDEO_SUBMIT_TIMEOUT",
      });
    }

    const projectId = detectProjectId();
    const allUuids = Array.from(
      new Set(captureRes.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [])
    );
    const jobIds = allUuids.filter((u) => u.toLowerCase() !== projectId.toLowerCase());
    if (!jobIds.length) {
      throw Object.assign(new Error(`Flow video submit failed: ${captureRes.text.slice(0, 300)}`), {
        code: "VIDEO_SUBMIT_FAILED",
      });
    }

    return {
      remoteJobId: jobIds.slice(0, 4).join(","),
      remoteProjectId: projectId || undefined,
      mediaUrls: [],
      inlineBase64Media: [],
      rawTextSnippet: captureRes.text.slice(0, 400),
    };
  }

  window.__FLOWBRIDGE_DRIVER__ = {
    async handle(method, params) {
      if (method === "get_tab_info") {
        return {
          url: location.href,
          loggedIn: detectLoggedIn(),
          projectId: detectProjectId() || undefined,
          hasRecaptcha: Boolean(window.grecaptcha?.enterprise || window.grecaptcha),
          creditsHint: detectCreditsHint(),
          captureEnabled,
        };
      }

      if (method === "set_capture_mode") {
        return setCaptureMode(params?.enabled);
      }

      if (method === "dom_fill_prompt") {
        const { job } = params;
        const inputEl = findPromptInput();
        if (!inputEl) {
          throw Object.assign(new Error("Could not locate Flow prompt input box in DOM"), {
            code: "DOM_INPUT_NOT_FOUND",
          });
        }
        const hint = [inputEl.getAttribute("aria-label"), inputEl.getAttribute("placeholder"), inputEl.getAttribute("data-placeholder")].filter(Boolean).join(" ").toLowerCase();
        if (job.mode === "image" && (location.pathname.includes("/chat/") || hint.includes("describe your goal") || hint.includes("direct prompting"))) {
          throw Object.assign(new Error("Flow tab is in Agent Chat mode (defaults to paid video). Open a /project/ tab and switch to /image (0 credits)."), { code: "FLOW_AGENT_CHAT_GUARD" });
        }
        const beforeUrls = collectVisibleMediaUrls(job.mode);
        inputEl.focus();
        if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
          const proto = inputEl.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(inputEl, job.prompt);
          else inputEl.value = job.prompt;
          inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
          inputEl.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(inputEl);
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.execCommand("insertText", false, job.prompt);
          inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: job.prompt, inputType: "insertText" }));
        }
        const submitBtn = findSubmitButton(inputEl);
        const sr = submitBtn ? submitBtn.getBoundingClientRect() : null;
        const submitPoint = sr && sr.width > 0 ? { x: sr.x + sr.width / 2, y: sr.y + sr.height / 2 } : null;
        return { beforeUrls, submitPoint };
      }

      if (method === "dom_click_submit") {
        const inputEl = findPromptInput();
        const btn = inputEl ? findSubmitButton(inputEl) : document.querySelector('button[aria-label="Start generation"]:not([disabled])');
        if (!btn) {
          throw Object.assign(new Error("Could not locate Flow Start generation submit button"), { code: "DOM_SUBMIT_NOT_FOUND" });
        }
        btn.click();
        return { clicked: true };
      }

      if (method === "dom_wait_for_media") {
        const { job, beforeUrls: beforeArr } = params;
        const beforeUrls = new Set(beforeArr || []);
        const targetCount = Math.max(1, Number(job.count || 1));
        const newUrls = await new Promise((resolve, reject) => {
          let done = false;
          let firstSeenAt = 0;
          let settleTimer = null;
          const finish = (urls) => {
            if (done) return;
            done = true;
            clearInterval(pollTimer);
            clearTimeout(hardTimer);
            if (settleTimer) clearTimeout(settleTimer);
            observer.disconnect();
            document.removeEventListener("load", check, true);
            resolve(urls);
          };
          const check = () => {
            if (done) return;
            const diff = collectVisibleMediaUrls(job.mode).filter((u) => !beforeUrls.has(u));
            if (diff.length >= targetCount) {
              finish(diff);
              return;
            }
            if (diff.length > 0 && !firstSeenAt) {
              firstSeenAt = Date.now();
              settleTimer = setTimeout(() => {
                const finalDiff = collectVisibleMediaUrls(job.mode).filter((u) => !beforeUrls.has(u));
                finish(finalDiff.length ? finalDiff : diff);
              }, 12_000);
            }
          };
          const observer = new MutationObserver(check);
          observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset"] });
          document.addEventListener("load", check, true);
          const pollTimer = setInterval(check, 1000);
          const hardTimer = setTimeout(() => {
            if (done) return;
            const diff = collectVisibleMediaUrls(job.mode).filter((u) => !beforeUrls.has(u));
            if (diff.length > 0) { finish(diff); return; }
            done = true;
            clearInterval(pollTimer);
            if (settleTimer) clearTimeout(settleTimer);
            observer.disconnect();
            document.removeEventListener("load", check, true);
            reject(Object.assign(new Error("DOM submission timed out waiting for generated media"), { code: "DOM_GENERATION_TIMEOUT" }));
          }, 155_000);
          check();
        });
        return {
          remoteJobId: `dom_${Date.now()}`,
          remoteProjectId: detectProjectId() || undefined,
          mediaUrls: newUrls,
          inlineBase64Media: [],
        };
      }

      if (method === "submit_generation") {
        if (params?.job?.mode === "video") return await submitVideoViaSilentComposer(params.job);
        const { job, adapter, referenceBlobs } = params;
        const ep = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
        if (adapter.driverMode === "dom" || !ep) {
          return await submitViaDom(job);
        }

        const projectId = detectProjectId();
        const recaptchaAction = ep.recaptchaAction || (job.mode === "video" ? "VIDEO_GENERATION" : adapter.recaptchaAction || "IMAGE_GENERATION");
        const recaptchaToken = await tryGetRecaptchaToken(adapter.recaptchaSiteKey, recaptchaAction);
        const vars = {
          prompt: job.prompt,
          aspect_ratio: job.aspect_ratio,
          model: job.mode === "video" ? (job.model === "veo-3.1-lite" ? "veo_3_1_t2v_lite" : `macaron_cookie_t2v_${Math.min(15, Math.max(3, Number(job.duration_sec || 8)))}s`) : "BELUGA_THINKING_MED",
          aspect_code: job.mode === "video" ? (job.aspect_ratio === "9:16" ? 1 : 2) : (job.aspect_ratio === "9:16" ? 3 : job.aspect_ratio === "1:1" ? 2 : 1),
          project_id: projectId,
          recaptcha_token: recaptchaToken,
          count: job.count || 1,
          duration_sec: job.duration_sec || 8,
          upscale_4k: Boolean(job.upscale_4k),
          seed: typeof job.seed === "number" ? job.seed : Math.floor(Math.random() * 2147483647),
          uuid1: crypto.randomUUID().toUpperCase(),
          uuid2: crypto.randomUUID().toUpperCase(),
          uuid3: crypto.randomUUID().toUpperCase(),
          reference_image_base64: referenceBlobs?.[0]?.base64 || "",
          reference_image_mime: referenceBlobs?.[0]?.mimeType || "image/png",
          start_frame_base64: referenceBlobs?.[0]?.base64 || "",
          end_frame_base64: referenceBlobs?.[1]?.base64 || "",
        };

        const url = refreshBatchexecuteUrl(deepReplace(ep.url, vars));
        const headers = deepReplace(ep.headers || { "content-type": "application/json" }, vars);
        const bodyObj = ep.bodyTemplate !== undefined ? deepReplace(ep.bodyTemplate, vars) : undefined;
        if (bodyObj && typeof bodyObj === "object" && "at" in bodyObj && window.WIZ_global_data?.SNlM0e) {
          bodyObj.at = [window.WIZ_global_data.SNlM0e];
        }

        let resp = await fetch(url, {
          method: ep.method || "POST",
          credentials: "include",
          headers,
          body: encodeRequestBody(bodyObj, headers),
        });

        let text = await resp.text();
        if (resp.status === 400 && bodyObj && typeof bodyObj === "object" && "at" in bodyObj) {
          const xsrfMatch = text.match(/\["xsrf","([^"]+)"/);
          if (xsrfMatch) {
            bodyObj.at = [xsrfMatch[1]];
            resp = await fetch(url, {
              method: ep.method || "POST",
              credentials: "include",
              headers,
              body: encodeRequestBody(bodyObj, headers),
            });
            text = await resp.text();
          }
        }
        const data = parseFlowResponse(text);

        if (!resp.ok) {
          throw Object.assign(new Error(`Flow API HTTP ${resp.status}: ${text.slice(0, 300)}`), {
            code: `HTTP_${resp.status}`,
          });
        }

        const remoteJobId = ep.responseJobIdPath
          ? getByPath(data, ep.responseJobIdPath)
          : data?.operations?.[0]?.operation?.name ||
            data?.operationName ||
            data?.name ||
            (text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] || undefined);

        const configuredUrls = ep.responseMediaUrlsPath ? getByPath(data, ep.responseMediaUrlsPath) : undefined;
        const mediaUrls = Array.isArray(configuredUrls)
          ? configuredUrls
          : typeof configuredUrls === "string"
            ? [configuredUrls]
            : Array.from(new Set([...extractMediaUrlsDeep(data), ...extractMediaUrlsFromText(text)]));

        const inlineBase64Media = extractInlineBase64Deep(data);

        if (
          adapter.driverMode !== "api" &&
          !inlineBase64Media.length &&
          !mediaUrls.length &&
          !remoteJobId &&
          (text.includes("PUBLIC_ERROR_UNUSUAL_ACTIVITY") || /\["wrb\.fr","[^"]+",null,null,null,\[\d+/.test(text))
        ) {
          return await submitViaDom(job);
        }

        return {
          remoteJobId: remoteJobId ? String(remoteJobId) : undefined,
          remoteProjectId: projectId || undefined,
          mediaUrls,
          inlineBase64Media,
          rawTextSnippet: text.slice(0, 600),
        };
      }

      if (method === "poll_generation") {
        const { job, adapter } = params;
        let ep = adapter.endpoints.poll;
        const vars = {
          remote_job_id: job.remote_job_id || "",
          project_id: job.remote_project_id || detectProjectId(),
        };
        const url = refreshBatchexecuteUrl(deepReplace(ep.url, vars));
        const headers = deepReplace(ep.headers || { "content-type": "application/json" }, vars);
        const bodyObj = ep.bodyTemplate !== undefined ? deepReplace(ep.bodyTemplate, vars) : undefined;
        if (bodyObj && typeof bodyObj === "object" && "at" in bodyObj && window.WIZ_global_data?.SNlM0e) {
          bodyObj.at = [window.WIZ_global_data.SNlM0e];
        }
        if (job.mode === "video" && bodyObj && typeof bodyObj === "object" && "f.req" in bodyObj) {
          const jobIds = String(vars.remote_job_id || "").split(",").map((x) => x.trim()).filter(Boolean);
          if (jobIds.length > 0) {
            bodyObj["f.req"] = [JSON.stringify([[["iFxMud", JSON.stringify([jobIds, null, null, [1]]), null, "generic"]]])];
          }
        }

        let resp = await fetch(url, {
          method: ep.method || "POST",
          credentials: "include",
          headers,
          body: encodeRequestBody(bodyObj, headers),
        });

        let text = await resp.text();
        if (resp.status === 400 && bodyObj && typeof bodyObj === "object" && "at" in bodyObj) {
          const xsrfMatch = text.match(/\["xsrf","([^"]+)"/);
          if (xsrfMatch) {
            bodyObj.at = [xsrfMatch[1]];
            resp = await fetch(url, {
              method: ep.method || "POST",
              credentials: "include",
              headers,
              body: encodeRequestBody(bodyObj, headers),
            });
            text = await resp.text();
          }
        }
        const data = parseFlowResponse(text);
        const rawStatus = String(
          (ep.responseStatusPath ? getByPath(data, ep.responseStatusPath) : data?.status || data?.operations?.[0]?.status) ||
            ""
        ).toUpperCase();

        if (job.mode === "video") {
          const jobIds = String(vars.remote_job_id || "").split(",").map((x) => x.trim()).filter(Boolean);
          const inner = extractBatchPayload(text, "iFxMud");
          const entries = Array.isArray(inner?.[0]) ? inner[0] : [];
          const mediaIds = [];
          let failedCount = 0;
          for (const entry of entries) {
            const eStr = JSON.stringify(entry || "");
            const mid = typeof entry?.[2] === "string" && /^[0-9a-f]{8}-/i.test(entry[2]) ? entry[2] : "";
            if (mid && eStr.includes(",[3],") && !mediaIds.includes(mid)) mediaIds.push(mid);
            else if (/Media generation failed|PUBLIC_ERROR_/i.test(eStr)) failedCount++;
          }
          if (entries.length > 0 && mediaIds.length + failedCount >= Math.max(1, jobIds.length)) {
            if (mediaIds.length === 0) {
              return { state: "failed", errorMessage: text.slice(0, 300) };
            }
            const bUrl = refreshBatchexecuteUrl(ep.url.replace("rpcids=iFxMud", "rpcids=bOKtO"));
            const bBody = {
              at: [window.WIZ_global_data?.SNlM0e || (bodyObj?.at?.[0] || "")],
              "f.req": [JSON.stringify([[["bOKtO", JSON.stringify([null, mediaIds, [1]]), null, "generic"]]])],
            };
            const bResp = await fetch(bUrl, {
              method: "POST",
              credentials: "include",
              headers,
              body: encodeRequestBody(bBody, headers),
            });
            const bText = await bResp.text();
            const bUrls = extractMediaUrlsFromText(bText).map((u) =>
              u.includes("lh3.googleusercontent.com/asb/") && !/=(?:[sw]\d+|d|dv|mm,[\d,]+)$/i.test(u) ? u + "=mm,22,18,15" : u
            );
            if (bUrls.length > 0) {
              return { state: "done", progress: 100, mediaUrls: bUrls };
            }
          }
          return {
            state: "running",
            progress: Math.min(90, 25 + Math.round((mediaIds.length / Math.max(1, jobIds.length)) * 60)),
          };
        }
        if (/Media generation failed|PUBLIC_ERROR_/i.test(text)) {
          return { state: "failed", errorMessage: text.slice(0, 300) };
        }
        let mediaUrls = Array.from(new Set([...extractMediaUrlsDeep(data), ...extractMediaUrlsFromText(text)]));
        if (job.mode === "video" && mediaUrls.length === 0) {
          const uuids = Array.from(new Set(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []));
          const mediaId = uuids.find(u => u.toLowerCase() !== String(vars.remote_job_id || "").toLowerCase() && u.toLowerCase() !== String(vars.project_id || "").toLowerCase());
          if (mediaId && text.includes(",[3],")) {
            const bUrl = refreshBatchexecuteUrl(ep.url.replace("rpcids=iFxMud", "rpcids=bOKtO"));
            const bBody = { at: [window.WIZ_global_data?.SNlM0e || (bodyObj?.at?.[0] || "")], "f.req": [JSON.stringify([[["bOKtO", JSON.stringify([null, [mediaId], [1]]), null, "generic"]]])] };
            const bResp = await fetch(bUrl, { method: "POST", credentials: "include", headers, body: encodeRequestBody(bBody, headers) });
            const bText = await bResp.text();
            const bUrls = extractMediaUrlsFromText(bText).map(u => u.includes("lh3.googleusercontent.com/asb/") && !/=(?:[sw]\d+|d|dv|mm,[\d,]+)$/i.test(u) ? u + "=mm,22,18,15" : u);
            if (bUrls.length > 0) mediaUrls = bUrls;
          }
        }
        if (mediaUrls.length > 0 || (ep.doneStatusValues || []).includes(rawStatus)) {
          return { state: "done", progress: 100, mediaUrls };
        }
        if ((ep.failedStatusValues || []).includes(rawStatus)) {
          return { state: "failed", errorMessage: JSON.stringify(data).slice(0, 300) };
        }
        return { state: "running" };
      }

      if (method === "reconcile_history") {
        const { job, adapter } = params;
        const ep = adapter.endpoints.history;
        const vars = { project_id: job.remote_project_id || detectProjectId() };
        const resp = await fetch(deepReplace(ep.url, vars), {
          method: ep.method || "GET",
          credentials: "include",
          headers: deepReplace(ep.headers || {}, vars),
        });
        const data = await resp.json();
        const raw = JSON.stringify(data);
        if (raw.includes(job.prompt.slice(0, 30))) {
          return { mediaUrls: extractMediaUrlsDeep(data) };
        }
        return {};
      }

      if (method === "fetch_media_blob") {
        const resp = await fetch(params.url, { credentials: "include" });
        if (!resp.ok) throw new Error(`Media fetch HTTP ${resp.status}`);
        const blob = await resp.blob();
        const mimeType = blob.type || resp.headers.get("content-type") || "application/octet-stream";
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const res = String(reader.result || "");
            resolve(res.includes(",") ? res.split(",")[1] : res);
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        return { base64, mimeType };
      }

      throw new Error(`Unsupported driver method: ${method}`);
    },
  };
})();
