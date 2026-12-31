/* 赛事规则只依赖比赛数据；预览、保存与导出共用。 */
(function (root) {
  'use strict';
  const name = sport => sport === 'football' ? '足球' : '篮球';
  const day = m => m.matchdayRound || m.dayId || m.round;
  const date = (data, m) => (data.rounds.find(r => r.round === day(m)) || {}).date || m.date || '';
  const pair = m => [m.sport, Math.min(m.a, m.b), Math.max(m.a, m.b)].join('-');
  const final = m => ['finished', 'forfeit'].includes(m.status) && m.scoreA != null && m.scoreB != null;
  const makeup = m => !!(m.matchdayRound || m.status === 'makeup');
  const fixture = m => name(m.sport) + '第' + m.round + '轮' + (makeup(m) ? '补赛' : '');
  const label = games => Array.from(new Set(games.map(fixture))).join(' · ');
  const today = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const slot = (sport, a) => (sport === 'football') === (a % 2 === 1) ? 1 : 2;
  const court = m => {
    const num = (m.venue || '').match(/\d+/);
    return num ? (Number(num[0]) - 1) % 4 + 1 : 0; // 兼容 5/1号场地 等旧编号
  };
  const venue = (sport, n) => name(sport) + n + '号场地';
  function status(m) {
    if (m.status === 'forfeit') return m.forfeit + '班弃权';
    if (m.status === 'postponed') return '已延期';
    const text = { live: '进行中', finished: '已结束' }[m.status];
    return text || (makeup(m) ? '补赛' : '待赛');
  }
  function result(m, state, a, b, loser) {
    const tag = name(m.sport) + ' ' + m.a + '班 vs ' + m.b + '班：';
    const scored = ['live', 'finished', 'forfeit'].includes(state);
    if (scored && ![a,b].every(x => /^\d{1,3}$/.test(String(x)))) throw Error(tag + '请填写双方比分（0–999 的整数）');
    if (scored && state !== 'live' && m.sport === 'basketball' && +a === +b) throw Error(tag + '篮球不设平局，请填加时后的比分');
    if (state === 'forfeit' && !(+loser === m.a && +a < +b || +loser === m.b && +b < +a)) {
      throw Error(tag + '请指定弃权班级，并按裁判判定填写比分，弃权方得分应较低');
    }
    m.status = state;
    m.scoreA = scored ? +a : null;
    m.scoreB = scored ? +b : null;
    if (state === 'forfeit') m.forfeit = +loser;
    else delete m.forfeit;
  }
  function countdown(d, time, now = Date.now()) {
    if (!d) return '日期待定';
    const days = (Date.parse(d) - Date.parse(today(now))) / 86400000;
    if (days < 0) return '比赛日已过 · 待录比分';
    if (!time) return days ? '距比赛日 ' + days + ' 天' : '今日比赛 · 时间待定';
    let seconds = Math.ceil((Date.parse(d + 'T' + time + ':00+08:00') - now) / 1000);
    if (seconds <= 0) return '已到开赛时间';
    const pad = n => String(n).padStart(2, '0');
    return '距开赛 ' + (seconds >= 86400 ? Math.floor(seconds / 86400) + '天 ' : '') +
      [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':');
  }

  function check(data) {
    const seen = new Map();
    function reserve(key, message, m) {
      const text = fixture(m) + ' ' + m.a + '班 vs ' + m.b + '班';
      if (seen.has(key)) throw Error(message + '：' + seen.get(key) + ' 与 ' + text);
      seen.set(key, text);
    }
    for (const m of data.matches) {
      if (m.a === m.b || [m.a, m.b].some(n => !Number.isInteger(n) || n < 1 || n > 16 || slot(m.sport, n) !== m.session)) {
        throw Error(fixture(m) + '：请在对应节次选择两个不同的同组班级');
      }
      reserve('id:' + m.id, '场次编号冲突', m);
      reserve('pair:' + pair(m), '重复对手', m);
      const when = date(data, m) || '比赛日' + day(m);
      const key = when + '-' + m.session;
      for (const n of [m.a, m.b]) {
        reserve(['round', m.sport, m.round, n].join(':'), n + '班同一轮重复参赛', m);
        if (m.status !== 'postponed') reserve('class:' + key + ':' + n, when + ' 第' + m.session + '节 ' + n + '班时间冲突', m);
      }
      if (m.status !== 'postponed' && court(m)) reserve('court:' + key + m.sport + court(m),
        when + ' 第' + m.session + '节 ' + venue(m.sport, court(m)) + '冲突', m);
    }
  }

  function ensureDay(data, d) {
    if (!/^\d{4}-\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse(d))) throw Error('请选择比赛日期');
    let meta = data.rounds.find(r => r.date === d);
    if (!meta) {
      meta = { round: Math.max(0, ...data.rounds.map(r => r.round)) + 1, date: d };
      data.rounds.push(meta);
    }
    return meta.round;
  }
  function relabel(data, ids) {
    data.rounds.forEach(r => {
      if (!ids.includes(r.round)) return;
      const games = data.matches.filter(m => day(m) === r.round);
      r.label = games.length ? label(games) : r.date + '（无比赛）';
    });
  }
  function reschedule(data, m, d, field, time) {
    if (final(m)) throw Error('已有成绩，请先确认并清除原成绩再安排补赛');
    const from = day(m);
    m.matchdayRound = ensureDay(data, d);
    m.date = d;
    m.venue = venue(m.sport, field);
    m.time = time;
    result(m, 'makeup');
    relabel(data, [from, day(m)]);
  }
  // 单、双数组各做一次完整配对，遇到死路回溯，避免顺次贪心留下两个已交手的班。
  function generate(data, sport, d) {
    const id = ensureDay(data, d);
    const existing = data.matches.filter(m => m.sport === sport);
    const round = Math.max(0, ...existing.map(m => m.round)) + 1;
    const used = new Set(existing.map(pair));
    function match(rest) {
      if (!rest.length) return [];
      const a = rest[0];
      for (const b of rest.slice(1)) {
        if (used.has(pair({ sport, a, b }))) continue;
        const tail = match(rest.filter(n => n !== a && n !== b));
        if (tail) return [[a, b]].concat(tail);
      }
      return null;
    }
    for (const start of [1, 2]) {
      const pairs = match(Array.from({ length: 8 }, (_, i) => i * 2 + start));
      if (!pairs) throw Error(name(sport) + '没有可组成完整一轮的不重复对阵，请检查已有赛程。');
      const session = slot(sport, start);
      pairs.forEach(([a,b], i) => {
        data.matches.push({
          id: 'r' + round + 's' + session + '-' + sport[0].toUpperCase() + (i + 1),
          round, dayId: id, sport, session, a, b, venue: venue(sport, (i + round - 1) % 4 + 1),
          status: 'pending', date: '', scoreA: null, scoreB: null, note: '', photos: []
        });
      });
    }
    relabel(data, [id]);
  }

  function standings(data, sport, parity, points) {
    const matches = data.matches.filter(m => m.sport === sport && m.a % 2 === parity);
    const teams = Array.from(new Set(matches.reduce((a,m) => a.concat(m.a,m.b), [])));
    const played = matches.filter(final).sort((a,b) =>
      date(data,a).localeCompare(date(data,b)) || day(a) - day(b) || a.session - b.session);
    function table(games) {
      const rows = teams.map(cls => ({ cls, p:0, w:0, d:0, l:0, gf:0, ga:0, gd:0, pts:0, streak:0, form:[] }));
      function record(cls, gf, ga) {
        const row = rows.find(r => r.cls === cls);
        row.p++;
        row.gf += gf;
        row.ga += ga;
        row.gd += gf - ga;
        row.streak = gf > ga ? row.streak + 1 : 0;
        row.form.push(gf > ga ? '胜' : gf === ga ? '平' : '负');
        if (row.form.length > 5) row.form.shift();
        if (gf > ga) { row.w++; row.pts += points.win; }
        else if (gf === ga) { row.d++; row.pts += points.draw; }
        else { row.l++; row.pts += points.lose; }
      }
      games.forEach(m => { record(m.a, m.scoreA, m.scoreB); record(m.b, m.scoreB, m.scoreA); });
      return rows.sort((a,b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.cls - b.cls);
    }
    const latest = played[played.length - 1];
    const prior = played.filter(m => date(data,m) !== date(data,latest));
    const previous = table(prior);
    return table(played).map((r,i) => {
      r.delta = prior.length ? previous.findIndex(old => old.cls === r.cls) - i : 0;
      r.trend = r.delta ? (r.delta > 0 ? '↑' : '↓') + Math.abs(r.delta) : '—';
      return r;
    });
  }

  // 只把本次改动应用到刚读到的云端数据；同场被其他老师修改则整批停止。
  function merge(before, after, latest) {
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    const conflict = () => { throw Error('赛程或该场成绩已被更新，请关闭窗口，刷新后核对再保存。'); };
    if (!same(before.rounds, latest.rounds)) conflict();
    if (!same(before.rounds, after.rounds)) {
      if (!same(before.matches, latest.matches)) conflict();
      latest.rounds = after.rounds;
    }
    for (const m of after.matches) {
      const old = before.matches.find(x => x.id === m.id);
      if (same(old, m)) continue;
      const i = latest.matches.findIndex(x => x.id === m.id);
      if (!same(old, latest.matches[i])) conflict();
      if (i < 0) latest.matches.push(m);
      else latest.matches[i] = m;
    }
    check(latest);
    return latest;
  }

  root.League = { name, day, date, final, makeup, fixture, label, today, court, venue,
    status, result, countdown, check, generate, reschedule, relabel, standings, merge };
})(typeof window === 'undefined' ? module.exports : window);
