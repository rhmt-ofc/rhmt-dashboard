(() => {
  const $ = id => document.getElementById(id);
  const S = { poll: 2000, paused: false, mode: 'dual', data: null, tel: [], hover: -1, filter: '', sort: { k: 'cpu', d: -1 }, rtt: 0, timer: null, logProc: 'rhmt-dashboard' };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const up = s => { if (s == null) return '--'; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}hr ${h}j` : `${h}j ${m}m`; };
  const toDate = b => { const r = b?.resetIso || b?.reset; if (!r) return null; const d = new Date(r.includes('T') ? r : r.replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; };
  const left = d => { if (!d) return null; const ms = d - Date.now(); if (ms <= 0) return 'siap'; const h = Math.floor(ms / 3.6e6), m = Math.floor(ms % 3.6e6 / 6e4); return h >= 24 ? `${Math.floor(h / 24)}hr ${h % 24}j` : `${h}j ${m}m`; };
  const lvl = (pct, inverse) => { // inverse: high usage = bad
    if (pct == null) return '';
    if (inverse) return pct >= 85 ? 'bad' : pct >= 65 ? 'warn' : 'ok';
    return pct <= 10 ? 'bad' : pct < 40 ? 'warn' : 'ok';
  };
  const setFill = (id, pct, cls) => { const el = $(id); el.style.transform = `scaleX(${Math.max(0, Math.min(100, pct || 0)) / 100})`; el.className = 'fill ' + (cls || ''); };
  const BUCKETS = [['gemini5h', 'G5j'], ['geminiWeekly', 'GWk'], ['claude5h', 'C5j'], ['claudeWeekly', 'CWk']];
  const GEM_KEYS = ['gemini5h', 'geminiWeekly'];
  const CLA_KEYS = ['claude5h', 'claudeWeekly'];
  const pctOf = b => b ? (b.disabled ? 0 : (b.pctNum ?? parseInt(b.pct, 10))) : null;
  const isClaudeModel = m => /claude|opus|sonnet|gpt/i.test(m || '');
  const famMin = (a, keys) => {
    const vs = keys.map(k => pctOf(a?.details?.[k])).filter(v => v != null);
    return vs.length ? Math.min(...vs) : null;
  };
  const planMeta = a => {
    const label = a?.plan?.label || '';
    const low = `${a?.plan?.id || ''} ${a?.plan?.name || ''} ${label}`.toLowerCase();
    const cls = low.includes('ultra') ? 'ultra' : low.includes('pro') ? 'pro' : label ? 'free' : '';
    return { label: label || '--', cls };
  };

  function toast(msg, ok = true) {
    const t = $('toast'); t.className = 'toast show ' + (ok ? 'ok' : 'bad');
    t.querySelector('use').setAttribute('href', ok ? '#i-check' : '#i-alert');
    t.querySelector('span').textContent = msg;
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ---------- Verdict ---------- */
  function verdict(d) {
    const v1 = d.vps1 || {}, v2 = d.vps2 || {}, last = d.telemetry?.at(-1) || {};
    const issues = [], warns = [];
    if (!v1.reachable) issues.push('VPS-1 tidak merespons SSH');
    (d.pm2 || []).filter(p => p.status !== 'online').forEach(p => issues.push(`PM2 ${p.name} ${p.status}`));
    if (last.cpu >= 85) warns.push(`CPU VPS-2 ${last.cpu}%`);
    if (v2.ram?.pct >= 85) warns.push(`RAM VPS-2 ${v2.ram.pct}%`);
    if (v1.ram?.pct >= 85) warns.push(`RAM VPS-1 ${v1.ram.pct}%`);
    if (v2.disk?.pct >= 85) warns.push(`Disk ${v2.disk.pct}%`);
    const act = (d.accounts || []).find(a => a.isActive);
    const claudeAct = isClaudeModel(d.activeModel);
    const actKeys = claudeAct ? CLA_KEYS : GEM_KEYS;
    const otherKeys = claudeAct ? GEM_KEYS : CLA_KEYS;
    const actName = claudeAct ? 'Claude' : 'Gemini';
    const otherName = claudeAct ? 'Gemini' : 'Claude';
    if (act) {
      BUCKETS.filter(([k]) => actKeys.includes(k)).forEach(([k, l]) => {
        const p = pctOf(act.details?.[k]);
        if (p != null && p <= 15) warns.push(`${act.alias} ${l} sisa ${p}%`);
      });
    }
    const otherMin = act ? famMin(act, otherKeys) : null;
    const otherNote = otherMin === 0 ? ` · ${otherName} 0%` : '';
    const state = issues.length ? 'bad' : warns.length ? 'warn' : 'ok';
    $('verdict').dataset.state = state;
    $('verdictIcon').querySelector('use').setAttribute('href', state === 'ok' ? '#i-check' : '#i-alert');
    $('verdictTitle').textContent = state === 'ok' ? 'Kluster sehat' : state === 'warn' ? 'Perlu perhatian' : 'Ada gangguan';
    $('verdictText').textContent = state === 'ok'
      ? `2 node online, ${(d.pm2 || []).length} proses PM2 berjalan, kuota ${actName} akun aktif aman${otherNote}.`
      : [...issues, ...warns].slice(0, 3).join(' · ');
    $('fModel').textContent = d.activeModel || '--';
    const actPlan = act?.plan?.label ? ` · ${act.plan.label}` : '';
    $('fAcct').textContent = act ? `${act.alias} · ${act.email.split('@')[0]}${actPlan}` : (d.activeAccount || '--');
    $('fUptime').textContent = up(v2.uptime);
    $('fRtt').textContent = `${S.rtt} ms`;
  }

  /* ---------- Nodes ---------- */
  function nodes(d) {
    const v1 = d.vps1 || {}, v2 = d.vps2 || {}, last = d.telemetry?.at(-1) || {};
    $('n1Sub').textContent = `${v1.hostname || 'rdev'} · ${v1.ip || '--'}`;
    const t1 = $('n1Tag'); t1.className = 'tag ' + (v1.reachable ? 'ok' : 'bad'); t1.textContent = v1.reachable ? 'online' : 'offline';
    const r1 = v1.ram || {};
    $('n1RamV').innerHTML = `<b>${r1.used ?? '--'}</b><span> / ${r1.total ?? '--'} MB</span>`;
    setFill('n1Ram', r1.pct, lvl(r1.pct, true));
    const l1 = v1.loadavg?.[0] ?? 0, lp1 = Math.round(l1 / (v1.cores || 1) * 100);
    $('n1LoadV').innerHTML = `<b>${l1}</b><span> · ${v1.cores || '--'} vCPU</span>`;
    setFill('n1Load', lp1, lvl(lp1, true));
    $('n1Foot').innerHTML = `<span>uptime <b>${up(v1.uptime)}</b></span><span>port <b>${v1.port ?? '--'}</b></span><span>cek <b>${v1.updatedAt ? new Date(v1.updatedAt).toLocaleTimeString('id-ID', { hour12: false }) : '--'}</b></span>`;

    $('n2Sub').textContent = `${v2.hostname || '--'} · ${v2.ip || '--'}`;
    const t2 = $('n2Tag'); t2.className = 'tag ok'; t2.textContent = 'online';
    $('n2CpuV').innerHTML = `<b>${last.cpu ?? 0}%</b><span> · load ${v2.loadavg?.[0] ?? '--'}</span>`;
    setFill('n2Cpu', last.cpu, lvl(last.cpu, true));
    const r2 = v2.ram || {};
    $('n2RamV').innerHTML = `<b>${(r2.used / 1024).toFixed(1)}</b><span> / ${(r2.total / 1024).toFixed(1)} GB</span>`;
    setFill('n2Ram', r2.pct, lvl(r2.pct, true));
    const dk = v2.disk || {};
    $('n2DiskV').innerHTML = `<b>${dk.used}</b><span> / ${dk.total} GB</span>`;
    setFill('n2Disk', dk.pct, lvl(dk.pct, true));
    $('n2Foot').innerHTML = `<span>uptime <b>${up(v2.uptime)}</b></span><span>${v2.cores} vCPU</span><span>net <b>${last.netKb ?? 0} KB/s</b></span>`;
  }

  /* ---------- Rotation pick ---------- */
  function pick(d) {
    const accs = (d.accounts || []).filter(a => a.details);
    if (!accs.length) { $('pickName').textContent = 'Menunggu data'; return; }
    const claudeAct = isClaudeModel(d.activeModel);
    const famKeys = claudeAct ? CLA_KEYS : GEM_KEYS;
    const famLabel = claudeAct ? 'Claude' : 'Gemini';
    const score = a => famMin(a, famKeys) ?? 100;
    const totalScore = a => Math.min(...BUCKETS.map(([k]) => pctOf(a.details[k]) ?? 100));
    const best = accs.slice().sort((a, b) => (score(b) - score(a)) || (totalScore(b) - totalScore(a)) || (a.isActive ? -1 : 1))[0];
    const act = accs.find(a => a.isActive);
    $('pickName').innerHTML = `${esc(best.alias)}${best.plan?.label ? ` <span class="plan-pill ${planMeta(best).cls}">${esc(best.plan.label)}</span>` : ''}`;
    $('pickMail').textContent = best.email;
    $('pickTag').textContent = `${famLabel} min ${score(best)}%`;
    $('pickWhy').textContent = best.isActive
      ? `Kuota ${famLabel} di akun aktif sudah paling lega. Belum perlu rotasi.`
      : act ? `${famLabel} lebih lega dari ${act.alias} (min ${score(act)}%). Layak dipakai saat kuota aktif menipis.` : 'Kandidat terbaik di pool saat ini.';
    $('pickGrid').innerHTML = BUCKETS.map(([k, l]) => {
      const p = pctOf(best.details[k]);
      return `<div class="mini"><dt>${l}</dt><dd style="color:var(--${lvl(p) === 'ok' ? 'ink' : lvl(p) === 'warn' ? 'warn' : 'bad'})">${p ?? '--'}%</dd></div>`;
    }).join('');
  }

  /* ---------- Reset timeline ---------- */
  function timeline(d) {
    const ev = [];
    (d.accounts || []).forEach(a => BUCKETS.forEach(([k, l]) => {
      const b = a.details?.[k], p = pctOf(b), dt = toDate(b);
      if (dt && p != null && p < 100) ev.push({ dt, a: a.alias, l, p });
    }));
    ev.sort((x, y) => x.dt - y.dt);
    $('timeline').innerHTML = ev.slice(0, 6).map(e => `<li><span class="t-when">${left(e.dt)}</span><span class="t-what">${esc(e.a)} · ${e.l}<small>${e.dt.toLocaleString('id-ID', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB</small></span><span class="tag plain ${lvl(e.p)}">${e.p}%</span></li>`).join('')
      || '<li class="empty" style="display:block">Semua kuota penuh. Tidak ada reset yang ditunggu.</li>';
  }

  /* ---------- Matrix ---------- */
  function matrix(d) {
    const all = d.accounts || [];
    const list = S.filter ? all.filter(a => (a.alias + a.email + (a.plan?.label || '') + (a.plan?.name || '')).toLowerCase().includes(S.filter)) : all;
    $('quotaCount').textContent = `${all.length} akun`;
    const ago = d.quotaUpdatedAt ? Math.round((Date.now() - new Date(d.quotaUpdatedAt)) / 1000) : null;
    $('quotaSub').textContent = d.quotaRefreshing ? 'Menyinkronkan via agy…' : ago == null ? 'Belum tersinkron' : `Disinkronkan ${ago < 60 ? ago + ' dtk' : Math.floor(ago / 60) + ' mnt'} lalu`;
    const BUCKET_LABELS = { gemini5h: 'Gemini 5 jam', geminiWeekly: 'Gemini mingguan', claude5h: 'Claude 5 jam', claudeWeekly: 'Claude mingguan' };
    $('matrix').innerHTML = list.map(a => {
      const cells = BUCKETS.map(([k]) => {
        const b = a.details?.[k], p = pctOf(b), c = lvl(p);
        const sub = b?.disabled ? 'nonaktif' : b?.note || (left(toDate(b)) ? 'reset ' + left(toDate(b)) : '');
        return `<td data-label="${BUCKET_LABELS[k]}"><div class="cell"><div class="cell-top">${p ?? '--'}%<span>${esc(sub)}</span></div><div class="track"><div class="fill ${c}" style="transform:scaleX(${(p || 0) / 100})"></div></div></div></td>`;
      }).join('');
      const gMin = famMin(a, GEM_KEYS);
      const cMin = famMin(a, CLA_KEYS);
      const gLvl = lvl(gMin), cLvl = lvl(cMin);
      let st = 'plain', stTxt = 'tanpa data';
      if (a.loading) {
        stTxt = 'sync';
      } else if (gMin != null || cMin != null) {
        const gDead = gMin != null && gLvl === 'bad';
        const cDead = cMin != null && cLvl === 'bad';
        if ((gMin == null || gDead) && (cMin == null || cDead)) {
          st = 'bad'; stTxt = 'habis';
        } else if (gLvl === 'ok' && cLvl === 'ok') {
          st = 'ok'; stTxt = 'siap';
        } else if (cDead && gMin != null) {
          st = 'warn'; stTxt = gLvl === 'ok' ? 'gemini siap' : 'gemini menipis';
        } else if (gDead && cMin != null) {
          st = 'warn'; stTxt = cLvl === 'ok' ? 'claude siap' : 'claude menipis';
        } else {
          st = 'warn'; stTxt = 'menipis';
        }
      }
      const pm = planMeta(a);
      const planBadge = a.plan?.label ? `<span class="plan-pill ${pm.cls}" title="${esc(a.plan.name || a.plan.label)}">${esc(pm.label)}</span>` : '';
      return `<tr class="${a.isActive ? 'is-active' : ''}"><td><div class="acct-n">${esc(a.alias)}${planBadge}</div><div class="acct-m">${esc(a.email)}</div></td>${cells}<td><span class="tag ${st}">${stTxt}</span></td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">Tidak ada akun cocok dengan filter.</td></tr>';
  }

  /* ---------- Processes ---------- */
  function procs(d) {
    const pm2 = d.pm2 || [];
    let rows = [
      ...pm2.map(p => ({ n: p.name, s: `pm2 #${p.id} · restart ${p.restarts}`, st: p.status, cls: p.status === 'online' ? 'ok' : 'bad', cpu: +p.cpu || 0, mv: p.memMb, m: `${p.memMb} MB`, u: up(p.uptimeSec) })),
      ...(d.processes || []).map(p => ({ n: p.cmd, s: `pid ${p.pid}`, st: 'proses', cls: 'cool', cpu: +p.cpu || 0, mv: (+p.mem || 0) * 80, m: `${p.mem}%`, u: '--' }))
    ].filter(r => !S.filter || (r.n + r.s).toLowerCase().includes(S.filter));
    rows.sort((a, b) => S.sort.k === 'name' ? a.n.localeCompare(b.n) * -S.sort.d : (S.sort.k === 'mem' ? a.mv - b.mv : a.cpu - b.cpu) * S.sort.d);
    const off = pm2.filter(p => p.status !== 'online').length;
    const t = $('pm2Tag'); t.className = 'tag ' + (off ? 'bad' : 'ok'); t.textContent = off ? `${off} PM2 down` : `${pm2.length} PM2 online`;
    $('procBody').innerHTML = rows.slice(0, 9).map(r => `<tr><td><div class="proc-n">${esc(r.n)}</div><div class="proc-s">${esc(r.s)}</div></td><td><span class="tag ${r.cls}">${esc(r.st)}</span></td><td class="r"><span class="bar-inline">${r.cpu}%<span class="track"><span class="fill ${lvl(r.cpu, true)}" style="display:block;transform:scaleX(${Math.min(100, r.cpu) / 100})"></span></span></span></td><td class="r num">${esc(r.m)}</td><td class="r num col-m">${r.u}</td></tr>`).join('')
      || '<tr><td colspan="5" class="empty">Tidak ada proses cocok dengan filter.</td></tr>';
    const sel = $('logProc');
    const names = pm2.map(p => p.name).join('|');
    if (sel.dataset.names !== names && pm2.length) {
      sel.dataset.names = names;
      sel.innerHTML = pm2.map(p => `<option ${p.name === S.logProc ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    }
  }

  /* ---------- Chart ---------- */
  function chart() {
    const pts = S.tel, cv = $('chart'), empty = $('chartEmpty'), r = cv.parentElement.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    cv.width = r.width * dpr; cv.height = r.height * dpr;
    const x = cv.getContext('2d'); x.scale(dpr, dpr);
    const w = r.width, h = r.height, L = 40, R = 12, T = 14, B = 24, cw = w - L - R, ch = h - T - B;
    empty.hidden = pts.length >= 2;
    if (pts.length < 2) return;
    const net = S.mode === 'net';
    const a1 = pts.map(p => +(net ? p.netKb : p.cpu) || 0), a2 = pts.map(p => +p.ram || 0);
    const max = net ? Math.max(20, Math.ceil(Math.max(...a1) * 1.2 / 10) * 10) : 100;
    x.font = '11px "JetBrains Mono", monospace'; x.textAlign = 'right'; x.textBaseline = 'middle';
    [0, .25, .5, .75, 1].forEach(f => {
      const y = T + ch - f * ch;
      x.strokeStyle = css('--border'); x.lineWidth = 1; x.beginPath(); x.moveTo(L, y); x.lineTo(L + cw, y); x.stroke();
      x.fillStyle = css('--ink-muted'); x.fillText(Math.round(max * f) + (net ? 'K' : '%'), L - 6, y);
    });
    x.textAlign = 'center'; x.textBaseline = 'top';
    [0, .5, 1].forEach(f => { const i = Math.round(f * (pts.length - 1)); x.fillText((pts[i].time || '').slice(0, 5), Math.min(Math.max(L + cw * f, L + 18), L + cw - 18), T + ch + 7); });
    const P = arr => arr.map((v, i) => [L + i / (arr.length - 1) * cw, T + ch - Math.min(v, max) / max * ch]);
    const line = (p, col, fill) => {
      x.beginPath(); p.forEach(([px, py], i) => i ? x.lineTo(px, py) : x.moveTo(px, py));
      x.strokeStyle = col; x.lineWidth = 2; x.lineJoin = 'round'; x.stroke();
      if (fill) { x.lineTo(p.at(-1)[0], T + ch); x.lineTo(p[0][0], T + ch); x.closePath(); x.globalAlpha = .12; x.fillStyle = col; x.fill(); x.globalAlpha = 1; }
    };
    const p1 = P(a1);
    if (!net) line(P(a2), css('--cool'), false);
    line(p1, css('--accent'), true);
    const i = S.hover >= 0 ? S.hover : pts.length - 1, [hx, hy] = p1[i], pt = pts[i];
    if (S.hover >= 0) { x.strokeStyle = css('--border-strong'); x.beginPath(); x.moveTo(hx, T); x.lineTo(hx, T + ch); x.stroke(); }
    x.beginPath(); x.arc(hx, hy, 4, 0, 7); x.fillStyle = css('--accent'); x.fill();
    const tip = $('tip');
    if (S.hover >= 0) {
      tip.innerHTML = `${esc(pt.time)} WIB<br>CPU <b>${pt.cpu}%</b> · RAM <b>${pt.ram}%</b> · NET <b>${pt.netKb} KB/s</b>`;
      tip.style.left = Math.max(8, Math.min(w - tip.offsetWidth - 8, hx - tip.offsetWidth / 2)) + 'px';
      tip.classList.add('show');
    } else tip.classList.remove('show');
    const last = pts.at(-1);
    cv.setAttribute('aria-label', net
      ? `Grafik jaringan: saat ini ${last.netKb} KB/s, puncak ${Math.max(...a1)} KB/s`
      : `Grafik CPU dan RAM: CPU ${last.cpu}%, RAM ${last.ram}%, puncak CPU ${Math.max(...a1)}%`);
    $('readout').innerHTML = net
      ? `<span class="key"><i></i>Jaringan</span><span>sekarang <b>${last.netKb} KB/s</b></span><span>puncak <b>${Math.max(...a1)} KB/s</b></span>`
      : `<span class="key"><i></i>CPU <b>${last.cpu}%</b></span><span class="key"><i class="c"></i>RAM <b>${last.ram}%</b></span><span>rata CPU <b>${Math.round(a1.reduce((s, v) => s + v, 0) / a1.length)}%</b></span><span>puncak <b>${Math.max(...a1)}%</b></span>`;
  }
  const stage = $('stage');
  const hov = cx => { if (!S.tel.length) return; const r = stage.getBoundingClientRect(); S.hover = Math.round(Math.max(0, Math.min(1, (cx - r.left - 40) / (r.width - 52))) * (S.tel.length - 1)); chart(); };
  stage.addEventListener('pointermove', e => hov(e.clientX));
  stage.addEventListener('pointerdown', e => hov(e.clientX));
  stage.addEventListener('pointerleave', () => { S.hover = -1; chart(); });
  stage.addEventListener('keydown', e => {
    if (!S.tel.length) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); S.hover = S.hover < 0 ? S.tel.length - 1 : Math.max(0, S.hover - 1); chart(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); S.hover = S.hover < 0 ? 0 : Math.min(S.tel.length - 1, S.hover + 1); chart(); }
    else if (e.key === 'Escape') { S.hover = -1; chart(); }
  });

  /* ---------- Data ---------- */
  function renderAll() {
    const d = S.data; if (!d) return;
    verdict(d); nodes(d); pick(d); timeline(d); matrix(d); procs(d); chart();
  }
  async function status() {
    try {
      const t0 = performance.now();
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      S.data = await res.json(); S.rtt = Math.round(performance.now() - t0); S.tel = S.data.telemetry || [];
      renderAll();
    } catch (e) {
      $('verdict').dataset.state = 'bad';
      $('verdictTitle').textContent = 'Dashboard terputus';
      $('verdictText').textContent = 'Gagal menghubungi /api/status. Mencoba lagi otomatis.';
    }
  }
  async function logs() {
    try {
      const res = await fetch(`/api/logs?process=${encodeURIComponent(S.logProc)}&lines=40`, { cache: 'no-store' });
      const d = await res.json(), box = $('logBox');
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
      let lines = [...(d.out || []).map(l => ['', l]), ...(d.err || []).map(l => ['err', l])].filter(([, l]) => l);
      if (S.filter) lines = lines.filter(([, l]) => l.toLowerCase().includes(S.filter));
      box.innerHTML = lines.map(([c, l]) => `<div class="${c}">${esc(l)}</div>`).join('') || '<div class="empty">Belum ada log untuk proses ini.</div>';
      $('logSub').textContent = `${d.out?.length || 0} out · ${d.err?.length || 0} err`;
      if (atBottom) box.scrollTop = box.scrollHeight;
    } catch { $('logBox').innerHTML = '<div class="err">Gagal memuat log. Coba lagi sebentar.</div>'; }
  }
  function loop() {
    clearInterval(S.timer);
    S.timer = setInterval(() => { if (!S.paused) status(); }, S.poll);
  }
  setInterval(() => { if (!S.paused) logs(); }, 5000);
  setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' }).replace(/\./g, ':') + ' WIB'; }, 1000);

  /* ---------- Controls ---------- */
  document.querySelectorAll('[data-poll]').forEach(b => b.addEventListener('click', () => {
    S.poll = +b.dataset.poll; document.querySelectorAll('[data-poll]').forEach(x => x.setAttribute('aria-pressed', x === b)); loop();
  }));
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    S.mode = b.dataset.mode; S.hover = -1; document.querySelectorAll('[data-mode]').forEach(x => x.setAttribute('aria-pressed', x === b));
    $('chartSub').textContent = S.mode === 'net' ? 'Throughput jaringan · KB/s' : '60 sampel · jendela 2 menit'; chart();
  }));
  document.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.sort; S.sort = S.sort.k === k ? { k, d: -S.sort.d } : { k, d: -1 };
    document.querySelectorAll('[data-sort]').forEach(x => {
      x.textContent = x.textContent.replace(/ [↑↓]$/, '');
      x.closest('th')?.setAttribute('aria-sort', x === b ? (S.sort.d < 0 ? 'descending' : 'ascending') : 'none');
    });
    b.textContent += S.sort.d < 0 ? ' ↓' : ' ↑'; if (S.data) procs(S.data);
  }));
  $('searchToggleBtn')?.addEventListener('click', () => {
    const bar = document.querySelector('.bar'), open = bar.classList.toggle('search-open');
    $('searchToggleBtn').setAttribute('aria-expanded', open);
    if (open) $('filter').focus();
  });
  $('pauseBtn').addEventListener('click', () => {
    S.paused = !S.paused; const b = $('pauseBtn');
    b.querySelector('use').setAttribute('href', S.paused ? '#i-play' : '#i-pause');
    b.setAttribute('aria-label', S.paused ? 'Lanjutkan polling' : 'Jeda polling'); b.title = b.getAttribute('aria-label');
    toast(S.paused ? 'Polling dijeda' : 'Polling dilanjutkan');
  });
  $('syncBtn').addEventListener('click', async () => {
    const b = $('syncBtn'); b.disabled = true; b.classList.add('is-busy'); b.querySelector('span').textContent = 'Menyinkronkan…';
    try { const r = await fetch('/api/refresh-quotas', { method: 'POST' }); const j = await r.json(); await status(); toast(`Kuota ${j.accountsCount} akun tersinkron`); }
    catch { toast('Sinkron kuota gagal. Cek agy di VPS-2.', false); }
    finally { b.disabled = false; b.classList.remove('is-busy'); b.querySelector('span').textContent = 'Sync kuota'; }
  });
  $('exportBtn').addEventListener('click', () => {
    if (!S.data) return toast('Data belum siap', false);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(S.data, null, 2)], { type: 'application/json' }));
    a.download = `rhmt-cluster-${Date.now()}.json`; a.click(); URL.revokeObjectURL(a.href); toast('Snapshot JSON diunduh');
  });
  $('logProc').addEventListener('change', e => { S.logProc = e.target.value; logs(); });
  $('filter').addEventListener('input', e => { S.filter = e.target.value.trim().toLowerCase(); if (S.data) { matrix(S.data); procs(S.data); } logs(); });
  addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('filter').focus(); } });
  addEventListener('resize', () => chart());

  // Dock highlight
  const dockLinks = [...document.querySelectorAll('.dock a[href^="#"]')];
  const io = new IntersectionObserver(es => es.forEach(en => {
    if (en.isIntersecting) dockLinks.forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + (en.target.id === 'verdict' ? 'top' : en.target.id)));
  }), { rootMargin: '-45% 0px -50% 0px' });
  ['verdict', 'telemetry', 'quota', 'procs'].forEach(id => io.observe($(id)));

  status(); logs(); loop();
})();
