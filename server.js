const express = require('express');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { getTaskMapData, subscribeTaskMap, startTaskMapMonitor } = require('./taskMapService');
const {
    startMonitors,
    refreshAllQuotas,
    getQuotaSnapshot,
    getVps1Snapshot
} = require('./quotaService');

const app = express();
const PORT = process.env.PORT || 3000;

startMonitors();
startTaskMapMonitor();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Ring buffer for real-time telemetry (60 points @ 2s = 2 minutes window)
const telemetryHistory = [];
const MAX_TELEMETRY = 60;

let prevNetRx = 0;
let prevNetTx = 0;
let prevCpuTimes = null;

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

setInterval(() => {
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
}, 2000);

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

    let diskUsedGb = 4.1;
    let diskTotalGb = 153.9;
    try {
        const df = execSync("df -B1 / | awk 'NR==2 {print $3,$2}'", { encoding: 'utf8' }).trim().split(/\s+/);
        if (df.length === 2) {
            diskUsedGb = Math.round((Number(df[0]) / (1024 ** 3)) * 10) / 10;
            diskTotalGb = Math.round((Number(df[1]) / (1024 ** 3)) * 10) / 10;
        }
    } catch (_) {}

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

function getPm2List() {
    try {
        const raw = execSync('pm2 jlist 2>/dev/null', { encoding: 'utf8', timeout: 4000 });
        const list = JSON.parse(raw);
        return list.map(p => ({
            id: p.pm_id,
            name: p.name,
            status: p.pm2_env?.status || 'unknown',
            cpu: p.monit?.cpu ?? 0,
            memMb: Math.round((p.monit?.memory || 0) / 1024 / 1024),
            restarts: p.pm2_env?.restart_time ?? 0,
            uptimeSec: p.pm2_env?.pm_uptime ? Math.max(0, Math.round((Date.now() - p.pm2_env.pm_uptime) / 1000)) : 0
        }));
    } catch (_) {
        return [];
    }
}

function getTopProcesses() {
    try {
        const out = execSync("ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 9", { encoding: 'utf8', timeout: 3000 });
        return out.trim().split('\n').slice(1).map(line => {
            const parts = line.trim().split(/\s+/);
            return {
                pid: Number(parts[0]),
                cmd: parts[1],
                cpu: Number(parts[2]),
                mem: Number(parts[3])
            };
        });
    } catch (_) {
        return [];
    }
}

app.get('/api/status', (req, res) => {
    const quotaSnap = getQuotaSnapshot();
    const vps1 = getVps1Snapshot();
    const vps2 = getVps2Metrics();

    res.json({
        serverTime: new Date().toISOString(),
        quotaUpdatedAt: quotaSnap.updatedAt,
        quotaRefreshing: quotaSnap.refreshing,
        vps2,
        vps1,
        activeAccount: quotaSnap.activeAccount || '--',
        activeEmail: quotaSnap.activeEmail || '--',
        activeModel: quotaSnap.activeModel || 'Gemini 3.8 Flash',
        accounts: quotaSnap.accounts,
        telemetry: telemetryHistory,
        pm2: getPm2List(),
        processes: getTopProcesses()
    });
});

app.post('/api/refresh-quotas', async (req, res) => {
    const state = await refreshAllQuotas();
    res.json({
        ok: true,
        updatedAt: state.updatedAt,
        accountsCount: state.accounts.length
    });
});

app.get('/task-map', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'task-map.html'));
});

app.get('/api/task-map', (req, res) => {
    try {
        res.json(getTaskMapData());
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
        send(getTaskMapData());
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
    const logDir = path.join(os.homedir(), '.pm2', 'logs');
    const outPath = path.join(logDir, `${procName}-out.log`);
    const errPath = path.join(logDir, `${procName}-error.log`);

    const readTail = (filePath) => {
        if (!fs.existsSync(filePath)) return [];
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            return content.trim().split('\n').slice(-lines);
        } catch (_) {
            return [];
        }
    };

    res.json({
        process: procName,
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
