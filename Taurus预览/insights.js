'use strict';

const insightMeals = [
  { label: '早餐', from: 0, until: 11, time: '00:00–10:59', icon: 'sunrise', color: '#637bd4' },
  { label: '午餐', from: 11, until: 16, time: '11:00–15:59', icon: 'sun', color: '#d48436' },
  { label: '晚餐', from: 16, until: 24, time: '16:00–23:59', icon: 'moon', color: '#8270be' },
];

const insightMealIcons = {
  sunrise: '<path d="M3 17h18M5 21h14M7 17a5 5 0 1 1 10 0M12 3v3M4.8 8.8l2 2m12.4-2-2 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/>',
  moon: '<path d="M21 13.1A9 9 0 1 1 10.9 3a7 7 0 0 0 10.1 10.1Z"/>',
};

function insightMealIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${insightMealIcons[name]}</svg>`;
}

function insightBuckets(rows, range) {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const isWeek = range === 'week';
  const bucketCount = isWeek ? 7 : 8;
  const buckets = Array.from({ length: bucketCount }, (_, index) => {
    const start = new Date(midnight);
    const end = new Date(midnight);
    if (isWeek) {
      start.setDate(start.getDate() - 6 + index);
      end.setDate(end.getDate() - 5 + index);
    } else {
      start.setHours(index * 3, 0, 0, 0);
      end.setHours((index + 1) * 3, 0, 0, 0);
    }
    const label = isWeek
      ? `${start.getMonth() + 1}/${start.getDate()}`
      : `${String(index * 3).padStart(2, '0')}:00`;
    const endLabel = String((index + 1) * 3).padStart(2, '0') + ':00';
    return {
      label,
      title: isWeek ? formatDate(start) : `${label}–${endLabel}`,
      start: start.getTime(),
      end: end.getTime(),
      future: start > now,
      rows: [],
    };
  });
  for (const row of rows) {
    const bucket = buckets.find(({ start, end }) => row.time >= start && row.time < end);
    if (bucket) bucket.rows.push(row);
  }
  return buckets.map(({ rows: bucketRows, ...bucket }) => ({ ...bucket, ...summarize(bucketRows) }));
}

function insightSpark(values, color, id, max) {
  if (values.length < 2) return '';
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  const ceiling = max ?? Math.max(1, ...values);
  const points = values.map((value, index) => [
    2 + (index * 86) / (values.length - 1),
    32 - (28 * value) / ceiling,
  ]);
  const coordinates = points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
  const [lastX, lastY] = points.at(-1);
  return `<svg class="insight-spark" viewBox="0 0 90 36" aria-hidden="true" style="--series:${color}">
    <defs><linearGradient id="insight-fill-${id}" x2="0" y2="1">
      <stop stop-color="${color}" stop-opacity=".19"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/>
    </linearGradient></defs>
    <line x1="2" y1="${32 - (28 * average) / ceiling}" x2="88" y2="${32 - (28 * average) / ceiling}" class="insight-spark-guide"/>
    <polygon points="2,35 ${coordinates} 88,35" fill="url(#insight-fill-${id})"/>
    <polyline points="${coordinates}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lastX}" cy="${lastY}" r="1.9" fill="currentColor"/>
  </svg>`;
}

function insightMetrics(stat, buckets) {
  const available = buckets.filter((bucket) => !bucket.future);
  const cards = [
    {
      label: '投放次数',
      value: stat.total,
      icon: 'chart',
      color: '#5e78d0',
      values: available.map((bucket) => bucket.total),
    },
    {
      label: '厨余占比',
      value: percent(stat.counts[0], stat.total).toFixed(1) + '%',
      icon: 'bowl',
      color: '#408975',
      max: 100,
      values: available.map((bucket) => percent(bucket.counts[0], bucket.total)),
    },
    {
      label: '告警次数',
      value: stat.alerts,
      icon: 'alert',
      color: '#c45d6d',
      values: available.map((bucket) => bucket.alerts),
    },
    {
      label: '违规率',
      value: percent(stat.alerts, stat.total).toFixed(1) + '%',
      icon: 'percent',
      color: '#856bb8',
      values: available.map((bucket) => percent(bucket.alerts, bucket.total)),
    },
  ];
  return `<div class="metrics insight-metrics">${cards
    .map(
      ({ label, value, icon, color, values, max }, index) => `
    <section class="card metric insight-metric"${label === '违规率' ? ' title="告警次数 ÷ 投放次数"' : ''}>
      <div class="insight-metric-caption">${svg(icon)}<span>${label}</span></div>
      <div class="insight-metric-body">
        <strong>${value}</strong>
        ${insightSpark(values, color, index, max)}
      </div>
    </section>`
    )
    .join('')}</div>`;
}

function insightStack(counts, total) {
  return counts
    .map((count, index) =>
      count
        ? `<i style="--insight-share:${percent(count, total)}%;--insight-color:${groupColors[index]}"></i>`
        : ''
    )
    .join('');
}

function insightBreakdown(counts) {
  return counts
    .map(
      (count, index) =>
        `<span><i style="--insight-color:${groupColors[index]}"></i>${groupNames[index]} <b>${count}</b></span>`
    )
    .join('');
}

function insightTrend(buckets) {
  const tick = Math.max(1, Math.ceil(Math.max(0, ...buckets.map(({ total }) => total)) / 4));
  const ceiling = tick * 4;
  const coordinates = buckets
    .flatMap((bucket, index) =>
      bucket.future
        ? []
        : [`${((index + 0.5) * 100) / buckets.length},${100 - percent(bucket.total, ceiling)}`]
    )
    .join(' ');
  const axis = Array.from({ length: 5 }, (_, index) => tick * (4 - index));
  return `<section class="card insight-panel insight-trend" aria-labelledby="insight-trend-title">
    <div class="insight-panel-head">
      <h2 id="insight-trend-title">投放趋势</h2>
      <div class="insight-key" aria-label="图例">
        <span><i class="insight-key-line"></i>总量</span>
        ${groupNames.map((name, index) => `<span><i style="--insight-color:${groupColors[index]}"></i>${name}</span>`).join('')}
      </div>
    </div>
    <div class="insight-plot">
      <div class="insight-y-axis" aria-hidden="true">${axis.map((value) => `<span>${value}</span>`).join('')}</div>
      <div class="insight-chart-area" style="--insight-columns:${buckets.length}">
        <div class="insight-gridlines" aria-hidden="true">${axis.map(() => '<i></i>').join('')}</div>
        <svg class="insight-total-line" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polyline points="${coordinates}" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        </svg>
        <div class="insight-bar-groups">
          ${buckets
            .map(
              (bucket) => `<div class="insight-slot${bucket.future ? ' is-future' : ''}">
            <button type="button" class="insight-bar-hit" data-insight-hit aria-pressed="false"
              aria-label="${bucket.title}，${bucket.future ? '未到时段' : `${bucket.total} 次，${groupNames.map((name, index) => `${name} ${bucket.counts[index]} 次`).join('，')}`}">
              <span class="insight-stack" aria-hidden="true" style="--insight-height:${percent(bucket.total, ceiling)}%">
                ${insightStack(bucket.counts, bucket.total)}
              </span>
              ${bucket.future ? '' : `<span class="insight-total-dot" aria-hidden="true" style="--insight-point:${percent(bucket.total, ceiling)}%"></span>`}
            </button>
            <span class="insight-x-label" aria-hidden="true">${bucket.label}</span>
            <div class="insight-popover" aria-hidden="true">
              <div><strong>${bucket.title}</strong><span>${bucket.future ? '未到时段' : `${bucket.total} 次`}</span></div>
              ${bucket.future ? '' : `<div class="insight-popover-breakdown">${insightBreakdown(bucket.counts)}</div>`}
            </div>
          </div>`
            )
            .join('')}
        </div>
      </div>
    </div>
  </section>`;
}

function insightMealIndex(stamp) {
  const hour = new Date(stamp).getHours();
  return insightMeals.findIndex((meal) => hour >= meal.from && hour < meal.until);
}

function mealSelector() {
  if (analyticsRange !== 'week') return '';
  return `<div role="group" aria-label="餐次图表" class="insight-dimension">
    <button data-action="meal-view" data-value="compare" aria-pressed="${mealView === 'compare'}">对比</button>
    <button data-action="meal-view" data-value="heat" aria-pressed="${mealView === 'heat'}">热力</button>
  </div>`;
}

function mealHeatmap(rows, buckets) {
  const cells = buckets.map((b) => {
    const counts = [0, 0, 0];
    for (const r of rows) if (r.time >= b.start && r.time < b.end) counts[insightMealIndex(r.time)]++;
    return counts;
  });
  const max = Math.max(1, ...cells.flat());
  return `<section class="card insight-panel insight-meals">
    <div class="insight-panel-head"><h2>餐次热力</h2>${mealSelector()}</div>
    <div class="meal-matrix">
      <i></i>${buckets.map((b) => `<time datetime="${formatDate(b.start)}">${b.label}</time>`).join('')}
      ${insightMeals
        .map(
          (
            meal,
            m
          ) => `<span class="heat-meal" title="${meal.time}" style="--meal-color:${meal.color}">${insightMealIcon(meal.icon)}${meal.label}</span>
        ${buckets
          .map((b, d) => {
            const n = cells[d][m],
              date = formatDate(b.start);
            const start = new Date(b.start);
            start.setHours(meal.from, 0, 0, 0);
            const later = start.getTime() > Date.now();
            const title = date + ' ' + meal.label + ' · ' + (later ? '未到时段' : n + ' 次');
            return `<button class="heat-cell" style="--weight:${n ? Math.round(12 + (62 * n) / max) : 0}%" title="${title}" aria-label="${title}"
             data-action="meal-detail" data-value="${date}/${m}" ${later ? 'disabled' : ''}>${later ? '—' : n}</button>`;
          })
          .join('')}`
        )
        .join('')}
    </div>
  </section>`;
}

function insightMealComparison(rows) {
  const meals = insightMeals.map((meal) => ({
    ...meal,
    ...summarize(
      rows.filter(({ time }) => {
        const hour = new Date(time).getHours();
        return hour >= meal.from && hour < meal.until;
      })
    ),
  }));
  const max = Math.max(1, ...meals.map(({ total }) => total));
  return `<section class="card insight-panel insight-meals" aria-labelledby="insight-meal-title">
    <div class="insight-panel-head"><h2 id="insight-meal-title">餐次对比</h2>${mealSelector()}</div>
    <div class="insight-meal-rows">
    ${meals
      .map(({ label, time, color, counts, total, icon }) => {
        const breakdown = groupNames.map((name, index) => `${name} ${counts[index]} 次`).join('，');
        return `<div class="insight-meal" title="${label} ${time} · ${breakdown}" style="--meal-color:${color}">
        <span class="insight-meal-icon">${insightMealIcon(icon)}</span>
        <span class="insight-meal-label">${label}</span>
        <span class="insight-meal-rail" role="img" aria-label="${time}，${breakdown}">
          <span style="--meal-ratio:${percent(total, max)}%">
            ${insightStack(counts, total)}
          </span>
        </span>
        <strong>${total}<span> 次</span></strong>
      </div>`;
      })
      .join('')}
    </div>
  </section>`;
}

function insightsPage() {
  const rows = analyticsRows();
  const stat = summarize(rows);
  const buckets = insightBuckets(rows, analyticsRange);
  return `<section class="insights">
    <header class="insight-page-head">
      <h1>数据中心</h1>
      <div id="analytics-range" class="insight-range" role="group" aria-label="统计时段">
        ${[
          ['today', '今日'],
          ['week', '近 7 天'],
        ]
          .map(
            ([value, label]) =>
              `<button type="button" data-action="range" data-value="${value}" aria-pressed="${analyticsRange === value}">${label}</button>`
          )
          .join('')}
      </div>
    </header>
    ${insightMetrics(stat, buckets)}
    <div class="insight-primary-grid">
      ${insightTrend(buckets)}
      <section class="card insight-panel insight-distribution">
        <div class="insight-panel-head"><h2>${distributionScope === 'category' ? '分类占比' : '场景占比'}</h2>
          <div role="group" aria-label="占比维度" class="insight-dimension">
            ${[
              ['category', '类别'],
              ['scene', '场景'],
            ]
              .map(
                ([id, title]) =>
                  `<button type="button" data-action="distribution" data-value="${id}" aria-pressed="${distributionScope === id}">${title}</button>`
              )
              .join('')}
          </div>
        </div>
        ${distributionScope === 'category' ? donut(stat) : sceneDistribution(rows)}
      </section>
    </div>
    <div class="insight-secondary-grid">
      ${analyticsRange === 'week' && mealView === 'heat' ? mealHeatmap(rows, buckets) : insightMealComparison(rows)}
      ${ranking(stat)}
    </div>
  </section>`;
}

document.addEventListener('click', (event) => {
  const hit = event.target.closest('[data-insight-hit]');
  const wasActive = hit?.getAttribute('aria-pressed') === 'true';
  document.querySelector('[data-insight-hit][aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
  if (hit) {
    delete hit.dataset.insightDismissed;
    if (!wasActive) hit.setAttribute('aria-pressed', 'true');
    else hit.dataset.insightDismissed = '';
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const selected = document.querySelector('[data-insight-hit][aria-pressed="true"]');
  if (selected) {
    selected.dataset.insightDismissed = '';
    selected.setAttribute('aria-pressed', 'false');
  }
  const focused = document.activeElement;
  if (focused?.matches('[data-insight-hit]')) focused.dataset.insightDismissed = '';
});

for (const type of ['focusout', 'pointerout']) {
  document.addEventListener(type, (event) => {
    const hit = event.target.closest('[data-insight-hit]');
    if (hit && !hit.contains(event.relatedTarget)) delete hit.dataset.insightDismissed;
  });
}
