window.__ModuleLoader__.load({
  id: '@local/dsh-chain-launch',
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
      dryrun: '试运行',
      unknown: '未知',
    };
    const KIND_OPTIONS = Object.keys(KIND_LABELS);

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

    const CSS = `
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
        background:
          radial-gradient(1100px 420px at 92% -12%, color-mix(in srgb, var(--cld-brand) 12%, transparent), transparent 65%),
          var(--cld-bg);
        font-family: inherit;
        font-size: 13px;
        line-height: 1.5;
      }
      .cld-root *, .cld-root *::before, .cld-root *::after { box-sizing: border-box; }
      .cld-root button, .cld-root input, .cld-root select, .cld-root textarea { font: inherit; color: inherit; }
      .cld-root button { cursor: pointer; }
      .cld-root button:disabled { opacity: .5; cursor: default; }
      .cld-shell { max-width: 1480px; margin: 0 auto; padding: 28px clamp(16px, 3vw, 40px) 40px; }
      .cld-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin-bottom: 22px; }
      .cld-eyebrow { display: flex; align-items: center; gap: 8px; font-size: 10px; letter-spacing: .18em; font-weight: 700; color: var(--cld-brand); text-transform: uppercase; margin-bottom: 8px; }
      .cld-eyebrow::before { content: ''; width: 18px; height: 2px; border-radius: 2px; background: var(--cld-brand); }
      .cld-title { margin: 0; font-size: clamp(24px, 2.5vw, 34px); line-height: 1.15; letter-spacing: -.025em; font-weight: 750; }
      .cld-subtitle { margin: 8px 0 0; color: var(--cld-muted); max-width: 720px; font-size: 13px; }
      .cld-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding-top: 6px; }
      .cld-btn { border: 1px solid var(--cld-border-strong); background: var(--cld-surface); border-radius: 10px; padding: 8px 13px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-weight: 600; white-space: nowrap; transition: transform .12s ease, background .12s ease, border-color .12s ease; }
      .cld-btn:hover { border-color: color-mix(in srgb, var(--cld-brand) 55%, var(--cld-border-strong)); background: color-mix(in srgb, var(--cld-brand) 7%, var(--cld-surface)); }
      .cld-btn:active { transform: translateY(1px); }
      .cld-btn.primary { background: var(--cld-brand); border-color: var(--cld-brand); color: var(--dsw-alias-bg-base); }
      .cld-btn.primary:hover { background: color-mix(in srgb, var(--cld-brand) 84%, var(--cld-text)); }
      .cld-btn.ghost { background: transparent; border-color: transparent; color: var(--cld-muted); }
      .cld-btn.ghost:hover { color: var(--cld-text); background: var(--cld-surface-2); border-color: var(--cld-border); }
      .cld-btn.danger { color: var(--cld-bad); border-color: color-mix(in srgb, var(--cld-bad) 40%, var(--cld-border)); background: color-mix(in srgb, var(--cld-bad) 7%, var(--cld-surface)); }
      .cld-btn.sm { padding: 4px 9px; border-radius: 8px; font-size: 11px; }
      .cld-btn.icon { width: 30px; height: 30px; padding: 0; border-radius: 8px; }
      .cld-live { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; color: var(--cld-muted); font-size: 11px; white-space: nowrap; }
      .cld-live-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cld-ok); box-shadow: 0 0 0 4px color-mix(in srgb, var(--cld-ok) 16%, transparent); }
      .cld-live-dot.loading { background: var(--cld-warn); box-shadow: 0 0 0 4px color-mix(in srgb, var(--cld-warn) 16%, transparent); animation: cld-pulse 1.2s ease-in-out infinite; }
      @keyframes cld-pulse { 50% { opacity: .4; } }
      @keyframes cld-enter { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: none; } }
      .cld-alert { display: flex; gap: 10px; align-items: flex-start; border: 1px solid color-mix(in srgb, var(--cld-bad) 40%, var(--cld-border)); background: color-mix(in srgb, var(--cld-bad) 8%, var(--cld-surface)); border-radius: 12px; padding: 10px 13px; margin-bottom: 14px; }
      .cld-alert.warn { border-color: color-mix(in srgb, var(--cld-warn) 38%, var(--cld-border)); background: color-mix(in srgb, var(--cld-warn) 9%, var(--cld-surface)); }
      .cld-alert-title { font-weight: 700; margin-bottom: 2px; }
      .cld-alert-body { color: var(--cld-muted); font-size: 12px; flex: 1; }
      .cld-toast { position: sticky; top: 10px; z-index: 5; float: right; border: 1px solid color-mix(in srgb, var(--cld-ok) 45%, var(--cld-border)); background: var(--cld-surface); box-shadow: 0 10px 30px color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent); border-radius: 10px; padding: 9px 13px; margin-bottom: 8px; font-weight: 600; }
      .cld-metrics { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 16px; }
      .cld-metric { position: relative; overflow: hidden; border: 1px solid var(--cld-border); border-radius: 15px; background: var(--cld-surface); padding: 15px 16px 14px; min-height: 112px; }
      .cld-metric::after { content: ''; position: absolute; right: -22px; top: -28px; width: 92px; height: 92px; border-radius: 50%; background: color-mix(in srgb, var(--cld-accent, var(--cld-brand)) 10%, transparent); }
      .cld-metric-top { display: flex; align-items: center; justify-content: space-between; color: var(--cld-muted); font-size: 12px; font-weight: 600; }
      .cld-metric-glyph { color: var(--cld-accent, var(--cld-brand)); font-size: 16px; opacity: .9; }
      .cld-metric-value { font-size: 29px; line-height: 1.1; font-weight: 750; letter-spacing: -.03em; margin: 8px 0 5px; font-variant-numeric: tabular-nums; }
      .cld-metric-sub { color: var(--cld-muted); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cld-grid { display: grid; grid-template-columns: minmax(0, 1.72fr) minmax(285px, .9fr); gap: 16px; align-items: start; margin-bottom: 16px; }
      .cld-grid > .cld-panel { align-self: start; height: fit-content; }
      .cld-panel { border: 1px solid var(--cld-border); border-radius: 16px; background: color-mix(in srgb, var(--cld-surface) 92%, transparent); overflow: hidden; animation: cld-enter .22s ease both; }
      .cld-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 15px 17px 13px; border-bottom: 1px solid var(--cld-border); flex-wrap: wrap; }
      .cld-panel-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 750; }
      .cld-count { display: inline-flex; min-width: 22px; height: 21px; padding: 0 7px; align-items: center; justify-content: center; border-radius: 999px; background: var(--cld-surface-2); color: var(--cld-muted); font-size: 11px; font-weight: 700; }
      .cld-panel-body { padding: 15px 17px 17px; }
      .cld-toolbar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
      .cld-chip { border: 1px solid transparent; background: transparent; color: var(--cld-muted); border-radius: 999px; padding: 4px 10px; font-size: 11px; font-weight: 600; }
      .cld-chip:hover { background: var(--cld-surface-2); color: var(--cld-text); }
      .cld-chip.on { background: color-mix(in srgb, var(--cld-brand) 12%, transparent); border-color: color-mix(in srgb, var(--cld-brand) 28%, transparent); color: var(--cld-brand); }
      .cld-list { display: flex; flex-direction: column; gap: 9px; }
      .cld-person { display: flex; gap: 12px; align-items: flex-start; border: 1px solid var(--cld-border); border-radius: 13px; background: var(--cld-surface); padding: 12px 12px 11px; transition: border-color .14s ease, background .14s ease; }
      .cld-person:hover { border-color: var(--cld-border-strong); }
      .cld-person.off { opacity: .58; }
      .cld-avatar { flex: 0 0 auto; width: 38px; height: 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 800; letter-spacing: -.02em; background: color-mix(in srgb, var(--cld-brand) 15%, var(--cld-surface-2)); color: var(--cld-brand); border: 1px solid color-mix(in srgb, var(--cld-brand) 25%, var(--cld-border)); }
      .cld-avatar.source { background: color-mix(in srgb, var(--cld-ok) 14%, var(--cld-surface-2)); color: var(--cld-ok); border-color: color-mix(in srgb, var(--cld-ok) 28%, var(--cld-border)); }
      .cld-avatar.target { background: color-mix(in srgb, var(--cld-warn) 15%, var(--cld-surface-2)); color: var(--cld-warn); border-color: color-mix(in srgb, var(--cld-warn) 30%, var(--cld-border)); }
      .cld-avatar.observer { background: var(--cld-surface-2); color: var(--cld-muted); border-color: var(--cld-border); }
      .cld-person-main { min-width: 0; flex: 1; }
      .cld-person-top { display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; }
      .cld-person-title { font-size: 13px; font-weight: 700; line-height: 1.35; overflow-wrap: anywhere; }
      .cld-pool-card .cld-person-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .cld-code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; letter-spacing: .01em; color: var(--cld-muted); }
      .cld-badges { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 5px; align-items: center; }
      .cld-badge { display: inline-flex; align-items: center; gap: 4px; border-radius: 6px; padding: 2px 6px; font-size: 10px; font-weight: 650; border: 1px solid var(--cld-border); background: var(--cld-surface-2); color: var(--cld-muted); white-space: nowrap; }
      .cld-badge.source { color: var(--cld-brand); border-color: color-mix(in srgb, var(--cld-brand) 28%, var(--cld-border)); background: color-mix(in srgb, var(--cld-brand) 8%, transparent); }
      .cld-badge.ok { color: var(--cld-ok); border-color: color-mix(in srgb, var(--cld-ok) 32%, var(--cld-border)); background: color-mix(in srgb, var(--cld-ok) 8%, transparent); }
      .cld-badge.warn { color: var(--cld-warn); border-color: color-mix(in srgb, var(--cld-warn) 32%, var(--cld-border)); background: color-mix(in srgb, var(--cld-warn) 8%, transparent); }
      .cld-badge.bad { color: var(--cld-bad); border-color: color-mix(in srgb, var(--cld-bad) 32%, var(--cld-border)); background: color-mix(in srgb, var(--cld-bad) 8%, transparent); }
      .cld-badge.active { color: var(--cld-brand); border-color: color-mix(in srgb, var(--cld-brand) 30%, var(--cld-border)); background: color-mix(in srgb, var(--cld-brand) 8%, transparent); }
      .cld-person-stats { display: flex; gap: 6px 14px; flex-wrap: wrap; margin-top: 8px; color: var(--cld-muted); font-size: 11px; }
      .cld-person-stats b { color: var(--cld-text); font-weight: 700; font-variant-numeric: tabular-nums; }
      .cld-note { margin: 8px 0 0; padding: 7px 9px; border-radius: 8px; background: var(--cld-surface-2); color: var(--cld-muted); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; border-left: 2px solid var(--cld-border-strong); }
      .cld-row-actions { display: flex; gap: 5px; align-items: center; flex: 0 0 auto; }
      .cld-switch { width: 32px; height: 19px; border-radius: 999px; border: 1px solid var(--cld-border-strong); background: var(--cld-surface-2); padding: 2px; display: inline-flex; align-items: center; transition: background .15s ease; }
      .cld-switch > span { width: 13px; height: 13px; border-radius: 50%; background: var(--cld-muted); transform: translateX(0); transition: transform .15s ease, background .15s ease; }
      .cld-switch[aria-checked="true"] { background: var(--cld-brand); border-color: var(--cld-brand); justify-content: flex-end; }
      .cld-switch[aria-checked="true"] > span { background: var(--cld-bg); }
      .cld-edit { margin-top: 10px; border-top: 1px dashed var(--cld-border-strong); padding-top: 10px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .cld-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .cld-field.wide { grid-column: 1 / -1; }
      .cld-label { font-size: 10px; font-weight: 700; color: var(--cld-muted); letter-spacing: .04em; }
      .cld-input { width: 100%; border: 1px solid var(--cld-border-strong); background: var(--cld-bg); border-radius: 8px; padding: 6px 8px; outline: none; font-size: 12px; }
      .cld-input:focus { border-color: var(--cld-brand); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 16%, transparent); }
      textarea.cld-input { min-height: 58px; resize: vertical; }
      select.cld-input { height: 31px; }
      .cld-edit-actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 6px; }
      .cld-empty { text-align: center; padding: 32px 14px 30px; color: var(--cld-muted); }
      .cld-empty-icon { width: 54px; height: 54px; border-radius: 16px; margin: 0 auto 11px; display: flex; align-items: center; justify-content: center; color: var(--cld-brand); background: color-mix(in srgb, var(--cld-brand) 9%, var(--cld-surface-2)); border: 1px solid color-mix(in srgb, var(--cld-brand) 22%, var(--cld-border)); }
      .cld-empty strong { display: block; color: var(--cld-text); font-size: 14px; margin-bottom: 4px; }
      .cld-empty span { display: block; max-width: 360px; margin: 0 auto 13px; font-size: 12px; }
      .cld-section-label { font-size: 10px; font-weight: 750; letter-spacing: .1em; color: var(--cld-muted); text-transform: uppercase; margin: 2px 0 9px; }
      .cld-meter { display: flex; align-items: center; gap: 8px; margin: 7px 0; font-size: 11px; }
      .cld-meter-label { width: 110px; flex: 0 0 auto; color: var(--cld-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cld-meter-track { flex: 1; height: 6px; background: var(--cld-surface-2); border-radius: 99px; overflow: hidden; }
      .cld-meter-fill { height: 100%; border-radius: inherit; background: var(--cld-brand); min-width: 2px; }
      .cld-meter-fill.ok { background: var(--cld-ok); }
      .cld-meter-fill.warn { background: var(--cld-warn); }
      .cld-meter-fill.bad { background: var(--cld-bad); }
      .cld-meter-fill.neutral { background: var(--cld-idle); }
      .cld-meter-value { width: 28px; text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
      .cld-divider { height: 1px; background: var(--cld-border); margin: 15px 0; }
      .cld-kv { display: grid; grid-template-columns: 1fr auto; gap: 6px 10px; font-size: 11px; }
      .cld-kv dt { color: var(--cld-muted); }
      .cld-kv dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; }
      .cld-quick { display: flex; flex-direction: column; gap: 6px; }
      .cld-quick-row { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border: 1px solid var(--cld-border); border-radius: 9px; background: var(--cld-surface); }
      .cld-quick-row > div { min-width: 0; flex: 1; }
      .cld-quick-title { font-size: 11px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cld-table-wrap { overflow-x: auto; }
      .cld-table { width: 100%; border-collapse: collapse; font-size: 11px; }
      .cld-table th { text-align: left; color: var(--cld-muted); font-size: 10px; letter-spacing: .05em; font-weight: 700; padding: 0 10px 9px; white-space: nowrap; }
      .cld-table td { padding: 9px 10px; border-top: 1px solid var(--cld-border); vertical-align: middle; white-space: nowrap; }
      .cld-table tr:hover td { background: color-mix(in srgb, var(--cld-brand) 4%, transparent); }
      .cld-route { display: inline-flex; align-items: center; gap: 5px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
      .cld-arrow { color: var(--cld-brand); }
      .cld-receipt-dots { display: inline-flex; gap: 4px; align-items: center; }
      .cld-dotmeta { display: inline-flex; align-items: center; gap: 4px; }
      .cld-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--cld-idle); }
      .cld-dot.on { background: var(--cld-ok); }
      .cld-dot.bad { background: var(--cld-bad); }
      .cld-add { margin-bottom: 16px; border-color: color-mix(in srgb, var(--cld-brand) 30%, var(--cld-border)); animation: cld-enter .2s ease both; }
      .cld-tabs { display: inline-flex; background: var(--cld-surface-2); border: 1px solid var(--cld-border); border-radius: 9px; padding: 2px; gap: 2px; }
      .cld-tab { border: 0; background: transparent; border-radius: 7px; padding: 5px 12px; font-size: 11px; font-weight: 650; color: var(--cld-muted); }
      .cld-tab.on { background: var(--cld-surface); color: var(--cld-text); box-shadow: 0 1px 3px color-mix(in srgb, var(--cld-bg) 40%, transparent); }
      .cld-search { max-width: 300px; }
      .cld-pool-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(245px, 1fr)); gap: 8px; margin-top: 11px; }
      .cld-pool-card { display: flex; align-items: flex-start; gap: 9px; border: 1px solid var(--cld-border); background: var(--cld-surface); border-radius: 11px; padding: 9px 10px; }
      .cld-pool-card > div { flex: 1; min-width: 0; }
      .cld-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 11px; }
      .cld-form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; align-items: center; }
      .cld-foot { color: var(--cld-muted); font-size: 11px; display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 2px 2px 0; }
      .cld-foot b { color: var(--cld-text); font-weight: 650; }
      .cld-collab, .cld-context { margin-bottom: 16px; }
      .cld-new-group { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 11px; padding: 9px 10px; border-radius: 10px; border: 1px dashed color-mix(in srgb, var(--cld-brand) 40%, var(--cld-border)); background: color-mix(in srgb, var(--cld-brand) 5%, var(--cld-surface)); }
      .cld-new-group .cld-input { flex: 0 1 290px; }
      .cld-group-tabs { display: flex; gap: 7px; flex-wrap: wrap; margin-bottom: 12px; }
      .cld-group-tab { appearance: none; text-align: left; border: 1px solid var(--cld-border); background: var(--cld-surface); border-radius: 11px; padding: 8px 11px; min-width: 155px; display: flex; flex-direction: column; gap: 2px; transition: border-color .14s ease, background .14s ease; position: relative; }
      .cld-group-tab:hover { border-color: color-mix(in srgb, var(--cld-brand) 45%, var(--cld-border)); }
      .cld-group-tab.on { border-color: var(--cld-brand); background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 11%, transparent); }
      .cld-group-tab-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .cld-group-tab-name { font-size: 12px; font-weight: 750; overflow-wrap: anywhere; }
      .cld-group-tab-meta { font-size: 10px; color: var(--cld-muted); }
      .cld-group-tab-mode { display: inline-flex; align-items: center; gap: 5px; font-size: 10px; font-weight: 650; color: var(--cld-muted); margin-top: 2px; }
      .cld-group-tab.on .cld-group-tab-mode { color: var(--cld-brand); }
      .cld-group-warn-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--cld-warn); flex: 0 0 auto; box-shadow: 0 0 0 3px color-mix(in srgb, var(--cld-warn) 16%, transparent); }
      .cld-group-ok-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--cld-ok); flex: 0 0 auto; }
      .cld-mode-dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .8; }
      .cld-mode-dot.need { background: var(--cld-brand); }
      .cld-group-detail { border: 1px solid var(--cld-border); border-radius: 12px; padding: 12px 13px; background: color-mix(in srgb, var(--cld-surface) 72%, transparent); animation: cld-enter .18s ease both; }
      .cld-group-title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 9px; }
      .cld-group-rename { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
      .cld-group-rename .cld-input { width: 260px; max-width: 100%; }
      .cld-group-members { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; margin-bottom: 11px; }
      .cld-member-chip { display: inline-flex; align-items: center; gap: 4px; border-radius: 999px; padding: 3px 8px; border: 1px solid var(--cld-border); background: var(--cld-surface-2); font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 10px; color: var(--cld-text); white-space: nowrap; }
      .cld-member-chip.center { border-color: color-mix(in srgb, var(--cld-brand) 42%, var(--cld-border)); color: var(--cld-brand); background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface)); font-weight: 700; }
      .cld-member-chip.off { opacity: .55; text-decoration: line-through; }
      .cld-group-empty-hint { margin-bottom: 11px; padding: 8px 10px; border-radius: 9px; border: 1px dashed var(--cld-border-strong); color: var(--cld-muted); font-size: 11px; line-height: 1.6; }
      .cld-mode-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 9px; }
      .cld-mode-card { appearance: none; text-align: left; border: 1px solid var(--cld-border); background: var(--cld-surface); border-radius: 12px; padding: 11px 12px; display: flex; flex-direction: column; gap: 3px; transition: border-color .14s ease, background .14s ease, transform .12s ease; }
      .cld-mode-card:hover { border-color: color-mix(in srgb, var(--cld-brand) 45%, var(--cld-border)); transform: translateY(-1px); }
      .cld-mode-card.on { border-color: var(--cld-brand); background: color-mix(in srgb, var(--cld-brand) 8%, var(--cld-surface)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--cld-brand) 12%, transparent); }
      .cld-mode-top { display: flex; align-items: center; gap: 8px; }
      .cld-mode-glyph { color: var(--cld-muted); display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; }
      .cld-mode-card.on .cld-mode-glyph { color: var(--cld-brand); }
      .cld-mode-name { font-size: 12px; font-weight: 750; }
      .cld-mode-tagline { font-size: 10.5px; color: var(--cld-muted); }
      .cld-mode-radio { margin-left: auto; width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid var(--cld-border-strong); flex: 0 0 auto; background: transparent; }
      .cld-mode-card.on .cld-mode-radio { border-color: var(--cld-brand); background: radial-gradient(circle at center, var(--cld-brand) 0 40%, transparent 44%); }
      .cld-mode-desc { margin: 11px 0 0; padding: 9px 11px; border-radius: 9px; background: var(--cld-surface-2); color: var(--cld-muted); font-size: 11px; line-height: 1.65; }
      .cld-collab-foot { display: grid; grid-template-columns: minmax(240px, .9fr) minmax(0, 1.25fr); gap: 16px; margin-top: 12px; border-top: 1px solid var(--cld-border); padding-top: 13px; align-items: start; }
      .cld-center-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .cld-center-line select { max-width: 260px; min-width: 145px; flex: 1; }
      .cld-collab-warning { margin-top: 7px; padding: 6px 8px; border-radius: 8px; background: color-mix(in srgb, var(--cld-warn) 10%, var(--cld-surface)); border: 1px solid color-mix(in srgb, var(--cld-warn) 30%, var(--cld-border)); color: var(--cld-warn); font-size: 11px; }
      .cld-policy-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
      .cld-policy-item { border: 1px solid var(--cld-border); border-radius: 9px; padding: 7px 8px; background: var(--cld-surface); min-width: 0; }
      .cld-policy-label { font-size: 9px; font-weight: 750; letter-spacing: .06em; color: var(--cld-muted); margin-bottom: 3px; }
      .cld-policy-value { font-size: 11px; font-weight: 600; overflow-wrap: anywhere; }
      .cld-context-policy { margin-top: 8px; display: flex; gap: 6px; align-items: flex-start; flex-wrap: wrap; color: var(--cld-muted); font-size: 11px; }
      .cld-level-tag { display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px; border-radius: 5px; font-weight: 750; font-size: 10px; border: 1px solid var(--cld-border); background: var(--cld-surface-2); white-space: nowrap; }
      .cld-level-tag.L0 { color: var(--cld-brand); }
      .cld-level-tag.L1 { color: var(--cld-ok); }
      .cld-level-tag.L2 { color: var(--cld-warn); }
      .cld-level-tag.L3 { color: var(--cld-bad); }
      .cld-context-grid { display: grid; grid-template-columns: minmax(0, 1.06fr) minmax(0, .94fr); gap: 18px; align-items: start; }
      .cld-levels { display: flex; flex-direction: column; gap: 7px; }
      .cld-level { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 9px; padding: 9px 10px; border: 1px solid var(--cld-border); border-radius: 10px; background: var(--cld-surface); }
      .cld-level-name { font-size: 12px; font-weight: 700; display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
      .cld-level-policy { font-size: 10px; font-weight: 650; color: var(--cld-muted); }
      .cld-level-contains { font-size: 11px; color: var(--cld-muted); margin-top: 2px; }
      .cld-level-budget { font-size: 10px; color: var(--cld-muted); margin-top: 3px; opacity: .9; }
      .cld-audit { border: 1px solid var(--cld-border); border-radius: 12px; background: var(--cld-surface); padding: 12px 13px; }
      .cld-audit.warning { border-color: color-mix(in srgb, var(--cld-warn) 40%, var(--cld-border)); }
      .cld-audit.ok { border-color: color-mix(in srgb, var(--cld-ok) 35%, var(--cld-border)); }
      .cld-audit-title { display: flex; gap: 7px; align-items: flex-start; font-size: 12px; font-weight: 750; line-height: 1.5; }
      .cld-audit-title .cld-alert-dot { flex: 0 0 auto; margin-top: 5px; width: 8px; height: 8px; border-radius: 50%; background: var(--cld-warn); }
      .cld-audit.ok .cld-alert-dot { background: var(--cld-ok); }
      .cld-stack { display: flex; height: 10px; border-radius: 99px; overflow: hidden; background: var(--cld-surface-2); margin: 12px 0 7px; }
      .cld-stack > span { display: block; height: 100%; min-width: 0; }
      .cld-stack .L0 { background: var(--cld-brand); }
      .cld-stack .L1 { background: var(--cld-ok); }
      .cld-stack .L2 { background: var(--cld-warn); }
      .cld-stack .L3 { background: var(--cld-bad); }
      .cld-legend { display: flex; flex-wrap: wrap; gap: 5px 10px; font-size: 10px; color: var(--cld-muted); margin-bottom: 9px; }
      .cld-legend i { display: inline-block; width: 6px; height: 6px; border-radius: 2px; margin-right: 4px; vertical-align: 0; background: currentColor; }
      .cld-legend .L0c { color: var(--cld-brand); } .cld-legend .L1c { color: var(--cld-ok); } .cld-legend .L2c { color: var(--cld-warn); } .cld-legend .L3c { color: var(--cld-bad); }
      .cld-audit-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 10px; margin: 9px 0; }
      .cld-audit-stat { border-top: 1px solid var(--cld-border); padding-top: 6px; }
      .cld-audit-stat span { display: block; color: var(--cld-muted); font-size: 10px; }
      .cld-audit-stat b { display: block; font-size: 12px; font-weight: 700; margin-top: 1px; font-variant-numeric: tabular-nums; }
      .cld-audit details { margin-top: 8px; font-size: 11px; color: var(--cld-muted); }
      .cld-audit summary { cursor: pointer; font-weight: 650; color: var(--cld-text); outline: none; }
      .cld-audit ul { margin: 7px 0 0; padding-left: 17px; line-height: 1.7; }
      .cld-audit li::marker { color: var(--cld-muted); }
      .cld-loading { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 360px; color: var(--cld-muted); }
      .cld-spinner { width: 18px; height: 18px; border: 2px solid var(--cld-border); border-top-color: var(--cld-brand); border-radius: 50%; animation: cld-spin .7s linear infinite; }
      .cld-bind { margin-bottom: 16px; border-color: color-mix(in srgb, var(--cld-warn) 38%, var(--cld-border)); background: linear-gradient(135deg, color-mix(in srgb, var(--cld-warn) 8%, var(--cld-surface)), var(--cld-surface) 58%); }
      .cld-bind.ok { border-color: color-mix(in srgb, var(--cld-ok) 36%, var(--cld-border)); background: linear-gradient(135deg, color-mix(in srgb, var(--cld-ok) 7%, var(--cld-surface)), var(--cld-surface) 58%); }
      .cld-bind-overview { display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; }
      .cld-bind-mark { width: 44px; height: 44px; flex: 0 0 44px; display: grid; place-items: center; border-radius: 13px; border: 1px solid color-mix(in srgb, var(--cld-warn) 42%, var(--cld-border)); background: color-mix(in srgb, var(--cld-warn) 13%, var(--cld-surface)); color: var(--cld-warn); font-size: 20px; font-weight: 800; }
      .cld-bind.ok .cld-bind-mark { color: var(--cld-ok); border-color: color-mix(in srgb, var(--cld-ok) 42%, var(--cld-border)); background: color-mix(in srgb, var(--cld-ok) 13%, var(--cld-surface)); }
      .cld-bind-copy { flex: 1 1 320px; min-width: 0; }
      .cld-bind-title { font-size: 15px; font-weight: 760; line-height: 1.4; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .cld-bind-desc { margin-top: 5px; color: var(--cld-muted); font-size: 12px; line-height: 1.7; }
      .cld-bind-counts { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 10px; }
      .cld-bind-stat { display: inline-flex; align-items: baseline; gap: 6px; border: 1px solid var(--cld-border); background: var(--cld-surface); border-radius: 9px; padding: 5px 9px; color: var(--cld-muted); font-size: 11px; }
      .cld-bind-stat b { color: var(--cld-text); font-size: 14px; font-variant-numeric: tabular-nums; }
      .cld-bind-stat.warn b { color: var(--cld-warn); }
      .cld-bind-stat.ok b { color: var(--cld-ok); }
      .cld-bind-targets { display: grid; grid-template-columns: repeat(auto-fill, minmax(188px, 1fr)); gap: 8px; margin-top: 14px; padding-top: 13px; border-top: 1px solid var(--cld-border); }
      .cld-bind-target { min-width: 0; border: 1px solid var(--cld-border); background: var(--cld-surface); border-radius: 10px; padding: 9px 10px; display: flex; flex-direction: column; gap: 4px; }
      .cld-bind-target.bound { border-color: color-mix(in srgb, var(--cld-ok) 34%, var(--cld-border)); }
      .cld-bind-target.unbound { border-style: dashed; }
      .cld-bind-target-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .cld-bind-target-title { font-size: 11px; font-weight: 650; color: var(--cld-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cld-bind-target-meta { color: var(--cld-muted); font-size: 10px; line-height: 1.5; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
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
      const rosterCodes = useMemo(() => new Set(data.board.participants.map((p) => p.code.toLowerCase())), [data.board.participants]);
      const candidates = useMemo(() => {
        const q = query.trim().toLowerCase();
        return data.registry.pool.filter((r) => r.selectable && !rosterCodes.has(r.code.toLowerCase())
          && (!q || `${r.code} ${r.title} ${r.project_name} ${r.main_task}`.toLowerCase().includes(q)));
      }, [data.registry.pool, rosterCodes, query]);
      const tempCandidates = useMemo(() => (data.recent_dispatches || []).filter((r) => !data.registry.pool.some((p) => p.code.toLowerCase() === r.code.toLowerCase())
        && !rosterCodes.has(r.code.toLowerCase())).slice(0, 4), [data.registry.pool, data.recent_dispatches, rosterCodes]);
      const setField = (key) => (e) => setForm((f) => Object.assign({}, f, { [key]: e.target.value }));
      const addRegistry = async (role) => { await onAction({ action: 'add_registry', code: role.code, group_id: targetGroupId }, `已把 ${role.code} 加入当前所选分组`); };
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
          h('label', { className: 'cld-field', style: { maxWidth: '360px', marginBottom: '11px' } },
            h('span', { className: 'cld-label' }, '新会话加入的协作分组'),
            h('select', { className: 'cld-input', value: targetGroupId, onChange: (e) => setTargetGroupId(e.target.value), 'aria-label': '新会话加入的协作分组' },
              groups.map((g) => h('option', { key: g.id, value: g.id }, `${g.name} · ${g.label}（${g.member_count} 人）`)),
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
                  h('span', { style: { color: 'var(--cld-muted)', fontSize: '10px' } }, r.project_name),
r.active ? h(Badge, { tone: 'ok' }, '原会话活跃') : null,
r.capability_bound ? h(Badge, { tone: 'ok' }, `目标能力已绑定 · rev ${r.capability_envelope && r.capability_envelope.revision}`) : h(Badge, { tone: 'warn' }, '目标能力未绑定 · 不可派发'),
                ),
              ),
              h('button', { type: 'button', className: 'cld-btn sm primary', disabled: !!busy, onClick: () => addRegistry(r), 'aria-label': `添加 ${r.code}` }, busy === 'add_registry' ? '…' : '＋ 加入'),
            ))) : h('div', { className: 'cld-empty', style: { padding: '24px 12px' } }, h('strong', null, query ? '没有匹配的登记角色' : '登记角色都已在看板中'), h('span', null, query ? '换一个关键词试试。' : '也可以切到“手动 / 临时会话”添加临时执行会话。')),
          ) : h('form', { onSubmit: submitManual },
            h('div', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '用于记录临时 headless 会话、计划中的会话或不在 registry 里的协作单元。手动条目会标记为“未登记”。'),
            tempCandidates.length ? h('div', { style: { marginTop: '12px' } },
              h('div', { className: 'cld-section-label' }, '从最近派发快速添加临时执行会话'),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } }, tempCandidates.map((r) => h('button', { key: r.code, type: 'button', className: 'cld-btn sm', disabled: !!busy, onClick: () => addTemp(r), title: `加入 ${r.to_code} 临时执行会话` }, `＋ ${r.code}`))),
            ) : null,
            h('div', { className: 'cld-form-grid' },
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '会话代号 *'), h('input', { className: 'cld-input', value: form.code, onChange: setField('code'), required: true, maxLength: 40, placeholder: '如 P05-S05 或临时代号', spellCheck: false })),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '显示名称'), h('input', { className: 'cld-input', value: form.title, onChange: setField('title'), maxLength: 80, placeholder: '在看板中如何称呼它' })),
              h('label', { className: 'cld-field' }, h('span', { className: 'cld-label' }, '所属项目（可选）'), h('input', { className: 'cld-input', value: form.project, onChange: setField('project'), maxLength: 32, placeholder: '如 P05 / 项目名' })),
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
      const [filter, setFilter] = useState('all');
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
      const visible = participants.filter((p) => filter === 'all' ? true
        : filter === 'enabled' ? p.enabled
          : filter === 'source' ? (p.kind === 'both' || p.kind === 'source')
            : filter === 'target' ? (p.kind === 'both' || p.kind === 'target')
              : p.kind === 'observer');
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
        return h('div', { className: 'cld-root' }, h('style', null, CSS), h('div', { className: 'cld-shell' },
          h('div', { className: 'cld-top' },
            h('div', null, h('div', { className: 'cld-eyebrow' }, 'CHAIN LAUNCH · CONTROL DECK'), h('h1', { className: 'cld-title' }, '链式启动看板'), h('p', { className: 'cld-subtitle' }, '正在读取参与会话、派发记录与回执脉搏…')),
          ),
          error ? h('div', { className: 'cld-alert', role: 'alert' }, h('div', { className: 'cld-alert-body' }, error), h('button', { className: 'cld-btn sm', onClick: () => load(true) }, '重试')) : null,
          h('div', { className: 'cld-loading' }, h('span', { className: 'cld-spinner' }), '加载看板数据…'),
        ));
      }

      const totalDispatches = state.summary.dispatch_total;
      const effective = state.summary.effective_states || {};
      const maxEffective = Math.max(1, ...Object.values(effective));
      const effectiveOrder = ['returned_unverified', 'done', 'pending_or_inflight', 'running', 'stale_pending', 'failed', 'done_without_receipt', 'dryrun'];
      const effectiveKeys = effectiveOrder.filter((k) => effective[k]).concat(Object.keys(effective).filter((k) => !effectiveOrder.includes(k)));
      const quickAdd = state.registry.pool.filter((r) => r.selectable && !participants.some((p) => p.code.toLowerCase() === r.code.toLowerCase())).slice(0, 5);
      const groups = state.groups || [];
      const selectedGroup = groups.find((g) => g.id === selectedGroupId) || groups[0] || null;
      const modes = state.collaboration_modes || [];
      const centerCandidates = selectedGroup ? (selectedGroup.members || []).filter((m) => m.enabled && m.kind !== 'observer') : [];
      const audit = state.context_audit || { available: false, assessment: { level: 'notice', headline: '上下文审计数据不可用。', details: [] } };
      const contextLevels = state.context_levels || [];
      const levelAudit = (audit && audit.levels) || {};
      const bindings = state.execution_bindings || { eligible_targets: 0, bound_targets: 0, unbound_targets: 0, legacy_unbound_dispatch_rows: 0, attested_dispatch_rows: 0 };
      const bindingPool = state.registry.pool.filter((r) => r.selectable);
      const bindingByCode = new Map(bindingPool.map((r) => [String(r.code).toUpperCase(), r]));
      const bindingBlocked = bindings.unbound_targets > 0;
      const bindingTitle = bindings.eligible_targets === 0
        ? '没有可执行受派目标'
        : bindingBlocked
          ? `真实派发已阻断：${bindings.unbound_targets} 个受派会话尚未绑定能力`
          : '受派能力已绑定：临时会话按目标会话信封准入';

      return h('div', { className: 'cld-root' }, h('style', null, CSS), h('div', { className: 'cld-shell' },
        h('header', { className: 'cld-top' },
          h('div', null,
            h('div', { className: 'cld-eyebrow' }, 'CHAIN LAUNCH · CONTROL DECK'),
            h('h1', { className: 'cld-title' }, '链式启动看板'),
            h('p', { className: 'cld-subtitle' }, '链式启动治理与审计看板：看受派能力绑定、参与会话与协同模式、历史运转态势、回执证据与上下文健康。看板只读观察，不授予能力；未绑定目标禁止派发。'),
          ),
          h('div', { className: 'cld-actions' },
            h('span', { className: 'cld-live', title: `上次刷新 ${formatClock(state.generated_at)}；每 15 秒自动刷新` }, h('span', { className: `cld-live-dot${refreshing ? ' loading' : ''}` }), `实时 · ${formatClock(state.generated_at)}`),
            h('button', { type: 'button', className: 'cld-btn', onClick: () => load(false), disabled: refreshing || !!busy, 'aria-label': '刷新看板数据' }, refreshing ? '刷新中…' : '↻ 刷新'),
            h('button', { type: 'button', className: 'cld-btn primary', onClick: () => { setShowAdd((v) => !v); setEditing(null); }, 'aria-expanded': showAdd, 'aria-controls': 'cld-add-panel' }, showAdd ? '× 收起添加' : '＋ 添加参与会话'),
          ),
        ),
        toast ? h('div', { className: 'cld-toast', role: 'status', 'aria-live': 'polite' }, '✓ ' + toast) : null,
        error ? h('div', { className: 'cld-alert', role: 'alert' }, h('div', { className: 'cld-alert-body' }, h('div', { className: 'cld-alert-title' }, '看板提示'), error), h('button', { type: 'button', className: 'cld-btn sm', onClick: () => { setError(''); load(false); } }, '知道了')) : null,
        state.warnings && state.warnings.length ? h('div', { className: 'cld-alert warn', role: 'status' }, h('div', { className: 'cld-alert-body' }, h('div', { className: 'cld-alert-title' }, '数据口径提示'), state.warnings.join(' '))) : null,
        h('section', { className: `cld-bind${bindingBlocked ? '' : ' ok'}`, 'aria-label': '受派会话执行能力绑定', 'data-binding-state': bindingBlocked ? 'blocked' : 'bound' },
          h('div', { className: 'cld-panel-head' },
            h('div', { className: 'cld-panel-title' }, '受派会话能力绑定', h('span', { className: 'cld-count' }, `${bindings.bound_targets}/${bindings.eligible_targets}`), h('span', { style: { fontWeight: 500, fontSize: '11px', color: 'var(--cld-muted)' } }, '规则 · 工具/技能 · 运行模型 · 权限 —— 必须由受派会话框定')),
            bindingBlocked ? h(Badge, { tone: 'warn' }, '派发阻断中') : h(Badge, { tone: 'ok' }, '目标绑定准入'),
          ),
          h('div', { className: 'cld-panel-body' },
            h('div', { className: 'cld-bind-overview' },
              h('div', { className: 'cld-bind-mark', 'aria-hidden': true }, bindingBlocked ? '阻' : '✓'),
              h('div', { className: 'cld-bind-copy' },
                h('div', { className: 'cld-bind-title' }, bindingTitle),
                h('div', { className: 'cld-bind-desc' }, bindingBlocked
                  ? '协同临时会话的能力与执行必须由受派会话的能力信封框定；未绑定的目标不做通用 headless 回退、不启动模型、不写库或台账。看板参与名单与协作分组只是治理视角，不等于可派发。'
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
                return h('div', { key: r.code, className: `cld-bind-target ${r.capability_bound ? 'bound' : 'unbound'}`, title: r.capability_bound && env ? `信封 ${env.id} rev ${env.revision}` : '未绑定受派能力信封' },
                  h('div', { className: 'cld-bind-target-head' }, h('span', { className: 'cld-code' }, r.code), h(Badge, { tone: r.capability_bound ? 'ok' : 'warn' }, r.capability_bound ? `已绑定 · rev ${env.revision}` : '未绑定 · 已阻断')),
                  h('div', { className: 'cld-bind-target-title' }, r.main_task || r.title || '（无主任务标题）'),
                  h('div', { className: 'cld-bind-target-meta' }, r.capability_bound && env ? `模型 ${env.model || '—'} · profile ${env.profile || '—'}` : '无目标能力信封 · 不回退通用 headless'),
                );
              }),
            ) : h('div', { className: 'cld-binding-note' }, 'registry 中没有可执行的受派目标；请先登记角色并绑定目标能力。'),
            h('div', { className: 'cld-binding-note' }, '注：历史样本为 legacy unbound，缺少目标能力指纹与运行证明，仅作旧证据保留，不计为已继承受派会话能力。'),
          ),
        ),
        h('section', { className: 'cld-metrics', 'aria-label': '总览指标' },
          h(Metric, { label: '看板参与会话', value: participants.length, sub: `启用 ${counts.enabled} · 手动/临时 ${counts.manual}`, glyph: '◎' }),
          h(Metric, { label: '累计派发', value: totalDispatches, sub: `完成 ${state.summary.done} · 失败 ${state.summary.failed}`, glyph: '⇄', accent: 'var(--cld-brand)' }),
          h(Metric, { label: '在飞链路', value: state.summary.active, sub: `陈旧 ${state.summary.stale} · 请求队列 ${state.queue.inbox + state.queue.processing}`, glyph: '◉', accent: state.summary.active > 0 ? 'var(--cld-brand)' : state.summary.stale > 0 ? 'var(--cld-warn)' : 'var(--cld-ok)' }),
          h(Metric, { label: '结构化回执', value: `${state.receipts.json_valid}/${state.receipts.json_total}`, sub: `.md ${state.receipts.md_total} · 仅旧 MD ${state.receipts.md_only}`, glyph: '▣', accent: state.summary.rows_with_invalid_json > 0 ? 'var(--cld-bad)' : 'var(--cld-ok)' }),
          h(Metric, { label: '受派能力绑定', value: `${bindings.bound_targets}/${bindings.eligible_targets}`, sub: bindingBlocked ? `未绑定 ${bindings.unbound_targets} · 派发已阻断` : '全部可执行目标已绑定', glyph: '⬡', accent: bindingBlocked ? 'var(--cld-warn)' : 'var(--cld-ok)' }),
        ),
        selectedGroup ? h('section', { className: 'cld-panel cld-collab', 'aria-label': '协作分组与协同模式' },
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
                    h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px' } }, `${selectedGroup.member_count} 个会话 · ${selectedGroup.enabled_count} 个启用`),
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
        showAdd ? h('div', { id: 'cld-add-panel' }, h(AddPanel, { data: state, busy, groups, defaultGroupId: selectedGroup ? selectedGroup.id : '', onClose: () => setShowAdd(false), onAction: act })) : null,
        h('div', { className: 'cld-grid' },
          h('section', { className: 'cld-panel', 'aria-label': '参与会话看板' },
            h('div', { className: 'cld-panel-head' },
              h('div', { className: 'cld-panel-title' }, '参与会话', h('span', { className: 'cld-count' }, participants.length)),
              h('div', { className: 'cld-toolbar', role: 'group', 'aria-label': '筛选参与会话' },
                [['all', '全部', participants.length], ['enabled', '已启用', counts.enabled], ['source', '可发起', counts.source], ['target', '可承接', counts.target], ['observer', '观察', counts.observer]].map(([key, label, n]) =>
                  h('button', { key, type: 'button', className: `cld-chip${filter === key ? ' on' : ''}`, 'aria-pressed': filter === key, onClick: () => setFilter(key) }, `${label} ${n}`)),
              ),
            ),
            h('div', { className: 'cld-panel-body' },
              visible.length === 0 ? h('div', { className: 'cld-empty' },
                h('div', { className: 'cld-empty-icon', 'aria-hidden': true }, h(BoardIcon, { size: 28 })),
                h('strong', null, participants.length === 0 ? '看板还没有参与会话' : '这个筛选下没有会话'),
                h('span', null, participants.length === 0 ? '从登记表挑一个已经参与派发的会话，或者手动添加临时执行会话、观察员；看板只记录关注名单，不会自动发起派发。' : '切回“全部”或添加新的参与会话。'),
                participants.length === 0 ? h('button', { type: 'button', className: 'cld-btn primary', onClick: () => setShowAdd(true) }, '＋ 添加第一个会话') : null,
              ) : h('div', { className: 'cld-list' }, visible.map((p) => {
                const isEditing = editing === p.id;
                const removing = confirmRemove === p.id;
                const stats = p.stats || {};
                const registeredBinding = p.source === 'registry' ? bindingByCode.get(String(p.code).toUpperCase()) : null;
                return h('article', { key: p.id, className: `cld-person${p.enabled ? '' : ' off'}` },
                  h('div', { className: `cld-avatar ${p.kind}`, 'aria-hidden': true }, String(p.code).split('-')[0].replace(/^P0?/, 'P').slice(0, 4)),
                  h('div', { className: 'cld-person-main' },
                    h('div', { className: 'cld-person-top' },
                      h('div', { style: { minWidth: 0 } },
                        h('div', { className: 'cld-person-title' }, p.title),
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '3px' } },
                          h('span', { className: 'cld-code' }, p.code),
                          h('span', { style: { color: 'var(--cld-muted)', fontSize: '11px' } }, p.project_name),
                          stats.active > 0 ? h(Badge, { tone: 'active' }, `在飞 ${stats.active}`) : null,
                          stats.stale > 0 ? h(Badge, { tone: 'warn' }, `陈旧 ${stats.stale}`) : null,
                          stats.failed > 0 ? h(Badge, { tone: 'bad' }, `失败 ${stats.failed}`) : null,
                        ),
                        h('div', { className: 'cld-badges' },
                          h(Badge, { tone: 'source' }, KIND_LABELS[p.kind] || p.kind),
                          h(Badge, null, `分组 · ${p.group_name} / ${p.group_mode_label}`),
                          p.is_center ? h(Badge, { tone: 'ok' }, '★ 协同中心') : null,
                          p.source === 'registry' ? h(Badge, { tone: p.registered ? 'ok' : 'warn' }, p.registered ? '登记角色' : '登记项已移除') : h(Badge, null, '手动 / 临时 · 仅看板'),
                          registeredBinding && p.registered_status !== 'archived' ? h(Badge, { tone: registeredBinding.capability_bound ? 'ok' : 'warn' }, registeredBinding.capability_bound ? '受派能力 · 已绑定' : '受派能力 · 未绑定（不可派发）') : null,
                          p.registered_status === 'archived' ? h(Badge, { tone: 'warn' }, '已归档') : null,
                          (p.tags || []).map((tag) => h('span', { key: tag, className: 'cld-badge' }, '# ' + tag)),
                        ),
                      ),
                      h('div', { className: 'cld-row-actions' },
                        h('button', { type: 'button', role: 'switch', 'aria-checked': p.enabled, 'aria-label': `${p.enabled ? '暂停关注' : '启用关注'} ${p.code}`, title: p.enabled ? '已启用关注，点击暂停' : '已暂停，点击启用', className: 'cld-switch', disabled: !!busy, onClick: () => toggle(p) }, h('span')),
                        h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy || removing, onClick: () => { setEditing(isEditing ? null : p.id); setConfirmRemove(null); }, 'aria-expanded': isEditing, 'aria-label': `编辑 ${p.code}` }, isEditing ? '收起' : '✎ 编辑'),
                        removing
                          ? h('span', { style: { display: 'inline-flex', gap: '4px' } }, h('button', { type: 'button', className: 'cld-btn sm danger', disabled: !!busy, onClick: () => remove(p) }, '确认移出'), h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => setConfirmRemove(null) }, '取消'))
                          : h('button', { type: 'button', className: 'cld-btn sm ghost', disabled: !!busy, onClick: () => { setConfirmRemove(p.id); setEditing(null); }, 'aria-label': `移出看板 ${p.code}` }, '移出'),
                      ),
                    ),
                    h('div', { className: 'cld-person-stats' },
                      h('span', null, '发起 ', h('b', null, stats.as_source || 0)),
                      h('span', null, '承接 ', h('b', null, stats.as_target || 0)),
                      stats.as_temp_session > 0 ? h('span', null, '作为临时会话 ', h('b', null, stats.as_temp_session)) : null,
                      h('span', null, '关联派发 ', h('b', null, stats.total || 0)),
                      h('span', { title: stats.last_state ? `最新状态：${STATE_LABELS[stats.last_state] || stats.last_state}` : '暂无派发记录' }, '最近活动 ', h('b', null, relativeTime(stats.last_at))),
                    ),
                    p.boundary ? h('div', { style: { color: 'var(--cld-muted)', fontSize: '11px', marginTop: '5px' }, title: p.boundary }, '角色边界：' + p.boundary) : null,
                    p.note ? h('div', { className: 'cld-note' }, p.note) : null,
                    removing ? h('div', { className: 'cld-note', style: { borderLeftColor: 'var(--cld-warn)' } }, '只把这个会话从看板名单移出；不会删除 registry 角色、历史派发、回执或台账。') : null,
                    isEditing ? h(ParticipantEditor, { person: p, busy, groups, onCancel: () => setEditing(null), onSave: (values) => saveEdit(p, values) }) : null,
                  ),
                );
              })),
            ),
          ),
          h('aside', { style: { display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 } },
            h('section', { className: 'cld-panel', 'aria-label': '历史派发脉搏' },
              h('div', { className: 'cld-panel-head' }, h('div', { className: 'cld-panel-title' }, '历史派发脉搏', h('span', { className: 'cld-count' }, totalDispatches))),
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
                quickAdd.length ? h('div', { className: 'cld-quick' }, quickAdd.map((r) => h('div', { key: r.code, className: 'cld-quick-row' },
                  h('div', null, h('div', { className: 'cld-quick-title', title: r.title }, r.title), h('div', { style: { display: 'flex', gap: '5px', alignItems: 'center', marginTop: '2px', flexWrap: 'wrap' } }, h('span', { className: 'cld-code' }, r.code), r.active ? h('span', { style: { fontSize: '10px', color: 'var(--cld-ok)' } }, '● 活跃') : null, r.capability_bound ? h(Badge, { tone: 'ok' }, '目标能力已绑定') : h(Badge, { tone: 'warn' }, '目标能力未绑定'))),
                  h('button', { type: 'button', className: 'cld-btn sm', disabled: !!busy, onClick: () => act({ action: 'add_registry', code: r.code }, `已把 ${r.code} 加入看板`), 'aria-label': `快速添加 ${r.code}` }, '＋ 添加'),
                ))) : h('div', { style: { color: 'var(--cld-muted)', fontSize: '12px' } }, '所有可执行的登记会话都已加入看板。'),
                h('div', { style: { marginTop: '9px', fontSize: '11px', color: 'var(--cld-muted)' } }, '也可手动添加临时执行会话或观察员。'),
              ),
            ),
          ),
        ),
        h('section', { className: 'cld-panel cld-context', 'aria-label': '上下文分级系统与台账堆积检查' },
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
        h('section', { className: 'cld-panel', style: { marginBottom: '14px' }, 'aria-label': '最近派发' },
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
        h('footer', { className: 'cld-foot' },
          h('span', null, h('b', null, '数据来源：'), 'registry.json / roles.json（只读）、router.db（只读）、registry/receipts（只读）、链式启动台账（只读）'),
          h('span', null, h('b', null, '编辑边界：'), `仅维护独立文件 ${state.board.file} 的参与名单；不改角色、授权、派发记录或台账`),
          h('span', null, h('b', null, '隐私：'), '不展示任务正文、模型回复、密钥或 session 内部 ID'),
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
