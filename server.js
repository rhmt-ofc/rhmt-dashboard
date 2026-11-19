const express = require('express');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const {
    getTaskMapData,
    getClusterSnapshot,
    getHermesDetails,
    readEngineSnapshot,
    subscribeTaskMap,
    startTaskMapMonitor
} = require('./taskMapService');
const {
    startMonitors,
    refreshAllQuotas,
    getQuotaSnapshot,
    getVps1Snapshot
} = require('./quotaService');
const {
    startGitHubActionsMonitor,
    getGitHubActionsSnapshot,
    refreshGitHubActions,
    dispatchWorkflow,
    cancelWorkflowRun,
    subscribeGitHubActions
} = require('./githubActionsService');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;

startMonitors();
startTaskMapMonitor();
startGitHubActionsMonitor();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ring buffer for real-time telemetry (60 points @ 2s = 2 minutes window)
const telemetryHistory = [];
const MAX_TELEMETRY = 60;

let prevNetRx = 0;
let prevNetTx = 0;
let prevCpuTimes = null;

// Non-blocking background caches for VPS-2 system probes & live task state
let cachedPm2 = [];
let cachedProcesses = [];
let cachedDisk = { used: 4.1, total: 153.9 };
let cachedTaskSnap = null;
let cachedHermesDetails = null;
let isRefreshingSystem = false;

// SSE subscribers for main Ops Deck real-time updates
const statusStreamClients = new Set();

function getCpuTimes() {
    try {
        const lines = fs.readFileSync('/proc/stat', 'utf8').split('\n');
        const cpuLine = lines.find(l => l.startsWith('cpu '));
        if (cpuLine) {
            const parts = cpuLine.trim().split(/\s+/).slice(1).map(Number);
            const idle = parts[3] + parts[4];
            const total = parts.reduce((a, b) => a + b, 0);
            return { idle, total };
        }
    } catch (_) {}
    return { idle: 0, total: 1 };
}

function getNetBytes() {
    try {
        const lines = fs.readFileSync('/proc/net/dev', 'utf8').split('\n');
        let rx = 0, tx = 0;
        for (const line of lines) {
            const parts = line.trim().split(/\s+/);
            if (parts.length > 9 && !parts[0].startsWith('lo') && !parts[0].startsWith('Inter') && !parts[0].startsWith('face')) {
                rx += Number(parts[1]) || 0;
                tx += Number(parts[9]) || 0;
            }
        }
        return { rx, tx };
    } catch (_) {
        return { rx: 0, tx: 0 };
    }
}

async function refreshSystemCache() {
    if (isRefreshingSystem) return;
    isRefreshingSystem = true;
    try {
        const [pm2Res, psRes, dfRes] = await Promise.allSettled([
            execFileAsync('pm2', ['jlist'], { timeout: 3500 }),
            execFileAsync('ps', ['-eo', 'pid,comm,%cpu,%mem', '--sort=-%cpu'], { timeout: 2500 }),
            execFileAsync('df', ['-B1', '/'], { timeout: 2000 })
        ]);

        if (pm2Res.status === 'fulfilled' && pm2Res.value.stdout) {
            try {
                const list = JSON.parse(pm2Res.value.stdout);
                cachedPm2 = list.map(p => ({
                    id: p.pm_id,
                    name: p.name,
                    status: p.pm2_env?.status || 'unknown',
                    cpu: p.monit?.cpu ?? 0,
                    memMb: Math.round((p.monit?.memory || 0) / 1024 / 1024),
                    restarts: p.pm2_env?.restart_time ?? 0,
                    uptimeSec: p.pm2_env?.pm_uptime ? Math.max(0, Math.round((Date.now() - p.pm2_env.pm_uptime) / 1000)) : 0
                }));
            } catch (_) {}
        }

        if (psRes.status === 'fulfilled' && psRes.value.stdout) {
            cachedProcesses = psRes.value.stdout.trim().split('\n').slice(1, 9).map(line => {
                const parts = line.trim().split(/\s+/);
                return {
                    pid: Number(parts[0]),
                    cmd: parts[1],
                    cpu: Number(parts[2]),
                    mem: Number(parts[3])
                };
            }).filter(p => Number.isFinite(p.pid));
        }

        if (dfRes.status === 'fulfilled' && dfRes.value.stdout) {
            const rows = dfRes.value.stdout.trim().split('\n');
            if (rows[1]) {
                const cols = rows[1].trim().split(/\s+/);
                const totalBytes = Number(cols[1]);
                const usedBytes = Number(cols[2]);
                if (Number.isFinite(usedBytes) && Number.isFinite(totalBytes) && totalBytes > 0) {
                    cachedDisk = {
                        used: Math.round((usedBytes / (1024 ** 3)) * 10) / 10,
                        total: Math.round((totalBytes / (1024 ** 3)) * 10) / 10
                    };
                }
            }
        }
    } finally {
        isRefreshingSystem = false;
    }
}

function sampleTelemetryPoint() {
    const curCpu = getCpuTimes();
    let cpuPct = 0;
    if (prevCpuTimes) {
        const idleDelta = curCpu.idle - prevCpuTimes.idle;
        const totalDelta = curCpu.total - prevCpuTimes.total;
        if (totalDelta > 0) {
            cpuPct = Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)));
        }
    }
    prevCpuTimes = curCpu;

    const curNet = getNetBytes();
    let netDeltaKb = 0;
    if (prevNetRx > 0) {
        const rxDelta = Math.max(0, curNet.rx - prevNetRx);
        const txDelta = Math.max(0, curNet.tx - prevNetTx);
        netDeltaKb = Math.round((rxDelta + txDelta) / 1024);
    }
    prevNetRx = curNet.rx;
    prevNetTx = curNet.tx;

    const totalMem = Math.round(os.totalmem() / 1024 / 1024);
    const freeMem = Math.round(os.freemem() / 1024 / 1024);
    const usedMem = totalMem - freeMem;
    const ramPct = Math.round((usedMem / totalMem) * 100);

    const load1 = Math.round(os.loadavg()[0] * 100) / 100;
    const now = new Date();
    const timeStr = now.toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' });

    telemetryHistory.push({
        time: timeStr,
        timestamp: now.getTime(),
        cpu: cpuPct,
        ram: ramPct,
        ramUsedMb: usedMem,
        load: load1,
        netKb: netDeltaKb
    });

    if (telemetryHistory.length > MAX_TELEMETRY) {
        telemetryHistory.shift();
    }
}

(function seedTelemetry() {
    const totalMem = Math.round(os.totalmem() / 1024 / 1024);
    const freeMem = Math.round(os.freemem() / 1024 / 1024);
    const usedMem = totalMem - freeMem;
    const ramPct = Math.round((usedMem / totalMem) * 100);
    const baseLoad = Math.round(os.loadavg()[0] * 100) / 100;

    const now = Date.now();
    for (let i = 30; i >= 0; i--) {
        const t = new Date(now - i * 2000);
        const timeStr = t.toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' });
        telemetryHistory.push({
            time: timeStr,
            timestamp: t.getTime(),
            cpu: Math.floor(Math.random() * 6) + 2,
            ram: ramPct,
            ramUsedMb: usedMem,
            load: baseLoad,
            netKb: Math.floor(Math.random() * 25) + 5
        });
    }
})();

function getVps2Metrics() {
    const totalMem = Math.round(os.totalmem() / 1024 / 1024);
    const freeMem = Math.round(os.freemem() / 1024 / 1024);
    const usedMem = totalMem - freeMem;
    const diskUsedGb = cachedDisk.used;
    const diskTotalGb = cachedDisk.total;

    return {
        hostname: os.hostname(),
        ip: '168.144.101.145',
        uptime: Math.round(os.uptime()),
        cores: os.cpus().length,
        loadavg: os.loadavg().map(v => Math.round(v * 100) / 100),
        ram: {
            used: usedMem,
            total: totalMem,
            free: freeMem,
            pct: Math.round((usedMem / totalMem) * 100)
        },
        disk: {
            used: diskUsedGb,
            total: diskTotalGb,
            free: Math.round((diskTotalGb - diskUsedGb) * 10) / 10,
            pct: Math.round((diskUsedGb / diskTotalGb) * 100)
        }
    };
}

function getStatusPayload() {
    const quotaSnap = getQuotaSnapshot();
    const vps1 = getVps1Snapshot();
    const vps2 = getVps2Metrics();
    const cluster = getClusterSnapshot();
    if (!cachedTaskSnap) {
        try { cachedTaskSnap = getTaskMapData(); } catch (_) { cachedTaskSnap = { tasks: [] }; }
    }
    if (!cachedHermesDetails) {
        try { cachedHermesDetails = getHermesDetails(); } catch (_) { cachedHermesDetails = null; }
    }

    const hermesGw = cluster.hermes || {};
    const hermesInfo = cachedHermesDetails || { gateway: hermesGw, jobs: [], recentExecutions: [] };
    const tasks = cachedTaskSnap?.tasks || [];

    return {
        serverTime: new Date().toISOString(),
        quotaUpdatedAt: quotaSnap.updatedAt,
        quotaRefreshing: quotaSnap.refreshing,
        vps2,
        vps1,
        cluster,
        engines: cachedTaskSnap?.engines || readEngineSnapshot(),
        activeAccount: quotaSnap.activeAccount || '--',
        activeEmail: quotaSnap.activeEmail || '--',
        activeModel: quotaSnap.activeModel || 'Gemini 3.8 Flash',
        accounts: quotaSnap.accounts,
        telemetry: telemetryHistory,
        pm2: cachedPm2,
        services: [
            {
                name: 'hermes-gateway',
                kind: 'systemd',
                status: hermesGw.active ? 'active' : (hermesGw.state || 'inactive'),
                subState: hermesGw.subState || 'unknown',
                pid: hermesGw.pid || null,
                memMb: hermesGw.memMb || 0,
                uptimeSec: hermesGw.uptimeSec || 0,
                model: hermesInfo.model || hermesGw.model || 'nvidia/nemotron-3.5-lightning:free',
                provider: hermesInfo.provider || hermesGw.provider || 'openrouter',
                activeJobs: hermesGw.activeJobs || 0,
                runningJobs: hermesGw.runningJobs || 0
            }
        ],
        hermes: hermesInfo,
        tasksSummary: {
            runningCount: tasks.filter(t => t.status === 'running').length,
            totalTracked: tasks.length,
            activeTaskId: cachedTaskSnap?.activeTaskId || null,
            tasks: tasks.slice(0, 6).map(t => ({
                id: t.id,
                shortId: t.shortId,
                title: t.title,
                channel: t.channel,
                engine: t.engine,
                status: t.status,
                statusLabel: t.statusLabel,
                phase: t.phase,
                stepCount: t.stepCount,
                duration: t.duration,
                startTimeIso: t.startTimeIso,
                model: t.model,
                activeTools: t.activeTools,
                errorTools: t.errorTools,
                lastUpdated: t.lastUpdated
            }))
        },
        processes: cachedProcesses,
        githubActions: getGitHubActionsSnapshot()
    };
}

function broadcastStatusStream(force = false) {
    if (statusStreamClients.size === 0) return;
    const now = Date.now();
    const payload = JSON.stringify(getStatusPayload());
    for (const client of statusStreamClients) {
        if (force || (now - client.lastSentAt >= client.intervalMs - 80)) {
            client.lastSentAt = now;
            try {
                client.res.write(`data: ${payload}\n\n`);
            } catch (_) {
                statusStreamClients.delete(client);
            }
        }
    }
}

// Keep live caches synced from taskMap events (file watchers + local probes)
subscribeTaskMap((data) => {
    cachedTaskSnap = data;
    try { cachedHermesDetails = getHermesDetails(); } catch (_) {}
    broadcastStatusStream(true);
});

subscribeGitHubActions(() => {
    broadcastStatusStream(true);
});

refreshSystemCache();
let tickCount = 0;
setInterval(async () => {
    tickCount += 1;
    if (tickCount % 2 === 0) {
        sampleTelemetryPoint();
        try { cachedHermesDetails = getHermesDetails(); } catch (_) {}
    }
    await refreshSystemCache();
    broadcastStatusStream(false);
}, 1000).unref();

app.get('/api/status', (req, res) => {
    res.json(getStatusPayload());
});

app.get('/api/stream', (req, res) => {
    const rawInterval = Number(req.query.interval) || 2000;
    const intervalMs = Math.min(10000, Math.max(1000, rawInterval));
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    const client = { res, intervalMs, lastSentAt: Date.now() };
    statusStreamClients.add(client);

    try {
        res.write(`data: ${JSON.stringify(getStatusPayload())}\n\n`);
    } catch (_) {}

    const keepalive = setInterval(() => {
        try { res.write(': ping\n\n'); } catch (_) {}
    }, 15000);

    req.on('close', () => {
        clearInterval(keepalive);
        statusStreamClients.delete(client);
    });
});

app.post('/api/refresh-quotas', async (req, res) => {
    const state = await refreshAllQuotas();
    broadcastStatusStream(true);
    res.json({
        ok: true,
        updatedAt: state.updatedAt,
        accountsCount: state.accounts.length
    });
});

app.get('/api/github-actions', (req, res) => {
    res.json(getGitHubActionsSnapshot());
});

app.post('/api/github-actions/refresh', async (req, res) => {
    try {
        const snap = await refreshGitHubActions(req.body?.repo, true);
        broadcastStatusStream(true);
        res.json({ ok: true, data: snap });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/github-actions/dispatch', async (req, res) => {
    try {
        const result = await dispatchWorkflow(req.body || {});
        broadcastStatusStream(true);
        res.json(result);
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/github-actions/cancel', async (req, res) => {
    try {
        const result = await cancelWorkflowRun(req.body || {});
        broadcastStatusStream(true);
        res.json(result);
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.get('/task-map', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'task-map.html'));
});

app.get('/projects', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'projects.html'));
});

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, i)).toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

app.get('/api/vps-projects', async (req, res) => {
    const vps = req.query.vps === 'vps1' ? 'vps1' : 'vps2';
    try {
        if (vps === 'vps1') {
            const script = [
                'for d in /home/rdev/* /root/*; do',
                '  [ -d "$d" ] || continue;',
                '  b=$(basename "$d");',
                '  case "$b" in .*|node_modules) continue;; esac;',
                '  sz=$(du -sb "$d" 2>/dev/null | cut -f1);',
                '  mt=$(stat -c %Y "$d" 2>/dev/null);',
                '  gitb=$( [ -d "$d/.git" ] && git -C "$d" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "" );',
                '  echo "$b|$d|${sz:-0}|${mt:-0}|$gitb";',
                'done'
            ].join(' ');
            const { stdout } = await execFileAsync('ssh', ['-o', 'ConnectTimeout=4', '-o', 'BatchMode=yes', 'vps1', script], { timeout: 12000, encoding: 'utf8' });
            const items = stdout.trim().split('\n').filter(Boolean).map(line => {
                const [name, p, szStr, mtStr, gitBranch] = line.split('|');
                const sizeBytes = Number(szStr) || 0;
                const mtime = Number(mtStr) ? new Date(Number(mtStr) * 1000).toISOString() : null;
                return { name, path: p, sizeBytes, sizeFmt: formatBytes(sizeBytes), updatedAt: mtime, isGit: Boolean(gitBranch), gitBranch: gitBranch || null };
            }).sort((a, b) => b.sizeBytes - a.sizeBytes);
            return res.json({ vps: 'vps1', host: 'rdev (43.133.155.156)', count: items.length, projects: items, fetchedAt: new Date().toISOString() });
        }

        const rootDir = '/root';
        const entries = fs.readdirSync(rootDir, { withFileTypes: true })
            .filter(e => e.isDirectory() && !e.name.startsWith('.'));
        const items = await Promise.all(entries.map(async (e) => {
            const fullPath = path.join(rootDir, e.name);
            let sizeBytes = 0;
            let updatedAt = null;
            let gitBranch = null;
            try {
                updatedAt = fs.statSync(fullPath).mtime.toISOString();
            } catch (_) {}
            try {
                const { stdout } = await execFileAsync('du', ['-sb', fullPath], { timeout: 5000, encoding: 'utf8' });
                sizeBytes = Number(stdout.trim().split(/\s+/)[0]) || 0;
            } catch (_) {}
            if (fs.existsSync(path.join(fullPath, '.git'))) {
                try {
                    const { stdout } = await execFileAsync('git', ['-C', fullPath, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 2000, encoding: 'utf8' });
                    gitBranch = stdout.trim() || 'main';
                } catch (_) { gitBranch = 'git'; }
            }
            return { name: e.name, path: fullPath, sizeBytes, sizeFmt: formatBytes(sizeBytes), updatedAt, isGit: Boolean(gitBranch), gitBranch };
        }));
        items.sort((a, b) => b.sizeBytes - a.sizeBytes);
        return res.json({ vps: 'vps2', host: 'rhmtdev (168.144.101.145)', count: items.length, projects: items, fetchedAt: new Date().toISOString() });
    } catch (err) {
        return res.status(500).json({ error: err.message, vps, projects: [] });
    }
});

app.get('/api/task-map', (req, res) => {
    try {
        const snap = getTaskMapData();
        cachedTaskSnap = snap;
        res.json(snap);
    } catch (err) {
        res.status(500).json({ error: err.message, tasks: [] });
    }
});

app.get('/api/task-map/stream', (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    const send = (payload) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    try {
        const snap = getTaskMapData();
        cachedTaskSnap = snap;
        send(snap);
    } catch (err) {
        send({ error: err.message, tasks: [] });
    }
    const unsubscribe = subscribeTaskMap(send);
    const keepalive = setInterval(() => {
        res.write(': ping\n\n');
    }, 15000);
    req.on('close', () => {
        clearInterval(keepalive);
        unsubscribe();
    });
});

app.get('/api/logs', (req, res) => {
    const procName = String(req.query.process || 'rhmt-dashboard').replace(/[^a-zA-Z0-9_-]/g, '');
    const lines = Math.min(100, Math.max(10, Number(req.query.lines) || 35));

    const readTail = (filePath, maxLines = lines) => {
        if (!fs.existsSync(filePath)) return [];
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            return content.trim().split('\n').slice(-maxLines);
        } catch (_) {
            return [];
        }
    };

    if (procName === 'hermes-gateway') {
        const gwLog = '/root/.hermes/logs/gateway.log';
        const errLog = '/root/.hermes/logs/errors.log';
        return res.json({
            process: procName,
            source: 'hermes',
            out: readTail(gwLog, lines),
            err: readTail(errLog, Math.min(20, lines))
        });
    }

    if (procName === 'hermes-errors') {
        const errLog = '/root/.hermes/logs/errors.log';
        return res.json({
            process: procName,
            source: 'hermes',
            out: [],
            err: readTail(errLog, lines)
        });
    }

    if (procName === 'hermes-cron') {
        const details = getHermesDetails();
        const out = [
            `[HERMES GATEWAY] state=${details.gateway?.state || 'unknown'} active=${Boolean(details.gateway?.active)} model=${details.model} (${details.provider})`,
            `[CRON JOBS] total=${details.jobs.length} active=${details.gateway?.activeJobs || 0} running=${details.gateway?.runningJobs || 0}`
        ];
        const err = [];
        for (const job of details.jobs.slice(0, 8)) {
            out.push(`JOB ${job.id} "${job.name}" sched="${job.schedule}" enabled=${job.enabled} last=${job.lastStatus || '--'}`);
        }
        for (const ex of details.recentExecutions.slice(0, 8)) {
            out.push(`EXEC ${ex.execId.slice(0, 12)} job="${ex.name}" status=${ex.status} finished=${ex.finishedAt || 'running'}`);
            if (ex.outputPreview) {
                out.push(`  OUT: ${ex.outputPreview.replace(/\s+/g, ' ')}`);
            }
            if (ex.error) {
                err.push(`EXEC ${ex.execId.slice(0, 12)} (${ex.name}): ${ex.error}`);
            }
        }
        return res.json({
            process: procName,
            source: 'hermes-cron',
            out: out.slice(-lines),
            err: err.slice(-lines)
        });
    }

    const logDir = path.join(os.homedir(), '.pm2', 'logs');
    const outPath = path.join(logDir, `${procName}-out.log`);
    const errPath = path.join(logDir, `${procName}-error.log`);

    res.json({
        process: procName,
        source: 'pm2',
        out: readTail(outPath),
        err: readTail(errPath)
    });
});

// Auto-cleanup CDN files older than 1 hour (supports remote uploads from VPS 1 tg-bot)
const CDN_DIR = path.join(__dirname, 'public', 'cdn');
const CDN_TTL_MS = 60 * 60 * 1000;

function cleanExpiredCdnFiles() {
    try {
        if (!fs.existsSync(CDN_DIR)) {
            fs.mkdirSync(CDN_DIR, { recursive: true });
            return;
        }
        const now = Date.now();
        for (const entry of fs.readdirSync(CDN_DIR)) {
            if (entry.startsWith('.')) continue;
            const fullPath = path.join(CDN_DIR, entry);
            try {
                const stat = fs.statSync(fullPath);
                if (stat.isFile() && (now - stat.mtimeMs >= CDN_TTL_MS)) {
                    fs.unlinkSync(fullPath);
                    console.log(`[CDN CLEANUP] Deleted expired file: ${entry}`);
                }
            } catch (_) {}
        }
    } catch (err) {
        console.error('[CDN CLEANUP ERR]', err.message);
    }
}

cleanExpiredCdnFiles();
setInterval(cleanExpiredCdnFiles, 5 * 60 * 1000).unref();

app.listen(PORT, '0.0.0.0', () => {
    console.log(`[RHMT-DASHBOARD] Listening on http://0.0.0.0:${PORT}`);
});
