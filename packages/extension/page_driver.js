(function () {
  if (window.__FLOWBRIDGE_DRIVER_VER__ === "0.2.62") return;
  window.__FLOWBRIDGE_DRIVER_VER__ = "0.2.62";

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


  function base64ToFile(blob) {
    const bin = atob(String(blob.base64 || ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], blob.name || "reference.png", {
      type: blob.mimeType || "image/png",
      lastModified: Date.now(),
    });
  }

  function isElementTrulyVisible(el) {
    if (!el || el.closest?.('[aria-hidden="true"], [hidden]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 10 || r.height <= 10) return false;
    if (r.bottom <= 0 || r.right <= 0) return false;
    if (r.top >= (window.innerHeight || 2000) || r.left >= (window.innerWidth || 3000)) return false;
    const cs = window.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity || "1") <= 0.05) return false;
    return true;
  }

  function countComposerMediaChips() {
    return document.querySelectorAll(
      'img[src^="blob:"], .ProseMirror img, [data-tile-id], button[aria-label*="Remove image" i], button[aria-label*="Remove reference" i], button[aria-label*="Remove ingredient" i], button[aria-label*="Remove frame" i], button[aria-label*="Remove media" i]'
    ).length;
  }

  function isIngredientsDrawerOpen() {
    const searchInp = document.querySelector('input[aria-label="Search assets"]');
    if (searchInp && isElementTrulyVisible(searchInp)) return true;
    const ingBtn = document.querySelector('button[aria-label*="ingredients" i]');
    return Boolean(ingBtn && isElementTrulyVisible(ingBtn) && /close/i.test(ingBtn.textContent || ""));
  }

  async function closeOpenOverlaysAndDrawer(sleep) {
    if (isIngredientsDrawerOpen()) {
      const ingBtn = document.querySelector('button[aria-label*="ingredients" i]');
      if (ingBtn && isElementTrulyVisible(ingBtn)) {
        ingBtn.click();
        await sleep(280);
      }
    }
    const backdrops = Array.from(document.querySelectorAll(".cdk-overlay-backdrop")).filter(isElementTrulyVisible);
    for (const bd of backdrops) {
      bd.click();
      await sleep(180);
    }
  }

  async function openIngredientsDrawer(sleep) {
    const ingBtn = document.querySelector('button[aria-label*="ingredients" i]');
    if (!ingBtn || !isElementTrulyVisible(ingBtn)) return null;
    if (!isIngredientsDrawerOpen()) {
      ingBtn.click();
      for (let w = 0; w < 8; w++) {
        await sleep(180);
        if (isIngredientsDrawerOpen()) break;
      }
      await sleep(450);
    }
    return ingBtn;
  }

  async function attachReferenceFilesToComposer(referenceBlobs, consistencyPlan, inputEl, sleep, clickByText) {
    const blobs = Array.isArray(referenceBlobs) ? referenceBlobs : [];
    if (!blobs.length) return { attached: 0, method: "none", clickedAddToPrompt: false, chipsDelta: 0 };

    await closeOpenOverlaysAndDrawer(sleep);

    if (consistencyPlan?.mode === "i2v") {
      await clickByText(/^\s*(?:Frames|Start\s*&\s*End|First\s*Frame|Frames\s*to\s*video)\s*$/i);
      await sleep(240);
    } else if (consistencyPlan?.mode === "r2v") {
      await clickByText(/^\s*(?:Ingredients|Ingredients\s*to\s*video|References)\s*$/i);
      await sleep(240);
    }

    const ordered = [
      ...blobs.filter((b) => b.role === "start_frame"),
      ...blobs.filter((b) => b.role === "end_frame"),
      ...blobs.filter((b) => b.role === "character_image"),
      ...blobs.filter((b) => b.role === "reference_image"),
      ...blobs.filter((b) => !b.role),
    ];

    const files = ordered.map(base64ToFile);
    const beforeChips = countComposerMediaChips();

    const findDomFileInputs = () =>
      Array.from(document.querySelectorAll('input[type="file"]')).filter((inp) => {
        const accept = String(inp.getAttribute("accept") || "").toLowerCase();
        return !accept || accept.includes("image") || accept.includes("*/*") || accept.includes(".png");
      });

    const findDrawerTileByFilename = (fname) => {
      const lower = String(fname || "").toLowerCase();
      return Array.from(document.querySelectorAll("button")).find((b) => {
        if (!isElementTrulyVisible(b)) return false;
        const t = (b.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
        return t.startsWith(lower) || t.includes(lower);
      });
    };

    const findEnabledAddToPrompt = () =>
      Array.from(document.querySelectorAll("button")).find(
        (b) =>
          isElementTrulyVisible(b) &&
          !b.disabled &&
          b.getAttribute("aria-disabled") !== "true" &&
          /add\s*to\s*prompt/i.test(((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).replace(/\s+/g, " ").trim())
      );

    const interceptedInputs = [];
    const origInputClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      if (String(this.type || "").toLowerCase() === "file") {
        if (!interceptedInputs.includes(this)) interceptedInputs.push(this);
        return;
      }
      return origInputClick.apply(this, arguments);
    };

    let attached = 0;
    let method = "none";
    let clickedAddToPrompt = false;
    try {
      // For /animate (i2v), check if composer already exposes direct start/end frame upload buttons before opening drawer
      let directFrameInputs = consistencyPlan?.mode === "i2v" ? findDomFileInputs() : [];
      if (consistencyPlan?.mode === "i2v" && !directFrameInputs.length) {
        const frameBtn = Array.from(document.querySelectorAll("button")).find((b) => {
          if (!isElementTrulyVisible(b)) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).replace(/\s+/g, " ").trim();
          return /start\s*frame|first\s*frame|add\s*frame/i.test(t) && t.length < 60;
        });
        if (frameBtn) {
          frameBtn.click();
          await sleep(350);
          directFrameInputs = [...interceptedInputs, ...findDomFileInputs()];
        }
      }

      if (directFrameInputs.length > 0) {
        for (let idx = 0; idx < files.length; idx++) {
          const inp = directFrameInputs[Math.min(idx, directFrameInputs.length - 1)];
          const dt = new DataTransfer();
          dt.items.add(files[idx]);
          inp.files = dt.files;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          inp.dispatchEvent(new Event("change", { bubbles: true }));
          attached++;
          await sleep(500);
        }
        method = "direct_frame_input";
      } else {
        await openIngredientsDrawer(sleep);
        for (const f of files) {
          let tile = findDrawerTileByFilename(f.name);
          if (tile) {
            tile.click();
            await sleep(320);
            const addBtn = findEnabledAddToPrompt();
            if (addBtn) {
              addBtn.click();
              clickedAddToPrompt = true;
              attached++;
              method = "reused_project_tile";
              await sleep(480);
              if (attached < files.length) await openIngredientsDrawer(sleep);
              continue;
            }
          }

          interceptedInputs.length = 0;
          let fileInputs = findDomFileInputs();
          if (!fileInputs.length) {
            const uploadTrigger = Array.from(
              document.querySelectorAll('button, [role="menuitem"], [role="option"], mat-list-item, label')
            ).filter(isElementTrulyVisible).find((el) => {
              const t = ((el.getAttribute("aria-label") || "") + " " + (el.textContent || "")).replace(/\s+/g, " ").trim();
              return /upload\s*media|upload\s*image|from\s*computer|choose\s*file/i.test(t) && t.length < 80;
            });
            if (uploadTrigger) {
              uploadTrigger.click();
              await sleep(380);
              fileInputs = [...interceptedInputs, ...findDomFileInputs()];
            }
          }

          if (fileInputs.length > 0) {
            const targetInput = fileInputs[0];
            const singleDt = new DataTransfer();
            singleDt.items.add(f);
            targetInput.files = singleDt.files;
            targetInput.dispatchEvent(new Event("input", { bubbles: true }));
            targetInput.dispatchEvent(new Event("change", { bubbles: true }));
            method = interceptedInputs.length > 0 ? "intercepted_upload_media" : "dom_file_input";

            for (let w = 0; w < 30; w++) {
              await sleep(380);
              if (countComposerMediaChips() > beforeChips + attached) {
                attached++;
                break;
              }
              let addBtn = findEnabledAddToPrompt();
              if (!addBtn) {
                const newTile = findDrawerTileByFilename(f.name);
                if (newTile) {
                  newTile.click();
                  await sleep(280);
                  addBtn = findEnabledAddToPrompt();
                }
              }
              if (addBtn) {
                addBtn.click();
                clickedAddToPrompt = true;
                attached++;
                await sleep(480);
                break;
              }
            }
            if (attached < files.length) await openIngredientsDrawer(sleep);
          } else if (inputEl) {
            await closeOpenOverlaysAndDrawer(sleep);
            const dt = new DataTransfer();
            dt.items.add(f);
            inputEl.focus();
            inputEl.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
            await sleep(400);
            attached++;
            method = "paste_drop";
          }
        }
      }
    } finally {
      HTMLInputElement.prototype.click = origInputClick;
    }

    await closeOpenOverlaysAndDrawer(sleep);
    return { attached, method, clickedAddToPrompt, chipsDelta: countComposerMediaChips() - beforeChips };
  }

  function readMentionPickerOptions() {
    const nodes = Array.from(
      document.querySelectorAll('[role="listbox"] [role="option"], [role="menu"] [role="menuitem"], [role="option"]')
    ).filter(isElementTrulyVisible);
    return nodes
      .map((el) => {
        const lines = (el.innerText || el.textContent || "")
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        return { el, title: lines[0] || "", subtitle: lines.slice(1).join(" · ") };
      })
      .filter((o) => o.title.length > 0 && o.title.length < 100);
  }

  async function readCharactersFromIngredientsDrawer(sleep) {
    await openIngredientsDrawer(sleep);
    const charNav = Array.from(document.querySelectorAll("mat-list-item, button, [role='tab']")).find(
      (el) => isElementTrulyVisible(el) && /characters/i.test((el.textContent || "").trim()) && (el.textContent || "").trim().length < 40
    );
    if (charNav) {
      charNav.click();
      await sleep(420);
    }
    const searchInp = document.querySelector('input[aria-label="Search assets"]');
    const items = Array.from(document.querySelectorAll("button")).filter((b) => {
      if (!isElementTrulyVisible(b)) return false;
      const t = (b.textContent || "").replace(/\s+/g, " ").trim();
      if (!t || t.length > 90) return false;
      if (/^(?:x[1-4]|360p.*|720p.*|1080p.*|4k.*|upload.*|.*add to prompt|play_arrow|no_sound|close|arrow_forward.*)$/i.test(t)) return false;
      if (/Settings trigger|Start generation|Remove command|Add ingredients|Switch chat|Collapse card|Open in chat|Try again|Reuse prompt|Download|More options/i.test((b.getAttribute("aria-label") || "") + " " + t)) return false;
      return true;
    });
    return { items, searchInp };
  }

  async function attachCharacterMentionsToComposer(characterMentions, inputEl, sleep, clearPromptIfPresent) {
    const mentions = Array.isArray(characterMentions) ? characterMentions : [];
    if (!mentions.length) return [];

    const committed = [];
    for (const rawName of mentions) {
      const targetName = String(rawName || "").trim().replace(/^@+/, "");
      if (!targetName) continue;

      const { searchInp } = await readCharactersFromIngredientsDrawer(sleep);
      if (searchInp) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(searchInp, targetName);
        else searchInp.value = targetName;
        searchInp.dispatchEvent(new InputEvent("input", { bubbles: true, data: targetName, inputType: "insertText" }));
        await sleep(350);
      }
      const refreshed = await readCharactersFromIngredientsDrawer(sleep);
      const exactTiles = refreshed.items.filter((b) => {
        const raw = (b.innerText || b.textContent || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const title = (raw[0] || "").replace(/Character$/i, "").trim();
        return title.toLowerCase() === targetName.toLowerCase();
      });

      if (exactTiles.length === 1) {
        exactTiles[0].click();
        await sleep(280);
        const addBtn = Array.from(document.querySelectorAll("button")).find(
          (b) => isElementTrulyVisible(b) && !b.disabled && /add\s*to\s*prompt/i.test((b.textContent || "").trim())
        );
        if (addBtn) {
          addBtn.click();
          await sleep(350);
        }
        await closeOpenOverlaysAndDrawer(sleep);
        committed.push(targetName);
        continue;
      }

      await closeOpenOverlaysAndDrawer(sleep);
      if (exactTiles.length > 1) {
        throw Object.assign(
          new Error(`Ambiguous Flow Character match for "@${targetName}" (${exactTiles.length} characters share that exact title).`),
          { code: "CHARACTER_REF_AMBIGUOUS" }
        );
      }

      // Fallback: inline @-picker
      inputEl.click();
      inputEl.focus();
      await sleep(100);
      inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "@", code: "Digit2", shiftKey: true, bubbles: true, cancelable: true }));
      inputEl.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, data: "@", inputType: "insertText" }));
      document.execCommand("insertText", false, "@" + targetName);
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: "@" + targetName, inputType: "insertText" }));
      let options = [];
      for (let w = 0; w < 8; w++) {
        await sleep(200);
        options = readMentionPickerOptions();
        if (options.length > 0) break;
      }
      const exactMatches = options.filter((o) => o.title.toLowerCase() === targetName.toLowerCase());
      if (exactMatches.length === 0) {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
        await clearPromptIfPresent();
        throw Object.assign(
          new Error(`Flow Character "@${targetName}" not found in project Characters catalog. Create the Character in Flow first or pass a local portrait image.`),
          { code: "CHARACTER_REF_NOT_FOUND" }
        );
      }
      if (exactMatches.length > 1) {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true }));
        await clearPromptIfPresent();
        throw Object.assign(
          new Error(`Ambiguous Flow @-picker match for "@${targetName}" (${exactMatches.length} assets share that exact title).`),
          { code: "CHARACTER_REF_AMBIGUOUS" }
        );
      }
      exactMatches[0].el.click();
      await sleep(320);
      committed.push(exactMatches[0].title);
    }
    return committed;
  }

  async function listProjectCharacters() {
    const pid = detectProjectId();
    if (location.hostname === "flow.google.com") {
      if (!pid) return { projectId: undefined, characters: [] };
      try {
        const cat = await readProjectCatalogViaZzl0ze(pid);
        if (Array.isArray(cat.characters)) {
          return {
            projectId: pid,
            characters: cat.characters.map((c) => ({
              name: c.name,
              entityId: c.entityId,
              thumbnailMediaId: c.thumbnailMediaId,
            })),
          };
        }
      } catch {
        // fall through to DOM drawer reader only on RPC error
      }
    }
    const sleep = async (ms) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        await fetch("data:text/plain,").catch(() => undefined);
      }
    };
    const { items } = await readCharactersFromIngredientsDrawer(sleep);
    const characters = items
      .map((b) => {
        const lines = (b.innerText || b.textContent || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        return { name: lines[0] || "", subtitle: lines.slice(1).join(" · ") };
      })
      .filter((c) => c.name.length > 0);
    await closeOpenOverlaysAndDrawer(sleep);
    return {
      projectId: detectProjectId() || undefined,
      characters,
    };
  }

  function inferConsistencyPlanFromJob(job, referenceBlobs) {
    const hasStart = Boolean(job?.start_frame && String(job.start_frame).trim());
    const hasEnd = Boolean(job?.end_frame && String(job.end_frame).trim());
    const blobs = Array.isArray(referenceBlobs) ? referenceBlobs : [];
    const seen = new Set();
    const characterMentions = [];
    const text = String(job?.prompt || "");
    const re = /(?:^|[\s(\[{",;:])@([A-Za-z0-9_\u4e00-\u9fff][A-Za-z0-9_\-\u4e00-\u9fff]{0,63})/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const startIdx = m.index + (m[0].length - m[1].length - 1);
      if (startIdx > 0 && text[startIdx - 1] === "@") continue;
      const name = m[1].trim();
      const k = name.toLowerCase();
      if (name && !seen.has(k)) {
        seen.add(k);
        characterMentions.push(name);
      }
    }
    for (const c of job?.character_refs || []) {
      const s = String(c || "").trim();
      if (s && !/\.(png|jpe?g|webp)$/i.test(s) && !s.includes("/") && !s.includes("\\")) {
        const clean = s.replace(/^@+/, "");
        const k = clean.toLowerCase();
        if (clean && !seen.has(k)) {
          seen.add(k);
          characterMentions.push(clean);
        }
      }
    }
    const mode = hasStart || hasEnd ? "i2v" : blobs.length > 0 || characterMentions.length > 0 ? "r2v" : "t2v";
    return {
      mode,
      characterMentions,
      hasStartFrame: hasStart,
      hasEndFrame: hasEnd,
      referenceImageCount: blobs.length,
    };
  }


  const FLOW_RECAPTCHA_SITE_KEY = "6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV";

  function buildBatchExecuteEndpointUrl(rpcId, projectId) {
    const u = new URL("https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute");
    u.searchParams.set("rpcids", rpcId);
    u.searchParams.set("source-path", projectId ? `/project/${projectId}` : "/");
    if (window.WIZ_global_data?.cfb2h) u.searchParams.set("bl", String(window.WIZ_global_data.cfb2h));
    if (window.WIZ_global_data?.FdrFJe) u.searchParams.set("f.sid", String(window.WIZ_global_data.FdrFJe));
    u.searchParams.set("hl", "en");
    u.searchParams.set("_reqid", String(Math.floor(100000 + Math.random() * 899999)));
    u.searchParams.set("rt", "c");
    return u.toString();
  }

  async function callFlowBatchRpc(rpcId, payloadObj, projectId) {
    const url = buildBatchExecuteEndpointUrl(rpcId, projectId);
    let atToken = window.WIZ_global_data?.SNlM0e || "";
    const makeBody = (at) => {
      const usp = new URLSearchParams();
      usp.set("f.req", JSON.stringify([[[rpcId, JSON.stringify(payloadObj), null, "generic"]]]));
      if (at) usp.set("at", at);
      return usp.toString();
    };
    let resp = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: makeBody(atToken),
    });
    let text = await resp.text();
    if (resp.status === 400) {
      const xsrfMatch = text.match(/\["xsrf","([^"]+)"/);
      if (xsrfMatch) {
        resp = await fetch(url, {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: makeBody(xsrfMatch[1]),
        });
        text = await resp.text();
      }
    }
    return { ok: resp.ok, status: resp.status, text, parsed: extractBatchPayload(text, rpcId) };
  }

  async function readProjectCatalogViaZzl0ze(projectId) {
    const pid = projectId || detectProjectId();
    if (!pid) return { projectId: undefined, characters: [], mediaCount: 0 };
    const res = await callFlowBatchRpc("Zzl0ze", [`projects/${pid}`, null, null, null, [1]], pid);
    const root = res.parsed;
    const rawChars = Array.isArray(root?.[5]) ? root[5] : [];
    const characters = [];
    for (const row of rawChars) {
      const entityId = typeof row?.[1] === "string" ? row[1] : "";
      const info = Array.isArray(row?.[3]) ? row[3] : [];
      const kind = info[0];
      const name = typeof info[1] === "string" ? info[1].trim() : "";
      const archived = Boolean(info[4]);
      if (kind === 1 && entityId && name && !archived) {
        characters.push({ entityId, name, thumbnailMediaId: typeof row?.[4] === "string" ? row[4] : undefined });
      }
    }
    const rawMedia = Array.isArray(root?.[2]) ? root[2] : [];
    return { projectId: pid, characters, mediaCount: rawMedia.length };
  }

  async function measureBase64ImageDimensions(base64, mimeType) {
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 1024, height: img.naturalHeight || 1024 });
      img.onerror = () => resolve({ width: 1024, height: 1024 });
      img.src = `data:${mimeType || "image/png"};base64,${base64}`;
    });
  }

  function computeCentredCrop(width, height, aspectSlot) {
    const target = aspectSlot === 1 ? 9 / 16 : 16 / 9;
    const source = (width || 1024) / (height || 1024);
    let box;
    if (source > target) {
      const f = target / source;
      box = [0.0, (1 - f) / 2, 1.0, (1 + f) / 2];
    } else {
      const f = source / target;
      box = [(1 - f) / 2, 0.0, (1 + f) / 2, 1.0];
    }
    return box.map((v) => {
      const r = Math.round(v * 1e6) / 1e6;
      return r === 0 ? null : r === 1 ? 1 : r;
    });
  }

  async function uploadImageViaMaseQ(blob, projectId, siteKey) {
    const token = await tryGetRecaptchaToken(siteKey || FLOW_RECAPTCHA_SITE_KEY, "UPLOAD_IMAGE");
    if (!token) {
      throw Object.assign(new Error("Could not mint UPLOAD_IMAGE reCAPTCHA token"), {
        code: "RECAPTCHA_MINT_FAILED",
        needsTabReload: true,
      });
    }
    const ctx = [null, 22, null, null, null, projectId, null, null, null, null, [token, 1]];
    const reqId1 = crypto.randomUUID().toUpperCase();
    const reqId2 = crypto.randomUUID().toUpperCase();
    const rawB64 = String(blob.base64 || "").replace(/^data:[^;]+;base64,/i, "");
    const frame = [ctx, rawB64, blob.mimeType || "image/png", 1, null, null, null, null, blob.name || "frame.png", null, reqId1, reqId2];
    const res = await callFlowBatchRpc("maseQ", frame, projectId);
    if (!res.ok || /PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(res.text)) {
      throw Object.assign(new Error(`maseQ upload HTTP ${res.status}: ${res.text.slice(0, 240)}`), {
        code: "MASEQ_UPLOAD_FAILED",
        needsTabReload: /PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(res.text),
      });
    }
    const uuids = (res.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []).filter(
      (u) => u.toLowerCase() !== projectId.toLowerCase() && u.toUpperCase() !== reqId1 && u.toUpperCase() !== reqId2
    );
    if (!uuids.length) {
      throw Object.assign(new Error(`maseQ upload returned no media_id: ${res.text.slice(0, 260)}`), { code: "MASEQ_NO_MEDIA_ID" });
    }
    return uuids[0];
  }

  function collectStringsDeep(node, out = []) {
    if (typeof node === "string") {
      out.push(node);
    } else if (Array.isArray(node)) {
      for (const c of node) collectStringsDeep(c, out);
    } else if (node && typeof node === "object") {
      for (const v of Object.values(node)) collectStringsDeep(v, out);
    }
    return out;
  }

  function findGenerationRecordDeep(node, expectedProjectId) {
    if (typeof node === "string") {
      const t = node.trim();
      if (t.startsWith("[")) {
        try {
          return findGenerationRecordDeep(JSON.parse(t), expectedProjectId);
        } catch {
          return null;
        }
      }
      return null;
    }
    if (!Array.isArray(node)) return null;
    if (
      node.length > 5 &&
      typeof node[0] === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(node[0]) &&
      (!expectedProjectId || String(node[1] || "").toLowerCase().includes(expectedProjectId.toLowerCase())) &&
      Array.isArray(node[5])
    ) {
      const statusCell = Array.isArray(node[5]?.[8]) ? node[5][8] : null;
      const status = typeof statusCell?.[0] === "number" ? statusCell[0] : null;
      const errCell = Array.isArray(statusCell?.[1]) ? statusCell[1] : null;
      return {
        workflowId: node[0],
        projectId: node[1],
        mediaId: typeof node[2] === "string" ? node[2] : "",
        status,
        errorCode: typeof errCell?.[0] === "number" ? errCell[0] : null,
        errorMessage: typeof errCell?.[1] === "string" ? errCell[1] : null,
      };
    }
    for (const child of node) {
      const found = findGenerationRecordDeep(child, expectedProjectId);
      if (found) return found;
    }
    return null;
  }

  async function tryDirectHttpVideoSubmit(params) {
    const { job, adapter, referenceBlobs = [] } = params || {};
    const projectId = detectProjectId();
    if (!projectId || location.hostname !== "flow.google.com") {
      return { handled: false, reason: "not_flow_project" };
    }
    const plan = params?.consistencyPlan || inferConsistencyPlanFromJob(job, referenceBlobs);
    const siteKey = adapter?.recaptchaSiteKey || FLOW_RECAPTCHA_SITE_KEY;

    const canDirectI2V =
      !plan.hasEndFrame &&
      plan.characterMentions.length === 0 &&
      referenceBlobs.length === 1 &&
      (plan.mode === "i2v" || plan.mode === "r2v");

    const modelNorm = String(job?.model || "auto").toLowerCase();
    const canDirectT2V =
      !plan.hasStartFrame &&
      !plan.hasEndFrame &&
      plan.characterMentions.length === 0 &&
      referenceBlobs.length === 0 &&
      plan.mode === "t2v" &&
      (modelNorm === "auto" || modelNorm.includes("omni") || modelNorm.includes("flash"));

    if (!canDirectI2V && !canDirectT2V) {
      return { handled: false, reason: "unmeasured_combo", mode: plan.mode, refs: referenceBlobs.length };
    }

    try {
      const aspectSlot = job.aspect_ratio === "9:16" ? 1 : 2;
      let startMediaId = null;
      let crop = null;
      if (canDirectI2V) {
        const blob = referenceBlobs[0];
        const rawB64 = String(blob.base64 || "").replace(/^data:[^;]+;base64,/i, "");
        const dims = await measureBase64ImageDimensions(rawB64, blob.mimeType);
        startMediaId = await uploadImageViaMaseQ({ ...blob, base64: rawB64 }, projectId, siteKey);
        crop = computeCentredCrop(dims.width, dims.height, aspectSlot);
      }

      const count = Math.min(4, Math.max(1, Number(job.count || 1)));
      const workflowIds = [];
      let lastRaw = "";
      for (let k = 0; k < count; k++) {
        const token = await tryGetRecaptchaToken(siteKey, "VIDEO_GENERATION");
        if (!token) {
          if (k === 0) return { handled: false, needsTabReload: true, reason: "recaptcha_empty" };
          break;
        }
        const ctx = [null, 22, null, null, null, projectId, null, null, null, null, [token, 1]];
        const reqId1 = crypto.randomUUID().toUpperCase();
        const reqId2 = crypto.randomUUID().toUpperCase();
        const batchId = crypto.randomUUID().toUpperCase();
        const ids = [null, null, null, null, reqId1, reqId2];
        let rpcId;
        let item;
        if (canDirectI2V) {
          rpcId = "eb1hJf";
          const start = [null, startMediaId, null, null, null, crop];
          item = [[null, null, [[[job.prompt]]]], "veo_3_1_i2v_lite", aspectSlot, null, start, ids];
        } else {
          rpcId = "YhhmEf";
          item = [[null, null, [[[job.prompt]]]], "macaron_cookie_t2v_4s_360p", aspectSlot, null, ids, null, null, [4]];
        }
        const res = await callFlowBatchRpc(rpcId, [[item], ctx, [batchId, 1]], projectId);
        lastRaw = res.text;
        if (!res.ok || /PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(res.text)) {
          const unusual = /PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(res.text);
          window.__FB_LAST_DIRECT_ERR__ = { rpcId, status: res.status, unusual, snippet: res.text.slice(0, 320) };
          if (k === 0) {
            return { handled: false, needsTabReload: unusual, reason: `${rpcId}_http_${res.status}`, snippet: res.text.slice(0, 240) };
          }
          break;
        }
        const rec = findGenerationRecordDeep(res.parsed, projectId) || findGenerationRecordDeep(res.text, projectId);
        if (rec?.workflowId) {
          workflowIds.push(`jwpduf:${rec.workflowId}`);
        } else if (k === 0) {
          window.__FB_LAST_DIRECT_ERR__ = { rpcId, reason: "no_record", snippet: res.text.slice(0, 320) };
          return { handled: false, reason: `${rpcId}_no_record`, snippet: res.text.slice(0, 240) };
        }
      }

      if (!workflowIds.length) {
        return { handled: false, reason: "zero_workflows" };
      }

      return {
        handled: true,
        result: {
          remoteJobId: workflowIds.join(","),
          remoteProjectId: projectId,
          mediaUrls: [],
          inlineBase64Media: [],
          rawTextSnippet: lastRaw.slice(0, 400),
          consistencyReport: {
            mode: canDirectI2V ? "i2v_direct_eb1hJf" : "t2v_direct_YhhmEf",
            startMediaId,
            attachedFiles: canDirectI2V ? 1 : 0,
            attachMethod: canDirectI2V ? "maseQ_direct_http" : "direct_http",
            attachedCharacters: [],
            wireSawReferencePayload: canDirectI2V,
          },
        },
      };
    } catch (err) {
      window.__FB_LAST_DIRECT_ERR__ = { message: String(err?.message || err), code: err?.code };
      return {
        handled: false,
        needsTabReload: Boolean(err?.needsTabReload),
        reason: String(err?.message || err),
      };
    }
  }

  let activeVideoCapture = null;

  function installVideoSubmitCapture(job) {
    if (activeVideoCapture?.cleanup) {
      try {
        activeVideoCapture.cleanup();
      } catch {
        // ignore
      }
    }
    const prevFetch = window.fetch;
    const prevXhrOpen = XMLHttpRequest.prototype.open;
    const prevXhrSend = XMLHttpRequest.prototype.send;
    let resolveCapture;
    let settleDone = false;
    let wireSawReferencePayload = false;
    const seenRpcs = [];
    const rpcPreviews = [];
    const capturedTexts = [];
    const targetCnt = Math.min(4, Math.max(1, Number(job?.count || 1)));
    const promptProbe = String(job?.prompt || "").slice(0, 28).toLowerCase();
    const capturePromise = new Promise((r) => {
      resolveCapture = r;
    });

    const isDirectVideoSubmit = (u, b) =>
      /YhhmEf|MZZa6b|eb1hJf|nprQif|ogiZ0b|batchAsyncGenerateVideo/i.test(String(u || "") + " " + String(b || ""));

    const extractIdsFromIfxMud = (txt) => {
      try {
        const inner = extractBatchPayload(txt, "iFxMud");
        const entries = Array.isArray(inner?.[0]) ? inner[0] : [];
        const matched = [];
        for (const e of entries) {
          const jid = typeof e?.[0] === "string" ? e[0] : "";
          const eStr = JSON.stringify(e || "").toLowerCase();
          if (/^[0-9a-f]{8}-/i.test(jid) && (!promptProbe || eStr.includes(promptProbe))) {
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
        resolveCapture({ status, text: capturedTexts.join("\n") });
      } else if (capturedTexts.length === 1) {
        setTimeout(() => {
          if (!settleDone) {
            settleDone = true;
            resolveCapture({ status, text: capturedTexts.join("\n") });
          }
        }, 1800);
      }
    };

    window.fetch = async function (input, init) {
      const url = typeof input === "string" ? input : input?.url || "";
      const mth = (init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
      if (init?.body && /referenceEntities|referenceImages|fe_id_|IMAGE_USAGE_TYPE_ASSET/i.test(String(init.body))) {
        wireSawReferencePayload = true;
      }
      if (url.includes("batchexecute")) {
        seenRpcs.push("F:" + (url.match(/rpcids=([^&]+)/)?.[1] || "batch"));
      } else if (mth === "POST" && !url.includes("play.google.com") && !url.includes("google-analytics")) {
        seenRpcs.push("FP:" + url.replace(/^https?:\/\//, "").slice(0, 75));
      }
      const resp = await prevFetch.apply(this, arguments);
      // Inspect non-streaming responses asynchronously so window.fetch NEVER blocks Angular or WebChannel!
      if (!settleDone && !/webchannel|streamCreate/i.test(url)) {
        try {
          if (isDirectVideoSubmit(url, init?.body) || url.includes("batchexecute") || (mth === "POST" && /aisandbox-pa|flow\.google\.com\/v1/i.test(url))) {
            const cloned = resp.clone();
            cloned
              .text()
              .then((txt) => {
                if (settleDone) return;
                if (isDirectVideoSubmit(url, init?.body)) {
                  rpcPreviews.push(`DIRECT:${resp.status}:${txt.replace(/\s+/g, " ").slice(0, 200)}`);
                  pushCaptured(resp.status, txt);
                } else if (url.includes("batchexecute")) {
                  const rpcId = url.match(/rpcids=([^&]+)/)?.[1] || "batch";
                  rpcPreviews.push(`${rpcId}:${resp.status}:${txt.replace(/\s+/g, " ").slice(0, 180)}`);
                  const projId = (detectProjectId() || "").toLowerCase();
                  const uuids = (txt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []).filter(
                    (u) => u.toLowerCase() !== projId
                  );
                  if (uuids.length > 0 && /WuwhI|ogiZ0b|YhhmEf|MZZa6b|eb1hJf|nprQif/i.test(rpcId)) {
                    pushCaptured(resp.status, txt);
                  } else if (/PUBLIC_ERROR_|RESOURCE_EXHAUSTED|QUOTA|INSUFFICIENT/i.test(txt)) {
                    settleDone = true;
                    resolveCapture({ status: resp.status, text: txt });
                  } else if (rpcId.includes("iFxMud")) {
                    const matched = extractIdsFromIfxMud(txt);
                    if (matched.length > 0) {
                      settleDone = true;
                      resolveCapture({ status: resp.status, text: matched.join(" ") });
                    }
                  } else if (/vrrFtb|bOKtO/i.test(rpcId) && promptProbe) {
                    const low = txt.toLowerCase();
                    const matched = [];
                    let pos = 0;
                    const pIdLow = (detectProjectId() || "").toLowerCase();
                    while ((pos = low.indexOf(promptProbe, pos)) !== -1) {
                      const ctxSlice = txt.slice(Math.max(0, pos - 260), pos);
                      const uList = ctxSlice.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
                      const jid = uList.find((u) => u.toLowerCase() !== pIdLow);
                      if (jid && !matched.includes(jid)) matched.push(jid);
                      pos += promptProbe.length;
                    }
                    if (matched.length > 0) {
                      settleDone = true;
                      resolveCapture({ status: resp.status, text: matched.join(" ") });
                    }
                  }
                } else {
                  rpcPreviews.push(`REST:${resp.status}:${txt.replace(/\s+/g, " ").slice(0, 200)}`);
                  const projId = (detectProjectId() || "").toLowerCase();
                  const uuids = (txt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []).filter(
                    (u) => u.toLowerCase() !== projId
                  );
                  if (uuids.length > 0) pushCaptured(resp.status, txt);
                }
              })
              .catch(() => undefined);
          }
        } catch {
          // ignore clone errors
        }
      }
      return resp;
    };

    XMLHttpRequest.prototype.open = function (mth, url, ...rest) {
      this.__fbvUrl = String(url || "");
      this.__fbvMethod = String(mth || "GET").toUpperCase();
      if (this.__fbvUrl.includes("batchexecute")) {
        seenRpcs.push("X:" + (this.__fbvUrl.match(/rpcids=([^&]+)/)?.[1] || "batch"));
      } else if (this.__fbvMethod === "POST" && !this.__fbvUrl.includes("play.google.com") && !this.__fbvUrl.includes("google-analytics")) {
        seenRpcs.push("XP:" + this.__fbvUrl.replace(/^https?:\/\//, "").slice(0, 75));
      }
      return prevXhrOpen.call(this, mth, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (body && /referenceEntities|referenceImages|fe_id_|IMAGE_USAGE_TYPE_ASSET/i.test(String(body))) {
        wireSawReferencePayload = true;
      }
      if (this.__fbvUrl.includes("jserror") && body) {
        rpcPreviews.push("JSERR:" + String(body).replace(/\s+/g, " ").slice(0, 260));
      }
      if (!settleDone && /webchannel|streamCreate/i.test(this.__fbvUrl)) {
        // Listen to streaming WebChannel chunks (`readyState >= 3`) without interfering with XHR!
        if (body) {
          rpcPreviews.push("WC_REQ:" + decodeURIComponent(String(body)).replace(/\s+/g, " ").slice(0, 220));
        }
        this.addEventListener("readystatechange", () => {
          if (settleDone || this.readyState < 3) return;
          try {
            const txt = String(this.responseText || "");
            if (!txt) return;
            const projId = (detectProjectId() || "").toLowerCase();
            const uuids = (txt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []).filter(
              (u) => u.toLowerCase() !== projId
            );
            if (uuids.length > 0 && /iFxMud|workflow|video|operation|GENERAT/i.test(txt)) {
              rpcPreviews.push(`WC_CHUNK:${uuids.slice(0, 4).join(",")}:${txt.replace(/\s+/g, " ").slice(-180)}`);
            } else if (rpcPreviews.filter((p) => p.startsWith("WC_RAW:")).length < 2) {
              rpcPreviews.push(`WC_RAW:${txt.replace(/\s+/g, " ").slice(0, 200)}`);
            }
          } catch {
            // ignore
          }
        });
      } else if (!settleDone && (isDirectVideoSubmit(this.__fbvUrl, body) || /aisandbox-pa|batchexecute/i.test(this.__fbvUrl))) {
        this.addEventListener("loadend", () => {
          try {
            const txt = String(this.responseText || "");
            rpcPreviews.push(`XHR:${this.status}:${txt.replace(/\s+/g, " ").slice(0, 180)}`);
            const projId = (detectProjectId() || "").toLowerCase();
            const uuids = (txt.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || []).filter(
              (u) => u.toLowerCase() !== projId
            );
            if (isDirectVideoSubmit(this.__fbvUrl, body) || uuids.length > 0) {
              pushCaptured(this.status, txt);
            }
          } catch {
            // ignore
          }
        });
      }
      return prevXhrSend.call(this, body);
    };

    const cleanup = () => {
      window.fetch = prevFetch;
      XMLHttpRequest.prototype.open = prevXhrOpen;
      XMLHttpRequest.prototype.send = prevXhrSend;
    };

    activeVideoCapture = {
      capturePromise,
      seenRpcs,
      rpcPreviews,
      getWireSawRef: () => wireSawReferencePayload,
      cleanup,
    };
    return activeVideoCapture;
  }

  async function prepareVideoComposerForCdp(params) {
    const job = params.job;
    const referenceBlobs = params.referenceBlobs || [];
    const consistencyPlan = params.consistencyPlan || inferConsistencyPlanFromJob(job, referenceBlobs);

    const sleep = async (ms) => {
      if (ms > 2000) return new Promise((r) => setTimeout(r, ms));
      const end = performance.now() + ms;
      while (performance.now() < end) {
        await fetch("data:text/plain,").catch(() => undefined);
      }
    };
    const clickByText = async (regex) => {
      const nodes = Array.from(
        document.querySelectorAll('button, [role="option"], [role="menuitem"], [role="radio"], [role="tab"]')
      ).filter(isElementTrulyVisible);
      const match = nodes.find((el) => regex.test((el.textContent || "").replace(/\s+/g, " ").trim()));
      if (match) {
        match.click();
        await sleep(260);
        return true;
      }
      return false;
    };

    await closeOpenOverlaysAndDrawer(sleep);

    if (/Something went wrong\. Please try again/i.test(document.body?.innerText || "")) {
      const allMediaBtn = Array.from(document.querySelectorAll('button, a, [role="tab"], mat-list-item')).find(
        (el) => isElementTrulyVisible(el) && /all media/i.test((el.textContent || "").replace(/\s+/g, " ").trim()) && (el.textContent || "").length < 40
      );
      if (allMediaBtn) {
        allMediaBtn.click();
        await sleep(450);
      }
    }

    const getHint = (el) =>
      [el.getAttribute("placeholder"), el.getAttribute("aria-label"), el.getAttribute("data-placeholder"), el.textContent]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
    const acquireInput = () => {
      const ins = Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 80 && r.height > 16;
      });
      return ins.find((el) => !/describe your goal/i.test(getHint(el))) || ins[0] || findPromptInput();
    };

    let inputEl = acquireInput();
    if (!inputEl) {
      throw Object.assign(new Error("Could not locate Flow prompt input box for video"), { code: "DOM_INPUT_NOT_FOUND" });
    }

    const findNearBtn = (re) => {
      const ir = inputEl.getBoundingClientRect();
      return (
        Array.from(document.querySelectorAll("button")).find((b) => {
          if (!isElementTrulyVisible(b)) return false;
          const r = b.getBoundingClientRect();
          if (Math.abs(r.top - ir.bottom) > 160 && Math.abs(r.bottom - ir.top) > 160) return false;
          const t = ((b.getAttribute("aria-label") || "") + " " + (b.textContent || "")).replace(/\s+/g, " ").trim();
          return re.test(t) && t.length < 120;
        }) || null
      );
    };

    const hasDirectCommand = () => {
      const rm = document.querySelector('button[aria-label="Remove command"]');
      if (rm && isElementTrulyVisible(rm)) return true;
      const st = document.querySelector('button[aria-label*="Settings trigger" i]');
      if (st && isElementTrulyVisible(st)) return true;
      return Boolean(findNearBtn(/Settings trigger|Omni|Veo|Nano Banana|Start frame|First frame/i));
    };

    const clearPromptIfPresent = async () => {
      const clr = document.querySelector('button[aria-label="Clear prompt"]');
      if (clr && isElementTrulyVisible(clr)) {
        clr.click();
        await sleep(220);
      }
    };

    // Safely reset via official "Remove command" + "Clear prompt" buttons if leftover text/wrong command exists
    // (NEVER run execCommand("delete") on <p> while a command chip is mounted inside <p>!)
    const currentCmdChip = (inputEl.parentElement?.innerText || "").toLowerCase();
    const hasStaleText = (inputEl.textContent || "").replace(/\s+/g, " ").trim().length > 18;
    const wrongDirectCmd =
      hasStaleText ||
      (consistencyPlan?.mode === "i2v" && currentCmdChip.includes("/video")) ||
      (consistencyPlan?.mode !== "i2v" && currentCmdChip.includes("/animate"));
    if (wrongDirectCmd) {
      const rmCmd = document.querySelector('button[aria-label="Remove command"]');
      if (rmCmd && isElementTrulyVisible(rmCmd)) {
        rmCmd.click();
        await sleep(260);
      }
      await clearPromptIfPresent();
      inputEl = acquireInput() || inputEl;
    }

    if (!hasDirectCommand()) {
      await clearPromptIfPresent();
      inputEl.focus();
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

      const wantSlashRe =
        consistencyPlan?.mode === "i2v"
          ? /\/animate|animate from start/i
          : /\/video|generate a video directly|^video$|^create video$|direct prompt/i;
      const slashNodes = Array.from(
        document.querySelectorAll('[role="listbox"] button, [role="menu"] button, [role="option"], [role="menuitem"], .cdk-overlay-container button')
      ).filter(isElementTrulyVisible);
      const videoOpt = slashNodes.find((el) => {
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        return wantSlashRe.test(t) && !/\u2026Video$|Image$/i.test(t) && t.length < 110;
      });
      if (videoOpt) {
        const innerBtn = videoOpt.tagName === "BUTTON" ? videoOpt : videoOpt.querySelector("button") || videoOpt;
        innerBtn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        innerBtn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
        innerBtn.click();
        await sleep(450);
        if (innerBtn !== videoOpt && !hasDirectCommand()) {
          videoOpt.click();
          await sleep(450);
        }
      }
      inputEl = acquireInput() || inputEl;
      if (!hasDirectCommand()) {
        throw Object.assign(new Error("Could not enter /video or /animate Direct Prompting mode"), { code: "AGENT_MODE_EXIT_FAILED" });
      }
    }

    const pillBtn = document.querySelector('button[aria-label*="Settings trigger" i]') || findNearBtn(/Settings trigger|Omni|Veo|9:16|16:9|Video/i);
    if (pillBtn && isElementTrulyVisible(pillBtn)) {
      const cnt = Math.min(4, Math.max(1, Number(job.count || 1)));
      const pillTxt = (pillBtn.textContent || "").replace(/\s+/g, " ").trim();
      const wantArRe = job.aspect_ratio === "9:16" ? /9[:_]16|Portrait/i : /16[:_]9|Landscape/i;
      const isPopoverOpen = () =>
        Array.from(document.querySelectorAll("button")).some(
          (b) => isElementTrulyVisible(b) && /^\s*x4\s*$/i.test((b.textContent || "").trim())
        );
      const wantModelRe = /veo/i.test(String(job.model || "")) ? /Veo/i : /omni/i.test(String(job.model || "")) ? /Omni/i : /Omni|Veo/i;
      const alreadyConfigured =
        wantModelRe.test(pillTxt) && wantArRe.test(pillTxt) && new RegExp("\\bx" + cnt + "\\b", "i").test(pillTxt);
      if (!alreadyConfigured || isPopoverOpen()) {
        if (!isPopoverOpen()) {
          pillBtn.click();
          await sleep(320);
        }
        await clickByText(job.aspect_ratio === "9:16" ? /crop_9_16|9:16|Portrait/i : /crop_16_9|16:9|Landscape/i);
        await clickByText(new RegExp("^\\s*x" + cnt + "\\s*$", "i"));
        const wantVeo = /veo/i.test(String(job.model || ""));
        const wantOmni = /omni/i.test(String(job.model || ""));
        if ((wantVeo && !/veo/i.test(pillTxt)) || (wantOmni && !/omni/i.test(pillTxt))) {
          const targetModelRe = wantVeo ? /^\s*Veo\s*3\.1/i : /^\s*Omni\s*1\.2/i;
          // Click model option directly if already rendered in overlay, else open "Select model family" dropdown first
          let pickedModel = await clickByText(targetModelRe);
          if (!pickedModel) {
            const famBtn = document.querySelector('button[aria-label="Select model family"]');
            if (famBtn && isElementTrulyVisible(famBtn)) {
              famBtn.click();
              await sleep(320);
              await clickByText(targetModelRe);
              await sleep(260);
            }
          }
        }
        await closeOpenOverlaysAndDrawer(sleep);
      }
    }

    inputEl = acquireInput() || inputEl;

    const fileAttachReport = await attachReferenceFilesToComposer(referenceBlobs, consistencyPlan, inputEl, sleep, clickByText);
    const committedCharacters = await attachCharacterMentionsToComposer(
      consistencyPlan?.characterMentions || [],
      inputEl,
      sleep,
      clearPromptIfPresent
    );

    let effectivePrompt = String(job.prompt || "");
    for (const cName of committedCharacters) {
      const escaped = cName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      effectivePrompt = effectivePrompt.replace(new RegExp("(^|[\\s(\\[{\",;:])@" + escaped + "\\b", "gi"), "$1" + cName);
    }

    await closeOpenOverlaysAndDrawer(sleep);
    inputEl = acquireInput() || inputEl;
    inputEl.scrollIntoView({ block: "center" });
    await sleep(100);

    const pNode = inputEl.querySelector("p") || inputEl;
    inputEl.focus();
    const sel = window.getSelection();
    const rng = document.createRange();
    rng.selectNodeContents(pNode);
    rng.collapse(false);
    sel?.removeAllRanges();
    sel?.addRange(rng);

    const rect = pNode.getBoundingClientRect();
    const inputPoint = {
      x: Math.max(10, rect.left + Math.min(rect.width - 10, Math.max(24, rect.width * 0.7))),
      y: Math.max(10, rect.top + rect.height / 2),
    };

    installVideoSubmitCapture(job);

    return {
      consistencyMode: consistencyPlan?.mode || "t2v",
      fileAttachReport,
      committedCharacters,
      inputPoint,
      clearBeforeInsert: !(fileAttachReport.attached > 0 || committedCharacters.length > 0),
      textToInsert: (fileAttachReport.attached > 0 || committedCharacters.length > 0) ? (" " + effectivePrompt) : effectivePrompt,
      pillText: (pillBtn?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 50),
    };
  }

  // Direct non-CDP fallback if ever called directly without background.js CDP wrapper
  async function submitVideoViaSilentComposer(job, referenceBlobs = [], consistencyPlan = null) {
    const prep = await prepareVideoComposerForCdp({ job, referenceBlobs, consistencyPlan });
    document.execCommand("insertText", false, prep.textToInsert);
    await new Promise((r) => setTimeout(r, 450));
    await window.__FLOWBRIDGE_DRIVER__.handle("click_video_submit_dom", {});
    return await window.__FLOWBRIDGE_DRIVER__.handle("await_video_submit_capture", { job, prep });
  }

  window.__FLOWBRIDGE_DRIVER__ = {
    async handle(method, params) {
      if (method === "ensure_direct_video_mode") {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        await closeOpenOverlaysAndDrawer(sleep);
        const plan = params?.consistencyPlan || inferConsistencyPlanFromJob(params?.job, params?.referenceBlobs || []);
        const rm = document.querySelector('button[aria-label="Remove command"]');
        const st = document.querySelector('button[aria-label*="Settings trigger" i]');
        const hasDirect = Boolean((rm && isElementTrulyVisible(rm)) || (st && isElementTrulyVisible(st)));
        const inputEl = findPromptInput();
        if (!inputEl) return { needsCdpSlash: false };
        const hasStale = (inputEl.textContent || "").replace(/\s+/g, " ").trim().length > 12;
        const parentTxt = (inputEl.parentElement?.parentElement?.innerText || "").toLowerCase();
        const isAnimateNow = /start frame|end frame|animate/i.test(parentTxt) && !(st && /omni/i.test(st.textContent || ""));
        const needReset = (hasDirect && hasStale && (params?.referenceBlobs?.length > 0 || plan.characterMentions?.length > 0)) ||
          (hasDirect && plan.mode === "i2v" && !isAnimateNow) ||
          (hasDirect && plan.mode !== "i2v" && isAnimateNow);
        if (needReset && rm && isElementTrulyVisible(rm)) {
          rm.click();
          await sleep(300);
        }
        const nowRm = document.querySelector('button[aria-label="Remove command"]');
        const nowSt = document.querySelector('button[aria-label*="Settings trigger" i]');
        if ((nowRm && isElementTrulyVisible(nowRm)) || (nowSt && isElementTrulyVisible(nowSt))) {
          return { needsCdpSlash: false };
        }
        const freshInput = findPromptInput() || inputEl;
        const r = freshInput.getBoundingClientRect();
        return {
          needsCdpSlash: true,
          inputPoint: { x: r.left + Math.min(80, r.width / 2), y: r.top + r.height / 2 },
        };
      }

      if (method === "pick_open_slash_command") {
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const plan = params?.consistencyPlan || inferConsistencyPlanFromJob(params?.job, params?.referenceBlobs || []);
        const wantSlashRe = plan.mode === "i2v"
          ? /\/animate|animate from start/i
          : /\/video|generate a video directly|^video$|^create video$|direct prompt/i;
        const slashNodes = Array.from(
          document.querySelectorAll('[role="listbox"] button, [role="menu"] button, [role="option"], [role="menuitem"], .cdk-overlay-container button')
        ).filter(isElementTrulyVisible);
        const opt = slashNodes.find((el) => {
          const t = (el.textContent || "").replace(/\s+/g, " ").trim();
          return wantSlashRe.test(t) && !/\u2026Video$|Image$/i.test(t) && t.length < 110;
        });
        if (opt) {
          const btn = opt.tagName === "BUTTON" ? opt : (opt.querySelector("button") || opt);
          btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
          btn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
          btn.click();
          await sleep(450);
        }
        return { picked: Boolean(opt) };
      }

      if (method === "list_project_characters") {
        const directCatalog = await readProjectCatalogViaZzl0ze();
        if (directCatalog.projectId) return directCatalog;
        return await listProjectCharacters();
      }

      if (method === "try_direct_http_video") {
        return await tryDirectHttpVideoSubmit(params);
      }

      if (method === "prepare_video_composer") {
        return await prepareVideoComposerForCdp(params);
      }

      if (method === "click_video_submit_dom") {
        let btn = null;
        for (let w = 0; w < 16; w++) {
          btn =
            document.querySelector('button[aria-label="Start generation"]:not([disabled])') ||
            Array.from(document.querySelectorAll("button")).find((b) => {
              if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
              const r = b.getBoundingClientRect();
              if (r.width < 16 || r.height < 16) return false;
              return /start generation/i.test(b.getAttribute("aria-label") || "");
            });
          if (btn) break;
          await fetch("data:text/plain,").catch(() => undefined);
          await new Promise((r) => setTimeout(r, 120));
        }
        if (!btn) {
          const rawBtn = document.querySelector('button[aria-label*="Start generation" i]');
          throw Object.assign(
            new Error(`Start generation button still disabled (${rawBtn ? "disabled=" + rawBtn.disabled : "not_found"})`),
            { code: "DOM_SUBMIT_NOT_FOUND" }
          );
        }
        btn.scrollIntoView({ block: "center" });
        const r = btn.getBoundingClientRect();
        const label = ((btn.getAttribute("aria-label") || "") + " " + (btn.textContent || "")).replace(/\s+/g, " ").trim().slice(0, 40);
        btn.click();
        return {
          clicked: false,
          label,
          point: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
          composerText: (findPromptInput()?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120),
        };
      }

      if (method === "await_video_submit_capture") {
        const cap = activeVideoCapture;
        if (!cap) {
          throw Object.assign(new Error("No active video capture installed"), { code: "NO_ACTIVE_CAPTURE" });
        }
        let captureRes = null;
        try {
          const unthrottledTimeout = (async () => {
            const deadline = performance.now() + 24000;
            while (performance.now() < deadline) {
              await fetch("data:text/plain,").catch(() => undefined);
              await new Promise((r) => setTimeout(r, 150));
            }
            return null;
          })();
          captureRes = await Promise.race([cap.capturePromise, unthrottledTimeout]);
        } finally {
          cap.cleanup();
          activeVideoCapture = null;
        }
        if (!captureRes || !captureRes.text) {
          throw Object.assign(
            new Error(`Video composer submit timed out (attach=${JSON.stringify(params?.prep?.fileAttachReport)}, pill="${params?.prep?.pillText || ""}", seenRpcs=[${cap.seenRpcs.join(",")}], previews=[${cap.rpcPreviews.join(" || ")}])`),
            { code: "VIDEO_SUBMIT_TIMEOUT" }
          );
        }
        const projectId = detectProjectId();
        const allUuids = Array.from(
          new Set(captureRes.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [])
        );
        const jobIds = allUuids.filter((u) => u.toLowerCase() !== projectId.toLowerCase());
        if (!jobIds.length) {
          throw Object.assign(
            new Error(`Flow video submit rejected: ${captureRes.text.slice(0, 320)}`),
            { code: "VIDEO_SUBMIT_FAILED" }
          );
        }
        return {
          remoteJobId: jobIds.slice(0, 4).join(","),
          remoteProjectId: projectId || undefined,
          mediaUrls: [],
          inlineBase64Media: [],
          rawTextSnippet: captureRes.text.slice(0, 400),
          consistencyReport: {
            mode: params?.prep?.consistencyMode || "t2v",
            attachedFiles: params?.prep?.fileAttachReport?.attached || 0,
            attachMethod: params?.prep?.fileAttachReport?.method || "none",
            attachedCharacters: params?.prep?.committedCharacters || [],
            wireSawReferencePayload: cap.getWireSawRef(),
          },
        };
      }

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
        if (params?.job?.mode === "video") return await submitVideoViaSilentComposer(params.job, params.referenceBlobs || [], params.consistencyPlan || null);
        const { job, adapter, referenceBlobs } = params;
        const ep = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
        if (adapter.driverMode === "dom" || !ep) {
          return await submitViaDom(job);
        }

        const projectId = detectProjectId();
        const imgPlan = params?.consistencyPlan || inferConsistencyPlanFromJob(job, referenceBlobs || []);
        if (
          job.mode === "image" &&
          projectId &&
          location.hostname === "flow.google.com" &&
          ((referenceBlobs && referenceBlobs.length > 0) || (imgPlan.characterMentions && imgPlan.characterMentions.length > 0))
        ) {
          const siteKey = adapter?.recaptchaSiteKey || FLOW_RECAPTCHA_SITE_KEY;
          const refs = [];
          for (const rb of referenceBlobs || []) {
            const mid = await uploadImageViaMaseQ(rb, projectId, siteKey);
            refs.push([mid, rb.name || "reference.png"]);
          }
          const chars = [];
          if (!refs.length && imgPlan.characterMentions?.length) {
            const cat = await readProjectCatalogViaZzl0ze(projectId);
            for (const cName of imgPlan.characterMentions) {
              const matches = cat.characters.filter((c) => c.name.toLowerCase() === cName.toLowerCase());
              if (matches.length !== 1) {
                throw Object.assign(
                  new Error(`Character "@${cName}" ${matches.length === 0 ? "not found" : "ambiguous"} in project Zzl0ze catalog (found: [${cat.characters.map((x) => x.name).join(", ")}])`),
                  { code: matches.length === 0 ? "CHARACTER_REF_NOT_FOUND" : "CHARACTER_REF_AMBIGUOUS" }
                );
              }
              chars.push([matches[0].entityId, matches[0].name]);
            }
          }
          const token = await tryGetRecaptchaToken(siteKey, "IMAGE_GENERATION");
          if (token) {
            const ctx = [null, 22, null, null, null, projectId, null, null, null, null, [token, 1]];
            const mediaSlot = refs.length ? refs.map(([mid]) => [mid, null, null, null, 1]) : null;
            const entitySlot = chars.length ? chars.map(([eid]) => [eid]) : null;
            let doc;
            if (refs.length) {
              const runs = [];
              for (const [mid, nm] of refs) runs.push([null, [[mid, nm]]], ["  "]);
              runs[runs.length - 1] = [`  ${job.prompt}`];
              doc = [runs];
            } else if (chars.length) {
              const chips = chars.map(([eid, nm]) => [null, null, [eid, nm]]);
              doc = [[[null, ...chips], [` ${job.prompt}`]]];
            } else {
              doc = [[[job.prompt]]];
            }
            const aspectCode = job.aspect_ratio === "9:16" ? 2 : job.aspect_ratio === "1:1" ? 1 : 3;
            const cnt = Math.min(4, Math.max(1, Number(job.count || 1)));
            const entries = Array.from({ length: cnt }, () => [
              null,
              null,
              mediaSlot,
              Math.floor(Math.random() * 2147483647),
              aspectCode,
              "BELUGA",
              null,
              [...ctx],
              doc,
              null,
              entitySlot,
              null,
            ]);
            const batchId = crypto.randomUUID().toUpperCase();
            const oRes = await callFlowBatchRpc("ogiZ0b", [null, entries, 1, ctx, [batchId]], projectId);
            const extractOgizUrls = (root) => {
              const found = [];
              const walk = (n) => {
                if (!Array.isArray(n)) return;
                if (
                  n.length >= 7 &&
                  typeof n[0] === "string" &&
                  /^[0-9a-f]{8}-/i.test(n[0]) &&
                  typeof n[2] === "string" &&
                  /^[0-9a-f]{8}-/i.test(n[2]) &&
                  Array.isArray(n[6]) &&
                  Array.isArray(n[6][0]) &&
                  typeof n[6][0][13] === "string" &&
                  n[6][0][13].startsWith("https://")
                ) {
                  found.push(n[6][0][13]);
                }
                for (const c of n) walk(c);
              };
              walk(root);
              if (!found.length) {
                for (const s of collectStringsDeep(root)) {
                  if (/^https:\/\/([a-z0-9._-]*flow-content\.google|lh3\.googleusercontent\.com)\//i.test(s)) {
                    found.push(s);
                  }
                }
              }
              return Array.from(new Set(found));
            };
            if (/PUBLIC_ERROR_UNUSUAL_ACTIVITY/i.test(oRes.text)) {
              throw Object.assign(new Error("Flow reCAPTCHA re-arm required (PUBLIC_ERROR_UNUSUAL_ACTIVITY)"), {
                code: "RECAPTCHA_UNUSUAL_ACTIVITY",
              });
            }
            const urls = extractOgizUrls(oRes.parsed);
            if (oRes.ok && urls.length > 0) {
              return {
                remoteJobId: `ogiz0b_${batchId}`,
                remoteProjectId: projectId,
                mediaUrls: urls,
                inlineBase64Media: [],
                rawTextSnippet: oRes.text.slice(0, 400),
              };
            }
          }
        }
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
        const rawRemote = String(job?.remote_job_id || "");
        if (job?.mode === "video" && rawRemote.startsWith("jwpduf:")) {
          const projectId = job.remote_project_id || detectProjectId();
          const wfIds = rawRemote
            .split(",")
            .map((s) => s.trim().replace(/^jwpduf:/, ""))
            .filter(Boolean);
          const mediaUrls = [];
          let doneCount = 0;
          let failMsg = "";
          for (const wfId of wfIds) {
            const pRes = await callFlowBatchRpc("jwpduf", [null, null, [[wfId]]], projectId);
            const rec = findGenerationRecordDeep(pRes.parsed, projectId);
            if (!rec) continue;
            if (rec.status === 3 && rec.mediaId) {
              doneCount++;
              // Fetch lossless original MP4 URL via `as29s` (`[wfId]`), unescaped from parsed payload
              const aRes = await callFlowBatchRpc("as29s", [wfId], projectId);
              const candidateStrings = collectStringsDeep(aRes.parsed);
              const exactVideoUrl = candidateStrings.find((s) => {
                if (typeof s !== "string" || !s.startsWith("https://")) return false;
                try {
                  return new URL(s).pathname === `/video/${wfId}`;
                } catch {
                  return false;
                }
              });
              if (exactVideoUrl) {
                mediaUrls.push(exactVideoUrl);
              } else {
                const bRes = await callFlowBatchRpc("bOKtO", [null, [rec.mediaId], [1]], projectId);
                const bUrls = extractMediaUrlsFromText(bRes.text).map((u) =>
                  u.includes("lh3.googleusercontent.com/asb/") && !/=(?:[sw]\d+|d|dv|mm,[\d,]+)$/i.test(u)
                    ? u + "=mm,22,18,15"
                    : u
                );
                mediaUrls.push(...bUrls);
              }
            } else if (rec.status !== null && rec.status !== 2 && rec.status !== 6 && (rec.errorCode !== null || rec.status !== 4)) {
              failMsg = rec.errorMessage || `Flow status=${rec.status} code=${rec.errorCode}`;
            }
          }
          if (doneCount >= wfIds.length && mediaUrls.length > 0) {
            return { state: "done", progress: 100, mediaUrls: Array.from(new Set(mediaUrls)) };
          }
          if (failMsg && doneCount === 0) {
            return { state: "failed", errorMessage: failMsg };
          }
          return {
            state: "running",
            progress: Math.min(92, 30 + Math.round((doneCount / Math.max(1, wfIds.length)) * 60)),
          };
        }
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
