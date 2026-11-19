(() => {
  const $ = id => document.getElementById(id);
  const S = { poll: 2000, paused: false, mode: 'dual', data: null, tel: [], hover: -1, filter: '', sort: { k: 'cpu', d: -1 }, rtt: 0, timer: null, es: null, logProc: 'rhmt-dashboard', ghScale: '1', ghCrf: '22' };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const up = s => { if (s == null) return '--'; const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}hr ${h}j` : `${h}j ${m}m`; };
  const toDate = b => { const r = b?.resetIso || b?.reset; if (!r) return null; const d = new Date(r.includes('T') ? r : r.replace(' ', 'T') + 'Z'); return isNaN(d) ? null : d; };
  const left = d => { if (!d) return null; const ms = d - Date.now(); if (ms <= 0) return 'siap'; const h = Math.floor(ms / 3.6e6), m = Math.floor(ms % 3.6e6 / 6e4); return h >= 24 ? `${Math.floor(h / 24)}hr ${h % 24}j` : `${h}j ${m}m`; };
  const fmtElapsed = (iso, fallback) => {
    if (!iso) return fallback || '0s';
    const sec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (!Number.isFinite(sec)) return fallback || '0s';
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    return m < 60 ? `${m}m ${sec % 60}s` : `${Math.floor(m / 60)}j ${m % 60}m`;
  };
  const setSseBadge = (cls, txt) => {
    const b = $('sseBadge'), t = $('sseText');
    if (!b || !t) return;
    b.className = 'live-pill' + (cls ? ' ' + cls : '');
    t.textContent = txt;
  };
  const lvl = (pct, inverse) => { // inverse: high usage = bad
    if (pct == null) return '';
    if (inverse) return pct >= 85 ? 'bad' : pct >= 65 ? 'warn' : 'ok';
    return pct <= 10 ? 'bad' : pct < 40 ? 'warn' : 'ok';
  };
  const setFill = (id, pct, cls) => { const el = $(id); el.style.transform = `scaleX(${Math.max(0, Math.min(100, pct || 0)) / 100})`; el.className = 'fill ' + (cls || ''); };
  const BUCKETS = [['gemini5h', 'G5j'], ['geminiWeekly', 'GWk'], ['claude5h', 'C5j'], ['claudeWeekly', 'CWk']];
  const GEM_KEYS = ['gemini5h', 'geminiWeekly'];
  const CLA_KEYS = ['claude5h', 'claudeWeekly'];
  const pctOf = b => {
    if (!b) return null;
    if (b.disabled) return 0;
    if (typeof b.pctNum === 'number' && !Number.isNaN(b.pctNum)) return b.pctNum;
    if (typeof b.pct === 'string') {
      const parsed = parseInt(b.pct, 10);
      if (!Number.isNaN(parsed)) return parsed;
    }
    return null;
  };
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
    (d.services || []).filter(s => s.status !== 'active').forEach(s => warns.push(`${s.name} ${s.status}`));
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
    const runningAgents = d.tasksSummary?.runningCount || 0;
    const agentNote = runningAgents > 0 ? ` · ${runningAgents} agen berjalan` : '';
    const gwUp = (d.services || []).some(s => s.name === 'hermes-gateway' && s.status === 'active');
    const state = issues.length ? 'bad' : warns.length ? 'warn' : 'ok';
    $('verdict').dataset.state = state;
    $('verdictIcon').querySelector('use').setAttribute('href', state === 'ok' ? '#i-check' : '#i-alert');
    $('verdictTitle').textContent = state === 'ok' ? 'Kluster sehat' : state === 'warn' ? 'Perlu perhatian' : 'Ada gangguan';
    $('verdictText').textContent = state === 'ok'
      ? `2 node online, ${(d.pm2 || []).length} PM2${gwUp ? ' + Hermes aktif' : ''}${agentNote}, kuota ${actName} aman${otherNote}.`
      : [...issues, ...warns].slice(0, 3).join(' · ');
    $('fModel').textContent = d.activeModel || '--';
    const actPlan = act?.plan?.label ? ` · ${act.plan.label}` : '';
    $('fAcct').textContent = act ? `${act.alias} · ${act.email.split('@')[0]}${actPlan}` : (d.activeAccount || '--');
    $('fUptime').textContent = up(v2.uptime);
    $('fRtt').textContent = S.rtt ? `${S.rtt} ms` : 'SSE live';
  }

  let isIpHidden = localStorage.getItem('rhmt_hide_ips') === '1';
  function renderIp(ip) {
    if (!ip || ip === '--') return '--';
    const disp = isIpHidden ? '_ _ _' : ip;
    return `<span class="ip-maskable" data-ip="${esc(ip)}" title="Tekan untuk sembunyikan/tampilkan IP">${esc(disp)}</span>`;
  }

  /* ---------- Nodes ---------- */
  function nodes(d) {
    const v1 = d.vps1 || {}, v2 = d.vps2 || {}, last = d.telemetry?.at(-1) || {};
    $('n1Sub').innerHTML = `${esc(v1.hostname || 'rdev')} · ${renderIp(v1.ip)}`;
    const t1 = $('n1Tag'); t1.className = 'tag ' + (v1.reachable ? 'ok' : 'bad'); t1.textContent = v1.reachable ? 'online' : 'offline';
    const r1 = v1.ram || {};
    $('n1RamV').innerHTML = `<b>${r1.used ?? '--'}</b><span> / ${r1.total ?? '--'} MB</span>`;
    setFill('n1Ram', r1.pct, lvl(r1.pct, true));
    const l1 = v1.loadavg?.[0] ?? 0, lp1 = Math.round(l1 / (v1.cores || 1) * 100);
    $('n1LoadV').innerHTML = `<b>${l1}</b><span> · ${v1.cores || '--'} vCPU</span>`;
    setFill('n1Load', lp1, lvl(lp1, true));
    const dk1 = v1.disk || {};
    $('n1DiskV').innerHTML = dk1.total ? `<b>${dk1.used}</b><span> / ${dk1.total} GB (sisa ${dk1.free} GB)</span>` : '--';
    setFill('n1Disk', dk1.pct, lvl(dk1.pct, true));
    const c1 = d.cluster?.vps1 || {};
    $('n1Foot').innerHTML = `<span>uptime <b>${up(v1.uptime)}</b></span><span>bot <b>${c1.waBot === 'online' ? 'wa✓' : 'wa✗'} · ${c1.tgBot === 'online' ? 'tg✓' : 'tg✗'}</b></span><span>cek <b>${v1.updatedAt ? new Date(v1.updatedAt).toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' }) + ' WIB' : '--'}</b></span>`;

    $('n2Sub').innerHTML = `${esc(v2.hostname || '--')} · ${renderIp(v2.ip)}`;
    const t2 = $('n2Tag'); t2.className = 'tag ok'; t2.textContent = 'online';
    $('n2CpuV').innerHTML = `<b>${last.cpu ?? 0}%</b><span> · load ${v2.loadavg?.[0] ?? '--'}</span>`;
    setFill('n2Cpu', last.cpu, lvl(last.cpu, true));
    const r2 = v2.ram || {};
    $('n2RamV').innerHTML = `<b>${(r2.used / 1024).toFixed(1)}</b><span> / ${(r2.total / 1024).toFixed(1)} GB</span>`;
    setFill('n2Ram', r2.pct, lvl(r2.pct, true));
    const dk = v2.disk || {};
    $('n2DiskV').innerHTML = `<b>${dk.used}</b><span> / ${dk.total} GB (sisa ${dk.free} GB)</span>`;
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
      return `<div class="mini"><dt>${l}</dt><dd style="color:var(--${lvl(p) === 'ok' ? 'ink' : lvl(p) === 'warn' ? 'warn' : 'bad'})">${p != null ? p + '%' : '--'}</dd></div>`;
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
    const VANN_LABELS = { gemini5h: 'Request Hari Ini', geminiWeekly: 'Sisa Saldo', claude5h: 'Aktif Sampai', claudeWeekly: 'Terpakai Hari Ini' };
    $('matrix').innerHTML = list.map(a => {
      const isVann = a.alias === 'vannapi' || a.plan?.id === 'vannapi';
      const labelsMap = isVann ? VANN_LABELS : BUCKET_LABELS;
      const cells = BUCKETS.map(([k]) => {
        const b = a.details?.[k], p = pctOf(b), c = lvl(p);
        const sub = b?.disabled ? 'nonaktif' : b?.note || (left(toDate(b)) ? 'reset ' + left(toDate(b)) : '');
        return `<td data-label="${labelsMap[k]}"><div class="cell"><div class="cell-top">${p != null ? p + '%' : '--'}<span>${esc(sub)}</span></div><div class="track"><div class="fill ${c}" style="transform:scaleX(${(p || 0) / 100})"></div></div></div></td>`;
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
    const svcs = d.services || [];
    let rows = [
      ...svcs.map(s => ({ n: s.name, s: `${s.kind} · pid ${s.pid ?? '--'}`, st: s.status, cls: s.status === 'active' ? 'ok' : 'warn', cpu: 0, mv: s.memMb || 0, m: `${s.memMb || 0} MB`, u: up(s.uptimeSec) })),
      ...pm2.map(p => ({ n: p.name, s: `pm2 #${p.id} · restart ${p.restarts}`, st: p.status, cls: p.status === 'online' ? 'ok' : 'bad', cpu: +p.cpu || 0, mv: p.memMb, m: `${p.memMb} MB`, u: up(p.uptimeSec) })),
      ...(d.processes || []).map(p => ({ n: p.cmd, s: `pid ${p.pid}`, st: 'proses', cls: 'cool', cpu: +p.cpu || 0, mv: (+p.mem || 0) * 80, m: `${p.mem}%`, u: '--' }))
    ].filter(r => !S.filter || (r.n + r.s).toLowerCase().includes(S.filter));
    rows.sort((a, b) => S.sort.k === 'name' ? a.n.localeCompare(b.n) * -S.sort.d : (S.sort.k === 'mem' ? a.mv - b.mv : a.cpu - b.cpu) * S.sort.d);
    const off = pm2.filter(p => p.status !== 'online').length;
    const gwActive = svcs.some(s => s.name === 'hermes-gateway' && s.status === 'active');
    const t = $('pm2Tag'); t.className = 'tag ' + (off ? 'bad' : 'ok'); t.textContent = off ? `${off} PM2 down` : `${pm2.length} PM2${gwActive ? ' + hermes' : ''}`;
    $('procBody').innerHTML = rows.slice(0, 9).map(r => `<tr><td><div class="proc-n">${esc(r.n)}</div><div class="proc-s">${esc(r.s)}</div></td><td><span class="tag ${r.cls}">${esc(r.st)}</span></td><td class="r"><span class="bar-inline">${r.cpu}%<span class="track"><span class="fill ${lvl(r.cpu, true)}" style="display:block;transform:scaleX(${Math.min(100, r.cpu) / 100})"></span></span></span></td><td class="r num">${esc(r.m)}</td><td class="r num col-m">${r.u}</td></tr>`).join('')
      || '<tr><td colspan="5" class="empty">Tidak ada proses cocok dengan filter.</td></tr>';
    const sel = $('logProc');
    const fixedLogs = [
      { v: 'hermes-gateway', label: 'hermes-gateway (systemd)' },
      { v: 'hermes-cron', label: 'hermes-cron (executions)' },
      { v: 'hermes-errors', label: 'hermes-errors (file)' }
    ];
    const names = pm2.map(p => p.name).join('|');
    if (sel.dataset.names !== names) {
      sel.dataset.names = names;
      const pm2Opts = (pm2.length ? pm2.map(p => ({ v: p.name, label: `${p.name} (PM2)` })) : [{ v: 'rhmt-dashboard', label: 'rhmt-dashboard (PM2)' }]);
      sel.innerHTML = [...pm2Opts, ...fixedLogs].map(o => `<option value="${esc(o.v)}" ${o.v === S.logProc ? 'selected' : ''}>${esc(o.label)}</option>`).join('');
    }
  }

  /* ---------- Live Agents & Hermes Cron ---------- */
  function automation(d) {
    const CH = { telegram: 'Telegram', whatsapp: 'WhatsApp', cron: 'Hermes Cron', cli: 'CLI / Ops' };
    const ts = d.tasksSummary || {};
    let tasks = ts.tasks || [];
    if (S.filter) tasks = tasks.filter(t => `${t.title} ${t.channel} ${t.model} ${t.phase}`.toLowerCase().includes(S.filter));
    $('agentSub').textContent = ts.runningCount
      ? `${ts.runningCount} aktif · ${tasks.length} terpantau`
      : `${tasks.length} task terakhir (OpenCode + AGY + Hermes)`;
    $('agentList').innerHTML = tasks.slice(0, 5).map(t => {
      const cls = t.status === 'running' ? 'warn' : (t.status === 'error' ? 'bad' : 'ok');
      const dur = t.status === 'running' ? fmtElapsed(t.startTimeIso, t.duration) : (t.duration || '--');
      const eng = t.engine === 'hermes' ? 'Hermes' : (t.engine === 'opencode' ? 'OpenCode' : 'AGY');
      const ch = CH[t.channel] || t.channel || 'CLI';
      return `<li><a class="live-item ${t.status === 'running' ? 'is-running' : ''}" href="/task-map?task=${encodeURIComponent(t.id)}">`
        + `<div class="live-top"><span class="live-title">${esc(t.title)}</span><span class="tag ${cls}">${esc(t.statusLabel || t.status)}</span></div>`
        + `<div class="live-meta"><span>${esc(ch)}</span><span>engine <b>${esc(eng)}</b></span><span>fase <b>${esc(t.phase || '--')}</b></span><span>${t.stepCount || 0} step · <b data-live-start="${t.status === 'running' ? esc(t.startTimeIso || '') : ''}">${esc(dur)}</b></span></div>`
        + `</a></li>`;
    }).join('') || '<li class="live-empty">Belum ada task agen yang cocok.</li>';

    const h = d.hermes || {}, gw = h.gateway || {};
    const ht = $('hermesTag');
    ht.className = 'tag ' + (gw.active ? 'ok' : 'warn');
    ht.textContent = gw.active ? 'aktif' : (gw.state || 'nonaktif');
    $('hModel').textContent = `${(h.model || gw.model || '--').split('/').pop()} · ${h.provider || gw.provider || '--'}`;
    $('hProc').textContent = `${gw.pid ? `PID ${gw.pid}` : 'standby'} · ${gw.memMb ?? 0} MB`;
    $('hJobs').textContent = `${gw.activeJobs ?? 0} aktif · ${gw.runningJobs ?? 0} jalan`;
    $('hLast').textContent = gw.lastRunAt ? `${new Date(gw.lastRunAt).toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' })} WIB · ${gw.lastStatus || 'ok'}` : 'belum ada run';

    const execs = (h.recentExecutions || []).slice(0, 4);
    const jobs = (h.jobs || []).slice(0, 4);
    if (execs.length) {
      $('hermesList').innerHTML = execs.map(ex => {
        const stCls = ex.status === 'completed' || ex.status === 'ok' ? 'ok' : (ex.status === 'running' ? 'warn' : 'bad');
        const when = ex.finishedAt || ex.claimedAt;
        const whenStr = when ? new Date(when).toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' }) : '--';
        return `<li class="cron-item"><div class="cron-top"><span class="live-title">${esc(ex.name)}</span><span class="tag ${stCls}">${esc(ex.status)}</span></div>`
          + `<div class="cron-meta"><span>jadwal ${esc(ex.schedule || 'once')}</span><span>${esc(whenStr)} WIB</span><span>${ex.noAgent ? 'script' : 'agent'}</span></div>`
          + `${ex.outputPreview ? `<p class="cron-out">${esc(ex.outputPreview)}</p>` : ''}</li>`;
      }).join('');
    } else if (jobs.length) {
      $('hermesList').innerHTML = jobs.map(j => `<li class="cron-item"><div class="cron-top"><span class="live-title">${esc(j.name)}</span><span class="tag ${j.enabled ? 'ok' : 'plain'}">${j.enabled ? 'aktif' : 'jeda'}</span></div>`
        + `<div class="cron-meta"><span>${esc(j.schedule || '--')}</span><span>${esc(j.lastStatus || 'menunggu')}</span></div></li>`).join('');
    } else {
      $('hermesList').innerHTML = '<li class="live-empty">Gateway siap · belum ada cron job terdaftar di worker ini.</li>';
    }
  }

  /* ---------- GitHub Actions & Cloud Runners ---------- */
  function githubActions(d) {
    const gh = d.githubActions;
    if (!gh) return;

    if ($('ghSub')) {
      $('ghSub').textContent = `${gh.repo || 'rhteaster-ui/remotion-runner'} · ${gh.workflowName || 'Remotion Cloud Render Engine'}`;
    }

    const t = $('ghTag');
    if (t) {
      if (gh.activeRun) {
        t.className = `tag ${gh.activeRun.badgeClass}`;
        t.textContent = gh.activeRun.statusLabel;
      } else if (gh.latestRun?.conclusion === 'failure') {
        t.className = 'tag bad';
        t.textContent = 'Gagal';
      } else {
        t.className = 'tag ok';
        t.textContent = 'Runner Siap';
      }
    }

    if ($('ghFactStatus')) {
      $('ghFactStatus').innerHTML = gh.activeRun
        ? `<span class="amber">1 Aktif · ${esc(gh.activeRun.statusLabel)}</span>`
        : `<span style="color:var(--ok)">Siap (Idle)</span>`;
    }
    if ($('ghFactLatest')) {
      const lat = gh.latestRun;
      $('ghFactLatest').innerHTML = lat
        ? `<b>${esc(lat.durationFmt)}</b><span class="muted"> · ${fmtElapsed(lat.createdAtIso, 'baru')} lalu</span>`
        : '--';
    }
    if ($('ghFactAvg')) {
      $('ghFactAvg').innerHTML = `<b>${esc(gh.stats?.avgDurationFmt || '--')}</b>`;
    }
    if ($('ghFactLimit')) {
      const rem = gh.rateLimit?.remaining ?? '--';
      const lim = gh.rateLimit?.limit ?? 5000;
      $('ghFactLimit').innerHTML = `<b>${rem}</b><span class="muted"> / ${lim}</span>`;
    }

    const banner = $('ghActiveBanner');
    if (banner) {
      if (gh.activeRun) {
        banner.hidden = false;
        $('ghActiveTitle').textContent = `Sedang proses di Cloud Runner: ${gh.activeRun.commitMsg || gh.activeRun.displayTitle}`;
        $('ghActiveSub').innerHTML = `Run #${gh.activeRun.id} · Berjalan <b data-live-start="${esc(gh.activeRun.runStartedAtIso || '')}">${fmtElapsed(gh.activeRun.runStartedAtIso, '0s')}</b> · Branch ${esc(gh.activeRun.branch)}`;
        const link = $('ghActiveLink');
        if (link) link.href = gh.activeRun.htmlUrl;
        const cancelBtn = $('ghCancelBtn');
        if (cancelBtn) cancelBtn.dataset.runId = gh.activeRun.id;
      } else {
        banner.hidden = true;
      }
    }

    if ($('ghTotalRuns')) {
      $('ghTotalRuns').textContent = `${gh.totalRuns || 0} run`;
    }

    let runs = gh.runs || [];
    if (S.filter) {
      runs = runs.filter(r => `${r.name} ${r.commitMsg} ${r.branch} ${r.statusLabel} ${r.actor}`.toLowerCase().includes(S.filter));
    }

    const body = $('ghRunsBody');
    if (body) {
      body.innerHTML = runs.slice(0, 6).map(r => {
        let artifactHtml = '<span class="muted">--</span>';
        if (r.artifacts && r.artifacts.length > 0) {
          const art = r.artifacts[0];
          artifactHtml = `<span class="gh-artifact-badge" title="${esc(art.name)} (${art.sizeMb} MB)"><svg class="i"><use href="#i-video"/></svg>${art.sizeMb} MB</span>`;
        }
        return `<tr>`
          + `<td><span class="tag ${r.badgeClass}">${esc(r.statusLabel)}</span></td>`
          + `<td><div class="gh-commit-box">`
          + `<div class="gh-commit-title" title="${esc(r.commitMsg)}">${esc(r.commitMsg || r.displayTitle || 'Workflow run')}</div>`
          + `<div class="gh-commit-meta"><span class="gh-commit-sha">${esc(r.commitSha || '--')}</span><span>${esc(r.actor)}</span><span>${fmtElapsed(r.createdAtIso, 'baru')} lalu</span></div>`
          + `</div></td>`
          + `<td><span class="gh-branch-pill"><svg class="i"><use href="#i-branch"/></svg>${esc(r.branch)}</span></td>`
          + `<td class="r num"><b>${esc(r.durationFmt)}</b></td>`
          + `<td class="r">${artifactHtml}</td>`
          + `<td class="r"><a class="btn btn--sm" href="${esc(r.htmlUrl)}" target="_blank" rel="noopener">Log ↗</a></td>`
          + `</tr>`;
      }).join('') || '<tr><td colspan="6" class="empty">Tidak ada run GitHub Actions yang cocok.</td></tr>';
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
    verdict(d); nodes(d); pick(d); timeline(d); matrix(d); procs(d); automation(d); githubActions(d); chart();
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
  function stopFallbackLoop() {
    if (S.timer) { clearInterval(S.timer); S.timer = null; }
  }
  function startFallbackLoop() {
    stopFallbackLoop();
    S.timer = setInterval(() => { if (!S.paused) status(); }, S.poll);
  }
  function disconnectStream() {
    if (S.es) {
      try { S.es.close(); } catch (_) {}
      S.es = null;
    }
  }
  function connectStream() {
    disconnectStream();
    if (S.paused) {
      stopFallbackLoop();
      setSseBadge('warn', 'Dijeda');
      return;
    }
    if (!window.EventSource) {
      setSseBadge('', `Poll ${S.poll / 1000}s`);
      startFallbackLoop();
      return;
    }
    setSseBadge('', 'Menghubungkan');
    const es = new EventSource(`/api/stream?interval=${S.poll}`);
    S.es = es;
    es.onopen = () => {
      stopFallbackLoop();
      setSseBadge('ok', 'SSE Live');
    };
    es.onmessage = (ev) => {
      if (S.paused) return;
      try {
        const d = JSON.parse(ev.data);
        S.data = d;
        S.tel = d.telemetry || [];
        renderAll();
        setSseBadge('ok', 'SSE Live');
      } catch (_) {}
    };
    es.onerror = () => {
      if (S.paused) return;
      setSseBadge('warn', 'Reconnect…');
      if (!S.timer) startFallbackLoop();
    };
  }
  async function logs() {
    try {
      const res = await fetch(`/api/logs?process=${encodeURIComponent(S.logProc)}&lines=40`, { cache: 'no-store' });
      const d = await res.json(), box = $('logBox');
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
      let lines = [...(d.out || []).map(l => ['', l]), ...(d.err || []).map(l => ['err', l])].filter(([, l]) => l);
      if (S.filter) lines = lines.filter(([, l]) => l.toLowerCase().includes(S.filter));
      box.innerHTML = lines.map(([c, l]) => `<div class="${c}">${esc(l)}</div>`).join('') || '<div class="empty">Belum ada log untuk proses ini.</div>';
      $('logSub').textContent = `${d.out?.length || 0} out · ${d.err?.length || 0} err${d.source ? ` · ${d.source}` : ''}`;
      if (atBottom) box.scrollTop = box.scrollHeight;
    } catch { $('logBox').innerHTML = '<div class="err">Gagal memuat log. Coba lagi sebentar.</div>'; }
  }
  setInterval(() => { if (!S.paused) logs(); }, 4000);
  function tickClock() {
    $('clock').textContent = new Date().toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' }).replace(/\./g, ':') + ' WIB';
    if (!S.paused) {
      document.querySelectorAll('[data-live-start]').forEach(el => {
        const iso = el.getAttribute('data-live-start');
        if (iso) el.textContent = fmtElapsed(iso, el.textContent);
      });
    }
  }
  tickClock();
  setInterval(tickClock, 1000);

  /* ---------- Controls ---------- */
  document.querySelectorAll('[data-poll]').forEach(b => b.addEventListener('click', () => {
    S.poll = +b.dataset.poll;
    document.querySelectorAll('[data-poll]').forEach(x => x.setAttribute('aria-pressed', x === b));
    connectStream();
    if (!S.es) startFallbackLoop();
  }));
  /* ---------- Maskable IP listener ---------- */
  document.addEventListener('click', (e) => {
    const maskTarget = e.target.closest('.ip-maskable');
    if (!maskTarget) return;
    isIpHidden = !isIpHidden;
    localStorage.setItem('rhmt_hide_ips', isIpHidden ? '1' : '0');
    document.querySelectorAll('.ip-maskable').forEach(el => {
      const realIp = el.getAttribute('data-ip') || el.textContent.trim();
      el.textContent = isIpHidden ? '_ _ _' : realIp;
    });
  });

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
    b.setAttribute('aria-label', S.paused ? 'Lanjutkan stream' : 'Jeda stream'); b.title = b.getAttribute('aria-label');
    if (S.paused) {
      disconnectStream();
      stopFallbackLoop();
      setSseBadge('warn', 'Dijeda');
    } else {
      status();
      logs();
      connectStream();
    }
    toast(S.paused ? 'Stream dijeda' : 'Stream dilanjutkan');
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
  $('filter').addEventListener('input', e => { S.filter = e.target.value.trim().toLowerCase(); if (S.data) { matrix(S.data); procs(S.data); automation(S.data); githubActions(S.data); } logs(); });
  addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('filter').focus(); } });
  addEventListener('resize', () => chart());

  /* ---------- GitHub Actions Controls ---------- */
  $('ghRefreshBtn')?.addEventListener('click', async () => {
    const b = $('ghRefreshBtn'); b.disabled = true; b.classList.add('is-busy');
    try {
      const r = await fetch('/api/github-actions/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: 'rhteaster-ui/remotion-runner' })
      });
      const j = await r.json();
      if (S.data) S.data.githubActions = j.data;
      githubActions(S.data);
      toast('Status GitHub Actions disinkronkan');
    } catch {
      toast('Gagal sinkron GitHub Actions', false);
    } finally {
      b.disabled = false; b.classList.remove('is-busy');
    }
  });

  document.querySelectorAll('#ghScaleSeg button').forEach(b => b.addEventListener('click', () => {
    S.ghScale = b.dataset.scale;
    document.querySelectorAll('#ghScaleSeg button').forEach(x => {
      x.setAttribute('aria-pressed', x === b);
      x.classList.toggle('on', x === b);
    });
  }));

  document.querySelectorAll('#ghCrfSeg button').forEach(b => b.addEventListener('click', () => {
    S.ghCrf = b.dataset.crf;
    document.querySelectorAll('#ghCrfSeg button').forEach(x => {
      x.setAttribute('aria-pressed', x === b);
      x.classList.toggle('on', x === b);
    });
  }));

  $('ghDispatchForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('ghDispatchBtn');
    btn.disabled = true; btn.classList.add('is-busy');
    btn.querySelector('span').textContent = 'Mengirim Dispatch…';
    const comp = ($('ghInputComp')?.value || '').trim();
    const zipUrl = ($('ghInputZip')?.value || '').trim();
    try {
      const r = await fetch('/api/github-actions/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repo: 'rhteaster-ui/remotion-runner',
          workflow: 'render.yml',
          branch: 'main',
          inputs: {
            composition: comp,
            scale: S.ghScale,
            crf: S.ghCrf,
            zip_url: zipUrl
          }
        })
      });
      const res = await r.json();
      if (res.ok) {
        toast('Workflow render berhasil ditrigger ke Cloud Runner!');
        status();
      } else {
        throw new Error(res.error || 'Gagal');
      }
    } catch (err) {
      toast(err.message || 'Gagal mentrigger cloud render', false);
    } finally {
      btn.disabled = false; btn.classList.remove('is-busy');
      btn.querySelector('span').textContent = 'Trigger Cloud Render';
    }
  });

  $('ghCancelBtn')?.addEventListener('click', async () => {
    const runId = $('ghCancelBtn')?.dataset.runId;
    if (!runId) return;
    const ok = confirm(`Batalkan workflow run #${runId} di cloud?`);
    if (!ok) return;
    try {
      const r = await fetch('/api/github-actions/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: 'rhteaster-ui/remotion-runner', runId })
      });
      const res = await r.json();
      if (res.ok) {
        toast(`Run #${runId} dibatalkan`);
        status();
      }
    } catch {
      toast('Gagal membatalkan run', false);
    }
  });

  // Dock highlight
  const dockLinks = [...document.querySelectorAll('.dock a[href^="#"]')];
  const io = new IntersectionObserver(es => es.forEach(en => {
    if (en.isIntersecting) dockLinks.forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + (en.target.id === 'verdict' ? 'top' : en.target.id)));
  }), { rootMargin: '-45% 0px -50% 0px' });
  ['verdict', 'telemetry', 'quota', 'procs', 'githubCard'].forEach(id => {
    const el = $(id);
    if (el) io.observe(el);
  });

  status(); logs(); connectStream();
})();
