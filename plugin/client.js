window.__ModuleLoader__.load({
  id: 'dsh-chain-launch',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useMemo, useCallback, useRef } = React;
    const API = '/chain-launch-dashboard/api';
    const PANEL_ID = 'chain-launch-board';

    const KIND_LABELS = {
      both: '综合参与',
      source: '发起方',
      target: '承接 / 执行',
      observer: '观察 / 审计',
    };
    const STATE_LABELS = {
      pending_or_inflight: '在飞',
      pending: '待执行',
      running: '执行中',
      stale_pending: '陈旧待回流',
      returned_unverified: '已回流 · 待核验',
      done_without_receipt: '完成但缺回执',
      failed: '执行失败',
      done: '完成',
      verified: '运行证明已验证',
      draft: '草稿',
      approved: '已批准',
      succeeded: '全部验证通过',
      completed_with_issues: '完成 · 含未通过节点',
      blocked_capability: '能力绑定阻断',
      cancelled: '已取消',
      dryrun: '试运行',
      unknown: '未知',
    };
    const KIND_OPTIONS = Object.keys(KIND_LABELS);
    const SESSION_VIEW_STORAGE_KEY = 'dsh-chain-launch.sessions-view.v1';
    const SESSION_KIND_FILTERS = ['all', 'enabled', 'source', 'target', 'observer'];
    const WORKER_CONTROL_MTIME_STALE_SECONDS = 300;
    function defaultSessionView() {
      return { filter: 'all', projectFilter: 'all', groupFilter: 'all', searchQuery: '', collapsedGroups: [] };
    }
    function readSessionView() {
      const fallback = defaultSessionView();
      try {
        const storage = window.localStorage;
        if (!storage) return fallback;
        const raw = storage.getItem(SESSION_VIEW_STORAGE_KEY);
        if (!raw) return fallback;
        const saved = JSON.parse(raw);
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return fallback;
        return {
          filter: SESSION_KIND_FILTERS.includes(saved.filter) ? saved.filter : 'all',
          projectFilter: typeof saved.projectFilter === 'string' && saved.projectFilter ? saved.projectFilter.slice(0, 64) : 'all',
          groupFilter: typeof saved.groupFilter === 'string' && saved.groupFilter ? saved.groupFilter.slice(0, 80) : 'all',
          searchQuery: typeof saved.searchQuery === 'string' ? saved.searchQuery.slice(0, 120) : '',
          collapsedGroups: Array.isArray(saved.collapsedGroups) ? [...new Set(saved.collapsedGroups.filter((x) => typeof x === 'string' && x).slice(0, 64))] : [],
        };
      } catch { return fallback; }
    }
    function persistSessionView(value) {
      try {
        const storage = window.localStorage;
        if (storage) storage.setItem(SESSION_VIEW_STORAGE_KEY, JSON.stringify(value));
      } catch { /* browser storage unavailable: filters still work for this component lifetime */ }
    }
    const UNASSIGNED_PROJECT_FILTER = '__unassigned__';
    function projectMemberships(person) {
      if (Array.isArray(person && person.projects)) return [...new Set(person.projects.filter((code) => typeof code === 'string' && code))];
      return person && person.project ? [String(person.project)] : [];
    }
    function projectMembershipNames(person) {
      const names = person && person.project_names && typeof person.project_names === 'object' ? person.project_names : {};
      return projectMemberships(person).map((code) => names[code] || (person.project === code ? person.project_name : code) || code);
    }
    const VIEWS = [
      { id: 'sessions', label: '分组态势', glyph: '◎', hint: '各组派发往来、回流状态与参与会话' },
      { id: 'collaboration', label: '协作分组', glyph: '◈', hint: '分组配置、协同模式、中心与权责' },
      { id: 'bindings', label: '能力与绑定', glyph: '⬡', hint: '受派能力信封与绑定准入' },
      { id: 'execution', label: 'Host 执行与回执', glyph: '⇄', hint: 'Host 原生执行、回执与历史脉搏' },
      { id: 'context', label: '上下文审计', glyph: '▤', hint: 'L0–L3 口径与台账堆积检查' },
    ];

    function formatClock(value) {
      if (value === null || value === undefined || value === '') return '—';
      let ms = NaN;
      if (typeof value === 'number') ms = value < 1e12 ? value * 1000 : value;
      else ms = Date.parse(String(value));
      if (!Number.isFinite(ms)) return '—';
      return new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(ms));
    }

    function relativeTime(value) {
      if (value === null || value === undefined) return '暂无记录';
      let ms = NaN;
      if (typeof value === 'number') ms = value < 1e12 ? value * 1000 : value;
      else ms = Date.parse(String(value));
      if (!Number.isFinite(ms)) return '暂无记录';
      const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
      if (sec < 45) return '刚刚';
      if (sec < 3600) return `${Math.round(sec / 60)} 分钟前`;
      if (sec < 86400) return `${Math.round(sec / 3600)} 小时前`;
      return `${Math.round(sec / 86400)} 天前`;
    }

    function duration(seconds) {
      const s = Number(seconds) || 0;
      if (s < 60) return `${s} 秒`;
      const m = Math.floor(s / 60);
      const r = s % 60;
      if (m < 60) return r ? `${m} 分 ${r} 秒` : `${m} 分`;
      return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
    }

    function formatBytes(value) {
      const n = Number(value) || 0;
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
      return `${(n / 1024 / 1024).toFixed(1)} MB`;
    }

    function stateTone(state) {
      if (state === 'returned_unverified' || state === 'done') return 'ok';
      if (state === 'failed') return 'bad';
      if (state === 'stale_pending' || state === 'done_without_receipt') return 'warn';
      if (state === 'pending_or_inflight' || state === 'pending' || state === 'running') return 'active';
      return 'neutral';
    }

    async function requestJson(url, options) {
      let response;
      try {
        response = await fetch(url, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, options || {}));
      } catch {
        throw new Error('无法连接本机看板接口。');
      }
      let body = null;
      try { body = await response.json(); } catch {}
      if (!response.ok || !body || body.ok === false) {
        const message = body && body.error && body.error.message
          ? body.error.message
          : response.status === 401 ? '桌面会话尚未通过认证（HTTP 401）。' : `看板接口返回 HTTP ${response.status}。`;
        throw new Error(message);
      }
      return body;
    }

        // Canonical, single-layer panel stylesheet. Organised by component; no appended override stylesheets.
    const PANEL_CSS = `
      .cld-root *, .cld-root *::before, .cld-root *::after {
        box-sizing: border-box;
      }
      .cld-root button, .cld-root input, .cld-root select, .cld-root textarea {
        font: inherit;
        color: inherit;
      }
      .cld-root[data-view="sessions"] [data-view-group]:not([data-view-group~="sessions"]) {
        display: none;
      }
      .cld-root[data-view="collaboration"] [data-view-group]:not([data-view-group~="collaboration"]) {
        display: none;
      }
      .cld-root[data-view="bindings"] [data-view-group]:not([data-view-group~="bindings"]) {
        display: none;
      }
      .cld-root[data-view="execution"] [data-view-group]:not([data-view-group~="execution"]) {
        display: none;
      }
      .cld-root[data-view="context"] [data-view-group]:not([data-view-group~="context"]) {
        display: none;
      }
      .cld-root[data-view="execution"] .cld-grid {
        grid-template-columns: minmax(0, 1fr);
      }
      .cld-exec-stats {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-bottom: 12px;
      }
      .cld-exec-banner {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        align-items: center;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface-2);
        border-radius: 11px;
        padding: 9px 11px;
        margin-bottom: 12px;
        font-size: 11px;
        color: var(--cld-muted);
      }
      .cld-exec-banner b {
        color: var(--cld-text);
      }
      .cld-exec-detail {
        color: var(--cld-muted);
        font-size: 10px;
        line-height: 1.55;
        white-space: normal;
      }
      .cld-tag-ok {
        color: var(--cld-ok);
        font-weight: 700;
      }
      .cld-eyebrow::before {
        content: '';
        width: 18px;
        height: 2px;
        border-radius: 2px;
        background: var(--cld-brand);
      }
      .cld-live-dot.loading {
        background: var(--cld-warn);
        box-shadow: 0 0 0 4px color-mix(in srgb, var(--cld-warn) 16%, transparent);
        animation: cld-pulse 1.2s ease-in-out infinite;
      }
      @keyframes cld-pulse { 50% { opacity: .4; } }
      @keyframes cld-enter { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: none; } }
      .cld-alert.warn {
        border-color: color-mix(in srgb, var(--cld-warn) 38%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 9%, var(--cld-surface));
      }
      .cld-alert-title {
        font-weight: 700;
        margin-bottom: 2px;
      }
      .cld-alert-body {
        color: var(--cld-muted);
        font-size: 12px;
        flex: 1;
      }
      .cld-metric-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        color: var(--cld-muted);
        font-size: 12px;
        font-weight: 600;
      }
      .cld-metric-glyph {
        color: var(--cld-accent, var(--cld-brand));
        font-size: 16px;
        opacity: .9;
      }
      .cld-metric-sub {
        color: var(--cld-muted);
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cld-grid > .cld-panel {
        align-self: start;
        height: fit-content;
      }
      .cld-toolbar {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
      }
      .cld-session-filter.grow {
        flex: 1 1 180px;
      }
      .cld-list {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .cld-person {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        border: 1px solid var(--cld-border);
        border-radius: 13px;
        background: var(--cld-surface);
        padding: 12px 12px 11px;
        transition: border-color .14s ease, background .14s ease;
      }
      .cld-person:hover {
        border-color: var(--cld-border-strong);
      }
      .cld-person.off {
        opacity: .58;
      }
      .cld-avatar {
        flex: 0 0 auto;
        width: 38px;
        height: 38px;
        border-radius: 11px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 13px;
        font-weight: 800;
        letter-spacing: -.02em;
        background: color-mix(in srgb, var(--cld-brand) 15%, var(--cld-surface-2));
        color: var(--cld-brand);
        border: 1px solid color-mix(in srgb, var(--cld-brand) 25%, var(--cld-border));
      }
      .cld-avatar.source {
        background: color-mix(in srgb, var(--cld-ok) 14%, var(--cld-surface-2));
        color: var(--cld-ok);
        border-color: color-mix(in srgb, var(--cld-ok) 28%, var(--cld-border));
      }
      .cld-avatar.target {
        background: color-mix(in srgb, var(--cld-warn) 15%, var(--cld-surface-2));
        color: var(--cld-warn);
        border-color: color-mix(in srgb, var(--cld-warn) 30%, var(--cld-border));
      }
      .cld-avatar.observer {
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        border-color: var(--cld-border);
      }
      .cld-person-main {
        min-width: 0;
        flex: 1;
      }
      .cld-person-top {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        justify-content: space-between;
      }
      .cld-person-title {
        font-size: 13px;
        font-weight: 700;
        line-height: 1.35;
        overflow-wrap: anywhere;
      }
      .cld-pool-card .cld-person-title {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .cld-code {
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 11px;
        letter-spacing: .01em;
        color: var(--cld-muted);
      }
      .cld-badges {
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
        margin-top: 5px;
        align-items: center;
      }
      .cld-badge {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border-radius: 6px;
        padding: 2px 6px;
        font-size: 10px;
        font-weight: 650;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        white-space: nowrap;
      }
      .cld-badge.source {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 8%, transparent);
      }
      .cld-badge.ok {
        color: var(--cld-ok);
        border-color: color-mix(in srgb, var(--cld-ok) 32%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 8%, transparent);
      }
      .cld-badge.warn {
        color: var(--cld-warn);
        border-color: color-mix(in srgb, var(--cld-warn) 32%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 8%, transparent);
      }
      .cld-badge.bad {
        color: var(--cld-bad);
        border-color: color-mix(in srgb, var(--cld-bad) 32%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 8%, transparent);
      }
      .cld-badge.active {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 30%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 8%, transparent);
      }
      .cld-person-stats {
        display: flex;
        gap: 6px 14px;
        flex-wrap: wrap;
        margin-top: 8px;
        color: var(--cld-muted);
        font-size: 11px;
      }
      .cld-person-stats b {
        color: var(--cld-text);
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .cld-note {
        margin: 8px 0 0;
        padding: 7px 9px;
        border-radius: 8px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 11px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        border-left: 2px solid var(--cld-border-strong);
      }
      .cld-row-actions {
        display: flex;
        gap: 5px;
        align-items: center;
        flex: 0 0 auto;
      }
      .cld-switch {
        width: 32px;
        height: 19px;
        border-radius: 999px;
        border: 1px solid var(--cld-border-strong);
        background: var(--cld-surface-2);
        padding: 2px;
        display: inline-flex;
        align-items: center;
        transition: background .15s ease;
      }
      .cld-edit {
        margin-top: 10px;
        border-top: 1px dashed var(--cld-border-strong);
        padding-top: 10px;
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }
      .cld-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .cld-field.wide {
        grid-column: 1 / -1;
      }
      .cld-label {
        font-size: 10px;
        font-weight: 700;
        color: var(--cld-muted);
        letter-spacing: .04em;
      }
      .cld-edit-actions {
        grid-column: 1 / -1;
        display: flex;
        justify-content: flex-end;
        gap: 6px;
      }
      .cld-empty {
        text-align: center;
        padding: 32px 14px 30px;
        color: var(--cld-muted);
      }
      .cld-empty-icon {
        width: 54px;
        height: 54px;
        border-radius: 16px;
        margin: 0 auto 11px;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--cld-brand);
        background: color-mix(in srgb, var(--cld-brand) 9%, var(--cld-surface-2));
        border: 1px solid color-mix(in srgb, var(--cld-brand) 22%, var(--cld-border));
      }
      .cld-empty strong {
        display: block;
        color: var(--cld-text);
        font-size: 14px;
        margin-bottom: 4px;
      }
      .cld-empty span {
        display: block;
        max-width: 360px;
        margin: 0 auto 13px;
        font-size: 12px;
      }
      .cld-section-label {
        font-size: 10px;
        font-weight: 750;
        letter-spacing: .1em;
        color: var(--cld-muted);
        text-transform: uppercase;
        margin: 2px 0 9px;
      }
      .cld-meter {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 7px 0;
        font-size: 11px;
      }
      .cld-meter-label {
        width: 110px;
        flex: 0 0 auto;
        color: var(--cld-muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cld-meter-track {
        flex: 1;
        height: 6px;
        background: var(--cld-surface-2);
        border-radius: 99px;
        overflow: hidden;
      }
      .cld-meter-fill {
        height: 100%;
        border-radius: inherit;
        background: var(--cld-brand);
        min-width: 2px;
      }
      .cld-meter-fill.ok {
        background: var(--cld-ok);
      }
      .cld-meter-fill.warn {
        background: var(--cld-warn);
      }
      .cld-meter-fill.bad {
        background: var(--cld-bad);
      }
      .cld-meter-fill.neutral {
        background: var(--cld-idle);
      }
      .cld-meter-value {
        width: 28px;
        text-align: right;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .cld-divider {
        height: 1px;
        background: var(--cld-border);
        margin: 15px 0;
      }
      .cld-kv {
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 6px 10px;
        font-size: 11px;
      }
      .cld-kv dt {
        color: var(--cld-muted);
      }
      .cld-kv dd {
        margin: 0;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .cld-quick {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .cld-quick-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 8px;
        border: 1px solid var(--cld-border);
        border-radius: 9px;
        background: var(--cld-surface);
      }
      .cld-quick-row > div {
        min-width: 0;
        flex: 1;
      }
      .cld-quick-title {
        font-size: 11px;
        font-weight: 650;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cld-table-wrap {
        overflow-x: auto;
      }
      .cld-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
      }
      .cld-table tr:hover td {
        background: color-mix(in srgb, var(--cld-brand) 4%, transparent);
      }
      .cld-route {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      }
      .cld-arrow {
        color: var(--cld-brand);
      }
      .cld-receipt-dots {
        display: inline-flex;
        gap: 4px;
        align-items: center;
      }
      .cld-dotmeta {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .cld-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--cld-idle);
      }
      .cld-dot.on {
        background: var(--cld-ok);
      }
      .cld-dot.bad {
        background: var(--cld-bad);
      }
      .cld-add {
        margin-bottom: 16px;
        border-color: color-mix(in srgb, var(--cld-brand) 30%, var(--cld-border));
        animation: cld-enter .2s ease both;
      }
      .cld-tabs {
        display: inline-flex;
        background: var(--cld-surface-2);
        border: 1px solid var(--cld-border);
        border-radius: 9px;
        padding: 2px;
        gap: 2px;
      }
      .cld-tab {
        border: 0;
        background: transparent;
        border-radius: 7px;
        padding: 5px 12px;
        font-size: 11px;
        font-weight: 650;
        color: var(--cld-muted);
      }
      .cld-tab.on {
        background: var(--cld-surface);
        color: var(--cld-text);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--cld-bg) 40%, transparent);
      }
      .cld-search {
        max-width: 300px;
      }
      .cld-pool-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(245px, 1fr));
        gap: 8px;
        margin-top: 11px;
      }
      .cld-pool-card > div {
        flex: 1;
        min-width: 0;
      }
      .cld-form-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 10px;
        margin-top: 11px;
      }
      .cld-form-actions {
        display: flex;
        gap: 8px;
        justify-content: flex-end;
        margin-top: 12px;
        align-items: center;
      }
      .cld-foot b {
        color: var(--cld-text);
        font-weight: 650;
      }
      .cld-new-group {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        margin-bottom: 11px;
        padding: 9px 10px;
        border-radius: 10px;
        border: 1px dashed color-mix(in srgb, var(--cld-brand) 40%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 5%, var(--cld-surface));
      }
      .cld-new-group .cld-input {
        flex: 0 1 290px;
      }
      .cld-group-tabs {
        display: flex;
        gap: 7px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }
      .cld-group-tab {
        appearance: none;
        text-align: left;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface);
        border-radius: 11px;
        padding: 8px 11px;
        min-width: 155px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        transition: border-color .14s ease, background .14s ease;
        position: relative;
      }
      .cld-group-tab:hover {
        border-color: color-mix(in srgb, var(--cld-brand) 45%, var(--cld-border));
      }
      .cld-group-tab.on {
        border-color: var(--cld-brand);
        background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 11%, transparent);
      }
      .cld-group-tab-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cld-group-tab-name {
        font-size: 12px;
        font-weight: 750;
        overflow-wrap: anywhere;
      }
      .cld-group-tab-meta {
        font-size: 10px;
        color: var(--cld-muted);
      }
      .cld-group-tab-mode {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 10px;
        font-weight: 650;
        color: var(--cld-muted);
        margin-top: 2px;
      }
      .cld-group-tab.on .cld-group-tab-mode {
        color: var(--cld-brand);
      }
      .cld-group-warn-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--cld-warn);
        flex: 0 0 auto;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--cld-warn) 16%, transparent);
      }
      .cld-group-ok-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--cld-ok);
        flex: 0 0 auto;
      }
      .cld-mode-dot {
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: currentColor;
        opacity: .8;
      }
      .cld-mode-dot.need {
        background: var(--cld-brand);
      }
      .cld-group-detail {
        border: 1px solid var(--cld-border);
        border-radius: 12px;
        padding: 12px 13px;
        background: color-mix(in srgb, var(--cld-surface) 72%, transparent);
        animation: cld-enter .18s ease both;
      }
      .cld-group-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 9px;
      }
      .cld-group-rename {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .cld-group-rename .cld-input {
        width: 260px;
        max-width: 100%;
      }
      .cld-group-members {
        display: flex;
        gap: 5px;
        flex-wrap: wrap;
        align-items: center;
        margin-bottom: 11px;
      }
      .cld-member-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border-radius: 999px;
        padding: 3px 8px;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface-2);
        font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
        font-size: 10px;
        color: var(--cld-text);
        white-space: nowrap;
      }
      .cld-member-chip.center {
        border-color: color-mix(in srgb, var(--cld-brand) 42%, var(--cld-border));
        color: var(--cld-brand);
        background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface));
        font-weight: 700;
      }
      .cld-member-chip.off {
        opacity: .55;
        text-decoration: line-through;
      }
      .cld-mode-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 9px;
      }
      .cld-mode-card {
        appearance: none;
        text-align: left;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface);
        border-radius: 12px;
        padding: 11px 12px;
        display: flex;
        flex-direction: column;
        gap: 3px;
        transition: border-color .14s ease, background .14s ease, transform .12s ease;
      }
      .cld-mode-card:hover {
        border-color: color-mix(in srgb, var(--cld-brand) 45%, var(--cld-border));
        transform: translateY(-1px);
      }
      .cld-mode-card.on {
        border-color: var(--cld-brand);
        background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 12%, transparent);
      }
      .cld-mode-top {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .cld-mode-glyph {
        color: var(--cld-muted);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
      }
      .cld-mode-card.on .cld-mode-glyph {
        color: var(--cld-brand);
      }
      .cld-mode-name {
        font-size: 12px;
        font-weight: 750;
      }
      .cld-mode-tagline {
        font-size: 10.5px;
        color: var(--cld-muted);
      }
      .cld-mode-radio {
        margin-left: auto;
        width: 12px;
        height: 12px;
        border-radius: 50%;
        border: 1.5px solid var(--cld-border-strong);
        flex: 0 0 auto;
        background: transparent;
      }
      .cld-mode-card.on .cld-mode-radio {
        border-color: var(--cld-brand);
        background: radial-gradient(circle at center, var(--cld-brand) 0 40%, transparent 44%);
      }
      .cld-mode-desc {
        margin: 11px 0 0;
        padding: 9px 11px;
        border-radius: 9px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.65;
      }
      .cld-collab-foot {
        display: grid;
        grid-template-columns: minmax(240px, .9fr) minmax(0, 1.25fr);
        gap: 16px;
        margin-top: 12px;
        border-top: 1px solid var(--cld-border);
        padding-top: 13px;
        align-items: start;
      }
      .cld-center-line {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cld-center-line select {
        max-width: 260px;
        min-width: 145px;
        flex: 1;
      }
      .cld-collab-warning {
        margin-top: 7px;
        padding: 6px 8px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--cld-warn) 10%, var(--cld-surface));
        border: 1px solid color-mix(in srgb, var(--cld-warn) 30%, var(--cld-border));
        color: var(--cld-warn);
        font-size: 11px;
      }
      .cld-policy-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
      }
      .cld-policy-item {
        border: 1px solid var(--cld-border);
        border-radius: 9px;
        padding: 7px 8px;
        background: var(--cld-surface);
        min-width: 0;
      }
      .cld-policy-label {
        font-size: 9px;
        font-weight: 750;
        letter-spacing: .06em;
        color: var(--cld-muted);
        margin-bottom: 3px;
      }
      .cld-policy-value {
        font-size: 11px;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .cld-context-policy {
        margin-top: 8px;
        display: flex;
        gap: 6px;
        align-items: flex-start;
        flex-wrap: wrap;
        color: var(--cld-muted);
        font-size: 11px;
      }
      .cld-level-tag {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 5px;
        border-radius: 5px;
        font-weight: 750;
        font-size: 10px;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface-2);
        white-space: nowrap;
      }
      .cld-level-tag.L0 {
        color: var(--cld-brand);
      }
      .cld-level-tag.L1 {
        color: var(--cld-ok);
      }
      .cld-level-tag.L2 {
        color: var(--cld-warn);
      }
      .cld-level-tag.L3 {
        color: var(--cld-bad);
      }
      .cld-context-grid {
        display: grid;
        grid-template-columns: minmax(0, 1.06fr) minmax(0, .94fr);
        gap: 18px;
        align-items: start;
      }
      .cld-levels {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .cld-level {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 9px;
        padding: 9px 10px;
        border: 1px solid var(--cld-border);
        border-radius: 10px;
        background: var(--cld-surface);
      }
      .cld-level-name {
        font-size: 12px;
        font-weight: 700;
        display: flex;
        gap: 6px;
        align-items: baseline;
        flex-wrap: wrap;
      }
      .cld-level-policy {
        font-size: 10px;
        font-weight: 650;
        color: var(--cld-muted);
      }
      .cld-level-contains {
        font-size: 11px;
        color: var(--cld-muted);
        margin-top: 2px;
      }
      .cld-level-budget {
        font-size: 10px;
        color: var(--cld-muted);
        margin-top: 3px;
        opacity: .9;
      }
      .cld-audit {
        border: 1px solid var(--cld-border);
        border-radius: 12px;
        background: var(--cld-surface);
        padding: 12px 13px;
      }
      .cld-audit.warning {
        border-color: color-mix(in srgb, var(--cld-warn) 40%, var(--cld-border));
      }
      .cld-audit.ok {
        border-color: color-mix(in srgb, var(--cld-ok) 35%, var(--cld-border));
      }
      .cld-audit-title {
        display: flex;
        gap: 7px;
        align-items: flex-start;
        font-size: 12px;
        font-weight: 750;
        line-height: 1.5;
      }
      .cld-audit-title .cld-alert-dot {
        flex: 0 0 auto;
        margin-top: 5px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--cld-warn);
      }
      .cld-audit.ok .cld-alert-dot {
        background: var(--cld-ok);
      }
      .cld-stack {
        display: flex;
        height: 10px;
        border-radius: 99px;
        overflow: hidden;
        background: var(--cld-surface-2);
        margin: 12px 0 7px;
      }
      .cld-stack > span {
        display: block;
        height: 100%;
        min-width: 0;
      }
      .cld-stack .L0 {
        background: var(--cld-brand);
      }
      .cld-stack .L1 {
        background: var(--cld-ok);
      }
      .cld-stack .L2 {
        background: var(--cld-warn);
      }
      .cld-stack .L3 {
        background: var(--cld-bad);
      }
      .cld-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 5px 10px;
        font-size: 10px;
        color: var(--cld-muted);
        margin-bottom: 9px;
      }
      .cld-legend i {
        display: inline-block;
        width: 6px;
        height: 6px;
        border-radius: 2px;
        margin-right: 4px;
        vertical-align: 0;
        background: currentColor;
      }
      .cld-legend .L0c {
        color: var(--cld-brand);
      }
      .cld-legend .L1c {
        color: var(--cld-ok);
      }
      .cld-legend .L2c {
        color: var(--cld-warn);
      }
      .cld-legend .L3c {
        color: var(--cld-bad);
      }
      .cld-audit-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px 10px;
        margin: 9px 0;
      }
      .cld-audit-stat {
        border-top: 1px solid var(--cld-border);
        padding-top: 6px;
      }
      .cld-audit-stat span {
        display: block;
        color: var(--cld-muted);
        font-size: 10px;
      }
      .cld-audit-stat b {
        display: block;
        font-size: 12px;
        font-weight: 700;
        margin-top: 1px;
        font-variant-numeric: tabular-nums;
      }
      .cld-audit details {
        margin-top: 8px;
        font-size: 11px;
        color: var(--cld-muted);
      }
      .cld-audit summary {
        cursor: pointer;
        font-weight: 650;
        color: var(--cld-text);
        outline: none;
      }
      .cld-audit ul {
        margin: 7px 0 0;
        padding-left: 17px;
        line-height: 1.7;
      }
      .cld-audit li::marker {
        color: var(--cld-muted);
      }
      .cld-loading {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        min-height: 360px;
        color: var(--cld-muted);
      }
      .cld-spinner {
        width: 18px;
        height: 18px;
        border: 2px solid var(--cld-border);
        border-top-color: var(--cld-brand);
        border-radius: 50%;
        animation: cld-spin .7s linear infinite;
      }
      .cld-bind {
        margin-bottom: 16px;
        border-color: color-mix(in srgb, var(--cld-warn) 38%, var(--cld-border));
        background: linear-gradient(135deg, color-mix(in srgb, var(--cld-warn) 8%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-bind.ok {
        border-color: color-mix(in srgb, var(--cld-ok) 36%, var(--cld-border));
        background: linear-gradient(135deg, color-mix(in srgb, var(--cld-ok) 7%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-bind-mark {
        width: 44px;
        height: 44px;
        flex: 0 0 44px;
        display: grid;
        place-items: center;
        border-radius: 13px;
        border: 1px solid color-mix(in srgb, var(--cld-warn) 42%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 13%, var(--cld-surface));
        color: var(--cld-warn);
        font-size: 20px;
        font-weight: 800;
      }
      .cld-bind.ok .cld-bind-mark {
        color: var(--cld-ok);
        border-color: color-mix(in srgb, var(--cld-ok) 42%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 13%, var(--cld-surface));
      }
      .cld-bind-copy {
        flex: 1 1 320px;
        min-width: 0;
      }
      .cld-bind-title {
        font-size: 15px;
        font-weight: 760;
        line-height: 1.4;
        display: flex;
        align-items: center;
        gap: 7px;
        flex-wrap: wrap;
      }
      .cld-bind-desc {
        margin-top: 5px;
        color: var(--cld-muted);
        font-size: 12px;
        line-height: 1.7;
      }
      .cld-bind-stat b {
        color: var(--cld-text);
        font-size: 14px;
        font-variant-numeric: tabular-nums;
      }
      .cld-bind-stat.warn b {
        color: var(--cld-warn);
      }
      .cld-bind-stat.ok b {
        color: var(--cld-ok);
      }
      .cld-bind-targets {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(188px, 1fr));
        gap: 8px;
        margin-top: 14px;
        padding-top: 13px;
        border-top: 1px solid var(--cld-border);
      }
      .cld-bind-target {
        min-width: 0;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface);
        border-radius: 10px;
        padding: 9px 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .cld-bind-target.bound {
        border-color: color-mix(in srgb, var(--cld-ok) 34%, var(--cld-border));
      }
      .cld-bind-target.unbound {
        border-style: dashed;
      }
      .cld-bind-target-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .cld-bind-target-title {
        font-size: 11px;
        font-weight: 650;
        color: var(--cld-text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cld-bind-target-meta {
        color: var(--cld-muted);
        font-size: 10px;
        line-height: 1.5;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      @keyframes cld-spin { to { transform: rotate(360deg); } }
      @media (max-width: 1040px) {
        .cld-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .cld-grid { grid-template-columns: 1fr; }
        .cld-mode-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .cld-collab-foot, .cld-context-grid { grid-template-columns: 1fr; }
      }
      @media (max-width: 640px) {
        .cld-shell { padding: 18px 12px 28px; }
        .cld-metrics { gap: 8px; }
        .cld-metric { padding: 12px; min-height: 100px; }
        .cld-metric-value { font-size: 24px; }
        .cld-person { flex-wrap: wrap; }
        .cld-row-actions { width: 100%; justify-content: flex-end; }
        .cld-edit { grid-template-columns: 1fr; }
        .cld-policy-grid { grid-template-columns: 1fr; }
        .cld-audit-grid { grid-template-columns: 1fr 1fr; }
      }
      @media (prefers-reduced-motion: reduce) {
        .cld-root *, .cld-root *::before, .cld-root *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; }
      }
      .cld-eyebrow {
        display: none;
        align-items: center;
        gap: 8px;
        font-size: 10px;
        letter-spacing: .18em;
        font-weight: 700;
        color: var(--cld-brand);
        text-transform: uppercase;
        margin-bottom: 8px;
      }
      .cld-viewtab-glyph {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        font-size: 14px;
        opacity: .9;
      }
      .cld-grid {
        display: grid;
        grid-template-columns: minmax(0, 1.72fr) minmax(285px, .9fr);
        gap: 12px;
        align-items: start;
        margin-bottom: 14px;
      }
      .cld-root[data-view="sessions"] .cld-grid {
        grid-template-columns: minmax(0, 1fr);
        display: block;
      }
      .cld-root[data-view="sessions"] .cld-grid > aside {
        display: none !important;
      }
      .cld-root[data-view="execution"] .cld-grid > aside {
        display: grid !important;
        grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
        gap: 12px;
        align-items: start;
      }
      .cld-root[data-view="sessions"] .cld-sessions-panel {
        border-color: color-mix(in srgb, var(--cld-border) 88%, var(--cld-brand) 12%);
        box-shadow: var(--cld-elev-1);
        border-radius: 14px;
        background: var(--cld-surface);
      }
      .cld-root[data-view="sessions"] .cld-sessions-panel .cld-panel-head {
        border-bottom: 0;
        padding-bottom: 14px;
      }
      .cld-root[data-view="sessions"] .cld-sessions-panel .cld-panel-body {
        padding-top: 4px;
      }
      .cld-sessions-panel .cld-avatar {
        display: none;
      }
      .cld-sessions-panel .cld-person-top > div:first-child > div:nth-child(2) > span:nth-child(2) {
        display: none;
      }
      .cld-metric::after {
        content: '';
        position: absolute;
        right: -22px;
        top: -28px;
        width: 92px;
        height: 92px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--cld-accent, var(--cld-brand)) 10%, transparent);
        display: none;
      }
      .cld-bind, .cld-bind.ok {
        border-radius: 11px;
        background: var(--cld-surface);
        border-color: var(--cld-border);
      }
      .cld-bind-mark, .cld-bind-desc, .cld-binding-note {
        display: none;
      }
      .cld-bind-overview {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        flex-wrap: wrap;
      }
      .cld-bind-counts {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-top: 0;
      }
      .cld-collab, .cld-context {
        margin-bottom: 16px;
        border-radius: 11px;
      }
      .cld-drawer-layer {
        position: fixed;
        inset: 0;
        z-index: 30;
        display: flex;
        justify-content: flex-end;
      }
      .cld-drawer .cld-add {
        border: 0;
        border-radius: 0;
        background: transparent;
        box-shadow: none;
      }
      .cld-drawer .cld-add .cld-panel-head {
        padding: 0 0 10px;
      }
      .cld-drawer .cld-add .cld-panel-body {
        padding: 0;
      }
      .cld-drawer .cld-pool-grid {
        grid-template-columns: 1fr;
      }
      .cld-drawer .cld-avatar {
        display: none;
      }
      .cld-drawer .cld-search {
        max-width: none;
        flex: 1 1 100%;
      }
      .cld-inline-group .cld-input {
        flex: 1;
        min-width: 0;
      }
      .cld-root[data-view="sessions"] .cld-shell {
        padding-top: 18px;
      }
      .cld-warning-details[open] .cld-warning-summary {
        border-bottom: 1px solid var(--cld-border);
        color: var(--cld-text);
      }
      .cld-warning-details .cld-alert-body {
        padding: 7px 10px 9px;
        font-size: 11.5px;
      }
      @media (max-width: 640px) { .cld-shell { padding: 16px 12px 24px; } .cld-title { font-size: 20px; } }
      .cld-root {
        --cld-bg: var(--dsw-alias-bg-base);
        --cld-surface: var(--dsw-alias-bg-layer-1);
        --cld-surface-2: var(--dsw-alias-bg-layer-2);
        --cld-border: var(--dsw-alias-border-l1);
        --cld-border-strong: var(--dsw-alias-border-l2);
        --cld-text: var(--dsw-alias-label-primary);
        --cld-muted: var(--dsw-alias-label-secondary);
        --cld-brand: var(--dsw-alias-brand-primary);
        --cld-ok: var(--dsw-alias-state-success-primary);
        --cld-warn: var(--dsw-alias-state-warn-primary);
        --cld-bad: var(--dsw-alias-state-error-primary);
        --cld-idle: var(--dsw-alias-state-idle-primary);
        height: 100%;
        min-height: 0;
        overflow: auto;
        box-sizing: border-box;
        color: var(--cld-text);
        background: radial-gradient(900px 320px at 98% -12%, color-mix(in srgb, var(--cld-brand) 7%, transparent), transparent 72%), linear-gradient(180deg, color-mix(in srgb, var(--cld-surface) 48%, var(--cld-bg)) 0, var(--cld-bg) 190px);
        font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
        font-size: 13.5px;
        line-height: 1.55;
        --cld-elev-1: 0 1px 2px rgba(15, 23, 42, .05), 0 1px 3px rgba(15, 23, 42, .04);
        --cld-elev-2: 0 8px 22px rgba(15, 23, 42, .09), 0 2px 5px rgba(15, 23, 42, .05);
        --cld-elev-brand: 0 2px 6px color-mix(in srgb, var(--cld-brand) 22%, transparent);
        --cld-ring: 0 0 0 3px color-mix(in srgb, var(--cld-brand) 22%, transparent);
        -webkit-font-smoothing: antialiased;
        text-rendering: optimizeLegibility;
        scrollbar-width: thin;
        scrollbar-color: color-mix(in srgb, var(--cld-muted) 32%, transparent) transparent;
      }
      .cld-root ::selection {
        background: color-mix(in srgb, var(--cld-brand) 22%, transparent);
      }
      .cld-root button, .cld-root summary, .cld-root select, .cld-root input[type="search"] {
        touch-action: manipulation;
      }
      .cld-root button {
        cursor: pointer;
        min-height: 24px;
      }
      .cld-root :where(button, input, select, textarea, summary, [tabindex]):focus-visible {
        outline: 2px solid var(--cld-brand);
        outline-offset: 2px;
        box-shadow: var(--cld-ring);
      }
      .cld-root button:disabled {
        opacity: .46;
        cursor: not-allowed;
      }
      .cld-shell {
        max-width: 1280px;
        margin: 0 auto;
        padding: 24px clamp(18px, 2.8vw, 36px) 42px;
      }
      .cld-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        margin-bottom: 6px;
        padding-bottom: 14px;
      }
      .cld-title {
        margin: 0;
        font-size: 23px;
        line-height: 1.22;
        letter-spacing: -.03em;
        font-weight: 740;
      }
      .cld-root[data-view="sessions"] .cld-title {
        font-size: 27px;
      }
      .cld-subtitle {
        margin: 8px 0 0;
        color: var(--cld-muted);
        max-width: 640px;
        font-size: 12.5px;
        margin-top: 5px;
        line-height: 1.6;
      }
      .cld-actions {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        padding-top: 0;
      }
      .cld-live {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 0 11px;
        color: var(--cld-muted);
        font-size: 11.5px;
        white-space: nowrap;
        min-height: 32px;
        border: 1px solid color-mix(in srgb, var(--cld-ok) 22%, var(--cld-border));
        border-radius: 999px;
        background: color-mix(in srgb, var(--cld-ok) 5%, var(--cld-surface));
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      .cld-live-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--cld-ok);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--cld-ok) 14%, transparent);
      }
      .cld-btn {
        border: 1px solid var(--cld-border-strong);
        background: var(--cld-surface);
        border-radius: 10px;
        padding: 0 14px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        font-weight: 650;
        white-space: nowrap;
        transition: background .16s ease, border-color .16s ease, box-shadow .16s ease, color .16s ease, transform .12s ease;
        font-size: 12.5px;
        box-shadow: 0 1px 2px rgba(15, 23, 42, .04);
        min-height: 36px;
        border-color: var(--cld-border-strong);
        letter-spacing: .005em;
      }
      .cld-btn:hover {
        border-color: color-mix(in srgb, var(--cld-brand) 42%, var(--cld-border-strong));
        background: color-mix(in srgb, var(--cld-brand) 5%, var(--cld-surface));
        transform: translateY(-1px);
      }
      .cld-btn:active {
        transform: translateY(0);
        box-shadow: inset 0 1px 2px rgba(15, 23, 42, .09);
      }
      .cld-btn.primary {
        background: var(--cld-brand);
        border-color: var(--cld-brand);
        color: var(--dsw-alias-bg-base);
        box-shadow: var(--cld-elev-brand), inset 0 1px 0 rgba(255, 255, 255, .14);
      }
      .cld-btn.primary:hover {
        background: color-mix(in srgb, var(--cld-brand) 87%, var(--cld-text));
        border-color: var(--cld-brand);
        box-shadow: 0 5px 12px color-mix(in srgb, var(--cld-brand) 24%, transparent), inset 0 1px 0 rgba(255, 255, 255, .14);
      }
      .cld-btn.ghost {
        background: transparent;
        border-color: transparent;
        color: var(--cld-muted);
        box-shadow: none;
      }
      .cld-btn.ghost:hover {
        color: var(--cld-text);
        background: var(--cld-surface-2);
        border-color: var(--cld-border);
      }
      .cld-btn.danger {
        color: var(--cld-bad);
        border-color: color-mix(in srgb, var(--cld-bad) 34%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 5%, var(--cld-surface));
        box-shadow: none;
      }
      .cld-btn.danger:hover {
        background: color-mix(in srgb, var(--cld-bad) 10%, var(--cld-surface));
        border-color: color-mix(in srgb, var(--cld-bad) 50%, var(--cld-border));
      }
      .cld-btn.sm {
        padding: 0 11px;
        border-radius: 9px;
        font-size: 12px;
        min-height: 32px;
      }
      .cld-btn.icon {
        width: 36px;
        height: 36px;
        padding: 0;
        border-radius: 8px;
        min-height: 36px;
      }
      .cld-actions .cld-btn {
        min-height: 44px;
        padding: 0 16px;
        border-radius: 11px;
      }
      .cld-actions .cld-btn.primary {
        padding-inline: 18px;
      }
      .cld-alert {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        border: 1px solid color-mix(in srgb, var(--cld-bad) 40%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 8%, var(--cld-surface));
        border-radius: 12px;
        padding: 11px 14px;
        margin-bottom: 14px;
        box-shadow: var(--cld-elev-1);
      }
      .cld-warning-details {
        display: block;
        padding: 11px 14px;
        border-color: color-mix(in srgb, var(--cld-warn) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-surface) 88%, var(--cld-warn) 3%);
        border-radius: 11px;
        box-shadow: none;
      }
      .cld-warning-summary {
        cursor: pointer;
        padding: 9px 13px;
        font-size: 12px;
        color: var(--cld-muted);
        user-select: none;
        font-weight: 600;
        border-radius: 11px;
      }
      .cld-toast {
        position: fixed;
        top: 14px;
        z-index: 20;
        float: none;
        border: 1px solid color-mix(in srgb, var(--cld-ok) 45%, var(--cld-border));
        background: var(--cld-surface);
        box-shadow: var(--cld-elev-2);
        border-radius: 11px;
        padding: 10px 14px;
        margin-bottom: 8px;
        font-weight: 600;
        right: 18px;
      }
      .cld-viewnav {
        position: sticky;
        top: 0;
        z-index: 6;
        display: flex;
        gap: 4px;
        padding: 0;
        margin-bottom: 18px;
        border: 0;
        border-radius: 0;
        background: var(--cld-bg);
        backdrop-filter: none;
        overflow-x: auto;
        border-bottom: 1px solid var(--cld-border);
        border-bottom-color: var(--cld-border);
        scrollbar-width: none;
      }
      .cld-viewnav::-webkit-scrollbar {
        display: none;
      }
      .cld-viewtab {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        border: 0;
        background: transparent;
        border-radius: 9px 9px 0 0;
        padding: 0 14px;
        font-size: 13px;
        font-weight: 620;
        color: var(--cld-muted);
        white-space: nowrap;
        border-bottom: 2px solid transparent;
        min-height: 42px;
        border-bottom-width: 2px;
        transition: color .15s ease, background .15s ease, border-color .15s ease;
      }
      .cld-viewtab:hover {
        color: var(--cld-text);
        background: color-mix(in srgb, var(--cld-brand) 4%, transparent);
      }
      .cld-viewtab.on {
        color: var(--cld-text);
        background: linear-gradient(180deg, transparent, color-mix(in srgb, var(--cld-brand) 4%, transparent));
        border-color: var(--cld-brand);
        font-weight: 710;
        border-bottom-color: var(--cld-brand);
      }
      .cld-viewtab-count {
        display: inline-flex;
        min-width: 0;
        padding: 1px 7px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--cld-surface-2) 82%, transparent);
        color: var(--cld-muted);
        font-size: 11px;
        justify-content: center;
        font-weight: 650;
        margin-left: 1px;
        font-variant-numeric: tabular-nums;
      }
      .cld-viewtab.on .cld-viewtab-count {
        color: var(--cld-brand);
        background: color-mix(in srgb, var(--cld-brand) 10%, transparent);
      }
      .cld-panel {
        border: 1px solid var(--cld-border);
        border-radius: 14px;
        background: var(--cld-surface);
        overflow: hidden;
        animation: cld-enter .22s ease both;
        box-shadow: var(--cld-elev-1);
        border-color: var(--cld-border);
      }
      .cld-panel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 15px 17px 12px;
        border-bottom: 1px solid var(--cld-border);
        flex-wrap: wrap;
      }
      .cld-panel-body {
        padding: 14px 17px 17px;
      }
      .cld-panel-title {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 14px;
        font-weight: 690;
        letter-spacing: -.005em;
      }
      .cld-count {
        display: inline-flex;
        min-width: 22px;
        height: 21px;
        padding: 1px 7px;
        align-items: center;
        justify-content: center;
        border-radius: 999px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 11px;
        font-weight: 680;
        font-variant-numeric: tabular-nums;
      }
      .cld-input {
        width: 100%;
        border: 1px solid var(--cld-border-strong);
        background: var(--cld-surface);
        border-radius: 9px;
        padding: 7px 10px;
        outline: none;
        font-size: 12.5px;
        min-height: 36px;
        border-color: var(--cld-border);
        box-shadow: 0 1px 2px rgba(15, 23, 42, .03);
        transition: border-color .15s ease, box-shadow .15s ease, background .15s ease;
      }
      .cld-input:hover {
        border-color: var(--cld-border-strong);
      }
      .cld-input:focus {
        border-color: var(--cld-brand);
        box-shadow: var(--cld-ring);
        background: var(--cld-surface);
      }
      select.cld-input {
        height: 38px;
        padding-right: 30px;
      }
      textarea.cld-input {
        min-height: 86px;
        resize: vertical;
        padding: 9px 10px;
        line-height: 1.55;
      }
      .cld-label, .cld-section-label {
        font-size: 11px;
        font-weight: 650;
        letter-spacing: .01em;
      }
      .cld-sessions-panel {
        border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border));
        box-shadow: 0 10px 30px rgba(15, 23, 42, .055), 0 1px 2px rgba(15, 23, 42, .04);
        border-radius: 16px;
        background: color-mix(in srgb, var(--cld-surface) 76%, var(--cld-bg));
      }
      .cld-sessions-panel .cld-panel-head {
        padding: 18px 18px 0;
      }
      .cld-sessions-panel .cld-panel-body {
        padding: 12px 18px 20px;
      }
      .cld-sessions-panel .cld-panel-title {
        font-size: 16px;
        font-weight: 720;
        letter-spacing: -.015em;
      }
      .cld-sessions-panel .cld-panel-title .cld-count {
        margin-left: 6px;
        min-width: 24px;
        color: var(--dsw-alias-bg-base);
        background: var(--cld-brand);
        font-size: 11.5px;
      }
      .cld-chip {
        border: 1px solid transparent;
        background: transparent;
        color: var(--cld-muted);
        border-radius: 10px;
        padding: 0 13px;
        font-size: 12px;
        font-weight: 620;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 34px;
        border-color: transparent;
        transition: background .15s ease, color .15s ease, border-color .15s ease, box-shadow .15s ease;
      }
      .cld-chip:hover {
        background: var(--cld-surface-2);
        color: var(--cld-text);
        border-color: var(--cld-border);
      }
      .cld-chip.on {
        background: var(--cld-brand);
        border-color: var(--cld-brand);
        color: var(--dsw-alias-bg-base);
        box-shadow: 0 1px 3px color-mix(in srgb, var(--cld-brand) 22%, transparent);
      }
      .cld-chip:focus-visible {
        outline-offset: 2px;
      }
      .cld-session-filters {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        align-items: flex-end;
        width: 100%;
        margin-top: 0;
        padding-top: 0;
        border-top: 0;
      }
      .cld-session-filter {
        display: flex;
        flex-direction: column;
        gap: 5px;
        font-size: 11.5px;
        color: var(--cld-muted);
        min-width: 132px;
        font-weight: 620;
      }
      .cld-session-filter .cld-input {
        height: 38px;
        padding: 0 11px;
        font-size: 12.5px;
        border-color: var(--cld-border);
        border-radius: 10px;
        background: var(--cld-surface);
      }
      .cld-session-filter .cld-input:hover {
        border-color: var(--cld-border-strong);
      }
      .cld-session-filter-summary {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
        font-size: 11.5px;
        color: var(--cld-muted);
        font-variant-numeric: tabular-nums;
      }
      .cld-session-filter-summary .cld-btn.sm {
        background: transparent;
        box-shadow: none;
        border-color: transparent;
      }
      .cld-session-filter-summary .cld-btn.sm:not(:disabled):hover {
        background: var(--cld-surface-2);
        border-color: var(--cld-border);
      }
      .cld-sessions-panel .cld-list {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 6px;
        align-items: start;
        margin-top: 2px;
      }
      .cld-session-group-head {
        display: flex;
        align-items: center;
        gap: 6px 14px;
        flex-wrap: wrap;
        margin: 16px 0 10px;
        padding: 8px 10px;
        border-bottom: 1px solid var(--cld-border);
        background: color-mix(in srgb, var(--cld-surface-2) 50%, var(--cld-surface));
        border-radius: 11px;
        border: 1px solid var(--cld-border);
      }
      .cld-collapse-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 0;
        background: transparent;
        color: var(--cld-text);
        font: inherit;
        font-size: 13px;
        font-weight: 680;
        cursor: pointer;
        padding: 0 7px;
        min-height: 32px;
        border-radius: 8px;
        letter-spacing: -.005em;
        transition: color .15s ease, background .15s ease;
      }
      .cld-collapse-toggle:hover {
        color: var(--cld-text);
        background: color-mix(in srgb, var(--cld-brand) 6%, transparent);
      }
      .cld-sessions-panel .cld-session-group-head .cld-count {
        color: var(--cld-muted);
        background: transparent;
        padding: 0;
        min-width: 0;
        font-size: 11px;
        font-weight: 600;
      }
      .cld-session-group-meta {
        font-size: 11px;
        color: var(--cld-muted);
        font-variant-numeric: tabular-nums;
      }
      .cld-session-group.is-collapsed .cld-session-group-head {
        margin-bottom: 10px;
        border-bottom-color: var(--cld-border);
        border-radius: 11px;
      }
      .cld-sessions-panel .cld-person {
        height: auto;
        background: var(--cld-surface);
        border-radius: 14px;
        padding: 16px 16px 12px;
        gap: 0;
        position: relative;
        border-color: color-mix(in srgb, var(--cld-border) 84%, var(--cld-text) 2%);
        box-shadow: var(--cld-elev-1);
        transition: border-color .16s ease, box-shadow .16s ease, transform .16s ease, background .16s ease;
      }
      .cld-sessions-panel .cld-person:hover {
        border-color: color-mix(in srgb, var(--cld-brand) 30%, var(--cld-border));
        background: var(--cld-surface);
        transform: translateY(-2px);
        box-shadow: var(--cld-elev-2);
      }
      .cld-sessions-panel .cld-person.off {
        opacity: .64;
      }
      .cld-sessions-panel .cld-person-main {
        flex: 1 1 100%;
        min-width: 0;
      }
      .cld-sessions-panel .cld-person-top {
        display: block;
      }
      .cld-sessions-panel .cld-person-title {
        font-size: 14px;
        font-weight: 690;
        line-height: 1.5;
        margin-bottom: 1px;
        color: var(--cld-text);
        letter-spacing: -.005em;
      }
      .cld-sessions-panel .cld-person-top > div:first-child > div:nth-child(2) {
        margin-top: 3px !important;
        gap: 6px !important;
      }
      .cld-project-membership {
        display: inline-flex !important;
        align-items: center;
        min-height: 22px;
        padding: 2px 8px !important;
        border: 1px solid var(--cld-border);
        border-radius: 999px;
        background: var(--cld-surface-2);
        color: var(--cld-muted) !important;
        font-size: 11px !important;
        font-weight: 600;
        line-height: 1.3;
        white-space: nowrap;
      }
      .cld-sessions-panel .cld-code {
        color: var(--cld-muted);
        font-size: 11.5px;
        font-weight: 600;
      }
      .cld-sessions-panel .cld-badges {
        gap: 5px;
        margin-top: 9px;
      }
      .cld-sessions-panel .cld-badge {
        padding: 3px 8px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 650;
        background: color-mix(in srgb, var(--cld-surface-2) 80%, transparent);
        min-height: 22px;
        gap: 4px;
        border-color: var(--cld-border);
        color: var(--cld-muted);
        line-height: 1.25;
      }
      .cld-sessions-panel .cld-badge.source {
        color: var(--cld-muted);
        border-color: var(--cld-border);
        background: var(--cld-surface-2);
      }
      .cld-sessions-panel .cld-badge.ok {
        color: color-mix(in srgb, var(--cld-ok) 86%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-ok) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 7%, var(--cld-surface));
      }
      .cld-sessions-panel .cld-badge.warn {
        color: color-mix(in srgb, var(--cld-warn) 86%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-warn) 25%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 7%, var(--cld-surface));
      }
      .cld-sessions-panel .cld-badge.bad {
        color: var(--cld-bad);
        border-color: color-mix(in srgb, var(--cld-bad) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 6%, var(--cld-surface));
      }
      .cld-sessions-panel .cld-badge.active {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 7%, var(--cld-surface));
      }
      .cld-self-reg {
        margin-top: 11px;
        padding: 10px 12px 9px;
        border: 1px solid color-mix(in srgb, var(--cld-ok) 18%, var(--cld-border));
        border-radius: 10px;
        background: color-mix(in srgb, var(--cld-ok) 3%, var(--cld-surface));
        font-size: 12px;
        line-height: 1.65;
        border-left: 3px solid color-mix(in srgb, var(--cld-ok) 58%, var(--cld-border));
      }
      .cld-self-reg-title {
        color: var(--cld-text);
        font-weight: 700;
        margin-bottom: 4px;
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        letter-spacing: .005em;
      }
      .cld-self-reg-title::before {
        content: '';
        flex: 0 0 auto;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--cld-ok);
      }
      .cld-self-reg-duty {
        color: var(--cld-text);
        overflow-wrap: anywhere;
      }
      .cld-self-reg-functions {
        margin-top: 7px;
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        align-items: center;
      }
      .cld-self-reg-functions .cld-badge {
        min-height: 24px;
        padding: 3px 8px;
        border-radius: 7px;
        border-color: var(--cld-border);
        background: var(--cld-surface);
        color: var(--cld-text);
        font-size: 11px;
        font-weight: 600;
        white-space: normal;
      }
      .cld-self-reg-meta {
        color: var(--cld-muted);
        font-size: 10.5px;
        margin-top: 7px;
        padding-top: 6px;
        border-top: 1px dashed color-mix(in srgb, var(--cld-border) 80%, transparent);
        line-height: 1.5;
      }
      .cld-self-reg-missing {
        margin-top: 10px;
        padding: 7px 10px;
        border: 1px dashed var(--cld-border-strong);
        border-radius: 9px;
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.55;
      }
      .cld-sessions-panel .cld-row-actions {
        width: 100%;
        justify-content: flex-start;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 11px;
        padding-top: 10px;
        border-top: 1px solid color-mix(in srgb, var(--cld-border) 78%, transparent);
      }
      .cld-sessions-panel .cld-row-actions .cld-btn.sm {
        padding: 0 9px;
        font-size: 11.5px;
        border-color: transparent;
        color: var(--cld-muted);
        min-height: 32px;
        border-radius: 8px;
        font-weight: 620;
      }
      .cld-sessions-panel .cld-row-actions .cld-btn.sm:hover {
        color: var(--cld-text);
        background: var(--cld-surface-2);
        border-color: transparent;
      }
      .cld-sessions-panel .cld-row-actions .cld-btn.danger {
        color: var(--cld-bad);
      }
      .cld-sessions-panel .cld-switch {
        margin-left: auto;
        width: 38px;
        height: 24px;
        min-height: 24px;
        padding: 3px;
        border-color: var(--cld-border-strong);
        background: var(--cld-surface-2);
      }
      .cld-switch > span {
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--cld-muted);
        transform: translateX(0);
        transition: transform .15s ease, background .15s ease;
        box-shadow: 0 1px 2px rgba(15, 23, 42, .16);
      }
      .cld-switch[aria-checked="true"] {
        background: var(--cld-brand);
        border-color: var(--cld-brand);
        justify-content: flex-end;
      }
      .cld-switch[aria-checked="true"] > span {
        background: var(--cld-surface);
      }
      .cld-sessions-panel .cld-person-stats {
        gap: 5px 13px;
        margin-top: 9px;
        font-size: 11.5px;
        line-height: 1.55;
      }
      .cld-sessions-panel .cld-note {
        margin-top: 8px;
        background: color-mix(in srgb, var(--cld-surface-2) 55%, transparent);
        border-left-color: var(--cld-border);
        padding: 7px 10px;
        border-radius: 8px;
        border-left: 2px solid var(--cld-border-strong);
        font-size: 11.5px;
        line-height: 1.55;
      }
      .cld-sessions-panel .cld-edit {
        margin-top: 12px;
        padding-top: 12px;
        gap: 10px;
      }
      .cld-metrics {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(138px, 1fr));
        gap: 10px;
        margin-bottom: 14px;
      }
      .cld-metric {
        position: relative;
        overflow: hidden;
        border: 1px solid var(--cld-border);
        border-radius: 12px;
        background: var(--cld-surface);
        padding: 13px 14px;
        min-height: 96px;
        box-shadow: var(--cld-elev-1);
      }
      .cld-metric-value {
        font-size: 23px;
        line-height: 1.1;
        font-weight: 750;
        letter-spacing: -.025em;
        margin: 4px 0 2px;
        font-variant-numeric: tabular-nums;
      }
      .cld-bind, .cld-bind.ok, .cld-collab, .cld-context {
        border-radius: 14px;
        box-shadow: var(--cld-elev-1);
      }
      .cld-bind-stat {
        display: inline-flex;
        align-items: baseline;
        gap: 6px;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface);
        border-radius: 8px;
        padding: 5px 9px;
        color: var(--cld-muted);
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .cld-mode-card, .cld-group-tab, .cld-group-detail, .cld-level, .cld-audit {
        border-radius: 11px;
        box-shadow: none;
      }
      .cld-mode-card, .cld-group-tab {
        transition: border-color .15s ease, background .15s ease, box-shadow .15s ease;
      }
      .cld-table th {
        text-align: left;
        color: var(--cld-muted);
        font-size: 11px;
        letter-spacing: 0;
        font-weight: 650;
        padding: 0 10px 9px;
        white-space: nowrap;
        padding-bottom: 10px;
      }
      .cld-table td {
        padding: 9px 10px;
        border-top: 1px solid var(--cld-border);
        vertical-align: middle;
        white-space: nowrap;
        padding-top: 10px;
        padding-bottom: 10px;
        font-size: 12px;
      }
      .cld-foot {
        color: var(--cld-muted);
        font-size: 11px;
        display: flex;
        flex-wrap: wrap;
        gap: 5px 16px;
        padding: 2px 2px 0;
        margin-top: 6px;
        padding-top: 12px;
        border-top: 1px solid var(--cld-border);
        line-height: 1.6;
      }
      .cld-drawer {
        position: relative;
        width: min(480px, 100vw);
        height: 100%;
        overflow: auto;
        background: linear-gradient(180deg, var(--cld-surface) 0, var(--cld-bg) 210px);
        border-left: 1px solid var(--cld-border);
        box-shadow: -14px 0 36px rgba(15, 23, 42, .14);
        padding: 20px 20px 28px;
      }
      .cld-drawer-backdrop {
        position: absolute;
        inset: 0;
        background: color-mix(in srgb, var(--cld-bg) 42%, rgba(15, 23, 42, .34));
        backdrop-filter: none;
      }
      .cld-drawer .cld-pool-card {
        padding: 12px 13px;
        gap: 8px;
        border-radius: 11px;
      }
      .cld-pool-card {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        border: 1px solid var(--cld-border);
        background: var(--cld-surface);
        border-radius: 11px;
        padding: 9px 10px;
        box-shadow: var(--cld-elev-1);
      }
      .cld-group-empty-hint {
        margin-bottom: 11px;
        padding: 8px 10px;
        border-radius: 9px;
        border: 1px dashed var(--cld-border-strong);
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.6;
      }
      /* Homepage redesign: group dispatch/return pulse is the primary surface; filters and governance views are disclosed on demand. */
      .cld-top-home {
        align-items: flex-end;
        margin-bottom: 12px;
        padding-bottom: 14px;
        border-bottom: 1px solid color-mix(in srgb, var(--cld-border) 72%, transparent);
      }
      .cld-brand-block {
        min-width: 0;
      }
      .cld-top-home .cld-subtitle {
        max-width: 780px;
        color: var(--cld-muted);
        font-size: 12.5px;
        line-height: 1.6;
      }
      .cld-nav-rail {
        position: sticky;
        top: 0;
        z-index: 6;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px 14px;
        flex-wrap: wrap;
        margin-bottom: 16px;
        padding-top: 2px;
        border-bottom: 1px solid var(--cld-border);
        background: var(--cld-bg);
      }
      .cld-viewnav-primary {
        position: static;
        z-index: auto;
        flex: 1 1 auto;
        margin-bottom: 0;
        border-bottom: 0;
        background: transparent;
        min-width: 0;
      }
      .cld-viewnav-primary .cld-viewtab {
        gap: 7px;
        padding-inline: 15px;
        font-size: 13.5px;
      }
      .cld-viewnav-primary .cld-viewtab-glyph {
        color: currentColor;
        opacity: .72;
      }
      .cld-tools-toggle {
        flex: 0 1 auto;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-height: 38px;
        padding: 5px 4px 5px 10px;
        border: 0;
        border-radius: 9px;
        background: transparent;
        color: var(--cld-muted);
        font-size: 12px;
        font-weight: 620;
        white-space: nowrap;
        transition: color .15s ease, background .15s ease;
      }
      .cld-tools-toggle:hover {
        color: var(--cld-text);
        background: var(--cld-surface-2);
      }
      .cld-tools-toggle.open,
      .cld-tools-toggle.has-active {
        color: var(--cld-brand);
      }
      .cld-tools-title {
        font-weight: 690;
        letter-spacing: .005em;
      }
      .cld-tools-summary {
        color: var(--cld-muted);
        font-size: 11px;
        font-weight: 560;
        font-variant-numeric: tabular-nums;
      }
      .cld-tools-caret {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border-radius: 7px;
        background: color-mix(in srgb, var(--cld-surface-2) 68%, transparent);
        color: var(--cld-muted);
        font-size: 10px;
      }
      .cld-governance-tray {
        margin: -6px 0 18px;
        padding: 12px 14px 11px;
        border: 1px solid var(--cld-border);
        border-radius: 12px;
        background: color-mix(in srgb, var(--cld-surface) 78%, var(--cld-surface-2));
        box-shadow: var(--cld-elev-1);
      }
      .cld-governance-tray[hidden],
      .cld-session-drawer[hidden] {
        display: none !important;
      }
      .cld-tools-tray {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 10px;
      }
      .cld-tooltab {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-height: 38px;
        padding: 0 12px;
        border: 1px solid var(--cld-border);
        border-radius: 10px;
        background: var(--cld-surface);
        color: var(--cld-muted);
        font-size: 12px;
        font-weight: 640;
        white-space: nowrap;
        box-shadow: 0 1px 2px rgba(15, 23, 42, .035);
        transition: color .15s ease, background .15s ease, border-color .15s ease, box-shadow .15s ease;
      }
      .cld-tooltab:hover {
        color: var(--cld-text);
        border-color: var(--cld-border-strong);
        background: var(--cld-surface);
      }
      .cld-tooltab.on {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 34%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 7%, var(--cld-surface));
        box-shadow: var(--cld-elev-1);
      }
      .cld-governance-tray .cld-warning-details {
        margin: 0 0 8px;
        padding: 0;
        border-color: color-mix(in srgb, var(--cld-warn) 24%, var(--cld-border));
        border-radius: 9px;
        background: color-mix(in srgb, var(--cld-warn) 4%, var(--cld-surface));
      }
      .cld-governance-tray .cld-warning-summary {
        padding: 7px 10px;
        border-radius: 9px;
        font-size: 11.5px;
      }
      .cld-governance-ok {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 8px;
        color: var(--cld-muted);
        font-size: 11.5px;
      }
      .cld-governance-note {
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.6;
      }
      .cld-pulse-board {
        margin-bottom: 16px;
        padding: 2px 0 2px;
        animation: cld-enter .22s ease both;
      }
      .cld-pulse-board-head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: 8px 16px;
        flex-wrap: wrap;
        margin-bottom: 12px;
        padding: 0 2px;
      }
      .cld-pulse-eyebrow {
        margin-bottom: 5px;
        color: var(--cld-brand);
        font-size: 10px;
        font-weight: 760;
        letter-spacing: .13em;
        text-transform: uppercase;
      }
      .cld-pulse-heading {
        margin: 0;
        color: var(--cld-text);
        font-size: 18px;
        line-height: 1.3;
        font-weight: 750;
        letter-spacing: -.02em;
      }
      .cld-pulse-sub {
        margin: 5px 0 0;
        color: var(--cld-muted);
        font-size: 12px;
        line-height: 1.55;
      }
      .cld-pulse-scope {
        flex: 0 1 auto;
        padding: 5px 9px;
        border: 1px solid var(--cld-border);
        border-radius: 999px;
        background: color-mix(in srgb, var(--cld-surface) 76%, var(--cld-bg));
        color: var(--cld-muted);
        font-size: 10.5px;
        line-height: 1.45;
        white-space: nowrap;
      }
      .cld-pulse-grid {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 10px;
        align-items: stretch;
      }
      .cld-pulse-card {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 0;
        width: 100%;
        min-width: 0;
        min-height: 0;
        padding: 10px 12px 11px;
        text-align: left;
        font: inherit;
        color: var(--cld-text);
        background: var(--cld-surface);
        border: 1px solid var(--cld-border);
        border-top: 3px solid var(--cld-border-strong);
        border-radius: 14px;
        box-shadow: var(--cld-elev-1);
        transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease, background .16s ease;
      }
      .cld-pulse-card:hover {
        transform: translateY(-2px);
        border-color: color-mix(in srgb, var(--cld-brand) 34%, var(--cld-border));
        box-shadow: var(--cld-elev-2);
      }
      .cld-pulse-card.tone-ok {
        border-top-color: color-mix(in srgb, var(--cld-ok) 68%, var(--cld-border));
        background: linear-gradient(180deg, color-mix(in srgb, var(--cld-ok) 3%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-pulse-card.tone-warn {
        border-top-color: color-mix(in srgb, var(--cld-warn) 68%, var(--cld-border));
        background: linear-gradient(180deg, color-mix(in srgb, var(--cld-warn) 3%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-pulse-card.tone-bad {
        border-top-color: color-mix(in srgb, var(--cld-bad) 72%, var(--cld-border));
        background: linear-gradient(180deg, color-mix(in srgb, var(--cld-bad) 3%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-pulse-card.tone-active {
        border-top-color: var(--cld-brand);
        background: linear-gradient(180deg, color-mix(in srgb, var(--cld-brand) 4%, var(--cld-surface)), var(--cld-surface) 58%);
      }
      .cld-pulse-card.tone-neutral,
      .cld-pulse-card.tone-idle {
        border-top-color: color-mix(in srgb, var(--cld-border-strong) 82%, var(--cld-muted));
      }
      .cld-pulse-card.is-focus {
        border-color: var(--cld-brand);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 16%, transparent), var(--cld-elev-2);
        background: color-mix(in srgb, var(--cld-surface) 94%, var(--cld-brand) 6%);
      }
      .cld-pulse-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        min-width: 0;
      }
      .cld-pulse-project {
        color: var(--cld-brand);
        font-size: 10px;
        line-height: 20px;
        font-weight: 770;
        letter-spacing: .08em;
        font-variant-numeric: tabular-nums;
      }
      .cld-pulse-status {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 7px;
        border: 1px solid var(--cld-border);
        border-radius: 999px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 10px;
        line-height: 1.45;
        font-weight: 700;
        white-space: nowrap;
      }
      .cld-pulse-status-dot {
        flex: 0 0 auto;
        width: 5px;
        height: 5px;
        border-radius: 50%;
        background: currentColor;
      }
      .cld-pulse-status.ok {
        color: color-mix(in srgb, var(--cld-ok) 84%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-ok) 25%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 8%, var(--cld-surface));
      }
      .cld-pulse-status.warn {
        color: color-mix(in srgb, var(--cld-warn) 86%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-warn) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 9%, var(--cld-surface));
      }
      .cld-pulse-status.bad {
        color: color-mix(in srgb, var(--cld-bad) 86%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-bad) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 8%, var(--cld-surface));
      }
      .cld-pulse-status.active {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface));
      }
      .cld-pulse-status.neutral {
        color: var(--cld-text);
      }
      .cld-pulse-status.idle {
        color: var(--cld-muted);
      }
      .cld-pulse-name {
        display: block;
        margin-top: 1px;
        color: var(--cld-text);
        font-size: 13.5px;
        line-height: 1.4;
        font-weight: 730;
        letter-spacing: -.012em;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cld-pulse-meta {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 6px;
        color: var(--cld-muted);
        font-size: 10.5px;
        line-height: 1.5;
      }
      .cld-pulse-mode {
        padding: 1px 6px;
        border: 1px solid color-mix(in srgb, var(--cld-border) 82%, transparent);
        border-radius: 999px;
        background: color-mix(in srgb, var(--cld-surface-2) 60%, var(--cld-surface));
        color: color-mix(in srgb, var(--cld-muted) 76%, var(--cld-text));
        font-weight: 650;
      }
      .cld-pulse-center {
        font-weight: 600;
        white-space: nowrap;
      }
      .cld-pulse-center.muted {
        font-weight: 500;
      }
      .cld-pulse-activity {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-height: 0;
        margin-top: 8px;
        padding: 0;
        border: 0;
        border-radius: 0;
        background: transparent;
      }
      .cld-pulse-activity.is-empty {
        justify-content: center;
        background: transparent;
        min-height: 38px;
      }
      .cld-pulse-route {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: nowrap;
        min-width: 0;
        color: var(--cld-text);
        font-size: 11.5px;
        line-height: 1.5;
        font-weight: 690;
        font-variant-numeric: tabular-nums;
      }
      .cld-pulse-route.empty {
        color: var(--cld-muted);
        font-size: 11.5px;
        font-weight: 620;
      }
      .cld-pulse-code {
        letter-spacing: -.01em;
        white-space: nowrap;
      }
      .cld-pulse-arrow {
        color: var(--cld-muted);
        font-weight: 600;
      }
      .cld-pulse-origin {
        margin-left: auto;
        padding: 1px 6px;
        border: 1px solid var(--cld-border);
        border-radius: 999px;
        font-size: 9.5px;
        line-height: 1.55;
        font-weight: 700;
        white-space: nowrap;
      }
      .cld-pulse-origin.host {
        color: color-mix(in srgb, var(--cld-ok) 82%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-ok) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 7%, var(--cld-surface));
      }
      .cld-pulse-origin.legacy {
        color: var(--cld-muted);
        background: color-mix(in srgb, var(--cld-surface) 74%, transparent);
      }
      .cld-pulse-latest {
        color: var(--cld-muted);
        font-size: 10.5px;
        line-height: 1.5;
        word-break: break-word;
      }
      .cld-pulse-counts {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 4px;
        margin-top: 10px;
      }
      .cld-pulse-count {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 1px;
        min-width: 0;
        color: var(--cld-muted);
        font-size: 9.5px;
        line-height: 1.4;
        white-space: nowrap;
      }
      .cld-pulse-count b {
        color: var(--cld-text);
        font-size: 14px;
        line-height: 1.15;
        font-weight: 750;
        font-variant-numeric: tabular-nums;
      }
      .cld-pulse-count.ok b {
        color: color-mix(in srgb, var(--cld-ok) 84%, var(--cld-text));
      }
      .cld-pulse-count.warn b {
        color: color-mix(in srgb, var(--cld-warn) 88%, var(--cld-text));
      }
      .cld-pulse-count.bad b {
        color: color-mix(in srgb, var(--cld-bad) 88%, var(--cld-text));
      }
      .cld-pulse-foot {
        display: flex;
        align-items: center;
        gap: 4px 8px;
        flex-wrap: wrap;
        margin-top: 9px;
        padding-top: 8px;
        border-top: 1px solid color-mix(in srgb, var(--cld-border) 64%, transparent);
        color: var(--cld-muted);
        font-size: 10px;
        line-height: 1.5;
        font-variant-numeric: tabular-nums;
      }
      .cld-pulse-focus-hint {
        margin-left: auto;
        color: var(--cld-brand);
        font-weight: 660;
        white-space: nowrap;
      }
      .cld-roster-head {
        gap: 10px 14px;
        flex-wrap: wrap;
        align-items: center;
      }
      .cld-roster-heading {
        display: flex;
        align-items: center;
        gap: 6px 10px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .cld-roster-summary {
        color: var(--cld-muted);
        font-size: 11.5px;
        line-height: 1.5;
        font-variant-numeric: tabular-nums;
      }
      .cld-roster-actions {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-left: auto;
      }
      .cld-roster-add {
        color: var(--cld-text);
        background: transparent;
        border-color: color-mix(in srgb, var(--cld-border-strong) 82%, var(--cld-brand));
        box-shadow: none;
        font-weight: 640;
      }
      .cld-roster-add:hover {
        background: color-mix(in srgb, var(--cld-brand) 5%, var(--cld-surface));
        border-color: color-mix(in srgb, var(--cld-brand) 38%, var(--cld-border-strong));
      }
      .cld-filter-toggle {
        color: var(--cld-muted);
        background: var(--cld-surface);
        border-color: var(--cld-border);
        box-shadow: none;
        font-weight: 620;
      }
      .cld-filter-toggle:hover,
      .cld-filter-toggle.is-open {
        color: var(--cld-text);
        background: var(--cld-surface-2);
        border-color: var(--cld-border-strong);
      }
      .cld-filter-toggle.has-filter {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 5%, var(--cld-surface));
      }
      .cld-filter-count {
        display: inline-flex;
        align-items: center;
        height: 19px;
        padding: 0 6px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--cld-brand) 12%, transparent);
        color: var(--cld-brand);
        font-size: 10px;
        font-weight: 700;
        white-space: nowrap;
      }
      .cld-filter-caret {
        margin-left: 1px;
        color: var(--cld-muted);
        font-size: 10px;
      }
      .cld-session-drawer {
        margin: 0 18px 12px;
        padding: 12px 14px 14px;
        border: 1px solid var(--cld-border);
        border-radius: 12px;
        background: color-mix(in srgb, var(--cld-surface-2) 44%, var(--cld-surface));
        animation: cld-enter .16s ease both;
      }
      .cld-session-drawer .cld-toolbar {
        margin-bottom: 10px;
        padding-bottom: 10px;
        border-bottom: 1px solid color-mix(in srgb, var(--cld-border) 68%, transparent);
      }
      .cld-session-drawer .cld-session-filter-summary {
        padding-bottom: 5px;
      }
      /* Progressive disclosure: compact first-page summaries; detailed evidence and actions open only on request. */
      .cld-pulse-total {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-left: 7px;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 10.5px;
        font-weight: 650;
        vertical-align: middle;
        letter-spacing: 0;
        font-variant-numeric: tabular-nums;
      }
      .cld-pulse-hint {
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.5;
      }
      .cld-sessions-panel .cld-person-compact {
        display: flex;
        align-items: center;
        gap: 9px;
        width: 100%;
        min-width: 0;
        height: auto;
        min-height: 0;
        padding: 8px 10px;
        border: 1px solid color-mix(in srgb, var(--cld-border) 88%, transparent);
        border-radius: 10px;
        background: var(--cld-surface);
        box-shadow: 0 1px 2px rgba(15, 23, 42, .025);
        text-align: left;
        font: inherit;
        color: var(--cld-text);
        transition: background .14s ease, border-color .14s ease, box-shadow .14s ease;
      }
      .cld-sessions-panel .cld-person-compact:hover {
        border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 3%, var(--cld-surface));
        box-shadow: var(--cld-elev-1);
      }
      .cld-sessions-panel .cld-person-compact.off {
        opacity: .68;
      }
      .cld-compact-dot {
        flex: 0 0 auto;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--cld-ok);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--cld-ok) 13%, transparent);
      }
      .cld-compact-dot.off {
        background: var(--cld-muted);
        box-shadow: none;
      }
      .cld-compact-main {
        display: flex;
        align-items: baseline;
        gap: 9px;
        flex: 1 1 auto;
        min-width: 0;
      }
      .cld-compact-code {
        flex: 0 0 auto;
        color: var(--cld-brand);
        font-size: 11px;
        font-weight: 740;
        letter-spacing: -.005em;
        font-variant-numeric: tabular-nums;
      }
      .cld-compact-title {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--cld-text);
        font-size: 12.5px;
        line-height: 1.5;
        font-weight: 620;
      }
      .cld-compact-side {
        flex: 0 0 auto;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
      }
      .cld-compact-status {
        display: inline-flex;
        align-items: center;
        padding: 2px 7px;
        border: 1px solid var(--cld-border);
        border-radius: 999px;
        background: var(--cld-surface-2);
        color: var(--cld-muted);
        font-size: 10px;
        line-height: 1.45;
        font-weight: 680;
        white-space: nowrap;
      }
      .cld-compact-status.ok {
        color: color-mix(in srgb, var(--cld-ok) 84%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-ok) 24%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-ok) 7%, var(--cld-surface));
      }
      .cld-compact-status.warn {
        color: color-mix(in srgb, var(--cld-warn) 86%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-warn) 26%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-warn) 8%, var(--cld-surface));
      }
      .cld-compact-status.bad {
        color: color-mix(in srgb, var(--cld-bad) 88%, var(--cld-text));
        border-color: color-mix(in srgb, var(--cld-bad) 26%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-bad) 7%, var(--cld-surface));
      }
      .cld-compact-status.active {
        color: var(--cld-brand);
        border-color: color-mix(in srgb, var(--cld-brand) 26%, var(--cld-border));
        background: color-mix(in srgb, var(--cld-brand) 7%, var(--cld-surface));
      }
      .cld-compact-status.neutral {
        color: var(--cld-text);
      }
      .cld-compact-open {
        color: var(--cld-muted);
        font-size: 10.5px;
        font-weight: 620;
        white-space: nowrap;
      }
      .cld-sessions-panel .cld-person-compact:hover .cld-compact-open {
        color: var(--cld-brand);
      }
      .cld-modal-layer {
        position: fixed;
        inset: 0;
        z-index: 45;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 22px;
      }
      .cld-modal-backdrop {
        position: absolute;
        inset: 0;
        background: color-mix(in srgb, var(--cld-bg) 32%, rgba(15, 23, 42, .46));
        backdrop-filter: none;
      }
      .cld-modal {
        position: relative;
        z-index: 1;
        display: flex;
        flex-direction: column;
        width: min(700px, 100%);
        max-height: min(84vh, 790px);
        border: 1px solid var(--cld-border-strong);
        border-radius: 16px;
        background: var(--cld-surface);
        color: var(--cld-text);
        box-shadow: 0 24px 64px rgba(15, 23, 42, .24), 0 2px 6px rgba(15, 23, 42, .08);
        overflow: hidden;
        animation: cld-enter .18s ease both;
      }
      .cld-group-modal {
        width: min(660px, 100%);
      }
      .cld-modal-head {
        flex: 0 0 auto;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 14px;
        padding: 16px 18px 13px;
        border-bottom: 1px solid var(--cld-border);
        background: color-mix(in srgb, var(--cld-surface) 94%, var(--cld-bg));
      }
      .cld-modal-heading {
        min-width: 0;
      }
      .cld-modal-kicker {
        margin-bottom: 4px;
        color: var(--cld-brand);
        font-size: 10px;
        line-height: 1.4;
        font-weight: 760;
        letter-spacing: .1em;
      }
      .cld-modal-title {
        margin: 0;
        color: var(--cld-text);
        font-size: 18px;
        line-height: 1.35;
        font-weight: 740;
        letter-spacing: -.018em;
      }
      .cld-modal-close {
        flex: 0 0 auto;
      }
      .cld-modal-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        padding: 16px 18px 18px;
        overscroll-behavior: contain;
      }
      .cld-detail-state {
        display: flex;
        align-items: center;
        gap: 7px 12px;
        flex-wrap: wrap;
        color: var(--cld-muted);
        font-size: 11.5px;
        line-height: 1.55;
      }
      .cld-detail-kpis {
        margin-top: 14px;
        padding: 11px 13px;
        border: 1px solid var(--cld-border);
        border-radius: 11px;
        background: color-mix(in srgb, var(--cld-surface-2) 40%, var(--cld-surface));
      }
      .cld-detail-section-head {
        display: flex;
        align-items: center;
        gap: 7px;
        margin: 16px 0 8px;
      }
      .cld-detail-section-head h4 {
        margin: 0;
        color: var(--cld-text);
        font-size: 12.5px;
        line-height: 1.4;
        font-weight: 710;
      }
      .cld-detail-events {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .cld-detail-event {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px 14px;
        flex-wrap: wrap;
        padding: 8px 10px;
        border: 1px solid color-mix(in srgb, var(--cld-border) 76%, transparent);
        border-radius: 9px;
        background: color-mix(in srgb, var(--cld-surface-2) 32%, var(--cld-surface));
      }
      .cld-detail-event-main {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex-wrap: wrap;
      }
      .cld-detail-event-meta {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--cld-muted);
        font-size: 10.5px;
        line-height: 1.5;
        font-variant-numeric: tabular-nums;
      }
      .cld-detail-event-state {
        color: var(--cld-muted);
        font-weight: 670;
      }
      .cld-detail-event-state.ok {
        color: color-mix(in srgb, var(--cld-ok) 84%, var(--cld-text));
      }
      .cld-detail-event-state.warn {
        color: color-mix(in srgb, var(--cld-warn) 86%, var(--cld-text));
      }
      .cld-detail-event-state.bad {
        color: color-mix(in srgb, var(--cld-bad) 86%, var(--cld-text));
      }
      .cld-detail-event-state.active {
        color: var(--cld-brand);
      }
      .cld-detail-empty {
        padding: 14px 12px;
        border: 1px dashed var(--cld-border-strong);
        border-radius: 10px;
        color: var(--cld-muted);
        font-size: 11.5px;
        text-align: center;
      }
      .cld-detail-readiness {
        display: flex;
        align-items: center;
        gap: 5px 14px;
        flex-wrap: wrap;
        margin-top: 12px;
        color: var(--cld-muted);
        font-size: 11px;
        line-height: 1.55;
        font-variant-numeric: tabular-nums;
      }
      .cld-modal-note {
        margin: 9px 0 0;
        color: var(--cld-muted);
        font-size: 10.5px;
        line-height: 1.65;
      }
      .cld-modal-actions {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-top: 0;
        padding: 12px 18px;
        border-top: 1px solid var(--cld-border);
        background: color-mix(in srgb, var(--cld-surface) 95%, var(--cld-bg));
      }
      .cld-session-detail-wrap {
        padding: 0;
        border: 0;
        border-radius: 0;
        background: var(--cld-surface);
      }
      .cld-session-detail-wrap .cld-person-detail {
        display: flex;
        align-items: flex-start;
        gap: 12px;
        height: auto;
        padding: 16px 18px 18px;
        border: 0;
        border-radius: 0;
        background: transparent;
        box-shadow: none;
      }
      .cld-session-detail-wrap .cld-person-detail:hover {
        border-color: transparent;
        background: transparent;
        box-shadow: none;
      }
      .cld-session-detail-wrap .cld-avatar {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
      }
      @media (max-width: 640px) {
        .cld-modal-layer {
          padding: 10px;
        }
        .cld-modal {
          max-height: 90vh;
          border-radius: 14px;
        }
        .cld-modal-head {
          padding: 13px 14px 11px;
        }
        .cld-modal-body {
          padding: 13px 14px 15px;
        }
        .cld-session-detail-wrap {
          padding: 0;
        }
        .cld-session-detail-wrap .cld-person-detail {
          padding: 14px;
        }
        .cld-compact-open {
          display: none;
        }
        .cld-compact-title {
          font-size: 12px;
        }
      }
      @media (max-width: 1220px) and (min-width: 1101px) {
        .cld-pulse-card {
          padding-inline: 11px;
        }
        .cld-pulse-route {
          gap: 4px;
          font-size: 11px;
        }
        .cld-pulse-origin {
          padding-inline: 5px;
          font-size: 9px;
        }
      }
      @media (max-width: 1100px) {
        .cld-pulse-grid {
          grid-template-columns: repeat(6, minmax(0, 1fr));
        }
        .cld-pulse-card {
          grid-column: span 2;
        }
        .cld-pulse-card:nth-child(n+4) {
          grid-column: span 3;
        }
      }
      @media (max-width: 760px) {
        .cld-top-home {
          align-items: flex-start;
        }
        .cld-nav-rail {
          align-items: stretch;
        }
        .cld-tools-toggle {
          width: 100%;
          justify-content: space-between;
          padding: 7px 4px;
          border-top: 1px solid color-mix(in srgb, var(--cld-border) 60%, transparent);
          border-radius: 0;
        }
        .cld-tools-summary {
          margin-left: auto;
        }
        .cld-pulse-board-head {
          align-items: flex-start;
        }
        .cld-pulse-scope {
          white-space: normal;
        }
        .cld-roster-actions {
          width: 100%;
          margin-left: 0;
        }
        .cld-session-drawer {
          margin-inline: 13px;
          padding: 11px 11px 13px;
        }
      }
      @media (max-width: 640px) {
        .cld-pulse-grid {
          grid-template-columns: 1fr;
        }
        .cld-pulse-card,
        .cld-pulse-card:nth-child(n+4) {
          grid-column: auto;
        }
        .cld-roster-actions {
          justify-content: flex-start;
        }
      }
      @media (max-width: 680px) {
        .cld-shell { padding: 16px 12px 28px; }
        .cld-top { padding-bottom: 10px; }
        .cld-actions { width: 100%; }
        .cld-live { margin-right: auto; }
        .cld-sessions-panel .cld-panel-head { padding: 15px 13px 0; }
        .cld-sessions-panel .cld-panel-body { padding: 10px 13px 16px; }
        .cld-sessions-panel .cld-list { grid-template-columns: 1fr; gap: 11px; }
        .cld-session-filter-summary { margin-left: 0; width: 100%; justify-content: space-between; }
        .cld-viewtab { padding-inline: 12px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .cld-root *, .cld-root *::before, .cld-root *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior: auto !important; }
        .cld-btn:hover, .cld-sessions-panel .cld-person:hover { transform: none; }
      }
    `;

    function BoardIcon({ size = 18, active = false }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: active ? 1.9 : 1.6,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 4 }),
        h('path', { d: 'M9 4v16M15 4v16' }),
        h('path', { d: 'M5.8 8.2h1.1M11.8 8.2h1.1M17.8 8.2h1.1', strokeWidth: 2.1 }),
        h('circle', { cx: 6, cy: 12, r: .9, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 12, cy: 12, r: .9, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 18, cy: 12, r: .9, fill: 'currentColor', stroke: 'none' }),
      );
    }

    function CollabGlyph({ mode }) {
      const line = (key, x1, y1, x2, y2, opacity = .55) => h('line', { key, x1, y1, x2, y2, stroke: 'currentColor', strokeWidth: 1.25, strokeOpacity: opacity, strokeLinecap: 'round', strokeDasharray: mode === 'federated' && key.startsWith('b') ? '2.5 2.5' : undefined });
      const node = (key, cx, cy, r, fill = false) => h('circle', { key, cx, cy, r, fill: fill ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.35 });
      let children = [];
      if (mode === 'centralized') {
        const outer = [[8, 7], [40, 7], [8, 25], [40, 25], [24, 4], [24, 28]];
        children = outer.map(([x, y], i) => line('l' + i, 24, 16, x, y)).concat(outer.map(([x, y], i) => node('n' + i, x, y, 2.3)), [node('c', 24, 16, 5.4, true)]);
      } else if (mode === 'coordinated') {
        const outer = [[24, 4], [42, 11], [42, 23], [24, 29], [6, 23], [6, 11]];
        children = outer.map(([x, y], i) => line('l' + i, 24, 16, x, y, .5)).concat(outer.map(([x, y], i) => node('n' + i, x, y, 2.3)), [node('c', 24, 16, 4.6, true)]);
      } else if (mode === 'federated') {
        children = [
          line('a1', 4, 8, 15, 8), line('a2', 15, 8, 10, 21), line('a3', 10, 21, 4, 8),
          line('f1', 39, 9, 44, 23), line('f2', 44, 23, 32, 16), line('f3', 32, 16, 39, 9),
          line('b1', 15, 12, 33, 20, .65), line('b2', 11, 20, 39, 10, .65),
          node('a', 4, 8, 2.2), node('b', 15, 8, 2.2), node('c', 10, 21, 2.2),
          node('d', 39, 9, 2.2), node('e', 44, 23, 2.2), node('f', 32, 16, 2.2),
          h('circle', { key: 'gap', cx: 24, cy: 16, r: 1.4, fill: 'currentColor', fillOpacity: .45 }),
        ];
      } else {
        const pts = [[24, 4], [42, 12], [38, 27], [13, 28], [5, 14]];
        const links = [];
        for (let i = 0; i < pts.length; i += 1) for (let j = i + 1; j < pts.length; j += 1) links.push(line(`l${i}${j}`, pts[i][0], pts[i][1], pts[j][0], pts[j][1], i + 1 === j ? .55 : .28));
        children = links.concat(pts.map(([x, y], i) => node('n' + i, x, y, 2.5, i === 0)));
      }
      return h('svg', { viewBox: '0 0 48 32', width: 54, height: 36, 'aria-hidden': true, style: { display: 'block' } }, children);
    }

    function Badge({ tone, children }) {
      return h('span', { className: `cld-badge${tone ? ' ' + tone : ''}` }, children);
    }

    function Metric({ label, value, sub, glyph, accent }) {
      return h('div', { className: 'cld-metric', style: accent ? { '--cld-accent': accent } : undefined },
        h('div', { className: 'cld-metric-top' }, h('span', null, label), h('span', { className: 'cld-metric-glyph', 'aria-hidden': true }, glyph)),
        h('div', { className: 'cld-metric-value' }, value),
        h('div', { className: 'cld-metric-sub', title: sub }, sub),
      );
    }

    function ChevronArrow() { return h('span', { className: 'cld-arrow', 'aria-hidden': true }, '→'); }

    function ParticipantEditor({ person, busy, groups, onCancel, onSave }) {
      const [kind, setKind] = useState(person.kind);
      const [groupId, setGroupId] = useState(person.group_id || (groups[0] && groups[0].id) || '');
      const [tags, setTags] = useState((person.tags || []).join(', '));
      const [note, setNote] = useState(person.note || '');
      return h('div', { className: 'cld-edit' },
        h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '参与方式'),
          h('select', { className: 'cld-input', value: kind, onChange: (e) => setKind(e.target.value), 'aria-label': '参与方式' },
            KIND_OPTIONS.map((k) => h('option', { key: k, value: k }, KIND_LABELS[k]))),
        ),
        h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '协作分组'),
          h('select', { className: 'cld-input', value: groupId, onChange: (e) => setGroupId(e.target.value), 'aria-label': '协作分组' },
            groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.name} · ${g.label}（${g.member_count} 人）`))),
        ),
        h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '标签（逗号分隔，最多 8 个）'),
          h('input', { className: 'cld-input', value: tags, onChange: (e) => setTags(e.target.value), maxLength: 180, placeholder: '如：核心、值守、只读', spellCheck: false }),
        ),
        h('label', { className: 'cld-field wide' }, h('span', { className: 'cld-label' }, '备注（最多 500 字）'),
          h('textarea', { className: 'cld-input', value: note, onChange: (e) => setNote(e.target.value), maxLength: 500, placeholder: '记录这个会话在看板中的分工、值守范围或注意事项…' }),
        ),
        h('div', { className: 'cld-edit-actions' },
          h('button', { className: 'cld-btn sm ghost', type: 'button', onClick: onCancel, disabled: !!busy }, '取消'),
          h('button', { className: 'cld-btn sm primary', type: 'button', disabled: !!busy || !groupId, onClick: () => onSave({ kind, tags, note, group_id: groupId }) }, busy ? '保存中…' : '保存修改'),
        ),
      );
    }

    function AddPanel({ data, busy, groups, defaultGroupId, onClose, onAction }) {
      const [tab, setTab] = useState('registry');
      const [query, setQuery] = useState('');
      const [form, setForm] = useState({ code: '', title: '', project: '', kind: 'target', tags: '', note: '' });
      const [targetGroupId, setTargetGroupId] = useState(defaultGroupId || (groups[0] && groups[0].id) || '');
      const [creatingGroup, setCreatingGroup] = useState(false);
      const [newGroupName, setNewGroupName] = useState('');
      const rosterCodes = useMemo(() => new Set(data.board.participants.map((p) => p.code.toLowerCase())), [data.board.participants]);
      const candidates = useMemo(() => {
        const q = query.trim().toLowerCase();
        return data.registry.pool.filter((r) => (r.selectable || r.observer_addable) && !rosterCodes.has(r.code.toLowerCase())
          && (!q || `${r.code} ${r.title} ${projectMembershipNames(r).join(' ')} ${r.main_task} ${r.responsibility || ''} ${(r.functions || []).join(' ')}`.toLowerCase().includes(q)));
      }, [data.registry.pool, rosterCodes, query]);
      const tempCandidates = useMemo(() => (data.recent_dispatches || []).filter((r) => !data.registry.pool.some((p) => p.code.toLowerCase() === r.code.toLowerCase())
        && !rosterCodes.has(r.code.toLowerCase())).slice(0, 4), [data.registry.pool, data.recent_dispatches, rosterCodes]);
      const setField = (key) => (e) => setForm((f) => Object.assign({}, f, { [key]: e.target.value }));
      const addRegistry = async (role) => { await onAction({ action: 'add_registry', code: role.code, group_id: targetGroupId }, role.observer_addable ? `已将仅链接角色 ${role.code} 作为观察员加入所选分组（不可派发）` : `已把 ${role.code} 加入当前所选分组`); };
      const addTemp = async (row) => {
        const project = String(row.to_code || '').split('-')[0] || '';
        await onAction({ action: 'add_manual', code: row.code, title: `临时执行会话 · ${row.to_code}`, project, kind: 'target', tags: '自动发现', group_id: targetGroupId }, `已添加临时会话 ${row.code} 到当前分组`);
      };
      const submitManual = async (e) => {
        e.preventDefault();
        if (!form.code.trim()) return;
        const ok = await onAction({ action: 'add_manual', code: form.code, title: form.title, project: form.project, kind: form.kind, tags: form.tags, note: form.note, group_id: targetGroupId }, '已添加手动会话');
        if (ok) setForm({ code: '', title: '', project: '', kind: 'target', tags: '', note: '' });
      };
      const createGroupInline = async (e) => {
        e.preventDefault();
        const name = newGroupName.trim();
        if (!name) return;
        const res = await onAction({ action: 'add_group', name }, `已新建分组「${name}」`);
        const created = res && res.state ? (res.state.groups || []).find((g) => g.name === name) : null;
        if (created) { setTargetGroupId(created.id); setCreatingGroup(false); setNewGroupName(''); }
      };
      return h('section', { className: 'cld-panel cld-add', 'aria-label': '添加参与会话' },
        h('div', { className: 'cld-panel-head' },
          h('div', { className: 'cld-title-row', style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
            h('div', { className: 'cld-panel-title' }, '添加参与会话'),
            h('div', { className: 'cld-tabs', role: 'tablist', 'aria-label': '添加方式' },
              h('button', { type: 'button', role: 'tab', 'aria-selected': tab === 'registry', className: `cld-tab${tab === 'registry' ? ' on' : ''}`, onClick: () => setTab('registry') }, '从登记表添加'),
              h('button', { type: 'button', role: 'tab', 'aria-selected': tab === 'manual', className: `cld-tab${tab === 'manual' ? ' on' : ''}`, onClick: () => setTab('manual') }, '手动 / 临时会话'),
            ),
          ),
          h('button', { type: 'button', className: 'cld-btn icon ghost', onClick: onClose, 'aria-label': '关闭添加面板' }, '×'),
        ),
        h('div', { className: 'cld-panel-body' },
          h('div', { className: 'cld-field', style: { marginBottom: '11px' } },
            h('span', { className: 'cld-label' }, '新会话加入的协作分组'),
            creatingGroup
              ? h('form', { className: 'cld-inline-group', onSubmit: createGroupInline, style: { display: 'flex', gap: '6px' } },
                h('input', { className: 'cld-input', value: newGroupName, onChange: (e) => setNewGroupName(e.target.value), maxLength: 40, required: true, placeholder: '新分组名称（默认去中心协同）', 'aria-label': '新分组名称', autoFocus: true }),
                h('button', { type: 'submit', className: 'cld-btn sm primary', disabled: !!busy || !newGroupName.trim() }, busy === 'add_group' ? '…' : '创建并选中'),
                h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => { setCreatingGroup(false); setNewGroupName(''); } }, '取消'),
              )
              : h('div', { style: { display: 'flex', gap: '6px' } },
                h('select', { className: 'cld-input', value: targetGroupId, onChange: (e) => setTargetGroupId(e.target.value), 'aria-label': '新会话加入的协作分组' },
                  groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.name} · ${g.label}（${g.member_count} 人）`)),
                ),
                h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => setCreatingGroup(true), title: '不离开添加抽屉，新建一个分组并自动选中' }, '＋ 新建组'),
              ),
          ),
          tab === 'registry' ? h('div', null,
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' } },
              h('span', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '从现有 registry 角色中挑选参与会话，加入上方所选协作分组；不改角色或派发权限。'),
              h('input', { className: 'cld-input cld-search', value: query, onChange: (e) => setQuery(e.target.value), placeholder: '搜索代号 / 项目 / 任务关键词…', 'aria-label': '搜索可添加的登记会话' }),
            ),
            candidates.length ? h('div', { className: 'cld-pool-grid' }, candidates.map((r) => h('div', { key: r.code, className: 'cld-pool-card' },
              h('div', { className: 'cld-avatar' }, String(r.code).split('-')[0].replace('P0', 'P')),
              h('div', null,
                h('div', { className: 'cld-person-title' }, r.title),
                h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '4px', alignItems: 'center' } },
                  h('span', { className: 'cld-code' }, r.code),
                  h('span', { style: { color: 'var(--cld-muted)', fontSize: '10px' } }, projectMembershipNames(r).join(' / ') || '未归属项目'),
r.active ? h(Badge, { tone: 'ok' }, '原会话活跃') : null,
                  r.self_registered ? h(Badge, { tone: 'ok', title: r.responsibility || '该会话已自行登记职责与功能' }, '自登记') : h(Badge, { tone: 'neutral' }, '未自登记'),
r.observer_addable ? h(Badge, { tone: 'neutral' }, '仅链接 · 仅观察 · 不可派发') : (r.capability_bound ? h(Badge, { tone: 'ok' }, `目标能力已绑定 · rev ${r.capability_envelope && r.capability_envelope.revision}`) : h(Badge, { tone: 'warn' }, '目标能力未绑定 · 不可派发')),
                ),
              ),
              h('button', { type: 'button', className: 'cld-btn sm primary', disabled: !!busy, onClick: () => addRegistry(r), 'aria-label': `${r.observer_addable ? '作为观察员添加' : '添加'} ${r.code}` }, busy === 'add_registry' ? '…' : (r.observer_addable ? '＋ 观察' : '＋ 加入')),
            ))) : h('div', { className: 'cld-empty', style: { padding: '24px 12px' } }, h('strong', null, query ? '没有匹配的登记角色' : '登记角色都已在看板中'), h('span', null, query ? '换一个关键词试试。' : '也可以切到“手动 / 临时会话”添加临时执行会话。')),
          ) : h('form', { onSubmit: submitManual },
            h('div', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '用于记录临时 headless 会话、计划中的会话或不在 registry 里的协作单元。手动条目会标记为“未登记”。'),
            tempCandidates.length ? h('div', { style: { marginTop: '12px' } },
              h('div', { className: 'cld-section-label' }, '从最近派发快速添加临时执行会话'),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, tempCandidates.map((r) => h('button', { key: r.code, type: 'button', className: 'cld-btn sm', disabled: !!busy, onClick: () => addTemp(r), title: `加入 ${r.to_code} 临时执行会话` }, `＋ ${r.code}`))),
            ) : null,
            h('div', { className: 'cld-form-grid' },
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '会话代号 *'), h('input', { className: 'cld-input', value: form.code, onChange: setField('code'), required: true, maxLength: 40, placeholder: '如示例代号', spellCheck: false })),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '显示名称'), h('input', { className: 'cld-input', value: form.title, onChange: setField('title'), maxLength: 80, placeholder: '在看板中如何称呼它' })),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '所属项目（可选）'), h('input', { className: 'cld-input', value: form.project, onChange: setField('project'), maxLength: 32, placeholder: '如 P01 / 项目名' })),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '参与方式'), h('select', { className: 'cld-input', value: form.kind, onChange: setField('kind') }, KIND_OPTIONS.map((k) => h('option', { key: k, value: k }, KIND_LABELS[k])))),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '标签（可选，逗号分隔）'), h('input', { className: 'cld-input', value: form.tags, onChange: setField('tags'), maxLength: 180, placeholder: '临时、自动化、只读' })),
            ),
            h('div', { className: 'cld-field wide', style: { marginTop: '10px' } }, h('span', { className: 'cld-label' }, '备注（可选）'), h('textarea', { className: 'cld-input', value: form.note, onChange: setField('note'), maxLength: 500, placeholder: '在看板里补充分工、值守或交接备注…' })),
            h('div', { className: 'cld-form-actions' }, h('button', { type: 'button', className: 'cld-btn ghost', onClick: onClose }, '取消'), h('button', { type: 'submit', className: 'cld-btn primary', disabled: !!busy || !form.code.trim() }, busy === 'add_manual' ? '添加中…' : '添加到看板')),
          ),
        ),
      );
    }

    function Dashboard() {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [refreshing, setRefreshing] = useState(false);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [toast, setToast] = useState('');
      const [showAdd, setShowAdd] = useState(false);
      const [editing, setEditing] = useState(null);
      const [confirmRemove, setConfirmRemove] = useState(null);
      const [sessionView, setSessionView] = useState(readSessionView);
      const { filter, projectFilter, groupFilter, searchQuery, collapsedGroups } = sessionView;
      const updateSessionView = useCallback((patch) => {
        setSessionView((previous) => { const next = { ...previous, ...patch }; persistSessionView(next); return next; });
      }, []);
      const resetSessionView = () => { const next = defaultSessionView(); persistSessionView(next); setSessionView(next); setFiltersOpen(false); };
      const [view, setView] = useState('sessions');
      const [toolsOpen, setToolsOpen] = useState(false);
      const [filtersOpen, setFiltersOpen] = useState(null);
      const [pulseDetailId, setPulseDetailId] = useState(null);
      const [detailSessionId, setDetailSessionId] = useState(null);
      const [selectedGroupId, setSelectedGroupId] = useState(null);
      const [addingGroup, setAddingGroup] = useState(false);
      const [newGroupName, setNewGroupName] = useState('');
      const [renamingGroup, setRenamingGroup] = useState(false);
      const [groupNameDraft, setGroupNameDraft] = useState('');
      const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
      const alive = useRef(true);

      const load = useCallback(async (initial) => {
        if (initial) setLoading(true); else setRefreshing(true);
        try {
          const next = await requestJson(`${API}/state`);
          if (alive.current) { setData(next); setError(''); }
        } catch (err) {
          if (alive.current) setError(err.message || '看板读取失败。');
        } finally {
          if (alive.current) { setLoading(false); setRefreshing(false); }
        }
      }, []);

      useEffect(() => {
        alive.current = true;
        load(true);
        const timer = window.setInterval(() => { if (!document.hidden) load(false); }, 15000);
        return () => { alive.current = false; window.clearInterval(timer); };
      }, [load]);

      useEffect(() => {
        if (!toast) return undefined;
        const timer = window.setTimeout(() => setToast(''), 3200);
        return () => window.clearTimeout(timer);
      }, [toast]);

      useEffect(() => {
        if (!detailSessionId && !pulseDetailId) return undefined;
        const onKey = (event) => {
          if (event.key !== 'Escape') return;
          setDetailSessionId(null); setPulseDetailId(null); setEditing(null); setConfirmRemove(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [detailSessionId, pulseDetailId]);

      const act = useCallback(async (payload, okText) => {
        setBusy(payload.action);
        try {
          const next = await requestJson(`${API}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
          if (alive.current) {
            if (next.state) setData(next.state);
            setError('');
            if (okText) setToast(okText);
          }
          return next;
        } catch (err) {
          if (alive.current) setError(err.message || '看板操作失败。');
          return null;
        } finally {
          if (alive.current) setBusy('');
        }
      }, []);

      const state = data;
      const participants = state ? state.board.participants : [];
      const counts = useMemo(() => ({
        enabled: participants.filter((p) => p.enabled).length,
        both: participants.filter((p) => p.kind === 'both').length,
        source: participants.filter((p) => p.kind === 'source' || p.kind === 'both').length,
        target: participants.filter((p) => p.kind === 'target' || p.kind === 'both').length,
        observer: participants.filter((p) => p.kind === 'observer').length,
        manual: participants.filter((p) => p.source === 'manual').length,
      }), [participants]);
      const normalizedSearch = searchQuery.trim().toLowerCase();
      const visible = participants.filter((p) => {
        const kindMatch = filter === 'all' ? true
          : filter === 'enabled' ? p.enabled
            : filter === 'source' ? (p.kind === 'both' || p.kind === 'source')
              : filter === 'target' ? (p.kind === 'both' || p.kind === 'target')
                : p.kind === 'observer';
        if (!kindMatch) return false;
        if (projectFilter !== 'all') {
          const memberships = projectMemberships(p);
          if (projectFilter === UNASSIGNED_PROJECT_FILTER ? memberships.length > 0 : !memberships.includes(projectFilter)) return false;
        }
        if (groupFilter !== 'all' && p.group_id !== groupFilter) return false;
        if (!normalizedSearch) return true;
        return [p.code, p.title, p.display_name, p.responsibility, ...(p.functions || []), ...(p.tags || [])].some((value) => String(value || '').toLowerCase().includes(normalizedSearch));
      });
      const sessionFiltersActive = filter !== 'all' || projectFilter !== 'all' || groupFilter !== 'all' || !!normalizedSearch.trim() || collapsedGroups.length > 0;
      const activeSessionFilterCount = [filter !== 'all', projectFilter !== 'all', groupFilter !== 'all', !!normalizedSearch.trim()].filter(Boolean).length;
      const filterPanelVisible = filtersOpen === null ? activeSessionFilterCount > 0 : filtersOpen;
      const projectOptionMap = new Map();
      for (const p of participants) {
        const codes = projectMemberships(p);
        const names = projectMembershipNames(p);
        codes.forEach((code, index) => { if (!projectOptionMap.has(code)) projectOptionMap.set(code, names[index] || code); });
        if (codes.length === 0 && !projectOptionMap.has(UNASSIGNED_PROJECT_FILTER)) projectOptionMap.set(UNASSIGNED_PROJECT_FILTER, '未归属项目');
      }
      const projectOptions = Array.from(projectOptionMap.entries()).sort((a, b) => String(a[1]).localeCompare(String(b[1]), 'zh-CN'));
      const addableCount = state ? state.registry.pool.filter((r) => r.selectable && !participants.some((p) => p.code.toLowerCase() === r.code.toLowerCase())).length : 0;

      const saveEdit = async (person, values) => {
        const ok = await act(Object.assign({ action: 'update', id: person.id }, values), `已更新 ${person.code}`);
        if (ok) setEditing(null);
      };
      const toggle = (person) => act({ action: 'update', id: person.id, enabled: !person.enabled }, person.enabled ? `已暂停关注 ${person.code}` : `已启用 ${person.code}`);
      const remove = async (person) => {
        const ok = await act({ action: 'remove', id: person.id }, `已从看板移出 ${person.code}（登记角色未改动）`);
        if (ok) { setConfirmRemove(null); if (editing === person.id) setEditing(null); }
      };
      const changeGroupMode = async (mode, requestedCenter) => {
        const group = selectedGroup;
        if (!group) return;
        const def = (state.collaboration_modes || []).find((m) => m.id === mode);
        if (!def) return;
        const members = group.members || [];
        let centerId = requestedCenter !== undefined ? requestedCenter : group.center_id;
        const eligible = members.some((m) => m.id === centerId && m.enabled && m.kind !== 'observer');
        if (def.requires_center && !eligible) {
          const fallback = members.find((m) => m.enabled && m.kind !== 'observer');
          centerId = fallback ? fallback.id : null;
        }
        if (def.requires_center && !centerId) {
          setError(`分组「${group.name}」尚无可用的协同中心：请先在该分组内加入并启用一个非观察员会话，再选择「${def.label}」。`);
          return;
        }
        await act({ action: 'update_group', id: group.id, mode, center_id: centerId || null }, `分组「${group.name}」已切换为「${def.label}」`);
      };
      const selectGroup = (id) => {
        setSelectedGroupId(id); setAddingGroup(false); setRenamingGroup(false); setConfirmDeleteGroup(false); setNewGroupName('');
      };
      const createGroup = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        const name = newGroupName.trim();
        if (!name) return;
        const result = await act({ action: 'add_group', name }, `已创建协作分组「${name}」，可邀请成员后切换模式`);
        if (result && result.changed_id) {
          setSelectedGroupId(result.changed_id); setNewGroupName(''); setAddingGroup(false); setRenamingGroup(false); setConfirmDeleteGroup(false);
        }
      };
      const saveGroupRename = async (e) => {
        e.preventDefault();
        const name = groupNameDraft.trim();
        if (!name) return;
        const result = await act({ action: 'update_group', id: selectedGroup.id, name }, `协作分组已重命名为「${name}」`);
        if (result) { setRenamingGroup(false); setGroupNameDraft(''); }
      };
      const deleteGroup = async () => {
        const target = selectedGroup;
        if (!target) return;
        const result = await act({ action: 'remove_group', id: target.id }, `已删除空分组「${target.name}」`);
        if (result && result.state) {
          setSelectedGroupId((result.state.groups[0] && result.state.groups[0].id) || null);
          setConfirmDeleteGroup(false); setRenamingGroup(false);
        }
      };

      if (loading && !state) {
        return h('div', { className: 'cld-root' }, h('style', null, PANEL_CSS), h('div', { className: 'cld-shell' },
          h('div', { className: 'cld-top' },
            h('div', null, h('h1', { className: 'cld-title' }, '链式启动'), h('p', { className: 'cld-subtitle' }, '正在读取会话与运行状态…')),
          ),
          error ? h('div', { className: 'cld-alert', role: 'alert' }, h('div', { className: 'cld-alert-body' }, error), h('button', { className: 'cld-btn sm', onClick: () => load(true) }, '重试')) : null,
          h('div', { className: 'cld-loading' }, h('span', { className: 'cld-spinner' }), '加载看板数据…'),
        ));
      }

      const hostExec = state.host_execution || { available: false, summary: { total: 0, done: 0, failed: 0, active: 0, stale: 0, verified: 0, unverified: 0 }, rows: [], worker: { control_observed: false, control_age_seconds: null, state: 'not-observed', interpretation: 'control-file-not-observed' } };
      const hostSummary = hostExec.summary || { total: 0, done: 0, failed: 0, active: 0, stale: 0, verified: 0, unverified: 0 };
      const hostRows = Array.isArray(hostExec.rows) ? hostExec.rows : [];
      const workerControlObserved = !!(hostExec.worker && hostExec.worker.control_observed);
      const workerControlAge = workerControlObserved && Number.isFinite(hostExec.worker.control_age_seconds) ? hostExec.worker.control_age_seconds : null;
      const workerControlStale = workerControlAge !== null && workerControlAge > WORKER_CONTROL_MTIME_STALE_SECONDS;
      const legacyDispatches = state.summary.dispatch_total;
      const totalDispatches = legacyDispatches + (hostSummary.total || 0);
      const totalDone = (state.summary.done || 0) + (hostSummary.done || 0);
      const totalFailed = (state.summary.failed || 0) + (hostSummary.failed || 0);
      const totalActive = (state.summary.active || 0) + (hostSummary.active || 0);
      const totalStale = (state.summary.stale || 0) + (hostSummary.stale || 0);
      const hostReceiptCount = hostRows.filter((r) => r.receipt_md).length;
      const orchestration = state.orchestration || { available: false, total_plans: 0, states: {}, total_attempts: 0, verified_attempts: 0, rejected_attempts: 0, recent_plans: [] };
      const orchPlans = Array.isArray(orchestration.recent_plans) ? orchestration.recent_plans : [];
      const effective = state.summary.effective_states || {};
      const maxEffective = Math.max(1, ...Object.values(effective));
      const effectiveOrder = ['returned_unverified', 'done', 'pending_or_inflight', 'running', 'stale_pending', 'failed', 'done_without_receipt', 'dryrun'];
      const effectiveKeys = effectiveOrder.filter((k) => effective[k]).concat(Object.keys(effective).filter((k) => !effectiveOrder.includes(k)));
      const groups = state.groups || [];
      const selectedGroup = groups.find((g) => g.id === selectedGroupId) || groups[0] || null;
      const quickAdd = state.registry.pool.filter((r) => r.selectable && !participants.some((p) => p.code.toLowerCase() === r.code.toLowerCase())).slice(0, 5);
      const modes = state.collaboration_modes || [];
      const centerCandidates = selectedGroup ? (selectedGroup.members || []).filter((m) => m.enabled && m.kind !== 'observer') : [];
      const audit = state.context_audit || { available: false, assessment: { level: 'notice', headline: '上下文审计数据不可用。', details: [] } };
      const contextLevels = state.context_levels || [];
      const levelAudit = (audit && audit.levels) || {};
      const bindings = state.execution_bindings || { eligible_targets: 0, bound_targets: 0, unbound_targets: 0, legacy_unbound_dispatch_rows: 0, attested_dispatch_rows: 0 };
      const bindingPool = state.registry.pool.filter((r) => r.selectable);
      const bindingByCode = new Map(bindingPool.map((r) => [String(r.code).toUpperCase(), r]));
      const groupTargetCounts = (group) => {
        const codes = [...new Set((group.members || []).map((m) => String(m.code).toUpperCase()))];
        const eligible = codes.map((code) => bindingByCode.get(code)).filter(Boolean);
        return { eligible: eligible.length, bound: eligible.filter((r) => r.capability_bound).length };
      };
      const selectedGroupTargets = selectedGroup ? groupTargetCounts(selectedGroup) : { eligible: 0, bound: 0 };
      // Homepage pulse: derive per-group exchanges only from read-only dispatch metadata that the state actually exposes.
      // Legacy state contains the latest 15 router rows; Host rows are the sanitized read-only ledger projection.
      const pulseEvents = [
        ...(state.recent_dispatches || []).map((row) => ({ ...row, runtime: 'legacy', eventKey: `legacy-${row.serial}` })),
        ...hostRows.map((row) => ({ ...row, runtime: 'host', eventKey: `host-${row.serial}` })),
      ];
      const participantGroupByCode = new Map(participants.map((p) => [String(p.code).toUpperCase(), p.group_id]));
      const pulseEventAt = (row) => Number(row.updated_at || row.created_at || 0);
      const pulseActiveStates = new Set(['pending', 'running', 'pending_or_inflight', 'stale_pending']);
      const groupPulse = groups.map((group, index) => {
        const members = group.members || [];
        const memberCodes = new Set(members.map((m) => String(m.code).toUpperCase()));
        const groupOf = (row) => { const fromGroup = participantGroupByCode.get(String(row.from_code).toUpperCase()); const toGroup = participantGroupByCode.get(String(row.to_code).toUpperCase()); return { fromGroup, toGroup }; };
        const events = pulseEvents.filter((row) => { const { fromGroup, toGroup } = groupOf(row); return fromGroup === group.id || toGroup === group.id || memberCodes.has(String(row.code).toUpperCase()); });
        const latest = [...events].sort((a, b) => pulseEventAt(b) - pulseEventAt(a))[0] || null;
        const toneCounts = { active: 0, verified: 0, returned: 0, failed: 0, other: 0 };
        for (const row of events) {
          const effectiveState = row.effective_state || row.state;
          if (pulseActiveStates.has(effectiveState) || row.state === 'pending' || row.state === 'running') toneCounts.active += 1;
          else if (row.verified || effectiveState === 'verified') toneCounts.verified += 1;
          else if (effectiveState === 'failed' || row.state === 'failed') toneCounts.failed += 1;
          else if (effectiveState === 'returned_unverified' || effectiveState === 'done_without_receipt') toneCounts.returned += 1;
          else toneCounts.other += 1;
        }
        const onlyObservers = members.length > 0 && members.every((m) => m.kind === 'observer');
        let tone = 'idle';
        let statusText = onlyObservers ? '仅观察 · 暂无派发' : '暂无派发往来';
        if (toneCounts.active > 0) { tone = 'active'; statusText = `在飞 ${toneCounts.active}`; }
        else if (latest) {
          const effectiveState = latest.effective_state || latest.state;
          if (effectiveState === 'failed' || latest.state === 'failed') { tone = 'bad'; statusText = '最近失败'; }
          else if (latest.verified || effectiveState === 'verified') { tone = 'ok'; statusText = '最近已验证'; }
          else if (effectiveState === 'returned_unverified') { tone = 'warn'; statusText = '已回流 · 待核验'; }
          else if (effectiveState === 'done_without_receipt') { tone = 'warn'; statusText = '完成但缺回执'; }
          else if (effectiveState === 'dryrun') { tone = 'neutral'; statusText = '最近试运行'; }
          else { tone = 'neutral'; statusText = STATE_LABELS[effectiveState] || effectiveState; }
        }
        const relation = latest ? (groupOf(latest).fromGroup === group.id && groupOf(latest).toGroup === group.id ? '组内往来' : groupOf(latest).fromGroup === group.id ? '跨组发出' : groupOf(latest).toGroup === group.id ? '跨组来信' : '涉及本组') : '';
        const targets = groupTargetCounts(group);
        return { group, index, members, onlyObservers, events, latest, latestAt: latest ? pulseEventAt(latest) : null, latestTone: latest ? (latest.state === 'failed' ? 'bad' : latest.verified ? 'ok' : (latest.effective_state === 'returned_unverified' || latest.effective_state === 'done_without_receipt') ? 'warn' : 'neutral') : 'idle', relation, toneCounts, tone, statusText, targets };
      });
      const visibleGroups = groups.map((group) => ({ group, items: visible.filter((p) => p.group_id === group.id) })).filter((entry) => entry.items.length > 0);
      const toggleGroupCollapsed = (groupId) => {
        updateSessionView({ collapsedGroups: collapsedGroups.includes(groupId) ? collapsedGroups.filter((id) => id !== groupId) : [...collapsedGroups, groupId] });
      };
      const focusGroupFromPulse = (groupId) => {
        updateSessionView({ groupFilter: groupId });
        if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => { const roster = document.getElementById('cld-session-roster'); if (roster && roster.scrollIntoView) roster.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      };
      const closeDetailPanels = () => { setPulseDetailId(null); setDetailSessionId(null); setEditing(null); setConfirmRemove(null); };
      const bindingBlocked = bindings.unbound_targets > 0;
      const bindingPartial = bindingBlocked && bindings.bound_targets > 0;
      const bindingNoTargets = bindings.eligible_targets === 0;
      const bindingAllBound = !bindingBlocked && !bindingNoTargets;
      const bindingState = bindingNoTargets ? 'none' : bindingBlocked ? (bindingPartial ? 'partial' : 'blocked') : 'all-bound';
      const bindingTitle = bindingNoTargets
        ? '没有可执行受派目标'
        : bindingBlocked
          ? (bindingPartial
            ? `未绑定目标 ${bindings.unbound_targets} 个已阻断，其余 ${bindings.bound_targets} 个按绑定准入`
            : `未绑定目标 ${bindings.unbound_targets} 个已阻断；仅已绑定目标可按准入执行`)
          : `全部 ${bindings.eligible_targets} 个目标按绑定准入`;
      const bindingBadgeText = bindingNoTargets ? '无受派目标' : bindingBlocked ? (bindingPartial ? `部分准入 · ${bindings.unbound_targets} 个未绑定已阻断` : `未绑定目标 ${bindings.unbound_targets} 个已阻断`) : '目标绑定准入';
      const bindingMark = bindingNoTargets ? '—' : bindingPartial ? '!' : bindingBlocked ? '阻' : '✓';
      const hostBoundTargets = bindings.host_bound_targets || 0;
      const navCounts = {
        sessions: participants.length,
        collaboration: groups.length,
        bindings: `${bindings.bound_targets}/${bindings.eligible_targets}`,
        execution: hostSummary.total,
        context: state.context_audit && state.context_audit.available ? state.context_audit.data_rows : 0,
      };
      const primaryViews = VIEWS.filter((item) => item.id === 'sessions' || item.id === 'collaboration');
      const governanceViews = VIEWS.filter((item) => item.id !== 'sessions' && item.id !== 'collaboration');
      const governanceActive = !primaryViews.some((item) => item.id === view);
      const selectedPulse = pulseDetailId ? groupPulse.find((pulse) => pulse.group.id === pulseDetailId) || null : null;
      const selectedDetailPerson = detailSessionId ? participants.find((p) => p.id === detailSessionId) || null : null;
      const receiptReminders = Array.isArray(state.receipt_reminders) ? state.receipt_reminders : [];
      const receiptReminderSummary = state.receipt_reminders_summary || {};
      const receiptReminderLabel = { conclusion: '结论', evidence: '证据', undone: '未办', boundary: '边界' };
      const receiptReminderNodes = receiptReminders.slice(0, 8).map((reminder) => {
        const four = reminder.receipt_four_elements || { checked: false, missing: [] };
        const fourText = four.checked
          ? (four.missing.length ? ` · 四要素关键词提示缺项：${four.missing.map((key) => receiptReminderLabel[key] || key).join('、')}（仅机械提示，非验收）` : ' · 四要素关键词齐全（仅机械提示，非语义验收）')
          : (reminder.receipt_available ? ' · 四要素未检查（无 Markdown 回执）' : ' · 尚无回执正文');
        return h('div', { key: reminder.id, className: `cld-alert${reminder.severity === 'pending' ? '' : ' warn'} cld-receipt-reminder`, 'data-receipt-reminder': reminder.code, 'data-receipt-phase': reminder.phase, 'data-receipt-source': reminder.source_code, style: { margin: 0 } },
          h('div', { className: 'cld-alert-body' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('strong', { style: { fontSize: '12px' } }, reminder.message),
              h('span', { className: 'cld-pulse-code' }, `派发源 ${reminder.source_code}`),
              h('span', { className: 'cld-pulse-code' }, `受派方 ${reminder.target_code}`),
              h('span', { className: 'cld-count' }, reminder.code),
            ),
            h('div', { style: { color: 'var(--cld-muted)', fontSize: '11px', lineHeight: 1.55 } }, `${reminder.runtime_kind === 'dsh-host-bound' ? 'Host 原生' : '旧路由'} · ${reminder.phase_label || reminder.phase}${fourText} · ${relativeTime(reminder.updated_at || reminder.created_at)}`),
          ),
        );
      });
      let selectedSessionDetail = null;

        return h('div', { className: 'cld-root', 'data-view': view }, h('style', null, PANEL_CSS), h('div', { className: 'cld-shell' },
        h('header', { className: 'cld-top cld-top-home' },
          h('div', { className: 'cld-brand-block' },
            h('h1', { className: 'cld-title' }, '链式启动'),
            h('p', { className: 'cld-subtitle' }, '各组派发往来、回流与能力阻断一屏掌握。看板只读观察，不授予能力；不派发、不擅自重试。'),
          ),
          h('div', { className: 'cld-actions' },
            h('span', { className: 'cld-live', title: `上次刷新 ${formatClock(state.generated_at)}；每 15 秒自动刷新` }, h('span', { className: `cld-live-dot${refreshing ? ' loading' : ''}` }), `实时 · ${formatClock(state.generated_at)}`),
            h('button', { type: 'button', className: 'cld-btn', onClick: () => load(false), disabled: refreshing || !!busy, 'aria-label': '刷新看板数据' }, refreshing ? '刷新中…' : '↻ 刷新'),
          ),
        ),
        h('div', { className: 'cld-nav-rail' },
          h('nav', { className: 'cld-viewnav cld-viewnav-primary', role: 'tablist', 'aria-label': '主要视图' },
            primaryViews.map((item) => h('button', {
              key: item.id, type: 'button', role: 'tab', 'aria-selected': view === item.id, title: item.hint,
              'data-view-tab': item.id, className: `cld-viewtab${view === item.id ? ' on' : ''}`,
              onClick: () => { setView(item.id); setToolsOpen(false); },
            }, h('span', { className: 'cld-viewtab-glyph', 'aria-hidden': true }, item.glyph), h('span', null, item.label), h('span', { className: 'cld-viewtab-count' }, item.id === 'sessions' ? `${groups.length} 组` : navCounts[item.id]))),
          ),
          h('button', { type: 'button', className: `cld-tools-toggle${toolsOpen ? ' open' : ''}${governanceActive ? ' has-active' : ''}`, onClick: () => setToolsOpen((v) => !v), 'aria-expanded': toolsOpen, 'aria-controls': 'cld-governance-tray' },
            h('span', { className: 'cld-tools-title' }, '治理与证据'),
            h('span', { className: 'cld-tools-summary' }, `能力 ${navCounts.bindings} · Host ${hostSummary.verified}/${hostSummary.total} · 审计 ${navCounts.context}`),
            h('span', { className: 'cld-tools-caret', 'aria-hidden': true }, toolsOpen ? '▴' : '▾'),
          ),
        ),
        h('div', { id: 'cld-governance-tray', className: 'cld-governance-tray', hidden: !toolsOpen },
          h('div', { className: 'cld-tools-tray', role: 'tablist', 'aria-label': '治理与证据视图' },
            governanceViews.map((item) => h('button', {
              key: item.id, type: 'button', role: 'tab', 'aria-selected': view === item.id, title: item.hint,
              'data-view-tab': item.id, className: `cld-tooltab${view === item.id ? ' on' : ''}`,
              onClick: () => setView(item.id),
            }, h('span', { className: 'cld-viewtab-glyph', 'aria-hidden': true }, item.glyph), h('span', null, item.label), h('span', { className: 'cld-viewtab-count' }, navCounts[item.id]))),
          ),
          state.warnings && state.warnings.length
            ? h('details', { className: 'cld-alert warn cld-warning-details' }, h('summary', { className: 'cld-warning-summary' }, `数据口径提示 · ${state.warnings.length} 项（展开）`), h('div', { className: 'cld-alert-body' }, state.warnings.join(' ')))
            : h('div', { className: 'cld-governance-ok' }, '当前无数据口径告警。'),
          h('div', { className: 'cld-governance-note' }, '能力绑定、Host 执行证明与上下文审计从首屏收纳于此；默认首页只呈现各组态势与参与会话。'),
        ),
        toast ? h('div', { className: 'cld-toast', role: 'status', 'aria-live': 'polite' }, '✓ ' + toast) : null,
        error ? h('div', { className: 'cld-alert', role: 'alert' }, h('div', { className: 'cld-alert-body' }, h('div', { className: 'cld-alert-title' }, '看板提示'), error), h('button', { type: 'button', className: 'cld-btn sm', onClick: () => { setError(''); load(false); } }, '知道了')) : null,
        h('section', { className: 'cld-pulse-board', 'data-view-group': 'sessions', 'aria-label': '各组派发与回流速览' },
          h('div', { className: 'cld-pulse-board-head' },
            h('h2', { className: 'cld-pulse-heading' }, '各组态势', h('span', { className: 'cld-pulse-total' }, `${groups.length} 组`)),
            h('span', { className: 'cld-pulse-hint' }, '点击组卡查看派发明细'),
          ),
          h('div', { className: 'cld-pulse-grid' },
            groupPulse.map((pulse) => h('button', {
              key: pulse.group.id, type: 'button', className: `cld-pulse-card tone-${pulse.tone}${groupFilter === pulse.group.id ? ' is-focus' : ''}`,
              'data-pulse-group': pulse.group.id, 'data-pulse-tone': pulse.tone, 'data-pulse-events': pulse.events.length,
              'aria-haspopup': 'dialog', title: `查看「${pulse.group.name}」分组详情`, onClick: () => setPulseDetailId(pulse.group.id),
            },
              h('span', { className: 'cld-pulse-card-top' },
                h('span', { className: 'cld-pulse-project' }, pulse.group.name.split(' · ')[0]),
                h('span', { className: `cld-pulse-status ${pulse.tone}` }, h('span', { className: 'cld-pulse-status-dot', 'aria-hidden': true }), pulse.statusText),
              ),
              h('span', { className: 'cld-pulse-name', title: pulse.group.name }, pulse.group.name.split(' · ').slice(1).join(' · ') || pulse.group.name),
              pulse.latest ? h('span', { className: 'cld-pulse-activity' },
                h('span', { className: 'cld-pulse-route' },
                  h('span', { className: 'cld-pulse-code' }, pulse.latest.from_code), h('span', { className: 'cld-pulse-arrow', 'aria-hidden': true }, '→'), h('span', { className: 'cld-pulse-code' }, pulse.latest.to_code),
                  h('span', { className: `cld-pulse-origin ${pulse.latest.runtime}` }, pulse.latest.runtime === 'host' ? 'Host' : '旧路由'),
                ),
                h('span', { className: 'cld-pulse-latest' }, relativeTime(pulse.latestAt)),
              ) : h('span', { className: 'cld-pulse-activity is-empty' }, h('span', { className: 'cld-pulse-latest' }, pulse.onlyObservers ? '仅观察 · 暂无派发' : '暂无派发往来')),
            )),
          ),
        ),
        h('section', { className: 'cld-panel cld-receipt-reminders', 'data-view-group': 'sessions', 'data-receipt-reminders': receiptReminders.length, 'data-receipt-reminder-readonly': 'true', 'aria-label': '回执提醒（派发源待核对）' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '回执提醒', h('span', { className: 'cld-count' }, `${receiptReminderSummary.total ?? receiptReminders.length}`), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '受派方回执到达后提醒派发源核对 · 只读派生 · 不自动闭环/重试')),
            h('span', { className: 'cld-pulse-hint' }, `待核对 ${(receiptReminderSummary.receipt_returned || 0) + (receiptReminderSummary.receipt_missing || 0)} · 待回执 ${receiptReminderSummary.awaiting_receipt || 0}`),
          ),
          receiptReminders.length
            ? h('div', { className: 'cld-panel-body' }, receiptReminderNodes, receiptReminders.length > 8 ? h('div', { style: { color: 'var(--cld-muted)', fontSize: '11px', marginTop: '6px' } }, `仅显示前 8 / 共 ${receiptReminderSummary.total ?? receiptReminders.length} 条提醒；旧回执仍保留在账本，不自动清除。`) : null)
            : h('div', { className: 'cld-panel-body', style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '近期暂无待回执或待核对的回执提醒。'),
        ),
        h('section', { className: `cld-bind${bindingAllBound ? ' ok' : ''}`, 'aria-label': '受派会话执行能力绑定', 'data-binding-state': bindingState, 'data-view-group': 'bindings' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '受派会话能力绑定', h('span', { className: 'cld-count' }, `${bindings.bound_targets}/${bindings.eligible_targets}`), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '规则 · 工具/技能 · 运行模型 · 权限 —— 必须由受派会话框定')),
            bindingNoTargets ? h(Badge, { tone: 'neutral' }, bindingBadgeText) : bindingBlocked ? h(Badge, { tone: 'warn' }, bindingBadgeText) : h(Badge, { tone: 'ok' }, bindingBadgeText),
          ),
          h('div', { className: 'cld-panel-body' },
            h('div', { className: 'cld-bind-overview' },
              h('div', { className: 'cld-bind-mark', 'aria-hidden': true }, bindingMark),
              h('div', { className: 'cld-bind-copy' },
                h('div', { className: 'cld-bind-title' }, bindingTitle),
                h('div', { className: 'cld-bind-desc' }, bindingBlocked
                  ? (bindingPartial ? '未绑定目标不做通用 headless 回退、不启动模型、不写库或台账；其余已绑定目标仍按各自目标能力信封准入。看板参与名单与协作分组只是治理视角，不等于可派发。' : '真实派发已阻断：未绑定目标不做通用 headless 回退、不启动模型、不写库或台账。看板参与名单与协作分组只是治理视角，不等于可派发。')
                  : '协同临时会话按各自受派会话的目标能力信封启动；派发方只能提供任务与判据、不能提权或换模型。看板参与名单与协作分组仍只是治理视角。'),
                h('div', { className: 'cld-bind-counts' },
                  h('span', { className: 'cld-bind-stat ok' }, '已绑定目标 ', h('b', null, `${bindings.bound_targets}/${bindings.eligible_targets}`)),
                  h('span', { className: 'cld-bind-stat warn' }, '未绑定目标 ', h('b', null, bindings.unbound_targets)),
                  h('span', { className: 'cld-bind-stat' }, '历史未绑定派发 ', h('b', null, bindings.legacy_unbound_dispatch_rows || 0)),
                  h('span', { className: 'cld-bind-stat ok' }, '有运行证明的历史回执 ', h('b', null, bindings.attested_dispatch_rows || 0)),
                ),
              ),
            ),
            bindingPool.length ? h('div', { className: 'cld-bind-targets' },
              bindingPool.map((r) => {
                const env = r.capability_envelope || null;
                const isHost = !!(env && env.runtime_kind === 'dsh-host-bound');
                return h('div', { key: r.code, className: `cld-bind-target ${r.capability_bound ? 'bound' : 'unbound'}`, title: r.capability_bound && env ? `信封 ${env.id} rev ${env.revision} · ${isHost ? 'Host 原生执行' : 'Headless 绑定'}` : '未绑定受派能力信封', 'data-runtime-kind': r.capability_runtime_kind || 'unbound' },
                  h('div', { className: 'cld-bind-target-head' }, h('span', { className: 'cld-code' }, r.code), h(Badge, { tone: r.capability_bound ? 'ok' : 'warn' }, r.capability_bound ? `已绑定 · rev ${env.revision}${isHost ? ' · Host' : ''}` : '未绑定 · 已阻断')),
                  h('div', { className: 'cld-bind-target-title' }, r.main_task || r.title || '（无主任务标题）'),
                  h('div', { className: 'cld-bind-target-meta' }, r.capability_bound && env
                    ? (isHost ? `模型 ${env.provider || '—'}/${env.model || '—'} · ${env.permission_mode || '未声明权限'}/${env.approval_policy || '—'} · ${(env.allowed_tools || []).length} 个受限工具 · preset ${env.profile || '—'}` : `模型 ${env.model || '—'} · profile ${env.profile || '—'}`)
                    : '无目标能力信封 · 不回退通用 headless'),
                  r.capability_bound && isHost ? h('div', { className: 'cld-exec-detail' }, env.read_policy
                    ? `读取范围：${(env.read_policy.allowed_extensions || []).join(' ') || '—'} · 单文件 ${formatBytes(env.read_policy.max_file_bytes)} · 总读取 ${formatBytes(env.read_policy.max_total_read_bytes)} · 最多 ${env.read_policy.max_tool_calls ?? '—'} 次调用`
                    : '读取范围：默认 .txt .md · 单文件 64 KB · v2 实际调用需显式 read_policy') : null,
                );
              }),
            ) : h('div', { className: 'cld-binding-note' }, 'registry 中没有可执行的受派目标；请先登记角色并绑定目标能力。'),
            h('div', { className: 'cld-binding-note' }, '注：历史样本为 legacy unbound，缺少目标能力指纹与运行证明，仅作旧证据保留，不计为已继承受派会话能力。Host 原生执行的 worker 状态、运行证明与结构化回执见顶部「Host 执行与回执」入口。'),
          ),
        ),
            h('section', { className: 'cld-panel cld-host-exec', 'data-view-group': 'bindings execution', 'aria-label': 'Host 原生执行态势', 'data-host-worker-state': workerControlObserved ? 'control-observed' : 'not-observed', 'data-worker-control-stale': workerControlStale ? 'true' : 'false', 'data-worker-control-age-seconds': workerControlAge ?? '' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, 'Host 原生执行', h('span', { className: 'cld-count' }, `${hostSummary.verified}/${hostSummary.total}`), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '独立临时会话 · 受派模型/preset/权限/工具面 · runtime attestation')),
            hostSummary.failed > 0 ? h(Badge, { tone: 'warn' }, `含历史失败 ${hostSummary.failed}`) : (hostSummary.verified > 0 ? h(Badge, { tone: 'ok' }, '验证通过') : h(Badge, null, '暂无执行')),
          ),
          h('div', { className: 'cld-panel-body' },
            h('div', { className: 'cld-exec-banner', role: 'status' },
              h('span', { className: `cld-dot${workerControlObserved ? ' on' : ''}`, 'aria-hidden': true }),
                h('span', null, h('b', null, 'Worker 运行控制：'), workerControlObserved ? '观察到 worker 控制文件：仅表示控制文件存在及其 mtime，不是心跳，不代表在线、健康或任务已验证。' : '待机 · 未见 worker 控制文件；desktop runtime 保持惰性，真实派发前须按 Runbook 人工受控启动专用 chainworker。'),
                h(Badge, { tone: workerControlStale ? 'warn' : 'neutral' }, workerControlObserved ? `控制文件存在（非心跳）${workerControlStale ? ' · mtime 陈旧' : ''}` : '未观察 · 待机'),
                hostExec.worker && hostExec.worker.control_updated_at ? h('span', { style: { fontSize: '10px', color: 'var(--cld-muted)' } }, `控制文件 mtime ${formatClock(hostExec.worker.control_updated_at)}（${relativeTime(hostExec.worker.control_updated_at)}）· 文件年龄 ${workerControlAge ?? '—'} 秒${workerControlStale ? ` · 超过 ${WORKER_CONTROL_MTIME_STALE_SECONDS} 秒阈值，mtime 可能陈旧（仍非心跳，不代表离线）` : ''} · 仅 stat，不读取/展示 pairing 或端点内容`) : null,
            ),
            h('div', { className: 'cld-exec-stats' },
              h('span', { className: 'cld-bind-stat ok' }, 'Host 绑定目标 ', h('b', null, hostBoundTargets)),
              h('span', { className: 'cld-bind-stat' }, 'Host 执行总数 ', h('b', null, hostSummary.total)),
              h('span', { className: 'cld-bind-stat ok' }, '运行证明已验证 ', h('b', null, hostSummary.verified)),
              h('span', { className: 'cld-bind-stat warn' }, '历史失败 ', h('b', null, hostSummary.failed)),
              h('span', { className: 'cld-bind-stat warn' }, '完成未验证 ', h('b', null, hostSummary.unverified)),
              h('span', { className: 'cld-bind-stat' }, '在飞 / 陈旧 ', h('b', null, `${hostSummary.active} / ${hostSummary.stale}`)),
            ),
            !hostExec.available ? h('div', { className: 'cld-empty', style: { padding: '22px 12px' } }, h('strong', null, '尚未发现 Host 原生执行账本'), h('span', null, '独立账本 host_bound_dispatches.db 尚不可读或尚无记录；面板已同步口径，但不会把旧 router.db 样本计为 Host 原生验证。'))
              : hostRows.length ? h('div', { className: 'cld-table-wrap' }, h('table', { className: 'cld-table' },
                h('thead', null, h('tr', null, ['临时代号', '链路', '执行状态', '运行证明', '受派模型与权限', '工具面', '回执', '最近更新'].map((label) => h('th', { key: label, scope: 'col' }, label)))),
                h('tbody', null, hostRows.map((r) => h('tr', { key: `host-${r.serial}-${r.code}` },
                  h('td', null, h('span', { className: 'cld-code', style: { color: 'var(--cld-text)' } }, r.code || '—')),
                  h('td', null, h('span', { className: 'cld-route' }, h('span', null, r.from_code), h(ChevronArrow), h('span', null, r.to_code))),
                  h('td', null, h(Badge, { tone: r.effective_state === 'verified' ? 'ok' : r.state === 'failed' ? 'bad' : r.state === 'done' ? 'warn' : 'active' }, STATE_LABELS[r.effective_state] || r.effective_state)),
                  h('td', null, r.verified
                    ? h(Badge, { tone: 'ok', title: r.evidence_hash ? `evidenceHash ${r.evidence_hash}` : '已验证' }, '已验证 · 全新临时会话')
                    : r.state === 'failed'
                      ? h(Badge, { tone: 'bad', title: '失败证据保留，不自动重试' }, `失败 · ${r.error_code || '未知错误'}`)
                      : h(Badge, { tone: 'warn' }, '未验证 / 未闭合')),
                  h('td', null, h('div', null, `${r.provider || '—'}/${r.model || '—'}`), h('div', { className: 'cld-exec-detail' }, `${r.permission_preset || '—'} / ${r.sandbox_mode || '—'} / ${r.approval_policy || '—'}${r.preset ? ` · preset ${r.preset}` : ''}`)),
                  h('td', null,
                    h('div', null, `${r.tool_calls === null ? '—' : r.tool_calls} 次调用${r.attestation_schema ? ` · 证明 v${r.attestation_schema}` : ''}${r.total_read_bytes !== null && r.total_read_bytes !== undefined ? ` · ${formatBytes(r.total_read_bytes)}` : ''}`),
                    r.tool_call_details && r.tool_call_details.length
                      ? h('div', { className: 'cld-exec-detail' }, r.tool_call_details.map((c, i) => `${c.name}${c.relative_path ? `(${c.relative_path})` : ''}${c.outcome === 'ok' ? ` · ${formatBytes(c.bytes)}` : ` · ${c.error_code || 'error'}`}`).join(' ／ '))
                      : null,
                    h('div', { className: 'cld-exec-detail', title: (r.visible_tools || []).join(', ') }, (r.visible_tools || []).length ? (r.visible_tools || []).join(' · ') : '未声明工具面'),
                  ),
                  h('td', null, h('span', { className: 'cld-receipt-dots' },
                    h('span', { className: 'cld-dotmeta', title: r.receipt_md ? 'Host 原生回执 Markdown 存在' : '缺少 Host 原生回执 Markdown' }, h('span', { className: `cld-dot${r.receipt_md ? ' on' : ''}` }), '.md'),
                    r.verified ? h('span', { className: 'cld-dotmeta', title: r.disposed && r.queued_after_dispose === 0 ? '句柄已释放，队列已清理' : '释放/队列证据不完整' }, h('span', { className: `cld-dot${r.disposed && r.queued_after_dispose === 0 ? ' on' : ' bad'}` }), '释放/队列') : null,
                    r.has_child_session ? h('span', { className: 'cld-tag-ok', title: '已创建独立临时子会话（不展示内部 ID）' }, '独立子会话') : null,
                  )),
                  h('td', { title: formatClock(r.updated_at || r.created_at) }, relativeTime(r.updated_at || r.created_at)),
                ))),
              )) : h('div', { className: 'cld-empty', style: { padding: '22px 12px' } }, h('strong', null, 'Host 原生账本尚无记录'), h('span', null, '真实派发需专用 worker 与通过校验的目标能力信封；看板只读展示，不会自行派发或重试。')),
            h('div', { className: 'cld-binding-note', style: { marginTop: '11px' } }, '同步口径：只读聚合 host_bound_dispatches.db 与 host-bound-receipts；仅展示安全元数据，不返回子会话内部 ID、prompt 或模型回复正文。旧 router.db 的「最近派发」保留在顶部「Host 执行与回执」页下方，历史样本不冒充 Host 原生证明。'),
          ),
        ),
        h('section', { className: 'cld-panel cld-orchestration', style: { marginBottom: '14px' }, 'data-view-group': 'execution', 'aria-label': '编排计划态势', 'data-orchestration-available': orchestration.available ? 'true' : 'false' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '编排计划', h('span', { className: 'cld-count' }, orchestration.total_plans || 0), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '不可变计划 · 具名批准 · 运行证明之后才 verified')),
            h(Badge, { tone: orchestration.available ? (orchestration.states && orchestration.states.failed ? 'warn' : 'ok') : 'neutral' }, orchestration.available ? '只读编排账本' : '暂不可用'),
          ),
          h('div', { className: 'cld-panel-body' },
            orchestration.available ? h('div', null,
              h('div', { className: 'cld-exec-stats' },
                h('span', { className: 'cld-bind-stat' }, '计划总数 ', h('b', null, orchestration.total_plans || 0)),
                h('span', { className: 'cld-bind-stat ok' }, '成功计划 ', h('b', null, (orchestration.states && orchestration.states.succeeded) || 0)),
                h('span', { className: 'cld-bind-stat warn' }, '失败/含问题 ', h('b', null, ((orchestration.states && orchestration.states.failed) || 0) + ((orchestration.states && orchestration.states.completed_with_issues) || 0))),
                h('span', { className: 'cld-bind-stat' }, '尝试总数 ', h('b', null, orchestration.total_attempts || 0)),
                h('span', { className: 'cld-bind-stat ok' }, '尝试已验证 ', h('b', null, orchestration.verified_attempts || 0)),
                h('span', { className: 'cld-bind-stat warn' }, '尝试被拒 ', h('b', null, orchestration.rejected_attempts || 0)),
              ),
              orchPlans.length ? h('div', { className: 'cld-table-wrap' }, h('table', { className: 'cld-table' },
                h('thead', null, h('tr', null, ['计划编号', '状态', '已验证节点', '尝试次数', '创建时间', '结束时间'].map((label) => h('th', { key: label, scope: 'col' }, label)))),
                h('tbody', null, orchPlans.map((p) => h('tr', { key: p.id },
                  h('td', null, h('span', { className: 'cld-code', style: { color: 'var(--cld-text)' } }, p.id)),
                  h('td', null, h(Badge, { tone: p.state === 'succeeded' ? 'ok' : p.state === 'failed' ? 'bad' : p.state === 'running' ? 'active' : p.state === 'completed_with_issues' || p.state === 'blocked_capability' ? 'warn' : 'neutral' }, STATE_LABELS[p.state] || p.state)),
                  h('td', null, `${p.verified_nodes}/${p.node_count}`),
                  h('td', { style: { fontVariantNumeric: 'tabular-nums' } }, p.attempt_count),
                  h('td', { title: formatClock(p.created_at) }, relativeTime(p.created_at)),
                  h('td', { title: p.finished_at ? formatClock(p.finished_at) : '尚未结束' }, p.finished_at ? relativeTime(p.finished_at) : '—'),
                ))),
              )) : h('div', { className: 'cld-empty', style: { padding: '22px 12px' } }, h('strong', null, '编排账本尚无计划'), h('span', null, '需经 submit → plan → approve → run；面板仅只读展示，不会代为计划、批准、重试或取消。')),
            ) : h('div', { className: 'cld-empty', style: { padding: '22px 12px' } }, h('strong', null, '未发现可读的编排账本'), h('span', null, '编排状态统计已降级；不影响会话卡片、能力绑定与 Host 执行观察。')),
            h('div', { className: 'cld-binding-note', style: { marginTop: '11px' } }, '隐私口径：仅展示计划编号、状态、节点/尝试计数与时间；不返回任务目标、提示词、输出、批准人、会话 ID。历史失败计划保留为审计证据，不自动重试。'),
          ),
        ),
        h('section', { className: 'cld-metrics', 'aria-label': '总览指标', 'data-view-group': 'bindings' },
          h(Metric, { label: '看板参与会话', value: participants.length, sub: `启用 ${counts.enabled} · 手动/临时 ${counts.manual}`, glyph: '◎' }),
          h(Metric, { label: '累计派发', value: totalDispatches, sub: `完成 ${totalDone} · 失败 ${totalFailed} · 其中 Host 原生 ${hostSummary.total || 0}`, glyph: '⇄', accent: 'var(--cld-brand)' }),
          h(Metric, { label: '在飞链路', value: totalActive, sub: `陈旧 ${totalStale} · 请求队列 ${state.queue.inbox + state.queue.processing} · Host ${hostSummary.active || 0}`, glyph: '◉', accent: totalActive > 0 ? 'var(--cld-brand)' : totalStale > 0 ? 'var(--cld-warn)' : 'var(--cld-ok)' }),
          h(Metric, { label: '结构化回执', value: `${state.receipts.json_valid}/${state.receipts.json_total}`, sub: `.md ${state.receipts.md_total} · 仅旧 MD ${state.receipts.md_only} · Host .md ${hostReceiptCount}`, glyph: '▣', accent: state.summary.rows_with_invalid_json > 0 ? 'var(--cld-bad)' : 'var(--cld-ok)' }),
        h(Metric, { label: '受派能力绑定', value: `${bindings.bound_targets}/${bindings.eligible_targets}`, sub: bindingNoTargets ? '无可执行目标' : bindingPartial ? `${bindings.bound_targets} 可执行 · ${bindings.unbound_targets} 未绑定已阻断` : bindingBlocked ? `未绑定 ${bindings.unbound_targets} · 派发已阻断` : '全部可执行目标已绑定', glyph: '⬡', accent: bindingNoTargets ? 'var(--cld-muted)' : bindingBlocked ? 'var(--cld-warn)' : 'var(--cld-ok)' }),
        ),
        selectedGroup ? h('section', { className: 'cld-panel cld-collab', 'aria-label': '协作分组与协同模式', 'data-view-group': 'collaboration' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '协作分组与协同模式', h('span', { className: 'cld-count' }, groups.length), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '不同会话可归入不同分组；各组独立的模式、中心与上下文口径')),
            h('div', { className: 'cld-actions', style: { paddingTop: 0 } },
              h('button', { type: 'button', className: 'cld-btn sm', onClick: () => { setAddingGroup((v) => !v); setNewGroupName(''); setRenamingGroup(false); setConfirmDeleteGroup(false); }, 'aria-expanded': addingGroup }, addingGroup ? '× 取消新建' : '＋ 新建分组'),
            ),
          ),
          h('div', { className: 'cld-panel-body' },
            addingGroup ? h('form', { className: 'cld-new-group', onSubmit: createGroup },
              h('input', { className: 'cld-input', value: newGroupName, onChange: (e) => setNewGroupName(e.target.value), maxLength: 40, required: true, placeholder: '新协作分组名称，如：后端交付组 / 临时执行组', 'aria-label': '新协作分组名称', autoFocus: true }),
              h('button', { type: 'submit', className: 'cld-btn sm primary', disabled: !!busy || !newGroupName.trim() }, busy === 'add_group' ? '创建中…' : '创建分组'),
              h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px', flex: '1 1 220px' } }, '新分组先以「去中心协同」创建；在下方把会话移入本组后，可切换为需要中心的模式。'),
            ) : null,
            h('div', { className: 'cld-group-tabs', role: 'tablist', 'aria-label': '协作分组' },
              groups.map((g) => {
                const active = selectedGroup.id === g.id;
                return h('button', { key: g.id, type: 'button', role: 'tab', 'aria-selected': active, className: `cld-group-tab${active ? ' on' : ''}`, onClick: () => selectGroup(g.id) },
                  h('span', { className: 'cld-group-tab-top' }, h('span', { className: 'cld-group-tab-name' }, g.name), g.warnings && g.warnings.length ? h('span', { className: 'cld-group-warn-dot', title: g.warnings.join(' '), 'aria-label': '此分组有协同配置告警' }) : h('span', { className: 'cld-group-ok-dot', title: '协同配置有效' })),
                  h('span', { className: 'cld-group-tab-meta' }, `${g.member_count} 个会话 · ${g.enabled_count} 启用`),
                  h('span', { className: 'cld-group-tab-mode' }, h('span', { className: `cld-mode-dot${g.requires_center ? ' need' : ''}` }), g.label),
                );
              }),
            ),
            h('div', { className: 'cld-group-detail' },
              h('div', { className: 'cld-group-title-row' },
                renamingGroup
                  ? h('form', { className: 'cld-group-rename', onSubmit: saveGroupRename },
                    h('input', { className: 'cld-input', value: groupNameDraft, onChange: (e) => setGroupNameDraft(e.target.value), maxLength: 40, required: true, 'aria-label': '新的分组名称', autoFocus: true }),
                    h('button', { type: 'submit', className: 'cld-btn sm primary', disabled: !!busy || !groupNameDraft.trim() }, '保存名称'),
                    h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => { setRenamingGroup(false); setGroupNameDraft(''); } }, '取消'),
                  )
                  : h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('strong', { style: { fontSize: '14px' } }, selectedGroup.name),
                    h(Badge, { tone: 'source' }, selectedGroup.label),
            h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px' } }, `${selectedGroup.member_count} 个会话 · ${selectedGroup.enabled_count} 个启用 · 可执行目标 ${selectedGroupTargets.bound}/${selectedGroupTargets.eligible} 已绑定（未绑定 ${selectedGroupTargets.eligible - selectedGroupTargets.bound} 已阻断）`),
                    h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => { setGroupNameDraft(selectedGroup.name); setRenamingGroup(true); setConfirmDeleteGroup(false); } }, '✎ 重命名'),
                    confirmDeleteGroup
                      ? h('span', { style: { display: 'inline-flex', gap: '4px' } },
                        h('button', { type: 'button', className: 'cld-btn sm danger', disabled: !!busy, onClick: deleteGroup }, '确认删除空分组'),
                        h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => setConfirmDeleteGroup(false) }, '取消'),
                      )
                      : h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy || selectedGroup.member_count > 0 || groups.length <= 1, title: selectedGroup.member_count > 0 ? '分组内还有会话；请先把它们改到其他分组' : groups.length <= 1 ? '至少保留一个分组' : '仅可删除空分组', onClick: () => setConfirmDeleteGroup(true) }, '删除分组'),
                  ),
              ),
              selectedGroup.members && selectedGroup.members.length
                ? h('div', { className: 'cld-group-members' },
                  h('span', { style: { color: 'var(--cld-muted)', fontSize: '10px', fontWeight: 700, letterSpacing: '.05em' } }, '组内会话'),
                  selectedGroup.members.map((m) => h('span', { key: m.id, className: `cld-member-chip${m.enabled ? '' : ' off'}${m.is_center ? ' center' : ''}`, title: m.is_center ? '本组协同中心' : m.title }, `${m.is_center ? '★ ' : ''}${m.code}${m.enabled ? '' : ' · 已暂停'}${m.kind === 'observer' ? ' · 观察员' : ''}`)),
                )
                : h('div', { className: 'cld-group-empty-hint' }, '这个分组还没有会话。在下方会话卡片的「编辑 → 协作分组」中将会话移入本组，或点右上角“添加参与会话”并选择本组。'),
              h('div', { className: 'cld-mode-grid', role: 'radiogroup', 'aria-label': `为分组 ${selectedGroup.name} 选择协同模式` },
                modes.map((m) => h('button', {
                  key: m.id, type: 'button', role: 'radio', 'aria-checked': selectedGroup.mode === m.id, disabled: !!busy,
                  className: `cld-mode-card${selectedGroup.mode === m.id ? ' on' : ''}`, title: m.description, onClick: () => changeGroupMode(m.id),
                },
                  h('div', { className: 'cld-mode-top' },
                    h('span', { className: 'cld-mode-glyph' }, h(CollabGlyph, { mode: m.id })),
                    h('span', { style: { minWidth: 0 } }, h('span', { className: 'cld-mode-name', style: { display: 'block' } }, m.label), h('span', { className: 'cld-mode-tagline', style: { display: 'block' } }, m.tagline)),
                    h('span', { className: 'cld-mode-radio', 'aria-hidden': true }),
                  ),
                )),
              ),
              h('p', { className: 'cld-mode-desc' }, selectedGroup.description || ''),
              h('div', { className: 'cld-collab-foot' },
                h('div', null,
                  h('div', { className: 'cld-section-label', style: { marginTop: 0 } }, selectedGroup.requires_center ? `协同中心（必需 · 限「${selectedGroup.name}」成员）` : `协调者（可选 · 限「${selectedGroup.name}」成员）`),
                  h('div', { className: 'cld-center-line' },
                    h('select', {
                      className: 'cld-input', 'aria-label': `为分组 ${selectedGroup.name} 选择协同中心`, value: selectedGroup.center_id || '', disabled: !!busy || centerCandidates.length === 0,
                      onChange: (e) => changeGroupMode(selectedGroup.mode, e.target.value || null),
                    },
                      h('option', { value: '' }, selectedGroup.requires_center ? (selectedGroup.member_count ? '请选择本组已启用的会话…' : '本组暂无成员，无法指定中心') : '无固定中心（可选一名协调者）'),
                      centerCandidates.map((m) => h('option', { key: m.id, value: m.id }, `${m.code} · ${m.title}`)),
                    ),
                    selectedGroup.center_code ? h(Badge, { tone: selectedGroup.center_valid ? 'ok' : 'warn' }, '★ ' + selectedGroup.center_code) : null,
                  ),
                  selectedGroup.warnings && selectedGroup.warnings.length
                    ? selectedGroup.warnings.map((warning) => h('div', { key: warning, className: 'cld-collab-warning' }, '⚠ ' + warning))
                    : h('div', { style: { marginTop: '7px', color: 'var(--cld-muted)', fontSize: '11px' } }, selectedGroup.member_count === 0 ? '此分组暂无成员；组内会话可各自指派到不同分组。' : selectedGroup.requires_center ? '中心维护本组路线与例外裁决；成员在职责域内执行并按边界回流。' : '无固定指挥中心；本组成员在自己的域内负责，跨域事项显式协商。'),
                  h('div', { style: { marginTop: '8px', color: 'var(--cld-muted)', fontSize: '11px', lineHeight: 1.6 } }, '本组上下文口径：' + (selectedGroup.context_policy || '—')),
                ),
                h('div', null,
                  h('div', { className: 'cld-section-label', style: { marginTop: 0 } }, '本组权责与回流口径'),
                  h('div', { className: 'cld-policy-grid' },
                    h('div', { className: 'cld-policy-item' }, h('div', { className: 'cld-policy-label' }, '决策权'), h('div', { className: 'cld-policy-value' }, selectedGroup.authority || '—')),
                    h('div', { className: 'cld-policy-item' }, h('div', { className: 'cld-policy-label' }, '直连协作'), h('div', { className: 'cld-policy-value' }, selectedGroup.direct_peers || '—')),
                    h('div', { className: 'cld-policy-item' }, h('div', { className: 'cld-policy-label' }, '升级路径'), h('div', { className: 'cld-policy-value' }, selectedGroup.escalation || '—')),
                  ),
                  h('div', { className: 'cld-context-policy' },
                    h('span', null, '本组模式默认上下文口径：'),
                    (selectedGroup.context_default || []).map((id) => h('span', { key: id, className: `cld-level-tag ${id}` }, id + ' 默认可带')),
                    (selectedGroup.context_on_demand || []).map((id) => h('span', { key: id, className: `cld-level-tag ${id}` }, id + ' 按需申请')),
                    (selectedGroup.context_reference_only || []).map((id) => h('span', { key: id, className: `cld-level-tag ${id}` }, id + ' 仅引用')),
                  ),
                ),
              ),
            ),
          ),
        ) : null,
        showAdd ? h('div', { className: 'cld-drawer-layer', 'data-view-group': 'sessions' },
          h('div', { className: 'cld-drawer-backdrop', onClick: () => setShowAdd(false), 'aria-hidden': true }),
          h('aside', { id: 'cld-add-panel', className: 'cld-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '添加参与会话侧窗' },
            h(AddPanel, { data: state, busy, groups, defaultGroupId: selectedGroup ? selectedGroup.id : '', onClose: () => setShowAdd(false), onAction: act }),
          ),
        ) : null,
        h('div', { className: 'cld-grid', 'data-view-group': 'sessions execution' },
          h('section', { id: 'cld-session-roster', className: 'cld-panel cld-sessions-panel', 'aria-label': '参与会话看板', 'data-view-group': 'sessions' },
            h('div', { className: 'cld-panel-head cld-roster-head' },
              h('div', { className: 'cld-roster-heading' },
                h('div', { className: 'cld-panel-title' }, '参与会话', h('span', { className: 'cld-count' }, participants.length)),
                h('span', { className: 'cld-roster-summary', 'data-session-visible-count': visible.length }, `显示 ${visible.length} / ${participants.length} · 按协作分组排列`),
              ),
              h('div', { className: 'cld-roster-actions' },
                h('button', { type: 'button', className: 'cld-btn sm cld-roster-add', onClick: () => { setView('sessions'); setShowAdd((v) => !v); setEditing(null); }, 'aria-expanded': showAdd, 'aria-controls': 'cld-add-panel' }, showAdd ? '× 收起添加' : '＋ 添加参与会话'),
                h('button', { type: 'button', className: `cld-btn sm cld-filter-toggle${filterPanelVisible ? ' is-open' : ''}${activeSessionFilterCount ? ' has-filter' : ''}`, onClick: () => setFiltersOpen(!filterPanelVisible), 'aria-expanded': filterPanelVisible, 'aria-controls': 'cld-session-filter-drawer' },
                  h('span', { 'aria-hidden': true }, '⌕'), '筛选与搜索', activeSessionFilterCount ? h('span', { className: 'cld-filter-count' }, `${activeSessionFilterCount} 项启用`) : null, h('span', { className: 'cld-filter-caret', 'aria-hidden': true }, filterPanelVisible ? '▴' : '▾'),
                ),
              ),
            ),
            h('div', { id: 'cld-session-filter-drawer', className: 'cld-session-drawer', hidden: !filterPanelVisible },
              h('div', { className: 'cld-toolbar', role: 'group', 'aria-label': '筛选参与会话' },
                [['all', '全部', participants.length], ['enabled', '已启用', counts.enabled], ['source', '可发起', counts.source], ['target', '可承接', counts.target], ['observer', '观察', counts.observer]].map(([key, label, n]) =>
                  h('button', { key, type: 'button', className: `cld-chip${filter === key ? ' on' : ''}`, 'aria-pressed': filter === key, onClick: () => updateSessionView({ filter: key }) }, `${label} ${n}`)),
              ),
              h('div', { className: 'cld-session-filters', role: 'search', 'aria-label': '会话导航筛选，仅本地记忆不写入看板' },
                h('label', { className: 'cld-session-filter' }, '项目',
                  h('select', { className: 'cld-input', value: projectFilter, 'data-session-filter': 'project', 'aria-label': '按项目筛选会话', onChange: (e) => updateSessionView({ projectFilter: e.target.value }) },
                    h('option', { value: 'all' }, `全部项目（${participants.length}）`), projectOptions.map(([code, name]) => h('option', { key: code, value: code }, name)),
                  ),
                ),
                h('label', { className: 'cld-session-filter' }, '协作分组',
                  h('select', { className: 'cld-input', value: groupFilter, 'data-session-filter': 'group', 'aria-label': '按协作分组筛选会话', onChange: (e) => updateSessionView({ groupFilter: e.target.value }) },
                    h('option', { value: 'all' }, '全部分组'), groups.map((g) => h('option', { key: g.id, value: g.id }, g.name)),
                  ),
                ),
                h('label', { className: 'cld-session-filter grow' }, '搜索代号 / 标题 / 标签 / 职责 / 功能',
                  h('input', { className: 'cld-input', type: 'search', value: searchQuery, maxLength: 120, autoComplete: 'off', placeholder: '例如 P04、示例项目、审计…', 'data-session-filter': 'search', 'aria-label': '搜索会话代号、标题、标签、职责或功能', onChange: (e) => updateSessionView({ searchQuery: e.target.value }) }),
                ),
                h('div', { className: 'cld-session-filter-summary' },
                  h('span', null, `显示 ${visible.length} / ${participants.length}`),
                  h('button', { type: 'button', className: 'cld-btn sm', disabled: !sessionFiltersActive, 'data-session-reset': 'true', title: '清除项目、分组、搜索、类型筛选并展开全部分组；不修改看板数据', onClick: resetSessionView }, '↺ 重置全部'),
                ),
              ),
            ),
            h('div', { className: 'cld-panel-body' },
              visible.length === 0 ? h('div', { className: 'cld-empty' },
                h('div', { className: 'cld-empty-icon', 'aria-hidden': true }, h(BoardIcon, { size: 28 })),
                h('strong', null, participants.length === 0 ? '看板还没有参与会话' : '这个筛选下没有会话'),
                h('span', null, participants.length === 0 ? '从登记表挑一个已经参与派发的会话，或者手动添加临时执行会话、观察员；看板只记录关注名单，不会自动发起派发。' : '切回“全部”或添加新的参与会话。'),
                participants.length === 0 ? h('button', { type: 'button', className: 'cld-btn primary', onClick: () => setShowAdd(true) }, '＋ 添加第一个会话') : null,
              ) : h('div', { className: 'cld-session-groups' }, visibleGroups.flatMap(({ group: sessionGroup, items }) => {
                const isCollapsed = collapsedGroups.includes(sessionGroup.id);
                const targets = groupTargetCounts(sessionGroup);
                const observers = (sessionGroup.members || []).filter((m) => m.kind === 'observer').length;
                const executables = (sessionGroup.members || []).filter((m) => !!bindingByCode.get(String(m.code).toUpperCase())).length;
                return [
                  h('div', { key: 'group-head-' + sessionGroup.id, className: `cld-session-group-head${isCollapsed ? ' is-collapsed' : ''}`, 'data-session-group-head': sessionGroup.id, 'data-eligible-targets': targets.eligible, 'data-bound-targets': targets.bound, 'data-observers': observers },
                    h('button', { type: 'button', className: 'cld-collapse-toggle', 'aria-expanded': !isCollapsed, 'aria-controls': 'cld-session-group-' + sessionGroup.id, title: isCollapsed ? '展开分组' : '折叠分组', onClick: () => toggleGroupCollapsed(sessionGroup.id) },
                      `${isCollapsed ? '▸' : '▾'} ${sessionGroup.name}`, h('span', { className: 'cld-count' }, `显示 ${items.length} / 组内 ${sessionGroup.member_count ?? items.length}`)),
                    h('span', { className: 'cld-session-group-meta' }, `可执行目标 ${targets.eligible} · 已绑定 ${targets.bound} · 未绑定 ${targets.eligible - targets.bound} 已阻断`),
                    h('span', { className: 'cld-session-group-meta' }, `仅观察 ${observers} · 可执行 ${executables}`),
                  ),
                  isCollapsed ? null : h('div', { key: 'group-list-' + sessionGroup.id, id: 'cld-session-group-' + sessionGroup.id, className: 'cld-list' }, items.map((p) => {
                const isEditing = editing === p.id;
                const removing = confirmRemove === p.id;
                const stats = p.stats || {};
                const registeredBinding = p.source === 'registry' ? bindingByCode.get(String(p.code).toUpperCase()) : null;
                const membershipNames = projectMembershipNames(p);
                const declaredFunctions = Array.isArray(p.functions) ? p.functions : [];
                const hasSelfRegistration = p.self_registered === true && !!p.self_registration;
                const compactStatus = !p.enabled ? { tone: 'muted', text: '已暂停' }
                  : stats.active > 0 ? { tone: 'active', text: `在飞 ${stats.active}` }
                    : stats.stale > 0 ? { tone: 'warn', text: `陈旧 ${stats.stale}` }
                      : stats.host_verified > 0 && stats.last_state !== 'failed' ? { tone: 'ok', text: `Host 已验证 ${stats.host_verified}` }
                        : stats.failed > 0 ? { tone: 'bad', text: `失败 ${stats.failed}` }
                          : p.registered_status === 'link_only' ? { tone: 'muted', text: '仅观察' }
                            : registeredBinding && !registeredBinding.capability_bound ? { tone: 'muted', text: '未绑定' }
                              : stats.total > 0 ? { tone: 'neutral', text: STATE_LABELS[stats.last_state] || '已回流' }
                                : { tone: 'muted', text: p.kind === 'observer' ? '观察' : '暂无派发' };
                const compactRow = h('button', {
                  key: p.id, type: 'button', className: `cld-person cld-person-compact${p.enabled ? '' : ' off'}`, 'aria-haspopup': 'dialog', title: `${p.code} · ${p.title} — 点击查看详情`,
                  onClick: () => { setDetailSessionId(p.id); setEditing(null); setConfirmRemove(null); setPulseDetailId(null); },
                },
                  h('span', { className: `cld-compact-dot${p.enabled ? '' : ' off'}`, 'aria-hidden': true }),
                  h('span', { className: 'cld-compact-main' }, h('span', { className: 'cld-compact-code' }, p.code), h('span', { className: 'cld-compact-title' }, p.title)),
                  h('span', { className: 'cld-compact-side' }, h('span', { className: `cld-compact-status ${compactStatus.tone}` }, compactStatus.text), h('span', { className: 'cld-compact-open', 'aria-hidden': true }, '详情 ›')),
                );
                if (detailSessionId !== p.id) return compactRow;
                selectedSessionDetail = h('article', { key: p.id, className: `cld-person cld-person-detail${p.enabled ? '' : ' off'}` },
                  h('div', { className: `cld-avatar ${p.kind}`, 'aria-hidden': true }, String(p.code).split('-')[0].replace(/^P0?/, 'P').slice(0, 4)),
                  h('div', { className: 'cld-person-main' },
                    h('div', { className: 'cld-person-top' },
                      h('div', { style: { minWidth: 0 } },
                        h('div', { className: 'cld-person-title' }, p.title),
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '3px' } },
                          h('span', { className: 'cld-code' }, p.code),
                          h('span', { className: 'cld-project-membership', style: { color: 'var(--cld-muted)', fontSize: '11px' }, title: membershipNames.length > 1 ? `接入项目：${membershipNames.join(' / ')}` : undefined }, membershipNames.length ? `${membershipNames.length > 1 ? '多项目接入 · ' : ''}${membershipNames.join(' / ')}` : '未归属项目'),
                          stats.active > 0 ? h(Badge, { tone: 'active' }, `在飞 ${stats.active}`) : null,
                          stats.stale > 0 ? h(Badge, { tone: 'warn' }, `陈旧 ${stats.stale}`) : null,
                          stats.failed > 0 ? h(Badge, { tone: 'bad' }, `失败 ${stats.failed}`) : null,
                          stats.host_verified > 0 ? h(Badge, { tone: 'ok' }, `Host 已验证 ${stats.host_verified}`) : null,
                        ),
                        h('div', { className: 'cld-badges' },
                          h(Badge, { tone: 'source' }, KIND_LABELS[p.kind] || p.kind),
                          h(Badge, null, `分组 · ${p.group_name} / ${p.group_mode_label}`),
                          p.is_center ? h(Badge, { tone: 'ok' }, '★ 协同中心') : null,
                          hasSelfRegistration ? h(Badge, { tone: 'ok', title: '该会话自行声明的职责、功能与项目成员关系；仅展示，不授予执行/派发能力。' }, `自登记 · ${declaredFunctions.length} 项功能`) : h(Badge, { tone: 'neutral', title: '尚未发现该会话的自登记文件；当前仅显示存量元数据，不代替该会话声明职责。' }, '未自登记'),
                          p.registered_status === 'link_only' ? h(Badge, { tone: 'neutral', title: '登记表中标记为仅链接：只能作为观察员，不具备执行/派发能力，不计入可执行目标。现有手动观察员记录保留兼容，不修改数据。' }, '仅链接 · 仅观察 · 不可派发') : (p.source === 'registry' ? h(Badge, { tone: p.registered ? 'ok' : 'warn' }, p.registered ? '登记角色' : '登记项已移除') : h(Badge, null, '手动 / 临时 · 仅看板')),
                          registeredBinding && p.registered_status !== 'archived' ? h(Badge, { tone: registeredBinding.capability_bound ? 'ok' : 'warn', title: registeredBinding.capability_bound && registeredBinding.capability_envelope ? `运行方式 ${registeredBinding.capability_runtime_kind || 'legacy'} · 模型 ${registeredBinding.capability_envelope.provider ? registeredBinding.capability_envelope.provider + '/' : ''}${registeredBinding.capability_envelope.model || '—'} · 权限 ${registeredBinding.capability_envelope.permission_mode || registeredBinding.capability_envelope.profile || '—'}` : '尚未绑定受派能力信封' }, registeredBinding.capability_bound ? `受派能力 · 已绑定${registeredBinding.capability_runtime_kind === 'dsh-host-bound' ? ' · Host 原生' : ''}` : '受派能力 · 未绑定（不可派发）') : null,
                          p.registered_status === 'archived' ? h(Badge, { tone: 'warn' }, '已归档') : null,
                          (p.tags || []).map((tag) => h('span', { key: tag, className: 'cld-badge' }, '# ' + tag)),
                        ),
                        hasSelfRegistration ? h('div', { className: 'cld-self-reg', 'data-self-registered': p.code },
                          h('div', { className: 'cld-self-reg-title' }, `自登记职责与功能${p.display_name ? ' · ' + p.display_name : ''}`),
                          h('div', { className: 'cld-self-reg-duty' }, p.responsibility),
                          h('div', { className: 'cld-self-reg-functions' }, declaredFunctions.map((item, index) => h('span', { key: index, className: 'cld-badge' }, item))),
                          h('div', { className: 'cld-self-reg-meta' }, `自行申报于 ${formatClock(p.self_registration.updated_at)} · 仅职责声明，不改变角色、项目归属、能力绑定或派发权限`),
                        ) : h('div', { className: 'cld-self-reg-missing', 'data-self-register-missing': p.code }, '本会话尚未自登记职责与功能；请在自身会话中运行 session_self_register.py register（不由他人代填）。'),
                      ),
                      h('div', { className: 'cld-row-actions' },
                        h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, title: `查看 ${p.code} 所在协作分组、协同模式与上下文口径`, onClick: () => { const g = groups.find((x) => x.id === p.group_id); if (g) { setSelectedGroupId(g.id); setAddingGroup(false); } setView('collaboration'); } }, '◈ 分组'),
                        registeredBinding && p.registered_status !== 'archived' ? h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, title: `查看 ${p.code} 的受派能力信封、权限与 Host 执行态势`, onClick: () => setView('bindings') }, '⬡ 能力') : null,
                        h('button', { type: 'button', role: 'switch', 'aria-checked': p.enabled, 'aria-label': `${p.enabled ? '暂停关注' : '启用关注'} ${p.code}`, title: p.enabled ? '已启用关注，点击暂停' : '已暂停，点击启用', className: 'cld-switch', disabled: !!busy, onClick: () => toggle(p) }, h('span')),
                        h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy || removing, onClick: () => { setEditing(isEditing ? null : p.id); setConfirmRemove(null); }, 'aria-expanded': isEditing, 'aria-label': `编辑 ${p.code}` }, isEditing ? '收起' : '✎ 编辑'),
                        removing
                          ? h('span', { style: { display: 'inline-flex', gap: '4px' } }, h('button', { type: 'button', className: 'cld-btn sm danger', disabled: !!busy, onClick: () => remove(p) }, '确认移出'), h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => setConfirmRemove(null) }, '取消'))
                          : h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => { setConfirmRemove(p.id); setEditing(null); }, 'aria-label': `移出看板 ${p.code}` }, '移出'),
                      ),
                    ),
                    h('div', { className: 'cld-person-stats' },
                      stats.total === 0 ? h('span', null, '暂无派发记录') : null,
                      stats.as_source > 0 ? h('span', null, '发起 ', h('b', null, stats.as_source)) : null,
                      stats.as_target > 0 ? h('span', null, '承接 ', h('b', null, stats.as_target)) : null,
                      stats.as_temp_session > 0 ? h('span', null, '作为临时会话 ', h('b', null, stats.as_temp_session)) : null,
                      stats.host_total > 0 ? h('span', { title: `Host 原生执行 ${stats.host_total} 条：已验证 ${stats.host_verified}，失败 ${stats.host_failed}` }, 'Host 原生 ', h('b', null, `${stats.host_total} · 已验证 ${stats.host_verified}`)) : null,
                      stats.total > 0 ? h('span', { title: stats.last_state ? `最新状态：${STATE_LABELS[stats.last_state] || stats.last_state}` : '暂无派发记录' }, '最近活动 ', h('b', null, relativeTime(stats.last_at))) : null,
                    ),
                    p.boundary ? h('div', { style: { color: 'var(--cld-muted)', fontSize: '10.5px', marginTop: '5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: p.boundary }, '边界：' + p.boundary) : null,
                    p.note ? h('div', { className: 'cld-note' }, p.note) : null,
                    removing ? h('div', { className: 'cld-note', style: { borderLeftColor: 'var(--cld-warn)' } }, '只把这个会话从看板名单移出；不会删除 registry 角色、历史派发、回执或台账。') : null,
                    isEditing ? h(ParticipantEditor, { person: p, busy, groups, onCancel: () => setEditing(null), onSave: (values) => saveEdit(p, values) }) : null,
                  ),
                );
                return compactRow;
              })),
                ];
              })),
            ),
          ),
          h('aside', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 } },
            h('section', { className: 'cld-panel', 'aria-label': '历史派发脉搏' },
              h('div', { className: 'cld-panel-head' }, h('div', { className: 'cld-panel-title' }, '历史派发脉搏', h('span', { className: 'cld-count' }, legacyDispatches))),
              h('div', { className: 'cld-panel-body' },
                effectiveKeys.length ? h('div', null, effectiveKeys.map((key) => h('div', { key, className: 'cld-meter' },
                  h('span', { className: 'cld-meter-label' }, STATE_LABELS[key] || key),
                  h('div', { className: 'cld-meter-track' }, h('div', { className: `cld-meter-fill ${stateTone(key)}`, style: { width: `${Math.max(3, Math.round((effective[key] / maxEffective) * 100))}%` } })),
                  h('span', { className: 'cld-meter-value' }, effective[key]),
                ))) : h('div', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '还没有派发记录。'),
                h('div', { className: 'cld-divider' }),
                h('div', { className: 'cld-section-label' }, '回执与台账'),
                h('dl', { className: 'cld-kv' },
                  h('dt', null, 'JSON 回执可解析'), h('dd', null, `${state.receipts.json_valid} / ${state.receipts.json_total}`),
                  h('dt', null, '兼容 Markdown 回执'), h('dd', null, state.receipts.md_total),
                  h('dt', null, '完成但缺 .md 回执'), h('dd', { style: state.summary.done_without_receipt ? { color: 'var(--cld-warn)' } : undefined }, state.summary.done_without_receipt),
                  h('dt', null, '台账追加行'), h('dd', null, state.ledger.available ? state.ledger.total_rows : '不可用'),
                  h('dt', null, '台账 待回流 / 已升级'), h('dd', null, state.ledger.available ? `${state.ledger.by_category.waiting || 0} / ${state.ledger.by_category.escalated || 0}` : '—'),
                  h('dt', null, '请求队列 待处理 / 处理中'), h('dd', null, `${state.queue.inbox} / ${state.queue.processing}`),
                ),
                state.ledger.updated_at ? h('div', { style: { marginTop: '10px', color: 'var(--cld-muted)', fontSize: '10px' } }, `台账文件更新于 ${formatClock(state.ledger.updated_at)}（${relativeTime(state.ledger.updated_at)}）`) : null,
              ),
            ),
            h('section', { className: 'cld-panel', 'aria-label': '可加入的登记会话' },
              h('div', { className: 'cld-panel-head' }, h('div', { className: 'cld-panel-title' }, '可加入的登记会话', h('span', { className: 'cld-count' }, addableCount))),
              h('div', { className: 'cld-panel-body' },
                quickAdd.length ? h('div', { className: 'cld-quick', 'data-quick-add-group': selectedGroup ? selectedGroup.id : '' },
                  h('label', { className: 'cld-field', style: { marginBottom: '8px' } },
                    h('span', { className: 'cld-label' }, '快速添加到协作分组'),
                    h('select', { className: 'cld-input', value: selectedGroup ? selectedGroup.id : '', onChange: (e) => setSelectedGroupId(e.target.value), 'aria-label': '快速添加的目标协作分组' },
                      groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.name} · ${g.label}（${g.member_count} 人）`)),
                    ),
                  ),
                  quickAdd.map((r) => h('div', { key: r.code, className: 'cld-quick-row' },
                  h('div', null, h('div', { className: 'cld-quick-title', title: r.title }, r.title), h('div', { style: { display: 'flex', gap: '5px', alignItems: 'center', marginTop: '2px', flexWrap: 'wrap' } }, h('span', { className: 'cld-code' }, r.code), r.active ? h('span', { style: { fontSize: '10px', color: 'var(--cld-ok)' } }, '● 活跃') : null, r.capability_bound ? h(Badge, { tone: 'ok' }, '目标能力已绑定') : h(Badge, { tone: 'warn' }, '目标能力未绑定'))),
                  h('button', { type: 'button', className: 'cld-btn sm', disabled: !!busy || !selectedGroup, onClick: async () => { const g = selectedGroup; if (!g) return; await act({ action: 'add_registry', code: r.code, group_id: g.id }, `已把 ${r.code} 加入「${g.name}」`); }, 'aria-label': `快速添加 ${r.code} 到所选分组` }, '＋ 添加'),
                ))) : h('div', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '所有可执行的登记会话都已加入看板。'),
                h('div', { style: { marginTop: '9px', fontSize: '11px', color: 'var(--cld-muted)' } }, '也可手动添加临时执行会话或观察员。'),
              ),
            ),
          ),
        ),
        h('section', { className: 'cld-panel cld-context', 'aria-label': '上下文分级系统与台账堆积检查', 'data-view-group': 'context' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '上下文分级系统', h(Badge, { tone: 'source' }, 'L0 → L3'), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '台账堆积审计')),
            h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px' } }, '只读诊断 · 不删改历史 · 仅按驱动/长度机械分级'),
          ),
          h('div', { className: 'cld-panel-body' },
            h('div', { className: 'cld-context-grid' },
              h('div', { className: 'cld-levels' }, contextLevels.map((level) => {
                const stat = levelAudit[level.id] || { rows: 0, bytes: 0, share_percent: 0 };
                return h('div', { key: level.id, className: 'cld-level' },
                  h('span', { className: `cld-level-tag ${level.id}` }, level.id),
                  h('div', null,
                    h('div', { className: 'cld-level-name' }, level.name, h('span', { className: 'cld-level-policy' }, level.policy_label)),
                    h('div', { className: 'cld-level-contains' }, '包含：' + level.contains),
                    h('div', { className: 'cld-level-budget' }, '口径：' + level.budget),
                    h('div', { className: 'cld-level-budget', style: { color: 'var(--cld-text)' } }, `台账实测：${stat.rows} 行 · ${formatBytes(stat.bytes)} · 占全文 ${stat.share_percent}%`),
                  ),
                );
              })),
              h('div', { className: `cld-audit ${audit.assessment && audit.assessment.level === 'warning' ? 'warning' : audit.assessment && audit.assessment.level === 'ok' ? 'ok' : ''}` },
                h('div', { className: 'cld-audit-title' }, h('span', { className: 'cld-alert-dot' }), h('span', null, audit.assessment ? audit.assessment.headline : '暂无审计结果')),
                audit.available ? h('div', null,
                  h('div', { className: 'cld-stack', role: 'img', 'aria-label': '台账各上下文等级字节占比' },
                    ['L0', 'L1', 'L2', 'L3'].map((id) => {
                      const st = levelAudit[id] || { bytes: 0, share_percent: 0 };
                      return st.bytes > 0 ? h('span', { key: id, className: id, title: `${id} ${formatBytes(st.bytes)} (${st.share_percent}%)`, style: { width: `${Math.max(st.share_percent, 1.2)}%` } }) : null;
                    }),
                  ),
                  h('div', { className: 'cld-legend' }, ['L0', 'L1', 'L2', 'L3'].map((id) => {
                    const st = levelAudit[id] || { rows: 0, bytes: 0 };
                    const lv = contextLevels.find((x) => x.id === id);
                    return h('span', { key: id }, h('i', { className: id + 'c' }), `${id} ${lv ? lv.name : ''} ${st.rows} 行 / ${formatBytes(st.bytes)}`);
                  })),
                  h('div', { className: 'cld-audit-grid' },
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '台账总体积 / 追加行'), h('b', null, `${formatBytes(audit.bytes)} / ${audit.data_rows} 行`)),
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '备注列占台账字节'), h('b', null, `${audit.note_share_percent}%`)),
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '非必要上下文（L2+L3）'), h('b', { style: { color: audit.assessment && audit.assessment.level === 'warning' ? 'var(--cld-warn)' : undefined } }, `${audit.nonessential_rows} 行 / ${formatBytes(audit.nonessential_bytes)} · ${audit.nonessential_share_percent}%`)),
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '自动回声 L2 / 超长备注 L3'), h('b', null, `${levelAudit.L2 ? levelAudit.L2.rows : 0} 行 / ${levelAudit.L3 ? levelAudit.L3.rows : 0} 行`)),
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '单条备注平均 / 最长'), h('b', null, `${audit.avg_note_chars} / ${audit.max_note_chars} 字`)),
                    h('div', { className: 'cld-audit-stat' }, h('span', null, '重复备注行 / 追加模式'), h('b', null, `${audit.duplicate_note_rows} 行 / 仅追加`)),
                  ),
                  audit.assessment && audit.assessment.details && audit.assessment.details.length ? h('details', { open: true },
                    h('summary', null, '查看审计依据与处置口径'),
                    h('ul', null, audit.assessment.details.map((line, i) => h('li', { key: i }, line))),
                  ) : null,
                ) : h('div', { style: { marginTop: '9px', fontSize: '11px', color: 'var(--cld-muted)' } }, '未读取到可分析的台账文件；不会创建或改写台账。'),
              ),
            ),
          ),
        ),
        h('section', { className: 'cld-panel', style: { marginBottom: '14px' }, 'aria-label': '最近派发', 'data-view-group': 'execution' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '最近派发', h('span', { className: 'cld-count' }, state.recent_dispatches.length)),
            h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px' } }, '只读 · 不展示任务与回复原文'),
          ),
          state.recent_dispatches.length ? h('div', { className: 'cld-panel-body', style: { paddingTop: '13px' } },
            h('div', { className: 'cld-table-wrap' }, h('table', { className: 'cld-table' },
              h('thead', null, h('tr', null, ['临时代号', '链路', '引擎状态', '回执派生', '能力证明', '用时', '回执文件', '最近更新'].map((label) => h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, state.recent_dispatches.map((r) => h('tr', { key: r.serial },
                h('td', null, h('span', { className: 'cld-code', style: { color: 'var(--cld-text)' } }, r.code || '—')),
                h('td', null, h('span', { className: 'cld-route' }, h('span', null, r.from_code), h(ChevronArrow), h('span', null, r.to_code))),
                h('td', null, h(Badge, { tone: r.state === 'failed' ? 'bad' : r.state === 'done' ? 'ok' : r.state === 'dryrun' ? '' : 'active' }, STATE_LABELS[r.state] || r.state)),
                h('td', null, h(Badge, { tone: stateTone(r.effective_state) }, STATE_LABELS[r.effective_state] || r.effective_state)),
                h('td', null, r.capability_envelope_id
                  ? h(Badge, { tone: r.capability_attestation_ok ? 'ok' : 'bad' }, r.capability_attestation_ok ? '目标绑定 · 运行证明已验证' : '目标绑定 · 运行证明未通过')
                  : h(Badge, { tone: 'warn' }, 'legacy · 未绑定')),
                h('td', { style: { fontVariantNumeric: 'tabular-nums' } }, r.state === 'dryrun' ? '—' : duration(r.duration_seconds)),
                h('td', null, h('span', { className: 'cld-receipt-dots' },
                  h('span', { className: 'cld-dotmeta', title: r.receipt_md ? '兼容 Markdown 回执存在' : '缺少 Markdown 回执' }, h('span', { className: `cld-dot${r.receipt_md ? ' on' : ''}` }), '.md'),
                  h('span', { className: 'cld-dotmeta', title: r.receipt_json ? (r.receipt_json_valid ? '结构化 JSON 可解析' : '结构化 JSON 无效') : '没有结构化 JSON 回执' }, h('span', { className: `cld-dot${!r.receipt_json ? '' : r.receipt_json_valid ? ' on' : ' bad'}` }), '.json'),
                )),
                h('td', { title: formatClock(r.updated_at) }, relativeTime(r.updated_at || r.created_at)),
              ))),
          ))) : h('div', { className: 'cld-empty', style: { padding: '24px 12px' } }, h('strong', null, '还没有派发记录'), h('span', null, bindingBlocked ? '当前受派能力未绑定、真实派发已阻断；未来只有按目标能力信封通过准入的派发才会形成新记录。' : '下一次按目标能力信封通过准入的派发后，这里会出现状态、回执、能力证明与耗时。')),
        ),
        selectedPulse ? h('div', { className: 'cld-modal-layer', 'data-group-modal': selectedPulse.group.id },
          h('div', { className: 'cld-modal-backdrop', onClick: closeDetailPanels, 'aria-hidden': true }),
          h('section', { className: `cld-modal cld-group-modal tone-${selectedPulse.tone}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cld-group-modal-title' },
            h('div', { className: 'cld-modal-head' },
              h('div', { className: 'cld-modal-heading' },
                h('div', { className: 'cld-modal-kicker' }, `${selectedPulse.group.name.split(' · ')[0]} · 分组详情`),
                h('h3', { className: 'cld-modal-title', id: 'cld-group-modal-title' }, selectedPulse.group.name.split(' · ').slice(1).join(' · ') || selectedPulse.group.name),
              ),
              h('button', { type: 'button', className: 'cld-btn sm ghost cld-modal-close', onClick: closeDetailPanels, 'aria-label': '关闭分组详情', autoFocus: true }, '关闭 ×'),
            ),
            h('div', { className: 'cld-modal-body' },
              h('div', { className: 'cld-detail-state' },
                h('span', { className: `cld-pulse-status ${selectedPulse.tone}` }, h('span', { className: 'cld-pulse-status-dot', 'aria-hidden': true }), selectedPulse.statusText),
                h('span', null, selectedPulse.group.label),
                h('span', null, selectedPulse.group.center_code ? `★ 中心 ${selectedPulse.group.center_code}` : '无固定中心'),
                h('span', null, `${selectedPulse.group.member_count} 名成员 · ${selectedPulse.group.enabled_count} 已启用`),
              ),
              h('div', { className: 'cld-pulse-counts cld-detail-kpis', 'aria-label': '近期可见记录状态分布' },
                h('span', { className: 'cld-pulse-count' }, h('b', null, selectedPulse.events.length), ' 往来'),
                h('span', { className: `cld-pulse-count${selectedPulse.toneCounts.verified ? ' ok' : ''}` }, h('b', null, selectedPulse.toneCounts.verified), ' 已验证'),
                h('span', { className: `cld-pulse-count${selectedPulse.toneCounts.returned ? ' warn' : ''}` }, h('b', null, selectedPulse.toneCounts.returned), ' 待核验'),
                h('span', { className: `cld-pulse-count${selectedPulse.toneCounts.failed ? ' bad' : ''}` }, h('b', null, selectedPulse.toneCounts.failed), ' 失败'),
              ),
              h('div', { className: 'cld-detail-section-head' },
                h('h4', null, '最近可见派发往来'), h('span', { className: 'cld-count' }, selectedPulse.events.length),
              ),
              selectedPulse.events.length ? h('div', { className: 'cld-detail-events' },
                [...selectedPulse.events].sort((a, b) => pulseEventAt(b) - pulseEventAt(a)).map((event) => {
                  const effectiveState = event.effective_state || event.state;
                  const eventTone = event.verified || effectiveState === 'verified' ? 'ok' : effectiveState === 'failed' || event.state === 'failed' ? 'bad' : effectiveState === 'returned_unverified' || effectiveState === 'done_without_receipt' ? 'warn' : effectiveState === 'dryrun' ? 'neutral' : 'active';
                  const eventLabel = event.verified || effectiveState === 'verified' ? '已验证' : effectiveState === 'failed' || event.state === 'failed' ? `失败${event.error_code ? ' · ' + event.error_code : ''}` : effectiveState === 'returned_unverified' ? '已回流 · 待核验' : effectiveState === 'done_without_receipt' ? '完成但缺回执' : STATE_LABELS[effectiveState] || effectiveState;
                  return h('div', { key: `${event.runtime}-${event.serial}`, className: 'cld-detail-event' },
                    h('div', { className: 'cld-detail-event-main' },
                      h('span', { className: 'cld-pulse-route' }, h('span', { className: 'cld-pulse-code' }, event.from_code), h('span', { className: 'cld-pulse-arrow', 'aria-hidden': true }, '→'), h('span', { className: 'cld-pulse-code' }, event.to_code)),
                      h('span', { className: `cld-pulse-origin ${event.runtime}` }, event.runtime === 'host' ? 'Host 原生' : '旧路由'),
                    ),
                    h('div', { className: 'cld-detail-event-meta' }, h('span', { className: `cld-detail-event-state ${eventTone}` }, eventLabel), h('span', null, relativeTime(pulseEventAt(event)))),
                  );
                }),
              ) : h('div', { className: 'cld-detail-empty' }, selectedPulse.onlyObservers ? '该组当前只有观察员，未参与派发。' : '当前可见范围内暂无派发往来。'),
              h('div', { className: 'cld-detail-readiness' },
                h('span', null, `可执行目标 ${selectedPulse.targets.eligible} · 已绑定 ${selectedPulse.targets.bound}${selectedPulse.targets.eligible > selectedPulse.targets.bound ? ` · 阻断 ${selectedPulse.targets.eligible - selectedPulse.targets.bound}` : ''}`),
                h('span', null, selectedPulse.onlyObservers ? '仅观察成员 · 不参与派发' : `可执行成员 ${selectedPulse.members.filter((m) => m.kind !== 'observer').length}`),
              ),
              h('p', { className: 'cld-modal-note' }, `只读口径：旧路由账本最近 ${(state.recent_dispatches || []).length} 条（总 ${legacyDispatches} 条） + Host 原生脱敏账本 ${hostRows.length} 条；每行对本组只计一次，不含消息正文或全历史。`),
            ),
            h('div', { className: 'cld-modal-actions cld-modal-foot' },
              h('button', { type: 'button', className: 'cld-btn sm primary', 'data-group-focus': selectedPulse.group.id, onClick: () => { const id = selectedPulse.group.id; closeDetailPanels(); focusGroupFromPulse(id); } }, groupFilter === selectedPulse.group.id ? '已聚焦 · 回到本组会话' : '聚焦本组会话 →'),
              h('button', { type: 'button', className: 'cld-btn sm ghost', onClick: closeDetailPanels }, '关闭'),
            ),
          ),
        ) : null,
        selectedSessionDetail ? h('div', { className: 'cld-modal-layer', 'data-session-modal': selectedDetailPerson ? selectedDetailPerson.code : '' },
          h('div', { className: 'cld-modal-backdrop', onClick: closeDetailPanels, 'aria-hidden': true }),
          h('section', { className: 'cld-modal cld-session-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cld-session-modal-title' },
            h('div', { className: 'cld-modal-head' },
              h('div', { className: 'cld-modal-heading' },
                h('div', { className: 'cld-modal-kicker' }, '按需查看 · 仅展开当前会话'),
                h('h3', { className: 'cld-modal-title', id: 'cld-session-modal-title' }, `会话详情${selectedDetailPerson ? ' · ' + selectedDetailPerson.code : ''}`),
              ),
              h('button', { type: 'button', className: 'cld-btn sm ghost cld-modal-close', onClick: closeDetailPanels, 'aria-label': '关闭会话详情', autoFocus: true }, '关闭 ×'),
            ),
            h('div', { className: 'cld-modal-body cld-session-detail-wrap cld-sessions-panel' }, selectedSessionDetail),
          ),
        ) : null,
        h('footer', { className: 'cld-foot' },
          h('span', null, h('b', null, '数据来源：'), 'registry.json / roles.json（只读）、router.db（只读历史）、host_bound_dispatches.db（只读 Host 执行）、registry/receipts 与 host-bound-receipts（只读）、链式启动台账（只读）'),
          h('span', null, h('b', null, '编辑边界：'), `仅维护独立文件 ${state.board.file} 的参与名单；不改角色、授权、派发记录或台账`),
          h('span', null, h('b', null, '隐私：'), '不展示任务正文、模型回复、密钥、配对/控制端点内容或子会话内部 ID；Host 执行仅展示脱敏运行证明元数据'),
        ),
      ));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 30, label: () => '链式启动',
        }, BoardIcon));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: PANEL_ID,
        }, Dashboard));
      },
    };
  },
});
