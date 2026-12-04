package db

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct {
	Pool *pgxpool.Pool
}

func NewStore(ctx context.Context, dsn string) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	maxConns := int32(15)
	if raw := strings.TrimSpace(os.Getenv("PG_MAX_CONNS")); raw != "" {
		if n, parseErr := strconv.Atoi(raw); parseErr == nil && n >= 4 && n <= 100 {
			maxConns = int32(n)
		}
	}
	cfg.MaxConns = maxConns
	cfg.MinConns = 2
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	s := &Store{Pool: pool}
	if err := s.InitSchema(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() {
	if s.Pool != nil {
		s.Pool.Close()
	}
}

func (s *Store) InitSchema(ctx context.Context) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS meeting_topics (
			id BIGSERIAL PRIMARY KEY,
			normalized_name VARCHAR(128) NOT NULL UNIQUE,
			display_name VARCHAR(128) NOT NULL,
			meeting_count INT NOT NULL DEFAULT 0,
			latest_summary TEXT,
			last_meeting_at TIMESTAMPTZ,
			created_by VARCHAR(64),
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS meetings (
			id BIGSERIAL PRIMARY KEY,
			meeting_code VARCHAR(32) NOT NULL UNIQUE,
			source VARCHAR(24) NOT NULL DEFAULT 'meeting_elf',
			feishu_event_id VARCHAR(128),
			feishu_vc_meeting_id VARCHAR(64),
			meeting_no VARCHAR(16),
			title VARCHAR(200) NOT NULL,
			topic_label VARCHAR(128) NOT NULL,
			topic_id BIGINT REFERENCES meeting_topics(id),
			booking_type VARCHAR(16) NOT NULL DEFAULT 'room',
			room_id VARCHAR(128),
			room_name VARCHAR(128),
			campus VARCHAR(64),
			organizer_open_id VARCHAR(64) NOT NULL,
			organizer_name VARCHAR(64) NOT NULL,
			stat_dept_name VARCHAR(128) NOT NULL DEFAULT '默认部门',
			planned_start_at TIMESTAMPTZ NOT NULL,
			planned_end_at TIMESTAMPTZ NOT NULL,
			actual_duration_mins INT DEFAULT 0,
			attendance_mode VARCHAR(16) NOT NULL DEFAULT 'VC_ACTUAL',
			human_invited_count INT NOT NULL DEFAULT 1,
			human_attended_count INT NOT NULL DEFAULT 1,
			enable_minutes BOOLEAN NOT NULL DEFAULT TRUE,
			is_manual_sensitive BOOLEAN NOT NULL DEFAULT FALSE,
			is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
			description TEXT,
			app_link TEXT,
			status VARCHAR(24) NOT NULL DEFAULT '待开始',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS meeting_transcripts (
			id BIGSERIAL PRIMARY KEY,
			meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
			version_no SMALLINT NOT NULL DEFAULT 1,
			content_hash CHAR(64) NOT NULL,
			raw_text TEXT NOT NULL,
			paragraphs JSONB NOT NULL DEFAULT '[]'::jsonb,
			char_count INT NOT NULL DEFAULT 0,
			minutes_url TEXT,
			published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			is_on_time BOOLEAN NOT NULL DEFAULT TRUE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			UNIQUE (meeting_id, version_no)
		)`,
		`CREATE TABLE IF NOT EXISTS meeting_summaries (
			id BIGSERIAL PRIMARY KEY,
			meeting_id BIGINT NOT NULL UNIQUE REFERENCES meetings(id) ON DELETE CASCADE,
			topic_id BIGINT REFERENCES meeting_topics(id),
			summary_text TEXT NOT NULL,
			key_decisions JSONB NOT NULL DEFAULT '[]'::jsonb,
			key_open_issues JSONB NOT NULL DEFAULT '[]'::jsonb,
			is_visible_to_rag BOOLEAN NOT NULL DEFAULT TRUE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS qc_rules_config (
			id BIGSERIAL PRIMARY KEY,
			rule_key VARCHAR(64) NOT NULL UNIQUE,
			rule_value JSONB NOT NULL,
			updated_by VARCHAR(64) NOT NULL DEFAULT 'system',
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS qc_records (
			id BIGSERIAL PRIMARY KEY,
			qc_code VARCHAR(32) NOT NULL UNIQUE,
			meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
			transcript_id BIGINT REFERENCES meeting_transcripts(id),
			idempotency_key VARCHAR(128) NOT NULL UNIQUE,
			standard_version VARCHAR(32) NOT NULL DEFAULT 'v2.1',
			weight_template_name VARCHAR(64) DEFAULT '',
			meeting_type VARCHAR(32) DEFAULT '专题会',
			meeting_type_reason TEXT DEFAULT '',
			dept_snapshot_name VARCHAR(128) NOT NULL DEFAULT '默认部门',
			topic_label_snapshot VARCHAR(128) NOT NULL DEFAULT '无',
			prior_context_meeting_ids BIGINT[] DEFAULT ARRAY[]::BIGINT[],
			ai_scores JSONB NOT NULL DEFAULT '[]'::jsonb,
			ai_total SMALLINT,
			ai_grade VARCHAR(16),
			final_scores JSONB NOT NULL DEFAULT '[]'::jsonb,
			final_total SMALLINT,
			final_grade VARCHAR(16),
			doubtful_count SMALLINT NOT NULL DEFAULT 0,
			conversion_note TEXT,
			rule_triggers JSONB NOT NULL DEFAULT '[]'::jsonb,
			topic_alignment_note TEXT DEFAULT '',
			continuity_notes JSONB NOT NULL DEFAULT '[]'::jsonb,
			suggestions JSONB NOT NULL DEFAULT '[]'::jsonb,
			summary_line TEXT DEFAULT '',
			status VARCHAR(24) NOT NULL DEFAULT '待质检',
			insufficient_reason TEXT,
			exclude_or_recall_reason TEXT,
			rerun_count SMALLINT NOT NULL DEFAULT 0,
			included_in_stats BOOLEAN NOT NULL DEFAULT FALSE,
			is_latest BOOLEAN NOT NULL DEFAULT TRUE,
			reviewer_name VARCHAR(64),
			reviewed_at TIMESTAMPTZ,
			review_conclusion VARCHAR(24),
			review_reason TEXT,
			model_name VARCHAR(64) DEFAULT '',
			prompt_tokens INT NOT NULL DEFAULT 0,
			completion_tokens INT NOT NULL DEFAULT 0,
			latency_ms INT NOT NULL DEFAULT 0,
			quote_verified_rate NUMERIC(5,4) DEFAULT 1,
			raw_llm_output TEXT DEFAULT '',
			feishu_card_msg_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS qc_appeals (
			id BIGSERIAL PRIMARY KEY,
			appeal_code VARCHAR(32) NOT NULL UNIQUE,
			qc_record_id BIGINT NOT NULL REFERENCES qc_records(id),
			meeting_id BIGINT NOT NULL REFERENCES meetings(id),
			applicant_name VARCHAR(64) NOT NULL,
			applicant_open_id VARCHAR(64) NOT NULL,
			disputed_dimensions TEXT[] NOT NULL,
			reason TEXT NOT NULL,
			status VARCHAR(24) NOT NULL DEFAULT '待受理',
			handler_name VARCHAR(64),
			resolution TEXT,
			sla_due_at TIMESTAMPTZ NOT NULL,
			resolved_at TIMESTAMPTZ,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS qc_task_runs (
			id BIGSERIAL PRIMARY KEY,
			meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
			trigger_source VARCHAR(32) NOT NULL,
			probe_attempt SMALLINT NOT NULL DEFAULT 0,
			stage VARCHAR(32) NOT NULL,
			status VARCHAR(16) NOT NULL,
			error_message TEXT,
			duration_ms INT DEFAULT 0,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE IF NOT EXISTS qc_ab_runs (
			id BIGSERIAL PRIMARY KEY,
			meeting_id BIGINT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
			idempotency_key VARCHAR(128) NOT NULL,
			ab_group VARCHAR(32) NOT NULL,
			status VARCHAR(16),
			meeting_type VARCHAR(16),
			total_score INT,
			grade VARCHAR(16),
			baseline_total INT,
			baseline_grade VARCHAR(16),
			baseline_meeting_type VARCHAR(16),
			doubtful_count INT,
			quote_verified_rate NUMERIC(5,4),
			model_name VARCHAR(128),
			prompt_tokens INT,
			completion_tokens INT,
			latency_ms INT,
			error_message TEXT,
			response JSONB,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE INDEX IF NOT EXISTS idx_qc_ab_runs_meeting ON qc_ab_runs (meeting_id, ab_group)`,
		`CREATE TABLE IF NOT EXISTS audit_logs (
			id BIGSERIAL PRIMARY KEY,
			actor_open_id VARCHAR(64) NOT NULL,
			actor_name VARCHAR(64) NOT NULL,
			actor_role VARCHAR(32) NOT NULL,
			action VARCHAR(64) NOT NULL,
			target_type VARCHAR(32) NOT NULL,
			target_id VARCHAR(64) NOT NULL,
			detail JSONB NOT NULL DEFAULT '{}'::jsonb,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`INSERT INTO qc_rules_config (rule_key, rule_value, updated_by)
		 VALUES ('sensitive_keywords', '["薪酬","绩效沟通","裁员","面谈","面试","法务","审计","并购","投诉处理","来访"]'::jsonb, 'system')
		 ON CONFLICT (rule_key) DO NOTHING`,
		`ALTER TABLE meeting_transcripts ADD COLUMN IF NOT EXISTS source_mode VARCHAR(24) NOT NULL DEFAULT 'summary_only'`,
		`ALTER TABLE meeting_transcripts ADD COLUMN IF NOT EXISTS transcript_url TEXT`,
		`ALTER TABLE meeting_transcripts ADD COLUMN IF NOT EXISTS verbatim_text TEXT`,
		`ALTER TABLE meeting_transcripts ADD COLUMN IF NOT EXISTS structured_meta JSONB NOT NULL DEFAULT '{}'::jsonb`,
		`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS attendee_open_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`,
		`ALTER TABLE qc_records ADD COLUMN IF NOT EXISTS tribunal_result JSONB NOT NULL DEFAULT '{}'::jsonb`,
		`CREATE TABLE IF NOT EXISTS system_users (
			id BIGSERIAL PRIMARY KEY,
			open_id VARCHAR(64) NOT NULL UNIQUE,
			name VARCHAR(64) NOT NULL,
			role VARCHAR(32) NOT NULL DEFAULT 'employee',
			department VARCHAR(128) NOT NULL DEFAULT '默认部门',
			sso_bind_code VARCHAR(128) UNIQUE,
			is_active BOOLEAN NOT NULL DEFAULT TRUE,
			remark TEXT NOT NULL DEFAULT '',
			last_login_at TIMESTAMPTZ,
			created_by VARCHAR(64) NOT NULL DEFAULT 'system',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE INDEX IF NOT EXISTS idx_system_users_role ON system_users (role)`,
	}
	for _, q := range stmts {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			return fmt.Errorf("init schema failed: %w", err)
		}
	}
	if err := s.InitMemorySchema(ctx); err != nil {
		return err
	}
	return nil
}

func (s *Store) UpsertTopic(ctx context.Context, topicLabel, createdBy string) (*int64, error) {
	trimmed := strings.TrimSpace(topicLabel)
	if trimmed == "" || trimmed == "无" || strings.EqualFold(trimmed, "none") {
		return nil, nil
	}
	norm := strings.ToLower(strings.Join(strings.Fields(trimmed), ""))
	var id int64
	err := s.Pool.QueryRow(ctx, `
		INSERT INTO meeting_topics (normalized_name, display_name, meeting_count, last_meeting_at, created_by)
		VALUES ($1, $2, 1, NOW(), $3)
		ON CONFLICT (normalized_name) DO UPDATE
		SET meeting_count = meeting_topics.meeting_count + 1,
		    last_meeting_at = NOW(),
		    updated_at = NOW()
		RETURNING id
	`, norm, trimmed, createdBy).Scan(&id)
	if err != nil {
		return nil, err
	}
	return &id, nil
}

func (s *Store) SuggestTopics(ctx context.Context, q string) ([]map[string]any, error) {
	pattern := "%" + strings.TrimSpace(q) + "%"
	rows, err := s.Pool.Query(ctx, `
		SELECT id, display_name, meeting_count, COALESCE(latest_summary, '')
		FROM meeting_topics
		WHERE display_name ILIKE $1
		ORDER BY last_meeting_at DESC NULLS LAST, meeting_count DESC
		LIMIT 15
	`, pattern)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id int64
		var name, summary string
		var cnt int
		if err := rows.Scan(&id, &name, &cnt, &summary); err == nil {
			out = append(out, map[string]any{
				"id": id, "name": name, "meetingCount": cnt, "latestSummary": summary,
			})
		}
	}
	return out, nil
}

func (s *Store) GetSensitiveKeywords(ctx context.Context) []string {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'sensitive_keywords'`).Scan(&raw)
	if err != nil {
		return []string{"薪酬", "绩效沟通", "裁员", "面谈", "面试", "法务", "审计", "并购", "投诉处理"}
	}
	list := []string{}
	_ = json.Unmarshal(raw, &list)
	return list
}

func (s *Store) SetSensitiveKeywords(ctx context.Context, list []string, actor string) error {
	if list == nil {
		list = []string{}
	}
	b, _ := json.Marshal(list)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('sensitive_keywords', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return err
}

type TypeWeightRule struct {
	MeetingType          string         `json:"meetingType"`
	Weights              map[string]int `json:"weights"`
	ExemptActionHardFlaw bool           `json:"exemptActionHardFlaw"`
	ExemptKeyThreshold   bool           `json:"exemptKeyThreshold"`
}

type WeightMatrixConfig struct {
	Version   string           `json:"version"`
	UpdatedAt string           `json:"updatedAt"`
	UpdatedBy string           `json:"updatedBy"`
	Rules     []TypeWeightRule `json:"rules"`
}

func DefaultWeightMatrixConfig() WeightMatrixConfig {
	return WeightMatrixConfig{
		Version:   "v2.1",
		UpdatedAt: "2026-11-15",
		UpdatedBy: "system",
		Rules: []TypeWeightRule{
			{MeetingType: "评审会", Weights: map[string]int{"goal": 4, "discussion": 5, "decision": 6, "action": 6, "efficiency": 4, "role": 5}, ExemptActionHardFlaw: false, ExemptKeyThreshold: false},
			{MeetingType: "经营分析会", Weights: map[string]int{"goal": 5, "discussion": 6, "decision": 6, "action": 5, "efficiency": 4, "role": 4}, ExemptActionHardFlaw: false, ExemptKeyThreshold: false},
			{MeetingType: "周会", Weights: map[string]int{"goal": 5, "discussion": 5, "decision": 5, "action": 5, "efficiency": 5, "role": 5}, ExemptActionHardFlaw: false, ExemptKeyThreshold: false},
			{MeetingType: "例会", Weights: map[string]int{"goal": 5, "discussion": 5, "decision": 5, "action": 5, "efficiency": 5, "role": 5}, ExemptActionHardFlaw: false, ExemptKeyThreshold: false},
			{MeetingType: "专题会", Weights: map[string]int{"goal": 5, "discussion": 6, "decision": 5, "action": 6, "efficiency": 4, "role": 4}, ExemptActionHardFlaw: false, ExemptKeyThreshold: false},
			{MeetingType: "全员会", Weights: map[string]int{"goal": 7, "discussion": 4, "decision": 4, "action": 3, "efficiency": 6, "role": 6}, ExemptActionHardFlaw: true, ExemptKeyThreshold: true},
		},
	}
}

func (c WeightMatrixConfig) ToPythonMap() map[string]map[string]any {
	out := make(map[string]map[string]any, len(c.Rules))
	for _, r := range c.Rules {
		if strings.TrimSpace(r.MeetingType) == "" {
			continue
		}
		out[r.MeetingType] = map[string]any{
			"weights":                 r.Weights,
			"exempt_action_hard_flaw": r.ExemptActionHardFlaw,
			"exempt_key_threshold":    r.ExemptKeyThreshold,
		}
	}
	return out
}

func (s *Store) GetWeightMatrix(ctx context.Context) WeightMatrixConfig {
	var raw []byte
	var updatedBy, updatedAt string
	err := s.Pool.QueryRow(ctx, `
		SELECT rule_value, COALESCE(updated_by,'system'),
		       to_char(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')
		FROM qc_rules_config WHERE rule_key = 'type_weight_matrix'
	`).Scan(&raw, &updatedBy, &updatedAt)
	if err != nil {
		return DefaultWeightMatrixConfig()
	}
	var cfg WeightMatrixConfig
	if json.Unmarshal(raw, &cfg) != nil || len(cfg.Rules) == 0 {
		return DefaultWeightMatrixConfig()
	}
	if cfg.Version == "" {
		cfg.Version = "v2.2"
	}
	if cfg.UpdatedAt == "" {
		cfg.UpdatedAt = updatedAt
	}
	if cfg.UpdatedBy == "" {
		cfg.UpdatedBy = updatedBy
	}
	return cfg
}

func (s *Store) SetWeightMatrix(ctx context.Context, cfg WeightMatrixConfig, actor string) (WeightMatrixConfig, error) {
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	nowStr := time.Now().In(sh).Format("2006-01-02 15:04:05")
	if strings.TrimSpace(cfg.Version) == "" {
		cfg.Version = "v2.2"
	}
	cfg.UpdatedAt = nowStr
	cfg.UpdatedBy = actor
	b, _ := json.Marshal(cfg)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('type_weight_matrix', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return cfg, err
}

func (s *Store) GetShadowMode(ctx context.Context) bool {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'shadow_mode'`).Scan(&raw)
	if err != nil {
		return false
	}
	var obj struct {
		Enabled bool `json:"enabled"`
	}
	if json.Unmarshal(raw, &obj) == nil {
		return obj.Enabled
	}
	var b bool
	if json.Unmarshal(raw, &b) == nil {
		return b
	}
	return false
}

func (s *Store) SetShadowMode(ctx context.Context, enabled bool, actor string) error {
	b, _ := json.Marshal(map[string]any{"enabled": enabled})
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('shadow_mode', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return err
}

func (s *Store) WriteAudit(ctx context.Context, openID, name, role, action, targetType, targetID string, detail map[string]any) {
	b, _ := json.Marshal(detail)
	_, _ = s.Pool.Exec(ctx, `
		INSERT INTO audit_logs (actor_open_id, actor_name, actor_role, action, target_type, target_id, detail)
		VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
	`, openID, name, role, action, targetType, targetID, string(b))
}

type PriorSummary struct {
	MeetingID    int64    `json:"meeting_id"`
	Date         string   `json:"date"`
	Title        string   `json:"title"`
	SummaryText  string   `json:"summary_text"`
	KeyDecisions []string `json:"key_decisions"`
}

func (s *Store) RecentTopicSummaries(ctx context.Context, topicID *int64, excludeMeetingID int64) ([]PriorSummary, []int64) {
	list := []PriorSummary{}
	ids := []int64{}
	if topicID == nil {
		return list, ids
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT m.id, to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'), m.title, ms.summary_text, ms.key_decisions
		FROM meeting_summaries ms
		JOIN meetings m ON m.id = ms.meeting_id
		WHERE ms.topic_id = $1 AND ms.is_visible_to_rag = TRUE AND m.id <> $2
		ORDER BY ms.created_at DESC
		LIMIT 3
	`, *topicID, excludeMeetingID)
	if err != nil {
		return list, ids
	}
	defer rows.Close()
	for rows.Next() {
		var p PriorSummary
		var decRaw []byte
		if err := rows.Scan(&p.MeetingID, &p.Date, &p.Title, &p.SummaryText, &decRaw); err == nil {
			_ = json.Unmarshal(decRaw, &p.KeyDecisions)
			if p.KeyDecisions == nil {
				p.KeyDecisions = []string{}
			}
			list = append(list, p)
			ids = append(ids, p.MeetingID)
		}
	}
	return list, ids
}

func (s *Store) RecordTaskRun(ctx context.Context, meetingID int64, source string, attempt int, stage, status, errMsg string, ms int) {
	_, _ = s.Pool.Exec(ctx, `
		INSERT INTO qc_task_runs (meeting_id, trigger_source, probe_attempt, stage, status, error_message, duration_ms)
		VALUES ($1,$2,$3,$4,$5,$6,$7)
	`, meetingID, source, attempt, stage, status, errMsg, ms)
}

func AddWorkdays(from time.Time, days int) time.Time {
	cur := from
	added := 0
	for added < days {
		cur = cur.Add(24 * time.Hour)
		wd := cur.Weekday()
		if wd != time.Saturday && wd != time.Sunday {
			added++
		}
	}
	return cur
}

type SystemUser struct {
	ID          int64  `json:"id"`
	OpenID      string `json:"openId"`
	Name        string `json:"name"`
	Role        string `json:"role"`
	Department  string `json:"department"`
	SSOBindCode string `json:"ssoBindCode"`
	IsActive    bool   `json:"isActive"`
	Remark      string `json:"remark"`
	LastLoginAt string `json:"lastLoginAt"`
	CreatedBy   string `json:"createdBy"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

var ValidRoles = map[string]bool{
	"employee":         true,
	"organizer":        true,
	"dept_head":        true,
	"executive":        true,
	"governance_admin": true,
	"ops":              true,
}

// SyncConfiguredUsers 启动时将环境变量中已绑定的飞书账号同步进 system_users（默认普通用户 employee，角色权限由管理员人工授权；已存在的保留数据库中的角色修改）
func (s *Store) SyncConfiguredUsers(ctx context.Context, bookingPeople map[string]string, ssoSubjects map[string]string, adminOpenIDs map[string]bool) {
	bindByOpenID := map[string]string{}
	for bindCode, oid := range ssoSubjects {
		if oid != "" && bindCode != "" {
			bindByOpenID[oid] = bindCode
		}
	}
	hasExistingAdmin := s.CountActiveAdmins(ctx) > 0
	for oid, name := range bookingPeople {
		if oid == "" || name == "" {
			continue
		}
		role := "employee"
		dept := "默认部门"
		if adminOpenIDs[oid] {
			role = "governance_admin"
			dept = "运营治理部"
			hasExistingAdmin = true
		} else if len(adminOpenIDs) == 0 && !hasExistingAdmin {
			// 仅在全新空库且未配置 ADMIN_OPEN_IDS 时为首个账号保留初始管理员，防止锁死
			role = "governance_admin"
			dept = "运营治理部"
			hasExistingAdmin = true
		}
		var bindVal any = nil
		if bc := strings.TrimSpace(bindByOpenID[oid]); bc != "" {
			bindVal = bc
		}
		_, _ = s.Pool.Exec(ctx, `
			INSERT INTO system_users (open_id, name, role, department, sso_bind_code, is_active, created_by)
			VALUES ($1, $2, $3, $4, $5, TRUE, 'env_seed')
			ON CONFLICT (open_id) DO UPDATE
			SET sso_bind_code = COALESCE(system_users.sso_bind_code, EXCLUDED.sso_bind_code)
		`, oid, name, role, dept, bindVal)
	}
}

func (s *Store) GetUserByOpenID(ctx context.Context, openID string) (*SystemUser, error) {
	var u SystemUser
	err := s.Pool.QueryRow(ctx, `
		SELECT id, open_id, name, role, department, COALESCE(sso_bind_code,''), is_active, COALESCE(remark,''),
		       COALESCE(to_char(last_login_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), ''),
		       COALESCE(created_by,''),
		       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'),
		       to_char(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI')
		FROM system_users WHERE open_id = $1
	`, openID).Scan(&u.ID, &u.OpenID, &u.Name, &u.Role, &u.Department, &u.SSOBindCode, &u.IsActive, &u.Remark, &u.LastLoginAt, &u.CreatedBy, &u.CreatedAt, &u.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) GetUserByBindCode(ctx context.Context, bindCode string) (*SystemUser, error) {
	var u SystemUser
	err := s.Pool.QueryRow(ctx, `
		SELECT id, open_id, name, role, department, COALESCE(sso_bind_code,''), is_active, COALESCE(remark,''),
		       COALESCE(to_char(last_login_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), ''),
		       COALESCE(created_by,''),
		       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'),
		       to_char(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI')
		FROM system_users WHERE sso_bind_code = $1
	`, bindCode).Scan(&u.ID, &u.OpenID, &u.Name, &u.Role, &u.Department, &u.SSOBindCode, &u.IsActive, &u.Remark, &u.LastLoginAt, &u.CreatedBy, &u.CreatedAt, &u.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) TouchUserLogin(ctx context.Context, openID string) {
	_, _ = s.Pool.Exec(ctx, `UPDATE system_users SET last_login_at = NOW() WHERE open_id = $1`, openID)
}

func (s *Store) GetUsersByName(ctx context.Context, name string) ([]SystemUser, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT id, open_id, name, role, department, COALESCE(sso_bind_code,''), is_active, COALESCE(remark,''),
		       COALESCE(to_char(last_login_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), ''),
		       COALESCE(created_by,''),
		       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'),
		       to_char(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI')
		FROM system_users WHERE name = $1
	`, strings.TrimSpace(name))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []SystemUser
	for rows.Next() {
		var u SystemUser
		if rows.Scan(&u.ID, &u.OpenID, &u.Name, &u.Role, &u.Department, &u.SSOBindCode, &u.IsActive, &u.Remark, &u.LastLoginAt, &u.CreatedBy, &u.CreatedAt, &u.UpdatedAt) == nil {
			list = append(list, u)
		}
	}
	return list, nil
}

func (s *Store) BindUserSSOCode(ctx context.Context, openID, bindCode string) error {
	_, err := s.Pool.Exec(ctx, `
		UPDATE system_users
		SET sso_bind_code = $2, updated_at = NOW()
		WHERE open_id = $1 AND (sso_bind_code IS NULL OR sso_bind_code = '')
	`, strings.TrimSpace(openID), strings.TrimSpace(bindCode))
	return err
}

func (s *Store) ListUsers(ctx context.Context) ([]SystemUser, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT id, open_id, name, role, department, COALESCE(sso_bind_code,''), is_active, COALESCE(remark,''),
		       COALESCE(to_char(last_login_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'), ''),
		       COALESCE(created_by,''),
		       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'),
		       to_char(updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI')
		FROM system_users
		ORDER BY (CASE role WHEN 'governance_admin' THEN 1 WHEN 'executive' THEN 2 WHEN 'dept_head' THEN 3 WHEN 'ops' THEN 4 WHEN 'organizer' THEN 5 ELSE 6 END), id ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []SystemUser{}
	for rows.Next() {
		var u SystemUser
		if rows.Scan(&u.ID, &u.OpenID, &u.Name, &u.Role, &u.Department, &u.SSOBindCode, &u.IsActive, &u.Remark, &u.LastLoginAt, &u.CreatedBy, &u.CreatedAt, &u.UpdatedAt) == nil {
			list = append(list, u)
		}
	}
	return list, nil
}

func (s *Store) UpsertUser(ctx context.Context, openID, name, role, department, ssoBindCode string, isActive bool, remark, createdBy string) (*SystemUser, error) {
	var bindVal any = nil
	if bc := strings.TrimSpace(ssoBindCode); bc != "" {
		bindVal = bc
	}
	if strings.TrimSpace(department) == "" {
		department = "默认部门"
	}
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO system_users (open_id, name, role, department, sso_bind_code, is_active, remark, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (open_id) DO UPDATE
		SET name = EXCLUDED.name,
		    role = EXCLUDED.role,
		    department = EXCLUDED.department,
		    sso_bind_code = EXCLUDED.sso_bind_code,
		    is_active = EXCLUDED.is_active,
		    remark = EXCLUDED.remark,
		    updated_at = NOW()
	`, strings.TrimSpace(openID), strings.TrimSpace(name), role, strings.TrimSpace(department), bindVal, isActive, strings.TrimSpace(remark), createdBy)
	if err != nil {
		return nil, err
	}
	return s.GetUserByOpenID(ctx, strings.TrimSpace(openID))
}

func (s *Store) DeleteUser(ctx context.Context, openID string) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM system_users WHERE open_id = $1`, openID)
	return err
}

func (s *Store) CountActiveAdmins(ctx context.Context) int {
	var cnt int
	_ = s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM system_users WHERE role = 'governance_admin' AND is_active = TRUE`).Scan(&cnt)
	return cnt
}

func (s *Store) GetPipelineConfigRaw(ctx context.Context) ([]byte, error) {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'pipeline_config'`).Scan(&raw)
	return raw, err
}

func (s *Store) SavePipelineConfigRaw(ctx context.Context, raw []byte, updatedBy string) error {
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('pipeline_config', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE
		SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(raw), updatedBy)
	return err
}

func (s *Store) UpdateQCTribunalResult(ctx context.Context, qcID int64, tribunalJSON []byte) error {
	_, err := s.Pool.Exec(ctx, `
		UPDATE qc_records
		SET tribunal_result = $1::jsonb, updated_at = NOW()
		WHERE id = $2
	`, string(tribunalJSON), qcID)
	return err
}
