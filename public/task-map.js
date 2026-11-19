(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cut = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
  const WORLD_W = 1520;
  const WORLD_H = 760;

  let isIpHidden = localStorage.getItem('rhmt_hide_ips') === '1';
  const renderIp = ip => {
    if (!ip || ip === '--') return '--';
    const disp = isIpHidden ? '_ _ _' : ip;
    return `<span class="ip-maskable" data-ip="${esc(ip)}" title="Tekan untuk sembunyikan/tampilkan IP">${esc(disp)}</span>`;
  };

  const fmtElapsed = (iso, fallback) => {
    if (!iso) return fallback || '0s';
    const sec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (!Number.isFinite(sec)) return fallback || '0s';
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    return m < 60 ? `${m}m ${sec % 60}s` : `${Math.floor(m / 60)}j ${m % 60}m`;
  };

  const urlTaskId = new URLSearchParams(location.search).get('task');

  const S = {
    data: null,
    tasks: [],
    activeId: urlTaskId || null,
    follow: !urlTaskId,
    view: 'canvas',
    zoom: 1,
    panX: 0,
    panY: 0,
    pointers: new Map(),
    drag: null,
    pinch: null,
    didDrag: false,
    es: null,
    ghScale: '1',
    ghCrf: '22',
    githubActions: null
  };

  /* ---------- Spatial layout of n8n world (1520 x 760) ---------- */
  const NODES = {
    // Triggers (left column)
    n_tg:      { x: 24,   y: 44,  w: 162, h: 72,  kind: 'trigger', ico: 'i-tg',      img: './tg-official.svg',     title: 'Bot Telegram' },
    n_wa:      { x: 24,   y: 158, w: 162, h: 72,  kind: 'trigger', ico: 'i-wa',      img: './wa-official.svg',     title: 'Bot WhatsApp' },
    n_cli:     { x: 24,   y: 272, w: 162, h: 72,  kind: 'trigger', ico: 'i-cli',     title: 'CLI / Ops Deck' },
    n_cron:    { x: 24,   y: 446, w: 162, h: 72,  kind: 'trigger', ico: 'i-cron',    title: 'Hermes Cron' },

    // Ingress & cluster transport
    n_prompt:  { x: 218,  y: 206, w: 148, h: 78,  kind: 'std',     ico: 'i-prompt',  title: 'Prompt / Job' },
    n_term:    { x: 396,  y: 206, w: 144, h: 78,  kind: 'std',     ico: 'i-term',    img: './termux-official.svg', title: 'Terminal & Bus' },
    n_vps1:    { x: 572,  y: 46,  w: 162, h: 78,  kind: 'std',     ico: 'i-vps',     title: 'VPS-1 · rdev' },
    n_vps2:    { x: 572,  y: 204, w: 162, h: 82,  kind: 'std',     ico: 'i-vps',     title: 'VPS-2 · worker' },

    // Engines (OpenCode on top) + AGY sub-nodes
    n_opencode:{ x: 816,  y: 26,  w: 268, h: 96,  kind: 'wide',    ico: 'i-opencode', title: 'OpenCode Agent' },
    n_agy:     { x: 816,  y: 148, w: 268, h: 96,  kind: 'wide',    ico: 'i-agy',     img: './agy-official.png',    title: 'AGY Agent' },
    n_model:   { x: 812,  y: 270, w: 48,  h: 48,  kind: 'circle',  ico: 'i-model',   title: 'Model' },
    n_acct:    { x: 888,  y: 270, w: 48,  h: 48,  kind: 'circle',  ico: 'i-acct',    title: 'Akun' },
    n_ctx:     { x: 964,  y: 270, w: 48,  h: 48,  kind: 'circle',  ico: 'i-ctx',     title: 'Konteks' },
    n_mem:     { x: 1040, y: 270, w: 48,  h: 48,  kind: 'circle',  ico: 'i-mem',     title: 'Skill / Mem' },
    n_claude:  { x: 816,  y: 336, w: 268, h: 94,  kind: 'wide',    ico: 'i-opencode', title: 'Claude Code' },
    n_hermes:  { x: 816,  y: 450, w: 268, h: 94,  kind: 'wide',    ico: 'i-hermes',  title: 'Hermes Worker' },

    // 9 specialized execution branches
    n_code:    { x: 1172, y: 24,  w: 180, h: 62,  kind: 'branch',  ico: 'i-code',    title: 'Code & Files' },
    n_search:  { x: 1172, y: 104, w: 180, h: 62,  kind: 'branch',  ico: 'i-search',  title: 'Web & Riset' },
    n_browser: { x: 1172, y: 184, w: 180, h: 62,  kind: 'branch',  ico: 'i-browser', title: 'Browser & UI' },
    n_git:     { x: 1172, y: 264, w: 180, h: 62,  kind: 'branch',  ico: 'i-github',  img: './github-official.svg', title: 'GitHub & Deploy' },
    n_svc:     { x: 1172, y: 344, w: 180, h: 62,  kind: 'branch',  ico: 'i-svc',     title: 'PM2 & Infra' },
    n_sched:   { x: 1172, y: 424, w: 180, h: 62,  kind: 'branch',  ico: 'i-cron',    title: 'Cron & Timer' },
    n_media:   { x: 1172, y: 504, w: 180, h: 62,  kind: 'branch',  ico: 'i-media',   title: 'Media & PDF' },
    n_sub:     { x: 1172, y: 584, w: 180, h: 62,  kind: 'branch',  ico: 'i-sub',     title: 'Subagen & Swarm' },
    n_bash:    { x: 1172, y: 664, w: 180, h: 62,  kind: 'branch',  ico: 'i-bash',    title: 'Shell & VPS-2' },

    // Output sink
    n_out:     { x: 1372, y: 334, w: 130, h: 92,  kind: 'std',     ico: 'i-out',     title: 'Output & Kirim' }
  };

  const BRANCH_DEFS = [
    ['n_code',    'code',     'baca / tulis / edit'],
    ['n_search',  'search',   'riset web / API'],
    ['n_browser', 'browser',  'chromium / UI audit'],
    ['n_git',     'git',      'git / gh / build'],
    ['n_svc',     'infra',    'pm2 / systemd / nginx'],
    ['n_sched',   'cron',     'timer / schedule'],
    ['n_media',   'media',    'remotion / tts / pdf'],
    ['n_sub',     'subagent', 'subagen / swarm'],
    ['n_bash',    'terminal', 'shell / python']
  ];

  function rightPort(n) { return [n.x + n.w, n.y + n.h / 2]; }
  function leftPort(n)  { return [n.x, n.y + n.h / 2]; }
  function bezierH(a, b) {
    const dx = Math.max(28, Math.abs(b[0] - a[0]) * 0.48);
    return `M ${a[0]} ${a[1]} C ${a[0] + dx} ${a[1]}, ${b[0] - dx} ${b[1]}, ${b[0]} ${b[1]}`;
  }
  function bezierV(a, b) {
    const dy = Math.max(20, Math.abs(b[1] - a[1]) * 0.5);
    return `M ${a[0]} ${a[1]} C ${a[0]} ${a[1] + dy}, ${b[0]} ${b[1] - dy}, ${b[0]} ${b[1]}`;
  }

  function computeNodeStates(t, cluster, engines) {
    const v1 = cluster?.vps1 || {};
    const v2 = cluster?.vps2 || {};
    const hw = cluster?.hermes || {};
    const eng = engines || {};
    const run = t.status === 'running';
    const err = t.status === 'error';
    const isWa = t.channel === 'whatsapp';
    const isCron = t.channel === 'cron';
    const isCli = t.channel === 'cli';
    const isTg = !isWa && !isCron && !isCli;
    const isHermes = t.engine === 'hermes' || isCron;
    const isOpencode = !isHermes && t.engine === 'opencode';
    const isClaude = !isHermes && t.engine === 'claude';
    const isAgy = !isHermes && !isOpencode && !isClaude;
    const selectedEngine = eng.activeEngine || 'agy';
    const c = t.counts || {};
    const act = new Set(t.activeTools || []);
    const errs = new Set(t.errorTools || []);

    const lastStepOf = cat => {
      const list = (t.steps || []).filter(s => s.category === cat);
      return list.at(-1);
    };
    const toolState = (cat, count) => {
      if (act.has(cat)) return { cls: 'st-running', badge: ['run', 'LIVE'], edge: 'active' };
      if (errs.has(cat)) return { cls: 'st-err', badge: ['err', count ? `ERR ×${count}` : 'ERR'], edge: 'err' };
      if (count > 0) return { cls: 'st-done', badge: ['ok', `×${count}`], edge: 'done' };
      return { cls: 'st-off', badge: ['off', 'idle'], edge: 'off' };
    };

    const tgOnline = v1.tgBot === 'online' || v1.reachable;
    const waOnline = v1.waBot === 'online' || v2.waBot === 'online';
    const gwActive = Boolean(hw.active);

    const tgState = isTg
      ? (run && t.phase === 'ingress' ? { cls: 'st-running', badge: ['run', 'INPUT'] } : { cls: 'st-done', badge: ['ok', tgOnline ? 'ONLINE' : 'TG'] })
      : { cls: tgOnline ? 'st-cool' : 'st-off', badge: [tgOnline ? 'cool' : 'off', tgOnline ? 'ONLINE' : 'OFF'] };

    const waState = isWa
      ? (run && t.phase === 'ingress' ? { cls: 'st-running', badge: ['run', 'INPUT'] } : { cls: 'st-done', badge: ['ok', 'WA'] })
      : { cls: waOnline ? 'st-cool' : 'st-off', badge: [waOnline ? 'cool' : 'off', waOnline ? 'ONLINE' : 'MATI'] };

    const cliState = isCli
      ? (run && t.phase === 'ingress' ? { cls: 'st-running', badge: ['run', 'INPUT'] } : { cls: 'st-done', badge: ['ok', 'CLI'] })
      : { cls: 'st-cool', badge: ['cool', `${(v2.terminals || 0)} tty`] };

    const cronState = isCron
      ? (run ? { cls: 'st-running', badge: ['run', 'CRON RUN'] } : (err ? { cls: 'st-err', badge: ['err', 'GAGAL'] } : { cls: 'st-done', badge: ['ok', 'CRON OK'] }))
      : { cls: gwActive ? 'st-cool' : 'st-off', badge: [gwActive ? 'cool' : 'off', gwActive ? `${hw.activeJobs || 0} JOB` : 'OFF'] };

    const chBadge = isWa ? 'via WA' : (isCron ? 'via Cron' : (isCli ? 'via CLI' : 'via TG'));
    const termLive = run && (act.has('terminal') || t.phase === 'ingress');
    const v1Bridge = Boolean(t.vps1BridgeActive || (!isCron && !isCli && run && t.phase === 'ingress'));

    const branchStates = {};
    const activeBranches = [];
    for (const [nodeId, cat, idleSub] of BRANCH_DEFS) {
      const st = toolState(cat, c[cat] || 0);
      const last = lastStepOf(cat);
      branchStates[nodeId] = {
        ...st,
        cat,
        sub: last ? cut(last.summary, 20) : idleSub
      };
      if (act.has(cat) || errs.has(cat) || (c[cat] || 0) > 0) {
        activeBranches.push([nodeId, st]);
      }
    }

    const agyState = isAgy
      ? {
          cls: run ? 'st-running' : (err ? 'st-err' : 'st-done'),
          badge: [run ? 'run' : (err ? 'err' : 'ok'), run ? (t.phase === 'thinking' ? 'THINKING' : 'WORKING') : (err ? 'ERROR' : 'DONE')],
          sub: run ? (act.size ? `tool: ${[...act].join(', ')}` : 'menyusun langkah…') : `${t.stepCount} langkah · ${t.duration}`
        }
      : {
          cls: (v2.agyProcs > 0 || selectedEngine === 'agy') ? 'st-cool' : 'st-off',
          badge: [v2.agyProcs > 0 ? 'cool' : (selectedEngine === 'agy' ? 'ok' : 'off'), v2.agyProcs > 0 ? `${v2.agyProcs} RUN` : (selectedEngine === 'agy' ? 'DEFAULT' : 'STANDBY')],
          sub: cut(eng.models?.agy || (t.account?.alias ? `${t.account.alias} · agy` : 'agy cli'), 26)
        };

    const opencodeState = isOpencode
      ? {
          cls: run ? 'st-running' : (err ? 'st-err' : 'st-done'),
          badge: [run ? 'run' : (err ? 'err' : 'ok'), run ? (t.phase === 'thinking' ? 'THINKING' : 'WORKING') : (err ? 'ERROR' : 'DONE')],
          sub: run ? (act.size ? `tool: ${[...act].join(', ')}` : 'menyusun langkah…') : `${t.stepCount} langkah · ${t.duration}`
        }
      : {
          cls: (v2.opencodeProcs > 0 || selectedEngine === 'opencode') ? 'st-cool' : 'st-off',
          badge: [v2.opencodeProcs > 0 ? 'cool' : (selectedEngine === 'opencode' ? 'ok' : 'off'), v2.opencodeProcs > 0 ? `${v2.opencodeProcs} RUN` : (selectedEngine === 'opencode' ? 'DEFAULT' : 'STANDBY')],
          sub: cut(eng.models?.opencode || 'opencode cli', 26)
        };

    const hermesState = isHermes
      ? {
          cls: run ? 'st-running' : (err ? 'st-err' : 'st-done'),
          badge: [run ? 'run' : (err ? 'err' : 'ok'), run ? 'EXECUTING' : (err ? 'ERROR' : 'DONE')],
          sub: `${cut(t.model, 22)}`
        }
      : {
          cls: gwActive ? 'st-cool' : 'st-off',
          badge: [gwActive ? 'cool' : 'off', gwActive ? 'DAEMON OK' : (hw.state || 'OFF')],
          sub: gwActive ? `${hw.memMb || 0} MB · ${hw.activeJobs || 0} job` : 'systemd nonaktif'
        };

    const outState = run
      ? { cls: 'st-off', badge: ['off', 'menunggu'], edge: 'off' }
      : (err ? { cls: 'st-err', badge: ['err', 'GAGAL'], edge: 'err' } : { cls: 'st-done', badge: ['ok', 'SENT'], edge: 'done' });

    const outDest = isWa ? '-> Bot WhatsApp' : (isCron ? '-> Cron Output Log' : (isCli ? '-> Terminal / Chat' : '-> Bot Telegram'));
    const claudeState = isClaude
      ? {
          cls: run ? 'st-running' : (err ? 'st-error' : 'st-done'),
          badge: [run ? 'run' : (err ? 'err' : 'ok'), run ? 'RUNNING' : (err ? 'ERROR' : 'SELESAI')],
          sub: `${cut(t.model || 'Opus 5.5', 18)} · ${t.stepCount}s`
        }
      : {
          cls: selectedEngine === 'claude' ? 'st-cool' : 'st-off',
          badge: [selectedEngine === 'claude' ? 'ok' : 'off', selectedEngine === 'claude' ? 'DEFAULT' : 'STANDBY'],
          sub: cut(eng.models?.claude || 'claude-opus-5-5', 26)
        };

    const engineNode = isHermes ? NODES.n_hermes : (isOpencode ? NODES.n_opencode : (isClaude ? NODES.n_claude : NODES.n_agy));

    const edges = [
      { id: 'e_tg_p',   d: bezierH(rightPort(NODES.n_tg),   leftPort(NODES.n_prompt)), st: isTg ? (run ? 'active' : 'done') : 'off' },
      { id: 'e_wa_p',   d: bezierH(rightPort(NODES.n_wa),   leftPort(NODES.n_prompt)), st: isWa ? (run ? 'active' : 'done') : 'off' },
      { id: 'e_cli_p',  d: bezierH(rightPort(NODES.n_cli),  leftPort(NODES.n_prompt)), st: isCli ? (run ? 'active' : 'done') : 'off' },
      { id: 'e_cron_p', d: bezierH(rightPort(NODES.n_cron), leftPort(NODES.n_prompt)), st: isCron ? (run ? 'active' : 'done') : 'off' },
      { id: 'e_p_t',    d: bezierH(rightPort(NODES.n_prompt), leftPort(NODES.n_term)), st: run ? 'active' : 'done' },
      { id: 'e_t_v1',   d: bezierH(rightPort(NODES.n_term), leftPort(NODES.n_vps1)),   st: v1Bridge ? 'active' : ((isTg || isWa) && v1.reachable ? 'done' : 'off') },
      { id: 'e_t_v2',   d: bezierH(rightPort(NODES.n_term), leftPort(NODES.n_vps2)),   st: run ? 'active' : 'done' },
      { id: 'e_v1_v2',  d: bezierV([NODES.n_vps1.x + NODES.n_vps1.w / 2, NODES.n_vps1.y + NODES.n_vps1.h], [NODES.n_vps2.x + NODES.n_vps2.w / 2, NODES.n_vps2.y]), st: v1Bridge ? 'active-cool' : (v1.reachable ? 'done' : 'off'), bidi: true, label: 'SSH ↔' },
      { id: 'e_v2_oc',  d: bezierH(rightPort(NODES.n_vps2), leftPort(NODES.n_opencode)), st: isOpencode ? (run ? 'active' : 'done') : ((v2.opencodeProcs || 0) > 0 ? 'done' : 'off') },
      { id: 'e_v2_claude', d: bezierH(rightPort(NODES.n_vps2), leftPort(NODES.n_claude)), st: isClaude ? (run ? 'active' : 'done') : 'off' },
      { id: 'e_v2_agy', d: bezierH(rightPort(NODES.n_vps2), leftPort(NODES.n_agy)),    st: isAgy ? (run ? 'active' : 'done') : ((v2.agyProcs || 0) > 0 ? 'done' : 'off') },
      { id: 'e_v2_her', d: bezierH(rightPort(NODES.n_vps2), leftPort(NODES.n_hermes)), st: isHermes ? (run ? 'active' : 'done') : (gwActive ? 'done' : 'off') },

      // Sub-ports under AGY Agent
      { id: 'e_m',   d: bezierV([NODES.n_agy.x + 20,  NODES.n_agy.y + NODES.n_agy.h], [NODES.n_model.x + 24, NODES.n_model.y]), st: isAgy && run ? 'active-cool' : (isAgy ? 'done' : 'off'), dash: true },
      { id: 'e_a',   d: bezierV([NODES.n_agy.x + 96,  NODES.n_agy.y + NODES.n_agy.h], [NODES.n_acct.x + 24,  NODES.n_acct.y]),  st: isAgy ? 'done' : 'off', dash: true },
      { id: 'e_c',   d: bezierV([NODES.n_agy.x + 172, NODES.n_agy.y + NODES.n_agy.h], [NODES.n_ctx.x + 24,   NODES.n_ctx.y]),   st: isAgy && run ? 'active' : (isAgy ? 'done' : 'off'), dash: true },
      { id: 'e_mem', d: bezierV([NODES.n_agy.x + 248, NODES.n_agy.y + NODES.n_agy.h], [NODES.n_mem.x + 24,   NODES.n_mem.y]),   st: isAgy && t.memSkillActive ? 'active-cool' : (isAgy ? 'done' : 'off'), dash: true },

      // Engine -> 9 execution branches
      ...BRANCH_DEFS.map(([nodeId]) => ({
        id: `e_${nodeId}`,
        d: bezierH(rightPort(engineNode), leftPort(NODES[nodeId])),
        st: branchStates[nodeId].edge
      }))
    ];

    // Connect active branches -> Output sink (or engine -> Output when no tool branch ran)
    if (activeBranches.length > 0) {
      for (const [nodeId, st] of activeBranches) {
        edges.push({
          id: `e_out_${nodeId}`,
          d: bezierH(rightPort(NODES[nodeId]), leftPort(NODES.n_out)),
          st: run ? (st.edge === 'active' ? 'active' : 'off') : (st.edge === 'err' ? 'err' : outState.edge)
        });
      }
    } else {
      edges.push({
        id: 'e_out_direct',
        d: bezierH(rightPort(engineNode), leftPort(NODES.n_out)),
        st: outState.edge
      });
    }

    return {
      isTg, isWa, isCron, isCli, isHermes, run, err, tgOnline, waOnline, gwActive, v1Bridge,
      nodes: {
        n_tg:     { ...tgState, sub: tgOnline ? 'tg-bot · rdev' : 'gateway tg', hit: isTg },
        n_wa:     { ...waState, sub: waOnline ? (v2.waBot === 'online' ? 'wa2shell · aktif' : 'wa-bot · aktif') : 'wa-bot · mati', hit: isWa },
        n_cli:    { ...cliState, sub: isCli ? 'sesi lokal cli' : 'antigravity cli', hit: isCli },
        n_cron:   { ...cronState, sub: hw.lastRunAt ? `cek ${new Date(hw.lastRunAt).toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' })}` : 'worker terjadwal', hit: isCron },
        n_prompt: { cls: run && t.phase === 'ingress' ? 'st-running' : 'st-done', badge: [run && t.phase === 'ingress' ? 'run' : 'ok', chBadge], sub: cut(t.prompt, 19) },
        n_term:   { cls: termLive ? 'st-running' : 'st-done', badge: [termLive ? 'run' : 'ok', `${(v1.terminals || 0) + (v2.terminals || 0)} tty`], sub: termLive ? 'shell / exec aktif' : 'Termux · systemd' },
        n_vps1:   { cls: v1Bridge ? 'st-running' : (v1.reachable ? 'st-cool' : 'st-off'), badge: [v1Bridge ? 'run' : (v1.reachable ? 'cool' : 'err'), v1.reachable ? 'SSH OK' : 'OFF'], sub: v1.reachable ? `tg:${v1.tgBot} wa:${v1.waBot}` : 'rdev unreachable' },
        n_vps2:   { cls: run ? 'st-running' : 'st-done', badge: [run ? 'run' : 'ok', `${v2.agyProcs || 0} agy · ${v2.opencodeProcs || 0} opc`], sub: '168.144.101.145' },
        n_opencode: opencodeState,
        n_claude: claudeState,
        n_agy:    agyState,
        n_hermes: hermesState,
        n_model:  { cls: (isAgy || isOpencode) && run ? 'st-cool' : 'st-done', sub: cut(isOpencode ? (eng.models?.opencode || t.model) : t.model, 11) },
        n_acct:   { cls: 'st-cool', sub: cut(isOpencode ? 'opencode auth' : (t.account?.alias || '--'), 11) },
        n_ctx:    { cls: (isAgy || isOpencode) && run ? 'st-running' : 'st-done', sub: `${t.stepCount}s · ${t.tokenStr}` },
        n_mem:    { cls: t.memSkillActive && isAgy ? 'st-cool' : 'st-done', sub: t.memSkillActive && isAgy ? 'skill aktif' : 'rules + md' },
        ...branchStates,
        n_out:    { ...outState, sub: outDest }
      },
      edges
    };
  }

  function renderCanvas(t, st) {
    const markerFor = s => s === 'active' ? 'arr-run' : s === 'active-cool' ? 'arr-cool' : s === 'done' ? 'arr-ok' : s === 'err' ? 'arr-err' : 'arr-idle';
    $('edgesLayer').innerHTML = st.edges.map(e => {
      const cls = ['edge', e.dash ? 'dash' : '', e.st].filter(Boolean).join(' ');
      const mEnd = `marker-end="url(#${markerFor(e.st)})"`;
      const mStart = e.bidi ? `marker-start="url(#${markerFor(e.st)})"` : '';
      let extra = '';
      if (e.label) {
        const active = e.st.startsWith('active');
        extra = `<rect class="edge-tag-bg ${active ? 'active' : ''}" x="621" y="154" width="64" height="20" rx="6"></rect><text class="edge-tag ${active ? 'active' : ''}" x="653" y="168">${esc(e.label)}</text>`;
      }
      return `<path class="${cls}" d="${e.d}" ${mStart} ${mEnd}></path>${extra}`;
    }).join('');

    $('nodesLayer').innerHTML = Object.entries(NODES).map(([id, cfg]) => {
      const info = st.nodes[id] || {};
      const stCls = info.cls || 'st-off';
      if (cfg.kind === 'circle') {
        return `
          <button type="button" class="node node--circle ${stCls}" data-node="${id}" style="left:${cfg.x}px;top:${cfg.y}px;width:${cfg.w}px;height:${cfg.h}px">
            <span class="node-ico"><svg class="i"><use href="#${cfg.ico}"/></svg></span>
            <span class="sub-cap"><strong>${esc(cfg.title)}</strong><span>${esc(info.sub || '')}</span></span>
          </button>`;
      }
      const badge = info.badge ? `<span class="node-badge ${info.badge[0]}">${esc(info.badge[1])}</span>` : '';
      const bolt = cfg.kind === 'trigger' ? `<span class="trig-bolt ${info.hit ? 'hit' : ''}"><svg class="i" style="width:12px;height:12px"><use href="#i-bolt"/></svg></span>` : '';
      const workIcon = info.cls === 'st-running' ? `<span class="agent-working-badge" title="Tugas aktif sedang dikerjakan"><svg class="i spin"><use href="#i-refresh"/></svg></span>` : '';
      let ports = '';
      if (id === 'n_opencode') ports = `<div class="agy-ports"><span>Model</span><span>Katalog</span><span>Session</span><span>Free / OR</span></div>`;
      if (id === 'n_claude') ports = `<div class="agy-ports"><span>Opus 5.5</span><span>VannAPI</span><span>Session</span><span>CLI</span></div>`;
      if (id === 'n_agy') ports = `<div class="agy-ports"><span>Model</span><span>Akun</span><span>Konteks</span><span>Skill</span></div>`;
      if (id === 'n_hermes') ports = `<div class="agy-ports"><span>systemd</span><span>cron.db</span><span>openrouter</span></div>`;
      const icoHtml = cfg.img
        ? `<img src="${cfg.img}" alt="" width="22" height="22" class="node-logo" decoding="async" />`
        : `<svg class="i"><use href="#${cfg.ico}"/></svg>`;
      const kindCls = cfg.kind === 'trigger' ? 'node--trigger' : (cfg.kind === 'wide' ? 'node--wide' : (cfg.kind === 'branch' ? 'node--branch' : ''));
      const subHtml = id === 'n_vps2' ? renderIp('168.144.101.145') : esc(info.sub || '');
      return `
        <button type="button" class="node ${kindCls} ${stCls}" data-node="${id}" style="left:${cfg.x}px;top:${cfg.y}px;width:${cfg.w}px;height:${cfg.h}px">
          ${bolt}${badge}
          <div class="node-top">
            <span class="node-ico">${icoHtml}</span>
            <div style="min-width:0">
              <div class="node-title">${esc(cfg.title)} ${workIcon}</div>
              <div class="node-sub">${subHtml}</div>
            </div>
          </div>
          ${ports}
        </button>`;
    }).join('');

    $('nodesLayer').querySelectorAll('[data-node]').forEach(el => {
      el.addEventListener('click', () => {
        if (S.didDrag) { S.didDrag = false; return; }
        openInspector(el.dataset.node);
      });
    });
  }

  function renderFlowList(t, st) {
    const rank = id => {
      const cls = st.nodes[id]?.cls || 'st-off';
      if (cls === 'st-running') return 0;
      if (cls === 'st-err') return 1;
      if (cls === 'st-done') return 2;
      if (cls === 'st-cool') return 3;
      return 4;
    };
    const branchIds = BRANCH_DEFS.map(([id]) => id).sort((a, b) => rank(a) - rank(b));
    const order = [
      'n_tg', 'n_wa', 'n_cli', 'n_cron',
      'n_prompt', 'n_term', 'n_vps1', 'n_vps2',
      'n_opencode', 'n_agy', 'n_claude', 'n_hermes', 'n_model', 'n_acct', 'n_ctx', 'n_mem',
      ...branchIds,
      'n_out'
    ];
    $('flowList').innerHTML = order.map(id => {
      const cfg = NODES[id], info = st.nodes[id] || {};
      const badge = info.badge ? `<span class="tag ${info.badge[0] === 'run' ? 'warn' : info.badge[0] === 'err' ? 'bad' : info.badge[0] === 'ok' ? 'ok' : info.badge[0] === 'cool' ? 'cool' : ''}">${esc(info.badge[1])}</span>` : '';
      const icoHtml = cfg.img
        ? `<img src="${cfg.img}" alt="" width="24" height="24" class="node-logo" decoding="async" />`
        : `<svg class="i"><use href="#${cfg.ico}"/></svg>`;
      return `
        <button type="button" class="flow-step ${info.cls || ''}" data-node="${id}">
          <span class="step-ico">${icoHtml}</span>
          <span style="min-width:0"><h3>${esc(cfg.title)}</h3><p>${esc(info.sub || '')}</p></span>
          ${badge}
        </button>`;
    }).join('');
    $('flowList').querySelectorAll('[data-node]').forEach(el => {
      el.addEventListener('click', () => openInspector(el.dataset.node));
    });
  }

  function render() {
    if (!S.tasks.length) return;
    const t = S.tasks.find(x => x.id === S.activeId) || S.tasks[0];
    S.activeId = t.id;
    const engineTag = t.engine === 'hermes' ? 'HERMES' : (t.engine === 'opencode' ? 'OPENCODE' : (t.engine === 'claude' ? 'CLAUDE' : 'AGY'));
    $('sessionMeta').textContent = `sesi: ${t.shortId} · ${t.channel.toUpperCase()} · ${engineTag}`;

    $('taskRail').innerHTML = S.tasks.map(x => `
      <button type="button" class="tm-tab ${x.id === t.id ? 'on' : ''}" data-tid="${esc(x.id)}">
        <span class="dot ${esc(x.status)}"></span><span>${esc(x.title)}</span>
      </button>
    `).join('');
    $('taskRail').querySelectorAll('[data-tid]').forEach(b => b.addEventListener('click', () => {
      S.activeId = b.dataset.tid;
      const picked = S.tasks.find(x => x.id === S.activeId);
      S.follow = Boolean(picked && picked.status === 'running');
      $('followBtn')?.setAttribute('aria-pressed', String(S.follow));
      render();
    }));

    $('mPrompt').textContent = t.prompt;
    $('mStatus').textContent = t.statusLabel;
    $('mStatus').className = `tm-v ${t.status}`;
    $('mSteps').textContent = t.stepCount;
    $('mDuration').textContent = t.status === 'running' ? fmtElapsed(t.startTimeIso, t.duration) : t.duration;
    $('mToken').textContent = t.tokenStr;

    const st = computeNodeStates(t, S.data?.cluster, S.data?.engines);
    renderCanvas(t, st);
    renderFlowList(t, st);
  }

  /* ---------- Inspector Drawer ---------- */
  function openInspector(nodeId) {
    const t = S.tasks.find(x => x.id === S.activeId);
    const cl = S.data?.cluster || {};
    const v1 = cl.vps1 || {}, v2 = cl.vps2 || {}, hw = cl.hermes || {};
    if (!t) return;
    const cfg = NODES[nodeId];
    $('inspTitle').textContent = cfg ? cfg.title : 'Detail Node';

    let kv = [], items = [];
    const filterSteps = cat => (t.steps || []).filter(s => s.category === cat).slice().reverse();

    if (nodeId === 'n_tg' || nodeId === 'n_wa' || nodeId === 'n_cli' || nodeId === 'n_cron') {
      const chMap = { n_tg: 'telegram', n_wa: 'whatsapp', n_cli: 'cli', n_cron: 'cron' };
      const lblMap = {
        n_tg: 'Telegram (tg-bot VPS-1)',
        n_wa: 'WhatsApp (wa-bot VPS-1)',
        n_cli: 'CLI / Antigravity Direct (VPS-2)',
        n_cron: 'Hermes Cron Scheduler (VPS-2)'
      };
      kv = [
        ['Channel', lblMap[nodeId]],
        ['Status layanan', nodeId === 'n_tg' ? (v1.tgBot || '--') : nodeId === 'n_wa' ? (v1.waBot || '--') : nodeId === 'n_cron' ? (hw.active ? 'gateway active' : (hw.state || 'inactive')) : 'ready'],
        ['Aktif di sesi ini', t.channel === chMap[nodeId] ? 'Ya (Trigger utama)' : 'Standby']
      ];
      if (nodeId === 'n_cron') {
        kv.push(['Job terjadwal', `${hw.activeJobs || 0} aktif / ${hw.totalJobs || 0} total`], ['Sedang jalan', String(hw.runningJobs || 0)]);
      }
    } else if (nodeId === 'n_prompt') {
      const engineName = t.engine === 'hermes' ? 'Hermes Worker' : (t.engine === 'opencode' ? 'OpenCode Agent' : (t.engine === 'claude' ? 'Claude Code' : 'AGY Agent'));
      kv = [['Sumber', t.channel], ['Engine', engineName], ['Sesi', t.id], ['Status', t.statusLabel]];
      items = [{ title: 'Instruksi / Job Prompt', text: t.prompt }];
    } else if (nodeId === 'n_term' || nodeId === 'n_vps1' || nodeId === 'n_vps2') {
      kv = [
        ['VPS-1 (rdev)', v1.reachable ? `SSH OK · tg:${v1.tgBot} · wa:${v1.waBot}` : 'Offline'],
        ['Terminal VPS-1 / VPS-2', `${v1.terminals || 0} / ${v2.terminals || 0} sesi`],
        ['AGY / Hermes / Browser (VPS-2)', `${v2.agyProcs || 0} / ${v2.hermesWorkers || 0} / ${v2.browserProcs || 0}`],
        ['Bridge SSH lintas node', t.vps1BridgeActive ? 'Sedang aktif' : 'Standby']
      ];
      items = (v2.activeCmds || []).map(c => ({ title: 'Proses aktif VPS-2', text: c }));
    } else if (nodeId === 'n_hermes') {
      kv = [
        ['Service', hw.active ? 'hermes-gateway active' : `inactive (${hw.state || '--'})`],
        ['PID / RAM', `${hw.pid || '--'} / ${hw.memMb || 0} MB`],
        ['Model Default', hw.model || '--'],
        ['Provider', hw.provider || '--'],
        ['Cron Jobs', `${hw.activeJobs || 0} aktif · ${hw.runningJobs || 0} jalan`]
      ];
      items = t.engine === 'hermes'
        ? (t.steps || []).slice(-6).reverse().map(s => ({ title: `${s.summary} [${s.status}]`, text: s.error || s.detail, err: s.status === 'error' }))
        : [{ title: 'Worker Background Ready', text: 'Menunggu jadwal cron atau trigger Hermes Agent di VPS-2.' }];
    } else if (nodeId === 'n_opencode') {
      const eng = S.data?.engines || {};
      const isOc = t.engine === 'opencode';
      kv = [
        ['Engine', 'OpenCode CLI (VPS-2)'],
        ['Status', isOc ? t.statusLabel : (eng.activeEngine === 'opencode' ? 'Default untuk chat' : 'Standby')],
        ['Model aktif', eng.models?.opencode || t.model],
        ['Proses', `${v2.opencodeProcs || 0} opencode run`],
        ['Sesi', t.id],
        ['Langkah / Token', `${t.stepCount} langkah · ${t.tokenStr}`],
        ['Durasi', t.status === 'running' ? fmtElapsed(t.startTimeIso, t.duration) : t.duration]
      ];
      items = isOc
        ? (t.steps || []).slice(-6).reverse().map(s => ({ title: `${s.summary} [${s.status}]`, text: s.error || s.detail, err: s.status === 'error' }))
        : [{ title: 'OpenCode Agent', text: 'Engine katalog OpenCode: opencode/* (free) dan openrouter/*. Pilih lewat .engine di WhatsApp.' }];
    } else if (nodeId === 'n_agy' || nodeId === 'n_model' || nodeId === 'n_acct' || nodeId === 'n_ctx' || nodeId === 'n_mem') {
      kv = [
        ['Model', t.model],
        ['Akun Aktif', `${t.account?.alias || '--'} (${t.account?.email || '--'})`],
        ['Skill / Memori', t.memSkillActive ? 'Aktif membaca/menulis skill atau rules' : 'Standard workspace context'],
        ['Fase', t.phase],
        ['Langkah / Token', `${t.stepCount} langkah · ${t.tokenStr}`],
        ['Durasi', t.status === 'running' ? fmtElapsed(t.startTimeIso, t.duration) : t.duration]
      ];
      items = (t.steps || []).slice(-6).reverse().map(s => ({
        title: `${s.summary} [${s.status}]`,
        text: s.error || s.detail,
        err: s.status === 'error'
      }));
    } else if (nodeId === 'n_out') {
      const destMap = { whatsapp: 'Bot WhatsApp', cron: 'Hermes Cron Output Log', cli: 'Terminal / CLI', telegram: 'Bot Telegram' };
      kv = [['Status Output', t.statusLabel], ['Tujuan', destMap[t.channel] || 'Bot Telegram']];
      items = [{ title: 'Cuplikan Hasil', text: t.responseSnippet }];
    } else if (nodeId === 'n_git') {
      const list = filterSteps('git');
      const gh = S.githubActions;
      const ghStatusStr = gh?.activeRun
        ? `1 Runner Aktif (${gh.activeRun.statusLabel})`
        : (gh?.latestRun ? `Runner Siap · Terakhir: ${gh.latestRun.statusLabel} (${gh.latestRun.durationFmt})` : 'Runner Siap (Idle)');
      kv = [
        ['Kategori', 'Git & GitHub Actions'],
        ['Status Cloud Runner', ghStatusStr],
        ['Total Eksekusi Task', String(t.counts?.git || 0)]
      ];
      items = list.length
        ? list.map(s => ({ title: `${s.summary} (${s.status})`, text: s.error || s.detail, err: s.status === 'error' }))
        : [{ title: 'GitHub Actions Remotion Runner', text: 'Terintegrasi langsung di Task Map ini. Pantau status runner dan jalankan cloud render di bawah.' }];

      $('inspBody').innerHTML = `
        <dl class="insp-kv">${kv.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <div class="insp-log">${items.map(it => `<div class="insp-item ${it.err ? 'err' : ''}"><strong>${esc(it.title)}</strong><span>${esc(it.text)}</span></div>`).join('')}</div>
        <button type="button" class="btn btn--primary" id="inspGhJumpBtn" style="margin-top:14px; width:100%">
          <svg class="i"><use href="#i-github"/></svg>
          <span>Buka Panel GitHub Actions ↓</span>
        </button>
      `;
      $('inspGhJumpBtn')?.addEventListener('click', () => {
        closeInspector();
        scrollToGitHubSection();
      });
      $('backdrop').classList.add('open');
      $('inspector').classList.add('open');
      $('inspector').setAttribute('aria-hidden', 'false');
      return;
    } else {
      const catObj = BRANCH_DEFS.find(([id]) => id === nodeId);
      const cat = catObj ? catObj[1] : 'terminal';
      const list = filterSteps(cat);
      kv = [['Kategori', cat], ['Total eksekusi', String(t.counts?.[cat] || 0)]];
      items = list.length
        ? list.map(s => ({ title: `${s.summary} (${s.status})`, text: s.error || s.detail, err: s.status === 'error' }))
        : [{ title: 'Belum dipakai pada tugas ini', text: 'Node dalam kondisi standby.' }];
    }

    $('inspBody').innerHTML = `
      <dl class="insp-kv">${kv.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      <div class="insp-log">${items.map(it => `<div class="insp-item ${it.err ? 'err' : ''}"><strong>${esc(it.title)}</strong><span>${esc(it.text)}</span></div>`).join('')}</div>
    `;
    $('backdrop').classList.add('open');
    $('inspector').classList.add('open');
    $('inspector').setAttribute('aria-hidden', 'false');
  }

  function closeInspector() {
    $('backdrop').classList.remove('open');
    $('inspector').classList.remove('open');
    $('inspector').setAttribute('aria-hidden', 'true');
  }
  $('backdrop').addEventListener('click', closeInspector);
  $('inspClose').addEventListener('click', closeInspector);
  addEventListener('keydown', e => { if (e.key === 'Escape') closeInspector(); });

  /* ---------- Pan / Pinch-Zoom / Fit ---------- */
  const applyTransform = () => {
    $('world').style.transform = `translate(${S.panX}px, ${S.panY}px) scale(${S.zoom})`;
  };
  function zoomAt(factor, cx, cy) {
    const next = Math.min(2.2, Math.max(0.22, S.zoom * factor));
    const ratio = next / S.zoom;
    S.panX = cx - (cx - S.panX) * ratio;
    S.panY = cy - (cy - S.panY) * ratio;
    S.zoom = next;
    applyTransform();
  }
  function fitCanvas() {
    const st = $('stage').getBoundingClientRect();
    if (!st.width || !st.height) return;
    const pad = 14;
    const scale = Math.min((st.width - pad * 2) / WORLD_W, (st.height - pad * 2) / WORLD_H, 1.05);
    S.zoom = Math.max(0.22, scale);
    S.panX = Math.max(8, (st.width - WORLD_W * S.zoom) / 2);
    S.panY = Math.max(8, (st.height - WORLD_H * S.zoom) / 2);
    applyTransform();
  }

  const stage = $('stage');
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid2 = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  stage.addEventListener('pointerdown', e => {
    S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pointers.size === 1) {
      S.didDrag = false;
      S.drag = { sx: e.clientX, sy: e.clientY, px: S.panX, py: S.panY };
      S.pinch = null;
    } else if (S.pointers.size === 2) {
      const [p1, p2] = [...S.pointers.values()];
      const r = stage.getBoundingClientRect();
      const m = mid2(p1, p2);
      S.drag = null;
      S.didDrag = true;
      S.pinch = { dist: Math.max(10, dist2(p1, p2)), zoom: S.zoom, panX: S.panX, panY: S.panY, mx: m.x - r.left, my: m.y - r.top };
    }
  });

  stage.addEventListener('pointermove', e => {
    if (!S.pointers.has(e.pointerId)) return;
    S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pointers.size === 2 && S.pinch) {
      const [p1, p2] = [...S.pointers.values()];
      const d = Math.max(10, dist2(p1, p2));
      const next = Math.min(2.2, Math.max(0.22, S.pinch.zoom * (d / S.pinch.dist)));
      const ratio = next / S.pinch.zoom;
      const r = stage.getBoundingClientRect();
      const m = mid2(p1, p2);
      const curMx = m.x - r.left, curMy = m.y - r.top;
      S.panX = curMx - (S.pinch.mx - S.pinch.panX) * ratio;
      S.panY = curMy - (S.pinch.my - S.pinch.panY) * ratio;
      S.zoom = next;
      applyTransform();
      return;
    }
    if (S.pointers.size === 1 && S.drag) {
      const dx = e.clientX - S.drag.sx, dy = e.clientY - S.drag.sy;
      if (Math.hypot(dx, dy) > 6) {
        S.didDrag = true;
        if (!stage.hasPointerCapture(e.pointerId)) {
          try { stage.setPointerCapture(e.pointerId); } catch (_) {}
        }
      }
      if (S.didDrag) {
        S.panX = S.drag.px + dx;
        S.panY = S.drag.py + dy;
        applyTransform();
      }
    }
  });

  const endPointer = e => {
    S.pointers.delete(e.pointerId);
    if (S.pointers.size === 1) {
      const [rem] = [...S.pointers.values()];
      S.drag = { sx: rem.x, sy: rem.y, px: S.panX, py: S.panY };
      S.pinch = null;
    } else if (S.pointers.size === 0) {
      S.drag = null;
      S.pinch = null;
      setTimeout(() => { S.didDrag = false; }, 40);
    }
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  $('zIn').addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(1.22, r.width / 2, r.height / 2);
  });
  $('zOut').addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    zoomAt(0.82, r.width / 2, r.height / 2);
  });
  $('zFit').addEventListener('click', fitCanvas);
  addEventListener('resize', fitCanvas);

  $('followBtn')?.setAttribute('aria-pressed', String(S.follow));
  $('followBtn')?.addEventListener('click', () => {
    S.follow = !S.follow;
    $('followBtn').setAttribute('aria-pressed', String(S.follow));
    if (S.follow && S.data?.activeTaskId) {
      S.activeId = S.data.activeTaskId;
      render();
    }
  });

  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
    S.view = b.dataset.view;
    document.querySelectorAll('[data-view]').forEach(x => x.setAttribute('aria-pressed', x === b));
    $('stage').classList.toggle('hidden', S.view !== 'canvas');
    $('zoomControls').style.display = S.view === 'canvas' ? 'inline-flex' : 'none';
    $('flowList').classList.toggle('active', S.view === 'flow');
    if (S.view === 'canvas') fitCanvas();
  }));

  /* ---------- Real-time SSE + fallback + 1s elapsed timer ---------- */
  function applyPayload(data) {
    if (!data) return;
    if (data.githubActions) {
      renderGitHubActions(data.githubActions);
    }
    if (!Array.isArray(data.tasks)) return;
    S.data = data;
    S.tasks = data.tasks;
    const runningTask = S.tasks.find(x => x.status === 'running');
    if (S.follow && runningTask) {
      S.activeId = runningTask.id;
    } else if (!S.activeId || !S.tasks.some(x => x.id === S.activeId)) {
      S.activeId = data.activeTaskId || S.tasks[0]?.id || null;
    }
    render();
  }

  function connectStream() {
    const badge = $('sseBadge');
    try {
      const es = new EventSource('/api/task-map/stream');
      S.es = es;
      es.onopen = () => {
        badge.className = 'live-pill is-live';
        badge.querySelector('span').textContent = 'SSE Live';
      };
      es.onmessage = e => {
        try { applyPayload(JSON.parse(e.data)); } catch (_) {}
      };
      es.onerror = () => {
        badge.className = 'live-pill off';
        badge.querySelector('span').textContent = 'Reconnecting';
      };
    } catch (_) {
      setInterval(async () => {
        try { const r = await fetch('/api/task-map'); applyPayload(await r.json()); } catch (_) {}
      }, 2000);
    }
  }

  setInterval(() => {
    const t = S.tasks.find(x => x.id === S.activeId);
    if (t && t.status === 'running' && t.startTimeIso) {
      $('mDuration').textContent = fmtElapsed(t.startTimeIso, t.duration);
    }
  }, 1000);

  /* ---------- Fullpage View Toggle ---------- */
  const fullPageBtn = $('fullPageBtn');
  const board = document.querySelector('.tm-board');

  function toggleFullPage(enable) {
    if (!board) return;
    const isFull = typeof enable === 'boolean' ? enable : !board.classList.contains('is-fullpage');
    if (isFull) {
      board.classList.add('is-fullpage');
      if (fullPageBtn) {
        fullPageBtn.classList.add('act');
        fullPageBtn.setAttribute('aria-pressed', 'true');
        fullPageBtn.innerHTML = '<svg class="i"><use href="#i-close"/></svg><span>Kecilkan</span>';
        fullPageBtn.title = 'Keluar dari Layar Penuh (Esc)';
      }
    } else {
      board.classList.remove('is-fullpage');
      if (fullPageBtn) {
        fullPageBtn.classList.remove('act');
        fullPageBtn.setAttribute('aria-pressed', 'false');
        fullPageBtn.innerHTML = '<svg class="i"><use href="#i-fullscreen"/></svg><span>Layar Penuh</span>';
        fullPageBtn.title = 'Mode Layar Penuh (Kanvas Luas)';
      }
    }
    setTimeout(fitCanvas, 60);
  }

  if (fullPageBtn) fullPageBtn.addEventListener('click', () => toggleFullPage());
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && board && board.classList.contains('is-fullpage')) {
      toggleFullPage(false);
    }
  });

  /* ---------- Global maskable IP listener ---------- */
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

  /* ---------- Toast notification ---------- */
  let toastTimer = null;
  function toast(msg, ok = true) {
    const t = $('toast');
    if (!t) return;
    t.querySelector('span').textContent = msg;
    t.className = `toast on ${ok ? 'ok' : 'err'}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, 3200);
  }

  /* ---------- Scroll to GitHub Actions Section ---------- */
  function scrollToGitHubSection() {
    const el = $('githubSection');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.add('highlight');
    setTimeout(() => el.classList.remove('highlight'), 1800);
  }

  $('navGhBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    scrollToGitHubSection();
  });
  $('dockGhBtn')?.addEventListener('click', (e) => {
    e.preventDefault();
    scrollToGitHubSection();
  });

  /* ---------- GitHub Actions Renderer ---------- */
  function renderGitHubActions(gh) {
    if (!gh) return;
    S.githubActions = gh;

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

    const body = $('ghRunsBody');
    if (body) {
      const runs = gh.runs || [];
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

  /* ---------- GitHub Actions Controls (Dispatch, Refresh, Cancel) ---------- */
  async function fetchGhActionsStatus() {
    try {
      const r = await fetch('/api/github-actions');
      const j = await r.json();
      if (j) renderGitHubActions(j);
    } catch (_) {}
  }

  function initGitHubActionsControls() {
    $('ghRefreshBtn')?.addEventListener('click', async () => {
      const b = $('ghRefreshBtn'); b.disabled = true; b.classList.add('is-busy');
      try {
        const r = await fetch('/api/github-actions/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo: 'rhteaster-ui/remotion-runner' })
        });
        const j = await r.json();
        if (j.ok && j.data) {
          renderGitHubActions(j.data);
          toast('Status GitHub Actions disinkronkan');
        }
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
          fetchGhActionsStatus();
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
      if (!confirm(`Batalkan workflow run #${runId} di GitHub Cloud?`)) return;
      const b = $('ghCancelBtn'); b.disabled = true;
      try {
        const r = await fetch('/api/github-actions/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo: 'rhteaster-ui/remotion-runner', runId })
        });
        const res = await r.json();
        if (res.ok) {
          toast(`Run #${runId} berhasil dibatalkan`);
          fetchGhActionsStatus();
        } else {
          throw new Error(res.error || 'Gagal membatalkan');
        }
      } catch (err) {
        toast(err.message || 'Gagal membatalkan run', false);
      } finally {
        b.disabled = false;
      }
    });
  }

  fitCanvas();
  connectStream();
  initGitHubActionsControls();
  fetchGhActionsStatus();
})();
