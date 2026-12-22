// Connects the app to your own Cloudflare Worker. Nothing private is kept in this file.
(() => {
  const S = "moneyplan.session", C = "moneyplan.cache", N = "moneyplan.name";
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const put = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  let ses = get(S), open, waiting = new Promise((r) => (open = r));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function call(path, o = {}) {
    let r;
    try { r = await fetch(ses.url + "/api/" + path, { ...o, headers: { authorization: "Bearer " + ses.token, ...(o.headers || {}) } }); }
    catch { throw { code: "unavailable", message: "You seem to be offline." }; }
    const d = await r.json().catch(() => ({}));
    if (r.status === 401) { put(S, null); login("Please sign in again."); throw { code: "revoked", message: "Please sign in again." }; }
    if (!r.ok) throw { code: r.status === 429 ? "rate_limited" : "failed", status: r.status, message: typeof d.error === "string" ? d.error : d.error?.message || "Something went wrong.", bank: d.bank };
    return d;
  }

  /* ---------- Sign in ---------- */
  function login(msg = "") {
    if (document.getElementById("login")) return;
    const el = document.createElement("div");
    el.id = "login";
    el.innerHTML = `<form><img src="icon-192.png" alt="" width="76" height="76"><h1>Money plan</h1><p>Sign in once on each device.</p><p class="m" role="alert"></p>
      <label for="lg-n">First name<input id="lg-n" autocomplete="given-name"></label>
      <label for="lg-u">Worker address<input id="lg-u" name="username" autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="money-plan-bank.yourname.workers.dev" required></label>
      <label for="lg-k">APP_KEY<input id="lg-k" name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form>`;
    document.body.append(el);
    const f = el.querySelector("form"), m = el.querySelector(".m"), q = (i) => el.querySelector("#" + i);
    m.textContent = msg; q("lg-n").value = get(N) || ""; q("lg-u").value = (ses?.url || "").replace("https://", "");
    f.onsubmit = async (e) => {
      e.preventDefault();
      const b = f.querySelector("button"); b.disabled = true; m.textContent = "";
      try {
        const u = new URL("https://" + q("lg-u").value.trim().replace(/^https?:\/\//i, ""));
        if (!u.hostname.endsWith(".workers.dev")) throw { message: "Use the address that ends in .workers.dev." };
        const r = await fetch(u.origin + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: q("lg-k").value }) }).catch(() => { throw { message: "Could not reach that address. Check it, and make sure the new Worker code is deployed." }; });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw { message: typeof d.error === "string" ? d.error : "Sign in did not work." };
        ses = { url: u.origin, token: d.token }; put(S, ses); put(N, q("lg-n").value.trim());
        location.reload();
      } catch (x) { m.textContent = x.message?.startsWith?.("Failed to construct") ? "That address does not look right." : x.message || "Sign in did not work."; b.disabled = false; }
    };
  }
  window.moneyPlanSignOut = async () => { try { await call("logout", { method: "POST" }); } catch {} put(S, null); put(C, null); location.reload(); };

  /* ---------- Saved data ---------- */
  let docs = get(C) || {}, listener = null, busy = 0, got = false;
  const snap = (fromCache) => ({ empty: !Object.keys(docs).length, metadata: { fromCache }, docs: Object.entries(docs).map(([id, v]) => ({ id, data: () => v })) });
  const emit = (c) => listener?.(snap(c));
  async function refresh() {
    if (busy) return;
    const d = await call("docs");
    if (busy) return;
    docs = {}; for (const r of d.docs) { try { docs[r.id] = JSON.parse(r.body); } catch {} }
    got = true; put(C, docs); emit(false);
  }
  async function pull() { for (let i = 0; !got; i++) { try { await refresh(); } catch (e) { if (e.code === "revoked") return; await sleep(Math.min(30000, 2000 * 2 ** i)); } } }
  async function save(id, v) {
    busy++; const before = docs[id];
    if (v) docs[id] = v; else delete docs[id];
    try { for (let i = 0; ; i++) { try { await call("docs/" + id, v ? { method: "PUT", body: JSON.stringify(v) } : { method: "DELETE" }); break; } catch (e) { if (i > 1 || (e.code !== "unavailable" && !(e.status >= 500))) throw e; await sleep(800 * (i + 1)); } } put(C, docs); }
    catch (e) { if (before) docs[id] = before; else delete docs[id]; setTimeout(() => emit(false), 0); throw e; }
    finally { busy--; }
  }
  const db = { collection: () => ({ doc: (id) => ({ set: (v) => save(id, v), delete: () => save(id, null) }), onSnapshot: (f) => { listener = f; if (Object.keys(docs).length) setTimeout(() => emit(!got), 0); pull(); return () => (listener = null); } }) };
  document.addEventListener("visibilitychange", () => { if (!document.hidden && got) refresh().catch(() => {}); });

  /* ---------- Claude, bank, files ---------- */
  async function small(b) {
    const u = URL.createObjectURL(b);
    try {
      const i = new Image(); i.src = u; await i.decode();
      const k = Math.min(1, 1500 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k)); c.getContext("2d").drawImage(i, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.85).split(",")[1];
    } finally { URL.revokeObjectURL(u); }
  }
  async function sample(input, o = {}) {
    const messages = typeof input === "string" ? [{ role: "user", content: input }] : input.map((m) => ({ ...m }));
    if (o.images?.length) { const last = messages.at(-1); last.content = [...(await Promise.all(o.images.map(async (b) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await small(b) } })))), { type: "text", text: last.content }]; }
    let d;
    try { d = await call("ai", { method: "POST", signal: o.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 8000, messages }) }); }
    catch (e) { if (o.signal?.aborted) throw { code: "cancelled", message: "Stopped." }; throw { ...e, own: 1, text: e.message }; }
    const text = (d.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
    if (!text) throw { code: "empty", own: 1, message: "No answer came back. Try asking another way.", text: "No answer came back. Try asking another way." };
    o.onText?.({ text, delta: text });
    return { text, truncated: d.stop_reason === "max_tokens" };
  }
  sample.json = async (i, o) => { const { text } = await sample(i, o), a = text.search(/[{[]/), z = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]")); return JSON.parse(text.slice(a, z + 1)); };
  let ai = null; const me = () => (ai ||= call("me").catch(() => { ai = null; return {}; }));
  sample.limits = async () => ({ images: !!(await me()).ai });
  const caps = {
    db, sample,
    user: { id: async () => "me", profiles: async () => ({ me: { name: get(N) || "" } }) },
    mcp: { callTool: async (_s, _t, i) => { try { return { payload: await call("bank?days=" + (i?.days || 14)) }; } catch (e) { throw { code: e.bank ? "tool_error" : e.code, message: e.message }; } } },
    assets: { upload: (b, o) => call("file", { method: "POST", headers: { "content-type": o?.type || b.type }, body: b }), delete: (id) => call("file/" + id, { method: "DELETE" }) },
  };
  window.claude = { use: async (n) => { await waiting; return caps[n] || null; } };

  // Saved receipts open through short-lived links
  new MutationObserver(() => {
    for (const el of document.querySelectorAll("[data-file]")) {
      const id = el.dataset.file; el.removeAttribute("data-file");
      call("link/" + id).then(({ url }) => { el[el.tagName === "IMG" ? "src" : "href"] = url; }).catch(() => { if (el.tagName === "IMG") el.alt = "The file could not be opened right now."; });
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  addEventListener("DOMContentLoaded", () => (ses?.token ? open() : login()));
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
