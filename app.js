(() => {
  const STORAGE = "dorm-clean-v3";
  const DEFAULT_NAMES = ["萨比热", "洪乐菲", "任茹茹", "胡静可欣"];
  const BED_LABELS = ["1床", "2床", "3床", "4床"];
  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const ROLE_LABELS = [
    "本周周二扫拖",
    "本周周五扫拖",
    "值日 · 周一三五",
    "值日 · 周二四六",
  ];
  const KIT_ITEMS = [
    { id: "toilet", label: "厕所", hint: "刷一下，别有异味黄渍" },
    { id: "drain", label: "地漏", hint: "清理干净，不能有头发" },
    { id: "sink", label: "水槽", hint: "捞干净，不能有头发残渣" },
  ];
  const TRASH_ITEMS = [
    { id: "trashToilet", label: "厕所垃圾", hint: "过半或有味道就倒" },
    { id: "trashPublic", label: "公共垃圾桶", hint: "过半或有味道就倒" },
  ];
  const DUTY_ITEMS = KIT_ITEMS.concat(TRASH_ITEMS);
  const PET_BY_NAME = {
    萨比热: "🐰",
    撒比热: "🐰",
    洪乐菲: "🐵",
    洪乐飞: "🐵",
    任茹茹: "🐷",
    胡静可欣: "🦊",
  };
  const PET_BY_INDEX = ["🐰", "🐵", "🐷", "🦊"];

  const $ = (id) => document.getElementById(id);
  const views = {
    today: $("view-today"),
    week: $("view-week"),
    rules: $("view-rules"),
    setup: $("view-setup"),
  };

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE);
      if (!raw) return baseState();
      const saved = { ...baseState(), ...JSON.parse(raw) };
      if ((saved.names || []).join(",") === "甲,乙,丙,丁") {
        saved.names = [...DEFAULT_NAMES];
        saved.onboarded = true;
      }
      if (!saved.dutyDone) saved.dutyDone = {};
      if (!saved.dutyChecks) saved.dutyChecks = {};
      if (!saved.kitCopied) saved.kitCopied = {};
      if (!saved.sweepPunch) saved.sweepPunch = {};
      if (!saved.log) saved.log = [];
      if (saved.me >= 0 && saved.meLocked == null) saved.meLocked = true;
      Object.keys(saved.kitDone || {}).forEach((ymd) => {
        if (saved.kitDone[ymd] && !saved.dutyDone[ymd]) {
          saved.dutyDone[ymd] = { at: Date.now(), person: -1 };
        }
      });
      Object.keys(saved.sweepDone || {}).forEach((ymd) => {
        if (saved.sweepDone[ymd] && !saved.sweepPunch[ymd]) {
          saved.sweepPunch[ymd] = { at: Date.now(), person: -1 };
        }
      });
      return saved;
    } catch {
      return baseState();
    }
  }

  function baseState() {
    const today = shanghaiNow();
    return {
      names: [...DEFAULT_NAMES],
      me: -1,
      week0: mondayOf(today.ymd),
      onboarded: true,
      theme: "system",
      sound: true,
      meLocked: false,
      kitDone: {},
      trashMsg: {},
      sweepDone: {},
      dutyDone: {},
      dutyChecks: {},
      kitCopied: {},
      sweepPunch: {},
      log: [],
      dayDuty: {},
    };
  }

  let state = load();
  applyTheme();
  let pushing = false;
  let pushAgain = false;
  let dirtyUntil = 0;
  let attendBack = 0;
  let editingNames = false;

  function saveLocal() {
    localStorage.setItem(STORAGE, JSON.stringify(state));
  }

  let serverHasWeek0 = false;

  function stampOf(blob) {
    return blob && typeof blob === "object" ? blob._at || 0 : 0;
  }

  function mergeMap(local, remote) {
    const out = { ...(remote || {}) };
    Object.entries(local || {}).forEach(([key, val]) => {
      const prev = out[key];
      if (!prev || stampOf(val) >= stampOf(prev)) {
        if (val && val._deleted) delete out[key];
        else out[key] = val;
      }
    });
    Object.keys(out).forEach((key) => {
      if (out[key] && out[key]._deleted) delete out[key];
    });
    return out;
  }

  function sharedPayload() {
    const payload = {
      names: state.names,
      dutyDone: state.dutyDone,
      dutyChecks: state.dutyChecks,
      kitCopied: state.kitCopied,
      sweepPunch: state.sweepPunch,
      dayDuty: state.dayDuty,
      log: state.log,
    };
    if (!serverHasWeek0) payload.week0 = state.week0;
    return payload;
  }

  function applyShared(remote) {
    if (Array.isArray(remote.names) && remote.names.length === 4) state.names = remote.names;
    if (remote.week0) {
      state.week0 = remote.week0;
      serverHasWeek0 = true;
    }
    state.dutyDone = mergeMap(state.dutyDone, remote.dutyDone);
    state.dutyChecks = mergeMap(state.dutyChecks, remote.dutyChecks);
    state.kitCopied = mergeMap(state.kitCopied, remote.kitCopied);
    state.sweepPunch = mergeMap(state.sweepPunch, remote.sweepPunch);
    state.dayDuty = mergeMap(state.dayDuty, remote.dayDuty);
    if (Array.isArray(remote.log)) {
      const seen = new Set();
      const merged = [];
      [...remote.log, ...(state.log || [])].forEach((item) => {
        if (!item || typeof item !== "object") return;
        const sig = `${item.ymd}|${item.kind}|${item.at}|${item.person}`;
        if (seen.has(sig)) return;
        seen.add(sig);
        merged.push(item);
      });
      state.log = merged.sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 40);
    }
  }

  function save() {
    dirtyUntil = Date.now() + 2500;
    saveLocal();
    pushShared();
  }

  async function pushShared() {
    if (pushing) {
      pushAgain = true;
      return;
    }
    pushing = true;
    try {
      await fetch("/api/room", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sharedPayload()),
      });
    } catch {
      /* offline: local still holds it */
    }
    pushing = false;
    if (pushAgain) {
      pushAgain = false;
      pushShared();
    }
  }

  async function pullShared() {
    if (Date.now() < dirtyUntil) return;
    try {
      const r = await fetch("/api/room", { cache: "no-store" });
      if (!r.ok) return;
      const remote = await r.json();
      if (!remote || !Array.isArray(remote.names)) return;
      if (remote.week0) serverHasWeek0 = true;
      applyShared(remote);
      saveLocal();
      updateMeChip();
      refresh();
    } catch {
      /* first visit or offline */
    }
  }

  function shanghaiNow(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type).value;
    const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return {
      y: +get("year"),
      m: +get("month"),
      d: +get("day"),
      weekday: map[get("weekday")],
      hour: +get("hour"),
      minute: +get("minute"),
      ymd: `${get("year")}-${get("month")}-${get("day")}`,
    };
  }

  function ymdToWeekday(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d, 4, 0, 0)).getUTCDay();
  }

  function addDays(ymd, n) {
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 4, 0, 0));
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
  }

  function mondayOf(ymd) {
    const wd = ymdToWeekday(ymd);
    const back = wd === 0 ? 6 : wd - 1;
    return addDays(ymd, -back);
  }

  function weekIndex(monday) {
    const a = Date.UTC(...state.week0.split("-").map(Number).map((v, i) => (i === 1 ? v - 1 : v)));
    const b = Date.UTC(...monday.split("-").map(Number).map((v, i) => (i === 1 ? v - 1 : v)));
    return Math.floor((b - a) / (7 * 86400000));
  }

  function formatCN(ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    return `${m}月${d}日`;
  }

  function nameOf(i) {
    return state.names[i] || DEFAULT_NAMES[i] || "未命名";
  }

  function petOf(i) {
    const n = nameOf(i);
    return PET_BY_NAME[n] || PET_BY_INDEX[i] || "🐰";
  }

  function burstHearts(el) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rect = el.getBoundingClientRect();
    const marks = ["💗", "💕", "💖", "💗", "💕", "💗"];
    marks.forEach((mark, i) => {
      const h = document.createElement("span");
      h.className = "heart-fly";
      h.textContent = mark;
      h.style.left = rect.left + rect.width * 0.35 + (Math.random() * 36 - 10) + "px";
      h.style.top = rect.top + 6 + "px";
      h.style.setProperty("--dx", Math.random() * 50 - 25 + "px");
      h.style.setProperty("--delay", i * 45 + "ms");
      h.style.setProperty("--sc", String(0.75 + Math.random() * 0.55));
      document.body.appendChild(h);
      h.addEventListener("animationend", () => h.remove());
    });
  }

  function roster(w) {
    const rot = ((w % 4) + 4) % 4;
    const order = [0, 1, 2, 3].map((i) => (i + rot) % 4);
    return {
      tueSweep: order[0],
      friSweep: order[1],
      dutyA: order[2],
      dutyB: order[3],
      order,
    };
  }

  function dutyIndex(r, weekday, ymd) {
    if (ymd && state.dayDuty[ymd] != null) return state.dayDuty[ymd];
    if (weekday === 0) return null;
    return weekday % 2 === 1 ? r.dutyA : r.dutyB;
  }

  function sweepIndex(r, weekday) {
    if (weekday === 2) return r.tueSweep;
    if (weekday === 5) return r.friSweep;
    return null;
  }

  function inApp() {
    return typeof window.asteam?.rpc === "function";
  }

  function inWeChat() {
    return /MicroMessenger/i.test(navigator.userAgent || "");
  }

  function bridge(method, params = {}) {
    const r = JSON.parse(window.asteam.rpc(JSON.stringify({ method, params })));
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.result;
  }

  function copyExec(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.width = "1px";
    ta.style.height = "1px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  async function copyText(text) {
    try {
      if (inApp()) {
        bridge("device.writeClipboard", { text });
        return true;
      }
    } catch {
      /* fall through */
    }
    if (inWeChat()) return copyExec(text);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      /* fall through */
    }
    return copyExec(text);
  }

  async function shareText(text) {
    try {
      if (inApp()) {
        bridge("device.share", { text });
        return "share";
      }
      if (navigator.share) {
        await navigator.share({ text });
        return "share";
      }
    } catch {
      /* fall through */
    }
    const ok = await copyText(text);
    return ok ? "copy" : "fail";
  }

  function toast(msg) {
    const el = $("toast");
    el.hidden = false;
    el.textContent = msg;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => {
      el.hidden = true;
    }, 1800);
  }

  function cheer(msg) {
    const el = $("cheer");
    if (!el || !msg) return;
    el.hidden = false;
    el.textContent = msg;
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = "";
    clearTimeout(cheer._t);
    cheer._t = setTimeout(() => {
      el.hidden = true;
    }, 1800);
  }

  let audioCtx = null;
  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  }

  function sfxVolume() {
    if (state.sound === false) return 0;
    const hour = shanghaiNow().hour;
    return hour >= 22 || hour < 8 ? 0.018 : 0.042;
  }

  function playTone(freq, when, dur, vol) {
    const ctx = ensureAudio();
    if (!ctx || vol <= 0) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = "sine";
    osc.frequency.value = freq;
    filter.type = "lowpass";
    filter.frequency.value = 1800;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(vol, when + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(when);
    osc.stop(when + dur + 0.02);
  }

  function sfxCheck() {
    const ctx = ensureAudio();
    const vol = sfxVolume();
    if (!ctx || !vol) return;
    const t = ctx.currentTime;
    playTone(587.33, t, 0.09, vol);
    playTone(880, t + 0.055, 0.12, vol * 0.75);
  }

  function sfxDone() {
    const ctx = ensureAudio();
    const vol = sfxVolume();
    if (!ctx || !vol) return;
    const t = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      playTone(freq, t + i * 0.068, 0.16, vol * 0.85);
    });
  }

  function sfxOff() {
    const ctx = ensureAudio();
    const vol = sfxVolume();
    if (!ctx || !vol) return;
    playTone(392, ctx.currentTime, 0.07, vol * 0.55);
  }

  const CHEER_ITEM = {
    toilet: "厕所清爽一点了",
    drain: "头发拜拜",
    sink: "水槽干净啦",
    trashToilet: "厕所垃圾搞定",
    trashPublic: "公共桶看过了",
  };
  const REST_LINES = ["今天轮到躺平", "想看大家完成没，去考勤就好", "今晚没你的事"];

  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", state.theme);
    const dark =
      state.theme === "dark" ||
      (state.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.querySelector('meta[name="theme-color"]').setAttribute("content", dark ? "#2a1c22" : "#ff5d7a");
  }

  function setView(name) {
    Object.entries(views).forEach(([key, el]) => {
      const on = key === name;
      el.classList.toggle("hidden", !on);
      el.hidden = !on;
    });
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("on", btn.dataset.tab === name);
    });
    const titles = { today: "今天", week: "考勤", rules: "规则", setup: "我的" };
    $("top-title").textContent = titles[name];
    if (name === "today") renderToday();
    if (name === "week") {
      attendBack = 0;
      renderAttend();
    }
    if (name === "setup") renderSetup();
    window.scrollTo(0, 0);
  }

  function updateMeChip() {
    $("me-chip").classList.toggle("lock", !!(state.meLocked && state.me >= 0));
    $("me-chip-label").textContent = state.me >= 0 ? `${petOf(state.me)} ${nameOf(state.me)}` : "我是谁呀";
  }

  function fmtClock(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get("hour")}:${get("minute")}`;
  }

  function addLog(ymd, kind, person) {
    state.log.unshift({ ymd, kind, person, at: Date.now() });
    state.log = state.log.slice(0, 40);
  }

  function refresh() {
    const y = window.scrollY;
    if (!views.today.hidden) renderToday();
    if (!views.week.hidden) renderAttend();
    window.scrollTo(0, y);
  }

  function checksOf(ymd) {
    return state.dutyChecks[ymd] || {};
  }

  function countDone(ymd, items) {
    const c = checksOf(ymd);
    return items.filter((it) => c[it.id]).length;
  }

  function trashVal(c, id) {
    const v = c[id];
    if (v === true) return "dumped";
    if (v === "half" || v === "full" || v === "dumped") return v;
    return "";
  }

  function trashOk(v) {
    return v === true || v === "half" || v === "dumped";
  }

  function trashWord(v) {
    if (v === true || v === "dumped") return "已倒";
    if (v === "half") return "未过半";
    return "";
  }

  function countTrashOk(ymd) {
    const c = checksOf(ymd);
    return TRASH_ITEMS.filter((it) => trashOk(c[it.id])).length;
  }

  function allItemsDone(ymd) {
    const c = checksOf(ymd);
    return KIT_ITEMS.every((it) => c[it.id]) && TRASH_ITEMS.every((it) => trashOk(c[it.id]));
  }

  function remainDuty(ymd) {
    const c = checksOf(ymd);
    return (
      KIT_ITEMS.filter((it) => !c[it.id]).length +
      TRASH_ITEMS.filter((it) => !trashOk(c[it.id])).length
    );
  }

  function isDutyDone(ymd) {
    return allItemsDone(ymd);
  }

  function groupDutyMsg(ymd) {
    const c = checksOf(ymd);
    return `三件套完成✅\n完成，厕所垃圾${trashWord(c.trashToilet)}，公共垃圾${trashWord(c.trashPublic)}`;
  }

  function isSweepDone(ymd) {
    const x = state.sweepPunch[ymd];
    return !!(x && !x._deleted);
  }

  function toggleCheck(ymd, id) {
    const cur = { ...checksOf(ymd) };
    const wasAll = allItemsDone(ymd);
    cur[id] = !cur[id];
    cur._at = Date.now();
    state.dutyChecks[ymd] = cur;
    const nowAll = KIT_ITEMS.every((it) => cur[it.id]) && TRASH_ITEMS.every((it) => trashOk(cur[it.id]));
    const wd = ymdToWeekday(ymd);
    const who = dutyIndex(roster(weekIndex(mondayOf(ymd))), wd, ymd);

    if (nowAll && !wasAll) {
      state.dutyDone[ymd] = { at: Date.now(), person: who, _at: Date.now() };
      addLog(ymd, "duty", who);
      sfxDone();
    } else if (!nowAll && wasAll) {
      state.dutyDone[ymd] = { _deleted: true, _at: Date.now() };
    } else if (cur[id]) {
      sfxCheck();
      cheer(CHEER_ITEM[id] || "记下了");
    } else {
      sfxOff();
    }

    save();
    refresh();
    if (nowAll && !wasAll) onCopy(groupDutyMsg(ymd));
  }

  function setTrash(ymd, id, val) {
    const cur = { ...checksOf(ymd) };
    const wasAll = allItemsDone(ymd);
    cur[id] = val;
    cur._at = Date.now();
    state.dutyChecks[ymd] = cur;
    const nowAll = allItemsDone(ymd);
    const wd = ymdToWeekday(ymd);
    const who = dutyIndex(roster(weekIndex(mondayOf(ymd))), wd, ymd);

    if (nowAll && !wasAll) {
      state.dutyDone[ymd] = { at: Date.now(), person: who, _at: Date.now() };
      addLog(ymd, "duty", who);
      sfxDone();
    } else if (!nowAll && wasAll) {
      state.dutyDone[ymd] = { _deleted: true, _at: Date.now() };
    } else if (val === "full" && cur[id] === "full") {
      sfxOff();
      cheer("满了，去倒掉再点已倒");
    } else if (cur[id] === "half") {
      sfxCheck();
      cheer("这个还没满");
    } else if (cur[id] === "dumped") {
      sfxCheck();
      cheer("倒掉啦");
    } else {
      sfxOff();
    }

    save();
    refresh();
    if (nowAll && !wasAll) onCopy(groupDutyMsg(ymd));
  }

  function punchSweep(ymd, copyMsg) {
    const wd = ymdToWeekday(ymd);
    const who = sweepIndex(roster(weekIndex(mondayOf(ymd))), wd);
    const person = who != null ? who : -1;
    state.sweepPunch[ymd] = { at: Date.now(), person, _at: Date.now() };
    addLog(ymd, "sweep", person);
    save();
    if (copyMsg) onCopy("完成");
    else toast("扫拖已记");
    refresh();
  }

  function openSwap(ymd) {
    const choices = state.names
      .map((n, i) => `<button type="button" class="choice" data-act="set-duty" data-ymd="${ymd}" data-i="${i}">改成 ${esc(n)}</button>`)
      .join("");
    openDialog(
      "这天换班",
      `<p class="muted">只改 ${formatCN(ymd)} 的值日。有事提前换，别直接放着。</p>${choices}<button type="button" class="choice" data-act="clear-duty" data-ymd="${ymd}">恢复按规则</button>`
    );
  }

  function weekDutyStats(monday) {
    const now = shanghaiNow();
    const r = roster(weekIndex(monday));
    let need = 0;
    let done = 0;
    const dots = [];
    for (let i = 0; i < 6; i++) {
      const ymd = addDays(monday, i);
      const wd = ymdToWeekday(ymd);
      need += 1;
      const punched = isDutyDone(ymd);
      if (punched) done += 1;
      let cls = "";
      if (punched) cls = "done";
      else if (ymd === now.ymd) cls = "now";
      else if (ymd < now.ymd) cls = "miss";
      dots.push({ ymd, wd, cls, who: dutyIndex(r, wd, ymd) });
    }
    const tue = addDays(monday, 1);
    const fri = addDays(monday, 4);
    let sweepNeed = 2;
    let sweepDone = (isSweepDone(tue) ? 1 : 0) + (isSweepDone(fri) ? 1 : 0);
    return { need, done, dots, sweepNeed, sweepDone, tue, fri, r };
  }

  function yesterdayMiss() {
    const yest = addDays(shanghaiNow().ymd, -1);
    const wd = ymdToWeekday(yest);
    if (wd === 0) return null;
    if (isDutyDone(yest)) return null;
    const r = roster(weekIndex(mondayOf(yest)));
    const who = dutyIndex(r, wd, yest);
    return { ymd: yest, who };
  }

  function faceOf(cls) {
    if (cls === "done") return "🥰";
    if (cls === "miss" || cls === "now") return "👿";
    return "";
  }

  function checkRow(ymd, it) {
    const on = !!checksOf(ymd)[it.id];
    return `
      <button type="button" class="item ${on ? "on" : ""}" data-act="toggle" data-ymd="${ymd}" data-id="${it.id}">
        <span class="box">${on ? "✓" : ""}</span>
        <span class="txt">
          <b>${esc(it.label)}</b>
          <span>${esc(it.hint)}</span>
        </span>
      </button>
    `;
  }

  function trashJudge(ymd, it) {
    const v = trashVal(checksOf(ymd), it.id);
    return `
      <div class="judge ${v === "full" ? "warn" : v ? "on" : ""}">
        <p class="judge-title">${esc(it.label)}</p>
        <div class="seg">
          <button type="button" class="seg-btn ${v === "half" ? "on" : ""}" data-act="trash" data-ymd="${ymd}" data-id="${it.id}" data-val="half">未过半</button>
          <button type="button" class="seg-btn ${v === "full" ? "on warn" : ""}" data-act="trash" data-ymd="${ymd}" data-id="${it.id}" data-val="full">已经满了</button>
        </div>
        ${
          v === "full"
            ? `<p class="warn-text">满了就去倒，倒完再点已倒</p>
               <button type="button" class="btn" data-act="trash" data-ymd="${ymd}" data-id="${it.id}" data-val="dumped">已倒</button>`
            : ""
        }
        ${v === "dumped" ? `<p class="ok-text">已倒 🥰 可以改成未过半</p>` : ""}
      </div>
    `;
  }

  function dutyChecklist(ymd) {
    const kitN = countDone(ymd, KIT_ITEMS);
    const trashN = countTrashOk(ymd);
    const punched = isDutyDone(ymd);
    return `
      <div class="block">
        <h3>三件套 ${kitN}/3</h3>
        <div class="bar">${KIT_ITEMS.map((it) => `<i class="${checksOf(ymd)[it.id] ? "on" : ""}"></i>`).join("")}</div>
        ${KIT_ITEMS.map((it) => checkRow(ymd, it)).join("")}
      </div>
      <div class="block">
        <h3>垃圾判断 ${trashN}/2</h3>
        <div class="bar">${TRASH_ITEMS.map((it) => `<i class="${trashOk(checksOf(ymd)[it.id]) ? "on" : ""}"></i>`).join("")}</div>
        ${TRASH_ITEMS.map((it) => trashJudge(ymd, it)).join("")}
      </div>
      ${
        punched
          ? `<div class="copy-card">
              <p>🥰 可以发群了</p>
              <pre>${esc(groupDutyMsg(ymd))}</pre>
              <button type="button" class="btn" data-act="copy-duty" data-ymd="${ymd}">复制这两句</button>
            </div>`
          : ""
      }
    `;
  }

  function renderToday() {
    const now = shanghaiNow();
    const monday = mondayOf(now.ymd);
    const w = weekIndex(monday);
    const r = roster(w);
    const duty = dutyIndex(r, now.weekday, now.ymd);
    const sweep = sweepIndex(r, now.weekday);
    const me = state.me;
    const iAmDuty = me >= 0 && duty === me;
    const iAmSweep = me >= 0 && sweep === me;
    const iAmTueSweep = me >= 0 && r.tueSweep === me;
    const iAmFriSweep = me >= 0 && r.friSweep === me;
    const tueKey = addDays(monday, 1);
    const friKey = addDays(monday, 4);
    const sundayCatchup =
      now.weekday === 0 && ((iAmTueSweep && !isSweepDone(tueKey)) || (iAmFriSweep && !isSweepDone(friKey)));
    const miss = yesterdayMiss();
    const myYesterday = miss && miss.who === me;

    if (me < 0) {
      views.today.innerHTML = `
        <article class="hero">
          <p class="big">🥺</p>
          <p class="kicker">${WEEKDAYS[now.weekday]} ${formatCN(now.ymd)}</p>
          <h2>先选你是谁呀</h2>
          <p class="status muted">选好了才显示你今天的任务</p>
        </article>
        <button type="button" class="btn" data-act="open-me">我是谁呀</button>
      `;
      return;
    }

    let face = "🥺";
    let headline = "今天你没事";
    let status = REST_LINES[now.d % REST_LINES.length];
    if (iAmDuty && iAmSweep) {
      face = isDutyDone(now.ymd) ? "🥰" : "✨";
      headline = "今晚你值日，也要扫拖";
      status = isDutyDone(now.ymd)
        ? "🥰 值日考勤成功"
        : `👿 值日还差 ${remainDuty(now.ymd)} 项`;
    } else if (iAmDuty) {
      face = isDutyDone(now.ymd) ? "🥰" : "✨";
      headline = "今晚轮到你啦";
      status = isDutyDone(now.ymd)
        ? "🥰 五项齐了，考勤成功"
        : `👿 还差 ${remainDuty(now.ymd)} 项哦`;
    } else if (iAmSweep) {
      face = isSweepDone(now.ymd) ? "🥰" : "✨";
      headline = "今天你扫拖";
      status = isSweepDone(now.ymd) ? "🥰 扫拖已记" : "群里发张地面照片，说完成";
    } else if (sundayCatchup) {
      face = "🥺";
      headline = "扫拖最晚今晚 22 点";
      status = "本周这趟还没记";
    } else if (myYesterday) {
      face = "👿";
      headline = "今天你没事";
      status = "昨天值日还没勾完";
    }

    views.today.innerHTML = `
      <article class="hero ${iAmDuty || iAmSweep ? "you" : ""}">
        <p class="big">${face}</p>
        <p class="kicker">${WEEKDAYS[now.weekday]} ${formatCN(now.ymd)} · ${petOf(me)} ${esc(nameOf(me))}</p>
        <h2>${esc(headline)}</h2>
        <p class="status muted">${esc(status)}</p>
      </article>
      ${iAmDuty ? dutyChecklist(now.ymd) : ""}
      ${iAmSweep ? sweepRow(now.ymd) : ""}
      ${
        sundayCatchup && iAmTueSweep && !isSweepDone(tueKey)
          ? sweepRow(tueKey, "周二扫拖还没记")
          : ""
      }
      ${
        sundayCatchup && iAmFriSweep && !isSweepDone(friKey)
          ? sweepRow(friKey, "周五扫拖还没记")
          : ""
      }
      ${myYesterday && !iAmDuty ? dutyChecklist(miss.ymd) : ""}
    `;
  }

  function sweepRow(ymd, title) {
    const done = isSweepDone(ymd);
    return `
      <div class="row-task">
        <div>
          <strong>${esc(title || "全屋扫拖")}</strong>
          <p class="muted" style="margin:0">${done ? "🥰 已完成" : "群里发地面照片，说完成"}</p>
        </div>
        ${
          done
            ? `<div style="display:grid;gap:6px;justify-items:end"><button type="button" class="btn ghost" data-act="copy" data-text="完成">复制完成</button><button type="button" class="tiny" data-act="undo-sweep" data-ymd="${ymd}">撤销</button></div>`
            : `<button type="button" class="btn" data-act="punch-sweep" data-ymd="${ymd}">记下 🥰</button>`
        }
      </div>
    `;
  }

  function nudgeText() {
    const miss = yesterdayMiss();
    if (!miss) return "昨天不用补";
    return `@${nameOf(miss.who)} 昨天值日还没打卡，补一下就行`;
  }

  function personRole(r, i) {
    if (i === r.tueSweep) return "周二扫拖";
    if (i === r.friSweep) return "周五扫拖";
    if (i === r.dutyA) return "值日 一三五";
    if (i === r.dutyB) return "值日 二四六";
    return "";
  }

  function cellState(ymd, assigned, punched, nowYmd) {
    if (!assigned) return "off";
    if (punched) return "done";
    if (ymd === nowYmd) return "now";
    if (ymd < nowYmd) return "miss";
    return "";
  }

  function renderAttend() {
    const now = shanghaiNow();
    const thisMonday = mondayOf(now.ymd);
    const maxBack = 8;
    if (attendBack > maxBack) attendBack = maxBack;
    const monday = addDays(thisMonday, -7 * attendBack);
    const w = weekIndex(monday);
    const r = roster(w);
    const next = roster(w + 1);
    const days = Array.from({ length: 6 }, (_, i) => addDays(monday, i));
    const heads = days.map((ymd) => WEEKDAYS[ymdToWeekday(ymd)].slice(1));
    const lookingBack = attendBack > 0;

    views.week.innerHTML = `
      ${lookingBack ? `<p class="muted" style="text-align:center;margin:0 0 10px;font-size:13px">${formatCN(monday)} 那周</p>` : ""}
      <table class="sheet-table">
        <thead>
          <tr><th></th>${heads.map((h) => `<th>${h}</th>`).join("")}</tr>
        </thead>
        <tbody>
          ${[0, 1, 2, 3]
            .map((i) => {
              const isSweep = i === r.tueSweep || i === r.friSweep;
              const cells = days
                .map((ymd) => {
                  const wd = ymdToWeekday(ymd);
                  let assigned = false;
                  let punched = false;
                  if (isSweep) {
                    assigned = sweepIndex(r, wd) === i;
                    punched = isSweepDone(ymd);
                  } else {
                    assigned = dutyIndex(r, wd, ymd) === i;
                    punched = isDutyDone(ymd);
                  }
                  if (!assigned) return `<td></td>`;
                  const cls = cellState(ymd, assigned, punched, now.ymd);
                  return `<td><span class="face">${faceOf(cls)}</span></td>`;
                })
                .join("");
              return `<tr><td>${petOf(i)} ${esc(nameOf(i))}<span class="who">${esc(personRole(r, i))}</span></td>${cells}</tr>`;
            })
            .join("")}
        </tbody>
      </table>
      <p class="muted" style="text-align:center;margin:12px 0 0">🥰 完成　👿 没完成</p>
      ${
        lookingBack
          ? ""
          : `<p class="muted" style="text-align:center;margin:8px 0 0">值日要五项都勾完才算。下周 ${esc(nameOf(next.tueSweep))}、${esc(nameOf(next.friSweep))} 扫拖</p>
      <button type="button" class="tiny" data-act="swap-today">今天换班</button>`
      }
      <div class="quiet-row">
        ${lookingBack ? `<button type="button" class="quiet" data-act="attend-now">回到这周</button>` : ""}
        ${
          attendBack < maxBack
            ? `<button type="button" class="quiet" data-act="attend-back">${lookingBack ? "更早" : "以前的记录"}</button>`
            : ""
        }
      </div>
    `;
  }

  function renderSetup() {
    views.setup.innerHTML = `
      <article class="setup-card">
        <h3>我是谁</h3>
        ${
          state.meLocked && state.me >= 0
            ? `<p style="margin:0 0 8px">${petOf(state.me)} ${esc(nameOf(state.me))} · 锁在这台手机上</p>
               <p class="muted" style="margin:0">别人用你的手机也改不掉，除非点下面。</p>
               <button type="button" class="quiet" data-act="change-me" style="margin-top:10px">选错了</button>`
            : `<p class="muted">选一次就锁住，避免点成别人。</p>
               <div class="who-pick" style="margin-top:10px">
          ${state.names
            .map(
              (n, i) =>
                `<button type="button" class="${state.me === i ? "on" : ""}" data-act="pick-me" data-i="${i}">${petOf(i)} ${esc(n)}</button>`
            )
            .join("")}
        </div>`
        }
      </article>
      <article class="setup-card">
        <h3>四个人</h3>
        ${
          editingNames
            ? [0, 1, 2, 3]
                .map(
                  (i) => `
          <div class="field">
            <label for="name-${i}">${BED_LABELS[i]}</label>
            <input id="name-${i}" data-name="${i}" value="${escAttr(state.names[i] || "")}" maxlength="12" autocomplete="nickname" />
          </div>`
                )
                .join("") +
              `<button type="button" class="tiny" data-act="names-done">改好了</button>`
            : `<p class="muted" style="margin:0 0 8px">${[0, 1, 2, 3].map((i) => `${BED_LABELS[i]} ${petOf(i)} ${esc(nameOf(i))}`).join(" · ")}</p>
               <button type="button" class="quiet" data-act="names-edit">改名字</button>`
        }
      </article>
      <article class="setup-card">
        <h3>这个地址</h3>
        <p class="muted">打卡记录会自动保存。目前还是平台里的地址，微信点开可能会要登录。</p>
        <pre class="web-url">${esc(pageLink())}</pre>
        <div class="actions">
          <button type="button" class="btn" data-act="copy-url">复制地址</button>
        </div>
      </article>
      <div class="actions">
        <button type="button" class="btn ghost" data-act="goto-rules">卫生规则</button>
        <button type="button" class="tiny" data-act="reset-ask">清空打卡记录</button>
        <button type="button" class="tiny" data-act="toggle-sound">${state.sound === false ? "小声音：关" : "小声音：开"}</button>
      </div>
    `;
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function escAttr(s) {
    return esc(s);
  }

  function openDialog(title, html) {
    const box = $("dialog");
    $("dialog-body").innerHTML = `<h2>${esc(title)}</h2>${html}<div class="actions"><button type="button" class="btn ghost" data-act="close">关闭</button></div>`;
    if (typeof box.showModal === "function") box.showModal();
    else box.setAttribute("open", "");
  }

  function closeDialog() {
    const box = $("dialog");
    if (box.open && typeof box.close === "function") box.close();
    else box.removeAttribute("open");
  }

  async function onCopy(text) {
    const mode = await shareOrCopy(text);
    if (mode === "fail") toast("复制失败，长按自己选");
    else if (mode === "share") toast("已打开分享");
    else toast("去群里发 🥰");
  }

  function pageLink() {
    return location.origin + "/";
  }

  async function shareRoom() {
    const url = pageLink();
    const text = `寝室卫生考勤\n${url}`;
    try {
      if (inApp()) {
        bridge("device.share", { text });
        toast("打开分享，发给室友");
        return;
      }
      if (navigator.share) {
        await navigator.share({ title: "寝室卫生打卡", text, url });
        return;
      }
    } catch {
      /* fall through to copy */
    }
    await onCopy(text);
  }

  async function shareOrCopy(text) {
    try {
      if (inApp()) {
        bridge("device.writeClipboard", { text });
        return "copy";
      }
    } catch {
      /* ignore */
    }
    const ok = await copyText(text);
    return ok ? "copy" : "fail";
  }

  document.querySelector(".tabbar").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (!btn) return;
    setView(btn.dataset.tab);
  });

  function openMePicker() {
    const choices = state.names
      .map(
        (n, i) =>
          `<button type="button" class="choice" data-act="pick-me" data-i="${i}">${petOf(i)} ${esc(n)}</button>`
      )
      .join("");
    openDialog("你是谁呀", `${choices}`);
  }

  $("me-chip").addEventListener("click", () => {
    if (state.meLocked && state.me >= 0) {
      toast("这台手机锁的是" + petOf(state.me) + nameOf(state.me));
      return;
    }
    openMePicker();
  });

  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const now = shanghaiNow();

    if (act === "close") closeDialog();
    if (act === "pick-me") {
      const i = +btn.dataset.i;
      if (i < 0) return;
      closeDialog();
      openDialog(
        "确定是你吗",
        `<p class="muted">这台手机以后都按 ${petOf(i)} ${esc(nameOf(i))} 来显示任务。室友用你手机也改不掉。</p><button type="button" class="btn" data-act="lock-me" data-i="${i}">确定，我是${esc(nameOf(i))}</button>`
      );
    }
    if (act === "lock-me") {
      state.me = +btn.dataset.i;
      state.meLocked = true;
      saveLocal();
      updateMeChip();
      closeDialog();
      refresh();
      if (!views.setup.hidden) renderSetup();
    }
    if (act === "change-me") {
      openDialog(
        "真的选错了？",
        `<p class="muted">只有这台手机选错人时才改。</p><button type="button" class="btn ghost" data-act="open-me">去换人</button>`
      );
    }
    if (act === "reset-ask") {
      openDialog(
        "清空所有人的考勤？",
        `<p class="muted">四个人的笑脸都会没。排班还在。</p><button type="button" class="btn" data-act="reset-done">确定清空</button>`
      );
    }
    if (act === "attend-back") {
      attendBack += 1;
      renderAttend();
    }
    if (act === "attend-now") {
      attendBack = 0;
      renderAttend();
    }
    if (act === "toggle-sound") {
      state.sound = !(state.sound !== false);
      saveLocal();
      if (state.sound) sfxCheck();
      renderSetup();
    }
    if (act === "names-edit") {
      editingNames = true;
      renderSetup();
    }
    if (act === "names-done") {
      editingNames = false;
      save();
      renderSetup();
      updateMeChip();
    }
    if (act === "open-me") openMePicker();
    if (act === "goto-week") setView("week");
    if (act === "goto-rules") setView("rules");
    if (act === "goto-setup") setView("setup");
    if (act === "toggle") {
      const on = !!checksOf(btn.dataset.ymd)[btn.dataset.id];
      if (!on) burstHearts(btn);
      toggleCheck(btn.dataset.ymd, btn.dataset.id);
    }
    if (act === "punch-sweep") {
      burstHearts(btn);
      sfxDone();
      punchSweep(btn.dataset.ymd, true);
    }
    if (act === "undo-sweep") {
      state.sweepPunch[btn.dataset.ymd] = { _deleted: true, _at: Date.now() };
      save();
      toast("已撤销");
      refresh();
    }
    if (act === "copy-url") {
      const ok = await copyText(pageLink());
      toast(ok ? "地址已复制" : "复制失败，长按上面地址");
    }
    if (act === "share") shareRoom();
    if (act === "trash") {
      const val = btn.dataset.val;
      if (val === "half" || val === "dumped") burstHearts(btn);
      setTrash(btn.dataset.ymd, btn.dataset.id, val);
    }
    if (act === "copy-duty") {
      const ymd = btn.dataset.ymd;
      if (!isDutyDone(ymd)) toast("先把三件套和垃圾都判断完");
      else onCopy(groupDutyMsg(ymd));
    }
    if (act === "copy") {
      closeDialog();
      onCopy(btn.dataset.text);
    }
    if (act === "nudge") onCopy(nudgeText());
    if (act === "swap-today") {
      const ymd = shanghaiNow().ymd;
      if (ymdToWeekday(ymd) === 0) {
        toast("周日不用换值日");
        return;
      }
      openSwap(ymd);
    }
    if (act === "swap") openSwap(btn.dataset.ymd);
    if (act === "set-duty") {
      state.dayDuty[btn.dataset.ymd] = +btn.dataset.i;
      save();
      closeDialog();
      refresh();
    }
    if (act === "clear-duty") {
      delete state.dayDuty[btn.dataset.ymd];
      save();
      closeDialog();
      refresh();
    }
    if (act === "theme") {
      state.theme = btn.dataset.val;
      save();
      applyTheme();
      renderSetup();
    }
    if (act === "reset-done") {
      closeDialog();
      state.kitDone = {};
      state.trashMsg = {};
      state.sweepDone = {};
      state.dutyDone = {};
      state.dutyChecks = {};
      state.kitCopied = {};
      state.sweepPunch = {};
      state.log = [];
      saveLocal();
      fetch("/api/room", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...sharedPayload(), _replace: true }),
      }).catch(() => {});
      toast("记录清空啦");
      refresh();
    }
    if (act === "apply-roles") {
      const slots = [...document.querySelectorAll("select[data-slot]")].map((el) => +el.value);
      if (new Set(slots).size !== 4) {
        toast("四个人不能重复");
        return;
      }
      const current = [...state.names];
      const prevMe = state.me;
      state.names = slots.map((i) => current[i]);
      if (prevMe >= 0) state.me = slots.indexOf(prevMe);
      state.week0 = mondayOf(shanghaiNow().ymd);
      state.onboarded = true;
      save();
      updateMeChip();
      toast("本周角色已排好，下周会自动顺一位");
      setView("today");
    }
  });

  document.addEventListener("change", (e) => {
    const nameEl = e.target.closest("input[data-name]");
    if (nameEl) {
      const i = +nameEl.dataset.name;
      state.names[i] = nameEl.value.trim() || DEFAULT_NAMES[i];
      save();
      updateMeChip();
      document.querySelectorAll("select[data-slot] option, #me-select option").forEach((opt) => {
        const idx = +opt.value;
        if (idx >= 0 && state.names[idx]) opt.textContent = state.names[idx];
      });
    }
    if (e.target.id === "me-select") {
      state.me = +e.target.value;
      saveLocal();
      updateMeChip();
    }
    const slot = e.target.closest("select[data-slot]");
    if (slot) {
      const hint = $("role-hint");
      const slots = [...document.querySelectorAll("select[data-slot]")].map((el) => +el.value);
      hint.textContent = new Set(slots).size !== 4 ? "现在有人重复了，四个角色要四个人。" : "";
    }
  });

  $("dialog").addEventListener("click", (e) => {
    if (e.target.id === "dialog") closeDialog();
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.theme === "system") applyTheme();
  });

  updateMeChip();
  setView(state.onboarded ? "today" : "rules");
  if (!state.onboarded) {
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("on", btn.dataset.tab === "rules");
    });
  }
  pullShared().then(() => {
    const remoteEmpty = !state.dutyChecks || Object.keys(state.dutyChecks).length === 0;
    if (remoteEmpty) pushShared();
  });
  setInterval(pullShared, 8000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pullShared();
  });
})();
