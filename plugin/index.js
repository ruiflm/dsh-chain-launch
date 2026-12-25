import { defineTool } from '@deepseek-ai/dsh-tools';
import fs from 'node:fs';
import path from 'node:path';
import { createDashboard, registerDashboardRoutes } from './dashboard-core.js';

export const name = 'chain-launch';
export const inject = ['tools'];

const OPS = ['overview', 'projects', 'roles', 'route'];

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

function score(task, role, projects) {
  const t = String(task || '').toLowerCase();
  let s = 0;
  for (const kw of (role.keywords || [])) if (t.includes(String(kw).toLowerCase())) s += 2;
  const proj = projects.find((p) => p.code === role.project);
  if (proj && ((proj.name && t.includes(proj.name.toLowerCase())) || (proj.path && t.includes(proj.path.toLowerCase())))) s += 1;
  if (role.main_task && t.includes(role.main_task.toLowerCase())) s += 3;
  return s;
}

function inProject(value, project) {
  if (!project) return true;
  return String(value || '').split(/[-_/\\]+/).includes(project);
}

function recentActivity(chainRoot, limit = 8, staleSeconds = 1800, options = {}) {
  const project = String(options.project || '');
  const includeDetails = options.includeDetails === true;
  const reqRoot = path.join(chainRoot, 'router', 'requests');
  const out = [];
  for (const stage of ['processing', 'inbox', 'done', 'failed']) {
    const dir = path.join(reqRoot, stage);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const isResult = name.endsWith('.result.json');
      if ((stage === 'done' || stage === 'failed') && !isResult) continue;
      if ((stage === 'processing' || stage === 'inbox') && isResult) continue;
      const file = path.join(dir, name);
      let st; try { st = fs.statSync(file); } catch { continue; }
      const j = readJson(file, {});
      if (project && !inProject(j.from, project) && !inProject(j.target, project) && !inProject(j.temp_code, project)) continue;
      const at = j.at ? new Date(Number(j.at) * 1000).toISOString() : st.mtime.toISOString();
      const ageSeconds = Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000));
      const pendingStage = stage === 'processing' || stage === 'inbox';
      const stale = pendingStage && ageSeconds > staleSeconds;
      const receiptFile = j.temp_code ? path.join(chainRoot, 'registry', 'receipts', j.temp_code + '.md') : null;
      const receiptPresent = !!(receiptFile && fs.existsSync(receiptFile));
      const effectiveState = stage === 'failed' ? 'failed'
        : pendingStage ? (stale ? 'stale_pending' : 'pending_or_inflight')
          : receiptPresent ? 'returned_unverified'
            : j.state === 'done' ? 'done_without_receipt' : String(j.state || stage);
      const item = {
        stage,
        id: j.id || name.replace(/\.result\.json$|\.json$/, ''),
        from: j.from || null,
        target: j.target || null,
        state: j.state || j.status || stage,
        temp_code: j.temp_code || null,
        receipt_present: receiptPresent,
        effective_state: effectiveState,
        age_seconds: ageSeconds,
        stale,
        at,
        file: path.relative(chainRoot, file),
      };
      if (includeDetails) {
        item.task = String(j.task || '').replace(/\s+/g, ' ').slice(0, 120);
        item.result = String(j.result || j.reason || '').replace(/\s+/g, ' ').slice(0, 160);
      } else {
        item.details_omitted = true;
      }
      out.push(item);
    }
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out.slice(0, Math.max(1, Math.min(Number(limit) || 8, 20)));
}

function recentReceipts(chainRoot, limit = 6, project = '') {
  const dir = path.join(chainRoot, 'registry', 'receipts');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && inProject(name.replace(/\.md$/i, ''), project)) out.push({ name, at: st.mtime.toISOString(), bytes: st.size });
    } catch {}
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out.slice(0, Math.max(1, Math.min(Number(limit) || 6, 20)));
}

export function apply(ctx, config = {}) {
  // Portability (aligned with Studio 1.2.0): no built-in machine-specific registry path.
  // registryDir must come from cordis.patch.yml config or CHAIN_LAUNCH_DSH_REGISTRY.
  const registryDir = String(config.registryDir || process.env.CHAIN_LAUNCH_DSH_REGISTRY || '').trim();
  const registryPath = registryDir ? path.join(registryDir, 'registry.json') : '';
  const rolesPath = registryDir ? path.join(registryDir, 'roles.json') : '';
  const chainRoot = config.chainRoot || (registryDir ? path.dirname(registryDir) : '');
  const staleSeconds = Math.max(60, Number(config.staleSeconds) || 1800);

  if (registryDir) {
    const dashboard = createDashboard({
      registryDir,
      chainRoot,
      staleSeconds,
      boardFile: config.boardFile || undefined,
      routerDb: config.routerDb || undefined,
      receiptDir: config.receiptDir || undefined,
      ledgerFile: config.ledgerFile || undefined,
    });
    ctx.inject(['webServer'], (scoped) => {
      scoped.effect(() => registerDashboardRoutes(scoped.webServer, dashboard), 'chain-launch: dashboard owner routes');
    });
  }

  const tool = defineTool({
    name: 'chain_launch',
    description: '查看本机 DSH 链式启动系统（_chain_launch）的只读状态：项目/会话代号、角色、路由匹配。用于确认某个项目或会话已接入派发，不执行实际派发。',
    timeoutMs: 15000,
    isConcurrencySafe: () => true,
    output: { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v, null, 2) }] },
    parameters: {
      op: { type: 'string', required: true, description: '操作：overview 总览（含最近请求/回执只读摘要）；projects 项目列表；roles 角色表；route 只读路由匹配（需要 task）。' },
      task: { type: 'string', description: 'route 的任务文本，用于按关键词匹配最合适的会话' },
        from: { type: 'string', description: 'route 的发起会话代号（如 P0x-Sxx），可选' },
      project: { type: 'string', description: 'overview/roles 可选：只筛选某个项目代号（如 P05）' },
      includeDetails: { type: 'boolean', description: 'overview 可选，默认 false：不返回任务/结果正文；仅显式传 true 时返回截断预览' },
    },
    async execute(args) {
      const op = String(args?.op || '');
      if (!OPS.includes(op)) throw new Error('Unknown op: ' + op + '; allowed: ' + OPS.join(', '));
      if (!registryDir) throw new Error('chain-launch 未配置 registryDir：请在 cordis.patch.yml 的 config.registryDir 或环境变量 CHAIN_LAUNCH_DSH_REGISTRY 指定链式启动 registry 目录（含 registry.json / roles.json）');
      const reg = readJson(registryPath, { projects: [], sessions: [], active_codes: [] });
      const roles = readJson(rolesPath, {});
      if (op === 'overview') {
        const filter = args.project ? String(args.project) : '';
        const projects = (reg.projects || []).filter((p) => p.code !== 'P00' && (!filter || p.code === filter)).map((p) => ({ code: p.code, name: p.name, path: p.path }));
        const sessions = (reg.sessions || []).filter((s) => !filter || s.project_code === filter).map((s) => ({ code: s.code, project: s.project_code, id: s.id, title: s.title, linkOnly: !!s.link_only }));
        const active = (reg.active_codes || []).filter((c) => !filter || c.startsWith(filter + '-'));
        const roleList = Object.entries(roles).filter(([k]) => !filter || k.startsWith(filter + '-')).map(([k, v]) => ({ code: k, project: v.project, status: v.status || (v.link_only ? 'link_only' : 'executable'), main_task: v.main_task, keywords: v.keywords || [], boundary: v.boundary || '' }));
        const includeDetails = args.includeDetails === true || config.includeDetails === true;
        const options = { project: filter, includeDetails };
        const recentRequests = recentActivity(chainRoot, 8, staleSeconds, options);
        const summary = {};
        for (const r of recentRequests) summary[r.effective_state] = (summary[r.effective_state] || 0) + 1;
        return { registry: registryPath, projects, active_codes: active, sessions, roles: roleList, total: { projects: projects.length, sessions: sessions.length, roles: roleList.length }, recentRequests, recentReceipts: recentReceipts(chainRoot, 6, filter), requestSummary: summary, staleCount: recentRequests.filter((r) => r.stale).length, staleSeconds, detailsIncluded: includeDetails, stateNote: '请求/回执只读派生；returned_unverified=收到回执但未核验执行；stale_pending=processing/inbox 超过 staleSeconds 未完成（看门狗只告警、不改状态）；收到回执或已回流≠已执行/已授权，需另行核验；任务/结果正文默认省略，需显式 includeDetails=true' };
      }
      if (op === 'projects') return { projects: (reg.projects || []).filter((p) => p.code !== 'P00').map((p) => ({ code: p.code, name: p.name, path: p.path })) };
      if (op === 'roles') {
        const filter = args.project ? String(args.project) : '';
        return { roles: Object.entries(roles).filter(([k]) => !filter || k.startsWith(filter + '-')).map(([k, v]) => ({ code: k, project: v.project, status: v.status || (v.link_only ? 'link_only' : 'executable'), main_task: v.main_task, keywords: v.keywords || [], boundary: v.boundary || '' })) };
      }
      if (op === 'route') {
        if (!args.task || !String(args.task).trim()) throw new Error('task is required for route');
        const projects = reg.projects || [];
        const candidates = Object.entries(roles).filter(([code, r]) => code !== args.from && r.status !== 'archived' && !r.link_only).map(([code, r]) => ({ code, score: score(args.task, r, projects), project: r.project, main_task: r.main_task })).sort((a, b) => (b.score - a.score) || a.code.localeCompare(b.code));
        const top = candidates[0] || null;
        const ties = top ? candidates.filter((c) => c.score === top.score) : [];
        return { task: args.task, from: args.from || null, selected: top && top.score > 0 && ties.length === 1 ? top : null, ambiguous: ties.length > 1 && top && top.score > 0, candidates: candidates.slice(0, 10), read_only: true, note: '只读路由预览，不执行派发' };
      }
      throw new Error('Unhandled op');
    },
  });

  ctx.effect(function* () {
    yield ctx.tools.register(tool);
  }, 'chain-launch: read-only status tool');
}
