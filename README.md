# 豆包插件和研发试验台

根目录的 `plugin.json` 和 `mcp.json` 定义原有的最小 MCP 插件。研发试验台的豆包工作台包在 `olv92-workbench/`，桥接服务和首页源码在 `olv92-bridge/`。

## 本地运行研发试验台

使用 Node.js 18+ 和带 `dbx` 的豆包开发工具。

1. 从仓库根目录进入 `olv92-bridge/bridge/`，把 `config.example.json` 复制为 `config.json`。填写飞书应用凭证、目标多维表格及 TRIZ MCP 的 URL。也可以通过 `FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`FEISHU_APP_TOKEN`、`FEISHU_TABLE_ID` 和 `TRIZ_MCP_URL` 提供相应配置。
2. 将飞书应用加入目标多维表格并授予编辑权限。使用已有表时配置字段映射，需要建表时运行 `node server.js --init`。
3. 运行 `node server.js --check` 检查服务连接，再用 `node server.js` 启动 bridge。默认 MCP 地址为 `http://127.0.0.1:8787/mcp`。
4. 将 `olv92-bridge/mcp.example.json` 复制到 `olv92-workbench/mcp.json`。如果 bridge 配置了其他端口，同步更新这里的 URL。
5. 从 `olv92-workbench/` 运行 `dbx dev --agent` 预览。部署到其他环境时，把工作台的 `base` 指向部署后的 HTTPS MCP 地址。

## 修改首页

从 `olv92-bridge/home-src/` 运行以下命令。`home.js` 会写入工作台包供豆包宿主加载。

```sh
npm ci
npm run build
```

## 任务流转

首页通过 `task_enqueue` 建立飞书任务并取得 `record_id`。Bridge 单并发执行 TRIZ 分析，把结果写回同一条记录。首页调用 `board_snapshot` 读取状态，快照里有运行中记录时每 45 秒刷新。进程重启会清空内存队列，未完成的任务可在确认未执行后改回「待跑」，再用 `node server.js --once` 处理。
