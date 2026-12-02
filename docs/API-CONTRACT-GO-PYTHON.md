# Go 主服务 ↔ Python AI 质检引擎 接口契约规范（v1.0）

| 项目 | 说明 |
|---|---|
| 调用方向 | `meeting-elf-worker` (Go) → `meeting-elf-ai` (Python FastAPI 内网 Service) |
| 通信方式 | 生产实时质检：Go 异步队列消费后内网 HTTP 调用（或 Redis Stream + 回调）；沙盒调试：Go 直接透传 HTTP |
| 超时与重试 | 单次调用超时 `90s`；超时或 5xx 时由 Go Asynq 按指数退避重试 3 次；全程带 `idempotency_key` |
| 核心边界 | **Python 纯无状态计算**（不碰飞书 Token、不写 PG 主库），**Go 负责权限、落库、幂等与飞书卡片推送** |

---

## 1. 会议质检接口：`POST /internal/v1/qc/evaluate`

### 1.1 请求体（Go → Python）

```json
{
  "request_id": "req_20261129_98a7c1",
  "idempotency_key": "10482:e3b0c44298fc:v2.1",
  "meeting": {
    "meeting_id": 10482,
    "title": "打样在库物料处理沟通会",
    "topic_label": "打样在库物料处理",
    "planned_minutes": 60,
    "actual_minutes": 34,
    "attendance_mode": "VC_ACTUAL",
    "human_invited_count": 5,
    "human_attended_count": 4,
    "organizer_name": "傅慕蓉",
    "dept_name": "供应链部"
  },
  "transcript": {
    "content_hash": "e3b0c44298fc...",
    "raw_text": "傅慕蓉：今天主要对齐打样在库物料呆滞库存的清理方案...",
    "paragraphs": [
      {
        "index": 1,
        "speaker": "傅慕蓉",
        "time": "14:02",
        "text": "今天主要对齐打样在库物料呆滞库存的清理方案..."
      }
    ]
  },
  "prior_context": {
    "enabled": true,
    "note": "以下为同「关联事项」前序会议只读背景摘要，仅用于理解业务前因后果，不得因未复述旧待办而扣本场分",
    "recent_summaries": [
      {
        "meeting_id": 10215,
        "date": "2026-11-21",
        "title": "打样物料清点初步对齐",
        "summary_text": "已盘点出 3 批超 90 天呆滞打样料，待仓库核对残值后决策报废或转用。",
        "key_decisions": ["先完成残值核对，再定报废比例"]
      }
    ]
  },
  "standard": {
    "version": "v2.1",
    "gate_min_chars": 150,
    "type_weight_matrix": {
      "评审会": { "weights": { "goal": 4, "discussion": 5, "decision": 6, "action": 6, "efficiency": 4, "role": 5 }, "exempt_action_hard_flaw": false, "exempt_key_threshold": false },
      "全员会": { "weights": { "goal": 7, "discussion": 4, "decision": 4, "action": 3, "efficiency": 6, "role": 6 }, "exempt_action_hard_flaw": true, "exempt_key_threshold": true }
    }
  }
}
```

### 1.2 响应体（Python → Go）

```json
{
  "request_id": "req_20261129_98a7c1",
  "status": "EVALUATED",
  "insufficient_reason": null,
  "meeting_type": "专题会",
  "meeting_type_reason": "围绕打样在库呆滞物料的清理方案与执行分工展开讨论",
  "weight_template_name": "专题会权重模板",
  "scores": [
    {
      "key": "goal",
      "label": "目标与议程",
      "weight": 5,
      "score": 5,
      "reason": "开场直切打样呆滞物料清理方案，紧扣会议主题与关联事项",
      "quote": "今天主要对齐打样在库物料呆滞库存的清理方案",
      "paragraph_index": 1,
      "quote_verified": true,
      "is_doubtful": false
    }
  ],
  "deterministic_result": {
    "total_score": 25,
    "grade": "优秀",
    "doubtful_count": 1,
    "conversion_note": "存在 1 项存疑维度（参会角色），未计扣分，已按有效满分 26 分等比折算至 30 分制",
    "rule_triggers": [
      "已应用「专题会」权重模板，按标准总分区间判定为「优秀」"
    ]
  },
  "topic_alignment_note": "整场讨论高度贴合「打样在库物料处理」主题，衔接了 11/21 残值盘点结果并直接落地了报废与转用口径。",
  "continuity_notes": [
    "已自然承接 11/21 会议决议（残值核对），未发现重复空转议题。"
  ],
  "suggestions": [
    {
      "issue": "报废物料财务核销审批节点未写明最晚提交时间",
      "quote_ref": "核销单尽快走一下财务审批",
      "paragraph_index": 4,
      "action": "在纪要待办中补齐核销单提交的精确截止日期",
      "owner_role": "仓储负责人 / 会议记录人",
      "verification": "下次同事项会议纪要中全部行动项包含精确截止日期"
    }
  ],
  "summary_for_next_meeting": {
    "summary_text": "明确 3 批超期打样料中 2 批转产线复用、1 批走报废核销流程，由仓储侧本周五前发起。",
    "key_decisions": ["2 批呆滞打样料转产线复用", "1 批无残值物料走财务报废核销"],
    "key_open_issues": []
  },
  "telemetry": {
    "model_name": "Enterprise-LLM-72B",
    "prompt_tokens": 1420,
    "completion_tokens": 580,
    "latency_ms": 5320,
    "quote_verified_rate": 1.0,
    "raw_llm_output": "{...原始JSON字符串供Go留存180天...}"
  }
}
```

### 1.3 `status` 枚举说明

| `status` | 含义 | Go 侧后续动作 |
|---|---|---|
| `EVALUATED` | 质量门控通过、原文校验与确定性算分成功 | 事务写入 `qc_records` + `meeting_summaries` + 更新 `meeting_topics.latest_summary` → 推送飞书卡片 |
| `INSUFFICIENT` | 命中纪要质量门控（字数 < 150 / 无发言人 / 乱码）或存疑维度 ≥ 3 | 写入 `qc_records (status='信息不足', included_in_stats=false)` → 提示发起人补充纪要后重跑 |
| `FAILED` | LLM 超时或多次重试仍无法解析合法 JSON | 保留 `raw_llm_output`，写入 `qc_task_runs` 失败状态，触发 Asynq 重试与告警 |

---

## 2. 内部健康与探活接口
- `GET /healthz`：K8s Liveness / Readiness 探针（毫秒级返回）。
- `POST /internal/v1/qc/verify-quotes`：供管理端沙盒独立测试原文模糊锚点匹配（`rapidfuzz`）。
