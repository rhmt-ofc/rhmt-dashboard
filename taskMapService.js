const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { EventEmitter } = require('events');
const { getQuotaSnapshot } = require('./quotaService');

let getGitHubActionsSnapshot = null;
let subscribeGitHubActions = null;
try {
  ({ getGitHubActionsSnapshot, subscribeGitHubActions } = require('./githubActionsService'));
} catch (_) {}

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_) {}

const execFileAsync = promisify(execFile);
const BRAIN_DIR = '/root/.gemini/antigravity-cli/brain';
const CLAUDE_PROJECTS_DIR = '/root/.claude/projects/-root';
const HERMES_HOME = '/root/.hermes';
const HERMES_CRON_DIR = path.join(HERMES_HOME, 'cron');
const HERMES_JOBS_FILE = path.join(HERMES_CRON_DIR, 'jobs.json');
const HERMES_EXEC_DB = path.join(HERMES_CRON_DIR, 'executions.db');
const HERMES_OUTPUT_DIR = path.join(HERMES_CRON_DIR, 'output');
const HERMES_GATEWAY_LOG = path.join(HERMES_HOME, 'logs', 'gateway.log');

const taskMapEvents = new EventEmitter();
taskMapEvents.setMaxListeners(50);

let liveCluster = {
  vps1: {
    reachable: false,
    tgBot: 'unknown',
    waBot: 'unknown',
    router: 'unknown',
    terminals: 0,
    updatedAt: null
  },
  vps2: {
    agyProcs: 0,
    opencodeProcs: 0,
    hermesWorkers: 0,
    browserProcs: 0,
    terminals: 0,
    activeCmds: [],
    updatedAt: null
  },
  hermes: {
    active: false,
    state: 'unknown',
    subState: 'unknown',
    pid: null,
    memMb: 0,
    uptimeSec: 0,
    model: 'nvidia/nemotron-3.5-lightning:free',
    provider: 'openrouter',
    activeJobs: 0,
    totalJobs: 0,
    runningJobs: 0,
    lastRunAt: null,
    lastStatus: null,
    updatedAt: null
  }
};

let localProbeTimer = null;
let vps1ProbeTimer = null;
let watchTimer = null;
let fsWatchDebounce = null;
let lastDigest = '';
const activeWatchers = new Map();

const ENGINE_STATE_FILE = '/root/wa2shell/session/engine_state.json';
const ENGINE_FALLBACK = {
  activeEngine: 'agy',
  models: {
    agy: 'gemini-3.8-flash-high',
    opencode: 'openrouter/nvidia/nemotron-3.5-lightning:free',
    hermes: 'nvidia/nemotron-3.5-lightning:free'
  }
};

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function readEngineSnapshot() {
  const data = readJsonSafe(ENGINE_STATE_FILE);
  if (!data || typeof data !== 'object') {
    return { ...ENGINE_FALLBACK, updatedAt: null };
  }
  return {
    activeEngine: ['agy', 'opencode', 'hermes'].includes(data.activeEngine) ? data.activeEngine : 'agy',
    models: { ...ENGINE_FALLBACK.models, ...(data.models || {}) },
    updatedAt: data.updatedAt || null
  };
}

function getHermesConfigSummary() {
  let model = 'nvidia/nemotron-3.5-lightning:free';
  let provider = 'openrouter';
  try {
    const cfgPath = path.join(HERMES_HOME, 'config.yaml');
    if (fs.existsSync(cfgPath)) {
      const txt = fs.readFileSync(cfgPath, 'utf8');
      const mDef = txt.match(/^\s*default:\s*["']?([^"'\n#]+)/m);
      const mProv = txt.match(/^\s*provider:\s*["']?([^"'\n#]+)/m);
      if (mDef && mDef[1]) model = mDef[1].trim();
      if (mProv && mProv[1]) provider = mProv[1].trim();
    }
  } catch (_) {}
  return { model, provider };
}

async function probeLocalProcesses() {
  try {
    const [psRes, sysRes] = await Promise.all([
      execFileAsync('bash', [
        '-lc',
        'who 2>/dev/null | wc -l; echo "---"; ps -eo pid,comm,args --no-headers | grep -E "agy -p|opencode run|hermes|systemd-run|playwright|chromium|google-chrome|verify_|wa2shell" | grep -v grep | head -n 20'
      ], { timeout: 2500, encoding: 'utf8' }).catch(() => ({ stdout: '0\n---\n' })),
      execFileAsync('systemctl', [
        'show', 'hermes-gateway',
        '--property=MainPID,ActiveState,SubState,MemoryCurrent,ActiveEnterTimestampMonotonic',
        '--no-pager'
      ], { timeout: 2500, encoding: 'utf8' }).catch(() => ({ stdout: '' }))
    ]);

    const [termRaw, procsRaw = ''] = (psRes.stdout || '').split('---');
    const lines = procsRaw.trim().split('\n').filter(Boolean);
    const agyCount = lines.filter(l => /\bagy\s+-p\b/.test(l)).length;
    const opencodeCount = lines.filter(l => /\bopencode\s+run\b/.test(l)).length;
    const browserCount = lines.filter(l => /playwright|chromium|google-chrome/i.test(l)).length;
    const hermesWorkerCount = lines.filter(l => /hermes-worker|hermes\s+cron|systemd-run.*hermes/i.test(l)).length;

    const waBotCount = lines.filter(l => /wa2shell|wa-bot/i.test(l)).length;

    liveCluster.vps2 = {
      agyProcs: agyCount,
      opencodeProcs: opencodeCount,
      hermesWorkers: hermesWorkerCount,
      browserProcs: browserCount,
      waBot: waBotCount > 0 ? 'online' : 'stopped',
      terminals: parseInt((termRaw || '0').trim(), 10) || 0,
      activeCmds: lines.slice(0, 6).map(l => l.trim().slice(0, 96)),
      updatedAt: new Date().toISOString()
    };

    // Parse systemd hermes-gateway state
    const props = {};
    for (const row of (sysRes.stdout || '').split('\n')) {
      const idx = row.indexOf('=');
      if (idx > 0) props[row.slice(0, idx).trim()] = row.slice(idx + 1).trim();
    }
    const pid = Number(props.MainPID) || null;
    const active = props.ActiveState === 'active';
    const memBytes = Number(props.MemoryCurrent);
    const memMb = Number.isFinite(memBytes) && memBytes > 0 && memBytes < 1e13
      ? Math.round(memBytes / 1024 / 1024)
      : 0;

    let uptimeSec = 0;
    if (active && pid) {
      try {
        const stat = fs.statSync(`/proc/${pid}`);
        uptimeSec = Math.max(0, Math.round((Date.now() - stat.ctimeMs) / 1000));
      } catch (_) {}
    }

    const cfg = getHermesConfigSummary();
    const cronSummary = readHermesCronSummary();

    liveCluster.hermes = {
      active,
      state: props.ActiveState || 'inactive',
      subState: props.SubState || 'dead',
      pid: active ? pid : null,
      memMb,
      uptimeSec,
      model: cfg.model,
      provider: cfg.provider,
      activeJobs: cronSummary.activeJobs,
      totalJobs: cronSummary.totalJobs,
      runningJobs: cronSummary.runningJobs,
      lastRunAt: cronSummary.lastRunAt,
      lastStatus: cronSummary.lastStatus,
      updatedAt: new Date().toISOString()
    };
  } catch (_) {}
}

async function probeVps1Cluster() {
  try {
    const remoteCmd = [
      'who 2>/dev/null | wc -l',
      'echo "---"',
      'pm2 jlist 2>/dev/null || echo "[]"'
    ].join('; ');
    const { stdout } = await execFileAsync(
      'ssh',
      ['-o', 'ConnectTimeout=2', '-o', 'BatchMode=yes', 'vps1', remoteCmd],
      { timeout: 4000, encoding: 'utf8' }
    );
    const [termRaw, pm2Raw = '[]'] = stdout.split('---');
    let tgBot = 'unknown', waBot = 'unknown', router = 'unknown';
    try {
      const list = JSON.parse(pm2Raw.trim());
      for (const p of list) {
        const st = p.pm2_env?.status || 'unknown';
        if (p.name === 'tg-bot') tgBot = st;
        else if (p.name === 'wa-bot') waBot = st;
        else if (p.name === '9router') router = st;
      }
    } catch (_) {}
    liveCluster.vps1 = {
      reachable: true,
      tgBot,
      waBot,
      router,
      terminals: parseInt((termRaw || '0').trim(), 10) || 0,
      updatedAt: new Date().toISOString()
    };
  } catch (_) {
    liveCluster.vps1 = {
      ...liveCluster.vps1,
      reachable: false,
      updatedAt: new Date().toISOString()
    };
  }
}

function scheduleImmediateEmit() {
  if (taskMapEvents.listenerCount('update') === 0) return;
  if (fsWatchDebounce) return;
  fsWatchDebounce = setTimeout(() => {
    fsWatchDebounce = null;
    emitIfChanged();
  }, 180);
}

function emitIfChanged(force = false) {
  if (taskMapEvents.listenerCount('update') === 0) return;
  try {
    const data = getTaskMapData();
    const digest = JSON.stringify({
      activeTaskId: data.activeTaskId,
      cluster: {
        vps1: data.cluster?.vps1,
        vps2: {
          agyProcs: data.cluster?.vps2?.agyProcs,
          opencodeProcs: data.cluster?.vps2?.opencodeProcs,
          hermesWorkers: data.cluster?.vps2?.hermesWorkers,
          browserProcs: data.cluster?.vps2?.browserProcs,
          terminals: data.cluster?.vps2?.terminals,
          activeCmds: data.cluster?.vps2?.activeCmds
        },
        hermes: {
          active: data.cluster?.hermes?.active,
          pid: data.cluster?.hermes?.pid,
          runningJobs: data.cluster?.hermes?.runningJobs,
          totalJobs: data.cluster?.hermes?.totalJobs,
          lastRunAt: data.cluster?.hermes?.lastRunAt
        }
      },
      engines: data.engines,
      tasks: data.tasks.map(t => [
        t.id, t.status, t.phase, t.stepCount, t.activeTools,
        t.errorTools, t.memSkillActive, t.lastUpdated, t.responseSnippet
      ])
    });
    if (force || digest !== lastDigest) {
      lastDigest = digest;
      taskMapEvents.emit('update', data);
    }
  } catch (_) {}
}

function ensureWatcher(key, targetPath) {
  if (activeWatchers.has(key) || !fs.existsSync(targetPath)) return;
  try {
    const w = fs.watch(targetPath, { persistent: false }, () => {
      scheduleImmediateEmit();
    });
    w.on('error', () => {
      activeWatchers.delete(key);
      try { w.close(); } catch (_) {}
    });
    activeWatchers.set(key, w);
  } catch (_) {}
}

function syncTranscriptWatchers() {
  ensureWatcher('brain-root', BRAIN_DIR);
  ensureWatcher('hermes-cron', HERMES_CRON_DIR);
  ensureWatcher('hermes-gw-log', path.dirname(HERMES_GATEWAY_LOG));
  try {
    if (!fs.existsSync(BRAIN_DIR)) return;
    const dirs = fs.readdirSync(BRAIN_DIR)
      .map(d => {
        const logDir = path.join(BRAIN_DIR, d, '.system_generated', 'logs');
        try {
          const st = fs.statSync(logDir);
          return { id: d, logDir, mtime: st.mtimeMs };
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 6);

    const keepKeys = new Set(['brain-root', 'hermes-cron', 'hermes-gw-log', ...dirs.map(d => `sess-${d.id}`)]);
    for (const [k, w] of activeWatchers.entries()) {
      if (!keepKeys.has(k)) {
        try { w.close(); } catch (_) {}
        activeWatchers.delete(k);
      }
    }
    for (const d of dirs) {
      ensureWatcher(`sess-${d.id}`, d.logDir);
    }
  } catch (_) {}
}

function startTaskMapMonitor() {
  if (!localProbeTimer) {
    probeLocalProcesses().then(() => emitIfChanged());
    syncTranscriptWatchers();
    localProbeTimer = setInterval(async () => {
      await probeLocalProcesses();
      syncTranscriptWatchers();
      emitIfChanged();
    }, 2000);
    localProbeTimer.unref();
  }
  if (!vps1ProbeTimer) {
    probeVps1Cluster().then(() => emitIfChanged());
    vps1ProbeTimer = setInterval(async () => {
      await probeVps1Cluster();
      emitIfChanged();
    }, 5000);
    vps1ProbeTimer.unref();
  }
  if (!watchTimer) {
    watchTimer = setInterval(() => {
      if (taskMapEvents.listenerCount('update') === 0) return;
      emitIfChanged();
    }, 750);
    watchTimer.unref();
  }
}

const WA_SESSION_CACHE = new Set();
let lastWaSessCheck = 0;

function getKnownWaSessions() {
  const now = Date.now();
  if (now - lastWaSessCheck < 3000) return WA_SESSION_CACHE;
  lastWaSessCheck = now;
  WA_SESSION_CACHE.clear();

  const files = [
    '/root/wa2shell/session/agy_sessions.json',
    '/root/wa2shell/data/sessions.json',
    '/root/setup-bot-agen/data/sessions.json',
    '/root/rhteaster-toolkit/data/sessions.json'
  ];
  for (const fp of files) {
    if (!fs.existsSync(fp)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Array.isArray(data)) {
        for (const item of data) {
          if (item?.conversationId) WA_SESSION_CACHE.add(item.conversationId);
          if (item?.id) WA_SESSION_CACHE.add(item.id);
        }
      } else if (typeof data === 'object' && data !== null) {
        for (const v of Object.values(data)) {
          if (typeof v === 'string') WA_SESSION_CACHE.add(v);
          if (v?.conversationId) WA_SESSION_CACHE.add(v.conversationId);
        }
      }
    } catch (_) {}
  }
  return WA_SESSION_CACHE;
}

function detectChannel(rawContent, sessId = '') {
  const s = String(rawContent || '');
  if (/\[WhatsApp|s\.whatsapp\.net|dari WhatsApp|wa-bot|wa-agent-bot|wa2shell|WhatsApp/i.test(s)) return 'whatsapp';
  if (sessId && getKnownWaSessions().has(sessId)) return 'whatsapp';
  if (/rhmt_ofc|tg-agent-bot|Telegram/i.test(s)) return 'telegram';
  return 'cli';
}

function cleanPromptText(raw) {
  if (!raw) return 'Tugas Otomasi Agency';
  let text = String(raw);

  text = text.replace(/<\/USER_REQUEST>[\s\S]*$/g, '').replace(/<ADDITIONAL_METADATA>[\s\S]*$/g, '');

  const baruIdx = text.lastIndexOf('[Instruksi/Pesan Baru]:');
  const lanjutIdx = text.lastIndexOf('[Instruksi Lanjutan]:');
  if (baruIdx !== -1) {
    text = text.substring(baruIdx + '[Instruksi/Pesan Baru]:'.length);
  } else if (lanjutIdx !== -1) {
    text = text.substring(lanjutIdx + '[Instruksi Lanjutan]:'.length);
  } else {
    const markers = [
      'Instruksi tambahan:',
      'Instruksi lanjutan dari Tuan Rahmat:',
      'Instruksi dari Tuan Rahmat:',
      'Instruksi Tuan Rahmat:'
    ];
    let bestIdx = -1, bestMarker = '';
    for (const m of markers) {
      const i = text.lastIndexOf(m);
      if (i > bestIdx) { bestIdx = i; bestMarker = m; }
    }
    if (bestIdx !== -1) {
      text = text.substring(bestIdx + bestMarker.length);
    }
  }

  text = text
    .replace(/<\/?USER_REQUEST>/g, '')
    .replace(/\[Lampiran[^\]]*\]/g, '')
    .replace(/\[WhatsApp[^\]]*\]/g, '')
    .replace(/\(Catatan:[\s\S]*$/g, '')
    .replace(/^[\s"']+|[\s"']+$/g, '')
    .trim();

  if (text.length > 180) {
    const firstLine = text.split('\n').map(l => l.trim()).find(Boolean) || text;
    text = firstLine.slice(0, 180);
  }
  return text || 'Tugas Otomasi Agency';
}

function sanitizeCommand(cmd) {
  if (!cmd) return '';
  return String(cmd)
    .replace(/\\"/g, '"')
    .replace(/^["']|["']$/g, '')
    .replace(/2>\/dev\/null/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

function detectMemoryOrSkillTouch(name, args = {}) {
  const blob = JSON.stringify(args || {});
  return /SKILL\.md|MEMORY\.md|USER\.md|SOUL\.md|GEMINI\.md|DESIGN_SYSTEM\.md|\/skills\/|\/memories\/|\/scratch\//i.test(blob);
}

function classifyTool(name, args = {}) {
  const memSkill = detectMemoryOrSkillTouch(name, args);

  if (['read_file', 'write_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'patch'].includes(name)) {
    const p = String(args.Path || args.TargetFile || '').replace(/^"|"$/g, '');
    const verb = name === 'read_file' ? 'Baca' : (name === 'write_file' ? 'Tulis' : 'Edit');
    return {
      category: 'code',
      summary: `${verb}: ${path.basename(p) || 'berkas'}`,
      detail: p || name,
      touchesVps1: false,
      memSkill
    };
  }

  if (['search_web', 'read_url_content', 'web_search', 'web_extract'].includes(name)) {
    const q = String(args.query || args.Url || '').replace(/^"|"$/g, '');
    return {
      category: 'search',
      summary: `Search: ${q.slice(0, 28) || 'web'}`,
      detail: q || name,
      touchesVps1: false,
      memSkill
    };
  }

  if (['browser', 'browser_exec', 'browser-use', 'browser-cdp', 'browser_navigate'].includes(name)) {
    return {
      category: 'browser',
      summary: `Browser: ${String(args.url || args.action || name).slice(0, 26)}`,
      detail: JSON.stringify(args).slice(0, 140),
      touchesVps1: false,
      memSkill
    };
  }

  if (['invoke_subagent', 'run_workflow', 'swarm', 'send_message', 'manage_subagents', 'define_subagent', 'ask_question'].includes(name)) {
    const role = String(args.Role || args.TypeName || args.name || args.action || name).replace(/^"|"$/g, '');
    if (/image-generator|video|audio|tts/i.test(role)) {
      return {
        category: 'media',
        summary: `Media: ${role.slice(0, 24)}`,
        detail: String(args.Prompt || args.Description || role).replace(/^"|"$/g, '').slice(0, 140),
        touchesVps1: false,
        memSkill
      };
    }
    return {
      category: 'subagent',
      summary: name === 'ask_question' ? 'Tanya User' : `Subagen: ${role.slice(0, 24)}`,
      detail: String(args.Prompt || args.Description || role).replace(/^"|"$/g, '').slice(0, 140),
      touchesVps1: false,
      memSkill
    };
  }

  if (['schedule', 'manage_task', 'cronjob', 'cronjob_manage'].includes(name)) {
    const rawCmd = sanitizeCommand(args.Prompt || args.Action || args.action || args.DurationSeconds ? `${args.DurationSeconds || ''}s` : '');
    return {
      category: 'cron',
      summary: name === 'schedule' ? `Timer: ${args.DurationSeconds ? `${args.DurationSeconds}s` : (args.CronExpression || 'cron')}` : `Task: ${String(args.Action || args.action || name)}`,
      detail: rawCmd.slice(0, 160) || name,
      touchesVps1: false,
      memSkill
    };
  }

  if (['tts', 'video', 'video_gen', 'image_gen', 'generate_image'].includes(name)) {
    return {
      category: 'media',
      summary: `Media: ${name}`,
      detail: JSON.stringify(args).slice(0, 140),
      touchesVps1: false,
      memSkill
    };
  }

  if (name === 'run_command' || name === 'terminal' || name === 'execute_code') {
    const rawCmd = sanitizeCommand(args.CommandLine || args.command || args.code || '');
    const sum = String(args.toolSummary || '').replace(/^"|"$/g, '').trim();
    const touchesVps1 = /\bvps1\b|43\.133\.155\.156|\brdev\b/i.test(rawCmd);

    // Smart specialization of bash/terminal actions into real workflow branches
    let category = 'terminal';
    if (/\b(playwright|chromium|google-chrome|puppeteer|headless|dash_mobile|task_map_mobile|screenshot)\b/i.test(rawCmd)) {
      category = 'browser';
    } else if (/\b(ffmpeg|ffprobe|remotion|pdftotext|pdfinfo|weasyprint|cloudinary|edge-tts|gemini.*tts)\b/i.test(rawCmd)) {
      category = 'media';
    } else if (/\b(git\s+(status|diff|log|add|commit|push|pull|checkout|branch|clone)|gh\s+|vercel\b|npm\s+run\s+build)\b/i.test(rawCmd)) {
      category = 'git';
    } else if (/\b(pm2\s+|systemctl\s+|journalctl\b|nginx\b|certbot\b|service\s+|hermes\s+gateway)\b/i.test(rawCmd)) {
      category = 'infra';
    } else if (/\b(hermes\s+cron|hermes\s+doctor|hermes\s+status|crontab\b|timedatectl\b)\b/i.test(rawCmd)) {
      category = 'cron';
    } else if (/\b(curl\s+.*https?:|wget\s+.*https?:)\b/i.test(rawCmd) && !/127\.0\.0\.1|localhost/.test(rawCmd)) {
      category = 'search';
    }

    return {
      category,
      summary: sum || (rawCmd.slice(0, 32) || name),
      detail: rawCmd.slice(0, 160) || name,
      touchesVps1,
      memSkill
    };
  }

  return {
    category: 'terminal',
    summary: name,
    detail: JSON.stringify(args).slice(0, 120),
    touchesVps1: false,
    memSkill
  };
}

function formatModelName(raw) {
  if (!raw) return 'Gemini 4 Hydrogen';
  const s = String(raw).trim();
  const map = {
    'gemini-4-hydrogen-xhigh': 'Gemini 4 Hydrogen (XHigh)',
    'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
    'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)',
    'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
    'claude-opus-4-6-thinking': 'Claude Opus 4.6',
    'nvidia/nemotron-3.5-lightning:free': 'Nemotron 3.5 Lightning (Free)'
  };
  if (map[s]) return map[s];
  return s.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function formatDuration(startIso, endIso) {
  if (!startIso || !endIso) return '0s';
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  const diffSec = Math.max(0, Math.floor((e - s) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  const sec = diffSec % 60;
  return `${m}m ${sec}s`;
}

function readHermesCronSummary() {
  const jobsData = readJsonSafe(HERMES_JOBS_FILE);
  const jobs = Array.isArray(jobsData?.jobs) ? jobsData.jobs : [];
  let runningJobs = 0;
  let lastRunAt = null;
  let lastStatus = null;
  const executions = [];

  if (DatabaseSync && fs.existsSync(HERMES_EXEC_DB)) {
    let db = null;
    try {
      db = new DatabaseSync(HERMES_EXEC_DB, { readOnly: true });
      const rows = db.prepare('SELECT id, job_id, status, source, claimed_at, finished_at, error FROM executions ORDER BY claimed_at DESC LIMIT 12').all();
      for (const r of rows) {
        executions.push(r);
        if (r.status === 'running' || r.status === 'claimed') runningJobs += 1;
      }
    } catch (_) {
    } finally {
      try { db?.close(); } catch (_) {}
    }
  }

  for (const j of jobs) {
    if (j.last_run_at && (!lastRunAt || j.last_run_at > lastRunAt)) {
      lastRunAt = j.last_run_at;
      lastStatus = j.last_status || j.state;
    }
  }

  return {
    jobs,
    executions,
    activeJobs: jobs.filter(j => j.enabled).length,
    totalJobs: jobs.length,
    runningJobs,
    lastRunAt,
    lastStatus
  };
}

function readLatestCronOutput(jobId) {
  try {
    const dir = path.join(HERMES_OUTPUT_DIR, jobId);
    if (!fs.existsSync(dir)) return '';
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort();
    if (!files.length) return '';
    const raw = fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8');
    const idx = raw.indexOf('## Response');
    if (idx !== -1) {
      return raw.slice(idx + '## Response'.length).trim();
    }
    return raw.trim();
  } catch (_) {
    return '';
  }
}

function buildHermesCronTasks(cfg) {
  const summary = readHermesCronSummary();
  const jobMap = new Map(summary.jobs.map(j => [j.id, j]));
  const tasks = [];
  const seenJobExec = new Set();

  for (const ex of summary.executions.slice(0, 4)) {
    const job = jobMap.get(ex.job_id);
    if (!job) continue;
    const key = `${job.id}:${ex.id}`;
    if (seenJobExec.has(key)) continue;
    seenJobExec.add(key);

    const isRunning = ex.status === 'running' || ex.status === 'claimed';
    const isErr = ex.status === 'failed' || Boolean(ex.error);
    const status = isRunning ? 'running' : (isErr ? 'error' : 'done');
    const statusLabel = isRunning ? 'Berjalan' : (isErr ? 'Error' : 'Selesai');
    const prompt = String(job.name ? `[${job.name}] ${job.prompt || ''}` : (job.prompt || 'Hermes Cron Job')).trim();
    const outputText = readLatestCronOutput(job.id);
    const inferred = classifyTool(job.no_agent ? 'terminal' : 'run_command', {
      CommandLine: job.script || job.prompt || '',
      toolSummary: job.no_agent ? `Script: ${job.script || 'no-agent'}` : `Cron Job: ${job.name || job.id}`
    });

    const steps = [
      {
        id: '1',
        name: 'cron_schedule',
        category: 'cron',
        summary: `Jadwal: ${job.schedule_display || 'cron'}`,
        detail: `Job ID ${job.id} · source=${ex.source || 'builtin'}`,
        touchesVps1: false,
        time: ex.claimed_at,
        status: 'done',
        error: ''
      },
      {
        id: '2',
        name: job.no_agent ? 'script_runner' : 'hermes_worker',
        category: inferred.category,
        summary: job.no_agent ? `Script: ${job.script || 'bash'}` : `Worker: ${cutStr(job.name || job.id, 24)}`,
        detail: job.prompt || job.script || '',
        touchesVps1: inferred.touchesVps1,
        time: ex.finished_at || ex.claimed_at,
        status: isRunning ? 'running' : (isErr ? 'error' : 'done'),
        error: ex.error || ''
      }
    ];

    const counts = { code: 0, search: 0, browser: 0, git: 0, infra: 0, cron: 1, media: 0, subagent: 0, terminal: 0, vps1: 0 };
    counts[inferred.category] = (counts[inferred.category] || 0) + 1;
    if (inferred.touchesVps1) counts.vps1 += 1;

    tasks.push({
      id: `cron-${ex.id}`,
      shortId: job.id.slice(0, 8),
      title: `Cron · ${cutStr(job.name || job.id, 22)}`,
      prompt: cutStr(prompt, 180),
      channel: 'cron',
      engine: 'hermes',
      status,
      statusLabel,
      phase: isRunning ? 'tool' : (isErr ? 'error' : 'done'),
      stepCount: steps.length,
      startTimeIso: ex.claimed_at || job.created_at,
      duration: formatDuration(ex.claimed_at, isRunning ? new Date().toISOString() : (ex.finished_at || job.last_run_at)),
      tokenStr: job.no_agent ? '0 (script)' : 'Free Tier',
      model: job.no_agent ? 'Script-Only (--no-agent)' : formatModelName(job.model || cfg.model),
      account: { alias: job.provider || cfg.provider || 'OpenRouter', email: 'hermes-gateway.service' },
      responseSnippet: outputText ? outputText.slice(0, 260) : (ex.error || (isRunning ? 'Menjalankan job cron Hermes…' : 'Job selesai.')),
      counts,
      activeTools: isRunning ? [inferred.category] : [],
      errorTools: isErr ? [inferred.category] : [],
      memSkillActive: false,
      vps1BridgeActive: false,
      steps,
      lastUpdated: ex.finished_at || ex.claimed_at || job.last_run_at || job.created_at
    });
  }

  return tasks;
}

function cutStr(s, n) {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function getTaskMapData() {
  startTaskMapMonitor();
  const quotaSnap = getQuotaSnapshot();
  const activeAcct = (quotaSnap.accounts || []).find(a => a.isActive);
  const activeAcctInfo = activeAcct
    ? { alias: activeAcct.alias, email: activeAcct.email }
    : { alias: quotaSnap.activeAccount || '--', email: quotaSnap.activeEmail || '' };

  const cfg = getHermesConfigSummary();
  const tasks = [];
  const now = Date.now();

  if (fs.existsSync(BRAIN_DIR)) {
    const sessions = [];
    try {
      for (const dirName of fs.readdirSync(BRAIN_DIR)) {
        const tp = path.join(BRAIN_DIR, dirName, '.system_generated', 'logs', 'transcript.jsonl');
        if (!fs.existsSync(tp)) continue;
        try {
          const stat = fs.statSync(tp);
          if (stat.size > 0) sessions.push({ id: dirName, path: tp, mtime: stat.mtimeMs });
        } catch (_) {}
      }
    } catch (_) {}

    sessions.sort((a, b) => b.mtime - a.mtime);
    const recentSessions = sessions.slice(0, 8);

    for (let i = 0; i < recentSessions.length; i++) {
      const sess = recentSessions[i];
      let lines = [];
      try {
        lines = fs.readFileSync(sess.path, 'utf8').trim().split('\n').filter(Boolean);
      } catch (_) {
        continue;
      }
      if (!lines.length) continue;

      let model = quotaSnap.activeModel || 'gemini-4-hydrogen-xhigh';
      let firstTime = '';
      let lastTime = '';
      let totalTokens = 0;
      let lastUserIdx = 0;
      const parsed = [];

      for (let idx = 0; idx < lines.length; idx++) {
        try {
          const item = JSON.parse(lines[idx]);
          parsed.push(item);
          if (item.source === 'USER_EXPLICIT' || item.type === 'USER_INPUT') {
            lastUserIdx = parsed.length - 1;
          }
          if (item.created_at) {
            if (!firstTime) firstTime = item.created_at;
            lastTime = item.created_at;
          }
          if (item.model) model = item.model;
          if (item.input_tokens || item.output_tokens) {
            totalTokens = (item.input_tokens || 0) + (item.output_tokens || 0);
          }
        } catch (_) {}
      }

      const turnItems = parsed.slice(lastUserIdx);
      const turnUser = turnItems.find(it => it.source === 'USER_EXPLICIT' || it.type === 'USER_INPUT') || parsed[0];
      const channel = detectChannel(turnUser?.content || '', sess.id);
      const prompt = cleanPromptText(turnUser?.content || '');
      const turnStart = turnUser?.created_at || firstTime;
      let turnEnd = lastTime;
      let finalResponse = '';
      let hasThinking = false;
      let memSkillActive = false;
      const pendingQueue = [];
      const steps = [];
      const counts = {
        code: 0, search: 0, browser: 0, git: 0, infra: 0,
        cron: 0, media: 0, subagent: 0, terminal: 0, vps1: 0
      };

      for (const item of turnItems) {
        if (item.created_at) turnEnd = item.created_at;
        if (item.type === 'PLANNER_RESPONSE' || item.source === 'MODEL') {
          if (item.thinking) hasThinking = true;
          if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
            // A subsequent tool call supersedes any earlier intermediate text
            finalResponse = '';
            for (const tc of item.tool_calls) {
              const info = classifyTool(tc.name || 'tool', tc.args || {});
              counts[info.category] = (counts[info.category] || 0) + 1;
              if (info.touchesVps1) counts.vps1 += 1;
              if (info.memSkill) memSkillActive = true;
              const entry = {
                id: `${steps.length + 1}`,
                name: tc.name || 'tool',
                category: info.category,
                summary: info.summary,
                detail: info.detail,
                touchesVps1: info.touchesVps1,
                time: item.created_at || turnEnd,
                status: 'running',
                error: ''
              };
              steps.push(entry);
              pendingQueue.push(entry);
            }
          } else if (item.type === 'GENERIC') {
            finalResponse = '';
            const target = pendingQueue.shift();
            const isErr = item.status === 'ERROR' || Boolean(item.error);
            if (target) {
              target.status = isErr ? 'error' : 'done';
              target.error = isErr ? String(item.error || item.content || 'Error').slice(0, 220) : '';
            }
          } else if (item.content) {
            finalResponse = String(item.content);
          }
        }
      }

      const lastItem = turnItems[turnItems.length - 1] || {};
      const lastItemIsPending = lastItem.type === 'USER_INPUT' || lastItem.type === 'GENERIC' || pendingQueue.length > 0;
      const ageMs = now - sess.mtime;
      const agyLive = (liveCluster.vps2?.agyProcs || 0) > 0;
      const isFresh = ageMs < (agyLive ? 300 * 1000 : 90 * 1000);
      const isCurrentTurnRunning = isFresh && (!finalResponse || lastItemIsPending);
      const hasErrors = steps.some(s => s.status === 'error');

      if (!isCurrentTurnRunning) {
        for (const p of pendingQueue) {
          p.status = hasErrors ? 'error' : 'done';
        }
      }

      const activeSteps = isCurrentTurnRunning ? steps.filter(s => s.status === 'running') : [];
      const activeTools = [...new Set(activeSteps.map(s => s.category))];
      const errorTools = [...new Set(steps.filter(s => s.status === 'error').map(s => s.category))];
      const vps1BridgeActive = isCurrentTurnRunning && activeSteps.some(s => s.touchesVps1);

      let phase = 'done';
      if (isCurrentTurnRunning) {
        if (activeTools.length > 0) phase = 'tool';
        else if (hasThinking || lastItem.type === 'GENERIC') phase = 'thinking';
        else phase = 'ingress';
      } else if (hasErrors && !finalResponse) {
        phase = 'error';
      }

      const status = isCurrentTurnRunning ? 'running' : (phase === 'error' ? 'error' : 'done');
      const statusLabel = status === 'running' ? 'Berjalan' : (status === 'error' ? 'Error' : 'Selesai');
      const shortPrompt = prompt.slice(0, 24) + (prompt.length > 24 ? '…' : '');

      tasks.push({
        id: sess.id,
        shortId: sess.id.slice(0, 8),
        title: `#${recentSessions.length - i} ${shortPrompt}`,
        prompt,
        channel,
        engine: 'agy',
        status,
        statusLabel,
        phase,
        stepCount: steps.length,
        startTimeIso: turnStart,
        duration: formatDuration(turnStart, isCurrentTurnRunning ? new Date().toISOString() : turnEnd),
        tokenStr: totalTokens > 0 ? (totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : String(totalTokens)) : '--',
        model: formatModelName(model),
        account: activeAcctInfo,
        responseSnippet: finalResponse ? finalResponse.slice(0, 260) : (isCurrentTurnRunning ? 'Sedang memproses instruksi…' : 'Menunggu respon…'),
        counts,
        activeTools,
        errorTools,
        memSkillActive,
        vps1BridgeActive,
        steps: steps.slice(-24),
        lastUpdated: lastTime || new Date(sess.mtime).toISOString()
      });
    }
  }

  // Collect Claude Code tasks from /root/.claude/projects/-root/*.jsonl
  const claudeTasks = [];
  if (fs.existsSync(CLAUDE_PROJECTS_DIR)) {
    try {
      const cFiles = fs.readdirSync(CLAUDE_PROJECTS_DIR)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => {
          const p = path.join(CLAUDE_PROJECTS_DIR, f);
          try { return { id: f.replace(/\.jsonl$/, ''), path: p, mtime: fs.statSync(p).mtimeMs }; } catch (_) { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 5);

      for (const cf of cFiles) {
        let lines = [];
        try { lines = fs.readFileSync(cf.path, 'utf8').trim().split('\n').filter(Boolean); } catch (_) { continue; }
        if (!lines.length) continue;

        let model = 'Opus 5.5';
        let firstTime = '';
        let lastTime = '';
        let prompt = '';
        let responseSnippet = '';
        let totalTokens = 0;
        const steps = [];
        const counts = { code: 0, search: 0, browser: 0, git: 0, infra: 0, cron: 0, media: 0, subagent: 0, terminal: 0, vps1: 0 };

        for (const line of lines) {
          try {
            const item = JSON.parse(line);
            if (item.timestamp) {
              if (!firstTime) firstTime = item.timestamp;
              lastTime = item.timestamp;
            }
            if (item.type === 'attachment' && item.attachment?.type === 'model' && item.attachment.identity?.marketingName) {
              model = item.attachment.identity.marketingName;
            }
            if (item.type === 'user' && item.message?.content) {
              const txt = typeof item.message.content === 'string'
                ? item.message.content
                : Array.isArray(item.message.content)
                ? item.message.content.map(c => c.text || '').join(' ')
                : '';
              if (txt.trim()) prompt = txt.trim();
            }
            if (item.type === 'assistant' && item.message) {
              if (item.message.usage) {
                totalTokens += (item.message.usage.input_tokens || 0) + (item.message.usage.output_tokens || 0);
              }
              const content = Array.isArray(item.message.content) ? item.message.content : [];
              for (const blk of content) {
                if (blk.type === 'text' && blk.text) {
                  responseSnippet = blk.text.trim().slice(0, 140);
                } else if (blk.type === 'tool_use') {
                  const tName = blk.name || 'tool';
                  const cat = /bash|exec|terminal/i.test(tName) ? 'terminal'
                    : /read|write|edit|glob|grep/i.test(tName) ? 'code'
                    : /web|search|fetch/i.test(tName) ? 'search'
                    : /agent|task/i.test(tName) ? 'subagent' : 'terminal';
                  counts[cat] = (counts[cat] || 0) + 1;
                  const detail = blk.input ? JSON.stringify(blk.input).slice(0, 140) : '';
                  steps.push({
                    id: String(steps.length + 1),
                    name: tName,
                    category: cat,
                    summary: tName,
                    detail,
                    touchesVps1: /vps1|43\.133\.155\.156/i.test(detail),
                    time: item.timestamp || lastTime,
                    status: 'done',
                    error: ''
                  });
                }
              }
            }
          } catch (_) {}
        }

        const ageMs = now - cf.mtime;
        const isRunning = ageMs < 15000;
        const cleanTitle = (prompt || cf.id.slice(0, 8)).replace(/\s+/g, ' ').slice(0, 48);
        const startMs = firstTime ? new Date(firstTime).getTime() : cf.mtime;
        const endMs = lastTime ? new Date(lastTime).getTime() : cf.mtime;
        const durSec = Math.max(1, Math.round((endMs - startMs) / 1000));
        const durStr = durSec >= 60 ? `${Math.floor(durSec / 60)}m ${durSec % 60}s` : `${durSec}s`;

        claudeTasks.push({
          id: `claude-${cf.id}`,
          shortId: cf.id.slice(0, 8),
          title: cleanTitle,
          prompt: prompt.slice(0, 180),
          channel: /\[WhatsApp/i.test(prompt) ? 'whatsapp' : 'cli',
          engine: 'claude',
          status: isRunning ? 'running' : 'done',
          statusLabel: isRunning ? 'Berjalan' : 'Selesai',
          phase: isRunning ? 'tool' : 'done',
          stepCount: steps.length,
          startTimeIso: firstTime || new Date(cf.mtime).toISOString(),
          duration: durStr,
          tokenStr: totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : String(totalTokens),
          model,
          account: { alias: 'vannapi', email: 'Claude Code' },
          responseSnippet: responseSnippet || 'Selesai',
          counts,
          activeTools: isRunning && steps.length ? [steps[steps.length - 1].category] : [],
          errorTools: [],
          memSkillActive: false,
          vps1BridgeActive: false,
          steps: steps.slice(-24),
          lastUpdated: lastTime || new Date(cf.mtime).toISOString()
        });
      }
    } catch (_) {}
  }

  // Merge Hermes Cron worker tasks cleanly and sort newest/running first
  const cronTasks = buildHermesCronTasks(cfg);
  const allTasks = [...tasks, ...claudeTasks, ...cronTasks].sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1;
    if (b.status === 'running' && a.status !== 'running') return 1;
    return new Date(b.lastUpdated || 0).getTime() - new Date(a.lastUpdated || 0).getTime();
  }).slice(0, 12);

  const activeTask = allTasks.find(t => t.status === 'running') || allTasks[0] || null;
  return {
    tasks: allTasks,
    activeTaskId: activeTask ? activeTask.id : null,
    cluster: liveCluster,
    engines: readEngineSnapshot(),
    activeAccount: activeAcctInfo,
    githubActions: typeof getGitHubActionsSnapshot === 'function' ? getGitHubActionsSnapshot() : null,
    serverTime: new Date().toISOString()
  };
}

function getClusterSnapshot() {
  startTaskMapMonitor();
  return liveCluster;
}

function getHermesDetails() {
  const summary = readHermesCronSummary();
  const cfg = getHermesConfigSummary();
  const recentOutputs = summary.executions.slice(0, 6).map(ex => {
    const job = summary.jobs.find(j => j.id === ex.job_id);
    return {
      execId: ex.id,
      jobId: ex.job_id,
      name: job?.name || ex.job_id,
      schedule: job?.schedule_display || '--',
      status: ex.status,
      claimedAt: ex.claimed_at,
      finishedAt: ex.finished_at,
      error: ex.error || null,
      noAgent: Boolean(job?.no_agent),
      outputPreview: readLatestCronOutput(ex.job_id).slice(0, 220)
    };
  });
  return {
    gateway: liveCluster.hermes,
    model: cfg.model,
    provider: cfg.provider,
    jobs: summary.jobs.map(j => ({
      id: j.id,
      name: j.name || j.id,
      schedule: j.schedule_display,
      enabled: Boolean(j.enabled),
      state: j.state,
      noAgent: Boolean(j.no_agent),
      lastRunAt: j.last_run_at,
      lastStatus: j.last_status,
      nextRunAt: j.next_run_at
    })),
    recentExecutions: recentOutputs
  };
}

function subscribeTaskMap(listener) {
  startTaskMapMonitor();
  taskMapEvents.on('update', listener);
  return () => taskMapEvents.off('update', listener);
}

if (typeof subscribeGitHubActions === 'function') {
  subscribeGitHubActions(() => {
    try {
      taskMapEvents.emit('update', getTaskMapData());
    } catch (_) {}
  });
}

module.exports = {
  getTaskMapData,
  getClusterSnapshot,
  getHermesDetails,
  readEngineSnapshot,
  subscribeTaskMap,
  startTaskMapMonitor
};
