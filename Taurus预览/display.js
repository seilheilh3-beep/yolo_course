'use strict';

let groupNames = [];
const groupColors = ['#52ad91', '#df7582', '#7299e6', '#a8afbb'];
let items = [];

const scenes = {
  general: { name: '通用分类', icon: 'layers' },
  kitchen: { name: '食堂后厨', icon: 'chef' },
  return: { name: '餐盘回收', icon: 'tray' },
};

const sceneOrder = Object.keys(scenes);
const pages = [
  ['monitor', '实时监控', 'focus'],
  ['analytics', '数据中心', 'chart'],
  ['records', '分类记录', 'history'],
  ['alerts', '告警中心', 'bell'],
  ['gestures', '手势控制', 'hand'],
];
const gestures = [
  { id: 'palm', name: '张掌', label: '暂停计数' },
  { id: 'fist', name: '握拳', label: '恢复分类' },
  { id: 'victory', name: '胜利', label: '切换场景' },
  { id: 'ok', name: 'OK', label: '确认告警' },
  { id: 'point', name: '食指', label: '查看统计' },
];

const main = document.querySelector('#content');
const nav = document.querySelector('#main-nav');
const dialog = document.querySelector('#alert-dialog');
const toast = document.querySelector('#toast');

const pageSize = 10;
const asText = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const quickIds = [0, 1, 2, 6, 15];
const allFilters = () => ({ from: '', to: '', scene: 'all', group: 'all', item: 'all', meal: 'all' });
const state = { version: -1, records: [], gestures: [] };
let page = 'monitor';
let mode = 'trash';
let filters = allFilters();
let pendingOnly = false;
let selectedAlert = null;
let alertPage = 0;
let alertContext = null;
let selectedGesture = null;
let cameraStream = null;
let cameraRequest = 0;
let awaitingCamera = false;
let gestureRecent = [];
let recordPage = 0;
let analyticsRange = 'week';
let distributionScope = 'category';
let mealView = 'compare';
let alertId = null;
let toastTimer;

function svg(name, className = '') {
  return `<svg class="ico ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${glyphs[name] || ''}</svg>`;
}

function handDrawing(name) {
  return `<svg viewBox="0 0 82 82" fill="none" stroke="currentColor" stroke-width="2.2"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${handArt[name]}</svg>`;
}

function itemImage(id) {
  return `illustrations/items/${id}.webp`;
}

function formatDate(value = Date.now()) {
  const date = new Date(value);
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatTime(value = Date.now(), withSeconds = false) {
  const date = new Date(value);
  const parts = [date.getHours(), date.getMinutes()];
  if (withSeconds) parts.push(date.getSeconds());
  return parts.map((n) => String(n).padStart(2, '0')).join(':');
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), 1550);
}

function dataSignal(status, label) {
  return `<span class="signal ${status}"><i class="status-dot" aria-hidden="true"></i>${label}</span>`;
}

function currentAlerts(pending = false) {
  return state.records
    .filter((row) => row.level === 'danger' && (!pending || row.ackTime === null))
    .sort((a, b) => b.id - a.id);
}

function dailyRows() {
  const today = formatDate();
  return state.records.filter((row) => formatDate(row.time) === today);
}

function summarize(rows) {
  const counts = groupNames.map(() => 0);
  const itemCounts = items.map(() => 0);
  let alerts = 0;
  for (const row of rows) {
    counts[items[row.itemId].group]++;
    itemCounts[row.itemId]++;
    if (row.level === 'danger') alerts++;
  }
  return { counts, itemCounts, alerts, total: rows.length };
}

function percent(count, total) {
  return total ? (count * 100) / total : 0;
}

function renderNav() {
  const pending = currentAlerts(true).length;
  nav.innerHTML = pages
    .map(
      ([route, label, icon]) => `<a href="#${route}" class="nav-link" data-route="${route}"
      ${page === route ? 'aria-current="page"' : ''}>
    ${svg(icon)}${label}
    ${route === 'alerts' && pending ? `<span class="nav-badge" aria-label="${pending} 条待处理">${pending}</span>` : ''}
  </a>`
    )
    .join('');
}

function pageHeading(title, action = '') {
  return `<div class="page-head"><h1>${title}</h1>${action}</div>`;
}

function sceneChooser() {
  return `<div class="scenes" role="group" aria-label="投放场景">${sceneOrder
    .map(
      (key) => `<button
    type="button" data-action="scene" data-value="${key}" aria-pressed="${key === state.scene}">
    ${svg(scenes[key].icon)}${scenes[key].name}
  </button>`
    )
    .join('')}</div>`;
}

function actionButton(action, label, icon, variant = '', attributes = '') {
  return `<button type="button" class="btn ${variant}" data-action="${action}" ${attributes}>
    ${icon ? svg(icon) : ''}${label}
  </button>`;
}

function groupLegend(stat, names, colors) {
  return `<div class="legend">${names
    .map(
      (name, i) => `<div tabindex="0" data-slice="${i}" class="legend-row">
    <i class="key-dot" style="--key:${colors[i]}" aria-hidden="true"></i>
    <span>${name}</span><b>${stat.counts[i]}</b><span class="ratio">${percent(stat.counts[i], stat.total).toFixed(1)}%</span>
  </div>`
    )
    .join('')}</div>`;
}

function donut(stat, names = groupNames, colors = groupColors) {
  let offset = 0;
  const segments = stat.counts
    .map((count, i) => {
      if (!count) return '';
      const length = percent(count, stat.total);
      const dash = stat.counts[i] === stat.total ? 100 : length - Math.min(0.85, length * 0.18);
      const markup = `<circle cx="60" cy="60" r="47" fill="none" pathLength="100" data-slice="${i}" stroke="${colors[i]}"
        stroke-width="10" stroke-dasharray="${dash} ${100 - dash}" stroke-dashoffset="${-offset}">
      <title>${names[i]} ${count} 次</title>
    </circle>`;
      offset += length;
      return markup;
    })
    .join('');
  return `<div class="chart-row">
    <div class="donut">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="47" fill="none" stroke="#edf0f3" stroke-width="10"/>${segments}
      </svg>
      <div class="donut-center"><strong>${stat.total}</strong><span>投放次数</span></div>
    </div>${groupLegend(stat, names, colors)}
  </div>`;
}

function monitorBanner() {
  const pending = currentAlerts(true);
  const last = pending[0];
  if (!last) return '';
  return `<div class="banner" role="status">${svg('alert')}
    <div><strong>${items[last.itemId].name}误投</strong><small>${scenes[last.scene].name} · ${pending.length} 条待处理</small>
    </div>${actionButton('open-alert', '处理告警', 'arrow', '', `data-value="${last.id}"`)}
  </div>`;
}

function deviceStrip(local = false) {
  if (!state.demo)
    return `<div class="device-line">
    <span class="device-id">${svg('device')}Taurus</span>
    <span class="device-state"><i></i><b>未连接</b></span>
    <span class="telemetry" title="最近 5 秒的接收帧率">${svg('activity')}<b id="device-fps">—</b> FPS</span>
    <span class="telemetry" title="近 10 帧请求到接收完毕的耗时，含采集与推理">${svg('speed')}<b id="latency">—</b> ms</span>
  </div>`;
  return `<div class="device-line">
    <span class="device-id">${svg(local ? 'video' : 'device')}${local ? '本机摄像头' : 'Taurus'}</span>
    <span class="device-state ${local ? 'connected' : ''}"><i></i>${local ? '已开启' : '未连接'}</span>
    <span class="telemetry" title="视频帧率">${svg('activity')}<b id="device-fps">—</b> FPS</span>
    <span class="telemetry" title="开发板通信往返延迟">${svg('speed')}<b>—</b> ms</span>
  </div>`;
}

function frameCorners() {
  return '<div class="reticle" aria-hidden="true"><i></i><i></i><i></i><i></i></div>';
}

function renderCamera(item) {
  const hand = mode === 'hand';
  const fresh = item && state.visibleRecorded && state.records.at(-1);
  const alarm = fresh && fresh.level === 'danger' && fresh.ackTime === null;
  const menu = hand
    ? actionButton('exit-gesture', '返回分类', 'arrow')
    : actionButton('enter-gesture', '手势控制', 'hand');
  return `<section class="card camera" aria-labelledby="camera-title">
    <div class="card-top camera-head">
      <div class="camera-title">${svg('video')}<h2 id="camera-title">${hand ? '手势取景' : '实时画面'}</h2></div>
      <div class="inline-actions">${state.paused && !hand ? actionButton('resume', '恢复计数', 'play', 'primary') : ''}${menu}</div>
    </div>
    <div class="camera-view ${alarm ? 'alerted' : ''}" id="camera-view">
      ${!state.demo ? monitorCanvas() : hand ? poseStage() : `<img class="camera-frame" src="${item ? itemImage(item.id) : 'illustrations/items/empty.webp'}" alt="${item?.name ?? '空托盘'}" id="preview-frame">${frameCorners()}`}
      <div class="camera-hud">
        <div class="camera-topline"><span>${svg(scenes[state.scene].icon)}${scenes[state.scene].name}</span></div>
        <div class="camera-footline">
          <button type="button" data-action="fullscreen" title="全屏" aria-label="全屏预览">${svg('expand')}</button>
        </div>
      </div>
    </div>
    ${deviceStrip()}
    <div class="simulation">
      ${!state.demo ? '<span class="board-frame-info">—</span>' : hand ? `<a class="btn primary" href="#gestures">查看指令${svg('arrow')}</a>` : simulator(item)}
    </div>
  </section>`;
}

function simulator(item) {
  const common =
    state.scene === 'return' ? [0, 19, 13, 6, 15] : state.scene === 'general' ? [0, 6, 13, 15, 18] : quickIds;
  return `<div class="quick-items">${common
    .map(
      (id) => `<button type="button" data-action="item" data-value="${id}"
    class="quick-item ${item?.id === id ? 'selected' : ''} ${id === 6 ? 'battery' : ''}" aria-pressed="${item?.id === id}">
    <img src="illustrations/thumbs/${id}.webp" alt="" width="32" height="32"><span class="sim-item-label">${items[id].name}</span>
  </button>`
    )
    .join('')}</div>
  <div class="quick-actions">
    <select id="item-select" aria-label="选择全部物品">
      <option value="">全部物品</option>
      ${groupNames
        .map(
          (group, i) => `<optgroup label="${group}">
        ${items
          .filter((it) => it.group === i)
          .map((it) => `<option value="${it.id}">${it.name}</option>`)
          .join('')}
      </optgroup>`
        )
        .join('')}
    </select>
    ${actionButton('clear-item', '移开', 'minus', '', item ? '' : 'disabled')}
  </div>`;
}

function confidenceRing(score, tone) {
  const pct = score ?? 0;
  return `<div class="confidence ${tone}" role="meter" aria-label="模型得分" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
    <svg viewBox="0 0 112 82" aria-hidden="true">
      <path d="M13 71 A46 46 0 1 1 99 71" fill="none" stroke="#eef0f3" stroke-width="8" stroke-linecap="round"/>
      <path d="M13 71 A46 46 0 1 1 99 71" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"
        pathLength="100" stroke-dasharray="${pct} 100" opacity="${score ? 1 : 0}"/>
    </svg>
    <b>${score === null ? '—' : score.toFixed(1) + '<small>%</small>'}</b><em>模型得分</em>
  </div>`;
}

function renderRecognition(item) {
  const last = state.records.at(-1);
  const active = !state.paused && mode === 'trash';
  const recorded =
    active && item && state.visibleRecorded && last && last.itemId === item.id && last.scene === state.scene;
  const advice = item && state.rules[item.id];
  const settled = recorded && last.level === 'danger' && last.ackTime !== null;
  const tone =
    !recorded || settled ? 'neutral' : { normal: '', reminder: 'warn', danger: 'danger' }[last.level];
  const hand = mode === 'hand';
  const sign = hand
    ? '手势控制'
    : state.paused
      ? '计数暂停'
      : !item
        ? '待投放'
        : !recorded
          ? '待重新投放'
          : settled
            ? '已处理'
            : last.level === 'danger'
              ? '待处理'
              : last.level === 'reminder'
                ? '分离提醒'
                : '已识别';
  const text = hand
    ? '返回分类后继续投放'
    : state.paused
      ? '分类计数已暂停'
      : !item
        ? '请放入物品'
        : !recorded
          ? '移开后重新投放'
          : settled
            ? '本次告警已处理'
            : advice;
  return `<section class="card recognition">
    <div class="card-top"><h2>识别结果</h2>${dataSignal(tone, sign)}</div>
    <div class="result-line">
      <div><h3 id="recognized-item">${item?.name ?? (hand ? '手势控制' : '等待投放')}</h3>
        <small>${item ? `<i class="key-dot" style="--key:${groupColors[item.group]}"></i>${groupNames[item.group]}` : scenes[state.scene].name}</small>
      </div>
      ${confidenceRing(recorded ? last.score : null, tone)}
    </div>
    <div class="hint ${tone}" id="result-hint">${svg(tone === 'danger' || tone === 'warn' ? 'alert' : tone === 'neutral' ? 'info' : 'check')}${text}</div>
  </section>`;
}

function recordSignal(row) {
  if (row.level === 'danger')
    return row.ackTime === null ? dataSignal('danger', '待处理') : dataSignal('neutral', '已处理');
  if (row.level === 'reminder') return dataSignal('warn', '分离提醒');
  return dataSignal('', '正常');
}

function recordTable(rows, showDate = false) {
  return `<div class="table-wrap"><table aria-label="分类记录">
    <thead><tr><th scope="col">${showDate ? '记录时间' : '时间'}</th><th scope="col">物品</th><th scope="col">类别</th>
      <th scope="col">场景</th><th scope="col">得分</th><th scope="col">状态</th>
    </tr></thead>
    <tbody>${
      rows.length
        ? rows
            .map((row) => {
              const item = items[row.itemId];
              return `<tr>
        <td class="num row-dim"><time datetime="${new Date(row.time).toISOString()}">${showDate ? formatDate(row.time) + ' ' : ''}${formatTime(row.time, true)}</time></td>
        <td><span class="row-item"><img class="row-thumb" src="illustrations/thumbs/${item.id}.webp" alt="">${item.name}</span></td>
        <td><span class="row-item row-dim"><i class="key-dot" style="--key:${groupColors[item.group]}"></i>${groupNames[item.group]}</span></td>
        <td class="row-dim">${scenes[row.scene].name}</td>
        <td class="num"><span class="score-meter"><i style="--score:${row.score}%"></i>${row.score.toFixed(1)}%</span></td>
        <td>${row.level === 'danger' ? `<button data-action="replay" data-value="${row.id}" class="history-replay" aria-label="查看${item.name}告警">${recordSignal(row)}${svg('gallery')}</button>` : recordSignal(row)}</td>
      </tr>`;
            })
            .join('')
        : '<tr><td class="empty" colspan="6">没有符合条件的记录</td></tr>'
    }</tbody>
  </table></div>`;
}

function miniActivity(rows) {
  const now = new Date();
  now.setMinutes(0, 0, 0);
  const bars = Array.from({ length: 12 }, (_, i) => {
    const start = now.getTime() - (11 - i) * 3600000;
    const n = rows.filter((row) => row.time >= start && row.time < start + 3600000).length;
    return { start, n };
  });
  const peak = Math.max(1, ...bars.map((b) => b.n));
  return `<section class="card hour-card">
    <div class="card-top"><h2>投放节奏</h2><span class="subtle">近 12 小时</span></div>
    <div class="hour-bars" aria-label="每小时投放数量">${bars
      .map(
        (
          b,
          i
        ) => `<span tabindex="0" aria-label="${formatTime(b.start)} · ${b.n} 次" class="${i === 11 ? 'now' : ''}" style="--h:${Math.max(5, (b.n / peak) * 100)}%;--alpha:${b.n ? 0.35 + (0.65 * b.n) / peak : 0.12}">
      <i></i><b>${b.n}</b><em>${i % 3 === 0 || i === 11 ? formatTime(b.start) : ''}</em>
    </span>`
      )
      .join('')}</div>
  </section>`;
}

function monitorPage() {
  const item = mode === 'trash' ? items[state.visibleItemId] : null;
  const recent = state.records.slice(-3).reverse();
  return `${pageHeading('智慧食堂工作台', sceneChooser())}
    ${monitorBanner()}<div class="hero-grid">
      ${renderCamera(item)}
      <aside class="hero-side">
        ${state.demo ? renderRecognition(item) : liveDecision()}
        <section class="card overview">
          <div class="card-top"><h2>今日分类</h2><a href="#analytics" class="card-link">数据中心${svg('arrow')}</a></div>
          ${donut(summarize(dailyRows()))}
        </section>
        ${miniActivity(state.records)}
      </aside>
    </div>
    <section class="card monitor-recent">
      <div class="card-top"><h2>最近投放</h2><a href="#records" class="card-link">查看全部${svg('arrow')}</a></div>
      ${recordTable(recent)}
    </section>`;
}

function analyticsRows() {
  if (analyticsRange === 'today') return dailyRows();
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - 6);
  return state.records.filter((row) => row.time >= start.getTime());
}

function ranking(stat) {
  const pairs = items
    .map((item) => [item, stat.itemCounts[item.id]])
    .filter((pair) => pair[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0].id - b[0].id)
    .slice(0, 5);
  return `<section class="card analytics-card ranking">
    <div class="card-top"><h2>投放排行</h2><span class="small subtle">TOP 5</span></div>
    ${
      pairs.length
        ? `<ol class="ranking-list">${pairs
            .map(
              ([item, count], i) => `<li>
      <span class="quiet num">${String(i + 1).padStart(2, '0')}</span>
      <span class="rank-item"><img src="illustrations/thumbs/${item.id}.webp" width="27" height="27" alt="">${item.name}</span>
      <span class="score-track"> <i style="--value:${(count / pairs[0][1]) * 100}%;background:${groupColors[item.group]}"></i></span>
      <b class="num">${count}</b>
    </li>`
            )
            .join('')}</ol>`
        : `<div class="empty">${svg('box')}暂无投放记录</div>`
    }
  </section>`;
}

function sceneDistribution(rows) {
  const counts = sceneOrder.map((key) => rows.filter((r) => r.scene === key).length);
  return donut(
    { counts, total: rows.length },
    sceneOrder.map((key) => scenes[key].name),
    ['#7299e6', '#52ad91', '#eaa567']
  );
}

function highlightSlice(node, active) {
  const chart = node.closest('.chart-row');
  if (!chart) return;
  const index = node.dataset.slice;
  const arcs = chart.querySelectorAll('circle[data-slice]');
  const labels = [...chart.querySelectorAll('.legend-row')];
  if (!labels.length) return;
  const label = labels[Number(index)];
  const center = chart.querySelector('.donut-center');
  const total = labels.reduce((n, el) => n + Number(el.querySelector('b').textContent), 0);
  const fill = label?.querySelector('b')?.textContent;
  const choose = active && label && fill !== '0';
  for (const arc of arcs) {
    arc.classList.toggle('slice-muted', Boolean(choose) && arc.dataset.slice !== index);
    arc.classList.toggle('slice-active', Boolean(choose) && arc.dataset.slice === index);
  }
  for (const el of labels) el.classList.toggle('legend-active', Boolean(choose) && el === label);
  center.querySelector('strong').textContent = choose ? fill : total;
  center.querySelector('span').textContent = choose ? label.querySelector('span').textContent : '投放次数';
}

for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout']) {
  main.addEventListener(type, (e) => {
    const node = e.target.closest('[data-slice]');
    if (!node || node.contains(e.relatedTarget)) return;
    highlightSlice(node, type === 'pointerover' || type === 'focusin');
  });
}

function filteredRecords() {
  return state.records
    .filter((row) => {
      const date = formatDate(row.time);
      return (
        (!filters.from || date >= filters.from) &&
        (!filters.to || date <= filters.to) &&
        (filters.scene === 'all' || row.scene === filters.scene) &&
        (filters.group === 'all' || items[row.itemId].group === Number(filters.group)) &&
        (filters.item === 'all' || row.itemId === Number(filters.item)) &&
        (filters.meal === 'all' || insightMealIndex(row.time) === Number(filters.meal))
      );
    })
    .sort((a, b) => b.id - a.id);
}

function filterOptions(key, labels) {
  return `<option value="all">全部</option>${labels
    .map(
      ([value, name]) =>
        `<option value="${value}" ${filters[key] === String(value) ? 'selected' : ''}>${name}</option>`
    )
    .join('')}`;
}

function recordsPage() {
  const rows = filteredRecords();
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  recordPage = Math.min(recordPage, pages - 1);
  const screenRows = rows.slice(recordPage * pageSize, (recordPage + 1) * pageSize);
  return `${pageHeading(
    '分类记录',
    `<div class="inline-actions exports">
        ${actionButton('history-excel', 'Excel', 'download', '', rows.length ? '' : 'disabled')}
        ${actionButton('export', '导出 CSV', 'download', 'primary', rows.length ? '' : 'disabled')}
      </div>`
  )}
    <section class="card records-card">
      <div class="card-top section-head"><h2>${svg('list')} 投放明细</h2><span class="small subtle" id="records-total">${rows.length} 条记录</span></div>
      <fieldset class="filters" aria-label="记录筛选">
        <label>开始日期<input type="date" data-filter="from" value="${filters.from}" max="${filters.to || '9999-12-31'}"></label>
        <label>结束日期<input type="date" data-filter="to" value="${filters.to}" min="${filters.from || '0001-01-01'}"></label>
        <label>场景<select data-filter="scene">${filterOptions(
          'scene',
          sceneOrder.map((key) => [key, scenes[key].name])
        )}</select></label>
        <label>餐次<select data-filter="meal">${filterOptions(
          'meal',
          insightMeals.map((m, i) => [i, m.label])
        )}</select></label>
        <label>垃圾分组<select data-filter="group">${filterOptions(
          'group',
          groupNames.map((name, index) => [index, name])
        )}</select></label>
        <label>物品<select data-filter="item">${filterOptions(
          'item',
          items.map((it) => [it.id, it.name])
        )}</select></label>
        ${actionButton('reset-filters', '重置', 'refresh')}
      </fieldset>
      ${recordTable(screenRows, true)}
      <div class="pagination">
        ${actionButton('record-prev', '上一页', '', '', recordPage === 0 ? 'disabled' : '')}
        <span class="num">第 ${recordPage + 1} / ${pages} 页</span>
        ${actionButton('record-next', '下一页', '', '', recordPage >= pages - 1 ? 'disabled' : '')}
      </div>
    </section>`;
}

function alertPreview(row, details = false) {
  const item = items[row.itemId];
  const pending = row.ackTime === null;
  const photo =
    row.source === 'board'
      ? `<div class="event-only">
      <img src="illustrations/thumbs/${row.itemId}.webp" alt="${item.name}图标">
      <time>${formatDate(row.time)}　${formatTime(row.time, true)}</time>
      <span>${row.score.toFixed(1)}% · 未保存现场画面</span>
    </div>`
      : `<div class="review-photo">
    <img src="${itemImage(row.itemId)}" alt="${item.name}投放示意图">
    <span class="review-stamp">${svg('gallery')}${formatDate(row.time)}　${formatTime(row.time, true)}</span>
    <span class="review-name">${item.name}　${row.score.toFixed(1)}%</span>
    ${frameCorners()}
  </div>`;
  return `${photo}<div class="review-summary">
    <div class="card-top"><h3>${scenes[row.scene].name} · ${item.name}</h3>${recordSignal(row)}</div>
    <div class="review-line"><span>${svg('alert')}有害垃圾</span><span>${pending ? '请单独收集' : `${formatDate(row.ackTime)} ${formatTime(row.ackTime, true)} 已处理`}</span></div>
    ${
      details
        ? ''
        : `<div class="inline-actions">
      ${actionButton('replay', row.source === 'board' ? '查看详情' : '查看大图', row.source === 'board' ? 'info' : 'expand', '', `data-value="${row.id}"`)}
      ${pending ? actionButton('confirm-current', '确认已处理', 'check', 'danger', `data-value="${row.id}"`) : ''}
    </div>`
    }
  </div>`;
}

function alertList(rows) {
  return `<div class="alert-list" role="list">${
    rows.length
      ? rows
          .map((row) => {
            const selected = selectedAlert === row.id;
            const pending = row.ackTime === null;
            return `<div role="listitem" class="alert-entry ${selected ? 'chosen' : ''}">
      <button class="alert-select" data-action="alert-pick" data-value="${row.id}" aria-pressed="${selected}">
        <img class="${row.source === 'board' ? 'symbol' : ''}" src="${row.source === 'board' ? `illustrations/thumbs/${row.itemId}.webp` : itemImage(row.itemId)}" alt="" width="82" height="50">
        <span class="entry-title"><strong>${items[row.itemId].name}</strong><small>${scenes[row.scene].name}</small></span>
        <time datetime="${new Date(row.time).toISOString()}">${formatDate(row.time)} <span>${formatTime(row.time, true)}</span></time>
        ${recordSignal(row)}
      </button>
      <button type="button" class="entry-open" title="${pending ? '处理告警' : '查看记录'}" aria-label="${pending ? '处理' : '回看'}${items[row.itemId].name}告警" data-action="${pending ? 'open-alert' : 'replay'}" data-value="${row.id}">${svg(pending ? 'arrow' : 'gallery')}</button>
    </div>`;
          })
          .join('')
      : `<div class="empty blank-notice">${svg('check')}${pendingOnly ? '暂无待处理告警' : '暂无告警'}</div>`
  }</div>`;
}

function alertsPage() {
  const all = currentAlerts(),
    pending = currentAlerts(true);
  const rows = pendingOnly ? pending : all;
  const perPage = 6;
  const numPages = Math.max(1, Math.ceil(rows.length / perPage));
  alertPage = Math.min(numPages - 1, alertPage);
  const slice = rows.slice(alertPage * perPage, (alertPage + 1) * perPage);
  const focus = slice.find((r) => r.id === selectedAlert) || slice[0];
  selectedAlert = focus?.id ?? null;
  const heading = `<div class="switch-line" role="group" aria-label="告警筛选">
    <button data-action="alerts-scope" data-value="all" aria-pressed="${!pendingOnly}">全部 ${all.length}</button>
    <button data-action="alerts-scope" data-value="pending" aria-pressed="${pendingOnly}">待处理 ${pending.length}</button>
  </div>`;
  return `${pageHeading('告警中心', heading)}
    <div class="alert-layout review-layout">
      <section class="card review-list">
        <div class="card-top section-head"><h2>告警记录</h2><span class="small subtle">${rows.length} 条</span></div>
        ${alertList(slice)}
        ${
          numPages > 1
            ? `<div class="pagination">
          ${actionButton('alert-prev', '上一页', '', '', alertPage === 0 ? 'disabled' : '')}
          <span class="num">${alertPage + 1} / ${numPages}</span>
          ${actionButton('alert-next', '下一页', '', '', alertPage === numPages - 1 ? 'disabled' : '')}
        </div>`
            : ''
        }
      </section>
      <section class="card review-card">
        <div class="card-top section-head"><h2>${state.demo ? '告警回看' : '告警详情'}</h2>${focus ? `<span class="num subtle">#${String(focus.id).padStart(4, '0')}</span>` : ''}</div>
        ${focus ? alertPreview(focus) : `<div class="empty blank-notice">${svg('gallery')}暂无画面</div>`}
      </section>
    </div>`;
}

// Twenty-one normalized points per gesture. Only the locally selected sample animates.
const poses = {
  palm: [
    [155, 266],
    [103, 229],
    [67, 195],
    [41, 163],
    [22, 144],
    [97, 159],
    [80, 104],
    [73, 70],
    [66, 42],
    [136, 145],
    [134, 83],
    [133, 42],
    [132, 12],
    [173, 153],
    [183, 99],
    [190, 63],
    [195, 36],
    [204, 171],
    [226, 130],
    [239, 103],
    [250, 81],
  ],
  victory: [
    [152, 266],
    [101, 228],
    [74, 185],
    [111, 166],
    [156, 174],
    [100, 151],
    [78, 97],
    [61, 58],
    [48, 26],
    [151, 143],
    [167, 82],
    [178, 43],
    [189, 11],
    [183, 158],
    [206, 142],
    [205, 181],
    [178, 197],
    [208, 185],
    [230, 170],
    [224, 200],
    [203, 218],
  ],
  ok: [
    [141, 264],
    [95, 229],
    [48, 199],
    [31, 164],
    [53, 139],
    [129, 145],
    [118, 111],
    [82, 110],
    [51, 140],
    [145, 136],
    [132, 76],
    [122, 43],
    [116, 16],
    [177, 139],
    [184, 88],
    [189, 52],
    [194, 30],
    [206, 154],
    [227, 119],
    [239, 93],
    [250, 70],
  ],
  point: [
    [156, 269],
    [108, 226],
    [75, 185],
    [103, 155],
    [137, 153],
    [105, 148],
    [102, 90],
    [103, 50],
    [104, 14],
    [146, 145],
    [165, 127],
    [169, 160],
    [149, 185],
    [177, 154],
    [199, 138],
    [199, 176],
    [177, 197],
    [209, 177],
    [230, 166],
    [227, 195],
    [209, 214],
  ],
  fist: [
    [152, 254],
    [102, 211],
    [73, 163],
    [103, 139],
    [150, 131],
    [91, 115],
    [100, 74],
    [123, 89],
    [123, 129],
    [138, 102],
    [150, 64],
    [164, 99],
    [157, 140],
    [179, 118],
    [198, 77],
    [204, 116],
    [187, 154],
    [212, 140],
    [233, 109],
    [235, 143],
    [215, 180],
  ],
};

function meshHand(name) {
  const pts = poses[name] || poses.palm;
  const chains = [
    [0, 1, 2, 3, 4],
    [0, 5, 6, 7, 8],
    [5, 9, 10, 11, 12],
    [9, 13, 14, 15, 16],
    [13, 17, 18, 19, 20],
    [17, 0],
  ];
  const line = (ids) => ids.map((p) => pts[p].join(',')).join(' ');
  return `<svg class="hand-mesh" viewBox="-1 -8 282 301" aria-hidden="true">
    <polygon points="${line([0, 1, 2, 5, 9, 13, 17])}" fill="currentColor" opacity=".085"/>
    <g stroke="currentColor" fill="none" stroke-linejoin="round" stroke-linecap="round">
      ${chains.map((c, i) => `<polyline points="${line(c)}" stroke-width="${i === 5 ? 3 : 3.5}"/>`).join('')}
      <polyline points="${line([1, 5, 0, 9, 17, 1, 13, 0])}" opacity=".32" stroke-width="1.2"/>
    </g>
    ${pts.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 4 === 0 || i % 4 === 1 ? 5.4 : 4.6}" fill="currentColor" stroke="#ffffff" stroke-width="2"/>`).join('')}
    ${[4, 8, 12, 16, 20].map((i) => `<circle cx="${pts[i][0]}" cy="${pts[i][1]}" r="10" fill="currentColor" opacity=".12"/>`).join('')}
  </svg>`;
}

function poseStage() {
  const active = selectedGesture || 'palm';
  const entry = gestures.find((g) => g.id === active);
  const hasVideo = Boolean(cameraStream && page === 'gestures');
  return `<div class="pose-stage ${selectedGesture ? 'detected' : ''} ${hasVideo ? 'video-on' : ''}">
    ${hasVideo ? '<video id="local-feed" muted playsinline autoplay></video>' : `<div class="mesh-field">${meshHand(active)}</div>`}
    <div class="pose-edges">${frameCorners()}</div>
    ${!hasVideo ? `<span class="sample-name">${selectedGesture ? entry.name : '手势示例'}</span>` : '<span class="sample-name">本机预览</span>'}
  </div>`;
}

function stopLocalVideo() {
  ++cameraRequest;
  awaitingCamera = false;
  const video = document.querySelector('#local-feed');
  if (video) video.srcObject = null;
  if (cameraStream) cameraStream.getTracks().forEach((t) => t.stop());
  cameraStream = null;
}

function attachLocalVideo() {
  const el = document.querySelector('#local-feed');
  if (!el || !cameraStream || el.srcObject === cameraStream) return;
  el.srcObject = cameraStream;
  el.muted = true;
  el.play().catch(() => {
    if (el.isConnected && el.srcObject) showToast('预览暂不可用');
  });
  if (!el.requestVideoFrameCallback) return;
  let start = null,
    prev = 0;
  function measure(now, meta) {
    if (!el.isConnected || !cameraStream || !el.srcObject) return;
    if (start === null) {
      start = now;
      prev = meta.presentedFrames;
    }
    if (now - start >= 900) {
      const fps = document.querySelector('#device-fps');
      if (fps) fps.textContent = ((1000 * (meta.presentedFrames - prev)) / (now - start)).toFixed(1);
      start = now;
      prev = meta.presentedFrames;
    }
    el.requestVideoFrameCallback(measure);
  }
  el.requestVideoFrameCallback(measure);
}

async function toggleLocalVideo() {
  if (cameraStream) {
    stopLocalVideo();
    render();
    return;
  }
  if (awaitingCamera) {
    stopLocalVideo();
    render();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showToast('当前浏览器无法打开摄像头');
    return;
  }
  const token = ++cameraRequest;
  awaitingCamera = true;
  render();
  try {
    const cam = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (token !== cameraRequest || page !== 'gestures' || document.hidden || mode !== 'hand') {
      cam.getTracks().forEach((t) => t.stop());
      return;
    }
    awaitingCamera = false;
    cameraStream = cam;
    cam.getVideoTracks()[0].addEventListener(
      'ended',
      () => {
        if (cameraStream === cam) {
          stopLocalVideo();
          render();
          showToast('摄像头已关闭');
        }
      },
      { once: true }
    );
    render();
  } catch (e) {
    if (token === cameraRequest) {
      awaitingCamera = false;
      render();
      showToast(e.name === 'NotAllowedError' ? '摄像头未授权' : '摄像头不可用');
    }
  }
}

function gesturesPage() {
  const active = mode === 'hand';
  const chosen = gestures.find((g) => g.id === selectedGesture);
  return `${pageHeading(
    '手势控制',
    `<div class="gesture-controls">
     ${dataSignal(state.paused ? 'warn' : 'neutral', state.paused ? '计数暂停' : scenes[state.scene].name)}
     ${active ? actionButton('exit-gesture', '返回分类', 'arrow') : actionButton('enter-gesture', '进入手势控制', 'hand', 'primary')}
  </div>`
  )}
  <div class="hands-layout">
    <section class="card gesture-preview">
      <div class="card-top camera-head">
        <div class="camera-title">${svg('video')}<h2>手势取景</h2></div>
        ${active && state.demo ? actionButton('camera-toggle', awaitingCamera ? '取消开启' : cameraStream ? '关闭摄像头' : '本机摄像头', cameraStream || awaitingCamera ? 'close' : 'video', 'quiet-btn', `title="仅本机预览，不保存影像。指令通过按键触发"`) : ''}
      </div>
      <div id="camera-view" class="camera-view gestures-camera">
        ${state.demo ? poseStage() : monitorCanvas()}
        <button class="frame-zoom" data-action="fullscreen" aria-label="全屏预览">${svg('expand')}</button>
      </div>
      ${deviceStrip(Boolean(cameraStream))}
      ${state.demo ? '' : '<div class="frame-controls gesture-live"><span class="board-frame-info">—</span></div>'}
    </section>
    <section class="card command-panel">
      <div class="card-top"><h2>指令</h2><span class="small subtle">${active ? (state.demo ? '手动触发' : '板端识别') : '未启用'}</span></div>
      <div class="command-list">${gestures
        .map(
          (entry, i) => `<button type="button"
        class="command ${entry.id === selectedGesture ? 'is-active' : ''}" data-action="gesture" data-value="${entry.id}"
        aria-pressed="${entry.id === selectedGesture}" ${active && state.demo ? '' : 'disabled'}>
        <span class="hand-icon">${handDrawing(entry.id)}</span>
        <strong>${entry.name}</strong><span>${entry.label}</span>
        ${entry.id === selectedGesture ? svg('check') : svg('arrow')}
      </button>`
        )
        .join('')}</div>
    </section>
  </div>
  <section class="card feedback" aria-live="polite">
    <div class="card-top"><h2>最近指令</h2>${chosen ? actionButton('clear-gesture', '收起高亮', 'close', 'quiet-btn') : ''}</div>
    <div id="gesture-feedback">${
      gestureRecent.length
        ? gestureRecent
            .map(
              (g) => `<div class="gesture-log">
      <span class="hand-mini">${g.id in handArt ? handDrawing(g.id) : svg('hand')}</span>
      <b>${asText(g.message)}</b><time>${formatTime(g.time, true)}</time>
    </div>`
            )
            .join('')
        : '<div class="gesture-log"><span>暂无指令</span></div>'
    }</div>
  </section>`;
}

const screens = {
  monitor: monitorPage,
  analytics: insightsPage,
  records: recordsPage,
  alerts: alertsPage,
  gestures: gesturesPage,
};

function matchingControl(root, dataName, value) {
  return [...root.querySelectorAll(`[data-${dataName}]`)].find(
    (element) => element.dataset[dataName] === value
  );
}

function render() {
  const active = document.activeElement;
  const restoreFocus = active && active.id && main.contains(active);
  document.documentElement.dataset.scene = state.scene;
  renderNav();
  main.dataset.page = page;
  main.innerHTML = screens[page]();
  if (page === 'gestures') attachLocalVideo();
  else if (cameraStream || awaitingCamera) stopLocalVideo();
  if (!state.demo) mountFrame();
  updateClock();
  if (restoreFocus) document.getElementById(active.id)?.focus({ preventScroll: true });
}

function updateRoute() {
  if (firstSnapshot || (stopped && state.demo)) return;
  const requested = location.hash.slice(1);
  if (requested === 'content' && main.childElementCount) {
    main.focus();
    return;
  }
  if (dialog.open) dialog.close();
  page = Object.hasOwn(screens, requested) ? requested : 'monitor';
  document.title = `食光 · ${pages.find(([name]) => name === page)[1]}`;
  render();
  window.scrollTo(0, 0);
}

function navigate(target) {
  if (page === target || location.hash === '#' + target) render();
  else location.hash = target;
}

function putItem(id) {
  if (state.demo && mode === 'trash') return control('item', id);
}
function confirmAlert(id) {
  return control('ack', id);
}

function openAlert(id) {
  const row = state.records.find((r) => r.id === id && r.level === 'danger');
  if (!row) return;
  alertId = id;
  alertContext = document.activeElement;
  const pending = row.ackTime === null;
  dialog.innerHTML = `<div class="modal-top">
    <h2 id="modal-heading">${pending ? '处理告警' : '告警回看'}</h2>
    ${actionButton('close-alert', '', 'close', 'icon-btn quiet-btn', 'aria-label="关闭"')}
  </div>
  ${alertPreview(row, true)}
  <div class="inline-actions">
    ${actionButton('close-alert', pending ? '稍后处理' : '关闭', '', '', 'autofocus')}
    ${pending ? actionButton('confirm-alert', '确认已处理', 'check', 'danger') : ''}
  </div>`;
  if (!dialog.open) dialog.showModal();
}

function csvCell(value) {
  const text = String(value).replaceAll('"', '""');
  return `"${text}"`;
}

function classificationCsv(rows) {
  const headers = [
    '记录时间',
    '场景',
    '识别类别',
    '垃圾分组',
    '模型得分（%）',
    '告警级别',
    '处理状态',
    '确认时间',
    '数据来源',
    '餐次',
  ];
  const body = rows.map((row) => {
    const item = items[row.itemId];
    return [
      `${formatDate(row.time)} ${formatTime(row.time, true)}`,
      scenes[row.scene].name,
      item.name,
      groupNames[item.group],
      row.score.toFixed(1),
      { normal: '正常', reminder: '分离提醒', danger: '红色告警' }[row.level],
      row.level !== 'danger' ? '无须处理' : row.ackTime === null ? '待处理' : '已处理',
      row.ackTime === null ? '' : `${formatDate(row.ackTime)} ${formatTime(row.ackTime, true)}`,
      { seed: '示例数据', demo: '模拟投放', board: '开发板' }[row.source],
      insightMeals[insightMealIndex(row.time)].label,
    ];
  });
  return '\uFEFF' + [headers, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function exportRecords() {
  const rows = filteredRecords();
  if (!rows.length) return;
  const csv = new Blob([classificationCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const href = URL.createObjectURL(csv);
  const a = document.createElement('a');
  a.href = href;
  a.download = `食光-分类记录-${formatDate()}.csv`;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  showToast(`已导出 ${rows.length} 条筛选记录`);
}

const clickHandlers = {
  range: (value) => {
    analyticsRange = value === 'week' ? 'week' : 'today';
    if (analyticsRange === 'today') mealView = 'compare';
    render();
  },
  'meal-view': (value) => {
    mealView = value === 'heat' ? 'heat' : 'compare';
    render();
  },
  'meal-detail': (value) => {
    const [day, meal] = value.split('/');
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !/^[012]$/.test(meal)) return;
    filters = { ...allFilters(), from: day, to: day, meal };
    recordPage = 0;
    navigate('records');
  },
  'alerts-scope': (value) => {
    pendingOnly = value === 'pending';
    alertPage = 0;
    selectedAlert = null;
    render();
  },
  'alert-pick': (value) => {
    selectedAlert = Number(value);
    render();
    if (window.matchMedia('(max-width: 860px)').matches) openAlert(selectedAlert);
  },
  'alert-prev': () => {
    alertPage = Math.max(0, alertPage - 1);
    selectedAlert = null;
    render();
  },
  'alert-next': () => {
    alertPage++;
    selectedAlert = null;
    render();
  },
  'camera-toggle': toggleLocalVideo,
  distribution: (value) => {
    distributionScope = value === 'scene' ? 'scene' : 'category';
    render();
  },
  replay: (value) => openAlert(Number(value)),
  'confirm-current': (value) => confirmAlert(Number(value)),
  'clear-gesture': () => {
    selectedGesture = null;
    render();
  },
  scene: (value) => control('scene', value),
  item: (value) => putItem(Number(value)),
  'clear-item': () => putItem(null),
  'enter-gesture': () => control('mode', 'hand'),
  'exit-gesture': () => control('mode', 'trash'),
  resume: () => control('resume'),
  gesture: (value) => control('gesture', value),
  stop: stopMonitoring,
  'session-report': () => downloadFile('/report', 'xlsx'),
  'history-excel': () => downloadFile('/history.xlsx', 'xlsx'),

  'open-alert': (value) => openAlert(Number(value)),
  'close-alert': () => dialog.close(),
  'confirm-alert': () => confirmAlert(alertId),
  'reset-filters': () => {
    filters = allFilters();
    recordPage = 0;
    render();
  },
  'record-prev': () => {
    recordPage = Math.max(0, recordPage - 1);
    render();
  },
  'record-next': () => {
    recordPage++;
    render();
  },
  export: () => downloadFile('/history.csv', 'csv'),
  fullscreen: () => {
    const cameraView = document.querySelector('#camera-view');
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => showToast('无法退出全屏'));
    } else if (cameraView?.requestFullscreen) {
      cameraView.requestFullscreen().catch(() => showToast('当前浏览器无法进入全屏'));
    } else {
      showToast('当前浏览器无法进入全屏');
    }
  },
};

document.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  const view = page;
  clickHandlers[action]?.(button.dataset.value);
  // Restore keyboard focus when a component redraw replaces its controls.
  if (event.detail === 0 && !dialog.open && view === page && !button.isConnected) {
    const replacement = [...main.querySelectorAll('button[data-action]')].find(
      (candidate) => candidate.dataset.action === action && candidate.dataset.value === button.dataset.value
    );
    if (replacement && !replacement.disabled) replacement.focus({ preventScroll: true });
  }
});

main.addEventListener('change', (event) => {
  const control = event.target;
  const value = control.value;
  if (control.id === 'item-select' && value !== '') {
    putItem(Number(value));
    control.value = '';
  } else if (Object.hasOwn(filters, control.dataset.filter)) {
    const key = control.dataset.filter;
    if (
      (key === 'from' && filters.to && value > filters.to) ||
      (key === 'to' && filters.from && value && value < filters.from)
    ) {
      control.value = filters[key];
      showToast('开始日期不能晚于结束日期');
      return;
    }
    filters[key] = value;
    recordPage = 0;
    render();
    matchingControl(main, 'filter', key)?.focus({ preventScroll: true });
  }
});

dialog.addEventListener('close', () => {
  if (dialog.open) return;
  alertId = null;
  if (alertContext && alertContext.isConnected) alertContext.focus({ preventScroll: true });
  alertContext = null;
});
function updateClock() {
  const timer = document.querySelector('#clock');
  if (timer) timer.textContent = formatTime(Date.now(), true);
}
window.addEventListener('pagehide', stopLocalVideo);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (cameraStream || awaitingCamera)) {
    stopLocalVideo();
    if (page === 'gestures') render();
  }
});
setInterval(updateClock, 1000);
window.addEventListener('hashchange', updateRoute);
startDesk();
let calendarDay = formatDate();
let calendarHour = new Date().getHours();
function rollDay() {
  const day = formatDate();
  const hour = new Date().getHours();
  if (day !== calendarDay || hour !== calendarHour) {
    calendarDay = day;
    calendarHour = hour;
    if (
      !firstSnapshot &&
      !stopped &&
      !document.fullscreenElement &&
      (page === 'monitor' || page === 'analytics')
    )
      render();
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) rollDay();
});
setInterval(rollDay, 30000);
