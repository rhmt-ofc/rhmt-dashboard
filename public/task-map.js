(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cut = (s, n) => { const t = String(s || '').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

  const S = {
    data: null,
    tasks: [],
    activeId: null,
    view: 'canvas',
    zoom: 1,
    panX: 0,
    panY: 0,
    pointers: new Map(),
    drag: null,
    pinch: null,
    didDrag: false,
    es: null
  };

  /* ---------- Spatial layout of n8n world (1280 x 530) ---------- */
  const NODES = {
    n_tg:     { x: 28,   y: 112, w: 136, h: 86,  kind: 'trigger', ico: 'i-tg',     img: './tg-official.svg',     title: 'Bot Telegram' },
    n_wa:     { x: 28,   y: 268, w: 136, h: 86,  kind: 'trigger', ico: 'i-wa',     img: './wa-official.svg',     title: 'Bot WhatsApp' },
    n_prompt: { x: 224,  y: 190, w: 136, h: 86,  kind: 'std',     ico: 'i-prompt', title: 'Prompt' },
    n_term:   { x: 412,  y: 190, w: 136, h: 86,  kind: 'std',     ico: 'i-term',   img: './termux-official.svg', title: 'Terminal' },
    n_vps1:   { x: 604,  y: 102, w: 138, h: 86,  kind: 'std',     ico: 'i-vps',    title: 'VPS-1 · rdev' },
    n_vps2:   { x: 604,  y: 278, w: 138, h: 86,  kind: 'std',     ico: 'i-vps',    title: 'VPS-2 · worker' },
    n_agy:    { x: 800,  y: 184, w: 236, h: 102, kind: 'wide',    ico: 'i-agy',    img: './agy-official.png', title: 'AGY Agent' },
    n_model:  { x: 774,  y: 382, w: 74,  h: 74,  kind: 'circle',  ico: 'i-model',  title: 'Model' },
    n_acct:   { x: 881,  y: 382, w: 74,  h: 74,  kind: 'circle',  ico: 'i-acct',   title: 'Akun' },
    n_ctx:    { x: 988,  y: 382, w: 74,  h: 74,  kind: 'circle',  ico: 'i-ctx',    title: 'Konteks' },
    n_code:   { x: 1110, y: 34,  w: 144, h: 76,  kind: 'std',     ico: 'i-code',   title: 'Code / Files' },
    n_search: { x: 1110, y: 126, w: 144, h: 76,  kind: 'std',     ico: 'i-search', title: 'Search Web' },
    n_bash:   { x: 1110, y: 218, w: 144, h: 76,  kind: 'std',     ico: 'i-bash',   title: 'Bash / VPS-2' },
    n_sub:    { x: 1110, y: 310, w: 144, h: 76,  kind: 'std',     ico: 'i-sub',    title: 'Subagen' },
    n_out:    { x: 1110, y: 418, w: 144, h: 82,  kind: 'std',     ico: 'i-out',    title: 'Output' }
  };

  function rightPort(n) { return [n.x + n.w, n.y + n.h / 2]; }
  function leftPort(n)  { return [n.x, n.y + n.h / 2]; }
  function bezierH(a, b) {
    const dx = Math.max(36, Math.abs(b[0] - a[0]) * 0.5);
    return `M ${a[0]} ${a[1]} C ${a[0] + dx} ${a[1]}, ${b[0] - dx} ${b[1]}, ${b[0]} ${b[1]}`;
  }
  function bezierV(a, b) {
    const dy = Math.max(24, Math.abs(b[1] - a[1]) * 0.5);
    return `M ${a[0]} ${a[1]} C ${a[0]} ${a[1] + dy}, ${b[0]} ${b[1] - dy}, ${b[0]} ${b[1]}`;
  }

  function computeNodeStates(t, cluster) {
    const v1 = cluster?.vps1 || {};
    const v2 = cluster?.vps2 || {};
    const run = t.status === 'running';
    const err = t.status === 'error';
    const isWa = t.channel === 'whatsapp';
    const isTg = !isWa;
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
    const waOnline = v1.waBot === 'online';
    const tgState = isTg
      ? (run && t.phase === 'ingress' ? { cls: 'st-running', badge: ['run', 'INPUT'] } : { cls: 'st-done', badge: ['ok', tgOnline ? 'ONLINE' : 'TG'] })
      : { cls: tgOnline ? 'st-cool' : 'st-off', badge: [tgOnline ? 'cool' : 'off', tgOnline ? 'ONLINE' : 'OFF'] };

    const waState = isWa
      ? (run && t.phase === 'ingress' ? { cls: 'st-running', badge: ['run', 'INPUT'] } : { cls: 'st-done', badge: ['ok', 'WA'] })
      : { cls: waOnline ? 'st-cool' : 'st-off', badge: [waOnline ? 'cool' : 'off', waOnline ? 'ONLINE' : 'MATI'] };

    const termLive = run && (act.has('terminal') || t.phase === 'ingress');
    const v1Bridge = Boolean(t.vps1BridgeActive || (run && t.phase === 'ingress'));
    const codeSt = toolState('code', c.code || 0);
    const searchSt = toolState('search', c.search || 0);
    const bashSt = toolState('terminal', c.terminal || 0);
    const subSt = toolState('subagent', c.subagent || 0);

    const outState = run
      ? { cls: 'st-off', badge: ['off', 'menunggu'], edge: 'off' }
      : (err ? { cls: 'st-err', badge: ['err', 'GAGAL'], edge: 'err' } : { cls: 'st-done', badge: ['ok', 'SENT'], edge: 'done' });

    return {
      isTg, isWa, run, err, tgOnline, waOnline, v1Bridge,
      nodes: {
        n_tg:     { ...tgState, sub: tgOnline ? 'tg-bot · rdev' : 'gateway tg', hit: isTg },
        n_wa:     { ...waState, sub: waOnline ? 'wa-bot · aktif' : 'wa-bot · mati', hit: isWa },
        n_prompt: { cls: run && t.phase === 'ingress' ? 'st-running' : 'st-done', badge: [run && t.phase === 'ingress' ? 'run' : 'ok', isWa ? 'via WA' : 'via TG'], sub: cut(t.prompt, 18) },
        n_term:   { cls: termLive ? 'st-running' : 'st-done', badge: [termLive ? 'run' : 'ok', `${(v1.terminals || 0) + (v2.terminals || 0)} tty`], sub: termLive ? 'ssh / shell aktif' : 'Termux · SSH' },
        n_vps1:   { cls: v1Bridge ? 'st-running' : (v1.reachable ? 'st-cool' : 'st-off'), badge: [v1Bridge ? 'run' : (v1.reachable ? 'cool' : 'err'), v1.reachable ? 'SSH OK' : 'OFF'], sub: v1.reachable ? `tg:${v1.tgBot} wa:${v1.waBot}` : 'rdev unreachable' },
        n_vps2:   { cls: run ? 'st-running' : 'st-done', badge: [run ? 'run' : 'ok', `${v2.agyProcs || (run ? 1 : 0)} agy`], sub: '168.144.101.145' },
        n_agy:    {
          cls: run ? 'st-running' : (err ? 'st-err' : 'st-done'),
          badge: [run ? 'run' : (err ? 'err' : 'ok'), run ? (t.phase === 'thinking' ? 'THINKING' : 'WORKING') : (err ? 'ERROR' : 'DONE')],
          sub: run ? (act.size ? `tool: ${[...act].join(', ')}` : 'menyusun langkah…') : `${t.stepCount} langkah · ${t.duration}`
        },
        n_model:  { cls: run ? 'st-cool' : 'st-done', sub: cut(t.model, 17) },
        n_acct:   { cls: 'st-cool', sub: t.account?.alias || '--' },
        n_ctx:    { cls: run ? 'st-running' : 'st-done', sub: `${t.stepCount} step · ${t.tokenStr}` },
        n_code:   { ...codeSt, sub: lastStepOf('code') ? cut(lastStepOf('code').summary, 18) : 'baca / tulis / edit' },
        n_search: { ...searchSt, sub: lastStepOf('search') ? cut(lastStepOf('search').summary, 18) : 'riset web' },
        n_bash:   { ...bashSt, sub: lastStepOf('terminal') ? cut(lastStepOf('terminal').summary, 18) : 'bash · pm2 · test' },
        n_sub:    { ...subSt, sub: lastStepOf('subagent') ? cut(lastStepOf('subagent').summary, 18) : 'delegasi subagen' },
        n_out:    { ...outState, sub: isWa ? '-> Bot WhatsApp' : '-> Bot Telegram' }
      },
      edges: [
        { id: 'e_tg_p',   d: bezierH(rightPort(NODES.n_tg), leftPort(NODES.n_prompt)), st: isTg ? (run ? 'active' : 'done') : 'off' },
        { id: 'e_wa_p',   d: bezierH(rightPort(NODES.n_wa), leftPort(NODES.n_prompt)), st: isWa ? (run ? 'active' : 'done') : 'off' },
        { id: 'e_p_t',    d: bezierH(rightPort(NODES.n_prompt), leftPort(NODES.n_term)), st: run ? 'active' : 'done' },
        { id: 'e_t_v1',   d: bezierH(rightPort(NODES.n_term), leftPort(NODES.n_vps1)), st: v1Bridge ? 'active' : (v1.reachable ? 'done' : 'off') },
        { id: 'e_t_v2',   d: bezierH(rightPort(NODES.n_term), leftPort(NODES.n_vps2)), st: run ? 'active' : 'done' },
        { id: 'e_v1_v2',  d: bezierV([NODES.n_vps1.x + NODES.n_vps1.w / 2, NODES.n_vps1.y + NODES.n_vps1.h], [NODES.n_vps2.x + NODES.n_vps2.w / 2, NODES.n_vps2.y]), st: v1Bridge ? 'active-cool' : (v1.reachable ? 'done' : 'off'), bidi: true, label: 'SSH ↔' },
        { id: 'e_v2_agy', d: bezierH(rightPort(NODES.n_vps2), leftPort(NODES.n_agy)), st: run ? 'active' : 'done' },
        // Bottom dashed sub-ports from AGY Agent
        { id: 'e_m',      d: bezierV([NODES.n_agy.x + 38,  NODES.n_agy.y + NODES.n_agy.h], [NODES.n_model.x + 37, NODES.n_model.y]), st: run ? 'active-cool' : 'done', dash: true },
        { id: 'e_a',      d: bezierV([NODES.n_agy.x + 118, NODES.n_agy.y + NODES.n_agy.h], [NODES.n_acct.x + 37,  NODES.n_acct.y]),  st: 'done', dash: true },
        { id: 'e_c',      d: bezierV([NODES.n_agy.x + 198, NODES.n_agy.y + NODES.n_agy.h], [NODES.n_ctx.x + 37,   NODES.n_ctx.y]),   st: run ? 'active' : 'done', dash: true },
        // Branches to tools + output
        { id: 'e_code',   d: bezierH(rightPort(NODES.n_agy), leftPort(NODES.n_code)),   st: codeSt.edge },
        { id: 'e_search', d: bezierH(rightPort(NODES.n_agy), leftPort(NODES.n_search)), st: searchSt.edge },
        { id: 'e_bash',   d: bezierH(rightPort(NODES.n_agy), leftPort(NODES.n_bash)),   st: bashSt.edge },
        { id: 'e_sub',    d: bezierH(rightPort(NODES.n_agy), leftPort(NODES.n_sub)),    st: subSt.edge },
        { id: 'e_out',    d: bezierH(rightPort(NODES.n_agy), leftPort(NODES.n_out)),    st: outState.edge }
      ]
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
        extra = `<rect class="edge-tag-bg ${active ? 'active' : ''}" x="641" y="230" width="64" height="20" rx="6"></rect><text class="edge-tag ${active ? 'active' : ''}" x="673" y="244">${esc(e.label)}</text>`;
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
      const ports = cfg.kind === 'wide' ? `<div class="agy-ports"><span>Model</span><span>Akun</span><span>Konteks</span></div>` : '';
      const icoHtml = cfg.img
        ? `<img src="${cfg.img}" alt="" width="22" height="22" class="node-logo" decoding="async" />`
        : `<svg class="i"><use href="#${cfg.ico}"/></svg>`;
      return `
        <button type="button" class="node ${cfg.kind === 'trigger' ? 'node--trigger' : ''} ${cfg.kind === 'wide' ? 'node--wide' : ''} ${stCls}" data-node="${id}" style="left:${cfg.x}px;top:${cfg.y}px;width:${cfg.w}px;height:${cfg.h}px">
          ${bolt}${badge}
          <div class="node-top">
            <span class="node-ico">${icoHtml}</span>
            <div style="min-width:0">
              <div class="node-title">${esc(cfg.title)}</div>
              <div class="node-sub">${esc(info.sub || '')}</div>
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
    const order = ['n_tg', 'n_wa', 'n_prompt', 'n_term', 'n_vps1', 'n_vps2', 'n_agy', 'n_model', 'n_acct', 'n_code', 'n_search', 'n_bash', 'n_sub', 'n_out'];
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
    $('sessionMeta').textContent = `sesi: ${t.shortId} · ${t.channel.toUpperCase()}`;

    $('taskRail').innerHTML = S.tasks.map(x => `
      <button type="button" class="tm-tab ${x.id === t.id ? 'on' : ''}" data-tid="${esc(x.id)}">
        <span class="dot ${esc(x.status)}"></span><span>${esc(x.title)}</span>
      </button>
    `).join('');
    $('taskRail').querySelectorAll('[data-tid]').forEach(b => b.addEventListener('click', () => {
      S.activeId = b.dataset.tid; render();
    }));

    $('mPrompt').textContent = t.prompt;
    $('mStatus').textContent = t.statusLabel;
    $('mStatus').className = `tm-v ${t.status}`;
    $('mSteps').textContent = t.stepCount;
    $('mDuration').textContent = t.duration;
    $('mToken').textContent = t.tokenStr;

    const st = computeNodeStates(t, S.data?.cluster);
    renderCanvas(t, st);
    renderFlowList(t, st);
  }

  /* ---------- Inspector Drawer ---------- */
  function openInspector(nodeId) {
    const t = S.tasks.find(x => x.id === S.activeId);
    const cl = S.data?.cluster || {};
    const v1 = cl.vps1 || {}, v2 = cl.vps2 || {};
    if (!t) return;
    const cfg = NODES[nodeId];
    $('inspTitle').textContent = cfg ? cfg.title : 'Detail Node';

    let kv = [], items = [];
    const filterSteps = cat => (t.steps || []).filter(s => s.category === cat).slice().reverse();

    if (nodeId === 'n_tg' || nodeId === 'n_wa') {
      kv = [
        ['Channel', nodeId === 'n_tg' ? 'Telegram (tg-bot)' : 'WhatsApp (wa-bot)'],
        ['Status PM2 VPS-1', nodeId === 'n_tg' ? (v1.tgBot || '--') : (v1.waBot || '--')],
        ['Host', 'rdev (43.133.155.156)'],
        ['Aktif di sesi ini', (nodeId === 'n_tg' && t.channel === 'telegram') || (nodeId === 'n_wa' && t.channel === 'whatsapp') ? 'Ya (Trigger utama)' : 'Standby']
      ];
    } else if (nodeId === 'n_prompt') {
      kv = [['Sumber', t.channel], ['Sesi', t.id], ['Status', t.statusLabel]];
      items = [{ title: 'Instruksi Tuan Rahmat', text: t.prompt }];
    } else if (nodeId === 'n_term' || nodeId === 'n_vps1' || nodeId === 'n_vps2') {
      kv = [
        ['VPS-1 (rdev)', v1.reachable ? `SSH OK · tg:${v1.tgBot} · wa:${v1.waBot}` : 'Offline'],
        ['Terminal VPS-1 / VPS-2', `${v1.terminals || 0} / ${v2.terminals || 0} sesi`],
        ['Proses AGY aktif (VPS-2)', `${v2.agyProcs || 0} berjalan`],
        ['Bridge SSH lintas node', t.vps1BridgeActive ? 'Sedang aktif' : 'Standby']
      ];
      items = (v2.activeCmds || []).map(c => ({ title: 'Proses aktif VPS-2', text: c }));
    } else if (nodeId === 'n_agy' || nodeId === 'n_model' || nodeId === 'n_acct' || nodeId === 'n_ctx') {
      kv = [
        ['Model', t.model],
        ['Akun Aktif', `${t.account?.alias || '--'} (${t.account?.email || '--'})`],
        ['Fase', t.phase],
        ['Langkah / Token', `${t.stepCount} langkah · ${t.tokenStr}`],
        ['Durasi', t.duration]
      ];
      items = (t.steps || []).slice(-6).reverse().map(s => ({
        title: `${s.summary} [${s.status}]`,
        text: s.error || s.detail,
        err: s.status === 'error'
      }));
    } else if (nodeId === 'n_out') {
      kv = [['Status Output', t.statusLabel], ['Tujuan', t.channel === 'whatsapp' ? 'Bot WhatsApp' : 'Bot Telegram']];
      items = [{ title: 'Cuplikan Balasan', text: t.responseSnippet }];
    } else {
      const catMap = { n_code: 'code', n_search: 'search', n_bash: 'terminal', n_sub: 'subagent' };
      const cat = catMap[nodeId] || 'terminal';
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
    const next = Math.min(2.2, Math.max(0.25, S.zoom * factor));
    const ratio = next / S.zoom;
    S.panX = cx - (cx - S.panX) * ratio;
    S.panY = cy - (cy - S.panY) * ratio;
    S.zoom = next;
    applyTransform();
  }
  function fitCanvas() {
    const st = $('stage').getBoundingClientRect();
    if (!st.width || !st.height) return;
    const pad = 16;
    const scale = Math.min((st.width - pad * 2) / 1280, (st.height - pad * 2) / 530, 1.05);
    S.zoom = Math.max(0.26, scale);
    S.panX = Math.max(8, (st.width - 1280 * S.zoom) / 2);
    S.panY = Math.max(8, (st.height - 530 * S.zoom) / 2);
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
      const next = Math.min(2.2, Math.max(0.25, S.pinch.zoom * (d / S.pinch.dist)));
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

  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
    S.view = b.dataset.view;
    document.querySelectorAll('[data-view]').forEach(x => x.setAttribute('aria-pressed', x === b));
    $('stage').classList.toggle('hidden', S.view !== 'canvas');
    $('zoomControls').style.display = S.view === 'canvas' ? 'inline-flex' : 'none';
    $('flowList').classList.toggle('active', S.view === 'flow');
    if (S.view === 'canvas') fitCanvas();
  }));

  /* ---------- Real-time SSE + fallback ---------- */
  function applyPayload(data) {
    if (!data || !Array.isArray(data.tasks)) return;
    S.data = data;
    S.tasks = data.tasks;
    if (!S.activeId || !S.tasks.some(x => x.id === S.activeId)) {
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

  fitCanvas();
  connectStream();
})();
