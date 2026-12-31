'use strict';

// Only the HTTP session handles control and history. The canvas keeps one NV21 frame in memory.
const sessionKey = document.querySelector('meta[name=taurus]').content;
const frameBytes = (384 * 216 * 3) / 2;
const cameraCanvas = document.createElement('canvas');
cameraCanvas.width = 1152;
cameraCanvas.height = 648;
cameraCanvas.className = 'board-video';
cameraCanvas.setAttribute('aria-label', '开发板实时画面');
const pen = cameraCanvas.getContext('2d');
const scratch = document.createElement('canvas');
scratch.width = 384;
scratch.height = 216;
const surface = scratch.getContext('2d');
const picture = surface.createImageData(384, 216);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let currentFrame = null;
let receivedAt = 0;
let telemetry = {};
let stopped = false;
let busy = false;
let sessionReport = null;
let lastCommand = 0;
let firstSnapshot = true;
let lastDecision = '';

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: { 'X-Taurus': sessionKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response;
}

function monitorCanvas() {
  return '<div class="board-pane"><span class="frame-state" role="status">等待画面</span></div>';
}

function mountFrame() {
  const holder = main.querySelector('.board-pane');
  if (holder) {
    lastDecision = '';
    holder.prepend(cameraCanvas);
    updateDevice();
  }
}

function paintFrame(buffer) {
  if (buffer.byteLength !== frameBytes + 80) throw Error('PACKET');
  const m = new Int32Array(buffer, 0, 20);
  if (m[0] !== 0x31564154 || m[19] !== frameBytes) throw Error('PACKET');
  const yuv = new Uint8Array(buffer, 80);
  const pixels = picture.data;
  for (let y = 0, n = 0; y < 216; y++) {
    const row = 82944 + (y >> 1) * 384;
    for (let x = 0; x < 384; x++, n++) {
      const uv = row + (x & ~1),
        v = yuv[uv] - 128,
        u = yuv[uv + 1] - 128,
        l = 1.164 * (yuv[n] - 16),
        p = n * 4;
      pixels[p] = l + 1.596 * v;
      pixels[p + 1] = l - 0.392 * u - 0.813 * v;
      pixels[p + 2] = l + 2.017 * u;
      pixels[p + 3] = 255;
    }
  }
  surface.putImageData(picture, 0, 0);
  pen.drawImage(scratch, 0, 0, 1152, 648);
  const hand = m[18] !== -1;
  const hasBox = hand && m[11] > m[9] && m[12] > m[10];
  if (hasBox) {
    let x = m[9] * 1.8,
      y = m[10] * 1.6875;
    const w = (m[11] - m[9]) * 1.8,
      h = (m[12] - m[10]) * 1.6875;
    pen.strokeStyle = '#071c2baf';
    pen.lineWidth = 6;
    pen.strokeRect(x, y, w, h);
    pen.strokeStyle = '#66fff1';
    pen.lineWidth = 3;
    pen.strokeRect(x, y, w, h);
    const label = state.labels.hand[m[4]] || '候选框';
    pen.font = 'bold 22px Microsoft YaHei';
    const width = pen.measureText(label).width + 22;
    x = Math.min(x, 1152 - width);
    y = y >= 35 ? y - 35 : Math.min(613, y + 2);
    pen.fillStyle = '#66fff1';
    pen.fillRect(x, y, width, 34);
    pen.fillStyle = '#102b39';
    pen.fillText(label, x + 11, y + 25);
  } else if (!hand) {
    pen.strokeStyle = '#ffffffdb';
    pen.lineWidth = 2;
    pen.setLineDash([12, 8]);
    pen.strokeRect(72, 40.5, 1008, 567);
    pen.setLineDash([]);
  }
  currentFrame = m;
  receivedAt = performance.now();
  updateDevice();
  return `?seen=${m[1]}&mode=${hand ? 'hand' : 'trash'}&box=${Number(hasBox)}&total=${m[7]}`;
}

function visibleFrame() {
  return currentFrame && !stopped && !telemetry.stopping && performance.now() - receivedAt < 2000;
}

function frameStatus(m) {
  if (!m) return '等待画面';
  if (m[14]) return '方向冲突';
  return (
    [
      '等待目标',
      '得分偏低',
      `确认中 ${m[15]}/3`,
      '已确认',
      '保持中',
      `移开中 ${m[16]}/5`,
      '请先移开',
      '推理异常',
    ][m[3]] || '等待目标'
  );
}

function liveDecision() {
  const m = visibleFrame() && (currentFrame[18] === -1 ? 'trash' : 'hand') === mode ? currentFrame : null;
  const hand = m ? m[18] !== -1 : mode === 'hand';
  const id = m?.[4];
  const type = hand ? 'hand' : 'trash';
  const name = state.labels[type][id];
  const score = name ? Math.round((m[5] * 1000) / 4096) / 10 : null;
  const last = state.records.at(-1);
  const recorded =
    !hand &&
    state.visibleRecorded &&
    name &&
    [3, 4].includes(m[3]) &&
    last &&
    last.itemId === id &&
    last.scene === state.scene;
  const level = recorded ? last.level : 'normal';
  const processed = level === 'danger' && last.ackTime !== null;
  const tone = processed
    ? 'neutral'
    : level === 'danger'
      ? 'danger'
      : level === 'reminder'
        ? 'warn'
        : recorded
          ? ''
          : 'neutral';
  const status =
    !hand && state.paused
      ? '计数暂停'
      : processed
        ? '已处理'
        : level === 'danger'
          ? '待处理'
          : level === 'reminder'
            ? '分离提醒'
            : frameStatus(m);
  const caption = !name ? (hand ? '等待手势' : '等待投放') : name;
  const hint = !m
    ? '等待开发板'
    : hand
      ? state.gestures[0]?.message || '等待手势指令'
      : state.paused
        ? '计数已暂停'
        : processed
          ? '本次告警已处理'
          : recorded
            ? state.rules[id]
            : m[3] === 4
              ? '移开后重新投放'
              : frameStatus(m);
  return `<section class="card recognition">
    <div class="card-top"><h2>识别结果</h2>${dataSignal(tone, status)}</div>
    <div class="result-line"><div><h3 id="recognized-item">${caption}</h3>
      <small>${hand ? '手势识别' : name ? groupNames[items[id].group] : scenes[state.scene].name}</small>
    </div>${confidenceRing(score, tone)}</div>
    <div class="hint ${tone}" id="result-hint">${svg(level === 'danger' ? 'alert' : 'info')}${asText(hint)}</div>
  </section>`;
}

const errorText = {
  BUILD: '缺少 taurus_view，请先运行 build.py',
  NETWORK: '请核对热点和 TAURUS_PC',
  CH340: '请检查 CH340 串口',
  SERIAL: '请核对串口占用与 TAURUS_COM',
  SHELL: '请检查板端供电和串口回显',
  BUSY: '板上已有程序在运行',
  TRANSFER: '程序传输失败',
  CHECKSUM: '传输校验失败',
  CLEANUP: '请核对串口和临时文件',
  'VIEW_RC=25': '板端模型加载失败',
  'VIEW_RC=31': '板端等待超时',
  'VIEW_RC=24': '推理异常',
  TimeoutError: '网络接收超时',
};

function updateDevice() {
  if (state.demo) return;
  const alive = Boolean(visibleFrame());
  const incoming = alive ? (currentFrame[18] === -1 ? 'trash' : 'hand') : null;
  const waiting = alive && incoming !== mode;
  const note = telemetry.fail
    ? errorText[telemetry.fail] || '预览异常，请查看日志'
    : stopped
      ? '监控已结束'
      : waiting
        ? '切换中'
        : alive
          ? '已连接'
          : telemetry.frames
            ? '等待新帧'
            : telemetry.state || '正在连接';
  const set = (selector, text) => {
    const el = document.querySelector(selector);
    if (el) el.textContent = text;
  };
  set('#device-fps', alive && telemetry.fps != null ? Number(telemetry.fps).toFixed(1) : '—');
  set('#latency', alive && telemetry.latency != null ? telemetry.latency : '—');
  set('.device-state b', alive ? '已连接' : stopped ? '已停止' : '未连接');
  set('.board-status', note);
  document.querySelector('.board-status')?.classList.toggle('failed', Boolean(telemetry.fail) || stopped);
  set('.frame-state', note);
  set('.board-frame-info', alive ? `#${currentFrame[1]} · ${frameStatus(currentFrame)}` : '—');
  document.querySelector('.device-state')?.classList.toggle('connected', alive);
  const holder = document.querySelector('.board-pane');
  if (holder) holder.classList.toggle('ready', alive && !waiting);
  const target = document.querySelector('.hero-side .recognition');
  if (target) {
    const next = liveDecision();
    if (lastDecision !== next) {
      target.outerHTML = next;
      lastDecision = next;
    }
  }
}

function syncDesk(next) {
  if (!next || (!firstSnapshot && next.version <= state.version)) return;
  const init = firstSnapshot;
  firstSnapshot = false;
  const wasMode = mode,
    previousId = state.records.at(-1)?.id;
  Object.assign(state, next);
  groupNames = state.groups;
  items = state.labels.trash.map((name, id) => ({ name, id, group: state.groupIndex[id] }));
  mode = state.mode;
  gestureRecent = state.gestures;
  const g = gestureRecent[0];
  const isNew = !init && g && g.number > lastCommand;
  if (g) lastCommand = g.number;
  if (wasMode !== mode || init) selectedGesture = null;
  if (isNew) selectedGesture = g.id;
  const row = state.records.at(-1);
  if (!init && row && previousId !== row.id && row.level === 'danger') {
    selectedAlert = row.id;
    alertPage = 0;
  }
  if (dialog.open && alertId && state.records.find((r) => r.id === alertId)?.ackTime != null) dialog.close();
  const badge = document.querySelector('.demo-source');
  badge.textContent = state.demo ? '演示' : '实机';
  badge.title = state.demo ? '本机示例数据' : '开发板模式';
  document.body.classList.toggle('is-board', !state.demo);
  if (init) {
    updateRoute();
    return;
  }
  if (isNew && (g.id === 'point' || g.id === 'fist')) {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    showToast(g.message);
    navigate(g.id === 'point' ? 'analytics' : 'monitor');
  } else if (wasMode !== mode) {
    navigate(mode === 'hand' ? 'gestures' : 'monitor');
  } else if (!document.fullscreenElement) {
    render();
  } else {
    renderNav();
    updateDevice();
  }
}

async function control(action, value) {
  if (busy || stopped) return;
  busy = true;
  try {
    const response = await request('/action', 'POST', { action, value });
    const result = await response.json();
    if (!result.changed && action === 'item') showToast('请先移开当前物品');
    syncDesk(result.data);
    if (action === 'ack' && result.changed) showToast('已处理');
  } catch {
    showToast('操作未完成，请检查本机服务');
  } finally {
    busy = false;
  }
}

async function fetchFrames() {
  let ack = '?seen=0';
  while (!stopped) {
    try {
      const response = await request('/frame' + ack);
      if (response.status === 200 && !stopped) ack = paintFrame(await response.arrayBuffer());
    } catch {
      await sleep(450);
    }
    await sleep(12);
  }
}

async function downloadFile(endpoint, extension) {
  const session = endpoint === '/report';
  const query = session ? '' : '?' + new URLSearchParams(filters);
  try {
    const blob = session && sessionReport ? sessionReport : await (await request(endpoint + query)).blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `食光-${session ? '本轮监控' : '分类记录'}-${formatDate()}.${extension}`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch {
    if (!session && extension === 'xlsx') {
      showToast('Excel 不可用，改为 CSV');
      return downloadFile('/history.csv', 'csv');
    }
    if (!session && extension === 'csv') return exportRecords();
    showToast('请检查本轮监控服务与 openpyxl');
  }
}

function finishBoard(message) {
  stopped = true;
  currentFrame = null;
  pen.clearRect(0, 0, 1152, 648);
  surface.clearRect(0, 0, 384, 216);
  picture.data.fill(0);
  stopLocalVideo();
  updateDevice();
  const note = document.querySelector('.board-status');
  if (note && message) note.textContent = message;
  document.querySelectorAll('[data-action="stop"]').forEach((button) => (button.disabled = true));
}

async function pollDesk() {
  let misses = 0;
  while (!stopped) {
    try {
      telemetry = await (await request('/telemetry')).json();
      if (telemetry.version > state.version) {
        const res = await request('/workbench?since=' + state.version);
        if (res.status === 200) syncDesk(await res.json());
      }
      misses = 0;
      updateDevice();
      if (telemetry.done) {
        try {
          sessionReport = await (await request('/report')).blob();
        } catch {}
        finishBoard();
        return;
      }
    } catch {
      if (++misses >= 3) {
        finishBoard('本机服务已断开');
        return;
      }
    }
    await sleep(state.demo ? 1800 : 380);
  }
}

async function stopMonitoring() {
  if (stopped) return;
  try {
    await request('/stop', 'POST');
    if (state.demo) {
      finishBoard();
      main.innerHTML = '<section class="card stopped-page"><h2>演示已结束</h2></section>';
      nav.replaceChildren();
    } else {
      document.querySelector('.stop-control').disabled = true;
      showToast('正在释放相机和串口');
    }
  } catch {
    showToast('停止失败，请检查本机服务');
  }
}

async function startDesk() {
  try {
    syncDesk(await (await request('/workbench')).json());
    if (!state.demo) fetchFrames();
    pollDesk();
  } catch {
    main.innerHTML =
      '<section class="card stopped-page"><h2>工作台未连接</h2><p>请启动本机服务并刷新。</p></section>';
  }
}

document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && !firstSnapshot) render();
});
