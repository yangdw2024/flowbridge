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

  function setCaptureMode(enabled) {
    captureEnabled = Boolean(enabled);
    if (captureEnabled && !originalFetch) {
      originalFetch = window.fetch.bind(window);
      window.fetch = async function (input, init) {
        const url = typeof input === "string" ? input : input?.url || "";
        const method = (init?.method || (typeof input !== "string" && input?.method) || "GET").toUpperCase();
        const shouldInspect =
          captureEnabled &&
          (url.includes("aisandbox-pa.googleapis.com") ||
            url.includes("/fx/api/") ||
            url.includes("flow.google.com/api") ||
            url.includes("v1:batch") ||
            url.includes("generate"));

        const resp = await originalFetch(input, init);

        if (shouldInspect) {
          try {
            let parsedBody = undefined;
            const rawBody = init?.body;
            if (typeof rawBody === "string") {
              try {
                parsedBody = JSON.parse(rawBody);
              } catch {
                parsedBody = rawBody.slice(0, 2000);
              }
            }
            let preview = undefined;
            try {
              const cloned = resp.clone();
              const txt = await cloned.text();
              preview = txt.length > 4000 ? txt.slice(0, 4000) : JSON.parse(txt);
            } catch {
              preview = undefined;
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
                  headers: sanitizeHeaders(init?.headers),
                  body: parsedBody,
                  response_status: resp.status,
                  response_preview: preview,
                  detected_kind: detectRequestKind(url, typeof rawBody === "string" ? rawBody : ""),
                },
              },
              "*"
            );
          } catch {
            // Never interfere with page fetch
          }
        }
        return resp;
      };
    }
    return { captureEnabled };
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

      if (method === "submit_generation") {
        const { job, adapter, referenceBlobs } = params;
        const ep = job.mode === "video" ? adapter.endpoints.video : adapter.endpoints.image;
        if (!ep) {
          throw Object.assign(new Error("Endpoint not configured in adapter"), { code: "NEEDS_CALIBRATION" });
        }

        const projectId = detectProjectId();
        const recaptchaToken = await tryGetRecaptchaToken(adapter.recaptchaSiteKey, adapter.recaptchaAction);
        const vars = {
          prompt: job.prompt,
          aspect_ratio: job.aspect_ratio,
          model: job.model,
          project_id: projectId,
          recaptcha_token: recaptchaToken,
          seed: Math.floor(Math.random() * 2147483647),
          reference_image_base64: referenceBlobs?.[0]?.base64 || "",
          reference_image_mime: referenceBlobs?.[0]?.mimeType || "image/png",
        };

        const url = deepReplace(ep.url, vars);
        const headers = deepReplace(ep.headers || { "content-type": "application/json" }, vars);
        const bodyObj = ep.bodyTemplate !== undefined ? deepReplace(ep.bodyTemplate, vars) : undefined;

        const resp = await fetch(url, {
          method: ep.method || "POST",
          credentials: "include",
          headers,
          body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
        });

        const text = await resp.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          data = { rawText: text };
        }

        if (!resp.ok) {
          throw Object.assign(new Error(`Flow API HTTP ${resp.status}: ${text.slice(0, 300)}`), {
            code: `HTTP_${resp.status}`,
          });
        }

        const remoteJobId = ep.responseJobIdPath
          ? getByPath(data, ep.responseJobIdPath)
          : data?.operations?.[0]?.operation?.name || data?.operationName || data?.name;

        const configuredUrls = ep.responseMediaUrlsPath ? getByPath(data, ep.responseMediaUrlsPath) : undefined;
        const mediaUrls = Array.isArray(configuredUrls)
          ? configuredUrls
          : typeof configuredUrls === "string"
            ? [configuredUrls]
            : extractMediaUrlsDeep(data);

        const inlineBase64Media = extractInlineBase64Deep(data);

        return {
          remoteJobId: remoteJobId ? String(remoteJobId) : undefined,
          remoteProjectId: projectId || undefined,
          mediaUrls,
          inlineBase64Media,
        };
      }

      if (method === "poll_generation") {
        const { job, adapter } = params;
        const ep = adapter.endpoints.poll;
        const vars = {
          remote_job_id: job.remote_job_id || "",
          project_id: job.remote_project_id || detectProjectId(),
        };
        const url = deepReplace(ep.url, vars);
        const headers = deepReplace(ep.headers || { "content-type": "application/json" }, vars);
        const bodyObj = ep.bodyTemplate !== undefined ? deepReplace(ep.bodyTemplate, vars) : undefined;

        const resp = await fetch(url, {
          method: ep.method || "POST",
          credentials: "include",
          headers,
          body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
        });

        const data = await resp.json();
        const rawStatus = String(
          (ep.responseStatusPath ? getByPath(data, ep.responseStatusPath) : data?.status || data?.operations?.[0]?.status) ||
            ""
        ).toUpperCase();

        const mediaUrls = extractMediaUrlsDeep(data);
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
