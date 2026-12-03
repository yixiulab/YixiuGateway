# YixiuGateway 新手教程：本地版与服务器版

YixiuGateway 把 NVIDIA、Cohere、Cloudflare 三家免费 AI 收拢成一个入口：你的软件只填一个地址、一个模型名，网关按顺序自动切换，哪家限流就换下一家。全程不用改配置文件，Key 在网页输入框里粘贴保存。

先按 [注册手册](../REGISTRATION.md) 拿到三家 API Key，再回来装网关。

## 本地版（自己的 Windows 电脑，推荐新手）

![本地版三步](tutorial-local.svg)

### 第 1 步：运行安装脚本

1. 先装 Node.js（官网下载 LTS 版，一路下一步即可）。
2. 下载 YixiuGateway，把 gateway.js 与 install-windows.ps1 放在同一文件夹。
3. 右键 install-windows.ps1 → 使用 PowerShell 运行。它会把网关装到 C:\YixiuGateway，设好开机自启，并自动打开设置页。

### 第 2 步：粘贴 Key

设置页里每家一个输入框：

- NVIDIA：粘贴 build.nvidia.com 生成的 Key，点「测试连接」，显示「通了」即成功。
- Cohere：粘贴控制台 Trial key，同样测试。
- Cloudflare：粘贴 Workers AI Token，并把接口地址里的 YOUR_ACCOUNT_ID 换成你的 Account ID，再测试。
- 点「保存设置」。保存过的 Key 不用重填，留空表示保持不变。

### 第 3 步：软件里填三行

- 接口地址：http://127.0.0.1:3427/v1
- API Key：留空（本地版不用填）
- 模型：group/free-eco

用量随时看 http://127.0.0.1:3427/ ：今日调用、Tokens、额度估算、最近请求一目了然。

## 服务器版（Linux VPS）

![服务器版三步](tutorial-server.svg)

### 第 1 步：一键安装

1. 服务器装好 Node.js 18 或更新版本。
2. 把 gateway.js 与 install-server.sh 传到服务器同一目录，运行 `bash install-server.sh`。
3. 脚本会装到 /opt/yixiu-gateway、生成网关令牌、建 systemd 服务并启动。**把打印出的令牌保存好**，软件里 API Key 就填它。

### 第 2 步：填 Key

网关默认只监听服务器本机（外网进不来，更安全）。用 SSH 隧道打开设置页：

```
ssh -L 3427:127.0.0.1:3427 root@你的服务器
```

然后浏览器打开 http://127.0.0.1:3427/settings ，先在用量页用令牌登录，再粘贴三家 Key 保存并逐个测试连接。

### 第 3 步：软件里填三行

- 接口地址：http://127.0.0.1:3427/v1（软件和网关在同一台服务器时）
- API Key：安装时生成的网关令牌
- 模型：group/free-eco

## 外网访问：Cloudflare Tunnel（本地版和服务器版都适用）

出门在外也要用时，用 Cloudflare Tunnel 把网关接到你的域名上。它不需要公网 IP，不用开路由器端口，网关仍然只监听本机 `127.0.0.1:3427`，外面只能经 HTTPS 和网关令牌进来。

### 先在网关里打开外网安全

1. 在本机打开设置页 `http://127.0.0.1:3427/settings`。
2. 在「外网访问与安全」里填一个网关令牌，勾选「打开外网访问（强制令牌）」，保存。
3. 「允许外网改设置」保持关闭。以后改 Key 仍在本机或 SSH 隧道里改，不从公网改。

保存后，软件里的 API Key 就填这个网关令牌。没有令牌的外网请求会被拒绝；带 Cloudflare 外网标记的请求也会被当作外网请求处理，不能借本机通道绕过令牌。

### 在 Cloudflare 建 Tunnel

1. 域名先加到 Cloudflare，DNS 由 Cloudflare 管理。
2. 打开 Cloudflare Zero Trust → Networks → Tunnels，新建一个 Tunnel，名字随意，例如 `yixiu-gateway`。
3. 按页面给的命令在运行网关的机器上安装并启动 `cloudflared`。这一步会用到 Tunnel 令牌，只保存在那台机器上，不要发到聊天或公开仓库。
4. 给 Tunnel 加一个 Public Hostname：子域名例如 `home-gateway` 或 `vps-gateway`，Service 填 `http://127.0.0.1:3427`。
5. 保存后，Cloudflare 会自动给这个子域名建好 DNS 记录。你不需要把域名解析到家里 IP，也不要把 3427 端口映射到公网。

本地电脑和 VPS 可以各建一个 Tunnel、两个子域名：家里电脑用 `home-gateway.你的域名`，VPS 用 `vps-gateway.你的域名`。哪台机器开着，就用哪台的地址。

### 软件里改三行

- 接口地址：`https://home-gateway.你的域名/v1`（VPS 则换成 `https://vps-gateway.你的域名/v1`）
- API Key：网关令牌
- 模型：`group/free-eco`

### 外网安全清单

- 网关令牌要够长，不要和任何网站密码相同；泄露就换令牌并重启网关。
- 不要把 `3427` 端口直接暴露到公网；外网只走 Tunnel 的 HTTPS 域名。
- 设置页不要从公网改 Key；需要改时回本机或用 SSH 隧道。
- Cloudflare 里可再给这个子域名开 WAF/限流；但最关键的仍是网关令牌。
- 免费档可能记录输入，密码、证件、健康、财务等敏感内容不要走免费档。

## 常见问题

- **测试连接没通**：先看状态码。401 多半是 Key 粘错或带了空格；404 多半是接口地址或模型 ID 写错；429 是这家免费额度用完，等重置或靠网关自动切下一家。
- **软件说模型不存在**：模型名要填 group/free-eco，不要填错成单家模型名。
- **改了 Key 要重启吗**：不用，保存后立即生效。
- **Key 安全吗**：Key 只存在运行网关的那台机器的 config.json 里，网关不上传、不遥测；用量日志只记数字，不记对话内容。
- **本地版和服务器版选哪个**：自己一台电脑用选本地版；想多台设备共用、或软件跑在服务器上选服务器版。
- **外网访问没通**：先查三件事：Tunnel 是否在线、Public Hostname 是否指向 `http://127.0.0.1:3427`、软件 API Key 是否填了网关令牌。返回 401 多半是令牌没填或填错。

## 安全红线

- 只用官方免费档单账号，不多账号绕限额，不转售、不共享密钥。
- 服务器版务必带网关令牌；令牌泄露就改 config.json 里的 gatewayToken 后重启服务。
- 密码、证件、健康、财务等敏感内容不走免费档。
