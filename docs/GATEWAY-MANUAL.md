# YixiuGateway（易修网关）说明书

更新：2026-12-03。

## 这是什么

YixiuGateway 是自研的一个小型 AI 路由网关。名字就是 YixiuGateway，中文叫易修网关。它把多家 AI 供应商的接口收拢成一个统一入口：你的软件只连这一个入口、只填一个模型名，网关在后台按顺序挨家试，哪家能用就用哪家。

一句话原理：软件发请求 → 网关按顺序转发给第一家 → 成功就返回答案 → 失败（限流、报错、超时）就自动换下一家 → 全程只记用量数字，不记对话内容。

## 为什么自己做

现成的大网关有几千个文件，普通用户根本审不完，里面有没有遥测、有没有偷偷外发数据，很难说清。个人多供应商场景其实只需要三件事：接请求、按顺序转发、失败换下一家。YixiuGateway 只做这三件事，核心程序一个文件、约 300 行、零第三方依赖，谁都能从头审到尾。

## 工作原理（一步步）

1. 你的软件按 OpenAI 兼容格式把请求发到网关的 `/v1/chat/completions`，模型名填 `group/free-eco`。
2. 网关查配置里的路由组，拿到顺序表：NVIDIA → Cohere → Cloudflare Scout → Cloudflare 3B。
3. 网关先做脱敏：把消息里的邮箱、疑似密钥字符串遮掉（可关），再转发给第一家。
4. 第一家返回成功，网关把答案原样返回给软件（支持流式，逐字输出不断）。
5. 第一家返回 429（限流）、5xx（服务器错）或超时，网关自动换下一家重试，直到成功或全部失败。
6. 每条请求在日志里记一行：时间、实际用的哪家、状态码、耗时、token 用量。不记提示词、不记答案、不记 key。
7. 仪表盘页面读日志，显示调度顺序、每家今天调用了几次、成功几次、用了多少 token、平均耗时、最近 20 条请求。

## 每个文件是干什么的

| 文件 | 作用 |
|---|---|
| `gateway.js` | 核心程序，全部功能都在这一个文件里：接请求、路由、故障切换、脱敏、日志、仪表盘页面 |
| `config.json` | 你的配置：供应商地址、key、路由顺序、端口。只放自己电脑，不公开 |
| `config.example.json` | 配置模板，照着填成自己的 config.json，里面没有真 key |
| `usage.jsonl` | 用量日志，一行一条，只记元数据（时间、供应商、状态、耗时、token 数） |
| `test.js` | 自带测试，验证无令牌拦截、故障切换、日志不记内容三件事 |
| `REGISTRATION.md` | 四个模型的注册与额度手册 |
| `docs/GATEWAY-MANUAL.md` | 本说明书 |
| `docs/architecture.svg` | 工作原理图（画布图） |
| `install-windows.ps1` | Windows 自动部署脚本 |
| `chrome-helper/` | Chrome 注册助手插件（打开官方注册页并给出步骤清单） |
| `AUDIT.md` | 对 Magpie 等现成网关的审查记录 |
| `LICENSE` | MIT 开源许可证 |

## 核心程序 gateway.js 内部结构

- 配置读取：启动时读 config.json，key 可以直接写，也可以写环境变量名（apiKeyEnv），程序从环境变量取。
- 路由组：groups 里每个组是一串 `供应商/模型`，按顺序试。
- 故障切换：只对 429、5xx、超时换下一家；参数错误这类 4xx 不换（换了也一样错）。
- 脱敏：发送前把邮箱形态、长密钥形态的字符串替换成占位符，防止无意间把敏感信息发给免费档。
- 令牌：默认只监听本机（127.0.0.1）时不需要令牌；监听局域网地址时强制要求 gatewayToken，除非配置里明确关掉（requireToken=false），关掉的代价是局域网内任何设备都能调用。
- 仪表盘：根路径 `/` 是用量页面，`/api/stats` 给页面提供统计数据，`/v1/models` 列出可用模型组。

## 手动部署（Windows）

1. 装 Node.js（官网 nodejs.org 下 LTS 版，一路下一步）。
2. 把 gateway.js、config.example.json 放到一个文件夹，例如 `C:\YixiuGateway\`。
3. 把 config.example.json 复制一份改名 config.json，填三家的 key 和 Cloudflare 的 Account ID。
4. 在该文件夹打开终端，运行 `node gateway.js`。
5. 浏览器打开 http://127.0.0.1:3427/ 看到仪表盘即成功。
6. 软件里填：接口地址 http://127.0.0.1:3427/v1，模型 group/free-eco。
7. 要开机自启：任务计划程序建一个登录时运行 `node C:\YixiuGateway\gateway.js` 的任务。

## 手动部署（Linux / macOS）

1. 装 Node.js。
2. 放好 gateway.js 与 config.json，运行 `node gateway.js`。
3. 自启可用 systemd 服务或 launchd，命令同上，工作目录指向网关文件夹。

## 自动部署（Windows）

运行仓库里的 `install-windows.ps1`（右键用 PowerShell 运行，或在终端执行）。脚本会：

1. 在 `C:\YixiuGateway\` 建文件夹，把 gateway.js 和配置模板复制进去；
2. 若 config.json 不存在，用模板生成一份并提示你填 key；
3. 建一个登录自启的计划任务并立即启动网关；
4. 打开仪表盘页面确认。

脚本不包含任何 key，也不联网下载东西；key 仍由你自己填进 config.json。

## Chrome 注册助手

`chrome-helper/` 是一个 Chrome 插件：在 Chrome 扩展页打开开发者模式、加载已解压的扩展程序、选这个文件夹即可。点插件图标会出现三个按钮，分别打开 NVIDIA、Cohere、Cloudflare 的官方注册/取 key 页面，并附步骤清单。它借用你 Chrome 里已经登录的 Google 账号会话打开页面，但登录确认、短信验证码、人机验证、复制 key 仍须你本人完成——这几步任何脚本都不能代替，代替就是绕验证。插件不读取、不保存你的密码和 key。

## 常见问题

- 软件连不上：先看网关窗口有没有报错，再确认端口没被占用，仪表盘能打开说明网关在跑。
- 回答为空：推理模型输出额度太小，把 max_tokens 调大。
- 某家一直 429：那家额度用完了，网关会自动切下一家；Cloudflare 看控制台余量，Cohere 看本月次数。
- 想换顺序：改 config.json 里 groups.free-eco 的顺序，重启网关生效。
- 想加新供应商：providers 里加一家、groups 里加一行，重启即可。

## 安全说明

- config.json 不要公开、不要进共享网盘、不要进公开仓库；优先用 apiKeyEnv 把 key 放环境变量。
- 局域网使用请设 gatewayToken；关掉令牌只适合完全可信的家庭局域网。
- 免费档可能记录输入用于改进产品，敏感内容不要走免费档。
- 网关本身无遥测、无自动更新、无对外请求（只连你配置的供应商）。
