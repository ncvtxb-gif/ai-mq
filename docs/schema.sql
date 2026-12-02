-- =============================================================================
-- 会议精灵 · AI 会议质检系统 PostgreSQL 16 生产级建表脚本 (DDL)
-- 架构：Go (meeting-elf-core 唯一写库) + Python (meeting-elf-ai 无状态计算)
-- 版本：v1.0 (对齐 PRD v0.95)
-- 说明：包含 13 张 V1 核心业务表 + 2 张 V2 预留扩展表（pgvector / 参谋问答）
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
-- V2 启用语义检索时取消注释：
-- CREATE EXTENSION IF NOT EXISTS "vector";

-- -----------------------------------------------------------------------------
-- 1. 组织与用户域 (2 张)
-- -----------------------------------------------------------------------------

CREATE TABLE departments (
    id                  BIGSERIAL PRIMARY KEY,
    feishu_dept_id      VARCHAR(64)  NOT NULL UNIQUE,
    name                VARCHAR(128) NOT NULL,
    parent_id           BIGINT       REFERENCES departments(id),
    stat_dept_name      VARCHAR(128) NOT NULL,               -- 统计口径映射部门名
    head_open_id        VARCHAR(64),                         -- 部门负责人 open_id
    work_hour_start     SMALLINT     NOT NULL DEFAULT 8,     -- 自定义工作时段起(0-23)，适配跨境/大促部门
    work_hour_end       SMALLINT     NOT NULL DEFAULT 20,    -- 自定义工作时段止(0-23)
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE users (
    id                  BIGSERIAL PRIMARY KEY,
    open_id             VARCHAR(64)  NOT NULL UNIQUE,        -- 飞书租户内身份锚点
    union_id            VARCHAR(64)  UNIQUE,
    name                VARCHAR(64)  NOT NULL,
    email               VARCHAR(128),
    avatar_url          TEXT,
    dept_id             BIGINT       REFERENCES departments(id),
    roles               TEXT[]       NOT NULL DEFAULT ARRAY['employee'], -- employee/organizer/dept_head/executive/governance_admin/ops
    notify_mode         VARCHAR(16)  NOT NULL DEFAULT 'digest',          -- realtime | digest(防打扰)
    is_bot              BOOLEAN      NOT NULL DEFAULT FALSE,             -- 标识「会议精灵」机器人账号，计人数时强制剔除
    is_active           BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_dept ON users(dept_id);

-- -----------------------------------------------------------------------------
-- 2. 关联事项与会议室资源域 (3 张)
-- -----------------------------------------------------------------------------

-- 关联事项聚类表（替代传统项目管理表：由预约表单必填字段「关联事项」自然沉淀，支持历史联想补全）
CREATE TABLE meeting_topics (
    id                  BIGSERIAL PRIMARY KEY,
    normalized_name     VARCHAR(128) NOT NULL UNIQUE,        -- 去空格/规范化后的事项名（不含「无」）
    display_name        VARCHAR(128) NOT NULL,               -- 展示名称（如：Wayfair黑五复盘、打样在库物料处理）
    primary_dept_id     BIGINT       REFERENCES departments(id),
    meeting_count       INT          NOT NULL DEFAULT 0,
    latest_summary      TEXT,                                -- 滚动更新的一句话最新背景摘要（供同事项新会只读参考）
    last_meeting_at     TIMESTAMPTZ,
    created_by          VARCHAR(64),
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_meeting_topics_last ON meeting_topics(last_meeting_at DESC);

CREATE TABLE meeting_rooms (
    id                  BIGSERIAL PRIMARY KEY,
    feishu_room_id      VARCHAR(64)  NOT NULL UNIQUE,
    campus              VARCHAR(64)  NOT NULL,               -- 职场/大楼（如：总部 A 座）
    floor               VARCHAR(32)  NOT NULL,               -- 楼层（如：26F）
    name                VARCHAR(128) NOT NULL,               -- 会议室名（如：26F - 01培训室）
    capacity            INT          NOT NULL,
    devices             JSONB        NOT NULL DEFAULT '[]'::jsonb, -- ["视频会议","电视","白板"]
    max_duration_mins   INT          NOT NULL DEFAULT 120,   -- 单次预约上限（分钟，默认 2 小时）
    requires_approval   BOOLEAN      NOT NULL DEFAULT FALSE, -- 需行政审批角标
    status              VARCHAR(16)  NOT NULL DEFAULT 'active', -- active | maintenance | disabled
    status_note         VARCHAR(256),
    purpose             VARCHAR(256),
    open_hour_start     SMALLINT     NOT NULL DEFAULT 9,
    open_hour_end       SMALLINT     NOT NULL DEFAULT 23,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_rooms_campus_floor ON meeting_rooms(campus, floor);

-- 会议主表（仅通过会议精灵发起的日程才具备机器人参与者权限，可稳定采集纪要）
CREATE TABLE meetings (
    id                      BIGSERIAL PRIMARY KEY,
    meeting_code            VARCHAR(32)  NOT NULL UNIQUE,    -- 业务单号 M-20261129-0001
    source                  VARCHAR(24)  NOT NULL DEFAULT 'meeting_elf', -- meeting_elf | lark_sync(仅占座展示，无纪要权限)
    feishu_event_id         VARCHAR(128),                    -- 飞书日程 event_id
    feishu_instance_id      VARCHAR(128),                    -- 重复日程单场 instance_id
    feishu_series_id        VARCHAR(128),                    -- 重复日程系列 ID
    feishu_vc_meeting_id    VARCHAR(64),                     -- 飞书视频会议 ID (如 515556971)
    title                   VARCHAR(200) NOT NULL,
    topic_label             VARCHAR(128) NOT NULL,           -- 预约必填「关联事项」（无关联填「无」）
    topic_id                BIGINT       REFERENCES meeting_topics(id), -- topic_label='无' 时为 NULL
    booking_type            VARCHAR(16)  NOT NULL DEFAULT 'room',       -- room | online
    room_id                 BIGINT       REFERENCES meeting_rooms(id),
    organizer_open_id       VARCHAR(64)  NOT NULL,           -- 真实业务发起人（非会议精灵机器人）
    proxy_booker_open_id    VARCHAR(64),                     -- 代约人（行政/PMO）
    stat_dept_id            BIGINT       REFERENCES departments(id),    -- 归属统计部门（代约可覆盖）
    is_recurring            BOOLEAN      NOT NULL DEFAULT FALSE,
    rrule                   VARCHAR(256),
    planned_start_at        TIMESTAMPTZ  NOT NULL,
    planned_end_at          TIMESTAMPTZ  NOT NULL,
    actual_start_at         TIMESTAMPTZ,
    actual_end_at           TIMESTAMPTZ,
    actual_duration_mins    INT,
    attendance_mode         VARCHAR(16)  NOT NULL DEFAULT 'VC_ACTUAL',  -- VC_ACTUAL(线上/混合) | RSVP_ONLY(纯线下)
    human_invited_count     INT          NOT NULL DEFAULT 0, -- 已剔除「会议精灵」机器人后的真实人类应参会数
    human_attended_count    INT          NOT NULL DEFAULT 0, -- 线上为VC实到数，纯线下为RSVP接受数
    enable_minutes          BOOLEAN      NOT NULL DEFAULT TRUE,
    is_manual_sensitive     BOOLEAN      NOT NULL DEFAULT FALSE,        -- 发起人手动敏感豁免标记（V1 必做）
    no_checkin              BOOLEAN      NOT NULL DEFAULT FALSE,
    description             TEXT,
    status                  VARCHAR(24)  NOT NULL DEFAULT '待开始',      -- 审批中/待开始/进行中/已完成/已归档/无纪要终结/已取消
    sync_status             VARCHAR(16)  NOT NULL DEFAULT 'synced',     -- synced | pending | failed
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_meetings_feishu_instance
    ON meetings(feishu_event_id, COALESCE(feishu_instance_id, ''))
    WHERE feishu_event_id IS NOT NULL;
CREATE INDEX idx_meetings_room_time ON meetings(room_id, planned_start_at, planned_end_at) WHERE status <> '已取消';
CREATE INDEX idx_meetings_topic_time ON meetings(topic_id, planned_start_at DESC) WHERE topic_id IS NOT NULL;
CREATE INDEX idx_meetings_vc_id ON meetings(feishu_vc_meeting_id) WHERE feishu_vc_meeting_id IS NOT NULL;
CREATE INDEX idx_meetings_dept_time ON meetings(stat_dept_id, planned_start_at DESC);

CREATE TABLE meeting_participants (
    id                  BIGSERIAL PRIMARY KEY,
    meeting_id          BIGINT       NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    user_open_id        VARCHAR(64)  NOT NULL,
    user_name           VARCHAR(64)  NOT NULL,
    dept_name           VARCHAR(128),
    is_bot              BOOLEAN      NOT NULL DEFAULT FALSE, -- TRUE=会议精灵机器人，统计与过滤时排除
    is_organizer        BOOLEAN      NOT NULL DEFAULT FALSE,
    rsvp_status         VARCHAR(16)  NOT NULL DEFAULT 'needs_action', -- accept | decline | tentative | needs_action
    vc_joined           BOOLEAN,                             -- 纯线下会议为 NULL
    vc_duration_mins    INT,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (meeting_id, user_open_id)
);

CREATE INDEX idx_participants_user ON meeting_participants(user_open_id, meeting_id);

-- -----------------------------------------------------------------------------
-- 3. 会议纪要与历史背景摘要域 (2 张)
-- -----------------------------------------------------------------------------

CREATE TABLE meeting_transcripts (
    id                  BIGSERIAL PRIMARY KEY,
    meeting_id          BIGINT       NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    version_no          SMALLINT     NOT NULL DEFAULT 1,     -- 1=初版，2=24h内修订重跑版
    content_hash        CHAR(64)     NOT NULL,               -- SHA-256，用于幂等键与检测变更幅度
    raw_text            TEXT         NOT NULL,               -- 纪要纯文本全文
    paragraphs          JSONB        NOT NULL,               -- [{index, speaker, time, text}] 供双向锚点高亮
    char_count          INT          NOT NULL,
    speaker_count       INT          NOT NULL DEFAULT 0,
    minutes_url         TEXT,                                -- 妙记链接（独立高敏字段，仅发起人/部门负责人/归口可见）
    published_at        TIMESTAMPTZ  NOT NULL,
    is_on_time          BOOLEAN      NOT NULL DEFAULT TRUE,  -- 默认会后 24h 内为按时
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (meeting_id, version_no)
);

-- 精炼单场摘要表（供同「关联事项」后续会议质检时作为轻量只读背景上下文，约 200 字/场）
CREATE TABLE meeting_summaries (
    id                  BIGSERIAL PRIMARY KEY,
    meeting_id          BIGINT       NOT NULL UNIQUE REFERENCES meetings(id) ON DELETE CASCADE,
    topic_id            BIGINT       REFERENCES meeting_topics(id),
    summary_text        TEXT         NOT NULL,               -- 一句话背景与核心结论摘要
    key_decisions       JSONB        NOT NULL DEFAULT '[]'::jsonb, -- 本场主要决议列表（只读参考，不作强扣分依据）
    key_open_issues     JSONB        NOT NULL DEFAULT '[]'::jsonb, -- 遗留未决争议点（用于检测反复空转）
    is_visible_to_rag   BOOLEAN      NOT NULL DEFAULT TRUE,  -- 敏感/撤回会议强制置 FALSE，彻底隔离历史召回
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_summaries_topic_recent
    ON meeting_summaries(topic_id, created_at DESC)
    WHERE topic_id IS NOT NULL AND is_visible_to_rag = TRUE;

-- -----------------------------------------------------------------------------
-- 4. AI 质检标准、规则、双轨记录与申诉域 (4 张)
-- -----------------------------------------------------------------------------

CREATE TABLE qc_standards (
    id                      BIGSERIAL PRIMARY KEY,
    version                 VARCHAR(32)  NOT NULL UNIQUE,    -- 如 v2.1
    effective_from          TIMESTAMPTZ  NOT NULL,
    is_active               BOOLEAN      NOT NULL DEFAULT FALSE,
    prompt_template         TEXT         NOT NULL,
    type_weight_matrix      JSONB        NOT NULL,           -- 按六类会议差异化权重与豁免规则
    grade_thresholds        JSONB        NOT NULL,           -- {"excellent":24,"good":18,"min":6}
    gray_dept_ids           BIGINT[]     DEFAULT ARRAY[]::BIGINT[], -- 灰度部门范围
    published_by            VARCHAR(64)  NOT NULL,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE qc_rules_config (
    id                      BIGSERIAL PRIMARY KEY,
    rule_key                VARCHAR(64)  NOT NULL UNIQUE,    -- sensitive_keywords | casual_title_regex | gate_thresholds | exempt_list
    rule_value              JSONB        NOT NULL,
    description             VARCHAR(256),
    updated_by              VARCHAR(64)  NOT NULL,
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- AI 质检核心记录表（双轨评分 + 部门快照 + 同事项只读参考上下文）
CREATE TABLE qc_records (
    id                          BIGSERIAL PRIMARY KEY,
    qc_code                     VARCHAR(32)  NOT NULL UNIQUE, -- QC-20261129-0001
    meeting_id                  BIGINT       NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    transcript_id               BIGINT       REFERENCES meeting_transcripts(id),
    idempotency_key             VARCHAR(128) NOT NULL UNIQUE, -- meeting_id:content_hash:standard_version
    standard_version            VARCHAR(32)  NOT NULL,
    weight_template_name        VARCHAR(64),
    meeting_type                VARCHAR(32),                  -- 评审会/经营分析会/周会/例会/专题会/全员会
    meeting_type_reason         TEXT,

    -- 快照固化（防止人员转岗/部门调整导致历史月报漂移）
    dept_snapshot_id            BIGINT,
    dept_snapshot_name          VARCHAR(128) NOT NULL,
    topic_label_snapshot        VARCHAR(128) NOT NULL,
    prior_context_meeting_ids   BIGINT[]     DEFAULT ARRAY[]::BIGINT[], -- 质检时参考的同事项前序会议 ID（只读背景）

    -- 轨道一：AI 原始评定（永久锁定只读，绝不覆盖）
    ai_scores                   JSONB,                        -- 6维分数、权重、理由、quote、paragraph_index、quote_verified、is_doubtful
    ai_total                    SMALLINT     CHECK (ai_total IS NULL OR (ai_total >= 6 AND ai_total <= 30)),
    ai_grade                    VARCHAR(16),                  -- 优秀 | 良好 | 待改进

    -- 轨道二：最终生效评定（默认=AI原始，人工改判后仅更新此轨道，看板唯一统计口径）
    final_scores                JSONB,
    final_total                 SMALLINT     CHECK (final_total IS NULL OR (final_total >= 6 AND final_total <= 30)),
    final_grade                 VARCHAR(16),

    -- 存疑折算、规则触发、主题契合与四要素建议
    doubtful_count              SMALLINT     NOT NULL DEFAULT 0,
    conversion_note             TEXT,
    rule_triggers               JSONB        NOT NULL DEFAULT '[]'::jsonb,
    topic_alignment_note        TEXT,                         -- 核心：本场讨论是否紧扣「会议主题+关联事项」的综合评价
    continuity_notes            JSONB        NOT NULL DEFAULT '[]'::jsonb, -- 参考历史会议的温和提示（不作硬扣分）
    suggestions                 JSONB        NOT NULL DEFAULT '[]'::jsonb, -- 1-3条四要素建议
    summary_line                TEXT,

    -- 状态机与治理控制
    status                      VARCHAR(24)  NOT NULL DEFAULT '待质检',
    -- 待质检 | 质检中 | 已质检 | 信息不足 | 质检失败 | 不质检 | 复核中 | 已改判 | 已作废 | 已撤回
    insufficient_reason         TEXT,                         -- 质量门控拦截原因
    exclude_or_recall_reason    TEXT,                         -- 仅归口管理员可见
    rerun_count                 SMALLINT     NOT NULL DEFAULT 0, -- 24h 内发起人限重跑 1 次
    included_in_stats           BOOLEAN      NOT NULL DEFAULT FALSE,
    is_latest                   BOOLEAN      NOT NULL DEFAULT TRUE,

    -- 人工复核留痕
    reviewer_open_id            VARCHAR(64),
    reviewed_at                 TIMESTAMPTZ,
    review_conclusion           VARCHAR(24),                  -- 驳回 | 部分成立改判 | 完全成立作废
    review_reason               TEXT,

    -- 模型观测与原始归档（≥180天）
    model_name                  VARCHAR(64),
    prompt_tokens               INT          NOT NULL DEFAULT 0,
    completion_tokens           INT          NOT NULL DEFAULT 0,
    latency_ms                  INT          NOT NULL DEFAULT 0,
    quote_verified_rate         NUMERIC(5,4),
    raw_llm_output              TEXT,                         -- 原始输出留存，禁止静默丢弃
    feishu_card_msg_ids         JSONB        DEFAULT '[]'::jsonb, -- 已发飞书卡片 message_id 列表，供一键敏感撤回更新！
    created_at                  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_qc_meeting_latest ON qc_records(meeting_id) WHERE is_latest = TRUE;
CREATE INDEX idx_qc_dept_stats ON qc_records(dept_snapshot_id, created_at DESC) WHERE included_in_stats = TRUE AND is_latest = TRUE;
CREATE INDEX idx_qc_status ON qc_records(status, created_at DESC);

CREATE TABLE qc_appeals (
    id                      BIGSERIAL PRIMARY KEY,
    appeal_code             VARCHAR(32)  NOT NULL UNIQUE,
    qc_record_id            BIGINT       NOT NULL REFERENCES qc_records(id),
    meeting_id              BIGINT       NOT NULL REFERENCES meetings(id),
    applicant_open_id       VARCHAR(64)  NOT NULL,
    disputed_dimensions     TEXT[]       NOT NULL,
    reason                  TEXT         NOT NULL CHECK (char_length(reason) >= 20),
    attachment_quotes       JSONB        DEFAULT '[]'::jsonb,
    handler_open_id         VARCHAR(64),
    status                  VARCHAR(24)  NOT NULL DEFAULT '待受理', -- 待受理 | 已驳回 | 部分成立改判 | 完全成立作废
    override_scores         JSONB,                           -- 部分成立改判时记录调整后的维度分
    resolution              TEXT,
    sla_due_at              TIMESTAMPTZ  NOT NULL,           -- 提交后 5 个工作日
    sla_reminded            BOOLEAN      NOT NULL DEFAULT FALSE,
    resolved_at             TIMESTAMPTZ,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_appeals_status_sla ON qc_appeals(status, sla_due_at);

-- -----------------------------------------------------------------------------
-- 5. 实时调度追踪与不可删审计域 (2 张)
-- -----------------------------------------------------------------------------

-- 实时事件与 30s→10m 阶梯快探测追踪表
CREATE TABLE qc_task_runs (
    id                  BIGSERIAL PRIMARY KEY,
    meeting_id          BIGINT       NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    trigger_source      VARCHAR(32)  NOT NULL,               -- vc_ended_event | fast_probe | minutes_hook | manual_rerun | cron_reconcile
    probe_attempt       SMALLINT     NOT NULL DEFAULT 0,     -- 第几次阶梯快探测 (1..7)
    stage               VARCHAR(32)  NOT NULL,               -- hard_filter | probe_minutes | quality_gate | llm_eval | notify | recall
    status              VARCHAR(16)  NOT NULL,               -- running | success | retry_wait | failed | skipped
    error_message       TEXT,
    duration_ms         INT,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_task_runs_meeting ON qc_task_runs(meeting_id, created_at DESC);

-- 不可删全量安全审计表（保留 ≥180 天，数据库角色仅授 INSERT / SELECT，禁止 UPDATE / DELETE）
CREATE TABLE audit_logs (
    id                  BIGSERIAL PRIMARY KEY,
    actor_open_id       VARCHAR(64)  NOT NULL,
    actor_name          VARCHAR(64)  NOT NULL,
    actor_role          VARCHAR(32)  NOT NULL,
    action              VARCHAR(64)  NOT NULL,               -- view_minutes_link | manual_sensitive_flag | emergency_recall | manual_review | export_csv | reveal_organizer
    target_type         VARCHAR(32)  NOT NULL,               -- meeting | qc_record | appeal | rule
    target_id           VARCHAR(64)  NOT NULL,
    detail              JSONB        NOT NULL DEFAULT '{}'::jsonb,
    client_ip           VARCHAR(64),
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_time ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_actor_action ON audit_logs(actor_open_id, action, created_at DESC);

-- =============================================================================
-- V2+ 预留扩展表（V1 暂不启用界面，待积累数月人工校准高质量数据后平滑激活）
-- =============================================================================

-- V2 预留 1：非敏感会议纪要语义分段表（未来开启 pgvector 后补 embedding vector(1024) 列）
CREATE TABLE meeting_chunks_v2 (
    id                  BIGSERIAL PRIMARY KEY,
    meeting_id          BIGINT       NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    topic_id            BIGINT       REFERENCES meeting_topics(id),
    dept_snapshot_id    BIGINT       NOT NULL,
    meeting_date        DATE         NOT NULL,
    paragraph_start     INT          NOT NULL,
    paragraph_end       INT          NOT NULL,
    chunk_text          TEXT         NOT NULL,
    -- embedding        vector(1024),                        -- V2 开启 pgvector 后启用 HNSW 索引
    is_active           BOOLEAN      NOT NULL DEFAULT TRUE,  -- 敏感撤回时立即置 FALSE / 物理删除
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_chunks_v2_filter ON meeting_chunks_v2(dept_snapshot_id, topic_id, meeting_date DESC) WHERE is_active = TRUE;

-- V2 预留 2：BOSS / 管理层 AI 参谋问答审计表
CREATE TABLE copilot_qa_logs_v2 (
    id                  BIGSERIAL PRIMARY KEY,
    user_open_id        VARCHAR(64)  NOT NULL,
    user_role           VARCHAR(32)  NOT NULL,
    question            TEXT         NOT NULL,
    cited_meeting_ids   BIGINT[]     DEFAULT ARRAY[]::BIGINT[],
    answer_text         TEXT,
    feedback_rating     SMALLINT,                            -- 1=有用 -1=不准，用于持续校准
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
