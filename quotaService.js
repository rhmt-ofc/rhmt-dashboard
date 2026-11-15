const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const ACCOUNTS_DIR = '/root/.gemini/antigravity-cli/accounts';
const PROFILES_DIR = '/tmp/agy_quota_profiles';
const CACHE_FILE = path.join(__dirname, 'data', 'live_quotas_cache.json');
const SETTINGS_FILE = '/root/.gemini/antigravity-cli/settings.json';
const BOT_MODEL_FILE = '/root/tg-agent-bot/model_config.json';
const REFRESH_INTERVAL_MS = 3 * 60 * 1000;
const VPS1_POLL_MS = 15 * 1000;

let quotaState = {
    updatedAt: null,
    refreshing: false,
    lastError: null,
    accounts: []
};

let vps1State = {
    hostname: 'rdev',
    ip: '43.133.155.156',
    port: 2000,
    reachable: false,
    updatedAt: null,
    uptime: null,
    cores: null,
    loadavg: [0, 0, 0],
    ram: { used: 0, total: 0, free: 0, pct: 0 }
};

function readJsonSafe(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function getActiveTokenEmail() {
    const tokenPaths = [
        '/root/.gemini/antigravity-cli/antigravity-oauth-token',
        '/home/rdev/.gemini/antigravity-cli/antigravity-oauth-token'
    ];
    for (const p of tokenPaths) {
        const data = readJsonSafe(p);
        if (data && data.id_token_email) return String(data.id_token_email).trim();
    }
    return null;
}

function getActiveModel() {
    const settings = readJsonSafe(SETTINGS_FILE);
    if (settings && settings.model) return String(settings.model).trim();
    const botCfg = readJsonSafe(BOT_MODEL_FILE);
    if (botCfg && botCfg.activeModel) return String(botCfg.activeModel).trim();
    return 'Gemini 3.8 Flash';
}

function listUniqueAccounts() {
    if (!fs.existsSync(ACCOUNTS_DIR)) return [];
    const files = fs.readdirSync(ACCOUNTS_DIR).filter(f => !f.startsWith('.') && f.endsWith('.json')).sort();
    const seenEmails = new Set();
    const accounts = [];

    for (const f of files) {
        const alias = f.replace(/\.json$/, '');
        const fullPath = path.join(ACCOUNTS_DIR, f);
        const data = readJsonSafe(fullPath);
        if (!data) continue;
        const email = String(data.id_token_email || data.email || `${alias}@local`).trim();
        const key = email.toLowerCase();
        if (seenEmails.has(key)) continue;
        seenEmails.add(key);
        accounts.push({ alias, name: email.split('@')[0], email, tokenPath: fullPath });
    }
    return accounts;
}

function ensureProfile(alias, tokenPath) {
    const profileHome = path.join(PROFILES_DIR, alias);
    const agyDir = path.join(profileHome, '.gemini', 'antigravity-cli');
    fs.mkdirSync(agyDir, { recursive: true });
    fs.copyFileSync(tokenPath, path.join(agyDir, 'antigravity-oauth-token'));
    return profileHome;
}

function formatUtcReset(isoStr) {
    if (!isoStr) return '';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    return d.toISOString().replace('T', ' ').slice(0, 19);
}

function normalizeBucket(bucket, fallbackFull = false) {
    if (!bucket) {
        return {
            pct: fallbackFull ? '100%' : '--',
            pctNum: fallbackFull ? 100 : null,
            reset: '',
            resetIso: null,
            disabled: false,
            note: fallbackFull ? 'Siap penuh' : ''
        };
    }
    const disabled = Boolean(bucket.disabled);
    const rawFrac = Number(bucket.remaining_fraction ?? 1);
    const pctNum = disabled ? 0 : Math.max(0, Math.min(100, Math.round(rawFrac * 100)));
    return {
        pct: disabled ? '0%' : `${pctNum}%`,
        pctNum,
        reset: formatUtcReset(bucket.reset_time),
        resetIso: bucket.reset_time || null,
        disabled,
        note: disabled ? 'Terkunci (Weekly 0%)' : ''
    };
}

function extractQuotaDetails(groups) {
    const list = Array.isArray(groups) ? groups : [];
    const gemGroup = list.find(g => /gemini models/i.test(g.name || '')) || list.find(g => /gemini/i.test(g.name || '') && !/argon/i.test(g.name || ''));
    const claGroup = list.find(g => /claude/i.test(g.name || '')) || list.find(g => /3p/i.test(g.buckets?.[0]?.id || ''));

    const findBucket = (group, win) => (group?.buckets || []).find(b => b.window === win || (b.id || '').endsWith(win));

    const gemW = findBucket(gemGroup, 'weekly');
    const gem5 = findBucket(gemGroup, '5h');
    const claW = findBucket(claGroup, 'weekly');
    const cla5 = findBucket(claGroup, '5h');

    const gemWeekly = normalizeBucket(gemW, false);
    const gem5h = gem5 ? normalizeBucket(gem5, false) : normalizeBucket(null, gemWeekly.pctNum === 100);
    const claudeWeekly = normalizeBucket(claW, false);
    const claude5h = cla5 ? normalizeBucket(cla5, false) : normalizeBucket(null, claudeWeekly.pctNum === 100);

    return {
        geminiWeekly: gemWeekly,
        gemini5h: gem5h,
        claudeWeekly,
        claude5h
    };
}

function mapTierToPlan(tier) {
    if (!tier || (!tier.id && !tier.name)) return null;
    const id = String(tier.id || '').trim();
    const name = String(tier.name || '').trim();
    const low = `${id} ${name}`.toLowerCase();
    let label = name || id;
    if (low.includes('ultra')) label = 'AI Ultra';
    else if (low.includes('pro')) label = 'AI Pro';
    else if (low.includes('free') || low.includes('starter')) label = 'Free';
    return { id, name, label };
}

async function fetchAccountPlan(profileHome, groups) {
    try {
        const tokFile = path.join(profileHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
        const raw = readJsonSafe(tokFile);
        const tok = raw?.token?.access_token;
        if (tok) {
            const res = await fetch('https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:loadCodeAssist', {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${tok}`,
                    'Content-Type': 'application/json',
                    'User-Agent': 'antigravity/1.15.8 linux/amd64'
                },
                body: JSON.stringify({
                    metadata: { ideType: 'ANTIGRAVITY', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }
                }),
                signal: AbortSignal.timeout(5000)
            });
            if (res.ok) {
                const data = await res.json().catch(() => null);
                const tier = data?.paidTier || data?.currentTier;
                const mapped = mapTierToPlan(tier);
                if (mapped) return mapped;
            }
        }
    } catch (_) {}

    const list = Array.isArray(groups) ? groups : [];
    if (list.some(g => /argon/i.test(g.name || ''))) {
        return { id: 'g1-pro-tier', name: 'Google AI Pro', label: 'AI Pro' };
    }
    return null;
}

async function fetchAccountQuota(acc, prevPlan = null) {
    const profileHome = ensureProfile(acc.alias, acc.tokenPath);
    try {
        const { stdout } = await execFileAsync(
            '/usr/local/bin/agy',
            ['-p', '/usage', '--output-format', 'json'],
            {
                env: { ...process.env, HOME: profileHome },
                timeout: 18000,
                maxBuffer: 1024 * 1024
            }
        );
        const parsed = JSON.parse(stdout);
        const groups = parsed?.command?.data?.groups;
        if (!groups) {
            return {
                alias: acc.alias,
                name: acc.name,
                email: acc.email,
                plan: prevPlan,
                success: false,
                error: parsed?.error?.message || 'Respons kuota kosong',
                fetchedAt: new Date().toISOString(),
                details: {}
            };
        }
        const plan = (await fetchAccountPlan(profileHome, groups)) || prevPlan;
        return {
            alias: acc.alias,
            name: acc.name,
            email: acc.email,
            plan,
            success: true,
            fetchedAt: new Date().toISOString(),
            details: extractQuotaDetails(groups)
        };
    } catch (err) {
        return {
            alias: acc.alias,
            name: acc.name,
            email: acc.email,
            plan: prevPlan,
            success: false,
            error: err.message ? err.message.slice(0, 120) : 'Timeout',
            fetchedAt: new Date().toISOString(),
            details: {}
        };
    }
}

async function refreshAllQuotas() {
    if (quotaState.refreshing) return quotaState;
    quotaState.refreshing = true;
    try {
        const list = listUniqueAccounts();
        const prevMap = new Map(quotaState.accounts.map(a => [a.email.toLowerCase(), a]));
        const next = [];

        for (const acc of list) {
            const prev = prevMap.get(acc.email.toLowerCase());
            const res = await fetchAccountQuota(acc, prev?.plan || null);
            if (!res.success && prev) {
                next.push({ ...prev, plan: res.plan || prev.plan || null, stale: true, lastError: res.error });
            } else {
                next.push(res);
            }
        }

        quotaState.accounts = next;
        quotaState.updatedAt = new Date().toISOString();
        quotaState.lastError = null;
        fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
        fs.writeFileSync(CACHE_FILE, JSON.stringify({ updatedAt: quotaState.updatedAt, accounts: next }, null, 2));
    } catch (err) {
        quotaState.lastError = err.message;
    } finally {
        quotaState.refreshing = false;
    }
    return quotaState;
}

async function pollVps1Metrics() {
    try {
        const cmd = "echo \"$(hostname)|$(cut -d' ' -f1 /proc/uptime)|$(nproc)|$(cat /proc/loadavg | awk '{print $1,$2,$3}')|$(free -m | awk 'NR==2 {print $2,$3,$4}')\"";
        const { stdout } = await execFileAsync(
            'ssh',
            ['-o', 'ConnectTimeout=3', '-o', 'BatchMode=yes', 'vps1', cmd],
            { timeout: 5000, encoding: 'utf8' }
        );
        const parts = stdout.trim().split('|');
        if (parts.length === 5) {
            const loads = parts[3].trim().split(/\s+/).map(Number);
            const mem = parts[4].trim().split(/\s+/).map(Number);
            const total = mem[0] || 2048;
            const used = mem[1] || 0;
            const free = mem[2] || Math.max(0, total - used);
            vps1State = {
                hostname: parts[0] || 'rdev',
                ip: '43.133.155.156',
                port: 2000,
                reachable: true,
                updatedAt: new Date().toISOString(),
                uptime: Math.round(Number(parts[1]) || 0),
                cores: Number(parts[2]) || 2,
                loadavg: loads.map(v => Math.round((v || 0) * 100) / 100),
                ram: {
                    used,
                    total,
                    free,
                    pct: total > 0 ? Math.round((used / total) * 100) : 0
                }
            };
        }
    } catch (_) {
        vps1State.reachable = false;
    }
}

function loadInitialCache() {
    const cached = readJsonSafe(CACHE_FILE);
    if (cached && Array.isArray(cached.accounts) && cached.accounts.length) {
        quotaState.accounts = cached.accounts;
        quotaState.updatedAt = cached.updatedAt || null;
    } else {
        quotaState.accounts = listUniqueAccounts().map(acc => ({
            alias: acc.alias,
            name: acc.name,
            email: acc.email,
            success: false,
            loading: true,
            details: {}
        }));
    }
}

function getQuotaSnapshot() {
    const activeEmail = getActiveTokenEmail();
    const accounts = quotaState.accounts.map(acc => ({
        ...acc,
        isActive: Boolean(activeEmail && acc.email && activeEmail.toLowerCase() === acc.email.toLowerCase())
    }));
    const activeObj = accounts.find(a => a.isActive) || accounts[0] || null;
    return {
        updatedAt: quotaState.updatedAt,
        refreshing: quotaState.refreshing,
        lastError: quotaState.lastError,
        activeAccount: activeObj ? activeObj.name : null,
        activeEmail: activeEmail || (activeObj ? activeObj.email : null),
        activeModel: getActiveModel(),
        accounts
    };
}

function getVps1Snapshot() {
    return vps1State;
}

function startMonitors() {
    loadInitialCache();
    pollVps1Metrics();
    refreshAllQuotas();
    setInterval(pollVps1Metrics, VPS1_POLL_MS).unref();
    setInterval(refreshAllQuotas, REFRESH_INTERVAL_MS).unref();
}

module.exports = {
    startMonitors,
    refreshAllQuotas,
    getQuotaSnapshot,
    getVps1Snapshot
};
