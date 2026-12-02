# Hermes Agent 全功能 A/B 对比运行手册

## 架构

```
meeting-elf-worker / api (Go)
  ├─ A 组（正式）：meeting-elf-ai  → OPENAI_BASE_URL（现有大模型）→ 落 qc_records + 推飞书卡片
  └─ B 组（影子）：meeting-elf-ai-hermes → hermes-agent:8642（Nous Hermes Agent 全功能）→ 只落 qc_ab_runs
```

- B 组复用同一套 ai-python：纪要门控、原文引用校验（rapidfuzz）、确定性算分都**不变**，只换"大模型"这一环为 Hermes Agent。
- Hermes 保留全部原生能力（终端、文件、联网、记忆、Skills、自我进化）；隔离靠：独立 SA 不挂 Token、NetworkPolicy（仅 B 组可访问；出网放公网、禁内网）、独立 PVC。
- 影子调用为异步 goroutine，B 组超时/失败不影响 A 组质检和飞书推送。

## 部署步骤

A 组和 B 组均已预设为阿里云百炼/MaaS 端点（`llm-ii9gc2wfr1b7lmi9.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`）与同一底层模型 `deepseek-v4.1-flash-1017`，便于隔离出 Agent 本身的差异。

1. 更新 A 组模型 Secret（从离线启发式切换为 `deepseek-v4.1-flash-1017`）：
   ```bash
   kubectl apply -f deploy/k8s/01-infra.yaml
   ```
2. 部署 Hermes Agent（`init-config` 会自动初始化 `/opt/data/config.yaml` 与 `.env`，无需手工 `hermes setup`）：
   ```bash
   kubectl apply -f deploy/k8s/05-hermes-agent.yaml
   kubectl -n meeting-elf rollout status deploy/hermes-agent
   ```
   如需核对或调整 Hermes 内部模型/工具配置，可进入 Pod：
   ```bash
   kubectl -n meeting-elf exec -it deploy/hermes-agent -- hermes status
   ```
3. 同步新 `ai-python` 代码和重新编译后的 Go 二进制到 `meeting-elf-artifacts` 卷（与现有发布方式一致），然后：
   ```bash
   kubectl apply -f deploy/k8s/06-ai-hermes-ab.yaml
   kubectl apply -f deploy/k8s/03-apps.yaml
   kubectl -n meeting-elf rollout restart deploy/meeting-elf-ai deploy/meeting-elf-api deploy/meeting-elf-worker
   ```
4. 冒烟验证：
   ```bash
   # A 组：期望 llmConfigured: true, llmModel: deepseek-v4.1-flash-1017
   kubectl -n meeting-elf exec deploy/meeting-elf-ai -- python -c "import urllib.request;print(urllib.request.urlopen('http://localhost:8000/healthz').read())"
   # B 组：期望 abGroup: hermes, llmConfigured: true, llmModel: hermes-agent
   kubectl -n meeting-elf exec deploy/meeting-elf-ai-hermes -- python -c "import urllib.request;print(urllib.request.urlopen('http://localhost:8000/healthz').read())"
   ```

## 对比查询

```sql
-- 总览：成功率、分差、等级一致率、类型一致率、引用校验通过率、时延、token
SELECT ab_group,
       COUNT(*)                                                         AS runs,
       AVG((status = 'EVALUATED')::int)                                 AS evaluated_rate,
       AVG(ABS(total_score - baseline_total))                           AS avg_abs_score_diff,
       AVG((grade = baseline_grade)::int)                               AS grade_agree_rate,
       AVG((meeting_type = baseline_meeting_type)::int)                 AS type_agree_rate,
       AVG(quote_verified_rate)                                         AS avg_quote_verified,
       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms)          AS p50_ms,
       PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)         AS p95_ms,
       AVG(prompt_tokens + completion_tokens)                           AS avg_tokens
FROM qc_ab_runs
GROUP BY ab_group;

-- 分歧最大的会议，人工抽检
SELECT a.meeting_id, a.total_score, a.baseline_total, a.grade, a.baseline_grade, a.error_message
FROM qc_ab_runs a
ORDER BY ABS(COALESCE(a.total_score,0) - COALESCE(a.baseline_total,0)) DESC
LIMIT 20;
```

## 切换 / 回滚

- **切换到 Hermes**：把 `03-apps.yaml` 中 `AI_ENGINE_URL` 改为 `http://meeting-elf-ai-hermes:8000`，并把 Go 的主调用超时（`qc_worker.go` 中 90s）调大；`meeting-elf-ai-hermes` 扩到 2 副本。注意 NetworkPolicy 已允许其访问 Hermes。
- **停止影子**：删除 `AI_SHADOW_ENGINE_URL` 环境变量并重启 Go；可 `kubectl delete -f 06-ai-hermes-ab.yaml -f 05-hermes-agent.yaml`。

## 注意

- `deploy/k8s/01-infra.yaml` 与 `05-hermes-agent.yaml` 中包含明文 API Key，若仓库要推送到外部或公共 Git，请先改用外部 Secret 管理或从提交中剔除。
- Hermes 全功能 = 会议纪要会进入其记忆/会话存储（hermes-data PVC），并可能被其联网工具带出。上线前请确认合规可接受。
- Hermes 的记忆与自我进化会让同一纪要多次评分结果漂移，A/B 期间建议固定镜像 tag。
