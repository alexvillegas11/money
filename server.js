// Connects the app to your own Cloudflare Worker. Nothing private is kept in this file.
(() => {
  // This phone remembers only where your server is and which passkey to ask for. The key that opens your data lives in memory and is gone when the app locks.
  const K = "moneyplan.device";
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const put = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };
  const old = get("moneyplan.session"), oldName = get("moneyplan.name");
  for (const k of ["moneyplan.session", "moneyplan.cache", "moneyplan.name"]) put(k, null); // left by the version without a lock
  let dev = get(K) || {}, token = "", open, isOpen = false, waiting = new Promise((r) => (open = r));
  if (!dev.url && old?.url) dev = { url: old.url, name: oldName || "" };
  if (dev.name) dev.name = dev.name.charAt(0).toUpperCase() + dev.name.slice(1);
  const keep = (o) => { dev = { ...dev, ...o }; put(K, dev); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const to64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const un64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

  async function call(path, o = {}) {
    let r;
    try { r = await fetch(dev.url + "/api/" + path, { ...o, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(o.headers || {}) } }); }
    catch { throw { code: "unavailable", message: "Could not reach your server. Check your internet connection." }; }
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && isOpen) { location.reload(); throw { code: "revoked", message: "Please unlock the app again." }; }
    if (!r.ok) throw { code: r.status === 429 ? "rate_limited" : "failed", status: r.status, message: typeof d.error === "string" ? d.error : d.error?.message || "Something went wrong.", bank: d.bank };
    return d;
  }
  const send = (path, body) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  // The password itself never leaves this device, only a scrambled form of it
  async function scramble(user, pass) {
    const e = new TextEncoder(), k = await crypto.subtle.importKey("raw", e.encode(pass.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
    const b = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: e.encode("money-plan|" + user.trim().toLowerCase()), iterations: 400000 }, k, 256);
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  const canFace = async () => { try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; } };
  async function faceOn() {
    const { challenge } = await send("face-new");
    const c = await navigator.credentials.create({ publicKey: { challenge: un64(challenge), rp: { name: "Stack", id: location.hostname }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: dev.user || "Stack", displayName: dev.user || "Stack" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" }, attestation: "none", timeout: 60000 } });
    const id = to64(c.rawId);
    await send("face-add", { id, pub: to64(c.response.getPublicKey()), alg: c.response.getPublicKeyAlgorithm(), client: to64(c.response.clientDataJSON) });
    keep({ face: id });
  }
  async function faceIn() {
    const { challenge } = await send("face-start");
    const c = await navigator.credentials.get({ publicKey: { challenge: un64(challenge), rpId: location.hostname, allowCredentials: [{ type: "public-key", id: un64(dev.face), transports: ["internal"] }], userVerification: "required", timeout: 60000 } });
    try {
      token = (await send("face-login", { id: to64(c.rawId), client: to64(c.response.clientDataJSON), auth: to64(c.response.authenticatorData), sig: to64(c.response.signature) })).token;
    } catch (x) { if (x.status !== 401) throw x; keep({ face: null }); trying = false; byPassword().say(x.message); return new Promise(() => {}); }
  }

  /* ---------- Lock and sign-in screens ---------- */
  let trying = false;
  function screen(title, sub, body, submit) {
    document.getElementById("login")?.remove();
    const el = document.createElement("div"); el.id = "login";
    el.innerHTML = `<div class="top"><img src="icon-192.png" alt="" width="58" height="58"><b>Stack</b></div><form>${title ? `<h1>${esc(title)}</h1>` : ""}${sub ? `<p>${esc(sub)}</p>` : ""}<p class="m" role="alert"></p>${body}</form>`;
    document.body.append(el);
    const f = el.querySelector("form"), say = (t) => { el.querySelector(".m").textContent = t || ""; };
    const run = async (fn) => {
      if (trying) return; trying = true; say(); for (const b of f.querySelectorAll("button")) b.disabled = true;
      try { await fn(); } catch (x) { say(x?.name === "NotAllowedError" || x?.name === "AbortError" ? "Face ID was canceled or did not finish. Try again." : x?.message || "That did not work. Try again."); }
      finally { trying = false; for (const b of f.querySelectorAll("button")) b.disabled = false; }
    };
    f.onsubmit = (e) => { e.preventDefault(); if (submit) run(() => submit(Object.fromEntries(new FormData(f)))); };
    for (const b of f.querySelectorAll("[data-go]")) b.onclick = () => b.dataset.wait ? run(goes[b.dataset.go]) : goes[b.dataset.go]();
    return { el, run, say };
  }
  const field = (n, l, a) => `<label for="lg-${n}">${l}<input id="lg-${n}" name="${n}" ${a}></label>`;
  const plain = 'autocapitalize="off" autocorrect="off" spellcheck="false"', where = () => field("url", "Worker address", `${plain} required placeholder="money-plan-bank.yourname.workers.dev" value="${esc((dev.url || "").replace("https://", ""))}"`);
  const server = (v) => { let u; try { u = new URL("https://" + v.trim().replace(/^https?:\/\//i, "")); } catch {} if (!u?.hostname.endsWith(".workers.dev")) throw { message: "Use the address that ends in .workers.dev." }; dev.url = u.origin; };
  function enter() { document.getElementById("login")?.remove(); isOpen = true; seen = Date.now(); open(); }
  async function offerFace() { if (dev.face || !(await canFace())) return enter(); screen("Unlock with Face ID", "Use Face ID, or your phone's own unlock method, each time you open the app.", '<button type="button" class="in" data-go="faceOn" data-wait="1">Turn on Face ID</button><button type="button" class="q" data-go="enter">Not now</button>'); }
  const mask = (u) => u.slice(0, Math.max(2, Math.min(5, u.length - 3))) + "****";
  // The main sign-in page. It shows a masked username once this phone knows it.
  function byPassword() {
    const known = dev.user;
    return screen("", "", (known
      ? `<div class="who"><span>Username<b>${esc(mask(dev.user))}</b></span><button type="button" class="q" data-go="other" aria-label="Use a different username"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button></div><input class="hide" name="username" autocomplete="username" tabindex="-1" aria-hidden="true" readonly value="${esc(dev.user)}">`
      : (dev.url ? "" : where()) + field("username", "Username", `autocomplete="username" ${plain} required`))
      + field("password", "Password", 'type="password" autocomplete="current-password" required')
      + (dev.face && known ? '<button type="button" class="q face" data-go="face" data-wait="1">Use Face ID</button>' : "")
      + `<button class="in">Log in</button><div class="links"><button type="button" class="q" data-go="byKey">Forgot password</button><button type="button" class="q" data-go="byKey">First-time setup</button></div>`,
      async (v) => { if (v.url) server(v.url); token = (await send("login", { user: v.username, pass: await scramble(v.username, v.password) })).token; keep({ user: v.username.trim() }); await offerFace(); });
  }
  function byKey() {
    screen("Set up your login", "Enter your APP_KEY once. It proves this server is yours.", field("first", "First name", `autocomplete="given-name" value="${esc(dev.name || "")}"`) + where() + field("key", "APP_KEY", `type="password" autocomplete="off" required`) + '<button class="in">Continue</button><button type="button" class="q" data-go="byPassword">I already have a username</button>',
      async (v) => { server(v.url); token = (await send("login", { key: v.key })).token; const n = v.first.trim(); dev.name = n.charAt(0).toUpperCase() + n.slice(1); create(); });
  }
  function create() {
    screen("Pick a username and password", "You'll use these if Face ID isn't available.", field("username", "Username", `autocomplete="username" ${plain} minlength="3" required`) + field("password", "Password, at least 10 characters", 'type="password" autocomplete="new-password" minlength="10" required') + field("again", "Password again", 'type="password" autocomplete="new-password" required') + '<button class="in">Save</button>',
      async (v) => {
        if (v.username.trim().length < 3) throw { message: "Use at least 3 characters for your username." };
        if (v.password.length < 10) throw { message: "Use at least 10 characters for your password." };
        if (v.password !== v.again) throw { message: "The two passwords don't match." };
        await send("account", { user: v.username, pass: await scramble(v.username, v.password) }); keep({ user: v.username.trim(), face: null }); await offerFace();
      });
  }
  const locked = () => (dev.user && dev.url ? byPassword() : byKey());
  const goes = { other: () => { keep({ user: null, face: null }); byPassword(); }, enter, byPassword, byKey, locked, face: async () => { await faceIn(); enter(); }, faceOn: async () => { await faceOn(); isOpen ? security() : enter(); }, faceOff: async () => { await send("face-off", { id: dev.face }); keep({ face: null }); security(); }, lock: () => lock(), done: () => document.getElementById("login")?.remove(), out: () => window.moneyPlanSignOut() };

  /* ---------- Locking ---------- */
  let seen = Date.now(), away = 0;
  const limit = () => (dev.wait ?? 1) * 60000;
  async function lock() { for (let i = 0; busy && i < 20; i++) await sleep(250); try { await Promise.race([send("logout"), sleep(1500)]); } catch {} token = ""; location.reload(); }
  document.addEventListener("visibilitychange", () => {
    const h = document.documentElement;
    if (document.hidden) { if (isOpen) { away = Date.now(); h.classList.add("covered"); } return; }
    if (isOpen && away && Date.now() - away >= limit()) return location.reload();
    away = 0; seen = Date.now(); h.classList.remove("covered");
  });
  addEventListener("pageshow", (e) => { if (e.persisted && isOpen && away && Date.now() - away >= limit()) location.reload(); });
  for (const t of ["pointerdown", "keydown", "scroll"]) addEventListener(t, () => (seen = Date.now()), { passive: true, capture: true });
  setInterval(() => { if (isOpen && !document.hidden && Date.now() - seen > 5 * 60000) lock(); }, 10000);

  async function security() {
    const can = await canFace();
    const s = screen("Security", "", `<label for="lg-wait">Lock when I leave the app<select id="lg-wait">${[[0, "Right away"], [1, "After 1 minute"], [5, "After 5 minutes"]].map(([v, t]) => `<option value="${v}"${v === (dev.wait ?? 1) ? " selected" : ""}>${t}</option>`).join("")}</select></label><p style="font-size:14px;margin-top:8px">It also locks after 5 minutes without a tap.</p>${dev.face ? `<label for="lg-auto">When I open the app<select id="lg-auto"><option value="">Show the sign-in page</option><option value="1"${dev.auto ? " selected" : ""}>Ask for Face ID right away</option></select></label>` : ""}${dev.face ? '<button type="button" class="in" data-go="faceOff" data-wait="1">Turn off Face ID</button>' : can ? '<button type="button" class="in" data-go="faceOn" data-wait="1">Turn on Face ID</button>' : ""}<button type="button" class="q" data-go="lock">Lock now</button><button type="button" class="q" data-go="out">Remove this phone</button><button type="button" class="q" data-go="done">Done</button>`);
    const au = s.el.querySelector("#lg-auto"); if (au) au.onchange = () => keep({ auto: !!au.value });
    s.el.querySelector("#lg-wait").onchange = (e) => keep({ wait: Number(e.target.value) });
  }
  window.moneyPlanSecurity = security;
  /* ---------- Notifications ---------- */
  const worker = () => Promise.race([navigator.serviceWorker.ready, sleep(5000).then(() => { throw { message: "The app is still setting up. Close it, open it again and retry." }; })]);
  window.moneyPlanPush = {
    async state() {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return { can: false };
      const s = await (await worker()).pushManager.getSubscription().catch(() => null), k = await call("push-key").catch(() => ({}));
      return { can: true, on: !!s && Notification.permission === "granted", blocked: Notification.permission === "denied", cron: k.cron };
    },
    async on() {
      if ((await Notification.requestPermission()) !== "granted") throw { message: "Notifications are blocked. Allow them for this app in your iPhone's Settings, under Notifications." };
      const { key } = await call("push-key"), r = await worker(), was = await r.pushManager.getSubscription();
      if (was) await was.unsubscribe();
      await send("push-on", (await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: un64(key) })).toJSON());
    },
    async off() { const s = await (await worker()).pushManager.getSubscription(); if (s) { await send("push-off", { endpoint: s.endpoint }); await s.unsubscribe(); } },
    test: () => send("push-test"),
  };
  window.moneyPlanLink = { state: () => call("plaid"), start: () => send("plaid-start"), done: () => send("plaid-done"), remove: (id) => send("plaid-remove", { id }) };
  window.moneyPlanSignOut = async () => { try { await Promise.race([window.moneyPlanPush.off(), sleep(3000)]); } catch {} try { if (dev.face) await send("face-off", { id: dev.face }); await send("logout"); } catch {} put(K, null); location.reload(); };

  /* ---------- Saved data ---------- */
  let docs = {}, listener = null, busy = 0, got = false;
  const snap = (fromCache) => ({ empty: !Object.keys(docs).length, metadata: { fromCache }, docs: Object.entries(docs).map(([id, v]) => ({ id, data: () => v })) });
  const emit = (c) => listener?.(snap(c));
  async function refresh() {
    if (busy) return;
    const d = await call("docs");
    if (busy) return;
    docs = {}; for (const r of d.docs) { try { docs[r.id] = JSON.parse(r.body); } catch {} }
    got = true; emit(false);
  }
  async function pull() { for (let i = 0; !got; i++) { try { await refresh(); } catch (e) { if (e.code === "revoked") return; await sleep(Math.min(30000, 2000 * 2 ** i)); } } }
  async function save(id, v) {
    busy++; const before = docs[id];
    if (v) docs[id] = v; else delete docs[id];
    try { for (let i = 0; ; i++) { try { await call("docs/" + id, v ? { method: "PUT", body: JSON.stringify(v) } : { method: "DELETE" }); break; } catch (e) { if (i > 1 || (e.code !== "unavailable" && !(e.status >= 500))) throw e; await sleep(800 * (i + 1)); } } }
    catch (e) { if (before) docs[id] = before; else delete docs[id]; setTimeout(() => emit(false), 0); throw e; }
    finally { busy--; }
  }
  const db = { collection: () => ({ doc: (id) => ({ set: (v) => save(id, v), delete: () => save(id, null) }), onSnapshot: (f) => { listener = f; if (Object.keys(docs).length) setTimeout(() => emit(!got), 0); pull(); return () => (listener = null); } }) };
  document.addEventListener("visibilitychange", () => { if (!document.hidden && got) refresh().catch(() => {}); });

  /* ---------- Claude, bank, files ---------- */
  const b64 = (b) => new Promise((y, n) => { const r = new FileReader(); r.onload = () => y(String(r.result).split(",")[1]); r.onerror = () => n({ own: 1, message: "That file could not be opened." }); r.readAsDataURL(b); });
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
    if (o.docs?.length) { const last = messages.at(-1), had = Array.isArray(last.content) ? last.content : [{ type: "text", text: last.content }]; last.content = [...(await Promise.all(o.docs.map(async (b) => ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: await b64(b) } })))), ...had]; }
    let d;
    try { d = await call("ai", { method: "POST", signal: o.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: o.max || 8000, messages }) }); }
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
    user: { id: async () => "me", profiles: async () => ({ me: { name: dev.name || "" } }) },
    mcp: { callTool: async (_s, _t, i) => { try { return { payload: await call("bank?days=" + (i?.days || 14) + (i?.fresh ? "&fresh=1" : "")) }; } catch (e) { throw { code: e.bank ? "tool_error" : e.code, message: e.message }; } } },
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

  addEventListener("DOMContentLoaded", () => {
    const s = locked();
    // Off unless chosen under Security, because the phone shows its own passkey sheet first
    if (s && dev.face && dev.auto) faceIn().then(enter, (x) => { if (x?.message && x.code) s.say(x.message); });
  });
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
