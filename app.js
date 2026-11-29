(() => {
  'use strict';

  const TZ = 'Europe/Kyiv';
  const WEEKDAYS = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const STATUS = {
    green: { label: 'Сприятливо', cls: 'g' },
    yellow: { label: 'З обережністю', cls: 'y' },
    red: { label: 'Неможливо', cls: 'r' },
    unknown: { label: 'Немає даних', cls: 'u' },
  };
  const CODE_TEXT = {
    0: 'ясно', 1: 'переважно ясно', 2: 'мінлива хмарність', 3: 'похмуро',
    45: 'туман', 48: 'паморозний туман',
    51: 'легка мряка', 53: 'мряка', 55: 'сильна мряка', 56: 'мряка, що замерзає', 57: 'сильна мряка, що замерзає',
    61: 'невеликий дощ', 63: 'дощ', 65: 'сильний дощ', 66: 'дощ, що замерзає', 67: 'сильний дощ, що замерзає',
    71: 'невеликий сніг', 73: 'сніг', 75: 'сильний сніг', 77: 'снігова крупа',
    80: 'злива', 81: 'сильна злива', 82: 'дуже сильна злива', 85: 'снігова злива', 86: 'сильна снігова злива',
    95: 'гроза', 96: 'гроза з градом', 99: 'сильна гроза з градом',
  };

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 1) => (v === null || v === undefined ? '—' : (Math.round(v * 10 ** d) / 10 ** d).toString().replace('.', ','));

  let A = null;            // data/assessment.json
  let F = null;            // data/forecast.json
  let NOW = '';            // поточна година за Києвом, 'YYYY-MM-DDTHH:00'
  let rawIdx = {};         // {locId: {t: година прогнозу}}
  const state = { aircraft: null, loc: null, tab: 'today', day: null, hour: null };

  /* ---------- час ---------- */
  const parseT = (t) => Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10), +t.slice(11, 13));
  const fmtT = (ms) => new Date(ms).toISOString().slice(0, 16);
  const addHours = (t, n) => fmtT(parseT(t) + n * 3600000);
  const addDays = (d, n) => addHours(d + 'T00:00', 24 * n).slice(0, 10);
  const shortDate = (d) => d.slice(8, 10) + '.' + d.slice(5, 7);
  const dayName = (d) => WEEKDAYS[new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay()];
  const todayDate = () => NOW.slice(0, 10);

  function nowKey(ms = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:00`;
  }

  function dayTitle(day) {
    const t = todayDate();
    const base = `${dayName(day)} ${shortDate(day)}`;
    if (day === t) return `Сьогодні, ${base}`;
    if (day === addDays(t, 1)) return `Завтра, ${base}`;
    return base;
  }

  /* ---------- дані ---------- */
  const res = () => A.results[state.loc][state.aircraft];
  const aircraftInfo = () => A.aircraft.find((a) => a.id === state.aircraft);

  function buildIndex() {
    rawIdx = {};
    for (const loc of F.locations) {
      rawIdx[loc.id] = Object.fromEntries(loc.hours.map((h) => [h.t, h]));
    }
  }

  const agg = (vals, fn) => {
    const v = vals.filter((x) => x !== null && x !== undefined);
    return v.length ? fn(...v) : null;
  };

  function metricsFor(locId, t) {
    if (locId === 'area') {
      const list = F.locations.map((l) => metricsFor(l.id, t)).filter(Boolean);
      if (!list.length) return null;
      const windMax = agg(list.map((m) => m.windMax), Math.max);
      const top = list.find((m) => m.windMax === windMax);
      return {
        windMax, windH: top ? top.windH : null,
        gust: agg(list.map((m) => m.gust), Math.max),
        cloud: agg(list.map((m) => m.cloud), Math.min),
        precip: agg(list.map((m) => m.precip), Math.max),
        snow: agg(list.map((m) => m.snow), Math.max),
        vis: agg(list.map((m) => m.vis), Math.min),
        icing: agg(list.map((m) => m.icing), Math.min),
        code: null,
      };
    }
    const h = rawIdx[locId] && rawIdx[locId][t];
    if (!h) return null;
    let windMax = null;
    let windH = null;
    for (const k of Object.keys(h.wind_ms)) {
      const v = h.wind_ms[k];
      if (v !== null && (windMax === null || v > windMax)) { windMax = v; windH = k; }
    }
    return {
      windMax, windH, gust: h.gust_ground_ms, cloud: h.cloud_base_m, precip: h.precip_mm,
      snow: h.snowfall_cm, vis: h.visibility_m, code: h.weather_code, icing: h.icing_from_m,
    };
  }

  /* ---------- вікна (рахуються в браузері, щоб відкидати години, що минули) ---------- */
  function computeWindows(hours) {
    const runs = [];
    let cur = [];
    let prev = null;
    for (const h of hours) {
      const ok = h.t >= NOW && (h.status === 'green' || h.status === 'yellow');
      const contiguous = prev === null || parseT(h.t) - parseT(prev) === 3600000;
      if (!contiguous && cur.length) { runs.push(cur); cur = []; }
      if (ok) cur.push(h);
      else if (cur.length) { runs.push(cur); cur = []; }
      prev = h.t;
    }
    if (cur.length) runs.push(cur);
    return runs.filter((r) => r.length >= A.window_min_hours).map((r) => ({
      start: r[0].t,
      end: addHours(r[r.length - 1].t, 1),
      hours: r.length,
      green: r.filter((x) => x.status === 'green').length,
      yellow: r.filter((x) => x.status === 'yellow').length,
      low: r.some((x) => x.low_confidence),
    }));
  }

  function windowRange(w, day) {
    const sd = w.start.slice(0, 10);
    let ed = w.end.slice(0, 10);
    let et = w.end.slice(11, 16);
    if (et === '00:00' && ed === addDays(sd, 1)) { et = '24:00'; ed = sd; }
    const st = w.start.slice(11, 16);
    const left = sd === day ? st : `${shortDate(sd)} ${st}`;
    const right = ed === sd || ed === day ? et : `${shortDate(ed)} ${et}`;
    return `${left}–${right}`;
  }

  function windowDetail(w) {
    const parts = [];
    if (w.green) parts.push(`${w.green} сприятливих`);
    if (w.yellow) parts.push(`${w.yellow} з обережністю`);
    return `${w.hours} год (${parts.join(', ')})`;
  }

  /* ---------- підготовка змісту ---------- */
  function topReason(h) {
    const reasons = h.reasons || [];
    const red = reasons.filter((r) => r.level === 'red');
    const list = red.length ? red : reasons;
    if (list.length) {
      const extra = reasons.length - 1;
      return esc(list[0].text) + (extra > 0 ? ` <b>+${extra}</b>` : '');
    }
    if (h.warnings && h.warnings.length) return esc(h.warnings[0]);
    if (h.missing && h.missing.length) return 'Немає даних: ' + esc(h.missing.join(', '));
    if (h.info && h.info.length) return esc(h.info[0]);
    return '';
  }

  function ceilingText(h) {
    if (h.status !== 'green' && h.status !== 'yellow') return '—';
    return h.ceiling_m === null || h.ceiling_m === undefined ? '—' : `${h.ceiling_m} м`;
  }

  function factCell(label, value, cls) {
    return `<div class="fact ${cls || ''}"><small>${esc(label)}</small>${value}</div>`;
  }

  function heightsTable(raw, lim, hr) {
    const stop = hr && hr.stop_m !== null && hr.stop_m !== undefined ? hr.stop_m : null;
    const work = hr ? hr.work_alt_m : null;
    const rows = F.heights_m_agl.map((ht) => {
      const k = String(ht);
      const w = raw.wind_ms[k];
      const d = raw.wind_dir[k];
      const t = raw.temp_c[k];
      const rh = raw.rh_pct[k];
      const wc = w === null ? '' : w > lim.wind_ms.max ? 'r' : w > lim.wind_ms.optimal ? 'y' : '';
      const tc = t === null ? '' : (t < lim.temp_c.min || t > lim.temp_c.max) ? 'r' : '';
      const rc = rh === null ? '' : rh > lim.humidity_pct.max ? 'r' : '';
      const arrow = d === null ? '' : `<span class="arr" style="transform:rotate(${(d + 180) % 360}deg)" aria-hidden="true">↑</span>`;
      const off = stop !== null && ht > stop;
      const mark = ht === work ? ' <small>(робоча)</small>' : '';
      return `<tr class="${off ? 'off' : ''}"><td>${ht} м${mark}</td><td class="num ${wc}">${num(w)}</td><td class="num">${d === null ? '—' : d + '°'} ${arrow}</td>`
        + `<td class="num ${tc}">${num(t)}</td><td class="num ${rc}">${rh === null ? '—' : rh}</td></tr>`;
    }).join('');
    return `<div class="tablewrap"><table><thead><tr><th>Висота</th><th class="num">Вітер м/с</th>`
      + `<th class="num">Азимут</th><th class="num">T, °C</th><th class="num">Вол., %</th></tr></thead>`
      + `<tbody>${rows}</tbody></table></div>`
      + (stop !== null ? `<p class="none">Сірі рядки вище ${stop} м не враховуються: підйом туди неможливий. `
        + `Робоча висота літака: ${work} м.</p>` : '');
  }

  function factsFor(m, lim) {
    if (!m) return '';
    const gustCls = m.gust !== null && m.gust > lim.gust_ground_ms.max ? 'r' : '';
    const cloudCls = m.cloud !== null && m.cloud < lim.cloud_base_m.min ? 'r' : '';
    const visCls = m.vis !== null && m.vis < 2000 ? 'r' : '';
    const cells = [
      factCell('Пориви на землі', `${num(m.gust)} м/с`, gustCls),
      factCell('Підошва хмар', m.cloud === null ? 'немає' : `${m.cloud} м`, cloudCls),
      factCell('Обмерзання з висоти', m.icing === null ? 'немає' : `${m.icing} м`),
      factCell('Опади', `${num(m.precip)} мм/год`),
    ];
    if (m.snow) cells.push(factCell('Сніг', `${num(m.snow)} см/год`));
    cells.push(factCell('Видимість', m.vis === null ? '—' : `${num(m.vis / 1000)} км`, visCls));
    if (m.code !== null && m.code !== undefined) cells.push(factCell('Погода', esc(CODE_TEXT[m.code] || `код ${m.code}`)));
    return `<div class="facts">${cells.join('')}</div>`;
  }

  function detailHtml(day, hours) {
    const h = hours.find((x) => x.t === state.hour);
    if (!h) return '';
    const st = STATUS[h.status];
    const lim = aircraftInfo().limits;
    const items = [];
    for (const r of h.reasons || []) items.push(`<li class="${r.level}">${esc(r.text)}</li>`);
    for (const x of h.info || []) items.push(`<li class="info">${esc(x)}</li>`);
    for (const w of h.warnings || []) items.push(`<li class="warn">${esc(w)}</li>`);
    if (h.missing && h.missing.length) items.push(`<li>Немає даних: ${esc(h.missing.join(', '))}</li>`);
    const reasons = items.length ? `<ul class="reasons">${items.join('')}</ul>` : '<p class="none">Обмежень немає.</p>';

    let body;
    if (state.loc === 'area') {
      const rows = F.locations.map((loc) => {
        const m = metricsFor(loc.id, h.t);
        const own = A.results[loc.id][state.aircraft].hours.find((x) => x.t === h.t);
        const s = own ? STATUS[own.status] : STATUS.unknown;
        if (!m) return '';
        return `<tr><td>${esc(loc.name)}</td><td><span class="chip ${s.cls}">${s.label}</span></td>`
          + `<td class="num">${num(m.windMax)} м/с (${m.windH} м)</td><td class="num">${num(m.gust)}</td>`
          + `<td class="num">${m.cloud === null ? 'немає' : m.cloud + ' м'}</td><td class="num">${num(m.precip)}</td></tr>`;
      }).join('');
      body = `<div class="tablewrap"><table><thead><tr><th>Точка</th><th>Статус</th><th class="num">Макс. вітер</th>`
        + `<th class="num">Пориви, м/с</th><th class="num">Підошва хмар</th><th class="num">Опади, мм</th></tr></thead>`
        + `<tbody>${rows}</tbody></table></div><p class="none">Оберіть точку, щоб побачити профіль по висотах.</p>`;
    } else {
      const raw = rawIdx[state.loc] && rawIdx[state.loc][h.t];
      body = raw ? factsFor(metricsFor(state.loc, h.t), lim) + heightsTable(raw, lim, h) : '<p class="none">Немає даних прогнозу.</p>';
    }
    return `<section class="card" id="detail"><div class="detail-head"><h3>${shortDate(day)}, ${h.t.slice(11, 16)}</h3>`
      + `<span class="chip ${st.cls}">${st.label}</span>${h.low_confidence ? '<span class="tag">менша достовірність</span>' : ''}</div>`
      + reasons + body + '</section>';
  }

  function ensureHour(day, hours) {
    if (state.hour && hours.some((h) => h.t === state.hour)) return;
    const pref = day === todayDate() ? NOW : `${day}T12:00`;
    const pick = hours.find((h) => h.t === pref) || hours.find((h) => h.t >= NOW) || hours[0];
    state.hour = pick ? pick.t : null;
  }

  /* ---------- екрани ---------- */
  function dayHtml(day) {
    const hours = res().hours.filter((h) => h.t.slice(0, 10) === day);
    const back = state.tab === 'day' ? '<button class="back" data-tab="week">← До тижня</button>' : '';
    if (!hours.length) return `${back}<p class="empty">Для ${shortDate(day)} немає даних прогнозу.</p>`;
    ensureHour(day, hours);

    const wins = computeWindows(res().hours).filter(
      (w) => w.start.slice(0, 10) <= day && addHours(w.end, -1).slice(0, 10) >= day);
    const winHtml = wins.length
      ? `<ul class="windows">${wins.map((w) => `<li class="${w.yellow ? 'has-yellow' : ''}"><b>${windowRange(w, day)}</b> · ${windowDetail(w)}`
        + `${w.low ? '<span class="tag">менша достовірність</span>' : ''}</li>`).join('')}</ul>`
      : `<p class="none">Вікон тривалістю від ${A.window_min_hours} годин ${day === todayDate() ? 'на залишок доби ' : ''}немає.</p>`;

    const cells = hours.map((h) => {
      const st = STATUS[h.status];
      const cls = `cell ${st.cls}${h.t < NOW ? ' past' : ''}${h.t === state.hour ? ' sel' : ''}`;
      return `<button class="${cls}" data-hour="${h.t}" title="${h.t.slice(11, 16)} — ${st.label}" `
        + `aria-label="${h.t.slice(11, 16)}, ${st.label}">${h.t.slice(11, 13)}</button>`;
    }).join('');

    const rows = hours.map((h) => {
      const st = STATUS[h.status];
      const m = metricsFor(state.loc, h.t);
      const cls = `${h.t === state.hour ? 'sel' : ''}${h.t < NOW ? ' past' : ''}`;
      return `<tr class="${cls}" data-hour="${h.t}"><td>${h.t.slice(11, 16)}</td>`
        + `<td><span class="chip ${st.cls}">${st.label}</span></td>`
        + `<td class="num">${m ? `${num(m.windMax)} (${m.windH} м)` : '—'}</td>`
        + `<td class="num">${m ? num(m.gust) : '—'}</td>`
        + `<td class="num">${m ? (m.cloud === null ? 'немає' : m.cloud + ' м') : '—'}</td>`
        + `<td class="num">${m ? num(m.precip) : '—'}</td>`
        + `<td class="num">${ceilingText(h)}</td>`
        + `<td class="why">${topReason(h)}</td></tr>`;
    }).join('');

    const lowTag = hours[0].low_confidence ? '<span class="tag">менша достовірність</span>' : '';
    return `${back}<section class="card"><h2>${dayTitle(day)}${lowTag}</h2>${winHtml}</section>`
      + `<section class="card"><h3>Години (оберіть, щоб побачити деталі)</h3><div class="strip">${cells}</div></section>`
      + detailHtml(day, hours)
      + `<section class="card"><h3>По годинах</h3><div class="tablewrap"><table class="hours"><thead><tr><th>Час</th><th>Статус</th>`
      + `<th class="num">Макс. вітер, м/с</th><th class="num">Пориви, м/с</th><th class="num">Підошва хмар</th>`
      + `<th class="num">Опади, мм</th><th class="num">Політ до</th><th>Причина / попередження</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  function weekHtml() {
    const all = res().hours;
    const days = [...new Set(all.map((h) => h.t.slice(0, 10)))].filter((d) => d >= todayDate());
    const wins = computeWindows(all);
    if (!days.length) return '<p class="empty">Немає даних прогнозу на найближчі дні.</p>';
    return days.map((day) => {
      const hours = all.filter((h) => h.t.slice(0, 10) === day);
      const mini = hours.map((h) => `<i class="${STATUS[h.status].cls}${h.t < NOW ? ' past' : ''}" title="${h.t.slice(11, 16)} — ${STATUS[h.status].label}"></i>`).join('');
      const dayWins = wins.filter((w) => w.start.slice(0, 10) === day);
      const low = hours[0].low_confidence ? '<span class="tag">менша достовірність</span>' : '';
      const txt = dayWins.length
        ? dayWins.map((w) => `<b>${windowRange(w, day)}</b> · ${w.hours} год`).join(' &nbsp;|&nbsp; ')
        : `немає вікон від ${A.window_min_hours} год`;
      return `<button class="weekrow" data-day="${day}"><span class="wd">${dayName(day)} ${shortDate(day)}`
        + `<small>${day === todayDate() ? 'сьогодні' : day === addDays(todayDate(), 1) ? 'завтра' : ''}</small></span>`
        + `<span class="mini">${mini}</span><span class="wtxt">${txt}${low}</span></button>`;
    }).join('');
  }

  function renderControls() {
    $('#aircraft').innerHTML = A.aircraft.map((a) =>
      `<button data-aircraft="${esc(a.id)}" aria-pressed="${a.id === state.aircraft}">${esc(a.name)}</button>`).join('');
    $('#locs').innerHTML = A.locations.map((l) =>
      `<button class="${l.id === 'area' ? 'area' : ''}" data-loc="${esc(l.id)}" aria-pressed="${l.id === state.loc}">${esc(l.name)}</button>`).join('');
    const tabs = [['today', 'Сьогодні'], ['tomorrow', 'Завтра'], ['week', 'Тиждень']];
    $('#tabs').innerHTML = tabs.map(([id, name]) =>
      `<button data-tab="${id}" aria-pressed="${state.tab === id}">${name}</button>`).join('');
  }

  function render() {
    renderControls();
    const y = window.scrollY;
    let html;
    if (state.tab === 'week') html = weekHtml();
    else if (state.tab === 'tomorrow') html = dayHtml(addDays(todayDate(), 1));
    else if (state.tab === 'day') html = dayHtml(state.day);
    else html = dayHtml(todayDate());
    $('#view').innerHTML = html;
    window.scrollTo(0, y);
    writeHash();
  }

  /* ---------- стан у посиланні ---------- */
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const a = p.get('a');
    const l = p.get('l');
    const t = p.get('t');
    if (a && A.aircraft.some((x) => x.id === a)) state.aircraft = a;
    if (l && A.locations.some((x) => x.id === l)) state.loc = l;
    if (['today', 'tomorrow', 'week'].includes(t)) state.tab = t;
  }

  function writeHash() {
    const p = new URLSearchParams({ a: state.aircraft, l: state.loc, t: state.tab === 'day' ? 'week' : state.tab });
    if (location.hash === '#calc') return; // відкритий калькулятор
    try { history.replaceState(null, '', '#' + p.toString()); } catch (e) { /* ігноруємо */ }
  }

  /* ---------- події ---------- */
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-aircraft],[data-loc],[data-tab],[data-day],[data-hour]');
    if (!el || !A) return;
    if (el.dataset.aircraft) state.aircraft = el.dataset.aircraft;
    else if (el.dataset.loc) state.loc = el.dataset.loc;
    else if (el.dataset.tab) { state.tab = el.dataset.tab; state.hour = null; }
    else if (el.dataset.day) { state.tab = 'day'; state.day = el.dataset.day; state.hour = null; }
    else if (el.dataset.hour) state.hour = el.dataset.hour;
    render();
  });

  /* ---------- калькулятор часу польоту ---------- */
  const SPEED_MIN = 16;
  const SPEED_MAX = 30;
  const SPEED_DEFAULT = 18;
  const ALT_MIN = 100;
  const ALT_MAX = 3000;
  const SPEED_KEY = 'flyon.calc.speed';
  const COMPASS = ['північ', 'північ-північний схід', 'північний схід', 'схід-північний схід', 'схід',
    'схід-південний схід', 'південний схід', 'південь-південний схід', 'південь', 'південь-південний захід',
    'південний захід', 'захід-південний захід', 'захід', 'захід-північний захід', 'північний захід',
    'північ-північний захід'];
  const calc = { loc: null, offset: 0, round: false, manual: false, ready: false, pushed: false };

  const norm = (deg) => ((deg % 360) + 360) % 360;
  const compass = (deg) => COMPASS[Math.round(norm(deg) / 22.5) % 16];
  const deg3 = (deg) => String(Math.round(norm(deg)) % 360).padStart(3, '0') + '°';

  function readNumber(id) {
    const s = $(id).value.trim().replace(',', '.');
    return /^\d+(\.\d*)?$|^\.\d+$/.test(s) ? Number(s) : null;
  }

  /* Вітер на довільній висоті: швидкість лінійно, напрямок через складові вектора
     (так само, як у scripts/fetch_forecast.py). */
  function windAt(hour, heights, alt) {
    let lo = null;
    let hi = null;
    for (const h of heights) {
      if (h <= alt) lo = h;
      if (h >= alt && hi === null) hi = h;
    }
    if (lo === null || hi === null) return null;
    const point = (h) => {
      const s = hour.wind_ms[String(h)];
      const d = hour.wind_dir[String(h)];
      return s === null || s === undefined || ((d === null || d === undefined) && s !== 0) ? null : { s, d };
    };
    const a = point(lo);
    const b = point(hi);
    if (!a || !b) return null;
    if (lo === hi) return { speed: a.s, dir: a.d, lo, hi, turn: 0 };
    const k = (alt - lo) / (hi - lo);
    const uv = (p) => {
      const r = ((p.d || 0) * Math.PI) / 180;
      return [-p.s * Math.sin(r), -p.s * Math.cos(r)];
    };
    const [ua, va] = uv(a);
    const [ub, vb] = uv(b);
    const u = ua + (ub - ua) * k;
    const v = va + (vb - va) * k;
    const speed = a.s + (b.s - a.s) * k;
    const dir = Math.hypot(u, v) < 1e-9 ? null : norm((Math.atan2(-u, -v) * 180) / Math.PI);
    const turn = a.s && b.s ? Math.abs(norm(a.d - b.d + 180) - 180) : 0;
    return { speed, dir, lo, hi, turn };
  }

  /* Навігаційний трикутник швидкостей. windFrom — звідки дме вітер.
     wca > 0: ніс треба довернути праворуч від лінії шляху. */
  function solveLeg(airspeed, course, windSpeed, windFrom, distKm) {
    const rel = ((windFrom - course) * Math.PI) / 180;
    const cross = windSpeed * Math.sin(rel);
    const head = windSpeed * Math.cos(rel);
    if (Math.abs(cross) > airspeed) return { ok: false, why: 'боковий вітер сильніший за швидкість літака, лінію шляху не втримати' };
    const gs = Math.sqrt(airspeed * airspeed - cross * cross) - head;
    if (gs <= 0.05) return { ok: false, why: 'проти такого вітру літак не рухається вперед' };
    const wca = (Math.asin(cross / airspeed) * 180) / Math.PI;
    return { ok: true, gs, wca, heading: norm(course + wca), minutes: (distKm * 1000) / gs / 60 };
  }

  function duration(totalMin) {
    if (totalMin < 1) return 'менше 1 хв';
    const m = Math.round(totalMin);
    return m < 60 ? `${m} хв` : `${Math.floor(m / 60)} год ${String(m % 60).padStart(2, '0')} хв`;
  }

  function wcaText(wca) {
    const a = Math.round(Math.abs(wca));
    return a === 0 ? 'не потрібна' : `${a}° ${wca > 0 ? 'праворуч' : 'ліворуч'}`;
  }

  /* Година прогнозу «зараз + N год» (через реальний час, щоб коректно переходити на літній/зимовий час). */
  const calcHourKey = () => nowKey(Date.now() + calc.offset * 3600000);

  function calcTimeOptions() {
    $('#c-time').innerHTML = [0, 1, 2, 3, 4].map((n) => {
      const t = nowKey(Date.now() + n * 3600000);
      const when = (t.slice(0, 10) === todayDate() ? '' : `${shortDate(t)} `) + t.slice(11, 16);
      return `<option value="${n}">${n ? `+${n} год` : 'Зараз'} — прогноз на ${when}</option>`;
    }).join('');
    $('#c-time').value = String(calc.offset);
  }

  function fillWind() {
    if (calc.manual) return;
    const alt = readNumber('#c-alt');
    const hour = rawIdx[calc.loc] && rawIdx[calc.loc][calcHourKey()];
    let w = null;
    let note = '';
    if (alt === null || alt < ALT_MIN || alt > ALT_MAX) {
      note = `Вкажіть висоту від ${ALT_MIN} до ${ALT_MAX} м.`;
    } else if (!hour) {
      note = 'На цю годину прогнозу немає. Можна ввести вітер вручну.';
    } else {
      w = windAt(hour, F.heights_m_agl, alt);
      if (!w) {
        note = 'Для цієї висоти в прогнозі немає даних. Можна ввести вітер вручну.';
      } else if (w.lo === w.hi) {
        note = `З прогнозу, рівень ${w.lo} м.`;
      } else {
        note = `З прогнозу, наближено між рівнями ${w.lo} і ${w.hi} м.`
          + (w.turn > 90 ? ' Увага: між цими рівнями напрямок вітру різко змінюється, тому наближення ненадійне.' : '');
      }
    }
    $('#c-wspd').value = w ? num(w.speed) : '';
    $('#c-wdir').value = w && w.dir !== null ? String(Math.round(w.dir) % 360) : '';
    $('#c-wind-note').textContent = note;
  }

  function legHtml(title, course, leg) {
    if (!leg.ok) {
      return `<div class="leg bad"><div class="leg-head"><b>${title} · курс ${deg3(course)}</b><strong>Недосяжно</strong></div><p>${esc(leg.why)}.</p></div>`;
    }
    const slow = leg.gs < 5 ? '<p class="slow">Дуже мала шляхова швидкість: невелика зміна вітру сильно змінить час.</p>' : '';
    return `<div class="leg"><div class="leg-head"><b>${title} · курс ${deg3(course)}</b><strong>${duration(leg.minutes)}</strong></div>`
      + `<div class="facts">${factCell('Шляхова швидкість', `${num(leg.gs)} м/с (${Math.round(leg.gs * 3.6)} км/год)`)}`
      + `${factCell('Поправка на вітер', wcaText(leg.wca))}${factCell('Курс носа', deg3(leg.heading))}</div>${slow}</div>`;
  }

  function calcResult() {
    const alt = readNumber('#c-alt');
    const dist = readNumber('#c-dist');
    const course = readNumber('#c-course');
    const speed = Number($('#c-speed').value);
    const ws = readNumber('#c-wspd');
    let wd = readNumber('#c-wdir');
    const courseOk = course !== null && course <= 360;
    $('#c-course-hint').textContent = courseOk ? `на ${compass(course)}; назад ${deg3(course + 180)}` : '';
    $('#c-wdir-hint').textContent = wd !== null && wd <= 360 && ws !== 0 ? `${compass(wd)} (звідки)` : '';
    $('#c-manual').hidden = !calc.manual;
    $('#c-reset').hidden = !calc.manual;

    const need = [];
    if (alt === null || alt < ALT_MIN || alt > ALT_MAX) need.push(`висоту ${ALT_MIN}–${ALT_MAX} м`);
    if (dist === null || dist <= 0 || dist > 10000) need.push('відстань у км (більше 0)');
    if (!courseOk) need.push('курс 0–360°');
    if (ws === null || ws > 150) need.push('швидкість вітру');
    if (ws === 0 && wd === null) wd = 0;
    if (wd === null || wd > 360) need.push('напрямок вітру 0–360°');
    if (need.length) {
      $('#c-result').innerHTML = `<section class="card"><p class="none">Щоб побачити час, вкажіть: ${need.join(', ')}.</p></section>`;
      return;
    }

    const out = solveLeg(speed, course, ws, wd, dist);
    let html = legHtml('Туди', course, out);
    if (calc.round) {
      const back = solveLeg(speed, norm(course + 180), ws, wd, dist);
      html += legHtml('Назад', course + 180, back);
      const ok = out.ok && back.ok;
      // Сума округлених хвилин, щоб збігалася з показаними відрізками.
      const total = ok ? duration(Math.round(out.minutes) + Math.round(back.minutes)) : 'Недосяжно';
      html += `<div class="total${ok ? '' : ' bad'}"><span>Разом туди-назад · ${num(dist * 2)} км</span><strong>${total}</strong></div>`;
    }
    const manual = calc.manual ? ' · вітер введено вручну' : '';
    $('#c-result').innerHTML = `<section class="card"><h3>Результат</h3><p class="none">${num(dist)} км в один бік · ${alt} м · літак ${speed} м/с${manual}</p>${html}</section>`;
  }

  function calcRefresh() {
    fillWind();
    calcResult();
  }

  /* Зміна точки, часу чи висоти повертає вітер з прогнозу, щоб старі ручні дані не перейшли непомітно. */
  function calcNewForecast() {
    calc.manual = false;
    calcRefresh();
  }

  function setupCalc() {
    const points = A.locations.filter((l) => l.id !== 'area');
    $('#c-loc').innerHTML = points.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
    calc.loc = points.some((l) => l.id === A.default_location) ? A.default_location : points[0].id;

    const speeds = [];
    for (let v = SPEED_MIN; v <= SPEED_MAX; v += 1) speeds.push(v);
    $('#c-speed').innerHTML = speeds.map((v) => `<option value="${v}">${v} м/с</option>`).join('');
    let saved = null;
    try { saved = Number(localStorage.getItem(SPEED_KEY)); } catch (e) { /* ігноруємо */ }
    $('#c-speed').value = String(speeds.includes(saved) ? saved : SPEED_DEFAULT);

    $('#c-loc').addEventListener('change', () => { calc.loc = $('#c-loc').value; calcNewForecast(); });
    $('#c-time').addEventListener('change', () => { calc.offset = Number($('#c-time').value); calcNewForecast(); });
    $('#c-alt').addEventListener('input', calcNewForecast);
    $('#c-speed').addEventListener('change', () => {
      try { localStorage.setItem(SPEED_KEY, $('#c-speed').value); } catch (e) { /* ігноруємо */ }
      calcResult();
    });
    $('#c-dist').addEventListener('input', calcResult);
    $('#c-course').addEventListener('input', calcResult);
    for (const id of ['#c-wspd', '#c-wdir']) {
      $(id).addEventListener('input', () => {
        calc.manual = true;
        $('#c-wind-note').textContent = 'Вітер змінено вручну. Зміна точки, часу чи висоти поверне прогноз.';
        calcResult();
      });
    }
    $('#c-reset').addEventListener('click', calcNewForecast);
    $('#c-round').addEventListener('click', () => {
      calc.round = !calc.round;
      $('#c-round').setAttribute('aria-pressed', String(calc.round));
      calcResult();
    });
    $('#calc-open').addEventListener('click', () => {
      // Точка, вибрана на головному екрані, переноситься в калькулятор.
      if (state.loc !== 'area' && state.loc !== calc.loc) { calc.loc = state.loc; calc.manual = false; }
      try { history.pushState(null, '', '#calc'); calc.pushed = true; } catch (e) { /* ігноруємо */ }
      showScreen(true);
    });
    $('#calc-back').addEventListener('click', () => {
      if (calc.pushed) { calc.pushed = false; history.back(); return; }
      showScreen(false);
      writeHash();
    });
    window.addEventListener('popstate', () => {
      const open = location.hash === '#calc';
      if (!open) calc.pushed = false;
      showScreen(open);
    });
    calc.ready = true;
    $('#calc-open').disabled = false;
  }

  function showScreen(isCalc) {
    $('#main-screen').hidden = isCalc;
    $('#calc-screen').hidden = !isCalc;
    if (isCalc) {
      $('#c-loc').value = calc.loc;
      calcTimeOptions();
      calcRefresh();
    }
    window.scrollTo(0, 0);
  }

  /* ---------- запуск ---------- */
  function showUpdated() {
    const gen = Date.parse(A.forecast_generated_at);
    const when = new Date(gen).toLocaleString('uk-UA', {
      timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    $('#updated').textContent = `Прогноз оновлено: ${when} (Київ)`;
    $('#calc-updated').textContent = `Прогноз оновлено: ${when} (Київ)`;
    const ageH = (Date.now() - gen) / 3600000;
    const stale = $('#stale');
    if (ageH > 12) {
      stale.hidden = false;
      stale.textContent = `Дані оновлювалися ${Math.floor(ageH)} год тому і можуть бути застарілими. Перевірте, чи працює автоматичне оновлення.`;
    } else {
      stale.hidden = true;
    }
    $('#calc-stale').hidden = stale.hidden;
    $('#calc-stale').textContent = stale.textContent;
  }

  function init() {
    NOW = nowKey();
    buildIndex();
    state.aircraft = A.aircraft[0].id;
    state.loc = A.default_location && A.locations.some((l) => l.id === A.default_location) ? A.default_location : A.locations[0].id;
    readHash();
    showUpdated();
    const openCalc = location.hash === '#calc';
    setupCalc();
    render();
    if (openCalc) showScreen(true);
    const tick = () => {
      const n = nowKey();
      if (n === NOW) return;
      NOW = n;
      showUpdated();
      render();
      if (!$('#calc-screen').hidden) { calcTimeOptions(); calcRefresh(); }
    };
    setInterval(tick, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }

  async function load() {
    try {
      const [a, f] = await Promise.all(['data/assessment.json', 'data/forecast.json'].map((u) =>
        fetch(u, { cache: 'no-cache' }).then((r) => {
          if (!r.ok) throw new Error(`${u}: ${r.status}`);
          return r.json();
        })));
      A = a;
      F = f;
      init();
    } catch (err) {
      $('#view').innerHTML = '<div class="card error"><h3>Дані ще не завантажені</h3>'
        + '<p>Файли прогнозу не знайдені або не відкриваються. Якщо сайт щойно створений, запустіть '
        + 'автоматичне оновлення (вкладка Actions у репозиторії) і оновіть сторінку. '
        + 'Якщо ви відкрили index.html прямо з диска, відкрийте його через GitHub Pages '
        + 'або локальний сервер.</p><p class="none">' + esc(String(err.message || err)) + '</p></div>';
    }
  }

  load();
})();
