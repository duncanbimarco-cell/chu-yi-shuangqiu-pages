/* 初一年级足球·篮球联赛 —— 赛程 / 比分 / 积分 / 赛事管理 */
(function () {
  'use strict';

  const L = window.League;
  var CFG = window.APP_CONFIG || {};
  var OWNER = CFG.owner || '';
  var REPO = CFG.repo || '';
  var BRANCH = CFG.branch || 'main';
  var DATA_PATH = CFG.dataPath || 'data/matches.json';
  var API = 'https://api.github.com';
  var CONFIGURED = OWNER && OWNER.indexOf('YOUR_') !== 0;
  // 是否启用腾讯云 CloudBase 云数据库（根治国内访问不稳、实现多设备实时同步）
  var USE_CB = CFG.backend === 'cloudbase' && !!CFG.envId;
  var CACHE_KEY = 'bl_cache_' + (OWNER || 'x') + '_' + (REPO || 'x');
  // 缓存格式升级：旧版缓存里可能存着脱敏姓名/旧比分，换版本后一律丢弃重新拉取。
  var CACHE_VERSION = '20261231-league';
  function saveCache(d) {
    try { if (d && d.matches) localStorage.setItem(CACHE_KEY, JSON.stringify({ v: CACHE_VERSION, data: d })); }
    catch (e) { }
  }
  function loadCache() {
    try {
      var raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (raw && raw.v === CACHE_VERSION && raw.data && raw.data.matches) return raw.data;
    } catch (e) { }
    return null;
  }
  /* 旧版 app.js 会把姓名打码后存进数据里。这里按权威名单就地修复，
     即使手机完全连不上网，也能显示完整姓名。 */
  var FULL_NAMES = {
    'female|run-50m|1':'刘京扬','female|run-50m|2':'夏越洋','female|run-50m|3':'张雨婷',
    'female|run-800m|1':'刘京扬','female|run-800m|2':'张雨婷','female|run-800m|3':'姚雅馨',
    'female|sit-up|1':'李许赟','female|sit-up|2':'马宥惜','female|sit-up|3':'王思茹',
    'female|sit-and-reach|1':'李许赟','female|sit-and-reach|2':'蔡烜','female|sit-and-reach|3':'王溢煊',
    'female|standing-long-jump|1':'张雨婷','female|standing-long-jump|2':'崔盤成','female|standing-long-jump|3':'熊昕然',
    'male|run-1000m|1':'王宽阳','male|run-1000m|2':'刘奕扬','male|run-1000m|3':'周屿辰',
    'male|run-50m|1':'王宽阳','male|run-50m|2':'魏嘉诺','male|run-50m|3':'安时霄',
    'male|sit-and-reach|1':'李丘静远','male|sit-and-reach|2':'杜雨坤','male|sit-and-reach|3':'许一志',
    'male|pull-up|1':'魏进扬','male|pull-up|2':'吴震桓','male|pull-up|3':'黄品睿',
    'male|standing-long-jump|1':'王宽阳','male|standing-long-jump|2':'安时霄','male|standing-long-jump|3':'张辰葆'
  };
  function healGuinnessNames(d) {
    try {
      if (!d || !d.guinness || !Array.isArray(d.guinness.entries)) return;
      var fixed = false;
      d.guinness.entries.forEach(function (e) {
        if (!e || typeof e !== 'object') return;
        for (var k in e) { if (/^(maskedName|nameMasked|displayName|hiddenName)$/.test(k)) { delete e[k]; fixed = true; } }
        var key = String(e.gender || '') + '|' + String(e.eventId || '') + '|' + String(e.sourceRank || '');
        var full = FULL_NAMES[key];
        if (full && e.name !== full) { e.name = full; fixed = true; }
        else if (!full && /[*?□・]/.test(String(e.name || ''))) { e.name = String(e.name).replace(/[*?□・]/g, ''); fixed = true; }
      });
      if (fixed) saveCache(d);
    } catch (err) { }
  }

  var TOKEN_KEY = 'bl_token_' + OWNER + '_' + REPO;
  var UNLOCK_KEY = 'bl_admin_' + OWNER + '_' + REPO;
  var DRAFT_KEY = 'bl_drafts_' + OWNER + '_' + REPO;

  /* 本机暂存：没有网络/没有 Token 时先记在手机里，之后再同步 */
  var drafts = {};
  try { drafts = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {}; } catch (e) { drafts = {}; }
  function saveDrafts() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts)); } catch (e) { } }
  function draftCount() {
    return Object.keys(drafts).filter(function (id) { return !drafts[id].syncedAt; }).length;
  }
  /* 远端确认到这次写入后，才丢弃本机覆盖，避免被 Pages 旧缓存"改回去" */
  function pruneDrafts() {
    if (!DATA || !DATA.updatedAt) return;
    var ru = new Date(DATA.updatedAt).getTime() || 0;
    var changed = false;
    Object.keys(drafts).forEach(function (id) {
      var d = drafts[id];
      if (d && d.syncedAt && ru >= d.syncedAt) { delete drafts[id]; changed = true; }
    });
    if (changed) saveDrafts();
  }
  function applyDrafts() {
    if (!DATA) return;
    (DATA.matches || []).forEach(function (m) {
      var d = drafts[m.id];
      if (!d) return;
      ['scoreA', 'scoreB', 'status', 'forfeit', 'time', 'referee', 'note'].forEach(function (k) {
        if (k in d) m[k] = d[k];
      });
      m._local = !d.syncedAt;
    });
  }

  var DATA = null;          // 全量数据
  var VIEW = 'schedule';
  var SPORT_FILTER = 'all';
  var RECORD_FILTER = 'all';
  var TEACHER_RECORD_FILTER = 'all';
  var GUINNESS_TAB = 'student'; // 'student' | 'teacher' 吉尼斯页面当前标签
  var classFromURL = parseInt(new URLSearchParams(location.search).get('class') || '', 10);
  // 班级筛选会同步到链接里，方便直接分享给某个班，但不影响通用二维码。
  var CLASS_FILTER = classFromURL >= 1 && classFromURL <= 16 ? classFromURL : 0;
  var token = localStorage.getItem(TOKEN_KEY) || '';
  /* 换过仓库名（ball-league → chu-yi-shuangqiu-pages），旧 Token 存在另一个键里。
     同域名 localStorage 共享，这里自动迁移，裁判不用重新粘贴。
     同一个 GitHub 账号的 repo 权限 Token 对新仓库同样有效。 */
  if (!token) {
    try {
      var prefix = 'bl_token_' + OWNER + '_';
      for (var li = 0; li < localStorage.length; li++) {
        var lk = localStorage.key(li);
        if (lk && lk.indexOf(prefix) === 0 && lk !== TOKEN_KEY) {
          var lv = localStorage.getItem(lk);
          if (lv && /^(ghp_|github_pat_)/.test(lv)) {
            token = lv;
            localStorage.setItem(TOKEN_KEY, lv);
            break;
          }
        }
      }
    } catch (e) { }
  }
  /* 支持 ?token=xxx 一次性带入（给其他裁判设备用）。用完立刻从地址栏抹掉，
     避免留在浏览记录/截图里。注意：带 Token 的链接只私发给裁判，绝不外发给学生。 */
  try {
    var isReadonlyLink = /^(1|true|yes)$/i.test(new URLSearchParams(location.search).get('readonly') || '');
    var urlTk = isReadonlyLink ? '' : new URLSearchParams(location.search).get('token');
    if (urlTk) {
      token = urlTk.trim();
      localStorage.setItem(TOKEN_KEY, token);
      var cleanURL = new URL(location.href);
      cleanURL.searchParams.delete('token');
      history.replaceState(null, '', cleanURL.pathname + cleanURL.search + cleanURL.hash);
    }
  } catch (e) { }
  var isAdmin = localStorage.getItem(UNLOCK_KEY) === '1';
  // 只读模式：链接带 ?readonly=1 时，隐藏录入入口、强制为观众
  var READONLY = /^(1|true|yes)$/i.test(new URLSearchParams(location.search).get('readonly') || '');
  if (READONLY) isAdmin = false;
  var pending = { matches: {}, rounds: null, schedulePhotos: null, guinness: null }; // 待写入的改动
  var lastSync = 0;
  var lastSaveError = '';
  var lastSha = null;   // 最近一次已知的文件版本，读取失败时用来直接写入

  var $ = function (s) { return document.querySelector(s); };
  var app = $('#app');
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  /* ---------- 提示 ---------- */
  var toastTimer;
  function toast(msg) {
    var t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2200);
  }
  function sync(txt) { $('#syncState').textContent = txt; }

  /* ---------- 编码 / 网络 ---------- */
  function utf8ToB64(str) {
    var bytes = new TextEncoder().encode(str), bin = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }
  function b64ToUtf8(str) {
    var bin = atob((str || '').replace(/\s/g, ''));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function ghHeaders() {
    var h = { 'Accept': 'application/vnd.github+json' };
    if (token) h['Authorization'] = 'Bearer ' + token;
    return h;
  }

  /* 带超时的 JSON 读取（网络被墙时不会一直卡住） */
  async function fetchJSON(url, ms) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms || 6000) : null;
    try {
      var r = await fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { if (timer) clearTimeout(timer); }
  }

  /* 第一步：读同源的 data/matches.json（一定拿得到，秒开） */
  async function loadLocal() {
    try {
      var j = await fetchJSON(DATA_PATH + '?t=' + Date.now(), 6000);
      if (j && j.matches) { DATA = j; lastSync = Date.now(); return true; }
    } catch (e) { /* 往下走 */ }
    if (!DATA) {
      DATA = { version: 1, title: CFG.title || '班级球类联赛', rounds: [], schedulePhotos: [], matches: [] };
      return false;
    }
    return true;
  }

  /* 第二步：后台静默拉取最新（多设备实时同步的关键）
   * 旧版只读 raw.githubusercontent.com（国内常被墙）和 jsdelivr（CDN 缓存数小时），
   * 导致别的设备永远看不到刚录入的比分。
   * 现在：有 Token 先走 GitHub API（实时、无缓存、5000 次/小时）；
   * 观众端走「同源 data/matches.json + 随机参数」（不消耗 API 限额，Pages 重建后即最新）；
   * 最后才用 jsdelivr / raw 兜底，且都带随机参数破缓存。 */
  async function refreshRemote() {
    if (!CONFIGURED) { sync('本地数据'); return false; }

    // ① GitHub API 读仓库实时内容（base64，无 CDN 缓存）。
    //   公开仓库读取无需 Token；未登录限额 60 次/小时/IP，校园网多人共用出口时可能被打爆，
    //   所以失败后进入 5 分钟「退让期」，期间直接走下面不消耗限额的同源文件。
    var cooldownKey = 'bl_api_cooldown_' + OWNER + '_' + REPO;
    var cooldown = 0;
    try { cooldown = Number(localStorage.getItem(cooldownKey) || 0); } catch (e) { }
    if (Date.now() > cooldown) {
      try {
        var apiUrl = API + '/repos/' + OWNER + '/' + REPO + '/contents/' + DATA_PATH +
          '?ref=' + encodeURIComponent(BRANCH) + '&t=' + Date.now();
        var r = await fetch(apiUrl, { headers: ghHeaders(), cache: 'no-store' });
        if (r.ok) {
          var meta = await r.json();
          if (meta && meta.content) {
            var j = JSON.parse(b64ToUtf8(meta.content));
            if (j && j.matches) {
              DATA = j; lastSync = Date.now();
              (DATA.matches || []).forEach(function (m) { delete m._local; });
              if (meta.sha) lastSha = meta.sha;
              sync('已同步 ' + new Date().toTimeString().slice(0, 5));
              return true;
            }
          }
        } else if (r.status === 403 || r.status === 429) {
          try { localStorage.setItem(cooldownKey, String(Date.now() + 300000)); } catch (e) { }
        }
      } catch (e) { /* 网络不通 → 用下面无限额的源 */ }
    }

    // ② 所有设备：同源文件（不消耗 GitHub API 限额）+ jsdelivr + raw，均带随机参数破缓存
    var bases = [
      DATA_PATH,
      'https://cdn.jsdelivr.net/gh/' + OWNER + '/' + REPO + '@' + BRANCH + '/' + DATA_PATH,
      'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/' + DATA_PATH
    ];
    for (var i = 0; i < bases.length; i++) {
      try {
        var bust = '?t=' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        var k = await fetchJSON(bases[i] + bust, 5000);
        if (k && k.matches) {
          DATA = k;
          (DATA.matches || []).forEach(function (m) { delete m._local; });
          lastSync = Date.now();
          sync('已同步 ' + new Date().toTimeString().slice(0, 5));
          return true;
        }
      } catch (e) { /* 换下一个源 */ }
    }
    // 兼容历史数据：旧版本可能把本机标记写进了仓库，显示前统一清掉
    (DATA.matches || []).forEach(function (m) { delete m._local; });
    sync(DATA && DATA.matches && DATA.matches.length ? '本地数据 · 实时刷新未连上' : '数据加载失败');
    return false;
  }

  /* 从腾讯云 CloudBase 云数据库读取（多设备实时同步） */
  async function loadCloud() {
    try {
      await CloudStore.init(CFG.envId);
      var d = await CloudStore.load();
      if (d && d.matches) {
        DATA = d; lastSync = Date.now(); saveCache(d);
        sync('云库已同步 ' + new Date().toTimeString().slice(0, 5));
        return true;
      }
      if (DATA && DATA.matches && DATA.matches.length) { sync('云库暂无数据，显示本地'); return true; }
      return false;
    } catch (e) {
      lastSaveError = '云库读取失败：' + e.message;
      sync('云库连接失败（' + e.message + '）');
      return false;
    }
  }

  /* 写入时从 GitHub API 取最新版本，绕过浏览器和镜像缓存 */
  async function ghGet(path) {
    var url = API + '/repos/' + OWNER + '/' + REPO + '/contents/' + path +
      '?ref=' + encodeURIComponent(BRANCH) + '&t=' + Date.now() + '-' + Math.random();
    var r = await fetch(url, { headers: ghHeaders(), cache: 'no-store' });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var err = new Error((j && j.message) || ('HTTP ' + r.status));
      err.status = r.status;
      throw err;
    }
    if (j && j.sha) lastSha = j.sha;
    return j;
  }

  async function ghPut(path, contentB64, message, sha) {
    if (sha === undefined) {
      try { sha = (await ghGet(path)).sha; }
      catch (e) { if (e.status !== 404) throw e; sha = null; }
    }
    var body = { message: message, content: contentB64, branch: BRANCH };
    if (sha) body.sha = sha;
    var r = await fetch(API + '/repos/' + OWNER + '/' + REPO + '/contents/' + path, {
      method: 'PUT', headers: Object.assign(ghHeaders(), { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var err = new Error((j && j.message) || ('HTTP ' + r.status));
      err.status = r.status;
      throw err;
    }
    return j;
  }

  function showSheetError(msg) {
    var body = $('#sheet').querySelector('.sheet-body') || $('#sheet');
    if (!body) return;
    var div = document.createElement('div');
    const prev = body.querySelector('.op-error');
    if (prev) prev.remove();
    div.className = 'warn op-error';
    div.style.marginBottom = '10px';
    div.textContent = '请核对：' + msg;
    body.insertBefore(div, body.firstChild);
    $('#sheet').scrollTop = 0;
  }

  /* 写回云端前剥离本机专用标记（_local 只用于 UI 显示"待同步"，
     不能存进仓库，否则所有设备打开都显示"待同步"） */
  function cleanForSave() {
    var copy = JSON.parse(JSON.stringify(DATA));
    (copy.matches || []).forEach(function (m) {
      delete m._local;
      // 给旧客户端保留单场日期，改比赛日时补赛日期也随之更新。
      if (m.matchdayRound) m.date = matchDate(m);
    });
    return copy;
  }

  async function saveAll(msg) {
    lastSaveError = '';
    if (!CONFIGURED) { lastSaveError = '未配置 GitHub 仓库'; toast(lastSaveError); return false; }
    if (USE_CB) {
      // —— 腾讯云 CloudBase 云数据库写入路径 ——
      sync('保存中…');
      try {
        await CloudStore.init(CFG.envId);
        var remote = await CloudStore.load();
        if (remote && remote.matches) { DATA = remote; applyPending(); }
        DATA.updatedAt = new Date().toISOString();
        await CloudStore.save(cleanForSave());
        pending = { matches: {}, rounds: null, schedulePhotos: null, guinness: null };
        lastSync = Date.now(); saveCache(DATA);
        sync('已保存 ' + new Date().toTimeString().slice(0, 5));
        return true;
      } catch (e) {
        lastSaveError = e.message + '（云库写入失败）';
        toast('保存失败：' + e.message);
        sync('保存失败');
        return false;
      }
    }
    if (!token) { lastSaveError = '没填 GitHub Token（到「录入」页填写）'; toast(lastSaveError); return false; }
    sync('保存中…');
    try {
      var sha;
      try {
        sha = await loadLatestForSave();
      } catch (e0) {
        // 读不到远端内容时，用上一次已知版本直接写入（否则一断网就完全存不了）
        if (!lastSha) throw e0;
        sha = lastSha;
        toast('读取远端失败，直接尝试写入…');
      }
      DATA.updatedAt = new Date().toISOString();
      var j1 = await ghPut(DATA_PATH, utf8ToB64(JSON.stringify(cleanForSave(), null, 2)), msg || '更新比赛数据', sha);
      if (j1 && j1.content && j1.content.sha) lastSha = j1.content.sha;
      pending = { matches: {}, rounds: null, schedulePhotos: null, guinness: null };
      lastSync = Date.now();
      sync('已保存 ' + new Date().toTimeString().slice(0, 5));
      return true;
    } catch (e) {
      if (e.status === 409 || e.status === 422) {
        toast('远端有更新，正在合并重试…');
        try {
          var latestSha = await loadLatestForSave();
          DATA.updatedAt = new Date().toISOString();
          var j2 = await ghPut(DATA_PATH, utf8ToB64(JSON.stringify(cleanForSave(), null, 2)), msg || '更新比赛数据', latestSha);
          if (j2 && j2.content && j2.content.sha) lastSha = j2.content.sha;
          pending = { matches: {}, rounds: null, schedulePhotos: null, guinness: null };
          lastSync = Date.now();
          sync('已保存 ' + new Date().toTimeString().slice(0, 5));
          return true;
        } catch (e2) { lastSaveError = e2.message; toast('保存失败：' + e2.message); sync('保存失败'); return false; }
      }
      lastSaveError = e.message + (e.status ? '（HTTP ' + e.status + '）' : '');
      if (e.status === 401 || e.status === 403) {
        lastSaveError += ' → Token 无效、过期或没有 Contents 写权限，请到「录入」页重新粘贴 Token';
      } else if (!e.status) {
        lastSaveError += ' → 连不上 GitHub（网络问题），换网络或稍后再试';
      }
      toast('保存失败：' + e.message);
      sync('保存失败');
      return false;
    }
  }

  async function loadLatestForSave() {
    var latest = await ghGet(DATA_PATH);
    var data = JSON.parse(b64ToUtf8(latest.content));
    if (!data || !Array.isArray(data.matches)) throw new Error('GitHub 数据格式不正确');
    DATA = data;
    applyPending();
    return latest.sha;
  }

  function applyPending() {
    Object.keys(pending.matches).forEach(function (id) {
      for (var i = 0; i < DATA.matches.length; i++) {
        if (DATA.matches[i].id === id) { DATA.matches[i] = pending.matches[id]; break; }
      }
    });
    if (pending.rounds) DATA.rounds = pending.rounds;
    if (pending.schedulePhotos) DATA.schedulePhotos = pending.schedulePhotos;
    if (pending.guinness) DATA.guinness = pending.guinness;
  }
  function markPending(kind, id, obj) {
    if (kind === 'match') pending.matches[id] = obj;
    else pending[kind] = obj;
  }

  /* ---------- 图片压缩 ---------- */
  function compressImage(file, maxSide, quality) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () {
        var img = new Image();
        img.onload = function () {
          var w = img.width, h = img.height;
          var scale = Math.min(1, maxSide / Math.max(w, h));
          var cw = Math.round(w * scale), ch = Math.round(h * scale);
          var cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          cv.getContext('2d').drawImage(img, 0, 0, cw, ch);
          resolve(cv.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = fr.result;
      };
      fr.onerror = reject;
      fr.readAsDataURL(file);
    });
  }

  async function uploadPhoto(dataUrl, nameHint) {
    if (USE_CB) return dataUrl; // 云数据库模式：照片直接内嵌 base64，无需云存储
    var b64 = dataUrl.split(',')[1];
    var path = 'photos/' + nameHint + '-' + Date.now() + '.jpg';
    await ghPut(path, b64, '上传照片 ' + nameHint);
    return 'https://raw.githubusercontent.com/' + OWNER + '/' + REPO + '/' + BRANCH + '/' + path;
  }

  /* ---------- 工具 ---------- */
  function sportName(s) { return s === 'football' ? '足球' : '篮球'; }
  function pointsFor(sport) {
    var rules = CFG.points || {};
    if (rules[sport]) return rules[sport];
    // 兼容旧版配置：points 直接写成 { win, draw, lose }。
    if (typeof rules.win === 'number') return rules;
    return sport === 'basketball'
      ? { win: 3, draw: 0, lose: 1 }
      : { win: 3, draw: 1, lose: 0 };
  }
  function teamName(n) { return n + '班'; }
  function isThisWeek(d) {
    const now = Date.parse(L.today());
    const start = now - ((new Date(now).getUTCDay() + 6) % 7) * 86400000;
    return Date.parse(d) >= start && Date.parse(d) < start + 7 * 86400000;
  }
  function weekdayOf(dateStr) {
    if (!dateStr) return '';
    var d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return '';
    return '周' + '日一二三四五六'.charAt(d.getDay());
  }
  function roundMeta(r) {
    var list = (DATA.rounds || []).filter(function (x) { return x.round === r; });
    return list[0] || { round: r, date: '', label: '第' + r + '轮' };
  }
  const matchdayNumber = L.day;
  const matchDate = m => L.date(DATA, m);
  const fixtureLabel = L.fixture;
  function fixtureOrder(a, b) {
    return matchDate(a).localeCompare(matchDate(b)) || a.session - b.session ||
      a.round - b.round || L.court(a) - L.court(b);
  }
  function sessionMeta(s) {
    var list = (DATA.sessions || []).filter(function (x) { return x.session === s; });
    return list[0] || { session: s, label: s === 1 ? '第一节' : '第二节', desc: '' };
  }
  function shortDate(dateStr) {
    if (!dateStr) return '日期待定';
    var d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return dateStr;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  function classNumbers() {
    var classes = {};
    (DATA.matches || []).forEach(function (m) { classes[m.a] = true; classes[m.b] = true; });
    return Object.keys(classes).map(Number).sort(function (a, b) { return a - b; });
  }
  function matchesForClass(cls) {
    return (DATA.matches || []).filter(function (m) { return m.a === cls || m.b === cls; })
      .sort(fixtureOrder);
  }
  function scheduleDays() {
    var byRound = {};
    (DATA.matches || []).slice().sort(fixtureOrder).forEach(function (m) {
      if (SPORT_FILTER !== 'all' && m.sport !== SPORT_FILTER) return;
      if (CLASS_FILTER && m.a !== CLASS_FILTER && m.b !== CLASS_FILTER) return;
      var r = matchdayNumber(m);
      if (!byRound[r]) byRound[r] = { round: r, meta: roundMeta(r), games: [], finished: 0 };
      var day = byRound[r];
      day.games.push(m);
      if (L.final(m)) day.finished++;
    });
    var days = Object.keys(byRound).map(function (r) {
      var day = byRound[r], first = day.games[0];
      day.total = day.games.length;
      day.singleSport = day.games.every(function (m) { return m.sport === first.sport; });
      day.label = L.label(day.games);
      day.hasMakeup = day.games.some(function (m) { return L.makeup(m); });
      return day;
    });
    const today = L.today();
    const priority = x => isThisWeek(x.meta.date) ? (x.meta.date < today ? 1 : 0) : x.meta.date >= today ? 2 : 3;
    return days.sort((a,b) => priority(a) - priority(b) ||
      (a.meta.date < today && b.meta.date < today ? b.meta.date.localeCompare(a.meta.date) : a.meta.date.localeCompare(b.meta.date)));
  }
  function publicShareURL() {
    var url = new URL(location.href);
    url.search = '';
    url.searchParams.set('readonly', '1');
    if (CLASS_FILTER) url.searchParams.set('class', String(CLASS_FILTER));
    return url.toString();
  }
  function saveClassFilter(cls) {
    CLASS_FILTER = cls;
    var url = new URL(location.href);
    if (CLASS_FILTER) url.searchParams.set('class', String(CLASS_FILTER));
    else url.searchParams.delete('class');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }

  function leagueStats() {
    var matches = DATA.matches || [], teams = {}, rounds = {};
    var finished = 0;
    matches.forEach(function (m) {
      teams[m.a] = true; teams[m.b] = true; rounds[L.day(m)] = true;
      if (L.final(m)) finished++;
    });
    return {
      teams: Object.keys(teams).length,
      matches: matches.length,
      rounds: Object.keys(rounds).length,
      finished: finished
    };
  }

  /* ---------- 学校吉尼斯纪录挑战榜 ---------- */
  function guinnessConfig() {
    return CFG.guinness || { podiumSize: 3, categories: [] };
  }
  function guinnessCategories() {
    var categories = guinnessConfig().categories;
    return Array.isArray(categories) ? categories : [];
  }
  function allGuinnessEvents() {
    var list = [];
    var cats = guinnessCategories().slice();
    // 如果配置里没有手写教师类别，用学生项目自动镜像生成教师项目
    var hasTeacherConfig = cats.some(function (c) { return isTeacherCategory(c.id); });
    if (!hasTeacherConfig) cats = cats.concat(teacherCategories());
    cats.forEach(function (category) {
      (category.events || []).forEach(function (event) {
        list.push({ category: category, event: event });
      });
    });
    return list;
  }
  function guinnessEventMeta(id) {
    var list = allGuinnessEvents();
    for (var i = 0; i < list.length; i++) {
      if (list[i].event.id === id) return list[i];
    }
    return null;
  }
  function guinnessGenders(event) {
    return Array.isArray(event && event.genders) && event.genders.length ? event.genders : ['male', 'female'];
  }
  function genderName(gender) { return gender === 'female' ? '女子' : (gender === 'male' ? '男子' : '其他'); }
  function isTeacherCategory(categoryId) { return categoryId === 'teacher' || String(categoryId || '').indexOf('teacher-') === 0; }
  function isTeacherEvent(eventId) { return String(eventId || '').indexOf('teacher-') === 0; }
  // 教师项目 = 学生全部项目的镜像：把学生的每个类别/项目复制一份，加 teacher- 前缀
  function studentCategories() {
    return guinnessCategories().filter(function (c) { return !isTeacherCategory(c.id); });
  }
  function teacherCategories() {
    return studentCategories().map(function (cat) {
      var events = (cat.events || []).map(function (ev) {
        var copy = JSON.parse(JSON.stringify(ev));
        copy.id = 'teacher-' + ev.id;
        if (!copy.genders || !copy.genders.length) copy.genders = ['male', 'female'];
        return copy;
      });
      return {
        id: 'teacher-' + cat.id,
        label: '教师' + cat.label,
        icon: cat.icon || '👨‍🏫',
        color: cat.color,
        events: events
      };
    });
  }
  function ensureGuinness() {
    if (!DATA) return { entries: [] };
    if (!DATA.guinness || typeof DATA.guinness !== 'object') DATA.guinness = { entries: [] };
    if (!Array.isArray(DATA.guinness.entries)) DATA.guinness.entries = [];
    return DATA.guinness;
  }
  function guinnessEntries() { return ensureGuinness().entries; }
  function podiumSize() {
    var size = Number(guinnessConfig().podiumSize) || 3;
    return Math.max(1, Math.min(10, size));
  }
  function parseRecordValue(raw, event) {
    var input = String(raw == null ? '' : raw).trim().replace(/：/g, ':').replace(/[，,]/g, '');
    if (!input) return NaN;
    if (event && event.input === 'duration') {
      var duration = input.replace(/[分′']/g, ':').replace(/[秒″\"]/g, '').replace(/\s/g, '');
      if (duration.indexOf(':') >= 0) {
        var bits = duration.split(':');
        if (bits.length !== 2) return NaN;
        var mins = Number(bits[0]), secs = Number(bits[1]);
        if (!isFinite(mins) || !isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) return NaN;
        return mins * 60 + secs;
      }
      input = duration;
    }
    var value = Number(input.replace(/[^0-9.]/g, ''));
    return isFinite(value) && value > 0 ? value : NaN;
  }
  function trimNumber(value, decimals) {
    var text = Number(value).toFixed(decimals);
    return text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  }
  function formatDuration(value) {
    var minutes = Math.floor(value / 60);
    var seconds = value - minutes * 60;
    var whole = Math.floor(seconds);
    var decimal = Math.round((seconds - whole) * 10);
    if (decimal === 10) { whole++; decimal = 0; }
    if (whole === 60) { minutes++; whole = 0; }
    return minutes + '′' + String(whole).padStart(2, '0') + (decimal ? '.' + decimal : '') + '″';
  }
  function formatRecordValue(value, event) {
    var number = Number(value);
    if (!isFinite(number)) return '—';
    if (event && event.input === 'duration') return formatDuration(number);
    if (event && event.unit === '秒') return number.toFixed(2) + ' 秒';
    if (event && event.unit === 'kg') return trimNumber(number, 1) + ' kg';
    return trimNumber(number, 1) + (event && event.unit ? ' ' + event.unit : '');
  }
  function recordSort(event) {
    return function (a, b) {
      var av = Number(a.value), bv = Number(b.value);
      var score = event.order === 'asc' ? av - bv : bv - av;
      if (score) return score;
      var dateOrder = String(a.recordedAt || a.createdAt || '').localeCompare(String(b.recordedAt || b.createdAt || ''));
      if (dateOrder) return dateOrder;
      // 同批导入、同成绩的记录沿用原成绩表中已确认的名次。
      if (a.sourceBatch && a.sourceBatch === b.sourceBatch && Number(a.sourceRank) > 0 && Number(b.sourceRank) > 0) {
        return Number(a.sourceRank) - Number(b.sourceRank);
      }
      return 0;
    };
  }
  function rankingEntries(event, gender) {
    var isTeacherEvt = isTeacherEvent(event.id);
    return guinnessEntries().filter(function (entry) {
      if (!entry || entry.eventId !== event.id || entry.gender !== gender || !isFinite(Number(entry.value))) return false;
      // 教师项目只显示教师成绩，学生项目只显示学生成绩
      if (isTeacherEvt && !entry.isTeacher) return false;
      if (!isTeacherEvt && entry.isTeacher) return false;
      return true;
    }).sort(recordSort(event));
  }
  function recordDateLabel(entry) {
    // 显式留空表示未提供测试日期，不把导入日期当作测试日期。
    if (entry.recordedAt === '') return '';
    var value = String(entry.recordedAt || entry.createdAt || '');
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(5, 10).replace('-', '月') + '日' : '';
  }
  function recordDirectionLabel(event) {
    return event.order === 'asc' ? '用时越短越靠前' : '成绩越高越靠前';
  }
  function classOptions(selected) {
    var classes = classNumbers();
    if (!classes.length) classes = Array.from({ length: 16 }, function (_, i) { return i + 1; });
    return classes.map(function (number) {
      return '<option value="' + number + '"' + (Number(selected) === number ? ' selected' : '') + '>' + teamName(number) + '</option>';
    }).join('');
  }
  function genderOptions(event, selected) {
    return guinnessGenders(event).map(function (gender) {
      return '<option value="' + gender + '"' + (gender === selected ? ' selected' : '') + '>' + genderName(gender) + '</option>';
    }).join('');
  }
  function recordEventOptions(selected, forTeacher) {
    return allGuinnessEvents().filter(function (meta) {
      if (forTeacher) return isTeacherEvent(meta.event.id);
      return !isTeacherEvent(meta.event.id);
    }).map(function (meta) {
      var event = meta.event;
      return '<option value="' + esc(event.id) + '"' + (event.id === selected ? ' selected' : '') + '>' + esc(meta.category.label + ' · ' + event.name) + '</option>';
    }).join('');
  }
  function todayInputValue() {
    var date = new Date();
    var offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  }

  function officials(m) {
    return (m.time || '时间待定') + ' · ' + (m.referee ? '裁判 ' + m.referee : '裁判待定');
  }
  function matchdayHTML(next) {
    if (!next) return '';
    const d = next.meta.date;
    const title = isThisWeek(d) ? '本周赛事' : d > L.today() ? '即将开赛' : '最近比赛日';
    const pending = next.games.filter(m => !L.final(m) && m.status !== 'postponed');
    const first = pending.find(m => m.status === 'live') ||
      pending.filter(m => m.time).sort((a,b) => a.time.localeCompare(b.time))[0] || pending[0] || next.games[0];
    const info = next.finished === next.total ? '全部结束' : !pending.length ? '延期 · 等待补赛' :
      first.status === 'live' ? '比赛进行中' : L.countdown(d, first.time);
    const timer = pending.length && first.status !== 'live' ?
      ' data-countdown="' + esc(d) + '" data-time="' + esc(first.time || '') + '"' : '';
    const detail = pending.length ? '<p>' + esc(sportName(first.sport) + ' ' + first.a + '班 vs ' + first.b +
      '班 · ' + sessionMeta(first.session).label) + '</p><p>' + esc(first.venue + ' · ' + officials(first)) + '</p>' : '';
    return '<section class="matchday-card" aria-label="' + title + '">' +
      '<div class="matchday-date"><span>' + title + '</span><strong>' + esc(shortDate(d)) + '</strong>' +
      '<span>' + weekdayOf(d) + '</span></div>' +
      '<div class="matchday-copy"><span class="matchday-kicker"' + timer + '>' + esc(info) + '</span>' +
      '<h3>' + next.label.split(' · ').map(t => '<span>' + esc(t) + '</span>').join(' ') + '</h3>' + detail + '</div>' +
      '<button class="round-jump" data-jump-round="' + next.round + '">查看<br>' + next.total + ' 场</button></section>';
  }

  function classFocusHTML() {
    var classes = classNumbers();
    var focusMatches = CLASS_FILTER ? matchesForClass(CLASS_FILTER) : [];
    var finished = focusMatches.filter(function (m) { return L.final(m); }).length;
    var next = focusMatches.find(function (m) {
      return !L.final(m) && (SPORT_FILTER === 'all' || m.sport === SPORT_FILTER);
    });
    var title = CLASS_FILTER ? teamName(CLASS_FILTER) + '专属赛程' : '查找本班赛程';
    var detail = CLASS_FILTER
      ? '共 ' + focusMatches.length + ' 场 · 已结束 ' + finished + ' 场' +
        (next ? ' · 待完成：' + fixtureLabel(next) + ' ' + sessionMeta(next.session || 1).label :
          (SPORT_FILTER === 'all' ? ' · 全部比赛已结束' : ' · ' + sportName(SPORT_FILTER) + '比赛已结束'))
      : '选择班级后，只看本班比赛；分享链接也会自动锁定这个班级。';
    var options = '<option value="0">查看全部班级</option>' + classes.map(function (n) {
      return '<option value="' + n + '"' + (CLASS_FILTER === n ? ' selected' : '') + '>' + teamName(n) + '</option>';
    }).join('');
    return '<section class="class-focus" aria-label="班级专属赛程">' +
      '<div class="focus-icon" aria-hidden="true">⌁</div>' +
      '<div class="focus-copy"><span class="focus-kicker">MY CLASS</span><h3>' + esc(title) + '</h3><p>' + esc(detail) + '</p></div>' +
      '<label class="class-select"><span>选择班级</span><select id="classFilter" aria-label="选择要查看的班级">' + options + '</select></label>' +
      '</section>';
  }

  /* ---------- 积分计算 ---------- */
  // parity: 1=单数组班, 0=双数组班, null=全部
  function standings(sport, parity) {
    return L.standings(DATA, sport, parity, pointsFor(sport));
  }

  function parallelFixturesHTML(games) {
    return '<div class="court-grid">' + ['football', 'basketball'].map(function (sport) {
      var matches = games.filter(function (m) { return m.sport === sport; });
      if (!matches.length) return '';
      return '<div class="card court-list"><h3 class="tag ' + sport + '">' + esc(fixtureLabel(matches[0])) + '</h3>' +
        matches.map(function (m) {
          var done = L.final(m);
          var score = done || m.status === 'live' ? m.scoreA + ' : ' + m.scoreB : 'VS';
          return '<button class="match match-' + sport + '" data-id="' + esc(m.id) + '">' +
            '<span class="court-name">' + esc(m.venue) + (m._local ? ' · 待同步' : '') + '</span>' +
            '<span class="court-pair"><b>' + teamName(m.a) + '</b><span class="' + (done ? 'scored' : '') +
            '">' + esc(score) + '</span><b>' + teamName(m.b) + '</b></span><span class="fixture-info">' + esc(officials(m)) + '</span>' +
            statusBadge(m) + '</button>';
        }).join('') + '</div>';
    }).join('') + '</div>';
  }

  function scheduleHTML() {
    var days = scheduleDays();
    if (!days.length) return '<div class="card"><div class="empty">暂无赛程</div></div>';
    const weekly = days.filter(x => isThisWeek(x.meta.date));

    var stats = leagueStats();
    var brand = CFG.brand || {};
    var focusMatches = CLASS_FILTER ? matchesForClass(CLASS_FILTER) : [];
    var focusFinished = focusMatches.filter(function (m) { return L.final(m); }).length;
    var heroTitle = CLASS_FILTER ? teamName(CLASS_FILTER) : (brand.heroTitle || '双球联赛');
    var heroAccent = CLASS_FILTER ? '专属赛程' : (brand.heroAccent || '开赛');
    var heroStats = CLASS_FILTER
      ? '<div><strong>' + focusMatches.length + '</strong><span>本班场次</span></div>' +
        '<div><strong>' + focusMatches.filter(function (m) { return m.sport === 'football'; }).length + '</strong><span>足球场次</span></div>' +
        '<div><strong>' + focusMatches.filter(function (m) { return m.sport === 'basketball'; }).length + '</strong><span>篮球场次</span></div>'
      : '<div><strong>' + stats.teams + '</strong><span>参赛班级</span></div>' +
        '<div><strong>' + stats.matches + '</strong><span>全部对阵</span></div>' +
        '<div><strong>' + stats.rounds + '</strong><span>比赛日</span></div>';
    var html = (weekly.length ? weekly : [days[0]]).map(matchdayHTML).join('') + '<section class="league-hero">' +
      '<div class="hero-copy"><span class="hero-kicker">' + esc(brand.heroKicker || '2026 · CLASS LEAGUE') + '</span>' +
      '<h2>' + esc(heroTitle) + ' <em>' + esc(heroAccent) + '</em></h2>' +
      '<p>' + esc(brand.motto || '16 个班 · 足球与篮球 · 一起为班级而战') + '</p></div>' +
      '<div class="hero-balls" aria-hidden="true"><span>⚽</span><span>🏀</span></div>' +
      '<div class="hero-stats">' + heroStats + '</div></section>' +
      classFocusHTML() +
      '<div class="schedule-status"><span class="pulse-dot"></span>' +
      (CLASS_FILTER ? esc(teamName(CLASS_FILTER)) + '进度 <strong>' + focusFinished + ' / ' + focusMatches.length + '</strong> 场已结束'
        : '赛季进度 <strong>' + stats.finished + ' / ' + stats.matches + '</strong> 场已结束') + '</div>' +
      '<div class="seg">' +
      '<button data-sport="all" class="' + (SPORT_FILTER === 'all' ? 'on' : '') + '">全部</button>' +
      '<button data-sport="football" class="' + (SPORT_FILTER === 'football' ? 'on' : '') + '">⚽ 足球</button>' +
      '<button data-sport="basketball" class="' + (SPORT_FILTER === 'basketball' ? 'on' : '') + '">🏀 篮球</button>' +
      '</div>';

    days.forEach(function (day) {
      var r = day.round, meta = day.meta;
      var thisWeek = isThisWeek(meta.date);
      var photos = (DATA.schedulePhotos || []).filter(function (p) { return p.round === r; });
      html += '<div class="round-block" id="round-' + r + '">';
      html += '<div class="round-title day-heading"><span class="dot"></span><span class="round-name">' + esc(day.label) + '</span>' +
        (meta.date ? '<span class="day-date">' + esc(meta.date) + ' ' + weekdayOf(meta.date) + '</span>' : '') +
        (thisWeek ? '<span class="week badge done">本周</span>' : '') + '</div>';
      photos.forEach(function (p) {
        html += '<div class="card"><img class="schedule-photo" src="' + esc(p.url) + '" alt="第' + r + '轮赛程图"></div>';
      });
      [1, 2].forEach(function (s) {
        var list = day.games.filter(function (m) { return (m.session || 1) === s; });
        if (!list.length) return;
        var sm = sessionMeta(s);
        html += '<div class="round-title session-title session-' + s + '"><span class="dot"></span>' +
          esc(sm.label) + '<span class="week">' + esc(list.every(function (m) { return m.sport === list[0].sport; }) ?
            fixtureLabel(list[0]) : sm.desc) + '</span></div>';
        if (day.hasMakeup && !day.singleSport && !CLASS_FILTER) {
          html += parallelFixturesHTML(list);
          return;
        }
        html += '<div class="card">';
        list.forEach(function (m) { html += matchRowHTML(m); });
        html += '</div>';
      });
      html += '</div>';
    });
    if (READONLY) {
      html += '<div class="hint" style="text-align:center;padding:2px 0 10px">' +
        '<a href="./" style="color:var(--muted);text-decoration:none">裁判 / 组委会入口 →</a></div>';
    }
    return html;
  }

  function statusBadge(m) {
    const style = L.final(m) ? 'done' : m.status === 'live' ? 'live' : 'pending';
    return '<span class="badge ' + style + '">' + esc(m._local ? '待同步' : L.status(m)) + '</span>';
  }
  function matchRowHTML(m) {
    var done = L.final(m);
    var aWin = done && m.scoreA > m.scoreB, bWin = done && m.scoreB > m.scoreA;
    var meta = [esc(officials(m))];
    if (m.venue) meta.push('📍' + esc(m.venue));
    if (m.matchdayRound) meta.push('第' + esc(m.round) + '轮补赛');
    else if (m.date) meta.push('🕒' + esc(m.date));
    if (m.photos && m.photos.length) meta.push('📷' + m.photos.length);
    return '<div class="match match-' + m.sport + '" data-id="' + esc(m.id) + '">' +
      '<span class="tag ' + m.sport + '">' + sportName(m.sport) + '</span>' +
      '<div class="teams">' +
      '<div class="row ' + (done ? (aWin ? 'win' : (bWin ? 'lose' : '')) : '') + '"><span class="cls">' + teamName(m.a) + '</span><span class="sc">' + (done || m.status === 'live' ? m.scoreA : '-') + '</span></div>' +
      '<div class="row ' + (done ? (bWin ? 'win' : (aWin ? 'lose' : '')) : '') + '"><span class="cls">' + teamName(m.b) + '</span><span class="sc">' + (done || m.status === 'live' ? m.scoreB : '-') + '</span></div>' +
      (meta.length ? '<div class="meta">' + meta.join(' ') + '</div>' : '') +
      '</div>' +
      '<div class="right">' + statusBadge(m) + '</div>' +
      '</div>';
  }

  /* ---------- 渲染：积分榜 ---------- */
  function groupTable(sport, parity, title) {
    var rows = standings(sport, parity);
    var unit = sport === 'football' ? '球' : '分';
    var basketball = sport === 'basketball';
    var html = '<div class="round-title ranking-group ranking-' + sport + '"><span class="dot"></span>' + title + '</div>';
    if (!rows.length) { return html + '<div class="card"><div class="empty">暂无数据</div></div>'; }
    html += '<div class="card standing-card"><table><thead><tr><th class="rk"></th>' +
      '<th style="text-align:left;padding-left:12px">班级</th><th>积分</th><th>升降</th><th>近五场</th><th>连胜</th><th>场</th><th>胜</th>' +
      (basketball ? '<th>负</th>' : '<th>平</th><th>负</th>') +
      '<th>进' + unit + '</th><th>失' + unit + '</th><th>净</th></tr></thead><tbody>';
    rows.forEach(function (r, i) {
      var cls = i === 0 ? 'rank1' : (i === 1 ? 'rank2' : (i === 2 ? 'rank3' : ''));
      html += '<tr class="' + cls + '"><td class="rk"><span>' + (i + 1) + '</span></td>' +
        '<td class="name">' + teamName(r.cls) + '</td><td class="pts">' + r.pts + '</td>' +
        '<td class="' + (r.delta > 0 ? 'rise' : r.delta < 0 ? 'fall' : '') + '">' + r.trend + '</td>' +
        '<td class="form">' + (r.form.map(t => '<i class="form-' + t + '">' + t + '</i>').join('') || '—') + '</td>' +
        '<td>' + r.streak + '</td><td class="num">' + r.p + '</td>' +
        '<td class="num">' + r.w + '</td>' +
        (basketball ? '<td class="num">' + r.l + '</td>' : '<td class="num">' + r.d + '</td><td class="num">' + r.l + '</td>') +
        '<td class="num">' + r.gf + '</td><td class="num">' + r.ga + '</td>' +
        '<td class="num">' + (r.gd > 0 ? '+' : '') + r.gd + '</td></tr>';
    });
    html += '</tbody></table></div>';
    return html;
  }

  function standingsHTML() {
    var stats = leagueStats();
    var html = '<section class="view-head view-head-rank"><span class="view-kicker">RANKING BOARD</span><h2>积分榜</h2>' +
      '<p>已完成 ' + stats.finished + ' 场比赛 · 单、双数组班分别排名</p>' +
      '<p>升降对比本组上一比赛日 · 近五场从左至右由早到晚</p>' +
      '<button class="op-link" data-export>导出全赛季 Excel：成绩、积分、赛程 ↓</button></section>';
    ['football', 'basketball'].forEach(function (sp) {
      html += '<div class="card-hd sport-board sport-board-' + sp + '">' +
        '<h2>' + (sp === 'football' ? '⚽ 足球积分榜' : '🏀 篮球积分榜') + '</h2>' +
        '<span class="sub">16 个班全部参加</span></div>';
      html += groupTable(sp, 1, '单数组班（1/3/5/7/9/11/13/15班）');
      html += groupTable(sp, 0, '双数组班（2/4/6/8/10/12/14/16班）');
      var P = pointsFor(sp);
      var rule = sp === 'basketball'
        ? '胜' + P.win + '分 · 负' + P.lose + '分 · 不设平局'
        : '胜' + P.win + '分 · 平' + P.draw + '分 · 负' + P.lose + '分';
      html += '<div class="legend board-legend">' +
        rule + '；同分先比净' + (sp === 'football' ? '球' : '分') + '，再比进' + (sp === 'football' ? '球' : '分') + '</div>';
      html += '<div style="height:12px"></div>';
    });
    return html;
  }

  /* ---------- 渲染：学校吉尼斯纪录挑战榜 ---------- */
  function recordPanelHTML(event, gender) {
    var rows = rankingEntries(event, gender).slice(0, podiumSize());
    var isTeacher = isTeacherEvent(event.id);
    var html = '<section class="record-panel record-panel-' + gender + '">' +
      '<div class="record-panel-hd"><span class="record-gender gender-' + gender + '">' + genderName(gender) + '</span>' +
      '<span class="record-panel-rule">' + esc(recordDirectionLabel(event)) + '</span></div>';
    if (!rows.length) {
      html += '<div class="record-empty"><span>☆</span>等待首位挑战者</div>';
    } else {
      html += '<ol class="record-list">';
      rows.forEach(function (entry, index) {
        var place = index + 1;
        var suffix = recordDateLabel(entry);
        html += '<li class="record-row record-place-' + place + '">' +
          '<span class="record-place">' + (place === 1 ? '纪录' : place) + '</span>' +
          '<div class="record-person"><strong>' + esc(entry.name || '未填写姓名') + '</strong>' +
          (!isTeacher && entry.classNo ? '<span>' + esc(teamName(entry.classNo)) + '</span>' : '') +
          (isTeacher ? '<span class="teacher-tag">教师</span>' : '') +
          (suffix ? '<small>' + esc(suffix) + '</small>' : '') +
          '</div><div class="record-value">' + esc(formatRecordValue(entry.value, event)) + '</div></li>';
      });
      html += '</ol>';
    }
    return html + '</section>';
  }

  function recordEventHTML(meta) {
    var event = meta.event;
    var genders = guinnessGenders(event);
    var html = '<article class="record-event">' +
      '<div class="record-event-hd"><div><span class="record-event-category">' + esc(meta.category.icon || '🌟') + ' ' + esc(meta.category.label) + '</span>' +
      '<h3>' + esc(event.name) + '</h3></div><span class="record-unit">' + esc(event.unit || '成绩') + '</span></div>' +
      '<div class="record-panels">';
    genders.forEach(function (gender) { html += recordPanelHTML(event, gender); });
    return html + '</div></article>';
  }

  function guinnessHTML() {
    var categories = guinnessCategories();
    var entries = guinnessEntries();
    var eventCount = allGuinnessEvents().length;
    // 学生/教师标签切换
    var html = '<section class="guinness-hero"><div class="guinness-hero-mark">🌟</div><div>' +
      '<span class="view-kicker">CAMPUS GUINNESS CHALLENGE</span><h2>学校吉尼斯纪录挑战榜</h2>' +
      '<p>所有项目均设男子、女子组别，各组公开展示前 ' + podiumSize() + ' 名，第一名为当前纪录保持者。</p></div>' +
      '<div class="guinness-hero-stats"><div><strong>' + eventCount + '</strong><span>挑战项目</span></div><div><strong>' + entries.length + '</strong><span>已录成绩</span></div></div></section>';
    // 学生/教师切换标签
    html += '<div class="guinness-tabs" role="tablist" aria-label="吉尼斯分组"><button data-guinness-tab="student" class="' + (GUINNESS_TAB === 'student' ? 'on' : '') + '">👨‍🎓 学生挑战</button><button data-guinness-tab="teacher" class="' + (GUINNESS_TAB === 'teacher' ? 'on' : '') + '">👨‍🏫 教师纪录</button></div>';
    if (GUINNESS_TAB === 'teacher') {
      // 教师纪录：镜像学生全部项目，按类别分组展示，并支持类别筛选
      var tCats = teacherCategories();
      var tFiltered = tCats.filter(function (c) { return TEACHER_RECORD_FILTER === 'all' || c.id === TEACHER_RECORD_FILTER; });
      html += '<div class="record-filter" role="tablist" aria-label="教师挑战类别筛选"><button data-teacher-filter="all" class="' + (TEACHER_RECORD_FILTER === 'all' ? 'on' : '') + '">全部</button>';
      tCats.forEach(function (c) {
        html += '<button data-teacher-filter="' + esc(c.id) + '" class="' + (TEACHER_RECORD_FILTER === c.id ? 'on' : '') + '">' + esc(c.icon || '🌟') + esc(c.label) + '</button>';
      });
      html += '</div><div class="record-guide"><strong>教师榜单规则</strong><span>教师项目与学生一致，按项目和男女组展示；教师在录入页选「教师」身份即可登记，无需填写班级。距离、次数、角度和重量取高，跑步用时取低。</span></div>';
      tFiltered.forEach(function (cat) {
        html += '<section class="record-category record-tone-' + esc(cat.color || 'purple') + '"><div class="record-category-hd">' +
          '<span class="record-category-icon">' + esc(cat.icon || '👨‍🏫') + '</span><div><span>' + esc(cat.label.toUpperCase ? cat.label.toUpperCase() : cat.label) + '</span><h2>' + esc(cat.label) + '</h2></div>' +
          '<em>' + (cat.events || []).length + ' 项</em></div><div class="record-grid">';
        (cat.events || []).forEach(function (event) { html += recordEventHTML({ category: cat, event: event }); });
        html += '</div></section>';
      });
      if (!tFiltered.length) html += '<div class="card"><div class="empty">暂未配置教师挑战项目</div></div>';
      return html;
    }
    // 学生挑战：原有逻辑
    var filtered = categories.filter(function (category) { return RECORD_FILTER === 'all' || category.id === RECORD_FILTER; });
    html += '<div class="record-filter" role="tablist" aria-label="挑战类别筛选"><button data-record-filter="all" class="' + (RECORD_FILTER === 'all' ? 'on' : '') + '">全部</button>';
    categories.forEach(function (category) {
      if (category.id === 'teacher') return; // 学生页不显示教师类别筛选按钮
      html += '<button data-record-filter="' + esc(category.id) + '" class="' + (RECORD_FILTER === category.id ? 'on' : '') + '">' + esc(category.icon || '🌟') + esc(category.label) + '</button>';
    });
    html += '</div><div class="record-guide"><strong>榜单规则</strong><span>系统保留全部挑战成绩，榜单按项目和性别自动排序；距离、次数、角度和重量取高，跑步用时取低。</span></div>';
    filtered.forEach(function (category) {
      if (category.id === 'teacher') return;
      html += '<section class="record-category record-tone-' + esc(category.color || 'blue') + '"><div class="record-category-hd">' +
        '<span class="record-category-icon">' + esc(category.icon || '🌟') + '</span><div><span>' + esc(category.label.toUpperCase ? category.label.toUpperCase() : category.label) + '</span><h2>' + esc(category.label) + '</h2></div>' +
        '<em>' + (category.events || []).length + ' 项</em></div><div class="record-grid">';
      (category.events || []).forEach(function (event) { html += recordEventHTML({ category: category, event: event }); });
      html += '</div></section>';
    });
    if (!filtered.length) html += '<div class="card"><div class="empty">暂未配置挑战项目</div></div>';
    return html;
  }

  function guinnessAdminHTML() {
    var metas = allGuinnessEvents();
    if (!metas.length) return '';
    var meta = metas[0], event = meta.event;
    var recent = guinnessEntries().slice().sort(function (a, b) {
      return String(b.createdAt || b.recordedAt || '').localeCompare(String(a.createdAt || a.recordedAt || ''));
    }).slice(0, 10);
    var html = '<div class="card record-admin-card"><div class="card-hd"><h2>🌟 吉尼斯挑战录入</h2><span class="sub">公开显示每项前三</span></div><div class="sheet-body">' +
      '<div class="hint">录入后自动刷新男子 / 女子榜单，保留全部成绩。请核对学生完整姓名。</div><div style="height:10px"></div>' +
      // 学生/教师切换
      '<div class="row2"><div class="field"><label>身份</label><select id="recordRole"><option value="student">学生</option><option value="teacher">教师</option></select></div>' +
      '<div class="field"><label>挑战项目</label><select id="recordEvent">' + recordEventOptions(event.id, false) + '</select></div></div>' +
      '<div class="row2"><div class="field"><label>挑战者姓名</label><input type="text" id="recordName" maxlength="20" placeholder="请输入姓名"></div>' +
      '<div class="field" id="recordClassField"><label>所在班级</label><select id="recordClass">' + classOptions(1) + '</select></div></div>' +
      '<div class="row2"><div class="field"><label>组别</label><select id="recordGender">' + genderOptions(event, guinnessGenders(event)[0]) + '</select></div>' +
      '<div class="field"><label id="recordResultLabel">挑战成绩（' + esc(event.unit || '成绩') + '）</label><input type="text" id="recordResult" inputmode="decimal" placeholder="' + esc(event.hint || '请输入成绩') + '"></div></div>' +
      '<div class="row2"><div class="field"><label>挑战日期</label><input type="date" id="recordDate" value="' + todayInputValue() + '"></div>' +
      '<div class="field"><label>备注（可留空）</label><input type="text" id="recordNote" maxlength="60" placeholder="例如 测试地点、裁判确认"></div></div>' +
      '<div id="recordRule" class="hint" style="margin:-4px 0 12px">排序规则：' + esc(recordDirectionLabel(event)) + '。' + esc(event.hint || '') + '</div>' +
      '<button class="btn" id="saveRecordBtn">保存挑战成绩并更新榜单</button></div></div>';
    html += '<div class="card record-admin-history"><div class="card-hd"><h2>最近录入</h2><span class="sub">删除后重新排序</span></div>';
    if (!recent.length) {
      html += '<div class="empty">还没有录入挑战成绩</div>';
    } else {
      recent.forEach(function (entry) {
        var entryMeta = guinnessEventMeta(entry.eventId);
        if (!entryMeta) return;
        var roleLabel = entry.isTeacher ? '教师' : (entry.classNo ? esc(teamName(entry.classNo)) : '班级未填');
        html += '<div class="record-history-row"><div><strong>' + esc(entry.name || '未填写姓名') + '</strong><span>' + roleLabel + ' · ' + esc(genderName(entry.gender)) + ' · ' + esc(entryMeta.event.name) + '</span>' +
          '<small>' + esc(formatRecordValue(entry.value, entryMeta.event)) + (recordDateLabel(entry) ? ' · ' + esc(recordDateLabel(entry)) : '') + '</small></div>' +
          '<button class="record-delete" data-record-delete="' + esc(entry.id) + '" aria-label="删除这条挑战成绩">删除</button></div>';
      });
    }
    return html + '</div>';
  }

  /* ---------- 渲染：录入（管理） ---------- */
  function adminHTML() {
    if (!isAdmin) {
      return '<div class="card"><div class="card-hd"><h2>裁判 / 组委会入口</h2></div><div class="sheet-body">' +
        '<div class="field"><label>管理口令</label><input type="password" id="codeInput" inputmode="numeric" placeholder="输入口令"></div>' +
        '<div class="field"><label>GitHub Token（只存在本机，不会上传）</label><input type="password" id="tokenInput" placeholder="ghp_… / github_pat_…" value="' + esc(token) + '"></div>' +
        '<button class="btn" id="unlockBtn">进入录入</button>' +
        '<div class="divider"></div>' +
        '<div class="hint">Token 申请：GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → 只选这个仓库，权限勾 <code>Contents: Read and write</code> → 生成后粘贴到这里。Token 只保存在本机浏览器，请勿发到群里、二维码或链接里。</div>' +
        '</div></div>';
    }

    var pendings = (DATA.matches || []).filter(function (m) { return !L.final(m); });
    var thisWeek = (DATA.matches || []).filter(function (m) { return isThisWeek(matchDate(m)); }).sort(fixtureOrder);

    var html = operationHTML() + '<div class="card"><div class="card-hd"><h2>快速录入</h2><span class="sub">点比赛即填</span></div>';
    if (thisWeek.length) {
      html += '<div class="round-title" style="padding:8px 14px 4px"><span class="dot"></span>本周场次</div>';
      thisWeek.forEach(function (m, i) {
        var prev = thisWeek[i - 1];
        if (!prev || prev.session !== m.session || prev.sport !== m.sport || prev.round !== m.round) {
          html += '<div class="quick-session">' + esc(sessionMeta(m.session || 1).label + ' · ' + fixtureLabel(m)) + '</div>';
        }
        html += matchRowHTML(m);
      });
    }
    var rest = pendings.filter(function (m) { return thisWeek.indexOf(m) < 0; });
    if (rest.length) {
      html += '<div class="round-title" style="padding:8px 14px 4px"><span class="dot"></span>其他待录（' + rest.length + '）</div>';
      rest.slice(0, 30).forEach(function (m) { html += matchRowHTML(m); });
    }
    if (!pendings.length) html += '<div class="empty">全部比赛已录完 🎉</div>';
    html += '</div>';

    html += guinnessAdminHTML();

    html += '<div class="card"><div class="card-hd"><h2>GitHub Token</h2>' +
      '<span class="sub">' + (token ? '已填写 ✅' : '未填写 ❌') + '</span></div><div class="sheet-body">' +
      (token
        ? '<div class="hint">已存在本机：' + esc(token.slice(0, 7)) + '••••••　<a href="https://github.com/settings/tokens" target="_blank" rel="noopener">GitHub 令牌管理</a></div>'
        : '<div class="warn">没填 Token 就保存不了数据。请在 GitHub 的 Fine-grained tokens 中创建 Token：只选择当前仓库，权限勾 <code>Contents: Read and write</code>，再复制粘贴到这里。</div>') +
      '<div style="height:8px"></div>' +
      '<input type="password" id="tokenInput2" placeholder="ghp_… / github_pat_…" value="' + esc(token) + '">' +
      '<div class="btn-row"><button class="btn ghost sm" id="saveTokenBtn">保存 Token</button>' +
      '<button class="btn ghost sm" id="testConnBtn">🔌 测试能否写入</button></div>' +
      '<div id="connResult" class="hint" style="margin-top:10px"></div>' +
      '</div></div>';

    var nDraft = draftCount();
    html += '<div class="card"><div class="card-hd"><h2>本机暂存 / 诊断</h2>' +
      '<span class="sub">' + (nDraft ? nDraft + ' 场待同步' : '无待同步') + '</span></div><div class="sheet-body">' +
      '<div class="hint">比分可以先存在本机（标记为「待同步」），有网或有 Token 时再一键上传。比赛现场网络差也能正常录。</div>' +
      '<div style="height:8px"></div>' +
      '<div class="btn-row"><button class="btn ghost sm" id="syncDraftsBtn">⬆️ 同步暂存（' + nDraft + '）</button>' +
      '<button class="btn ghost sm" id="diagBtn">🩺 运行诊断</button></div>' +
      '<pre id="diagOut" class="hint" style="display:none;white-space:pre-wrap;word-break:break-all;background:#f7f8fa;border:1px solid var(--line);border-radius:10px;padding:10px;margin:10px 0 0;max-height:260px;overflow:auto"></pre>' +
      '</div></div>';

    var rounds = DATA.rounds.slice().sort((a,b) => a.date.localeCompare(b.date));
    html += '<div class="card"><div class="card-hd"><h2>拍照上传赛程表</h2><span class="sub">每周一张</span></div><div class="sheet-body">' +
      '<div class="row2"><div class="field"><label>属于第几轮</label><select id="schedRound">' +
      rounds.map(function (r) { return '<option value="' + esc(r.round) + '">' + esc(r.label || ('第' + r.round + '轮')) + '</option>'; }).join('') +
      '</select></div></div>' +
      '<input type="file" id="schedPhoto" accept="image/*" capture="environment" hidden>' +
      '<button class="btn ghost" id="schedPhotoBtn">📷 拍照 / 选择赛程图</button>' +
      '<div class="photos" style="margin-top:10px">' + (DATA.schedulePhotos || []).map(function (p, i) {
        return '<div class="ph"><img src="' + esc(p.url) + '"><button class="del" data-sched-del="' + i + '">×</button></div>';
      }).join('') + '</div>' +
      '</div></div>';

    html += '<div class="card"><div class="card-hd"><h2>分享与设置</h2></div><div class="sheet-body">' +
      '<button class="btn ghost" id="qrBtn">📱 生成访问二维码</button>' +
      '<div class="btn-row"><button class="btn ghost sm" id="refreshBtn">重新拉取数据</button>' +
      '<button class="btn danger sm" id="lockBtn">退出录入</button></div>' +
      '<a class="btn ghost sm" style="margin-top:9px;text-align:center;text-decoration:none" href="qrcodes.html" target="_blank" rel="noopener">🗂️ 打开全部班级二维码发放页</a>' +
      '<div class="divider"></div>' +
      '<div class="hint">当前仓库：<code>' + esc(OWNER + '/' + REPO) + '</code>　口令在 <code>config.js</code> 里改。<br>所有人打开网页都能看赛程和积分；只有输入口令的这台设备能改数据。</div>' +
      '</div></div>';

    return html;
  }

  /* 按项目给不同的快捷比分，避免足球比赛误点 20:15 */
  function quickScores(sport) {
    if (sport === 'football') {
      return [['0:0', 0, 0], ['1:0', 1, 0], ['2:0', 2, 0], ['2:1', 2, 1], ['3:0', 3, 0], ['3:2', 3, 2], ['4:2', 4, 2], ['5:3', 5, 3]];
    }
    return [['10:8', 10, 8], ['15:12', 15, 12], ['20:15', 20, 15], ['25:20', 25, 20], ['30:22', 30, 22], ['40:35', 40, 35]];
  }

  /* ---------- 比赛详情弹层 ---------- */
  function openMatch(id) {
    var m = (DATA.matches || []).filter(function (x) { return x.id === id; })[0];
    if (!m) return;
    var done = L.final(m);
    var html = '<div class="sheet-hd"><h3>' + esc(fixtureLabel(m)) + ' ' +
      sessionMeta(m.session || 1).label + ' · ' + teamName(m.a) + ' vs ' + teamName(m.b) + '</h3>' +
      '<button class="close" data-close>×</button></div><div class="sheet-body">';

    html += '<div class="hint" style="margin-bottom:10px">📍 ' + esc(m.venue || '未指定场地') +
      (matchDate(m) ? '　🕒 ' + esc(matchDate(m)) : '') + '<br>' + esc(officials(m)) + '　' + statusBadge(m) + '</div>';

    if (isAdmin && !token) {
      html += '<div class="warn">还没填 GitHub Token，现在保存不了。回到「录入」页把 Token 粘贴进去即可。</div><div style="height:10px"></div>';
    }

    if (isAdmin) {
      beginEdit();
      html += matchSettings(m);
      html += '<div class="field"><label>比分（点加减，或选常见比分）</label>' +
        '<div class="score-edit">' +
        '<div class="side"><div class="cls">' + teamName(m.a) + '</div><div class="stepper">' +
        '<button data-score="a" data-d="-1">−</button><span class="val" id="scoreA">' + (m.scoreA == null ? 0 : m.scoreA) + '</span>' +
        '<button data-score="a" data-d="1">+</button></div></div>' +
        '<span class="vs">:</span>' +
        '<div class="side"><div class="cls">' + teamName(m.b) + '</div><div class="stepper">' +
        '<button data-score="b" data-d="-1">−</button><span class="val" id="scoreB">' + (m.scoreB == null ? 0 : m.scoreB) + '</span>' +
        '<button data-score="b" data-d="1">+</button></div></div></div>' +
        '<div class="quick">' + quickScores(m.sport)
          .map(function (q) { return '<button data-quick="' + q[1] + ',' + q[2] + '">' + q[0] + '</button>'; }).join('') + '</div></div>';

      html += '<div class="field"><label>现场照片（成绩表 / 合影，自动压缩）</label>' +
        '<div class="photos">' + (m.photos || []).map(function (u, i) {
          return '<div class="ph"><img src="' + esc(u) + '"><button class="del" data-photo-del="' + i + '">×</button></div>';
        }).join('') +
        '<div class="add-photo" id="addPhoto"><span class="plus">＋</span>拍照</div></div>' +
        '<input type="file" id="photoInput" accept="image/*" capture="environment" hidden></div>';

      html += '<div class="field"><label>备注（弃权、天气、加时等）</label>' +
        '<textarea id="note" placeholder="可留空">' + esc(m.note || '') + '</textarea></div>';

      html += '<button class="btn" id="saveMatch">保存并同步</button>';
      if (m.scoreA != null) html += '<button class="btn ghost sm" id="clearScore">清除成绩，恢复待赛</button>';
    } else {
      html += '<div class="card" style="margin-bottom:12px"><div class="card-hd"><h2>比分</h2></div>' +
        '<div class="score-sum"><div class="box"><div class="n">' + (done || m.status === 'live' ? m.scoreA : '-') + '</div><div class="l">' + teamName(m.a) + '</div></div>' +
        '<div class="box"><div class="n">' + (done || m.status === 'live' ? m.scoreB : '-') + '</div><div class="l">' + teamName(m.b) + '</div></div></div></div>';
      if (m.note) html += '<div class="warn">' + esc(m.note) + '</div>';
      if ((m.photos || []).length) {
        html += '<div class="field"><label>现场照片</label><div class="photos">' +
          m.photos.map(function (u) { return '<div class="ph"><img src="' + esc(u) + '"></div>'; }).join('') + '</div></div>';
      }
      html += '<div class="hint">查看赛程和积分不需要口令；如需录入比分，请在「录入」页输入口令。</div>';
    }
    html += '</div>';
    showSheet(html, m);
    if (isAdmin) switchStatus();
  }

  function showSheet(html, ctx) {
    var sheet = $('#sheet');
    sheet.innerHTML = html;
    sheet.dataset.ctx = ctx ? ctx.id : '';
    $('#sheetMask').hidden = false;
    sheet.hidden = false;
    sheet.scrollTop = 0;
  }
  function closeSheet() {
    editing = null;
    $('#sheet').hidden = true;
    $('#sheetMask').hidden = true;
    $('#sheet').innerHTML = '';
  }

  /* ---------- 事件 ---------- */
  function render() {
    if (!DATA) return;
    healGuinnessNames(DATA);
    $('#appTitle').textContent = CFG.title || DATA.title || '班级球类联赛';
    var brandKicker = $('#brandKicker');
    if (brandKicker) brandKicker.textContent = (CFG.brand && CFG.brand.kicker) || '2026 CAMPUS LEAGUE';
    // 只读模式：隐藏「录入」页签，且不允许停留在该页
    var adminTab = document.querySelector('.tab[data-view="admin"]');
    if (adminTab) adminTab.style.display = READONLY ? 'none' : '';
    if (READONLY && VIEW === 'admin') VIEW = 'schedule';
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.view === VIEW);
    });
    if (VIEW === 'schedule') app.innerHTML = scheduleHTML();
    else if (VIEW === 'standings') app.innerHTML = standingsHTML();
    else if (VIEW === 'guinness') app.innerHTML = guinnessHTML();
    else app.innerHTML = adminHTML();
    window.scrollTo(0, 0);
  }

  document.addEventListener('click', function (e) {
    if (saving) return;
    if (e.target.closest('[data-export]')) {
      try { window.LeagueExcel.download(DATA, standings); }
      catch (err) { toast('导出失败：' + err.message); }
      return;
    }
    if (e.target.closest('[data-tool]')) return openTool(e.target.closest('[data-tool]').dataset.tool);
    if (e.target.dataset.openGame) {
      if (discardOK()) openMatch(e.target.dataset.openGame);
      return;
    }
    if (e.target.id === 'preview') {
      try { preview(); } catch (err) { showSheetError(err.message); }
      return;
    }
    if (e.target.id === 'opSave' || e.target.id === 'saveMatch') {
      saveOperation().catch(err => showSheetError(err.message));
      return;
    }
    if (e.target.id === 'clearScore') {
      $('#gameState').value = 'pending';
      saveOperation().catch(err => showSheetError(err.message));
      return;
    }
    var tab = e.target.closest('.tab');
    if (tab) {
      document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
      tab.classList.add('active');
      VIEW = tab.dataset.view;
      render();
      return;
    }
    var recordFilter = e.target.closest('[data-record-filter]');
    if (recordFilter) { RECORD_FILTER = recordFilter.dataset.recordFilter || 'all'; render(); return; }
    var guinnessTab = e.target.closest('[data-guinness-tab]');
    if (guinnessTab) { GUINNESS_TAB = guinnessTab.dataset.guinnessTab || 'student'; render(); return; }
    var teacherFilter = e.target.closest('[data-teacher-filter]');
    if (teacherFilter) { TEACHER_RECORD_FILTER = teacherFilter.dataset.teacherFilter || 'all'; render(); return; }
    var seg = e.target.closest('.seg button');
    if (seg) { SPORT_FILTER = seg.dataset.sport; render(); return; }

    var jump = e.target.closest('[data-jump-round]');
    if (jump) {
      var target = document.getElementById('round-' + jump.dataset.jumpRound);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    var m = e.target.closest('.match');
    if (m && m.dataset.id) { openMatch(m.dataset.id); return; }

    if (e.target.closest('[data-close]')) { if (discardOK()) closeSheet(); return; }
    if (e.target.id === 'sheetMask') { if (discardOK()) closeSheet(); return; }

    // 比分加减
    var step = e.target.closest('[data-score]');
    if (step) {
      var el = $('#' + (step.dataset.score === 'a' ? 'scoreA' : 'scoreB'));
      var v = Math.max(0, (parseInt(el.textContent, 10) || 0) + parseInt(step.dataset.d, 10));
      scoreTouched();
      el.textContent = v;
      return;
    }
    var q = e.target.closest('[data-quick]');
    if (q) {
      scoreTouched();
      var p = q.dataset.quick.split(',');
      $('#scoreA').textContent = p[0]; $('#scoreB').textContent = p[1];
      return;
    }
    // 删除照片
    var pd = e.target.closest('[data-photo-del]');
    if (pd) { sheetDelPhoto(parseInt(pd.dataset.photoDel, 10)); return; }
    var sd = e.target.closest('[data-sched-del]');
    if (sd) { sheetDelSchedulePhoto(parseInt(sd.dataset.schedDel, 10)); return; }
    var recordDel = e.target.closest('[data-record-delete]');
    if (recordDel) { deleteGuinnessRecord(recordDel.dataset.recordDelete); return; }

    if (e.target.id === 'addPhoto') { $('#photoInput').click(); return; }
    if (e.target.id === 'saveRecordBtn') { saveGuinnessRecord(); return; }
    if (e.target.id === 'unlockBtn') { unlock(); return; }
    if (e.target.id === 'schedPhotoBtn') { $('#schedPhoto').click(); return; }
    if (e.target.id === 'qrBtn') { showQR(); return; }
    if (e.target.id === 'saveTokenBtn') {
      var t2 = $('#tokenInput2').value.trim();
      if (!t2) { toast('请粘贴 Token'); return; }
      token = t2; localStorage.setItem(TOKEN_KEY, t2);
      render(); toast('Token 已保存到本机');
      return;
    }
    if (e.target.id === 'testConnBtn') { testConn(); return; }
    if (e.target.id === 'syncDraftsBtn') { syncDrafts(); return; }
    if (e.target.id === 'diagBtn') { runDiag(); return; }
    if (e.target.id === 'refreshBtn') { refreshRemote().then(function (ok) { render(); toast(ok ? '已刷新到最新' : '实时刷新未连上，显示的是本地数据'); }); return; }
    if (e.target.id === 'lockBtn') {
      localStorage.removeItem(UNLOCK_KEY);
      isAdmin = false; render(); toast('已退出录入');
      return;
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target.id === 'opDay') {
      if (discardOK()) openTool(editing.mode, +e.target.value);
      else e.target.value = editing.day;
      return;
    }
    if (e.target.id === 'gameState') { switchStatus(); return; }
    if (e.target.id === 'classFilter') {
      var cls = parseInt(e.target.value || '0', 10) || 0;
      saveClassFilter(cls);
      render();
      return;
    }
    if (e.target.id === 'recordEvent' || e.target.id === 'recordRole') {
      syncGuinnessRecordForm();
      return;
    }
    if (e.target.id === 'photoInput' && e.target.files[0]) {
      var f = e.target.files[0];
      compressImage(f, 1100, 0.62).then(function (dataUrl) {
        var id = $('#sheet').dataset.ctx;
        toast('上传中…');
        return uploadPhoto(dataUrl, id || 'm').then(function (url) {
          var mm = findMatch(id);
          mm.photos = mm.photos || [];
          mm.photos.push(url);
          markPending('match', id, mm);
          openMatch(id);
          return saveAll('添加比赛照片 ' + id);
        }).then(function () { openMatch(id); toast('照片已上传'); });
      }).catch(function (err) { toast('照片处理失败：' + err.message); });
      e.target.value = '';
    }
    if (e.target.id === 'schedPhoto' && e.target.files[0]) {
      var file = e.target.files[0];
      var rnd = $('#schedRound') ? $('#schedRound').value : '1';
      compressImage(file, 1400, 0.7).then(function (dataUrl) {
        toast('上传中…');
        return uploadPhoto(dataUrl, 'schedule-r' + rnd).then(function (url) {
          DATA.schedulePhotos = DATA.schedulePhotos || [];
          DATA.schedulePhotos.push({ url: url, round: Number(rnd), at: new Date().toISOString() });
          markPending('schedulePhotos', null, DATA.schedulePhotos);
          return saveAll('上传第' + rnd + '轮赛程图');
        }).then(function () { render(); toast('赛程图已上传'); });
      }).catch(function (err) { toast('上传失败：' + err.message); });
      e.target.value = '';
    }
  });

  function findMatch(id) {
    return (DATA.matches || []).filter(function (x) { return x.id === id; })[0];
  }

  /* ---------- 赛事工作台 ---------- */
  let editing = null, saving = false;
  const copyOf = data => JSON.parse(JSON.stringify(data));
  const matchIn = (data, id) => data.matches.find(m => m.id === id);
  const selected = (val, current) => val === current ? ' selected' : '';
  function snapshot() {
    const data = copyOf(DATA);
    data.matches.forEach(m => { delete m._local; });
    return data;
  }
  function beginEdit() {
    editing = { base: snapshot(), mode: 'single', dirty: false };
  }
  function operationHTML() {
    return '<section class="card"><div class="card-hd"><h2>赛事工作台</h2><span class="sub">全赛季</span></div>' +
      '<div class="op-actions"><button class="btn" data-tool="batch">批量录入比分</button>' +
      '<button class="btn ghost" data-tool="schedule">赛程管理</button>' +
      '<button class="btn ghost" data-tool="generate">新增轮次 · 自动排赛</button>' +
      '<button class="btn ghost" data-export>导出 Excel</button></div>' +
      '<p class="hint">调整对阵、场地和裁判请进赛程管理。延期、补赛和弃权请点具体场次。</p></section>';
  }

  function panel(title, body) {
    showSheet('<div class="sheet-hd"><h3>' + title + '</h3><button class="close" data-close aria-label="关闭">×</button></div>' +
      '<div class="sheet-body ops">' + body + '</div>');
  }
  function submitBar(title) {
    return '<div class="op-submit"><button class="btn" id="opSave">' + title + '</button></div>';
  }
  function fieldSelect(m) {
    return '<select class="field-no" aria-label="场地">' + [1,2,3,4].map(n =>
      '<option value="' + n + '"' + selected(n,L.court(m)) + '>' + n + '号场</option>').join('') + '</select>';
  }
  function officialsForm(m, clearTime) {
    return '<div class="row2"><label>开赛时间<input type="time" class="start-time" value="' +
      esc(clearTime ? '' : m.time || '') + '"></label><label>裁判<input class="ref" type="text" maxlength="36" placeholder="待定" value="' +
      esc(m.referee || '') + '"></label></div>';
  }
  function matchSettings(m) {
    const options = { pending: '待赛', live: '进行中', finished: '已结束', postponed: '延期', makeup: '安排补赛', forfeit: '弃权' };
    const state = m.status === 'makeup' ? 'pending' : m.status;
    return '<div class="ops field"><label for="gameState">比赛状态</label><select id="gameState">' +
      Object.keys(options).filter(s => s !== 'makeup' || !L.final(m)).map(s =>
        '<option value="' + s + '"' + selected(s,state) + '>' + options[s] + '</option>').join('') + '</select>' +
      '<div id="loserBox"' + (state === 'forfeit' ? '' : ' hidden') + '><select id="loser" aria-label="弃权班级">' +
      '<option value="">选择弃权班级</option>' + [m.a,m.b].map(n => '<option value="' + n + '"' + selected(n,m.forfeit) +
        '>' + n + '班弃权</option>').join('') + '</select><p class="hint">请填写裁判判定的最终比分，按胜负计入积分榜。</p></div>' +
      '<div id="makeupBox" hidden><div class="row2"><label>补赛日期<input type="date" id="newDate"></label>' +
      '<label>补赛场地' + fieldSelect(m) + '</label></div><p class="hint">保留原轮次和节次，只移动本场。请确认新的开赛时间和裁判。</p></div>' +
      officialsForm(m) + '<p class="hint">待赛、延期或安排补赛不记比分。进行中只展示即时比分，结束后才计入积分。</p></div>';
  }

  function openTool(mode, chosen) {
    if (!isAdmin || READONLY) return;
    beginEdit();
    editing.mode = mode;
    if (mode === 'generate') {
      panel('新增轮次 · 自动排赛',
        '<div class="field"><label for="newSport">比赛项目</label><select id="newSport">' +
        '<option value="both">足球和篮球</option><option value="football">仅足球</option><option value="basketball">仅篮球</option></select></div>' +
        '<div class="field"><label for="newDate">比赛日期</label><input type="date" id="newDate"></div>' +
        '<p class="hint">每个项目各排 8 场，按单、双数组和两节课分配。自动避开已排过的对手。预览不会发布。</p>' +
        '<button id="preview" class="btn">生成对阵预览</button>');
      return;
    }
    const data = editing.base;
    const list = data.rounds.filter(r => data.matches.some(m => L.day(m) === r.round))
      .sort((a,b) => b.date.localeCompare(a.date));
    const pending = list.filter(r => data.matches.some(m => L.day(m) === r.round && !L.final(m)));
    if (!list.length) return toast('暂无比赛，请先新增轮次');
    const choice = chosen || (pending.find(r => r.date <= L.today()) || pending[pending.length-1] || list[0]).round;
    editing.day = choice;
    const games = data.matches.filter(m => L.day(m) === choice).sort(fixtureOrder);
    const select = '<div class="field"><label for="opDay">比赛日</label><select id="opDay">' + list.map(r =>
      '<option value="' + r.round + '"' + selected(r.round,choice) + '>' + esc(r.date + ' · ' + r.label) + '</option>').join('') + '</select></div>';
    if (mode === 'batch') {
      panel('批量录入比分', select +
        '<p class="hint">按节次排列。留空不修改，有变化的比分将记为已结束。延期、进行中或弃权请在单场处理。</p>' +
        games.map(batchRow).join('') + submitBar('保存本轮比分'));
    } else {
      panel('赛程管理', select + scheduleForm(games, data.rounds.find(r => r.round === choice).date));
    }
  }

  function batchRow(m) {
    const locked = ['postponed','forfeit','live'].includes(m.status);
    const input = (n,v) => '<input aria-label="' + sportName(m.sport) + n + '班得分" type="text" inputmode="numeric" maxlength="3" ' +
      'placeholder="—" value="' + (v == null ? '' : esc(v)) + '"' + (locked ? ' disabled' : '') + '>';
    return '<div class="batch-row" data-game="' + esc(m.id) + '"><div><small>' + sessionMeta(m.session).label +
      ' · ' + esc(m.venue) + '</small><strong>' + sportName(m.sport) + ' ' + m.a + '班 vs ' + m.b + '班</strong>' +
      (locked ? statusBadge(m) : '') + '</div>' + input(m.a,m.scoreA) + '：' + input(m.b,m.scoreB) + '</div>';
  }
  function scheduleForm(games,d) {
    const adding = editing.mode === 'generate';
    return (adding ? '<h3>' + esc(d + ' · ' + L.label(games)) + '</h3><p class="hint">预览共 ' + games.length + ' 场，确认后才会发布。</p>' :
      '<div class="field"><label for="editDate">调整整个比赛日的日期</label><input type="date" id="editDate" value="' + esc(d) + '"></div>') +
      '<p class="hint">同节可交换对手或场地；已有比分的对阵锁定。时间与裁判可留空。保存前将检查冲突。</p>' +
      games.map(m => {
        const team = n => '<select aria-label="班级" ' + (L.final(m) || m.status === 'live' ? 'disabled' : '') + '>' +
          classNumbers().filter(c => c % 2 === n % 2).map(c =>
            '<option value="' + c + '"' + selected(c,n) + '>' + c + '班</option>').join('') + '</select>';
        return '<div class="arrange" data-game="' + esc(m.id) + '"><strong>' + sessionMeta(m.session).label +
          ' · ' + esc(fixtureLabel(m)) + '</strong>' + statusBadge(m) + '<div class="team-pick">' + team(m.a) +
          ' vs ' + team(m.b) + fieldSelect(m) + '</div>' + officialsForm(m) +
          (!adding && !L.final(m) ? '<button class="op-link" data-open-game="' + esc(m.id) + '">单场状态 / 安排补赛 →</button>' : '') + '</div>';
      }).join('') + submitBar(adding ? '确认新增并发布' : '检查冲突并保存赛程');
  }
  function preview() {
    const d = $('#newDate').value, sport = $('#newSport').value;
    const data = copyOf(editing.base);
    for (const s of sport === 'both' ? ['football','basketball'] : [sport]) L.generate(data, s, d);
    L.check(data);
    editing.preview = data;
    panel('自动排赛预览', scheduleForm(data.matches.slice(editing.base.matches.length),d));
  }
  function readOfficials(el,m) {
    const time = el.querySelector('.start-time').value;
    const ref = el.querySelector('.ref').value.trim();
    if ((m.time || '') !== time) m.time = time;
    if ((m.referee || '') !== ref) m.referee = ref;
  }
  function setDetails(data) {
    const m = matchIn(data, $('#sheet').dataset.ctx);
    const state = $('#gameState').value;
    readOfficials($('#sheet'),m);
    m.note = $('#note').value.trim();
    if (state === 'makeup') {
      L.reschedule(data, m, $('#newDate').value, +$('.field-no').value, m.time || '');
    } else {
      L.result(m, state === 'pending' && m.matchdayRound ? 'makeup' : state, $('#scoreA').textContent, $('#scoreB').textContent, $('#loser').value);
    }
    return '更新' + fixtureLabel(m) + ' ' + teamName(m.a) + ' vs ' + teamName(m.b);
  }

  function setRows(data) {
    const mode = editing.mode;
    if (mode === 'schedule') {
      const d = $('#editDate').value;
      if (!d) throw Error('请选择比赛日期');
      if (data.rounds.some(r => r.round !== editing.day && r.date === d && data.matches.some(m => L.day(m) === r.round))) {
        throw Error('这一天已安排比赛，请在原比赛日调整，或单独安排补赛。');
      }
      data.rounds.find(r => r.round === editing.day).date = d;
    }
    let count = 0;
    for (const el of document.querySelectorAll('#sheet [data-game]')) {
      const m = matchIn(data, el.dataset.game);
      if (mode === 'batch') {
        const [a,b] = el.querySelectorAll('input');
        if (a.disabled || (!a.value.trim() && !b.value.trim())) continue;
        if (L.final(m) && a.value === String(m.scoreA) && b.value === String(m.scoreB)) continue;
        L.result(m, 'finished', a.value.trim(), b.value.trim());
        count++;
      } else {
        const [a,b,field] = el.querySelectorAll('select');
        m.a = +a.value;
        m.b = +b.value;
        if (L.court(m) !== +field.value) m.venue = L.venue(m.sport,field.value);
        if (m.matchdayRound) m.date = L.date(data,m);
        readOfficials(el,m);
      }
    }
    if (mode === 'batch') {
      if (!count) throw Error('没有新增或更改的比分。清除成绩请进入单场。');
      return '批量录入 ' + count + ' 场比分';
    }
    return mode === 'schedule' ? '调整赛程' : '新增' + L.label(data.matches.slice(editing.base.matches.length));
  }
  async function publishChanges(base, next, title) {
    if (READONLY || !isAdmin) throw Error('请先进入录入模式');
    if (!token && !USE_CB) throw Error('请先在录入页填写 GitHub Token');
    sync('保存中…');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const file = USE_CB ? null : await ghGet(DATA_PATH);
        const latest = USE_CB ? await CloudStore.load() : JSON.parse(b64ToUtf8(file.content));
        const merged = L.merge(base,next,latest);
        merged.updatedAt = new Date().toISOString();
        if (USE_CB) await CloudStore.save(merged);
        else {
          const res = await ghPut(DATA_PATH, utf8ToB64(JSON.stringify(merged,null,2)), title, file.sha);
          lastSha = res.content.sha;
        }
        DATA = merged;
        lastSync = Date.now();
        saveCache(DATA);
        sync('已保存 ' + new Date().toTimeString().slice(0,5));
        return;
      } catch (err) {
        if (!attempt && (err.status === 409 || err.status === 422)) continue;
        if (err.status === 401 || err.status === 403) err.message = '请核对 GitHub Token 是否有效并有写入权限';
        if (err.status === 409 || err.status === 422) err.message = '数据版本冲突，请刷新后核对再保存';
        sync('未同步');
        throw err;
      }
    }
  }
  function prepareDrafts(base, next, ids) {
    for (const id of ids) {
      const draft = drafts[id];
      if (draft && draft.base) base.matches[base.matches.findIndex(x => x.id === id)] = draft.base;
      const m = matchIn(next,id);
      if (!m) throw Error('原场次不存在，请先核对数据');
      L.result(m,m.status,m.scoreA,m.scoreB,m.forfeit);
    }
  }
  async function saveOperation() {
    if (saving || !editing || !isAdmin || READONLY) return;
    const {base, mode} = editing;
    const next = copyOf(editing.preview || base);
    const title = mode === 'single' ? setDetails(next) : setRows(next);
    L.check(next);
    const changes = next.matches.filter(m => JSON.stringify(m) !== JSON.stringify(matchIn(base,m.id)));
    if (!changes.length && JSON.stringify(next.rounds) === JSON.stringify(base.rounds)) throw Error('没有更改');
    const overwritten = changes.filter(m => {
      const old = matchIn(base,m.id);
      return old && (L.final(old) || old.status === 'live') &&
        (old.scoreA !== m.scoreA || old.scoreB !== m.scoreB || old.status !== m.status);
    });
    if (overwritten.length && !confirm('将更改或清除 ' + overwritten.length + ' 场已有的比分或状态，确认保存？')) return;
    const ids = changes.map(m => m.id);
    const original = copyOf(base);
    if (['single','batch'].includes(mode)) prepareDrafts(original, next, ids);
    else if (draftCount()) throw Error('有本机暂存比分，请同步后再调整赛程。');
    saving = true;
    $('#sheet').classList.add('busy');
    try {
      await publishChanges(original,next,title);
      ids.forEach(id => { delete drafts[id]; });
      saveDrafts();
      applyDrafts();
      closeSheet();
      render();
      toast(title + '，已保存');
    } catch (e) {
      const scoresOnly = mode === 'batch' || (mode === 'single' && $('#gameState').value !== 'makeup');
      if (scoresOnly && !USE_CB && (!token || e instanceof TypeError) && confirm('未能联网保存。将本次录入暂存在这台设备，稍后再同步？')) {
        for (const m of changes) {
          drafts[m.id] = {
            base: matchIn(original,m.id), ts: Date.now(), scoreA:m.scoreA, scoreB:m.scoreB,
            status:m.status, note:m.note, forfeit:m.forfeit || null, time:m.time || '', referee:m.referee || ''
          };
        }
        saveDrafts();
        applyDrafts();
        closeSheet(); render(); toast('暂存在本机，尚未发布');
      } else throw e;
    } finally {
      saving = false;
      $('#sheet').classList.remove('busy');
    }
  }

  async function syncDrafts() {
    if (saving || !isAdmin || READONLY) return;
    const ids = Object.keys(drafts).filter(id => !drafts[id].syncedAt);
    if (!ids.length) return toast('没有待同步的记录');
    saving = true;
    try {
      const base = snapshot();
      applyDrafts();
      const next = snapshot();
      if (ids.some(id => !drafts[id].base)) {
        if (!confirm('含旧版暂存，请确认本机比分无误，再覆盖相应场次。')) return;
        const remote = USE_CB ? await CloudStore.load() : JSON.parse(b64ToUtf8((await ghGet(DATA_PATH)).content));
        ids.filter(id => !drafts[id].base).forEach(id => {
          const m = matchIn(remote,id);
          if (!m) throw Error('未找到原场次');
          base.matches[base.matches.findIndex(x => x.id === id)] = m;
        });
      }
      prepareDrafts(base,next,ids);
      await publishChanges(base,next,'同步暂存 ' + ids.length + ' 场');
      ids.forEach(id => { delete drafts[id]; });
      saveDrafts(); render(); toast('已全部同步');
    } catch (err) { toast(err.message); }
    finally { saving = false; }
  }

  document.addEventListener('input', e => {
    if (!editing || !e.target.closest('#sheet')) return;
    const error = $('#sheet .op-error');
    if (error) error.remove();
    if (e.target.id !== 'opDay') editing.dirty = true;
  });
  function scoreTouched() {
    if (!editing || !$('#gameState')) return;
    editing.dirty = true;
    if ($('#gameState').value === 'pending') $('#gameState').value = 'finished';
  }
  function discardOK() {
    return !editing || !editing.dirty || confirm('有未保存的修改，确定放弃？');
  }
  function switchStatus() {
    const state = $('#gameState').value;
    $('#makeupBox').hidden = state !== 'makeup';
    $('#loserBox').hidden = state !== 'forfeit';
    if (state === 'makeup') $('.start-time').value = '';
    $('#scoreA').closest('.field').hidden = ['postponed','makeup'].includes(state);
  }

  function sheetDelPhoto(i) {
    var id = $('#sheet').dataset.ctx, m = findMatch(id);
    m.photos.splice(i, 1);
    markPending('match', id, m);
    saveAll('删除照片 ' + id).then(function (ok) { if (ok) { openMatch(id); toast('已删除'); } });
  }
  function sheetDelSchedulePhoto(i) {
    DATA.schedulePhotos.splice(i, 1);
    markPending('schedulePhotos', null, DATA.schedulePhotos);
    saveAll('删除赛程图').then(function (ok) { if (ok) { render(); toast('已删除'); } });
  }
  function syncGuinnessRecordForm() {
    var select = $('#recordEvent');
    var gender = $('#recordGender');
    var value = $('#recordResult');
    var label = $('#recordResultLabel');
    var rule = $('#recordRule');
    var roleSelect = $('#recordRole');
    var classField = $('#recordClassField');
    if (!select || !gender || !value || !label || !rule) return;
    var isTeacher = !!roleSelect && roleSelect.value === 'teacher';
    // 先重建对应身份的选项，再选择同一项目；给不存在的 option 赋值会把下拉框清空。
    var baseId = isTeacherEvent(select.value) ? select.value.slice('teacher-'.length) : select.value;
    var selectedId = isTeacher ? 'teacher-' + baseId : baseId;
    select.innerHTML = recordEventOptions(selectedId, isTeacher);
    // 切换班级字段显示
    if (classField) classField.style.display = isTeacher ? 'none' : '';
    // 无匹配项目时浏览器默认选择第一项，也能恢复旧版本遗留的空选择。
    var meta = guinnessEventMeta(select.value);
    if (!meta) return;
    var event = meta.event;
    var previousGender = gender.value;
    gender.innerHTML = genderOptions(event, previousGender);
    label.textContent = '挑战成绩（' + (event.unit || '成绩') + '）';
    value.placeholder = event.hint || '请输入成绩';
    value.inputMode = event.input === 'duration' ? 'text' : 'decimal';
    rule.textContent = '排序规则：' + recordDirectionLabel(event) + '。' + (event.hint || '');
  }
  function saveGuinnessRecord() {
    if (!isAdmin) { toast('请先进入录入模式'); return; }
    if (!token) { toast('请先在「录入」页填写 GitHub Token'); return; }
    var eventSelect = $('#recordEvent');
    var genderSelect = $('#recordGender');
    var nameInput = $('#recordName');
    var classSelect = $('#recordClass');
    var resultInput = $('#recordResult');
    var dateInput = $('#recordDate');
    var noteInput = $('#recordNote');
    var roleSelect = $('#recordRole');
    if (!eventSelect || !genderSelect || !nameInput || !resultInput) return;
    var meta = guinnessEventMeta(eventSelect.value);
    if (!meta) { toast('请先选择挑战项目'); return; }
    var event = meta.event;
    var gender = genderSelect.value;
    var name = nameInput.value.trim();
    var isTeacher = !!roleSelect && roleSelect.value === 'teacher';
    if (isTeacherEvent(event.id) !== isTeacher) { toast('身份与挑战项目不一致，请重新选择项目'); return; }
    var classNo = isTeacher ? 0 : Number(classSelect ? classSelect.value : 0);
    var result = parseRecordValue(resultInput.value, event);
    if (!name) { toast('请填写挑战者姓名'); nameInput.focus(); return; }
    if (guinnessGenders(event).indexOf(gender) < 0) { toast('该项目不支持当前组别'); return; }
    if (!isFinite(result)) { toast('成绩格式不正确，请按提示填写'); resultInput.focus(); return; }
    var record = {
      id: 'g-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      eventId: event.id,
      gender: gender,
      name: name,
      classNo: classNo,
      isTeacher: isTeacher,
      value: result,
      recordedAt: (dateInput && dateInput.value) || todayInputValue(),
      note: noteInput ? noteInput.value.trim() : '',
      createdAt: new Date().toISOString()
    };
    var records = ensureGuinness();
    records.entries.push(record);
    markPending('guinness', null, records);
    saveAll('录入吉尼斯挑战成绩').then(function (ok) {
      if (ok) {
        render();
        toast('已保存：' + event.name + ' ' + genderName(gender) + ' ' + formatRecordValue(result, event));
      } else {
        toast('保存失败：' + lastSaveError);
      }
    });
  }
  function deleteGuinnessRecord(id) {
    if (!isAdmin) return;
    var entries = guinnessEntries();
    var record = entries.filter(function (entry) { return entry.id === id; })[0];
    if (!record) return;
    if (!window.confirm('确认删除这条挑战成绩吗？删除后榜单会立即重新排序。')) return;
    DATA.guinness.entries = entries.filter(function (entry) { return entry.id !== id; });
    markPending('guinness', null, DATA.guinness);
    saveAll('删除一条吉尼斯挑战成绩').then(function (ok) {
      if (ok) { render(); toast('已删除，榜单已重新排序'); }
      else toast('删除保存失败：' + lastSaveError);
    });
  }
  function unlock() {
    var code = ($('#codeInput').value || '').trim();
    // 全角数字/空格容错
    code = code.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 65248); }).replace(/\s+/g, '');
    var tk = ($('#tokenInput').value || '').trim();
    if (code !== String(CFG.adminCode)) { toast('口令不对'); return; }
    if (tk) { token = tk; localStorage.setItem(TOKEN_KEY, tk); }
    isAdmin = true;
    localStorage.setItem(UNLOCK_KEY, '1');
    render();
    toast('已进入录入模式');
  }

  async function testConn() {
    var el = document.getElementById('connResult');
    if (!el) return;
    el.textContent = '正在测试…';
    if (!token) { el.textContent = '❌ 还没填 Token，先粘到上面的输入框并点「保存 Token」'; return; }
    try {
      var r = await fetch(API + '/repos/' + OWNER + '/' + REPO + '/contents/' + DATA_PATH + '?ref=' + BRANCH, { headers: ghHeaders() });
      var j = await r.json().catch(function () { return {}; });
      if (r.ok) {
        var scopes = '';
        try { scopes = r.headers.get('x-oauth-scopes') || ''; } catch (e) { scopes = ''; }
        var canWrite = !scopes || /repo|contents|public_repo/.test(scopes);
        el.textContent = (canWrite ? '✅ 可以读写仓库，能保存数据。' : '⚠️ 能连上，但 Token 权限可能不足（当前：' + (scopes || '未知') + '），建议重新生成并勾选 repo。') +
          (scopes ? '（Token 权限：' + scopes + '）' : '');
      } else if (r.status === 401) {
        el.textContent = '❌ Token 无效或已过期（HTTP 401）。重新生成一个粘贴进来。';
      } else if (r.status === 403) {
        el.textContent = '❌ 没有权限（HTTP 403）：' + (j.message || '') + '。Token 要勾 repo，且只能用于这个仓库。';
      } else {
        el.textContent = '❌ 失败 HTTP ' + r.status + '：' + (j.message || '');
      }
    } catch (e) {
      el.textContent = '❌ 连不上 GitHub（' + e.message + '）。换网络或稍后再试；已录入的内容可以先记在纸上。';
    }
  }

  async function runDiag() {
    var out = document.getElementById('diagOut');
    if (!out) return;
    out.style.display = 'block';
    out.textContent = '诊断中…（约 5 秒）';
    var L = [];
    L.push('时间 ' + new Date().toLocaleString());
    L.push('页面 ' + location.href);
    L.push('模式 ' + (READONLY ? '只读（不能录入！去掉 ?readonly=1 再试）' : '完整'));
    L.push('在线 ' + (navigator.onLine ? '是' : '否'));
    L.push('浏览器 ' + navigator.userAgent);
    L.push('Token ' + (token ? ('已填 ' + token.length + ' 位（' + token.slice(0, 4) + '…）') : '未填'));
    L.push('待同步 ' + draftCount() + ' 场');
    L.push('仓库 ' + OWNER + '/' + REPO + '@' + BRANCH);
    try {
      var r0 = await fetchJSON(DATA_PATH + '?t=' + Date.now(), 6000);
      L.push('① 读本站数据    成功（' + (r0.matches ? r0.matches.length : 0) + ' 场）');
    } catch (e) { L.push('① 读本站数据    失败 ' + e.message); }
    try {
      var r = await fetch(API + '/repos/' + OWNER + '/' + REPO + '/contents/' + DATA_PATH + '?ref=' + BRANCH, { headers: ghHeaders() });
      var tj = await r.json().catch(function () { return {}; });
      L.push('② 连 api.github   HTTP ' + r.status + (r.ok ? '（通）' : '（' + (tj.message || '') + '）'));
    } catch (e) {
      L.push('② 连 api.github   失败 ' + e.message + ' → 这台设备访问不了 api.github.com');
    }
    if (!token) {
      L.push('③ 写入测试       跳过（没填 Token）');
    } else {
      try {
        await ghPut(DATA_PATH, utf8ToB64(JSON.stringify(cleanForSave(), null, 2)), '自检写入测试');
        L.push('③ 写入测试       成功 ✅ 录入功能正常');
      } catch (e) {
        L.push('③ 写入测试       失败 HTTP ' + (e.status || '-') + ' / ' + e.message);
      }
    }
    out.textContent = L.join('\n');
    toast('诊断完成，把结果发我');
  }

  function showQR() {
    var url = publicShareURL();
    var html = '<div class="sheet-hd"><h3>扫码访问</h3><button class="close" data-close>×</button></div>' +
      '<div class="sheet-body"><div class="qr-box"><div id="qr"></div>' +
      '<div class="qr-url">' + esc(url) + '</div></div>' +
      '<div class="divider"></div>' +
      '<div class="hint">把这个二维码打印贴在公告栏或发到班级群，扫码即可查看赛程、比分、积分榜。' +
      (CLASS_FILTER ? '当前二维码只显示' + esc(teamName(CLASS_FILTER)) + '赛程。' : '') +
      '裁判请在自己的设备中打开「录入」，手工输入管理口令和 Token；不要把 Token 放进链接或二维码。</div>' +
      '<button class="btn ghost" id="copyLink" style="margin-top:10px">复制链接</button></div>';
    showSheet(html);
    setTimeout(function () {
      var box = document.getElementById('qr');
      if (!box) return;
      if (window.QRCode && QRCode.toCanvas) {
        QRCode.toCanvas(url, { width: 220, margin: 1 }, function (err, canvas) {
          if (err || !canvas) {
            box.innerHTML = '<img src="https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=' + encodeURIComponent(url) + '" alt="二维码">';
          } else { box.appendChild(canvas); }
        });
      } else {
        box.innerHTML = '<img src="https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=' + encodeURIComponent(url) + '" alt="二维码">';
      }
      var cp = document.getElementById('copyLink');
      if (cp) cp.addEventListener('click', function () {
        navigator.clipboard && navigator.clipboard.writeText(url);
        toast('链接已复制');
      });
    }, 0);
  }

  /* ---------- 启动 ---------- */
  /* 启动：先本地缓存秒开，再后台拉取最新 */
  (async function boot() {
    sync('加载中…');
    var c = loadCache();
    if (c && c.matches) { DATA = c; }
    render();
    if (USE_CB) {
      loadCloud().then(function () { pruneDrafts(); applyDrafts(); render(); });
    } else {
      // 必须 await：否则本地旧文件会在实时数据到达之后才写回，把新比分覆盖掉
      (async function () {
        await loadLocal();
        render();
        refreshRemote().then(function (ok) {
          if (ok) { pruneDrafts(); applyDrafts(); render(); }
        });
      })();
    }
  })();

  setInterval(function () {
    if (document.hidden || VIEW !== 'schedule') return;
    document.querySelectorAll('[data-countdown]').forEach(el => {
      el.textContent = L.countdown(el.dataset.countdown, el.dataset.time);
    });
  }, 1000);
  setInterval(function () {
    if (document.hidden || !$('#sheet').hidden || VIEW === 'admin') return;
    if (Date.now() - lastSync > 60000) {
      if (USE_CB) {
        loadCloud().then(function (ok) { if (ok) { pruneDrafts(); applyDrafts(); render(); } });
      } else {
        refreshRemote().then(function (ok) { if (ok) { pruneDrafts(); applyDrafts(); render(); } });
      }
    }
  }, 60000);
})();
