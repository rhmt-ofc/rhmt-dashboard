const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { EventEmitter } = require('events');
const { getQuotaSnapshot } = require('./quotaService');

const execFileAsync = promisify(execFile);
const BRAIN_DIR = '/root/.gemini/antigravity-cli/brain';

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
    terminals: 0,
    activeCmds: [],
    updatedAt: null
  }
};

let probeTimer = null;
let watchTimer = null;
let lastDigest = '';

async function probeClusterProcesses() {
  // VPS-2 local process & terminal probe
  try {
    const { stdout } = await execFileAsync('bash', [
      '-lc',
      'who 2>/dev/null | wc -l; echo "---"; ps -eo pid,comm,args --no-headers | grep -E "agy -p|playwright|chromium|verify_" | grep -v grep | head -n 8'
    ], { timeout: 2500, encoding: 'utf8' });
    const [termRaw, procsRaw = ''] = stdout.split('---');
    const lines = procsRaw.trim().split('\n').filter(Boolean);
    const agyCount = lines.filter(l => l.includes('agy -p')).length;
    liveCluster.vps2 = {
      agyProcs: agyCount,
      terminals: parseInt(termRaw.trim(), 10) || 0,
      activeCmds: lines.slice(0, 5).map(l => l.trim().slice(0, 72)),
      updatedAt: new Date().toISOString()
    };
  } catch (_) {}

  // VPS-1 SSH lightweight probe (non-blocking for API callers)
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

function startTaskMapMonitor() {
  if (!probeTimer) {
    probeClusterProcesses();
    probeTimer = setInterval(probeClusterProcesses, 5000);
    probeTimer.unref();
  }
  if (!watchTimer) {
    watchTimer = setInterval(() => {
      if (taskMapEvents.listenerCount('update') === 0) return;
      try {
        const data = getTaskMapData();
        const digest = JSON.stringify({
          activeTaskId: data.activeTaskId,
          cluster: data.cluster,
          tasks: data.tasks.map(t => [t.id, t.status, t.phase, t.stepCount, t.activeTools, t.errorTools, t.lastUpdated])
        });
        if (digest !== lastDigest) {
          lastDigest = digest;
          taskMapEvents.emit('update', data);
        }
      } catch (_) {}
    }, 600);
    watchTimer.unref();
  }
}

function detectChannel(rawContent) {
  const s = String(rawContent || '');
  if (/\[WhatsApp|s\.whatsapp\.net|dari WhatsApp/i.test(s)) return 'whatsapp';
  if (/rhmt_ofc|tg-agent-bot|Telegram/i.test(s)) return 'telegram';
  return 'telegram';
}

function cleanPromptText(raw) {
  if (!raw) return 'Tugas Otomasi Agency';
  let text = String(raw);

  // Strip trailing metadata blocks first
  text = text.replace(/<\/USER_REQUEST>[\s\S]*$/g, '').replace(/<ADDITIONAL_METADATA>[\s\S]*$/g, '');

  const baruIdx = text.lastIndexOf('[Instruksi/Pesan Baru]:');
  if (baruIdx !== -1) {
    text = text.substring(baruIdx + '[Instruksi/Pesan Baru]:'.length);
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

function classifyTool(name, args = {}) {
  if (name === 'read_file' || name === 'write_file' || name === 'edit_file' || name === 'replace_file_content' || name === 'multi_replace_file_content') {
    const p = String(args.Path || args.TargetFile || '').replace(/^"|"$/g, '');
    const verb = name === 'read_file' ? 'Baca' : (name === 'write_file' ? 'Tulis' : 'Edit');
    return {
      category: 'code',
      summary: `${verb}: ${path.basename(p) || 'berkas'}`,
      detail: p || name,
      touchesVps1: false
    };
  }
  if (name === 'search_web' || name === 'read_url_content') {
    const q = String(args.query || args.Url || '').replace(/^"|"$/g, '');
    return {
      category: 'search',
      summary: `Search: ${q.slice(0, 28) || 'web'}`,
      detail: q || name,
      touchesVps1: false
    };
  }
  if (name === 'invoke_subagent' || name === 'run_workflow' || name === 'swarm' || name === 'send_message' || name === 'manage_subagents' || name === 'define_subagent') {
    const role = String(args.Role || args.TypeName || args.name || args.action || name).replace(/^"|"$/g, '');
    return {
      category: 'subagent',
      summary: `Subagen: ${role.slice(0, 24)}`,
      detail: String(args.Prompt || args.Description || role).replace(/^"|"$/g, '').slice(0, 140),
      touchesVps1: false
    };
  }
  if (name === 'run_command' || name === 'manage_task' || name === 'schedule') {
    const rawCmd = sanitizeCommand(args.CommandLine || args.Action || args.Prompt || '');
    const sum = String(args.toolSummary || '').replace(/^"|"$/g, '').trim();
    const touchesVps1 = /\bvps1\b|43\.133\.155\.156|\brdev\b/i.test(rawCmd);
    return {
      category: 'terminal',
      summary: sum || (rawCmd.slice(0, 32) || name),
      detail: rawCmd.slice(0, 160) || name,
      touchesVps1
    };
  }
  return {
    category: 'terminal',
    summary: name,
    detail: JSON.stringify(args).slice(0, 120),
    touchesVps1: false
  };
}

function formatModelName(raw) {
  if (!raw) return 'Gemini 4 Hydrogen';
  const s = String(raw).trim();
  const map = {
    'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
    'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)',
    'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
    'claude-opus-4-6-thinking': 'Claude Opus 4.6'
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

function getTaskMapData() {
  startTaskMapMonitor();
  const quotaSnap = getQuotaSnapshot();
  const activeAcct = (quotaSnap.accounts || []).find(a => a.isActive);
  const activeAcctInfo = activeAcct
    ? { alias: activeAcct.alias, email: activeAcct.email }
    : { alias: quotaSnap.activeAccount || '--', email: quotaSnap.activeEmail || '' };

  if (!fs.existsSync(BRAIN_DIR)) {
    return { tasks: [], activeTaskId: null, cluster: liveCluster, activeAccount: activeAcctInfo, serverTime: new Date().toISOString() };
  }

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
  const now = Date.now();
  const tasks = [];

  for (let i = 0; i < recentSessions.length; i++) {
    const sess = recentSessions[i];
    let lines = [];
    try {
      lines = fs.readFileSync(sess.path, 'utf8').trim().split('\n').filter(Boolean);
    } catch (_) {
      continue;
    }
    if (!lines.length) continue;

    // Parse all items, tracking both full-session stats and latest user turn
    let model = quotaSnap.activeModel || 'gemini-4-hydrogen-high';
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
    const channel = detectChannel(turnUser?.content || '');
    const prompt = cleanPromptText(turnUser?.content || '');
    const turnStart = turnUser?.created_at || firstTime;
    let turnEnd = lastTime;
    let finalResponse = '';
    let hasThinking = false;
    let pendingQueue = []; // tool entries waiting for GENERIC result
    const steps = [];
    const counts = { code: 0, search: 0, terminal: 0, subagent: 0, vps1: 0 };

    for (const item of turnItems) {
      if (item.created_at) turnEnd = item.created_at;
      if (item.type === 'PLANNER_RESPONSE' || item.source === 'MODEL') {
        if (item.thinking) hasThinking = true;
        if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
          for (const tc of item.tool_calls) {
            const info = classifyTool(tc.name || 'tool', tc.args || {});
            counts[info.category] = (counts[info.category] || 0) + 1;
            if (info.touchesVps1) counts.vps1 += 1;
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

    // Determine real running state:
    // If file was touched within 90s AND no finalResponse yet (or pending tool calls exist while file recent)
    const isFresh = (now - sess.mtime) < 90 * 1000;
    const isCurrentTurnRunning = isFresh && (!finalResponse || pendingQueue.length > 0);
    const hasErrors = steps.some(s => s.status === 'error');

    if (!isCurrentTurnRunning) {
      // Mark any unresolved queue items from interrupted runs cleanly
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
      else if (hasThinking) phase = 'thinking';
      else phase = 'ingress';
    } else if (hasErrors && !finalResponse) {
      phase = 'error';
    }

    const status = isCurrentTurnRunning ? 'running' : (phase === 'error' ? 'error' : 'done');
    const statusLabel = status === 'running' ? 'Berjalan' : (status === 'error' ? 'Error' : 'Selesai');
    const shortPrompt = prompt.slice(0, 26) + (prompt.length > 26 ? '…' : '');

    tasks.push({
      id: sess.id,
      shortId: sess.id.slice(0, 8),
      title: `#${recentSessions.length - i} ${shortPrompt}`,
      prompt,
      channel,
      status,
      statusLabel,
      phase,
      stepCount: steps.length,
      duration: formatDuration(turnStart, isCurrentTurnRunning ? new Date().toISOString() : turnEnd),
      tokenStr: totalTokens > 0 ? (totalTokens >= 1000 ? `${(totalTokens / 1000).toFixed(1)}k` : String(totalTokens)) : '--',
      model: formatModelName(model),
      account: activeAcctInfo,
      responseSnippet: finalResponse ? finalResponse.slice(0, 260) : (isCurrentTurnRunning ? 'Sedang memproses instruksi…' : 'Menunggu respon…'),
      counts,
      activeTools,
      errorTools,
      vps1BridgeActive,
      steps: steps.slice(-18),
      lastUpdated: lastTime || new Date(sess.mtime).toISOString()
    });
  }

  const activeTask = tasks.find(t => t.status === 'running') || tasks[0] || null;
  return {
    tasks,
    activeTaskId: activeTask ? activeTask.id : null,
    cluster: liveCluster,
    activeAccount: activeAcctInfo,
    serverTime: new Date().toISOString()
  };
}

function subscribeTaskMap(listener) {
  startTaskMapMonitor();
  taskMapEvents.on('update', listener);
  return () => taskMapEvents.off('update', listener);
}

module.exports = {
  getTaskMapData,
  subscribeTaskMap,
  startTaskMapMonitor
};
