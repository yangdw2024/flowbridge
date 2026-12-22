(function () {
  if (window.__FLOWBRIDGE_DRIVER__) return;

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
        const { job, adapter, referenceBlobs } = params;
        const ep = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
        if (adapter.driverMode === "dom" || !ep) {
          return await submitViaDom(job);
        }

        const projectId = detectProjectId();
        const recaptchaToken = await tryGetRecaptchaToken(adapter.recaptchaSiteKey, adapter.recaptchaAction);
        const vars = {
          prompt: job.prompt,
          aspect_ratio: job.aspect_ratio,
          model: job.model,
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
        const ep = adapter.endpoints.poll;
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

        const mediaUrls = Array.from(new Set([...extractMediaUrlsDeep(data), ...extractMediaUrlsFromText(text)]));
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
