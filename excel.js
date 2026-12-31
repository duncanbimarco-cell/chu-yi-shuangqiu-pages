/* 小型、离线的 XLSX 导出：只写数字或内联文本，不生成公式、外链或宏。 */
(function (root) {
  'use strict';
  const L = root.League;
  function sheets(data, standings) {
    const base = ['比赛日期','节次','开赛时间','项目','轮次','场地','甲方','乙方','裁判','状态'];
    const schedule = [base], results = [base.concat(['甲方得分','乙方得分','胜方'])];
    const table = [['项目','分组','排名','班级','积分','升降','近五场（最右最新）','连胜','场次','胜','平','负','进球/得分','失球/失分','净胜']];
    const games = data.matches.slice().sort((a,b) => L.date(data,a).localeCompare(L.date(data,b)) ||
      a.session - b.session || b.sport.localeCompare(a.sport) || L.court(a) - L.court(b));
    games.forEach(m => {
      const row = [L.date(data,m), '第' + m.session + '节', m.time || '待定', L.name(m.sport),
        L.fixture(m), m.venue, m.a + '班', m.b + '班', m.referee || '待定', m._local ? '本机暂存' : L.status(m)];
      schedule.push(row);
      if (L.final(m)) results.push(row.concat([m.scoreA, m.scoreB,
        m.scoreA === m.scoreB ? '平局' : (m.scoreA > m.scoreB ? m.a : m.b) + '班']));
    });
    ['football','basketball'].forEach(s => [1,0].forEach(group => {
      standings(s,group).forEach((r,i) => table.push([L.name(s), group ? '单数组' : '双数组', i+1, r.cls + '班',
        r.pts, r.trend, r.form.join(' '), r.streak, r.p, r.w, r.d, r.l, r.gf, r.ga, r.gd]));
    }));
    return { '成绩表': results, '积分榜': table, '赛程表': schedule };
  }
  const xml = s => String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rels = items => '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    items.map(([type,path],i) => '<Relationship Id="rId' + (i+1) + '" Type="' + rel + '/' + type + '" Target="' + path + '"/>').join('') +
    '</Relationships>';
  function worksheet(rows) {
    const column = i => String.fromCharCode(65+i);
    const range = 'A1:' + column(rows[0].length - 1) + rows.length;
    const widths = rows[0].map((_, i) => Math.min(42, Math.max(10, ...rows.map(r =>
      String(r[i]).replace(/[^\x00-\xff]/g,'xx').length + 4))));
    return '<worksheet xmlns="' + main + '"><dimension ref="' + range + '"/>' +
      '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
      '<cols>' + widths.map((w,i) => '<col min="' + (i+1) + '" max="' + (i+1) + '" width="' + w + '" customWidth="1"/>').join('') +
      '</cols><sheetData>' + rows.map((row,i) => '<row r="' + (i+1) + '">' + row.map((value,j) => {
        const start = '<c r="' + column(j) + (i+1) + '"';
        return Number.isFinite(value) ? start + '><v>' + value + '</v></c>' :
          start + ' t="inlineStr"><is><t>' + xml(value) + '</t></is></c>';
      }).join('') + '</row>').join('') + '</sheetData><autoFilter ref="' + range + '"/></worksheet>';
  }
  function workbook(tables) {
    const names = Object.keys(tables);
    const paths = names.map((_,i) => 'worksheets/sheet' + (i+1) + '.xml');
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const files = {
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="' + type + 'sheet.main+xml"/>' +
        paths.map(p => '<Override PartName="/xl/' + p + '" ContentType="' + type + 'worksheet+xml"/>').join('') + '</Types>',
      '_rels/.rels': rels([['officeDocument','xl/workbook.xml']]),
      'xl/workbook.xml': '<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
        names.map((n,i) => '<sheet name="' + xml(n) + '" sheetId="' + (i+1) + '" r:id="rId' + (i+1) + '"/>').join('') +
        '</sheets></workbook>',
      'xl/_rels/workbook.xml.rels': rels(paths.map(p => ['worksheet',p]))
    };
    paths.forEach((path,i) => { files['xl/' + path] = worksheet(tables[names[i]]); });
    return zip(files);
  }
  // ZIP 的 STORE 格式，无需加载压缩库。路径均为 ASCII，XML 内容是 UTF-8。
  function zip(files) {
    const enc = new TextEncoder();
    const word = x => [x & 255, x >>> 8 & 255];
    const int = x => word(x).concat(word(x >>> 16));
    const local = [], directory = [];
    let offset = 0;
    Object.keys(files).forEach(path => {
      const name = enc.encode(path), bytes = enc.encode(files[path]);
      let crc = -1;
      for (const ch of bytes) {
        crc ^= ch;
        for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      const header = [...word(20), ...word(0), ...word(0), ...word(0), ...word(33),
        ...int(~crc), ...int(bytes.length), ...int(bytes.length), ...word(name.length), ...word(0)];
      const start = new Uint8Array([...int(0x04034b50), ...header, ...name]);
      local.push(start,bytes);
      directory.push(new Uint8Array([...int(0x02014b50), ...word(20), ...header,
        ...word(0), ...word(0), ...word(0), ...int(0), ...int(offset), ...name]));
      offset += start.length + bytes.length;
    });
    const size = directory.reduce((n,e) => n + e.length,0);
    const end = new Uint8Array([...int(0x06054b50), ...int(0), ...word(directory.length),
      ...word(directory.length), ...int(size), ...int(offset), ...word(0)]);
    return new Blob(local.concat(directory,end), {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  }
  function download(data, standings) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(workbook(sheets(data,standings)));
    a.download = '初一双球联赛-' + L.today() + '.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href),60000);
  }
  root.LeagueExcel = { sheets, workbook, download };
})(typeof window === 'undefined' ? Object.assign(module.exports,require('./league.js')) : window);
