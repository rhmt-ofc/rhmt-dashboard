const https = require('https');
const fs = require('fs');

// In-memory cache for GitHub Actions snapshot
let cachedSnapshot = {
    repo: 'rhteaster-ui/remotion-runner',
    workflowName: 'Remotion Cloud Render Engine',
    workflowFile: 'render.yml',
    workflowId: 417823938,
    totalRuns: 0,
    activeRun: null,
    latestRun: null,
    stats: {
        successCount: 0,
        failureCount: 0,
        queuedCount: 0,
        inProgressCount: 0,
        avgDurationSec: 0
    },
    runs: [],
    availableRepos: [
        { id: 'rhteaster-ui/remotion-runner', name: 'remotion-runner (Cloud Render Engine)', defaultWorkflow: 'render.yml', hasDispatcher: true },
        { id: 'rhteaster-ui/xiiclass', name: 'xiiclass (Class App)', defaultWorkflow: '', hasDispatcher: false },
        { id: 'rhteaster-ui/My-portofolio', name: 'My-portofolio (Static Web)', defaultWorkflow: '', hasDispatcher: false },
        { id: 'rhmt-ofc/rhmt-ofc', name: 'rhmt-ofc (Profile & CI/CD)', defaultWorkflow: '', hasDispatcher: false }
    ],
    rateLimit: { remaining: 5000, limit: 5000, resetIso: null },
    updatedAt: null,
    refreshing: false,
    error: null
};

let lastFetchTime = 0;
let isFetching = false;
let monitorTimer = null;
const subscribers = new Set();

function resolveTokens() {
    const tokens = {};
    try {
        const creds = fs.readFileSync('/root/.git-credentials', 'utf8');
        for (const line of creds.split('\n')) {
            const m = line.match(/https:\/\/([^:]+):([^@]+)@github\.com/);
            if (m && m[1] && m[2]) {
                tokens[m[1]] = m[2];
            }
        }
    } catch (_) {}
    if (!tokens['rhteaster-ui']) {
        try {
            const tok = fs.readFileSync('/root/.runner_token', 'utf8').trim();
            if (tok) tokens['rhteaster-ui'] = tok;
        } catch (_) {}
    }
    if (!tokens['rhmt-ofc']) {
        try {
            const tok = fs.readFileSync('/root/gh.txt', 'utf8').trim();
            if (tok) tokens['rhmt-ofc'] = tok;
        } catch (_) {}
    }
    return tokens;
}

function getTokenForRepo(repo) {
    const tokens = resolveTokens();
    const owner = (repo || '').split('/')[0] || 'rhteaster-ui';
    return tokens[owner] || tokens['rhteaster-ui'] || tokens['rhmt-ofc'] || process.env.GITHUB_TOKEN || '';
}

function ghRequest(options, postData = null) {
    return new Promise((resolve, reject) => {
        const token = options.token || getTokenForRepo(options.repo);
        const headers = {
            'User-Agent': 'OpsDeck-GitHub-Monitor',
            'Accept': 'application/vnd.github.v3+json',
            ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
            ...(options.headers || {})
        };

        if (postData) {
            headers['Content-Type'] = 'application/json';
            headers['Content-Length'] = Buffer.byteLength(postData);
        }

        const req = https.request({
            hostname: 'api.github.com',
            path: options.path,
            method: options.method || 'GET',
            headers,
            timeout: 10000
        }, (res) => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                let parsed = null;
                try {
                    if (body) parsed = JSON.parse(body);
                } catch (_) {
                    parsed = body;
                }
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    data: parsed
                });
            });
        });

        req.on('timeout', () => {
            req.destroy(new Error('GitHub API request timed out'));
        });
        req.on('error', reject);

        if (postData) {
            req.write(postData);
        }
        req.end();
    });
}

function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '0s';
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function mapStatus(status, conclusion) {
    if (status === 'queued') {
        return { label: 'Antre di Cloud', badge: 'warn', state: 'queued' };
    }
    if (status === 'in_progress') {
        return { label: 'Sedang Render…', badge: 'cool', state: 'in_progress' };
    }
    if (status === 'completed') {
        if (conclusion === 'success') return { label: 'Selesai (Sukses)', badge: 'ok', state: 'success' };
        if (conclusion === 'failure') return { label: 'Gagal', badge: 'bad', state: 'failure' };
        if (conclusion === 'cancelled') return { label: 'Dibatalkan', badge: 'plain', state: 'cancelled' };
        if (conclusion === 'timed_out') return { label: 'Timeout', badge: 'bad', state: 'timed_out' };
        return { label: conclusion || 'Selesai', badge: 'plain', state: conclusion || 'completed' };
    }
    return { label: status || '--', badge: 'plain', state: status || 'unknown' };
}

async function fetchRunArtifacts(repo, runId) {
    try {
        const res = await ghRequest({
            repo,
            path: `/repos/${repo}/actions/runs/${runId}/artifacts`
        });
        if (res.status === 200 && res.data?.artifacts) {
            return res.data.artifacts.map(a => ({
                id: a.id,
                name: a.name,
                sizeMb: Math.round((a.size_in_bytes / 1024 / 1024) * 100) / 100,
                expired: a.expired,
                archiveUrl: a.archive_download_url
            }));
        }
    } catch (_) {}
    return [];
}

async function refreshGitHubActions(repo = 'rhteaster-ui/remotion-runner', force = false) {
    const now = Date.now();
    const hasActive = Boolean(cachedSnapshot.activeRun);
    const ttl = hasActive ? 5000 : 12000;

    if (!force && (now - lastFetchTime < ttl) && cachedSnapshot.updatedAt) {
        return cachedSnapshot;
    }
    if (isFetching) return cachedSnapshot;

    isFetching = true;
    cachedSnapshot.refreshing = true;

    try {
        const res = await ghRequest({
            repo,
            path: `/repos/${repo}/actions/runs?per_page=8`
        });

        if (res.status !== 200) {
            throw new Error(`GitHub API HTTP ${res.status}: ${res.data?.message || 'Error'}`);
        }

        const totalRuns = res.data.total_count || 0;
        const rawRuns = res.data.workflow_runs || [];

        // Track rate limits
        const remaining = Number(res.headers['x-ratelimit-remaining']) || 5000;
        const limit = Number(res.headers['x-ratelimit-limit']) || 5000;
        const resetEpoch = Number(res.headers['x-ratelimit-reset']) || 0;
        const resetIso = resetEpoch ? new Date(resetEpoch * 1000).toISOString() : null;

        // Process recent runs
        let successCount = 0;
        let failureCount = 0;
        let queuedCount = 0;
        let inProgressCount = 0;
        let totalDurationSec = 0;
        let durationSamples = 0;

        const runs = [];
        for (let i = 0; i < rawRuns.length; i++) {
            const r = rawRuns[i];
            const isCompleted = r.status === 'completed';
            const isRunning = r.status === 'in_progress';
            const isQueued = r.status === 'queued';

            if (isQueued) queuedCount++;
            if (isRunning) inProgressCount++;
            if (isCompleted && r.conclusion === 'success') successCount++;
            if (isCompleted && r.conclusion === 'failure') failureCount++;

            let durationSec = 0;
            const startEpoch = r.run_started_at ? Date.parse(r.run_started_at) : Date.parse(r.created_at);
            const endEpoch = isCompleted ? Date.parse(r.updated_at) : Date.now();
            if (Number.isFinite(startEpoch) && Number.isFinite(endEpoch) && endEpoch >= startEpoch) {
                durationSec = Math.round((endEpoch - startEpoch) / 1000);
            }

            if (isCompleted && durationSec > 0) {
                totalDurationSec += durationSec;
                durationSamples++;
            }

            const statusInfo = mapStatus(r.status, r.conclusion);
            const commitMsg = (r.head_commit?.message || r.display_title || '').split('\n')[0].slice(0, 64);

            runs.push({
                id: r.id,
                name: r.name,
                displayTitle: r.display_title || r.name,
                event: r.event,
                status: r.status,
                conclusion: r.conclusion,
                statusLabel: statusInfo.label,
                badgeClass: statusInfo.badge,
                state: statusInfo.state,
                branch: r.head_branch || 'main',
                commitSha: (r.head_sha || '').slice(0, 7),
                commitMsg,
                actor: r.actor?.login || 'rhteaster-ui',
                avatarUrl: r.actor?.avatar_url || '',
                createdAtIso: r.created_at,
                runStartedAtIso: r.run_started_at || r.created_at,
                updatedAtIso: r.updated_at,
                durationSec,
                durationFmt: formatDuration(durationSec),
                htmlUrl: r.html_url,
                artifacts: []
            });
        }

        // Fetch artifacts for the latest 1-2 runs if they are completed & success
        for (let i = 0; i < Math.min(2, runs.length); i++) {
            if (runs[i].conclusion === 'success') {
                runs[i].artifacts = await fetchRunArtifacts(repo, runs[i].id);
            }
        }

        const activeRun = runs.find(r => r.status === 'in_progress' || r.status === 'queued') || null;
        const latestRun = runs[0] || null;

        cachedSnapshot = {
            ...cachedSnapshot,
            repo,
            totalRuns,
            activeRun,
            latestRun,
            stats: {
                successCount,
                failureCount,
                queuedCount,
                inProgressCount,
                avgDurationSec: durationSamples ? Math.round(totalDurationSec / durationSamples) : 0,
                avgDurationFmt: durationSamples ? formatDuration(Math.round(totalDurationSec / durationSamples)) : '--'
            },
            runs,
            rateLimit: { remaining, limit, resetIso },
            updatedAt: new Date().toISOString(),
            refreshing: false,
            error: null
        };

        lastFetchTime = Date.now();
        notifySubscribers(cachedSnapshot);
    } catch (err) {
        cachedSnapshot.refreshing = false;
        cachedSnapshot.error = err.message;
    } finally {
        isFetching = false;
    }

    return cachedSnapshot;
}

async function dispatchWorkflow({ repo = 'rhteaster-ui/remotion-runner', workflow = 'render.yml', branch = 'main', inputs = {} }) {
    const postPayload = JSON.stringify({
        ref: branch || 'main',
        inputs: {
            composition: inputs.composition || '',
            scale: inputs.scale || '1',
            crf: inputs.crf || '22',
            zip_url: inputs.zipUrl || inputs.zip_url || ''
        }
    });

    const res = await ghRequest({
        repo,
        path: `/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
        method: 'POST'
    }, postPayload);

    if (res.status === 204 || res.status === 200 || res.status === 201) {
        // Wait 1.5 seconds so GitHub creates the queued run, then force refresh
        setTimeout(() => {
            refreshGitHubActions(repo, true).catch(() => {});
        }, 1500);
        return {
            ok: true,
            status: res.status,
            message: `Workflow "${workflow}" berhasil ditrigger di ${repo} (branch: ${branch})`
        };
    }

    throw new Error(`Gagal mentrigger workflow (HTTP ${res.status}): ${res.data?.message || 'Error'}`);
}

async function cancelWorkflowRun({ repo = 'rhteaster-ui/remotion-runner', runId }) {
    if (!runId) throw new Error('runId wajib disertakan');

    const res = await ghRequest({
        repo,
        path: `/repos/${repo}/actions/runs/${runId}/cancel`,
        method: 'POST'
    });

    if (res.status === 202 || res.status === 200) {
        setTimeout(() => {
            refreshGitHubActions(repo, true).catch(() => {});
        }, 1000);
        return {
            ok: true,
            status: res.status,
            message: `Workflow run #${runId} berhasil dibatalkan`
        };
    }

    throw new Error(`Gagal membatalkan run #${runId} (HTTP ${res.status}): ${res.data?.message || 'Error'}`);
}

function getGitHubActionsSnapshot() {
    return cachedSnapshot;
}

function subscribeGitHubActions(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
}

function notifySubscribers(data) {
    for (const fn of subscribers) {
        try { fn(data); } catch (_) {}
    }
}

function startGitHubActionsMonitor() {
    if (monitorTimer) return;
    refreshGitHubActions('rhteaster-ui/remotion-runner', true).catch(() => {});

    monitorTimer = setInterval(() => {
        const hasActive = Boolean(cachedSnapshot.activeRun);
        // If active run, poll every 6s; otherwise every 24s
        const now = Date.now();
        const interval = hasActive ? 6000 : 24000;
        if (now - lastFetchTime >= interval) {
            refreshGitHubActions('rhteaster-ui/remotion-runner').catch(() => {});
        }
    }, 3000);
    monitorTimer.unref();
}

module.exports = {
    getGitHubActionsSnapshot,
    refreshGitHubActions,
    dispatchWorkflow,
    cancelWorkflowRun,
    subscribeGitHubActions,
    startGitHubActionsMonitor
};
