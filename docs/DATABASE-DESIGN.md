# 会议精灵 · AI 会议质检 数据库设计文档（PostgreSQL 16）

| 项目 | 说明 |
|---|---|
| 数据库选型 | PostgreSQL 16（单实例 / 主备，V2 可平滑启用 `pgvector` 插件） |
| 写库架构 | **`backend-go` 唯一写库**；`ai-python` 保持纯无状态计算，不直连主库写表 |
| 关联 DDL | [schema.sql](file:///e:/会议精灵/docs/schema.sql) |
| 对应版本 | PRD v0.95（V1 共 13 张核心表 + 2 张 V2 预留表） |

---

## 1. 实体关系图（ER Diagram）

```mermaid
erDiagram
  departments ||--o{ users : "belongs_to"
  departments ||--o{ meetings : "stat_dept"
  meeting_rooms ||--o{ meetings : "booked_in"
  meeting_topics ||--o{ meetings : "groups_by_topic"
  meetings ||--o{ meeting_participants : "has"
  meetings ||--o{ meeting_transcripts : "has_versions"
  meetings ||--o| meeting_summaries : "produces"
  meetings ||--o{ qc_records : "evaluated_by"
  meetings ||--o{ qc_task_runs : "tracked_by"
  qc_records ||--o{ qc_appeals : "disputed_by"
  qc_standards ||--o{ qc_records : "versioned_by"
```

---

## 2. 结合真实业务踩坑后的 6 大核心设计决策

### 决策 1：会议精灵机器人身份与真实人数隔离
- **现实约束**：飞书仅在「会议精灵」机器人作为日程预定者/参与者时，才允许应用拉取该场智能纪要。
- **表设计落点**：
  - `users.is_bot` 与 `meeting_participants.is_bot` 显式标记机器人账号；
  - `meetings.human_invited_count` 与 `human_attended_count` 仅统计**剔除机器人后的真实人类数量**，确保“2 人 1v1 + 1 个会议精灵机器人 = 3 位参与者”的场景能被 `human_invited_count <= 2` 精准硬排除。
  - `meetings.source` 区分 `meeting_elf`（有纪要权限，计入质检覆盖率分母）与 `lark_sync`（飞书 App 反向同步，仅用于时间轴防冲突占座，不计入质检分母）。

### 决策 2：用轻量「关联事项 (`meeting_topics`)」替代重型项目管理
- 预约表单必填文本字段 `meetings.topic_label`（如“Wayfair黑五复盘”“打样在库物料处理”，无历史关联可填「无」），输入时从 `meeting_topics` 模糊联想已有事项名降低拼写分裂。
- 当 `topic_label != '无'` 时自动规范化并绑定 `topic_id`；填写「无」时 `topic_id = NULL`，走纯单场质检。

### 决策 3：同事项前序会议只作「只读背景参考」，不搞脆弱的待办强扣分
- 每场非敏感会议质检完成后，沉淀一条精炼的 `meeting_summaries`（一句话结论 + 主要决议 + 遗留争议点）。
- 同 `topic_id` 再次开会时，Go 仅查询最近 **2–3 场** `is_visible_to_rag = TRUE` 的精炼摘要（总计 < 800 tokens）传给 Python。
- **质检原则**：评分核心锚定**本场会议是否紧扣「会议主题 + 关联事项」展开、有结论有落地**；历史上下文仅用于帮 AI 听懂业务背景、减少误判，以及在 `continuity_notes` 中温和提示重复空转议题，绝不因未复述线下已完结的旧待办而误扣本场分。

### 决策 4：双轨评分 + 部门快照固化 + 敏感撤回闭环
- **双轨字段**：`qc_records` 严格分离 `ai_scores / ai_total / ai_grade`（永久锁定只读）与 `final_scores / final_total / final_grade`（人工复核改判唯一写入口、看板唯一统计口径）。
- **部门快照**：质检瞬间将部门 ID 与名称固化进 `dept_snapshot_id / dept_snapshot_name`，员工日后转岗不影响历史月报。
- **一键撤回卡片**：`qc_records.feishu_card_msg_ids` 记录该场发出的所有飞书消息 `message_id`，触发紧急敏感撤回时 Go 遍历调用飞书消息更新/撤回 API，并将 `meeting_summaries.is_visible_to_rag` 与 `meeting_chunks_v2.is_active` 同步置 `FALSE`。

### 决策 5：幂等键与实时阶梯探测追踪
- `qc_records.idempotency_key = "{meeting_id}:{content_hash}:{standard_version}"` 设唯一索引，确保“飞书事件订阅”“阶梯快探测（30s→10m）”“兜底巡检”并发触发时绝不重复调 LLM、绝不重复推卡。
- `qc_task_runs` 完整记录每次探测与执行耗时，支撑管理端运行监控与 P0/P1 告警。

### 决策 6：V2 BOSS 参谋零重构预留（V1 不开放）
- 暂不开放 BOSS 一句话问答与规划建议，避免数据量不足与未校准前出现幻觉乌龙。
- 表结构提前预留 `meeting_chunks_v2`（未来直接启用 `pgvector` HNSW 索引）和 `copilot_qa_logs_v2`，等积累 3–6 个月人工复核校准后的高纯度数据即可平滑上线。

---

## 3. 安全、权限与运维约束
1. **不可删审计**：对 `audit_logs` 在 PostgreSQL 中通过独立 DB Role 限制仅授予 `INSERT / SELECT` 权限，回收 `UPDATE / DELETE`；按月做分区归档，在线保留 ≥ 180 天。
2. **字段级隔离**：`meeting_transcripts.minutes_url`（妙记链接）与 `qc_records.exclude_or_recall_reason`（排除/撤回原因）由 Go API 层按 `users.roles` 强制裁剪，越权不返回字段值。
3. **存储估算**：按每周 500–700 场（全年约 3.5 万场）计算，含完整纪要、原始 LLM 输出与 180 天审计日志，年增长约 **1.5GB–3GB**，100Gi SSD PVC 可支撑 5 年以上。
