#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const ROOT = __dirname;
const CONFIG_PATH = process.env.BRIDGE_CONFIG || path.join(ROOT, 'config.json');

const DEFAULT_FIELDS = {
  title: '课题',
  status: '状态',
  problem: '问题描述',
  count: '候选数',
  summary: '方案摘要',
  topIdea: '首选方案',
  evidence: '证据',
  additionalContext: '补充上下文',
  ideaId: 'idea_id',
  updatedAt: '回执时间'
};

const DEFAULT_STATUS = {
  pending: '待跑',
  running: '运行中',
  done: '完成',
  failed: '失败'
};
const FAILURE_EVIDENCE_PREFIX = '失败：';

function loadConfig() {
  let configText;
  try {
    configText = fs.readFileSync(CONFIG_PATH, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    throw new Error(
      `找不到配置文件 ${CONFIG_PATH}\n请把 config.example.json 复制为 config.json 并填写飞书凭证。`
    );
  }
  const raw = JSON.parse(configText);
  const cfg = {
    port: Number(process.env.PORT || raw.port || 8787),
    feishu: {
      baseUrl: raw.feishu?.baseUrl || 'https://open.feishu.cn',
      appId: process.env.FEISHU_APP_ID || raw.feishu?.appId || '',
      appSecret: process.env.FEISHU_APP_SECRET || raw.feishu?.appSecret || '',
      appToken: process.env.FEISHU_APP_TOKEN || raw.feishu?.appToken || '',
      tableId: process.env.FEISHU_TABLE_ID || raw.feishu?.tableId || ''
    },
    triz: {
      url: process.env.TRIZ_MCP_URL || raw.triz?.url || '',
      language: raw.triz?.language || 'cn',
      timeoutMs: Number(raw.triz?.timeoutMs || 300000),
      count: Number(raw.triz?.count || 3),
      probe: String(raw.triz?.probe || '')
    },
    fields: { ...DEFAULT_FIELDS, ...(raw.fields || {}) },
    statusValues: { ...DEFAULT_STATUS, ...(raw.statusValues || {}) }
  };
  return cfg;
}

let cfg = null;

function nowText() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes()
  )}`;
}

function clip(s, n) {
  const t = String(s == null ? '' : s);
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

let tokenCache = { token: '', expireAt: 0 };

async function tenantToken() {
  const { appId, appSecret, baseUrl } = cfg.feishu;
  if (!appId || !appSecret) throw new Error('缺少飞书 appId / appSecret');
  if (tokenCache.token && Date.now() < tokenCache.expireAt) return tokenCache.token;
  const res = await fetch(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: AbortSignal.timeout(20000)
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(`获取 tenant_access_token 失败：${json.code} ${json.msg}`);
  tokenCache = {
    token: json.tenant_access_token,
    expireAt: Date.now() + (json.expire - 120) * 1000
  };
  return tokenCache.token;
}

async function feishu(method, apiPath, body) {
  const token = await tenantToken();
  const res = await fetch(`${cfg.feishu.baseUrl}${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  const json = await res.json();
  if (json.code !== 0) {
    throw new Error(`飞书接口失败 ${apiPath}：${json.code} ${json.msg}`);
  }
  return json.data;
}

async function listFields(appToken, tableId) {
  const data = await feishu(
    'GET',
    `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/fields?page_size=100`
  );
  return data.items || [];
}

async function listRecords(appToken, tableId) {
  const out = [];
  let pageToken = '';
  for (let i = 0; i < 50; i++) {
    const q = new URLSearchParams({ page_size: '200' });
    if (pageToken) q.set('page_token', pageToken);
    const data = await feishu(
      'GET',
      `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records?${q}`
    );
    out.push(...(data.items || []));
    if (!data.has_more) break;
    pageToken = data.page_token || '';
    if (!pageToken) break;
  }
  return out;
}

async function createRecord(appToken, tableId, fields) {
  const data = await feishu('POST', `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records`, {
    fields
  });
  return data.record;
}

async function updateRecord(appToken, tableId, recordId, fields) {
  const data = await feishu(
    'PUT',
    `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/${recordId}`,
    { fields }
  );
  return data.record;
}

// 飞书文本字段读出来可能是 string 或 [{text}] 富文本段
function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : x?.text || '')).join('');
  if (typeof v === 'object') return v.text || v.link || '';
  return String(v);
}

function asNumber(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  const n = Number(asText(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

function rowFromRecord(rec) {
  const f = rec.fields || {};
  const F = cfg.fields;
  const status = asText(f[F.status]) || cfg.statusValues.pending;
  const statusKey =
    status === cfg.statusValues.done
      ? 'done'
      : status === cfg.statusValues.running
        ? 'running'
        : status === cfg.statusValues.failed
          ? 'failed'
          : 'pending';

  return {
    record_id: rec.record_id,
    title: asText(f[F.title]) || '（未命名课题）',
    status,
    statusKey,
    count: asNumber(f[F.count]),
    topIdea: asText(f[F.topIdea]),
    updatedAt: asText(f[F.updatedAt]),
    ideaId: asText(f[F.ideaId]),
    summary: asText(f[F.summary]),
    problem: asText(f[F.problem]),
    solutions: []
  };
}

function computeStats(rows) {
  const s = { total: rows.length, done: 0, running: 0, pending: 0, failed: 0 };
  for (const r of rows) s[r.statusKey] = (s[r.statusKey] || 0) + 1;
  return s;
}

let rpcId = 0;

async function postTriz(body, timeoutMs) {
  if (!cfg.triz.url) throw new Error('请配置 triz.url 或 TRIZ_MCP_URL');
  const res = await fetch(cfg.triz.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  return res.text();
}

async function trizCall(name, args) {
  const id = ++rpcId;
  const raw = await postTriz(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    cfg.triz.timeoutMs
  );
  const payloads = raw
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  let msg = payloads.find((p) => p.id === id && (p.result || p.error));
  if (!msg) {
    try {
      msg = JSON.parse(raw);
    } catch {
      msg = null;
    }
  }
  if (!msg) throw new Error(`TRIZ 返回无法解析：${clip(raw, 300)}`);
  if (msg.error) throw new Error(`TRIZ 报错：${msg.error.message || JSON.stringify(msg.error)}`);

  const result = msg.result || {};
  if (result.isError) {
    const text = (result.content || []).map((p) => p.text).join('\n');
    throw new Error(`TRIZ 工具失败：${clip(text, 500)}`);
  }

  const innerText = (result.content || []).find((p) => p.type === 'text')?.text;
  let inner = result.structuredContent || null;
  if (!inner && innerText) {
    try {
      inner = JSON.parse(innerText);
    } catch {
      inner = { raw: innerText };
    }
  }
  return inner || {};
}

async function trizList() {
  const id = ++rpcId;
  const raw = await postTriz({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }, 30000);
  let msg = null;
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      const p = JSON.parse(line.slice(5).trim());
      if (p.id === id && p.result) msg = p;
    } catch {}
  }
  if (!msg) {
    try {
      const p = JSON.parse(raw);
      if (p.result) msg = p;
    } catch {}
  }
  if (!msg) throw new Error(`端点无有效响应：${raw.slice(0, 160) || '(空)'}`);
  return (msg.result.tools || []).map((t) => t.name);
}

function normalizeSolutions(inner) {
  const list = inner?.data?.solutions || [];
  return list.map((s) => ({
    idea_id: s.idea_id || '',
    title: s.idea_title || '',
    core: s.core_idea || '',
    patents: (s.patent_evidence_refs || []).map((p) =>
      p.pn ? `${p.pn} ${p.title || ''}`.trim() : p.title || ''
    )
  }));
}

function buildResultFields(solutions) {
  const F = cfg.fields;
  const top = solutions[0];
  const summary = solutions
    .slice(0, 2)
    .map((s, i) => `${i + 1}. ${s.title}\n${s.core}`)
    .join('\n\n');

  return {
    [F.status]: cfg.statusValues.done,
    [F.count]: solutions.length,
    [F.summary]: clip(summary, 1800),
    [F.topIdea]: top ? top.title : '',
    [F.ideaId]: top ? top.idea_id : '',
    [F.evidence]: clip(
      solutions
        .flatMap((s) => s.patents)
        .slice(0, 6)
        .join(' · '),
      900
    ),
    [F.updatedAt]: nowText()
  };
}

async function runOne(recordId, opts = {}) {
  const { appToken, tableId } = cfg.feishu;
  const F = cfg.fields;

  const rows = await listRecords(appToken, tableId);
  const rec = rows.find((r) => r.record_id === recordId);
  if (!rec) throw new Error(`找不到记录 ${recordId}`);

  const row = rowFromRecord(rec);
  const problem = row.problem || row.title;
  if (!problem) throw new Error(`记录 ${recordId} 没有问题描述`);

  await updateRecord(appToken, tableId, recordId, {
    [F.status]: cfg.statusValues.running,
    [F.updatedAt]: nowText()
  });
  log(`▶ 开始 ${recordId}：${clip(problem, 60)}`);

  try {
    const inner = await trizCall('generate_concept_solutions', {
      user_problem: problem,
      context_input: '',
      count: opts.count || cfg.triz.count,
      language: cfg.triz.language
    });
    const solutions = normalizeSolutions(inner);
    if (!solutions.length) throw new Error('TRIZ 返回 0 条方案');
    await updateRecord(appToken, tableId, recordId, buildResultFields(solutions));
    log(`✔ 完成 ${recordId}：${solutions.length} 条候选`);
    return { ok: true, recordId, count: solutions.length, topIdea: solutions[0].title };
  } catch (err) {
    await updateRecord(appToken, tableId, recordId, {
      [F.status]: cfg.statusValues.failed,
      [F.evidence]: clip(FAILURE_EVIDENCE_PREFIX + err.message, 900),
      [F.updatedAt]: nowText()
    }).catch(() => {});
    log(`✖ 失败 ${recordId}：${err.message}`);
    return { ok: false, recordId, error: err.message };
  }
}

const queue = [];
let busy = false;

function enqueueJob(recordId, opts) {
  if (queue.some((j) => j.recordId === recordId)) return false;
  queue.push({ recordId, opts: opts || {} });
  drain();
  return true;
}

async function drain() {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    await runOne(job.recordId, job.opts);
  } catch (err) {
    log('队列任务异常', err.message);
  } finally {
    busy = false;
    if (queue.length) setTimeout(drain, 1000);
  }
}

const TOOLS = [
  {
    name: 'board_snapshot',
    title: '看板快照',
    description:
      '读取多维表格里的 TRIZ 任务记录，返回看板所需的统计与行数据。首页加载与刷新都调用它，也可用来轮询任务进度。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '最多返回多少行，默认 100。' }
      }
    },
    handler: async (args) => {
      const records = await listRecords(cfg.feishu.appToken, cfg.feishu.tableId);
      const rows = records.map(rowFromRecord);
      rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      const limited = rows.slice(0, Number(args?.limit) || 100);
      return {
        source: '多维表格',
        stats: computeStats(limited),
        rows: limited
      };
    }
  },
  {
    name: 'task_context',
    title: '读取课题对话上下文',
    description: '按记录 ID 读取飞书任务的最新问题原文、候选数、摘要、参考专利和人工补充上下文。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { record_id: { type: 'string', description: 'TRIZ 任务记录 ID。' } },
      required: ['record_id']
    },
    handler: async (args) => {
      const recordId = typeof args?.record_id === 'string' ? args.record_id.trim() : '';
      if (!/^[A-Za-z0-9_-]+$/.test(recordId)) throw new Error('读取课题需要有效的 record_id');

      const { appToken, tableId } = cfg.feishu;
      const data = await feishu(
        'GET',
        `/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/${encodeURIComponent(recordId)}`
      );
      const record = data?.record;
      if (record?.record_id !== recordId) throw new Error('找不到该课题记录');

      const row = rowFromRecord(record);
      const evidence = String(asText(record.fields?.[cfg.fields.evidence]));
      return {
        record_id: row.record_id,
        title: row.title,
        problem: row.problem,
        count: row.count,
        summary: row.summary,
        referencePatents: evidence.startsWith(FAILURE_EVIDENCE_PREFIX) ? '' : evidence,
        additionalContext: asText(record.fields?.[cfg.fields.additionalContext])
      };
    }
  },
  {
    name: 'task_enqueue',
    title: '入队并异步跑 TRIZ',
    description:
      '把一条课题送进 TRIZ 分析队列，立刻返回（不等待结果）。可以传已有记录的 record_id，也可以只传 title/problem 由服务新建记录。后台完成后自动把候选方案写回多维表格。',
    inputSchema: {
      type: 'object',
      properties: {
        record_id: { type: 'string', description: '已有记录 ID；留空则新建一条记录。' },
        title: { type: 'string', description: '课题名称（新建记录时必填）。' },
        problem: { type: 'string', description: '完整的技术问题描述，传给 TRIZ。' },
        count: { type: 'integer', description: '每个关键问题最多返回几条方案，1-5，默认取配置值。' }
      }
    },
    handler: async (args) => {
      const { appToken, tableId } = cfg.feishu;
      const F = cfg.fields;
      let recordId = args?.record_id || '';

      if (!recordId) {
        if (!args?.problem) throw new Error('新建任务需要 problem');
        const rec = await createRecord(appToken, tableId, {
          [F.title]: args.title || clip(args.problem, 40),
          [F.problem]: args.problem,
          [F.status]: cfg.statusValues.pending,
          [F.updatedAt]: nowText()
        });
        recordId = rec.record_id;
      }

      // 先把状态切成「运行中」再返回，看板刷新时不会停在「待跑」上
      await updateRecord(appToken, tableId, recordId, {
        [F.status]: cfg.statusValues.running,
        [F.updatedAt]: nowText()
      }).catch((err) => {
        log(`入队后改状态失败 ${recordId}：${err.message}`);
      });

      enqueueJob(recordId, { count: args?.count });
      return {
        record_id: recordId,
        status: cfg.statusValues.running,
        note: '已入队，后台执行。用 board_snapshot 轮询状态，通常 1-3 分钟。'
      };
    }
  },
  {
    name: 'task_run_sync',
    title: '同步跑 TRIZ 并写回',
    description:
      '执行一条记录的 TRIZ 分析并等待完成，直接把结果写回多维表格后返回摘要。耗时 1-3 分钟，可能超过工具超时，优先用 task_enqueue。',
    inputSchema: {
      type: 'object',
      properties: {
        record_id: { type: 'string', description: '要执行的任务记录 ID。' },
        count: { type: 'integer', description: '方案条数 1-5。' }
      },
      required: ['record_id']
    },
    handler: async (args) => runOne(args.record_id, { count: args?.count })
  },
  {
    name: 'record_update',
    title: '改记录字段',
    description:
      '按字段名改一条多维表格记录，用于人工/AI 修正状态、摘要、备注等。字段名必须与表结构一致，可先用 field_list 查看。',
    inputSchema: {
      type: 'object',
      properties: {
        record_id: { type: 'string', description: '记录 ID。' },
        fields: {
          type: 'object',
          description: '字段名到新值的映射，例如 {"状态":"待跑","方案摘要":"待复核"}。',
          additionalProperties: true
        }
      },
      required: ['record_id', 'fields']
    },
    handler: async (args) => {
      const rec = await updateRecord(
        cfg.feishu.appToken,
        cfg.feishu.tableId,
        args.record_id,
        args.fields
      );
      return { record_id: rec.record_id, fields: rec.fields };
    }
  },
  {
    name: 'field_list',
    title: '查看表字段',
    description: '列出目标多维表格的字段名与类型，用来核对字段映射是否正确。',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const fields = await listFields(cfg.feishu.appToken, cfg.feishu.tableId);
      return {
        table: cfg.feishu.tableId,
        fields: fields.map((f) => ({ name: f.field_name, type: f.type, id: f.field_id })),
        mapping: cfg.fields
      };
    }
  }
];

const SERVER_INFO = { name: 'triz-base-bridge', version: '1.0.0' };

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function handleRpc(msg) {
  const { id, method, params } = msg || {};

  if (method === 'initialize') {
    return rpcResult(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO
    });
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'ping') return rpcResult(id, {});
  if (method === 'tools/list') {
    return rpcResult(id, {
      tools: TOOLS.map(({ handler, ...tool }) => tool)
    });
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find((t) => t.name === params?.name);
    if (!tool) return rpcError(id, -32602, `未知工具 ${params?.name}`);
    try {
      const data = await tool.handler(params.arguments || {});
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
        isError: false
      });
    } catch (err) {
      return rpcResult(id, {
        content: [{ type: 'text', text: `调用失败：${err.message}` }],
        isError: true
      });
    }
  }
  return rpcError(id, -32601, `未实现的方法 ${method}`);
}

function startServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          service: SERVER_INFO,
          table: cfg.feishu.tableId || null,
          tools: TOOLS.map((t) => t.name),
          queue: queue.length,
          busy
        })
      );
      return;
    }

    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }

    if (req.method === 'GET') {
      // 部分客户端会先探一次 GET（SSE 流）。这里回一条空流，不挂长连接。
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }

    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rpcError(null, -32700, 'parse error')));
        return;
      }

      const batch = Array.isArray(msg) ? msg : [msg];
      const replies = [];
      for (const item of batch) {
        const reply = await handleRpc(item);
        if (reply) replies.push(reply);
      }

      if (!replies.length) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(Array.isArray(msg) ? replies : replies[0]));
    });
  });

  server.listen(cfg.port, () => {
    log(`桥接服务已启动：http://0.0.0.0:${cfg.port}/mcp`);
    log(`目标表：${cfg.feishu.appToken || '(未配置)'} / ${cfg.feishu.tableId || '(未配置)'}`);
    log(`TRIZ 端点：${cfg.triz.url}`);
    if (queue.length === 0 && cfg.statusValues.pending) log('提示：cron 可用 `--once` 处理所有「待跑」记录');
  });
}

const TABLE_SCHEMA = (F, S) => ({
  table: {
    name: 'TRIZ 任务',
    default_view_name: '全部任务',
    fields: [
      { field_name: F.title, type: 1 },
      {
        field_name: F.status,
        type: 3,
        property: {
          options: [
            { name: S.pending },
            { name: S.running },
            { name: S.done },
            { name: S.failed }
          ]
        }
      },
      { field_name: F.problem, type: 1 },
      { field_name: F.count, type: 2 },
      { field_name: F.summary, type: 1 },
      { field_name: F.topIdea, type: 1 },
      { field_name: F.evidence, type: 1 },
      { field_name: F.additionalContext, type: 1 },
      { field_name: F.ideaId, type: 1 },
      { field_name: F.updatedAt, type: 1 }
    ]
  }
});

async function cmdCheck() {
  console.log('— 配置 —');
  console.log('飞书域名:', cfg.feishu.baseUrl);
  console.log('appId   :', cfg.feishu.appId ? `${cfg.feishu.appId.slice(0, 8)}…` : '(未配置)');
  console.log('appToken:', cfg.feishu.appToken || '(未配置)');
  console.log('tableId :', cfg.feishu.tableId || '(未配置)');
  console.log('TRIZ    :', cfg.triz.url);

  console.log('\n— 飞书 —');
  try {
    await tenantToken();
    console.log('✔ tenant_access_token 获取成功');
  } catch (err) {
    console.log('✖', err.message);
    return;
  }
  try {
    const fields = await listFields(cfg.feishu.appToken, cfg.feishu.tableId);
    console.log(`✔ 表字段 ${fields.length} 个：${fields.map((f) => f.field_name).join(' / ')}`);
    const missing = Object.entries(cfg.fields)
      .filter(([, name]) => !fields.some((f) => f.field_name === name))
      .map(([key, name]) => `${key}→${name}`);
    console.log(missing.length ? `✖ 映射缺失字段：${missing.join(', ')}` : '✔ 字段映射齐全');
  } catch (err) {
    console.log('✖', err.message);
  }

  console.log('\n— TRIZ —');
  try {
    const names = await trizList();
    console.log(`✔ 端点连通，${names.length} 个工具：${names.join(' / ')}`);
  } catch (err) {
    console.log('✖', err.message);
    return;
  }

  if (!process.argv.includes('--deep')) {
    console.log('（生成调用约 2 分钟且要求具体技术问题，要验就加 --deep，或用 --run <record_id>）');
    return;
  }

  const probe = String(cfg.triz.probe || '').trim();
  if (!probe) {
    console.log('✖ config.triz.probe 为空，--deep 需要一句具体的技术问题');
    return;
  }
  try {
    const inner = await trizCall('generate_concept_solutions', {
      user_problem: probe,
      count: 1,
      language: cfg.triz.language
    });
    console.log(`✔ 生成探针成功，返回 ${normalizeSolutions(inner).length} 条方案`);
  } catch (err) {
    console.log('✖ 生成探针失败：', err.message);
    console.log('  该错误来自上游方案校验，通常说明问题描述缺少可检索的技术对象，不代表连通性有问题');
  }
}

async function cmdInit() {
  const F = cfg.fields;
  const S = cfg.statusValues;

  let appToken = cfg.feishu.appToken;
  if (!appToken) {
    const app = await feishu('POST', '/open-apis/bitable/v1/apps', {
      name: `TRIZ 任务台 ${nowText()}`
    });
    appToken = app.app.app_token;
    console.log('✔ 新建多维表格:', appToken);
  }

  const schema = TABLE_SCHEMA(F, S);
  const created = await feishu('POST', `/open-apis/bitable/v1/apps/${appToken}/tables`, schema);
  const tableId = created.table_id || created.table?.table_id;
  console.log('✔ 新建数据表:', tableId, `（字段 ${created.table?.fields?.length || schema.table.fields.length} 个）`);

  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const next = {
    ...raw,
    feishu: {
      ...raw.feishu,
      appToken,
      tableId
    }
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  console.log('✔ 已写回 config.json，可以直接 node server.js 启动');
}

async function cmdOnce() {
  const rows = await listRecords(cfg.feishu.appToken, cfg.feishu.tableId);
  const pending = rows
    .map(rowFromRecord)
    .filter((r) => r.statusKey === 'pending' && (r.problem || r.title));
  if (!pending.length) {
    console.log('没有待跑记录');
    return;
  }
  console.log(`待跑 ${pending.length} 条`);
  for (const row of pending) {
    const result = await runOne(row.record_id);
    console.log(JSON.stringify(result));
  }
}

(async () => {
  const [, , cmd, arg] = process.argv;
  try {
    cfg = loadConfig();
    if (cmd === '--check') return await cmdCheck();
    if (cmd === '--init') return await cmdInit();
    if (cmd === '--once') return await cmdOnce();
    if (cmd === '--run') {
      if (!arg) throw new Error('用法：node server.js --run <record_id>');
      return console.log(JSON.stringify(await runOne(arg), null, 2));
    }
    startServer();
  } catch (err) {
    console.error('✖', err.message);
    process.exit(1);
  }
})();
