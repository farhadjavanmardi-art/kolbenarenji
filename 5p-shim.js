// 5P on kolbenarenji.com: stand-in for the claude.ai page runtime (window.claude.use).
//   sample    -> Supabase function fivep-generate: Claude with the site's key, which stays on the server.
//                Visitors never enter a key.
//   prompts   -> loaded from Supabase (fivep_settings / fivep_pillars / fivep_sections), editable there
//   db        -> this browser's localStorage
//   user      -> a single local user
//   downloads -> a normal file download
(() => {
  // Texts go through the page's translator t() (5p.html); without it they stay Persian.
  const T = (s, ...a) => (typeof window.t === "function" ? window.t(s, ...a) : s);
  const PREFIX = "5p:";
  const SB_URL = "https://aqxlxnczzaqbdtjpdbal.supabase.co";
  const SB_KEY = "sb_publishable_W1_fIGS4g9w_GvLi4vpkqA_-YxbFAk7";
  try { localStorage.removeItem("5p-api-key"); } catch {} // keys entered with the old key button

  // Prompts, rules and pillar methods from Supabase; the built-in ones stay if this fails.
  // Only a database seeded for the current prompt design (prompt_version >= 2: diagnosis + pillar methods,
  // no example business) may override the built-in prompts; an older seed would bring back outdated rules.
  const PROMPT_VERSION = 2;
  async function loadConfig() {
    const get = (path) => fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY } }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
    try {
      const settings = await get("fivep_settings?select=key,value");
      const val = (k) => (settings.find((x) => x.key === k) || {}).value;
      if (Number(val("prompt_version")) < PROMPT_VERSION || !val("prompt_version")) { window.FIVEP_CONFIG_SOURCE = "built-in"; return; }
      const [pillars, sections] = await Promise.all([
        get("fivep_pillars?select=id,purpose,boundary,method"),
        get("fivep_sections?select=pillar,no,purpose,must&kind=neq.engine"),
      ]);
      window.applyConfig && window.applyConfig({ rules: val("rules"), format: val("format"), diag: val("diag"), pillars, sections });
      window.FIVEP_CONFIG_SOURCE = "supabase";
    } catch { window.FIVEP_CONFIG_SOURCE = "built-in"; }
  }

  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} },
  };
  const store = {
    get(k) { const v = ls.get(PREFIX + k); try { return v ? JSON.parse(v) : undefined; } catch { return undefined; } },
    set(k, v) { localStorage.setItem(PREFIX + k, JSON.stringify(v)); },
    keys(prefix) { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(PREFIX + prefix)) out.push(k.slice(PREFIX.length)); } } catch {} return out; },
  };

  const db = {
    collection(col) {
      return {
        doc(id) {
          const key = col + "/" + id;
          return {
            async set(obj) { store.set(key, obj); },
            async get() { const v = store.get(key); return { id, exists: v !== undefined, data: () => v }; },
          };
        },
        async get() {
          const docs = store.keys(col + "/").map((k) => { const id = k.slice(col.length + 1); const v = store.get(k); return { id, data: () => v }; });
          return { docs };
        },
      };
    },
  };

  const user = { async id() { return "local"; }, isOwner: () => true, canEdit: () => true };

  const downloads = {
    async save({ filename, data }) {
      const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data]));
      const a = Object.assign(document.createElement("a"), { href: url, download: filename });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
  };

  // The page asks for JSON in the prompt; take the outermost object from the answer.
  function extractJson(text) {
    const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    const a = t.indexOf("{"), b = t.lastIndexOf("}");
    if (a < 0 || b <= a) throw { code: "invalid_json", message: T('پاسخ Claude قابل خواندن نبود.') };
    try { return JSON.parse(t.slice(a, b + 1)); } catch { throw { code: "invalid_json", message: T('پاسخ Claude قابل خواندن نبود.') }; }
  }

  async function ask(prompt, opts = {}) {
    let res;
    try {
      res = await fetch(`${SB_URL}/functions/v1/fivep-generate`, {
        method: "POST",
        headers: { "content-type": "application/json", apikey: SB_KEY },
        body: JSON.stringify({ prompt }),
        signal: opts.signal,
      });
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw { code: "cancelled", message: T('متوقف شد.') };
      throw { code: "network", message: T('اتصال به سرور برقرار نشد.') };
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw { code: body.code || "server_error", message: body.code === "api_error" ? T("خطای Claude API") : T(body.message || T('خطای سرور')) };
    return body.data;
  }
  // One automatic retry when an answer could not be read or the server failed; never for budget, rate or cancel.
  const RETRY = new Set(["invalid_json", "server_error", "network", "api_error"]);
  async function askRetry(prompt, opts = {}) {
    try { return await ask(prompt, opts); }
    catch (e) {
      if (!RETRY.has(e && e.code) || (opts.signal && opts.signal.aborted)) throw e;
      await new Promise((r) => setTimeout(r, 2000));
      return ask(prompt, opts);
    }
  }
  const sample = Object.assign((input, opts) => askRetry(input, opts).then((d) => ({ text: JSON.stringify(d), truncated: false })), { json: askRetry });

  document.addEventListener("DOMContentLoaded", loadConfig);

  const caps = { db, user, downloads, sample };
  window.claude = { use: async (name) => caps[name] ?? null };
})();
