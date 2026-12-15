/**
 * 研发试验台 · 工作台自定义首页
 * ---------------------------------------------------------------
 * 宿主握手 + 业务工具调用都手写，不引第三方 SDK：
 *   - 宿主 CSP 禁 eval，而 @modelcontextprotocol/ext-apps 依赖的 zod 会在
 *     加载时探测 Function(...)，必然留下一条 CSP 告警，故不用它。
 *   - 这里显式应答宿主每 30s 一次的 ping，并完成 ui/initialize →
 *     ui/notifications/initialized 握手。
 */
(function () {
  'use strict';

  var PROTOCOL_VERSION = '2026-01-26';
  var SERVER = 'base';
  var HANDSHAKE_TIMEOUT = 30000;
  var CALL_TIMEOUT = 60000;

  var el = {
    conn: document.getElementById('conn'),
    refresh: document.getElementById('refresh'),
    stats: document.getElementById('stats'),
    table: document.getElementById('table'),
    rows: document.getElementById('rows'),
    empty: document.getElementById('empty'),
    detail: document.getElementById('detail'),
    detailHeading: document.getElementById('detail-heading'),
    detailContent: document.getElementById('detail-content'),
    draft: document.getElementById('add-to-draft'),
    draftStatus: document.getElementById('draft-status'),
    source: document.getElementById('source'),
    problem: document.getElementById('problem'),
    submit: document.getElementById('submit'),
    hint: document.getElementById('compose-hint')
  };

  var pending = new Map();
  var nextId = 1;
  var hostCapabilities = null;
  var conversationContext = null;
  var handshakeDone = false;

  function send(message) {
    window.parent.postMessage(message, '*');
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.jsonrpc !== '2.0') return;

    // 宿主健康探测，必须应答，否则客户端会判定页面失联
    if (data.method === 'ping') {
      send({ jsonrpc: '2.0', id: data.id, result: {} });
      return;
    }
    if (data.method === 'ui/notifications/host-context-changed') {
      readConversationContext(data.params);
      return;
    }

    if (data.id != null && pending.has(data.id)) {
      var slot = pending.get(data.id);
      pending.delete(data.id);
      clearTimeout(slot.timer);
      if (data.error) slot.reject(new Error(data.error.message || 'rpc error'));
      else slot.resolve(data.result);
    }
  });

  function readConversationContext(context) {
    if (context && Object.prototype.hasOwnProperty.call(context, 'doubao/context')) {
      conversationContext = context['doubao/context'];
    }
  }

  function request(method, params, timeoutMs) {
    var id = nextId++;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error('请求超时：' + method));
        }
      }, timeoutMs || CALL_TIMEOUT);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      send({ jsonrpc: '2.0', id: id, method: method, params: params || {} });
    });
  }

  function connect() {
    return request(
      'ui/initialize',
      {
        appInfo: { name: 'triz-workbench-home', version: '1.0.0' },
        appCapabilities: { availableDisplayModes: ['fullscreen'] },
        protocolVersion: PROTOCOL_VERSION
      },
      HANDSHAKE_TIMEOUT
    ).then(function (result) {
      hostCapabilities = (result && result.hostCapabilities) || null;
      readConversationContext(result && result.hostContext);
      send({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      handshakeDone = true;
      console.info('[研发试验台] 工作台宿主握手完成');
      return result;
    });
  }

  function canCallServer() {
    var wb = hostCapabilities && hostCapabilities.experimental && hostCapabilities.experimental['doubao/workbench'];
    return !!(wb && wb.serverRouting === true);
  }

  var DEMO = {
    source: '示例数据（未接入服务）',
    stats: { total: 2, done: 1, running: 1, pending: 0, failed: 0 },
    rows: [
      {
        record_id: 'demo-1',
        title: '示例：可拆卸检修盖的密封改进',
        status: '完成',
        statusKey: 'done',
        count: 1,
        topIdea: '导向定位与轴向压合',
        summary: '先通过导向销定位，再压紧密封圈，减少拆装时的横向摩擦。',
        solutions: [
          {
            title: '导向定位与轴向压合',
            core: '让导向销先找正，最后由锁扣压合密封圈。',
            patents: []
          }
        ]
      },
      {
        record_id: 'demo-2',
        title: '示例：支架振动时的紧固件松动',
        status: '运行中',
        statusKey: 'running',
        count: 0,
        solutions: []
      }
    ]
  };

  var current = null;
  var selectedId = null;
  var pollTimer = null;

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pill(statusKey, status) {
    var cls = ['done', 'running', 'pending', 'failed'].indexOf(statusKey) >= 0 ? statusKey : 'pending';
    return '<span class="pill ' + cls + '">' + escapeHtml(status || '待跑') + '</span>';
  }

  function renderStats(stats) {
    var items = [
      { k: '课题总数', v: stats.total },
      { k: '已完成', v: stats.done },
      { k: '运行中', v: stats.running },
      { k: '待跑 / 失败', v: stats.pending + ' / ' + stats.failed }
    ];
    el.stats.innerHTML = items
      .map(function (i) {
        return '<div class="stat"><div class="k">' + i.k + '</div><div class="v">' + escapeHtml(i.v) + '</div></div>';
      })
      .join('');
    el.stats.hidden = false;
  }

  function renderRows(snapshot) {
    el.rows.innerHTML = snapshot.rows
      .map(function (row) {
        var selected = row.record_id === selectedId ? 'true' : 'false';
        return (
          '<div class="row body" role="row" tabindex="0" data-id="' +
          escapeHtml(row.record_id) +
          '" aria-selected="' +
          selected +
          '">' +
          '<div class="cell" role="cell" title="' + escapeHtml(row.title) + '">' + escapeHtml(row.title) + '</div>' +
          '<div class="cell" role="cell">' + pill(row.statusKey, row.status) + '</div>' +
          '<div class="cell num" role="cell">' + (row.count ? row.count : '—') + '</div>' +
          '<div class="cell muted" role="cell" title="' + escapeHtml(row.topIdea) + '">' + escapeHtml(row.topIdea || '—') + '</div>' +
          '<div class="cell muted num" role="cell">' + escapeHtml(row.updatedAt || '—') + '</div>' +
          '</div>'
        );
      })
      .join('');

    el.table.hidden = snapshot.rows.length === 0;

    Array.prototype.forEach.call(el.rows.querySelectorAll('.row.body'), function (node) {
      function open() {
        selectRow(node.getAttribute('data-id'));
      }
      node.addEventListener('click', open);
      node.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    });
  }

  function selectRow(recordId) {
    if (selectedId !== recordId) setDraftStatus('', '');
    selectedId = recordId;
    renderRows(current);
    renderDetail(findRow(recordId));
  }

  function findRow(recordId) {
    if (!current) return null;
    for (var i = 0; i < current.rows.length; i++) {
      if (current.rows[i].record_id === recordId) return current.rows[i];
    }
    return null;
  }

  function renderDetail(row) {
    if (!row) {
      el.detail.hidden = true;
      el.detailHeading.innerHTML = '';
      el.detailContent.innerHTML = '';
      return;
    }
    el.draft.hidden = current === DEMO || !row.record_id;
    var solutions = (row.solutions || []).filter(Boolean);
    var body = solutions.length
      ? solutions
          .map(function (s) {
            var patents = (s.patents || []).length
              ? '<div class="pn">参考专利：' + (s.patents || []).map(escapeHtml).join(' · ') + '</div>'
              : '';
            return (
              '<div class="item"><div class="t">' +
              escapeHtml(s.title) +
              '</div><div class="d">' +
              escapeHtml(s.core) +
              '</div>' +
              patents +
              '</div>'
            );
          })
          .join('')
      : '<div class="empty">这条记录还没有展开的方案详情。可以让右侧对话里的助手补充，或到多维表格查看原始回执。</div>';

    el.detailHeading.innerHTML =
      '<h3>' +
      escapeHtml(row.title) +
      '</h3><div class="meta">' +
      escapeHtml(row.status || '') +
      ' · 候选 ' +
      (row.count || 0) +
      ' 条' +
      (row.ideaId ? ' · idea ' + escapeHtml(String(row.ideaId).slice(0, 12)) : '') +
      (row.updatedAt ? ' · ' + escapeHtml(row.updatedAt) : '') +
      '</div>';
    el.detailContent.innerHTML =
      (row.summary ? '<div class="item"><div class="d">' + escapeHtml(row.summary) + '</div></div>' : '') +
      body;
    el.detail.hidden = false;
  }

  function setDraftStatus(state, text) {
    el.draftStatus.setAttribute('data-state', state);
    el.draftStatus.textContent = text;
  }

  function draftMessageExtension() {
    var types = hostCapabilities && hostCapabilities.message;
    var extensions = hostCapabilities && hostCapabilities.experimental;
    if (!types || (!types.text && Object.keys(types).length) || !extensions) return null;
    if (extensions['doubao/message']) return 'doubao/message';
    if (extensions['openai/message']) return 'openai/message';
    return null;
  }

  function taskDraftText(task) {
    return [
      '课题：' + task.title,
      '问题原文：\n' + (task.problem || '未填写'),
      '候选数：' + task.count,
      '方案摘要：\n' + (task.summary || '暂无'),
      '参考专利：\n' + (task.referencePatents || '暂无'),
      '补充上下文：\n' + (task.additionalContext || '未填写')
    ].join('\n\n');
  }

  function draftDestination() {
    var context = conversationContext;
    var session = context && context.version === 1 ? context.session : undefined;
    return { target: session === null ? 'new' : 'active', conversationRef: session && session.conversationRef };
  }

  function addTaskToDraft() {
    var recordId = selectedId;
    if (el.draft.disabled || current === DEMO || !findRow(recordId)) return;
    var extension = draftMessageExtension();
    if (!extension) {
      setDraftStatus('err', '当前豆包宿主不支持带入对话草稿');
      return;
    }

    var destination = draftDestination();
    el.draft.disabled = true;
    setDraftStatus('busy', '正在读取课题…');
    callServerTool('task_context', { record_id: recordId })
      .then(function (task) {
        if (selectedId !== recordId || !findRow(recordId)) return;
        var currentDestination = draftDestination();
        if (currentDestination.target !== destination.target ||
            currentDestination.conversationRef !== destination.conversationRef) {
          setDraftStatus('err', '对话已切换，请重新带入');
          return;
        }
        if (!task || task.record_id !== recordId) throw new Error('课题记录已变化，请刷新后重试');

        var text = taskDraftText(task);
        if (text.length > 20000) throw new Error('课题内容超过豆包草稿的长度上限');
        setDraftStatus('busy', '正在写入草稿…');
        return request('ui/message', {
          role: 'user',
          content: [{ type: 'text', text: text }],
          _meta: { [extension]: { target: destination.target, send: false } }
        }).then(function (result) {
          if (selectedId !== recordId) return;
          var outcome = result && result._meta && result._meta['doubao/message'];
          if (outcome && outcome.status === 'drafted') {
            setDraftStatus('ok', '已放入对话草稿，可编辑后发送');
          } else if (outcome && outcome.status === 'cancelled') {
            setDraftStatus('', '已取消带入');
          } else {
            setDraftStatus('err', '未收到草稿确认，请检查对话输入框');
          }
        });
      })
      .catch(function (err) {
        if (selectedId !== recordId) return;
        if (err.message === '请求超时：ui/message') {
          setDraftStatus('err', '未收到草稿确认，请检查对话输入框');
          return;
        }
        setDraftStatus('err', '带入失败：' + err.message);
      })
      .then(function () {
        el.draft.disabled = false;
      });
  }

  function setConn(state, text) {
    el.conn.setAttribute('data-state', state);
    el.conn.textContent = text;
  }

  function showDemo(reason) {
    current = DEMO;
    renderStats(DEMO.stats);
    renderRows(DEMO);
    el.empty.hidden = true;
    el.source.textContent = DEMO.source;
    setConn('demo', reason);
  }

  function showGuide() {
    current = null;
    el.empty.hidden = false;
    el.table.hidden = true;
    el.stats.hidden = true;
    el.source.textContent = '未接入';
  }

  function callServerTool(name, args, timeoutMs) {
    return request('doubao/callServerTool', { server: SERVER, name: name, arguments: args }, timeoutMs)
      .then(parseResult);
  }

  function parseResult(result) {
    var parts = (result && result.content) || [];
    if (result && result.isError) {
      throw new Error(parts.length ? parts[0].text : '工具返回错误');
    }
    if (result && result.structuredContent) return result.structuredContent;
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].type === 'text') return JSON.parse(parts[i].text);
    }
    throw new Error('工具没有返回可解析的内容');
  }

  function normalize(snapshot) {
    var rows = (snapshot.rows || []).map(function (row) {
      return {
        record_id: row.record_id || '',
        title: row.title || '（未命名课题）',
        status: row.status || '待跑',
        statusKey: row.statusKey || 'pending',
        count: row.count || 0,
        topIdea: row.topIdea || '',
        updatedAt: row.updatedAt || '',
        ideaId: row.ideaId || '',
        summary: row.summary || '',
        solutions: row.solutions || []
      };
    });
    var stats = snapshot.stats || {};
    return {
      source: snapshot.source || '多维表格',
      stats: {
        total: stats.total != null ? stats.total : rows.length,
        done: stats.done || 0,
        running: stats.running || 0,
        pending: stats.pending || 0,
        failed: stats.failed || 0
      },
      rows: rows
    };
  }

  function schedulePoll(snapshot) {
    window.clearTimeout(pollTimer);
    if (!snapshot.rows.some(function (r) { return r.statusKey === 'running'; })) return;
    pollTimer = window.setTimeout(function () {
      refresh();
    }, 45000);
  }

  function refresh() {
    if (!handshakeDone || !canCallServer()) return Promise.resolve();
    el.refresh.disabled = true;
    setConn('connecting', '同步中…');
    return callServerTool('board_snapshot', {})
      .then(function (result) {
        var snapshot = normalize(result);
        current = snapshot;
        renderStats(snapshot.stats);
        renderRows(snapshot);
        el.empty.hidden = true;
        el.source.textContent = snapshot.source;
        setConn('live', '已同步 ' + snapshot.rows.length + ' 条');
        if (selectedId) renderDetail(findRow(selectedId));
        schedulePoll(snapshot);
      })
      .catch(function (err) {
        console.warn('[研发试验台] 同步失败', err);
        setConn('error', '同步失败');
        if (!current) showDemo('未接入服务 · 示例数据');
      })
      .then(function () {
        el.refresh.disabled = false;
      });
  }

  function setHint(state, text) {
    el.hint.setAttribute('data-state', state);
    el.hint.textContent = text;
  }

  function submitProblem() {
    var text = (el.problem.value || '').trim();
    if (!text) {
      setHint('err', '先写一句具体的问题');
      el.problem.focus();
      return;
    }
    if (!handshakeDone || !canCallServer()) {
      setHint('err', '桥接服务未接入，提交不可用');
      return;
    }

    el.submit.disabled = true;
    setHint('busy', '提交中…');
    callServerTool('task_enqueue', { title: text.slice(0, 24), problem: text, count: 2 }, 90000)
      .then(function (data) {
        el.problem.value = '';
        setHint('ok', '已提交 · ' + (data.record_id || '') + ' · 后台运行中，约 2 分钟出回执');
        return refresh();
      })
      .catch(function (err) {
        setHint('err', '提交失败：' + (err && err.message ? err.message : err));
      })
      .then(function () {
        el.submit.disabled = false;
      });
  }

  el.submit.addEventListener('click', submitProblem);
  el.draft.addEventListener('click', addTaskToDraft);
  el.problem.addEventListener('keydown', function (event) {
    // 宿主沙箱禁用表单提交，用 Ctrl/Cmd+Enter 走自己的逻辑
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submitProblem();
  });

  el.refresh.addEventListener('click', function () {
    refresh();
  });

  connect()
    .then(function () {
      if (!canCallServer()) {
        showDemo('未接入服务 · 示例数据');
        return;
      }
      setConn('connecting', '连接中…');
      return refresh();
    })
    .catch(function (err) {
      console.error('[研发试验台] 握手失败', err);
      setConn('error', '工作台连接失败');
      showGuide();
    });
})();
