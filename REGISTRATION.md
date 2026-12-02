# 四个模型注册教程（NVIDIA / Cohere / Cloudflare）

四个模型来自三家网站：NVIDIA 1 个、Cohere 1 个、Cloudflare 2 个。全部免绑卡。注册时用同一个邮箱即可；验证码、人机验证、手机短信须本人完成。

## 1. NVIDIA — Nemotron 3.5 Super VL 120B

- 注册/登录：https://build.nvidia.com/
- 取 key：登录后打开 https://build.nvidia.com/settings/api-keys ，点 Generate API Key，key 只显示一次，立即保存
- 步骤：邮箱注册 → 邮箱验证码 → 填 Cloud Account 名称 → 手机短信验证（生成 key 前必需）→ 生成 key
- 接口地址：https://integrate.api.nvidia.com/v1
- 模型 ID：nvidia/nemotron-3.5-super-vl-120b-a12b
- 额度：无公布每日上限，限速约 40 次/分钟；免费原型档会记录输入输出用于改进产品，敏感内容不要发

## 2. Cohere — Command A

- 注册/登录：https://dashboard.cohere.com/
- 取 key：登录后左侧 API Keys，复制 Trial key
- 步骤：邮箱注册 → 邮箱验证 → 进控制台复制试用 key
- 接口地址：https://api.cohere.ai/compatibility/v1
- 模型 ID：command-a-03-2025
- 额度：试用 key 约 1,000 次/月，非商用；省着用，排在 NVIDIA 之后兜底

## 3. Cloudflare — Llama 4 Scout 与 Llama 3.2 3B

- 注册/登录：https://dash.cloudflare.com/
- 取令牌：登录后左侧 AI → Workers AI，按页面提示创建 API Token（选 Workers AI 模板）；同时记下页面上的 Account ID
- 步骤：邮箱注册 → 邮箱验证链接（过期就重发）→ Workers AI 页建令牌 → 记下 Account ID
- 接口地址：https://api.cloudflare.com/client/v4/accounts/<你的AccountID>/ai/v1
- 模型 ID：@cf/meta/llama-4-scout-17b-16e-instruct（主力）、@cf/meta/llama-3.2-3b-instruct（兜底）
- 额度：每天 10,000 Neurons，00:00 UTC（罗马时间凌晨 1 点）重置；不要升级 Paid 计划

## 接入 YixiuGateway

把三家的 key 填进 config.json 对应 providers 的 apiKey（或用 apiKeyEnv 环境变量），groups.free-eco 顺序保持：

1. nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b
2. cohere/command-a-03-2025
3. cloudflare/@cf/meta/llama-4-scout-17b-16e-instruct
4. cloudflare/@cf/meta/llama-3.2-3b-instruct

注意：key 只放自己电脑，不要发到聊天、不要放共享网盘；曾在聊天里出现过的 key，长期使用前建议在各站控制台作废重建。
