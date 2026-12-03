# YixiuGateway Windows 桌面版

YixiuGateway 桌面版是一个免安装的 Windows 便携软件：双击 `YixiuGateway-Portable.exe` 就能打开界面，同时在本机启动一个 OpenAI 兼容网关。其他软件只需要填本机或局域网地址，就能通过这个网关调用多个免费模型接口。

它解决的问题很简单：免费接口通常一家一个 Key、额度各算各的、某一家限流就断。桌面版把多家接口、多把 Key、额度估算、请求日志和外网临时地址放在一个界面里管理，调用时自动按顺序或均衡方式选 Key，失败自动换下一把或下一家。

## 界面功能

左侧导航有六个页面：

- **总览**：今日调用次数、成功率、Token 用量、平均耗时、每家额度估算、Key 健康状态。
- **API 服务**：本机地址、局域网地址、外网地址、模型 ID、网关令牌状态，一键复制填写信息。
- **Key 池**：每把 Key 的供应商、模型、状态（可用/冷却/无效）、今日用量、启用开关、测试和删除按钮。
- **Cloudflare 隧道**：生成、重置、停止临时外网地址，并复制外网填写信息。
- **表格导入**：填 Google 表格链接，一键把表格里的 Key 导入软件。
- **请求日志**：最近请求的时间、模型、供应商、状态码、耗时、Token，可按全部/成功/失败筛选。

## 整体流程

```text
你的软件（聊天工具/脚本/其他客户端）
        │  OpenAI 兼容请求：POST /v1/chat/completions
        ▼
YixiuGateway 桌面版（本机 127.0.0.1:3427）
        │  按路由表选供应商和 Key
        ├─► NVIDIA（Nemotron 3.5 Super VL）
        ├─► Cohere（Command A）
        ├─► Cloudflare（Llama 4 Scout / Llama 3.2 3B）
        └─► 其他 OpenAI 兼容接口（表格导入或手动添加）
        │
        ▼
返回结果给你的软件；用量和状态记入本地日志（只记元数据，不记对话内容）
```

请求处理顺序：

1. 客户端把请求发到网关，模型名填 `group/free-eco`（或某个具体模型 ID）。
2. 网关按路由表从上到下找目标：顺序模式先用排在前面的 Key，均衡模式先用今日调用最少的 Key。
3. 某把 Key 返回 429（限流）时进入 30 分钟冷却，自动换下一把；返回 401/403 时标记为无效，不再使用。
4. 某家全部失败时自动切到下一家；全部失败才把错误返回给客户端。
5. 每次请求只记录元数据：时间、供应商、模型、状态码、耗时、Token 数。不记录对话内容，不记录 Key。

## 调度模式

- **顺序模式（sequential）**：按路由表顺序用，适合“先用最好的，限流再换”的场景。
- **均衡模式（balanced）**：在同组目标里优先选今日调用次数最少的 Key，适合多把 Key 分摊额度。

两种模式都保留失败切换：限流冷却、无效标记、5xx 和超时自动换下一个目标。

## Key 管理

Key 有三种进入方式：

1. **手动添加**：在 Key 池页面选供应商、填模型 ID 和 Key，保存立即生效。
2. **Google 表格导入**：把 Key 写进一张 Google 表格，在软件里填表格链接导入（表头见下）。
3. **旧配置迁移**：第一次启动时，如果本机已有旧版 YixiuGateway 配置，会自动迁移供应商和 Key，不用重填。

同一个模型可以有多把 Key：手动添加多次，或在表格里多加几行即可。均衡模式会把调用分摊到多把 Key 上。

## Google 表格表头

表格第一行必须是表头，软件按列名读取（列名大小写不敏感）：

| 列名 | 必填 | 说明 |
| --- | --- | --- |
| `provider` | 是 | 供应商标识，如 `nvidia`、`cohere`、`cloudflare`、`gemini` |
| `model` | 是 | 模型 ID，如 `nvidia/nemotron-3.5-super-vl-120b-a12b` |
| `key` | 是 | API Key。空行会被跳过 |
| `baseUrl` | 否 | 接口地址。不填则用该供应商的默认地址 |
| `label` | 否 | 这把 Key 的备注名，如“主力 Key” |
| `enabled` | 否 | 预留列，当前版本导入后默认启用 |
| `priority` | 否 | 预留列，当前版本按表格顺序导入 |
| `note` | 否 | 备注，软件不读取 |

示例行：

```csv
provider,model,key,baseUrl,label,enabled,priority,note
nvidia,nvidia/nemotron-3.5-super-vl-120b-a12b,你的Key,https://integrate.api.nvidia.com/v1,主力Key,TRUE,1,
gemini,gemini-3.1-flash-lite,你的Key,https://generativelanguage.googleapis.com/v1beta/openai/,Gemini预留,FALSE,5,模型ID以AI Studio显示为准
```

导入要求：表格必须设为“知道链接的人可查看”，软件才能读取。注意：链接可查看意味着拿到链接的人能看到表里的 Key，所以只把链接发给自己，不要公开。导入时按“供应商 + Key”去重，重复导入只会更新不会重复添加。

## 外网访问（Cloudflare 临时隧道）

不在家时想用家里的网关，在隧道页面点“生成地址”即可。软件会调用 Cloudflare 临时隧道（Quick Tunnel），生成一个 `https://随机词.trycloudflare.com` 地址，不需要域名、不需要 Cloudflare 账号。

安全规则：

- 外网请求必须带网关令牌（在 API 服务页查看/重置），无令牌一律 401。
- 外网不能改设置、不能看 Key、不能导入表格；管理操作只允许本机（除非手动开启远程管理）。
- 局域网内可免令牌使用（可在设置里改）。

临时隧道的限制：地址随机、软件或隧道进程停止后失效、Cloudflare 不保证可用性、短时间内频繁新建可能被限流。需要长期稳定外网地址时，应改用带自有域名的正式 Tunnel。

## 数据与配置

- 数据目录：与 exe 同目录的 `YixiuGatewayData` 文件夹，拷走整个文件夹即可迁移。
- `config.json`：供应商、Key、路由、调度模式、令牌、表格链接。含 Key，不要外发。
- `usage.jsonl`：用量日志，只含元数据。
- 界面里显示的 Key 永远是脱敏的（只露头尾），接口返回也只给脱敏信息。

配置结构（简化）：

```json
{
  "version": 4,
  "gatewayToken": "网关令牌",
  "routingMode": "sequential",
  "sheetUrl": "Google 表格链接",
  "providers": [
    { "id": "nvidia", "baseUrl": "https://integrate.api.nvidia.com/v1",
      "models": ["nvidia/nemotron-3.5-super-vl-120b-a12b"],
      "keys": [{ "id": "...", "label": "主力Key", "key": "...", "enabled": true }] }
  ],
  "routes": [
    { "provider": "nvidia", "model": "nvidia/nemotron-3.5-super-vl-120b-a12b", "enabled": true }
  ]
}
```

## 本地接口

| 接口 | 说明 |
| --- | --- |
| `GET /health` | 健康检查 |
| `GET /v1/models` | 模型列表（含 `group/free-eco`） |
| `POST /v1/chat/completions` | OpenAI 兼容聊天接口，支持流式 |
| `GET /api/state` | 界面数据：用量、Key 状态、额度估算、日志 |
| `POST /api/keys` | 添加 Key |
| `POST /api/keys/toggle` / `POST /api/keys/delete` | 启用/停用、删除 Key |
| `POST /api/keys/test` | 测试单把 Key |
| `POST /api/routing` | 切换顺序/均衡模式 |
| `POST /api/sheet/import` | 从 Google 表格导入 Key |
| `POST /api/token/reset` | 重置网关令牌 |
| `POST /api/tunnel/start` / `stop` / `reset` | 临时隧道生成/停止/重置 |
| `GET/POST /api/settings` | 读取/保存设置（Key 脱敏返回） |

管理接口只允许本机访问；外网请求走 `/v1/*` 且必须带令牌。

## 代码结构

```text
desktop/
├─ main.js          Electron 主进程：开窗、启动内嵌网关、便携数据目录
├─ package.json     版本与打包配置（electron-builder 便携版）
├─ src/
│  └─ server.js     网关核心：路由调度、Key 池、表格导入、隧道、用量统计（Node 标准库，零依赖）
└─ renderer/
   ├─ index.html    界面结构
   ├─ styles.css    界面样式
   └─ app.js        界面逻辑：拉状态、渲染、按钮操作
```

网关核心只用 Node 标准库，没有第三方依赖，没有遥测，没有自动更新检查，除了你配置的供应商接口和 Cloudflare 隧道外不向外发任何请求。

## 自己打包

需要 Node.js（建议 20 以上）和 Windows 电脑：

```powershell
cd desktop
npm install
npm run dist
```

产物在 `desktop/dist/YixiuGateway-Portable.exe`，免安装、双击运行。开发调试：

```powershell
npm start
```

冒烟测试（启动后自检并退出，结果写 `YixiuGatewayData/smoke.json`）：

```powershell
.\YixiuGateway-Portable.exe --smoke-test
```

## 已知限制

- Cloudflare 临时隧道地址不固定、可能被限流，只适合临时外网使用。
- 额度条是按官方单价和本地日志估算的，真实余量以各供应商控制台为准。
- 免费档接口可能记录输入用于改进产品，敏感内容（密码、证件、财务、客户资料）不要走免费档。
- `Llama 3.2 3B` 已被 Cloudflare 标注弃用，目前仍可调用，后续可能下线，届时在 Key 池换模型即可。

## 许可证

MIT。仓库不含任何真实 Key；示例配置里的 Key 均为占位符。
