package db

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

type AgentMemory struct {
	ID               string    `json:"id"`
	Kind             string    `json:"kind"`  // rule | preference | fact | episode
	Scope            string    `json:"scope"` // global | dept | topic
	DeptName         string    `json:"deptName"`
	TopicID          *int64    `json:"topicId,omitempty"`
	TopicLabel       string    `json:"topicLabel"`
	Title            string    `json:"title"`
	Content          string    `json:"content"`
	Why              string    `json:"why"`
	Tags             []string  `json:"tags"`
	Source           string    `json:"source"` // manual | appeal | auto_qc
	Status           string    `json:"status"` // candidate | active | archived
	Pinned           bool      `json:"pinned"`
	EvidenceCount    int       `json:"evidenceCount"`
	SourceMeetingIDs []int64   `json:"sourceMeetingIds"`
	SourceQCID       int64     `json:"sourceQcId,omitempty"`
	Embedding        []float32 `json:"-"`
	HasEmbedding     bool      `json:"hasEmbedding"`
	EmbeddingModel   string    `json:"embeddingModel,omitempty"`
	RecallCount      int       `json:"recallCount"`
	LastRecalledAt   string    `json:"lastRecalledAt,omitempty"`
	CreatedBy        string    `json:"createdBy"`
	CreatedAt        string    `json:"createdAt"`
	UpdatedAt        string    `json:"updatedAt"`
	ArchivedAt       string    `json:"archivedAt,omitempty"`
	ArchiveReason    string    `json:"archiveReason,omitempty"`
}

type AgentMemoryConfig struct {
	// 4 个核心开关（对齐 Magpie 记忆范式）
	InjectEnabled             bool            `json:"injectEnabled"`
	InjectAgents              map[string]bool `json:"injectAgents"`
	InjectTopK                int             `json:"injectTopK"`
	InjectMaxChars            int             `json:"injectMaxChars"`
	AutoLearnEnabled          bool            `json:"autoLearnEnabled"`
	CorroborationThreshold    int             `json:"corroborationThreshold"`
	LearnProviderID           string          `json:"learnProviderId"`
	LearnModel                string          `json:"learnModel"`
	NightlyConsolidateEnabled bool            `json:"nightlyConsolidateEnabled"`
	ConsolidateHour           int             `json:"consolidateHour"`
	ArchiveInactiveDays       int             `json:"archiveInactiveDays"`
	CandidateExpireDays       int             `json:"candidateExpireDays"`
	EventRetainDays           int             `json:"eventRetainDays"`
	SemanticSearchEnabled     bool            `json:"semanticSearchEnabled"`
	EmbeddingProviderID       string          `json:"embeddingProviderId"`
	EmbeddingModel            string          `json:"embeddingModel"`
	EmbeddingDims             int             `json:"embeddingDims"`

	// OpenSearch 历史会议语义归档与 AI 三态门控配置
	ArchiveRecallEnabled    bool     `json:"archiveRecallEnabled"`
	ArchiveTopMeetings      int      `json:"archiveTopMeetings"`
	ArchiveTimeDecayDays    int      `json:"archiveTimeDecayDays"`
	ArchiveMinOverlapHumans int      `json:"archiveMinOverlapHumans"`
	ArchiveMinOverlapRatio  float64  `json:"archiveMinOverlapRatio"`
	RerankEnabled           bool     `json:"rerankEnabled"`
	RerankProviderID        string   `json:"rerankProviderId"`
	RerankModel             string   `json:"rerankModel"`
	AISensitiveGateEnabled  bool     `json:"aiSensitiveGateEnabled"`
	RestrictedDepts         []string `json:"restrictedDepts"`

	// 运行时元信息
	LastConsolidatedAt     string `json:"lastConsolidatedAt,omitempty"`
	LastConsolidateSummary string `json:"lastConsolidateSummary,omitempty"`
	UpdatedAt              string `json:"updatedAt,omitempty"`
	UpdatedBy              string `json:"updatedBy,omitempty"`
}

type MemoryActivityStats struct {
	Days                    int     `json:"days"`
	CreatedCount            int     `json:"createdCount"`
	CreatedPerDay           float64 `json:"createdPerDay"`
	RecallHits              int     `json:"recallHits"`
	RecallQCCount           int     `json:"recallQcCount"`
	TotalQCCount            int     `json:"totalQcCount"`
	RecallRate              float64 `json:"recallRate"`
	UpdatedCount            int     `json:"updatedCount"`
	UpdateRate              float64 `json:"updateRate"`
	CleanedCount            int     `json:"cleanedCount"`
	CleanRate               float64 `json:"cleanRate"`
	ActiveTotal             int     `json:"activeTotal"`
	CandidateTotal          int     `json:"candidateTotal"`
	ArchivedTotal           int     `json:"archivedTotal"`
	PinnedTotal             int     `json:"pinnedTotal"`
	EmbeddedTotal           int     `json:"embeddedTotal"`
	ArchivedMeetingsTotal   int     `json:"archivedMeetingsTotal"`
	RecallableMeetingsTotal int     `json:"recallableMeetingsTotal"`
	MaskedChunksTotal       int     `json:"maskedChunksTotal"`
}

type MemoryListFilter struct {
	Status   string // active | candidate | archived | all
	Kind     string // rule | preference | fact | episode | all
	Scope    string // global | dept | topic | all
	DeptName string
	Query    string
	Limit    int
}

type RecallHitEvent struct {
	MemoryID  string
	MeetingID int64
	AgentKey  string
	Score     float64
}

type MeetingArchiveMeta struct {
	MeetingID         int64    `json:"meetingId"`
	MeetingNo         string   `json:"meetingNo"`
	Title             string   `json:"title"`
	DeptName          string   `json:"deptName"`
	TopicID           *int64   `json:"topicId,omitempty"`
	TopicLabel        string   `json:"topicLabel"`
	MeetingDate       string   `json:"meetingDate"`
	AttendeeOpenIDs   []string `json:"attendeeOpenIds"`
	AttendeeNames     []string `json:"attendeeNames"`
	SummaryText       string   `json:"summaryText"`
	KeyDecisions      []string `json:"keyDecisions"`
	SensitivityLevel  string   `json:"sensitivityLevel"` // normal | partial_masked | sensitive | confidential | restricted
	SensitivityReason string   `json:"sensitivityReason"`
	RecallAllowed     bool     `json:"recallAllowed"`
	ChunkCount        int      `json:"chunkCount"`
	MaskedChunkCount  int      `json:"maskedChunkCount"`
	OpenSearchSynced  bool     `json:"openSearchSynced"`
	SyncedAt          string   `json:"syncedAt,omitempty"`
	UpdatedAt         string   `json:"updatedAt,omitempty"`
}

func DefaultAgentMemoryConfig() AgentMemoryConfig {
	return AgentMemoryConfig{
		InjectEnabled: true,
		InjectAgents: map[string]bool{
			"primary": true,
			"judge1":  true,
			"judge2":  true,
			"judge3":  true,
		},
		InjectTopK:                6,
		InjectMaxChars:            1400,
		AutoLearnEnabled:          true,
		CorroborationThreshold:    2,
		LearnProviderID:           "default_cluster",
		LearnModel:                "deepseek-v4.1-flash-1017",
		NightlyConsolidateEnabled: true,
		ConsolidateHour:           3,
		ArchiveInactiveDays:       90,
		CandidateExpireDays:       30,
		EventRetainDays:           180,
		SemanticSearchEnabled:     false,
		EmbeddingProviderID:       "default_cluster",
		EmbeddingModel:            "text-embedding-v3",
		EmbeddingDims:             1024,
		ArchiveRecallEnabled:      true,
		ArchiveTopMeetings:        3,
		ArchiveTimeDecayDays:      90,
		ArchiveMinOverlapHumans:   2,
		ArchiveMinOverlapRatio:    0.30,
		RerankEnabled:             false,
		RerankProviderID:          "default_cluster",
		RerankModel:               "bge-reranker-v2-m3",
		AISensitiveGateEnabled:    true,
		RestrictedDepts:           []string{"董事会", "法务部", "薪酬绩效组"},
	}
}

func normalizeMemoryConfig(in AgentMemoryConfig) AgentMemoryConfig {
	def := DefaultAgentMemoryConfig()
	if in.InjectAgents == nil {
		in.InjectAgents = def.InjectAgents
	} else {
		for k, v := range def.InjectAgents {
			if _, ok := in.InjectAgents[k]; !ok {
				in.InjectAgents[k] = v
			}
		}
	}
	if in.InjectTopK <= 0 || in.InjectTopK > 20 {
		in.InjectTopK = def.InjectTopK
	}
	if in.InjectMaxChars < 300 || in.InjectMaxChars > 6000 {
		in.InjectMaxChars = def.InjectMaxChars
	}
	if in.CorroborationThreshold < 1 || in.CorroborationThreshold > 10 {
		in.CorroborationThreshold = def.CorroborationThreshold
	}
	if strings.TrimSpace(in.LearnProviderID) == "" {
		in.LearnProviderID = def.LearnProviderID
	}
	if strings.TrimSpace(in.LearnModel) == "" {
		in.LearnModel = def.LearnModel
	}
	if in.ConsolidateHour < 0 || in.ConsolidateHour > 23 {
		in.ConsolidateHour = def.ConsolidateHour
	}
	if in.ArchiveInactiveDays < 7 || in.ArchiveInactiveDays > 730 {
		in.ArchiveInactiveDays = def.ArchiveInactiveDays
	}
	if in.CandidateExpireDays < 3 || in.CandidateExpireDays > 365 {
		in.CandidateExpireDays = def.CandidateExpireDays
	}
	if in.EventRetainDays < 30 || in.EventRetainDays > 730 {
		in.EventRetainDays = def.EventRetainDays
	}
	if strings.TrimSpace(in.EmbeddingProviderID) == "" {
		in.EmbeddingProviderID = def.EmbeddingProviderID
	}
	if strings.TrimSpace(in.EmbeddingModel) == "" {
		in.EmbeddingModel = def.EmbeddingModel
	}
	if in.EmbeddingDims <= 0 || in.EmbeddingDims > 4096 {
		in.EmbeddingDims = def.EmbeddingDims
	}
	if in.ArchiveTopMeetings <= 0 || in.ArchiveTopMeetings > 10 {
		in.ArchiveTopMeetings = def.ArchiveTopMeetings
	}
	if in.ArchiveTimeDecayDays < 7 || in.ArchiveTimeDecayDays > 730 {
		in.ArchiveTimeDecayDays = def.ArchiveTimeDecayDays
	}
	if in.ArchiveMinOverlapHumans < 1 || in.ArchiveMinOverlapHumans > 20 {
		in.ArchiveMinOverlapHumans = def.ArchiveMinOverlapHumans
	}
	if in.ArchiveMinOverlapRatio <= 0 || in.ArchiveMinOverlapRatio > 1 {
		in.ArchiveMinOverlapRatio = def.ArchiveMinOverlapRatio
	}
	if strings.TrimSpace(in.RerankProviderID) == "" {
		in.RerankProviderID = def.RerankProviderID
	}
	if strings.TrimSpace(in.RerankModel) == "" {
		in.RerankModel = def.RerankModel
	}
	if in.RestrictedDepts == nil {
		in.RestrictedDepts = def.RestrictedDepts
	}
	return in
}

// InitMemorySchema 初始化 Agent 记忆库、活动事件表与全文归档元数据表（幂等）
func (s *Store) InitMemorySchema(ctx context.Context) error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS agent_memories (
			id VARCHAR(64) PRIMARY KEY,
			kind VARCHAR(24) NOT NULL DEFAULT 'fact',
			scope VARCHAR(24) NOT NULL DEFAULT 'dept',
			dept_name VARCHAR(128) NOT NULL DEFAULT '',
			topic_id BIGINT,
			topic_label VARCHAR(128) NOT NULL DEFAULT '',
			title VARCHAR(200) NOT NULL DEFAULT '',
			content TEXT NOT NULL,
			why TEXT NOT NULL DEFAULT '',
			tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
			source VARCHAR(24) NOT NULL DEFAULT 'manual',
			status VARCHAR(24) NOT NULL DEFAULT 'active',
			pinned BOOLEAN NOT NULL DEFAULT FALSE,
			evidence_count INT NOT NULL DEFAULT 1,
			source_meeting_ids BIGINT[] NOT NULL DEFAULT ARRAY[]::BIGINT[],
			source_qc_id BIGINT NOT NULL DEFAULT 0,
			embedding REAL[] NOT NULL DEFAULT ARRAY[]::REAL[],
			embedding_model VARCHAR(128) NOT NULL DEFAULT '',
			recall_count INT NOT NULL DEFAULT 0,
			last_recalled_at TIMESTAMPTZ,
			created_by VARCHAR(64) NOT NULL DEFAULT 'system',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			archived_at TIMESTAMPTZ,
			archive_reason TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_memories_status_scope ON agent_memories (status, scope, dept_name)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_memories_topic ON agent_memories (topic_id) WHERE topic_id IS NOT NULL`,
		`CREATE INDEX IF NOT EXISTS idx_agent_memories_updated ON agent_memories (updated_at DESC)`,
		`CREATE TABLE IF NOT EXISTS agent_memory_events (
			id BIGSERIAL PRIMARY KEY,
			event_type VARCHAR(24) NOT NULL,
			memory_id VARCHAR(64) NOT NULL DEFAULT '',
			meeting_id BIGINT NOT NULL DEFAULT 0,
			agent_key VARCHAR(32) NOT NULL DEFAULT '',
			score REAL NOT NULL DEFAULT 0,
			detail TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_memory_events_time_type ON agent_memory_events (created_at DESC, event_type)`,
		`CREATE INDEX IF NOT EXISTS idx_agent_memory_events_memory ON agent_memory_events (memory_id)`,
		`CREATE TABLE IF NOT EXISTS meeting_archive_meta (
			meeting_id BIGINT PRIMARY KEY,
			meeting_no VARCHAR(32) NOT NULL DEFAULT '',
			title VARCHAR(256) NOT NULL DEFAULT '',
			dept_name VARCHAR(128) NOT NULL DEFAULT '',
			topic_id BIGINT,
			topic_label VARCHAR(128) NOT NULL DEFAULT '',
			meeting_date VARCHAR(32) NOT NULL DEFAULT '',
			attendee_open_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
			attendee_names TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
			summary_text TEXT NOT NULL DEFAULT '',
			key_decisions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
			sensitivity_level VARCHAR(24) NOT NULL DEFAULT 'normal',
			sensitivity_reason TEXT NOT NULL DEFAULT '',
			recall_allowed BOOLEAN NOT NULL DEFAULT TRUE,
			chunk_count INT NOT NULL DEFAULT 0,
			masked_chunk_count INT NOT NULL DEFAULT 0,
			opensearch_synced BOOLEAN NOT NULL DEFAULT FALSE,
			synced_at TIMESTAMPTZ,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE INDEX IF NOT EXISTS idx_meeting_archive_recall_dept ON meeting_archive_meta (recall_allowed, dept_name, updated_at DESC)`,
	}
	for _, q := range stmts {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			return fmt.Errorf("init memory schema failed: %w", err)
		}
	}
	return nil
}

func (s *Store) GetMemoryConfig(ctx context.Context) AgentMemoryConfig {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'agent_memory_config'`).Scan(&raw)
	if err != nil || len(raw) == 0 {
		return DefaultAgentMemoryConfig()
	}
	cfg := DefaultAgentMemoryConfig()
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return DefaultAgentMemoryConfig()
	}
	return normalizeMemoryConfig(cfg)
}

func (s *Store) SaveMemoryConfig(ctx context.Context, in AgentMemoryConfig, actor string) (AgentMemoryConfig, error) {
	cfg := normalizeMemoryConfig(in)
	cfg.UpdatedAt = time.Now().Format("2006-01-02 15:04:05")
	cfg.UpdatedBy = actor
	b, _ := json.Marshal(cfg)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('agent_memory_config', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return cfg, err
}

func normalizeKind(k string) string {
	switch strings.ToLower(strings.TrimSpace(k)) {
	case "rule", "preference", "fact", "episode":
		return strings.ToLower(strings.TrimSpace(k))
	default:
		return "fact"
	}
}

func normalizeScope(sc string) string {
	switch strings.ToLower(strings.TrimSpace(sc)) {
	case "global", "dept", "topic":
		return strings.ToLower(strings.TrimSpace(sc))
	default:
		return "global"
	}
}

func normalizeMemoryStatus(st string) string {
	switch strings.ToLower(strings.TrimSpace(st)) {
	case "candidate", "active", "archived":
		return strings.ToLower(strings.TrimSpace(st))
	default:
		return "active"
	}
}

func scanAgentMemory(scan func(dest ...any) error) (AgentMemory, error) {
	var m AgentMemory
	var lastRecalled, archivedAt *time.Time
	var createdAt, updatedAt time.Time
	err := scan(
		&m.ID, &m.Kind, &m.Scope, &m.DeptName, &m.TopicID, &m.TopicLabel,
		&m.Title, &m.Content, &m.Why, &m.Tags, &m.Source, &m.Status, &m.Pinned,
		&m.EvidenceCount, &m.SourceMeetingIDs, &m.SourceQCID,
		&m.Embedding, &m.EmbeddingModel, &m.RecallCount, &lastRecalled,
		&m.CreatedBy, &createdAt, &updatedAt, &archivedAt, &m.ArchiveReason,
	)
	if err != nil {
		return AgentMemory{}, err
	}
	if m.Tags == nil {
		m.Tags = []string{}
	}
	if m.SourceMeetingIDs == nil {
		m.SourceMeetingIDs = []int64{}
	}
	m.HasEmbedding = len(m.Embedding) > 0
	m.CreatedAt = createdAt.Format("2006-01-02 15:04:05")
	m.UpdatedAt = updatedAt.Format("2006-01-02 15:04:05")
	if lastRecalled != nil {
		m.LastRecalledAt = lastRecalled.Format("2006-01-02 15:04:05")
	}
	if archivedAt != nil {
		m.ArchivedAt = archivedAt.Format("2006-01-02 15:04:05")
	}
	return m, nil
}

const memorySelectCols = `
	id, kind, scope, dept_name, topic_id, topic_label,
	title, content, why, tags, source, status, pinned,
	evidence_count, source_meeting_ids, source_qc_id,
	embedding, embedding_model, recall_count, last_recalled_at,
	created_by, created_at, updated_at, archived_at, archive_reason
`

func (s *Store) ListMemories(ctx context.Context, f MemoryListFilter) ([]AgentMemory, error) {
	where := []string{"1=1"}
	args := []any{}
	idx := 1

	if st := strings.TrimSpace(f.Status); st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", idx))
		args = append(args, st)
		idx++
	}
	if k := strings.TrimSpace(f.Kind); k != "" && k != "all" {
		where = append(where, fmt.Sprintf("kind = $%d", idx))
		args = append(args, k)
		idx++
	}
	if sc := strings.TrimSpace(f.Scope); sc != "" && sc != "all" {
		where = append(where, fmt.Sprintf("scope = $%d", idx))
		args = append(args, sc)
		idx++
	}
	if dn := strings.TrimSpace(f.DeptName); dn != "" {
		where = append(where, fmt.Sprintf("dept_name = $%d", idx))
		args = append(args, dn)
		idx++
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + q + "%"
		where = append(where, fmt.Sprintf("(title ILIKE $%d OR content ILIKE $%d OR why ILIKE $%d OR dept_name ILIKE $%d OR topic_label ILIKE $%d OR array_to_string(tags, ' ') ILIKE $%d)", idx, idx, idx, idx, idx, idx))
		args = append(args, like)
		idx++
	}
	limit := f.Limit
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	args = append(args, limit)
	sqlStr := fmt.Sprintf(`
		SELECT %s
		FROM agent_memories
		WHERE %s
		ORDER BY pinned DESC, updated_at DESC
		LIMIT $%d
	`, memorySelectCols, strings.Join(where, " AND "), idx)

	rows, err := s.Pool.Query(ctx, sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AgentMemory{}
	for rows.Next() {
		m, err := scanAgentMemory(rows.Scan)
		if err == nil {
			out = append(out, m)
		}
	}
	return out, nil
}

func (s *Store) ListAllActiveMemories(ctx context.Context) ([]AgentMemory, error) {
	rows, err := s.Pool.Query(ctx, fmt.Sprintf(`
		SELECT %s
		FROM agent_memories
		WHERE status = 'active'
		ORDER BY pinned DESC, updated_at DESC
		LIMIT 20000
	`, memorySelectCols))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AgentMemory{}
	for rows.Next() {
		if m, err := scanAgentMemory(rows.Scan); err == nil {
			out = append(out, m)
		}
	}
	return out, nil
}

func (s *Store) ListNonArchivedMemories(ctx context.Context) ([]AgentMemory, error) {
	rows, err := s.Pool.Query(ctx, fmt.Sprintf(`
		SELECT %s
		FROM agent_memories
		WHERE status IN ('active', 'candidate')
		ORDER BY updated_at DESC
		LIMIT 20000
	`, memorySelectCols))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AgentMemory{}
	for rows.Next() {
		if m, err := scanAgentMemory(rows.Scan); err == nil {
			out = append(out, m)
		}
	}
	return out, nil
}

func (s *Store) GetMemoryByID(ctx context.Context, id string) (AgentMemory, error) {
	row := s.Pool.QueryRow(ctx, fmt.Sprintf(`SELECT %s FROM agent_memories WHERE id = $1`, memorySelectCols), id)
	return scanAgentMemory(row.Scan)
}

func (s *Store) UpsertMemory(ctx context.Context, in AgentMemory, actor string) (AgentMemory, bool, error) {
	in.Kind = normalizeKind(in.Kind)
	in.Scope = normalizeScope(in.Scope)
	in.Status = normalizeMemoryStatus(in.Status)
	in.Title = strings.TrimSpace(in.Title)
	in.Content = strings.TrimSpace(in.Content)
	in.Why = strings.TrimSpace(in.Why)
	in.DeptName = strings.TrimSpace(in.DeptName)
	in.TopicLabel = strings.TrimSpace(in.TopicLabel)
	if in.Content == "" {
		return AgentMemory{}, false, fmt.Errorf("记忆内容不能为空")
	}
	if in.Title == "" {
		r := []rune(in.Content)
		if len(r) > 28 {
			in.Title = string(r[:28]) + "…"
		} else {
			in.Title = in.Content
		}
	}
	if in.Source == "" {
		in.Source = "manual"
	}
	if in.EvidenceCount <= 0 {
		in.EvidenceCount = 1
	}
	if in.Tags == nil {
		in.Tags = []string{}
	}
	if in.SourceMeetingIDs == nil {
		in.SourceMeetingIDs = []int64{}
	}
	if in.Embedding == nil {
		in.Embedding = []float32{}
	}
	if in.CreatedBy == "" {
		in.CreatedBy = actor
	}

	isNew := strings.TrimSpace(in.ID) == ""
	if isNew {
		in.ID = fmt.Sprintf("mem-%d", time.Now().UnixNano())
	} else {
		var exists int
		if err := s.Pool.QueryRow(ctx, `SELECT 1 FROM agent_memories WHERE id = $1`, in.ID).Scan(&exists); err != nil {
			isNew = true
		}
	}

	if isNew {
		_, err := s.Pool.Exec(ctx, `
			INSERT INTO agent_memories (
				id, kind, scope, dept_name, topic_id, topic_label,
				title, content, why, tags, source, status, pinned,
				evidence_count, source_meeting_ids, source_qc_id,
				embedding, embedding_model, created_by, created_at, updated_at
			) VALUES (
				$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW(),NOW()
			)
		`, in.ID, in.Kind, in.Scope, in.DeptName, in.TopicID, in.TopicLabel,
			in.Title, in.Content, in.Why, in.Tags, in.Source, in.Status, in.Pinned,
			in.EvidenceCount, in.SourceMeetingIDs, in.SourceQCID,
			in.Embedding, in.EmbeddingModel, in.CreatedBy)
		if err != nil {
			return AgentMemory{}, false, err
		}
		_ = s.RecordMemoryEvent(ctx, "created", in.ID, firstMeetingID(in.SourceMeetingIDs), "", 0, in.Source+":"+in.Status)
	} else {
		_, err := s.Pool.Exec(ctx, `
			UPDATE agent_memories
			SET kind = $2, scope = $3, dept_name = $4, topic_id = $5, topic_label = $6,
			    title = $7, content = $8, why = $9, tags = $10, status = $11, pinned = $12,
			    evidence_count = $13, source_meeting_ids = $14,
			    updated_at = NOW()
			WHERE id = $1
		`, in.ID, in.Kind, in.Scope, in.DeptName, in.TopicID, in.TopicLabel,
			in.Title, in.Content, in.Why, in.Tags, in.Status, in.Pinned,
			in.EvidenceCount, in.SourceMeetingIDs)
		if err != nil {
			return AgentMemory{}, false, err
		}
		if len(in.Embedding) > 0 {
			_, _ = s.Pool.Exec(ctx, `UPDATE agent_memories SET embedding = $2, embedding_model = $3 WHERE id = $1`, in.ID, in.Embedding, in.EmbeddingModel)
		}
		_ = s.RecordMemoryEvent(ctx, "updated", in.ID, firstMeetingID(in.SourceMeetingIDs), "", 0, actor)
	}
	saved, err := s.GetMemoryByID(ctx, in.ID)
	return saved, isNew, err
}

func firstMeetingID(ids []int64) int64 {
	if len(ids) > 0 {
		return ids[0]
	}
	return 0
}

func (s *Store) UpdateMemoryEmbedding(ctx context.Context, id string, emb []float32, model string) error {
	_, err := s.Pool.Exec(ctx, `UPDATE agent_memories SET embedding = $2, embedding_model = $3 WHERE id = $1`, id, emb, model)
	return err
}

func (s *Store) PromoteMemory(ctx context.Context, id, actor, reason string) (AgentMemory, error) {
	_, err := s.Pool.Exec(ctx, `
		UPDATE agent_memories
		SET status = 'active', archived_at = NULL, archive_reason = '', updated_at = NOW()
		WHERE id = $1
	`, id)
	if err != nil {
		return AgentMemory{}, err
	}
	_ = s.RecordMemoryEvent(ctx, "promoted", id, 0, "", 0, actor+":"+reason)
	return s.GetMemoryByID(ctx, id)
}

func (s *Store) ArchiveMemory(ctx context.Context, id, actor, reason string) (AgentMemory, error) {
	_, err := s.Pool.Exec(ctx, `
		UPDATE agent_memories
		SET status = 'archived', archived_at = NOW(), archive_reason = $2, updated_at = NOW()
		WHERE id = $1
	`, id, reason)
	if err != nil {
		return AgentMemory{}, err
	}
	_ = s.RecordMemoryEvent(ctx, "archived", id, 0, "", 0, actor+":"+reason)
	return s.GetMemoryByID(ctx, id)
}

func (s *Store) RestoreMemory(ctx context.Context, id, actor string) (AgentMemory, error) {
	_, err := s.Pool.Exec(ctx, `
		UPDATE agent_memories
		SET status = 'active', archived_at = NULL, archive_reason = '', updated_at = NOW()
		WHERE id = $1
	`, id)
	if err != nil {
		return AgentMemory{}, err
	}
	_ = s.RecordMemoryEvent(ctx, "restored", id, 0, "", 0, actor)
	return s.GetMemoryByID(ctx, id)
}

func (s *Store) TogglePinMemory(ctx context.Context, id string, pinned bool, actor string) (AgentMemory, error) {
	_, err := s.Pool.Exec(ctx, `UPDATE agent_memories SET pinned = $2, updated_at = NOW() WHERE id = $1`, id, pinned)
	if err != nil {
		return AgentMemory{}, err
	}
	_ = s.RecordMemoryEvent(ctx, "updated", id, 0, "", 0, fmt.Sprintf("%s:pin=%v", actor, pinned))
	return s.GetMemoryByID(ctx, id)
}

func (s *Store) PromoteMemoryScopeGlobal(ctx context.Context, id, actor string) (AgentMemory, error) {
	_, err := s.Pool.Exec(ctx, `
		UPDATE agent_memories
		SET scope = 'global', updated_at = NOW()
		WHERE id = $1
	`, id)
	if err != nil {
		return AgentMemory{}, err
	}
	_ = s.RecordMemoryEvent(ctx, "updated", id, 0, "", 0, actor+":scope=global")
	return s.GetMemoryByID(ctx, id)
}

func (s *Store) DeleteMemory(ctx context.Context, id string) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM agent_memories WHERE id = $1`, id)
	return err
}

func (s *Store) RecordMemoryEvent(ctx context.Context, eventType, memoryID string, meetingID int64, agentKey string, score float64, detail string) error {
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO agent_memory_events (event_type, memory_id, meeting_id, agent_key, score, detail, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,NOW())
	`, eventType, memoryID, meetingID, agentKey, score, detail)
	return err
}

// FlushRecallEvents 异步批量落库召回计数与事件，消灭高频 global 记忆行锁争抢
func (s *Store) FlushRecallEvents(ctx context.Context, hits []RecallHitEvent) {
	if len(hits) == 0 {
		return
	}
	counts := map[string]int{}
	for _, h := range hits {
		if h.MemoryID == "" {
			continue
		}
		counts[h.MemoryID]++
		_, _ = s.Pool.Exec(ctx, `
			INSERT INTO agent_memory_events (event_type, memory_id, meeting_id, agent_key, score, detail, created_at)
			VALUES ('recalled', $1, $2, $3, $4, '', NOW())
		`, h.MemoryID, h.MeetingID, h.AgentKey, h.Score)
	}
	for id, inc := range counts {
		_, _ = s.Pool.Exec(ctx, `
			UPDATE agent_memories
			SET recall_count = recall_count + $2, last_recalled_at = NOW()
			WHERE id = $1
		`, id, inc)
	}
}

func (s *Store) CleanupOldMemoryEvents(ctx context.Context, retainDays int) int64 {
	if retainDays < 30 {
		retainDays = 180
	}
	tag, err := s.Pool.Exec(ctx, `
		DELETE FROM agent_memory_events
		WHERE created_at < NOW() - ($1::text || ' days')::interval
	`, fmt.Sprintf("%d", retainDays))
	if err != nil {
		return 0
	}
	return tag.RowsAffected()
}

// GetMemoryActivityStats 聚合 7 天 / 30 天四大核心指标（对齐 Magpie 记忆活动面板）
func (s *Store) GetMemoryActivityStats(ctx context.Context, days int) MemoryActivityStats {
	if days != 30 {
		days = 7
	}
	out := MemoryActivityStats{Days: days}
	interval := fmt.Sprintf("%d days", days)

	_ = s.Pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE status = 'active'),
			COUNT(*) FILTER (WHERE status = 'candidate'),
			COUNT(*) FILTER (WHERE status = 'archived'),
			COUNT(*) FILTER (WHERE pinned = TRUE AND status != 'archived'),
			COUNT(*) FILTER (WHERE status = 'active' AND array_length(embedding, 1) > 0)
		FROM agent_memories
	`).Scan(&out.ActiveTotal, &out.CandidateTotal, &out.ArchivedTotal, &out.PinnedTotal, &out.EmbeddedTotal)

	_ = s.Pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE event_type = 'created'),
			COUNT(*) FILTER (WHERE event_type = 'recalled'),
			COUNT(DISTINCT meeting_id) FILTER (WHERE event_type = 'recalled' AND meeting_id > 0),
			COUNT(*) FILTER (WHERE event_type IN ('updated','promoted','merged')),
			COUNT(*) FILTER (WHERE event_type IN ('archived','merged'))
		FROM agent_memory_events
		WHERE created_at >= NOW() - $1::interval
	`, interval).Scan(&out.CreatedCount, &out.RecallHits, &out.RecallQCCount, &out.UpdatedCount, &out.CleanedCount)

	_ = s.Pool.QueryRow(ctx, `
		SELECT COUNT(*) FROM qc_records
		WHERE created_at >= NOW() - $1::interval AND status = '已出分'
	`, interval).Scan(&out.TotalQCCount)

	_ = s.Pool.QueryRow(ctx, `
		SELECT
			COUNT(*),
			COUNT(*) FILTER (WHERE recall_allowed = TRUE),
			COALESCE(SUM(masked_chunk_count), 0)
		FROM meeting_archive_meta
	`).Scan(&out.ArchivedMeetingsTotal, &out.RecallableMeetingsTotal, &out.MaskedChunksTotal)

	out.CreatedPerDay = math.Round((float64(out.CreatedCount)/float64(days))*10) / 10
	if out.TotalQCCount > 0 {
		rate := float64(out.RecallQCCount) / float64(out.TotalQCCount) * 100
		if rate > 100 {
			rate = 100
		}
		out.RecallRate = math.Round(rate*10) / 10
	}
	baseActive := out.ActiveTotal
	if baseActive > 0 {
		out.UpdateRate = math.Round(math.Min(100, float64(out.UpdatedCount)/float64(baseActive)*100)*10) / 10
	}
	baseClean := out.ActiveTotal + out.CleanedCount
	if baseClean > 0 {
		out.CleanRate = math.Round(math.Min(100, float64(out.CleanedCount)/float64(baseClean)*100)*10) / 10
	}
	return out
}

func (s *Store) UpsertMeetingArchiveMeta(ctx context.Context, m MeetingArchiveMeta) error {
	if m.AttendeeOpenIDs == nil {
		m.AttendeeOpenIDs = []string{}
	}
	if m.AttendeeNames == nil {
		m.AttendeeNames = []string{}
	}
	if m.KeyDecisions == nil {
		m.KeyDecisions = []string{}
	}
	if m.SensitivityLevel == "" {
		m.SensitivityLevel = "normal"
	}
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO meeting_archive_meta (
			meeting_id, meeting_no, title, dept_name, topic_id, topic_label, meeting_date,
			attendee_open_ids, attendee_names, summary_text, key_decisions,
			sensitivity_level, sensitivity_reason, recall_allowed,
			chunk_count, masked_chunk_count, opensearch_synced, synced_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
			CASE WHEN $17 THEN NOW() ELSE NULL END, NOW()
		)
		ON CONFLICT (meeting_id) DO UPDATE SET
			meeting_no = EXCLUDED.meeting_no,
			title = EXCLUDED.title,
			dept_name = EXCLUDED.dept_name,
			topic_id = EXCLUDED.topic_id,
			topic_label = EXCLUDED.topic_label,
			meeting_date = EXCLUDED.meeting_date,
			attendee_open_ids = EXCLUDED.attendee_open_ids,
			attendee_names = EXCLUDED.attendee_names,
			summary_text = EXCLUDED.summary_text,
			key_decisions = EXCLUDED.key_decisions,
			sensitivity_level = EXCLUDED.sensitivity_level,
			sensitivity_reason = EXCLUDED.sensitivity_reason,
			recall_allowed = EXCLUDED.recall_allowed,
			chunk_count = EXCLUDED.chunk_count,
			masked_chunk_count = EXCLUDED.masked_chunk_count,
			opensearch_synced = EXCLUDED.opensearch_synced,
			synced_at = CASE WHEN EXCLUDED.opensearch_synced THEN NOW() ELSE meeting_archive_meta.synced_at END,
			updated_at = NOW()
	`, m.MeetingID, m.MeetingNo, m.Title, m.DeptName, m.TopicID, m.TopicLabel, m.MeetingDate,
		m.AttendeeOpenIDs, m.AttendeeNames, m.SummaryText, m.KeyDecisions,
		m.SensitivityLevel, m.SensitivityReason, m.RecallAllowed,
		m.ChunkCount, m.MaskedChunkCount, m.OpenSearchSynced)
	return err
}

func (s *Store) SetMeetingArchiveRecallAllowed(ctx context.Context, meetingID int64, allowed bool, reason string) error {
	level := "normal"
	if !allowed {
		level = "restricted"
	}
	_, err := s.Pool.Exec(ctx, `
		UPDATE meeting_archive_meta
		SET recall_allowed = $2,
		    sensitivity_level = CASE WHEN $2 THEN 'normal' ELSE $3 END,
		    sensitivity_reason = CASE WHEN $4 != '' THEN $4 ELSE sensitivity_reason END,
		    updated_at = NOW()
		WHERE meeting_id = $1
	`, meetingID, allowed, level, reason)
	return err
}

func (s *Store) ListMeetingArchiveMeta(ctx context.Context, q string, limit int) ([]MeetingArchiveMeta, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var args []any
	where := "1=1"
	if s := strings.TrimSpace(q); s != "" {
		where = "(title ILIKE $1 OR dept_name ILIKE $1 OR topic_label ILIKE $1 OR summary_text ILIKE $1 OR meeting_no ILIKE $1)"
		args = append(args, "%"+s+"%")
	}
	args = append(args, limit)
	rows, err := s.Pool.Query(ctx, fmt.Sprintf(`
		SELECT meeting_id, meeting_no, title, dept_name, topic_id, topic_label, meeting_date,
		       attendee_open_ids, attendee_names, summary_text, key_decisions,
		       sensitivity_level, sensitivity_reason, recall_allowed,
		       chunk_count, masked_chunk_count, opensearch_synced, synced_at, updated_at
		FROM meeting_archive_meta
		WHERE %s
		ORDER BY updated_at DESC
		LIMIT $%d
	`, where, len(args)), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MeetingArchiveMeta{}
	for rows.Next() {
		var m MeetingArchiveMeta
		var syncedAt *time.Time
		var updatedAt time.Time
		if err := rows.Scan(
			&m.MeetingID, &m.MeetingNo, &m.Title, &m.DeptName, &m.TopicID, &m.TopicLabel, &m.MeetingDate,
			&m.AttendeeOpenIDs, &m.AttendeeNames, &m.SummaryText, &m.KeyDecisions,
			&m.SensitivityLevel, &m.SensitivityReason, &m.RecallAllowed,
			&m.ChunkCount, &m.MaskedChunkCount, &m.OpenSearchSynced, &syncedAt, &updatedAt,
		); err == nil {
			if syncedAt != nil {
				m.SyncedAt = syncedAt.Format("2006-01-02 15:04:05")
			}
			m.UpdatedAt = updatedAt.Format("2006-01-02 15:04:05")
			out = append(out, m)
		}
	}
	return out, nil
}
