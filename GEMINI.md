# 会议精灵（Meeting Elf）项目指引 · GEMINI.md

> 生产地址：`https://meetingquality.sweetnight.com.cn`  
> 生产集群：K8s 命名空间 `meeting-elf`（Master `192.168.1.50`，NodePort `30127`）  
> 飞书应用 ID：`cli_ab83ea4533795c00`

---

## 一、核心架构总览

项目采用 **React + Go + Python 三层微服务架构**，通过 K8s RWX PVC（`meeting-elf-artifacts`）统一分发静态资源、Go 二进制与 Python 源码：

| 层级 | 目录 | 技术栈 | 核心职责 |
|---|---|---|---|
| **Web 前端** | `src/` | React 19 + TypeScript + Vite 6 + Lucide | 会议室预约、AI 会议质检详情、可视化 S 型质检流水线编排与实时演练台、主检/裁判 Agent 思考全过程透视、模型供应商（OpenAI 协议）与 Agent 训练中心、规则中心、申诉复核、RBAC 权限管理 |
| **Go 核心后端** | `backend-go/` | Go 1.22 + Gin + pgx/v5 + go-redis/v9 | 对外 API（`meeting-elf-api`）与高并发静默热备调度 Worker（`meeting-elf-worker`）：AnyCross OIDC 免绑定码 SSO、严格按身份数据隔离、飞书双源纪要拉取与 25 QPS 分布式限流、硬过滤与规则持久化、三裁判交叉投票仲裁、K8s RBAC 实机扩缩容、OpenAI 模型供应商与 Agent 动态绑定 |
| **Python AI 引擎** | `ai-python/` | FastAPI + Pydantic v2 + httpx + rapidfuzz | 无状态 LLM 质检微服务：双源段落切片、Garbage-in 质量门控、动态 `llm_override`（支持单次请求覆盖任意 OpenAI 兼容供应商/模型/温度/提示词）、企业标杆与错题本 Few-Shot 注入、`rapidfuzz` 程序化原文引证锚定（防幻觉）、确定性加权算分与 5 步真实思考轨迹（`trace_steps` + 原生 `reasoning_content`） |
| **基础设施** | `deploy/k8s/` | PostgreSQL 17 + Redis 7 + Nginx 1.27 + HPA | PostgreSQL 持久化会议/质检/申诉/用户/规则/供应商/训练样本；Redis 承载 2s 散会探测队列、分布式锁、5s Pod 心跳、在途任务、25 QPS 令牌桶；Nginx 反向代理 `/api/`（`proxy_read_timeout 120s`）与静态站点 |

### 生产 K8s 拓扑（当前常驻运行）
- `meeting-elf-web`：2 Pod（Nginx 静态托管 `/artifacts/web-dist`，**只读挂载 `/artifacts`**）
- `meeting-elf-api`：2 Pod（挂载命名空间级最小权限 `ServiceAccount/meeting-elf-scaler`，支持控制台实机扩缩容）
- `meeting-elf-worker`：6 常驻静默热备 Pod × 10 槽 = **60 并发槽位** + HPA（6 → 12）
- `meeting-elf-ai`（**主检 Agent**）：6 Pod × 2 uvicorn worker × 20 异步并发 + HPA（6 → 12），默认绑定 `qwen4-max`
- `meeting-elf-ai-hermes`（**裁判 Agent 1 · 执行严审席**）：1 Pod，默认绑定 `deepseek-v4.1-flash-1017`（t=0.25）
- `meeting-elf-ai-kimi`（**裁判 Agent 2 · 效率事实席**）：1 Pod，默认绑定 `deepseek-v4.1-flash-1017`（t=0.35）
- `meeting-elf-ai-qwen`（**裁判 Agent 3 · 客观平衡席**）：1 Pod，默认绑定 `deepseek-v4.1-flash-1017`（t=0.45）
- `postgres` / `redis` / `hermes-agent`：各 1 Pod

---

## 二、当前项目进度（已完成并生产验收）

1. **自动散会探测与飞书全员质检卡片闭环**
   - 2s Redis 快速队列 + 45s 全库兜底巡检 + 4h 拖堂追踪 + 180s 智能纪要等待窗口 + VC `ongoing` 状态防提前误判。
   - 飞书互动质检卡片支持 AppLink 深链直达具体质检单（`/?tab=qc&id=<qcID>`）与「打开飞书纪要原文」双按钮，已实测真实会议 `549759469` 自动质检并全员推送 3/3 参会人。
2. **AnyCross OIDC 免绑定码 SSO 与严格身份隔离**
   - 自动解析 `id_token` + `/oidc/userinfo` 并通过飞书通讯录/员工搜索自动解析 `open_id`，零绑定码自动建号登录为 `employee`。
   - 非 `governance_admin` 用户严格仅可见本人发起或参与的会议/质检/申诉记录，所有取消/释放/撤回/重跑/申诉接口均带服务端归属鉴权。
3. **统一合并「质检流水线编排与实时演练」汇报大屏**
   - S 型三行可拖拽编排画布 + 真实 K8s 静默热备 Pod 5s 心跳机架 + 实机 K8s 扩缩容。
   - 支持 **「真实会议演示（下拉选历史库或输入 9 位飞书会议号实时拉取）」** 与 **「虚拟演练（3 场中性测试会议）」** 双模式。
   - 严格按序流转：**飞书拉取 → 硬过滤与质量门控（0 Token 拦截则红灯止步）→ 主检 Agent → 裁判 Agent 1–3 并行投票 → 投票仲裁 → 飞书推送**。
   - 右侧双模式面板（`🧠 质检思考全过程 | ⚙️ 节点参数`）：点击主检 Agent 或任意裁判 Agent 可实时透视真实 Pod 名、原生思考链（`reasoning_content`）、5 步真实执行轨迹、命中训练样本、`rapidfuzz` 原文锚点与投票对照。
4. **OpenAI 格式模型供应商 + 四大 Agent 自由换模 + 企业训练闭环**
   - 新增「模型供应商与 Agent 训练」Tab：支持增删改查任意 OpenAI Chat Completions 协议供应商、一键测试连通并探测 `/v1/models`、API Key 脱敏存储。
   - 4 个质检节点均支持在画布右侧或总览卡独立切换供应商、可用模型（快选或手填）、温度、角色审查提示词与训练开关，**保存即热生效，无需重启 Pod**。
   - 企业标杆范例库 + 错题本动态 Few-Shot 注入；人工复核「部分成立改判」支持一键勾选反哺写入错题本；支持一键导出标准 `JSONL` 供后续 SFT/LoRA 微调。
5. **治理中心全量规则热生效（100% 写入 PostgreSQL）**
   - 硬过滤敏感词库（`GET/PUT /api/v1/rules/sensitive-keywords`）、按会议类型差异化权重与豁免矩阵（`GET/PUT /api/v1/rules/weight-matrix`）、灰度影子跑批模式（`GET/PUT /api/v1/rules/shadow-mode`）、流水线编排参数（`GET/PUT /api/v1/qc/pipeline-config`）均已打通数据库持久化与实时热生效。

---

## 三、开发、部署与避坑注意事项

1. **严禁提交敏感凭据文件**：
   - 根目录下的 `K8S.txt`、`openai的提供商key.txt`、`会议精灵集成平台.txt` 及 `.env*` 为本地机密文件，已在 `.gitignore` 屏蔽，**绝对禁止提交到 Git**。
   - 注意：`deploy/k8s/01-infra.yaml` 与 `deploy/k8s/05-hermes-agent.yaml` 内目前包含 K8s `Secret` 片段，推送到外部或公共仓库前务必先脱敏或替换为占位符！
2. **PVC `/artifacts` 只读挂载规则**：
   - `meeting-elf-web`、`meeting-elf-api` 等生产 Pod 均以 **readOnly** 挂载 `/artifacts`；更新前端 `web-dist`、`ai-python/app/*.py` 或编译 Go 二进制 `/artifacts/bin/meeting-elf-core` 时，**必须**通过临时 RW Pod（挂载 PVC `meeting-elf-artifacts`）写入，完成后立即删除临时 Pod。
   - 更新 `web-dist` 时注意保留 `/artifacts/web-dist/logo.png`。
3. **Go 二进制编译**：
   - 生产集群运行 Linux amd64 Alpine 容器，需交叉编译 `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o meeting-elf-core ./cmd/server`（或直接在 K8s 临时 `golang` Builder Pod 内先 `go mod tidy` 再 `go build`，设置 `GOPROXY=https://goproxy.cn,direct`）。
4. **K8s 常用运维避坑**：
   - 查 Running Pod 时务必加 `--field-selector=status.phase=Running`，避免命中已终止的 `Completed` Pod。
   - 从 Windows 经 SSH 管道向 Linux 传脚本时务必先 `tr -d '\r'` 去掉 CRLF（迁移到 Mac 后无需处理 CRLF）。
   - `kimi-k3` 系列模型不支持自定义 `temperature` 参数，`ai-python/app/llm_client.py` 已内置自动跳过逻辑。
   - AnyCross OIDC 拒绝 `scope=email`（`invalid_scope`），必须保持 `scope=openid profile` 并通过飞书目录接口反查 `open_id`。
5. **本地前端开发**：
   - `npm install && npm run dev` 启动 Vite 本地调试；`npm run build` 执行 `tsc -b && vite build` 校验类型与产出 `dist/`。

---

## 四、关键环境变量与配置（Mac 迁移参考）

项目本身不使用根目录 `.env` 启动生产服务，全部敏感变量托管在 K8s Secret（`meeting-elf-secrets` / `postgres-secret` / `hermes-secret`）及 PostgreSQL `qc_rules_config` 表中；如在 Mac 本地联调，可在 `backend-go/` 或 `ai-python/` 下按需配置：

- **Go 后端（`backend-go`）**：`PORT`, `RUN_MODE` (`all`/`api`/`worker`), `DATABASE_URL`, `REDIS_ADDR`, `REDIS_PASSWORD`, `AI_ENGINE_URL`, `AI_SHADOW_ENGINE_URL`, `AI_GROUP_C_ENGINE_URL`, `AI_GROUP_D_ENGINE_URL`, `PUBLIC_ORIGIN`, `FEISHU_APP_ID`, `FEISHU_APP_SECRET`, `FEISHU_CALENDAR_ID`, `SSO_APP`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `ADMIN_OPEN_IDS`, `DEV_BYPASS_AUTH`
- **Python AI 引擎（`ai-python`）**：`OPENAI_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `LLM_TEMPERATURE`, `LLM_TIMEOUT_SECONDS`, `LLM_MAX_CONCURRENCY`, `AB_GROUP`, `JUDGE_PERSPECTIVE`
- **Mac 迁移必带机密文件（线下加密传输，勿入 Git）**：`K8S.txt`、`openai的提供商key.txt`、`会议精灵集成平台.txt`
