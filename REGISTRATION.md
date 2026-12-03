# 四个免费模型注册与额度手册（NVIDIA / Cohere / Cloudflare）

更新：2026-12-03。四个模型来自三家网站：NVIDIA 1 个、Cohere 1 个、Cloudflare 2 个。全部走官方免费档，不绑卡。注册时用同一个邮箱即可；邮箱验证码、人机验证、手机短信必须本人完成，脚本不能代替。

本手册分三部分：手动注册步骤、四个模型的详细说明、免费额度与规则（官网核实口径与实测口径分开写，不混）。

## 一、手动注册步骤

### 1. NVIDIA — Nemotron 3.5 Super VL 120B A12B

- 注册/登录：https://build.nvidia.com/
- 登录方式：邮箱，或页面提供的 Google / GitHub 登录（以页面实际显示为准）。
- 步骤：注册或登录 → 完成邮箱验证 → 按提示填 Cloud Account 名称 → 完成手机短信验证（生成 key 前通常必需）→ 打开 https://build.nvidia.com/settings/api-keys → 点 Generate API Key → 给 key 起名 → 立即复制保存（key 只完整显示一次）。
- 接口地址：https://integrate.api.nvidia.com/v1
- 模型 ID：`nvidia/nemotron-3.5-super-vl-120b-a12b`
- 常见卡点：短信收不到时不要反复重试同一号码，先等几分钟再试；key 生成后没保存就只能重新生成。

### 2. Cohere — Command A

- 注册/登录：https://dashboard.cohere.com/
- 登录方式：邮箱，或 Google / GitHub 单点登录。
- 步骤：注册或登录 → 完成邮箱验证 → 进控制台 → 左侧 API Keys → 复制自动生成的 Trial key（试用 key 注册后自动生成，不用手动创建）。
- 接口地址：https://api.cohere.ai/compatibility/v1
- 模型 ID：`command-a-03-2025`
- 常见卡点：Trial key 是评估用途；要正式商用需升级 Production key（要绑付款方式），本方案不升级。

### 3. Cloudflare — Llama 4 Scout 与 Llama 3.2 3B

- 注册/登录：https://dash.cloudflare.com/
- 步骤：邮箱注册 → 点邮箱验证链接（过期就在控制台重发）→ 登录后进 AI → Workers AI → 选 Use REST API → 点 Create a Workers AI API Token → 检查预填权限 → Create API Token → Copy API Token 并保存 → 在同一页记下 Account ID。
- 接口地址：https://api.cloudflare.com/client/v4/accounts/<你的AccountID>/ai/v1
- 模型 ID：`@cf/meta/llama-4-scout-17b-16e-instruct`（较强）、`@cf/meta/llama-3.2-3b-instruct`（省额度兜底）
- 常见卡点：Account ID 和 Token 缺一不可；不要升级 Workers Paid 计划，免费档够用；Token 只显示一次，丢了就重新建一个。

## 二、四个模型详细说明

### 1. NVIDIA Nemotron 3.5 Super VL 120B A12B

- 公司：NVIDIA（美国）。模型 ID：`nvidia/nemotron-3.5-super-vl-120b-a12b`。
- 规模：120B 总参数、12B 激活参数，Mamba-2 与 Transformer 混合的 MoE 架构，带视觉编码器。
- 能力：文本、图片、视频输入，文本输出；上下文最高 1M tokens；推理模式可开可关。
- 官方测评（NVIDIA 模型卡，NeMo Gym 口径）：GPQA-Diamond 约 89.5、SWE-bench Verified 约 71.1、MMLU-ProX 约 76.9。不同机构的测评口径不同，数字只作同档参考。
- 在本方案中的角色：第一顺位主力。推理与代码账面最强，长上下文暗号题实测通过。
- 注意：它是推理模型，输出额度给太小时会把额度耗在思考上、正文变空；调用时给足 max_tokens。

### 2. Cohere Command A（command-a-03-2025）

- 公司：Cohere（加拿大）。模型 ID：`command-a-03-2025`。
- 规模：111B 参数，上下文 256K tokens，单次最大输出 8,000 tokens。
- 能力：企业向模型，强项是工具调用、RAG（检索增强）、智能体、多语言。
- 在本方案中的角色：第二顺位。NVIDIA 不可用时接手，长输入实测答对。
- 注意：免费 Trial key 是评估用途，有月度次数上限（见下），省着用。

### 3. Cloudflare Llama 4 Scout 17B 16E

- 公司：Meta 的模型，Cloudflare 托管。模型 ID：`@cf/meta/llama-4-scout-17b-16e-instruct`。
- 规模：17B 参数、16 个专家（MoE），原生多模态。
- 能力：文本与图片理解，日常问答与长上下文够用，推理深度弱于前两家。
- 在本方案中的角色：第三顺位。
- 计价（Neurons）：输入 24,545 / 百万 tokens，输出 77,273 / 百万 tokens。

### 4. Cloudflare Llama 3.2 3B

- 公司：Meta 的模型，Cloudflare 托管。模型 ID：`@cf/meta/llama-3.2-3b-instruct`。
- 规模：3B 参数，纯文本，多语言对话优化。
- 能力：四款中最弱，适合简单聊天与兜底；复杂推理明显吃力。
- 在本方案中的角色：第四顺位兜底，最省额度。
- 计价（Neurons）：输入 4,625 / 百万 tokens，输出 30,475 / 百万 tokens。
- 注意：Cloudflare 模型页已标注该模型 Deprecated（2026-11-20），目前仍可调用，但要预备替代模型。

## 三、免费额度与规则（官网口径）

### NVIDIA

- 官网公开页没有公布固定的日额度或月额度数字。模型卡只说明试用服务受 NVIDIA API Trial Terms 约束。
- 注册时账号页显示 Rate Limit Up to 40 RPM（每分钟约 40 次），这是 2026-12-02 注册时的实测观察，以自己账号页显示为准。
- 网上流传的“每月 1,000 / 5,000 次”说法未在 NVIDIA 官方公开页核实到，本手册不把它写成保证。
- 实测参考：2026-12-02 按每次约 1.24 万输入 token 的强度连发 300 次全部成功、未触发限流，平均约 3.1 秒。300 次是预设上限，日上限未测到，不代表长期保证。
- 规则：免费原型档会记录输入输出用于改进产品，密码、证件、健康、财务等敏感内容不要发。

### Cohere

- 官网口径：Trial key（评估 key）免费但受限，限额为每月 1,000 次 API 调用（所有端点合计）。
- 速率：Command A 的 Trial 限速为 20 次/分钟；Production 为 500 次/分钟。
- 规则：Trial key 用于评估与开发，不用于正式生产/商用；升级 Production 需要绑付款方式，本方案不升级。
- 用法建议：每月 1,000 次是硬上限，排在 NVIDIA 之后，只在主力不可用时消耗。

### Cloudflare Workers AI

- 官网口径：免费档每天 10,000 Neurons，两个模型共用同一份额度；所有限额每天 00:00 UTC 重置（罗马时间凌晨 1 点，夏令时凌晨 2 点）。超限后请求直接失败（429），不会自动扣费；要超过免费量必须主动升级 Workers Paid。
- Neurons 是 Cloudflare 按模型 GPU 计算量折算的计量单位，不同模型单价不同（见上表）。
- 估算方法：一次请求的 Neurons ≈ 输入 tokens × 输入单价 + 输出 tokens × 输出单价（单价按每百万 tokens 折算）。以每次约 12,400 输入、500 输出估算：Llama 3.2 3B 约 73 Neurons，Llama 4 Scout 约 343 Neurons。
- 实测提醒：2026-12-02 实测 Llama 3.2 3B 在约 12K 输入下连跑 651 次后触发 429，与简单按表相乘的估算不完全一致（可能与输出长度、缓存有关）；2026-12-03 早晨 00:00 UTC 后额度一度仍未恢复。结论：估算只作参考，真实余量以 Cloudflare 控制台和是否返回 429 为准。
- 规则：免费档不要升级 Paid；Token 权限只给 Workers AI，不要给全账号权限。

## 四、接入 YixiuGateway

把三家的 key 填进 config.json 对应 providers 的 apiKey（或用 apiKeyEnv 环境变量），groups.free-eco 顺序保持：

1. nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b
2. cohere/command-a-03-2025
3. cloudflare/@cf/meta/llama-4-scout-17b-16e-instruct
4. cloudflare/@cf/meta/llama-3.2-3b-instruct

客户端设置：接口地址填网关地址加 /v1，模型填 group/free-eco。

## 五、安全红线

- key 只放自己电脑，不要发到聊天、不要放共享网盘、不要写进公开仓库。
- 曾在聊天里出现过的 key，长期使用前建议在各站控制台作废重建。
- 只用官方免费档单账号，不多账号绕限额，不转售、不共享密钥。
- 敏感内容（密码、证件、健康、财务、客户资料）不走免费档。
- 额度与规则以各家官网为准，本手册核实日期 2026-12-03，官网改规则时以官网为准。
