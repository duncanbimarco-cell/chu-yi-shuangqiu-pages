/* node tools/test-league.cjs — 全部操作只用内存副本 */
'use strict';
const assert = require('node:assert/strict');
const { League:L, LeagueExcel:E } = require('../excel.js');
const clone = o => JSON.parse(JSON.stringify(o));
const original = require('../data/matches.json');
const rules = {football:{win:3,draw:1,lose:0},basketball:{win:3,draw:0,lose:1}};
const standings = d => (s,g) => L.standings(d,s,g,rules[s]);

function test() {
  const data = {matches:[],rounds:[]};
  for (let i = 1; i <= 7; i++) {
    for (const sport of Object.keys(rules)) L.generate(data,sport,'2027-01-0' + i);
    L.check(data);
  }
  assert.equal(data.matches.length,112);
  assert.throws(() => L.generate(clone(data),'basketball','2027-01-08'), /不重复/);
  const conflict = clone(data);
  conflict.matches[0].venue = '2/6号场地';
  assert.throws(() => L.check(conflict), /场地冲突/);
  const repeat = clone(data);
  const a = repeat.matches[0];
  repeat.matches.push({...a, a:a.b, b:a.a, id:'reverse', round:9});
  assert.throws(() => L.check(repeat), /重复对手/);
  const overlap = clone(data);
  overlap.rounds[1].date = overlap.rounds[0].date;
  assert.throws(() => L.check(overlap), /时间冲突/);
  const c = clone(data);
  const m = c.matches[0];
  L.result(m,'postponed');
  assert.equal(m.scoreA,null);
  L.reschedule(c,m,'2027-02-02',1,'10:30');
  assert.equal(m.id,a.id);
  assert.equal(m.round,1);
  assert.equal(L.date(c,m),'2027-02-02');
  assert.equal(c.matches.length,112);
  L.check(c);
  L.result(m,'live','2','2');
  assert.equal(standings(c)('football',1).find(r => r.cls === m.a).p,0);
  L.result(m,'finished','0','0');
  assert.equal(standings(c)('football',1).find(r => r.cls === m.a).pts,1);
  const b = c.matches.find(x => x.sport === 'basketball');
  for (const bad of ['', null, undefined, -1, 1.8, 'a', 1000]) {
    assert.throws(() => L.result(b,'finished',bad,2), /双方比分/);
  }
  assert.throws(() => L.result(b,'finished',2,2), /平局/);
  assert.throws(() => L.result(b,'forfeit',0,2,b.b), /弃权/);
  L.result(b,'forfeit',0,2,b.a);
  const board = standings(c)('basketball',b.a % 2);
  assert.equal(board.find(r => r.cls === b.a).pts,1);
  assert.equal(board[0].pts,3);
  assert.equal(board[0].streak,1);
  assert.equal(board[0].trend,'—');

  const ranked = clone(data);
  const games = ranked.matches.filter(x => x.sport === 'football' && x.a === 1);
  games.forEach((x,i) => L.result(x,'finished',i === 0 ? 0 : 2,1));
  const winner = standings(ranked)('football',1)[0];
  assert.equal(winner.streak,6);
  assert.equal(winner.form.join(''),'胜胜胜胜胜');
  const short = clone(data);
  L.result(short.matches[0],'finished',0,1);
  L.result(short.matches[16],'finished',4,0);
  assert(standings(short)('football',1).find(x => x.cls === 1).delta > 0);
  const live = clone(data);
  live.guinness = {entries:[{id:'new'}]};
  L.result(live.matches[5],'finished',3,1);
  const merged = L.merge(data,short,clone(live));
  assert.deepEqual(merged.guinness,live.guinness);
  assert.deepEqual(merged.matches[5],live.matches[5]);
  assert.throws(() => L.merge(data,short,merged),/已被更新/);
  const empty = {rounds:[],matches:[]};
  assert.deepEqual(L.merge(empty,data,clone(empty)),data);
  const now = Date.parse('2026-12-31T00:20:00+08:00');
  assert.equal(L.countdown('2026-12-31','01:21',now),'距开赛 01:01:00');
  assert.equal(L.countdown('2027-01-01','',now),'距比赛日 1 天');
  assert.match(L.countdown('2026-12-30','',now),/待录比分/);
  L.check(original);
  const sheets = E.sheets(original,standings(original));
  assert.equal(sheets.成绩表.length,original.matches.filter(L.final).length + 1);
  assert.equal(sheets.赛程表.length,original.matches.length + 1);
  assert.equal(sheets.积分榜.length,33);
  assert(!/考勤|名单|到场/.test(JSON.stringify(sheets)));
  assert(E.workbook(sheets).size > 1000);
  console.log('PASS: scheduling, conflicts, statuses, standings, merge, countdown, workbook');
}
test();
