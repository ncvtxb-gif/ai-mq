package db

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

type ModelProvider struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Format     string   `json:"format"` // 统一支持 "openai" (OpenAI Chat Completions 协议)
	BaseURL    string   `json:"baseUrl"`
	APIKey     string   `json:"apiKey,omitempty"`
	APIKeyMask string   `json:"apiKeyMask,omitempty"`
	HasAPIKey  bool     `json:"hasApiKey"`
	Models     []string `json:"models"`
	Enabled    bool     `json:"enabled"`
	IsDefault  bool     `json:"isDefault"`
	UpdatedAt  string   `json:"updatedAt"`
	UpdatedBy  string   `json:"updatedBy"`
}

type AgentBinding struct {
	AgentKey       string  `json:"agentKey"`       // primary | judge1 | judge2 | judge3
	DisplayName    string  `json:"displayName"`    // 主检 Agent | 裁判 Agent 1..3
	RoleTag        string  `json:"roleTag"`        // 全面综合质检席 | 执行严审席 | 效率事实席 | 客观平衡席
	ProviderID     string  `json:"providerId"`     // 绑定的供应商 ID（"default_cluster" 表示走集群默认环境变量）
	Model          string  `json:"model"`          // 模型名（可自由手改）
	Temperature    float64 `json:"temperature"`    // 采样温度 0.0 - 1.5
	PersonaPrompt  string  `json:"personaPrompt"`  // 角色专属审查提示词
	Enabled        bool    `json:"enabled"`        // 是否启用
	EnableTraining bool    `json:"enableTraining"` // 是否启用企业标杆与错题本训练校准
}

type AgentBindingsConfig struct {
	UpdatedAt string                  `json:"updatedAt"`
	UpdatedBy string                  `json:"updatedBy"`
	Agents    map[string]AgentBinding `json:"agents"`
}

type AgentTrainingSample struct {
	ID                string         `json:"id"`
	SampleType        string         `json:"sampleType"` // benchmark | correction
	Title             string         `json:"title"`
	MeetingType       string         `json:"meetingType"`
	TranscriptExcerpt string         `json:"transcriptExcerpt"`
	ExpectedScores    map[string]int `json:"expectedScores"`
	ExpectedTotal     *int           `json:"expectedTotal"`
	ExpectedGrade     string         `json:"expectedGrade"`
	Lesson            string         `json:"lesson"`
	TargetAgents      []string       `json:"targetAgents"` // ["all"] 或 ["primary","judge1",...]
	SourceQCID        int64          `json:"sourceQcId,omitempty"`
	Enabled           bool           `json:"enabled"`
	CreatedBy         string         `json:"createdBy"`
	CreatedAt         string         `json:"createdAt"`
}

func MaskSecret(secret string) string {
	s := strings.TrimSpace(secret)
	if s == "" {
		return ""
	}
	r := []rune(s)
	if len(r) <= 8 {
		return "****"
	}
	return string(r[:4]) + "****" + string(r[len(r)-4:])
}

func DefaultModelProviders() []ModelProvider {
	return []ModelProvider{
		{
			ID:        "default_cluster",
			Name:      "集群内置 OpenAI 兼容通道（默认）",
			Format:    "openai",
			BaseURL:   "",
			APIKey:    "",
			Models:    []string{"qwen4-max", "deepseek-v4.1-flash-1017", "kimi-k3.1-pro", "deepseek-v3.2"},
			Enabled:   true,
			IsDefault: true,
			UpdatedAt: "2026-12-01 22:00:00",
			UpdatedBy: "system",
		},
	}
}

func DefaultAgentBindings() AgentBindingsConfig {
	return AgentBindingsConfig{
		UpdatedAt: "2026-12-01 22:00:00",
		UpdatedBy: "system",
		Agents: map[string]AgentBinding{
			"primary": {
				AgentKey:       "primary",
				DisplayName:    "主检 Agent",
				RoleTag:        "全面综合质检席",
				ProviderID:     "default_cluster",
				Model:          "qwen4-max",
				Temperature:    0.15,
				PersonaPrompt:  "作为主检 Agent，请以客观、全面、严谨的企业会议治理视角完成六维评估，优先依据真实逐字稿与客观事实逐字摘录 quote，准确区分会议类型并给出可落地改进建议。",
				Enabled:        true,
				EnableTraining: true,
			},
			"judge1": {
				AgentKey:       "judge1",
				DisplayName:    "裁判 Agent 1",
				RoleTag:        "执行严审席",
				ProviderID:     "default_cluster",
				Model:          "deepseek-v4.1-flash-1017",
				Temperature:    0.25,
				PersonaPrompt:  "作为独立交叉校验裁判（执行严审席），请重点严审「决议结论」是否真正拍板定论、「行动项责任」是否具备清晰事项+责任人/岗位+截止时间三要素，对流于形式或含糊其辞的表态严格打分。",
				Enabled:        true,
				EnableTraining: true,
			},
			"judge2": {
				AgentKey:       "judge2",
				DisplayName:    "裁判 Agent 2",
				RoleTag:        "效率事实席",
				ProviderID:     "default_cluster",
				Model:          "deepseek-v4.1-flash-1017",
				Temperature:    0.35,
				PersonaPrompt:  "作为独立交叉校验裁判（效率事实席），请重点核查「目标与议程」是否紧扣主题、「讨论质量」是否有充分数据与业务事实支撑、「效率纪律」是否紧凑无无效发散拖堂。",
				Enabled:        true,
				EnableTraining: true,
			},
			"judge3": {
				AgentKey:       "judge3",
				DisplayName:    "裁判 Agent 3",
				RoleTag:        "客观平衡席",
				ProviderID:     "default_cluster",
				Model:          "deepseek-v4.1-flash-1017",
				Temperature:    0.45,
				PersonaPrompt:  "作为独立交叉校验裁判（客观平衡席），请从全局客观公允视角出发，重点核查「参会角色」关键干系人是否到位发言、各维度打分是否与原文客观事实相符，避免过度严苛或过度宽松。",
				Enabled:        true,
				EnableTraining: true,
			},
		},
	}
}

func DefaultTrainingSamples() []AgentTrainingSample {
	tot1 := 27
	tot2 := 23
	return []AgentTrainingSample{
		{
			ID:                "ts-seed-1",
			SampleType:        "benchmark",
			Title:             "跨境支付网关容灾方案评审会（标杆优秀会）",
			MeetingType:       "评审会",
			TranscriptExcerpt: "对比华东/华南异地多活（RTO<30s、年增12万）与主备冷切（恢复5min、影响2000单）两套量化方案，财务确认预算前提，研发总监正式拍板方案一，并明确3条带责任人与截止时间的行动项。",
			ExpectedScores:    map[string]int{"goal": 5, "discussion": 4, "decision": 5, "action": 5, "efficiency": 4, "role": 4},
			ExpectedTotal:     &tot1,
			ExpectedGrade:     "优秀",
			Lesson:            "具备明确议题、多方案量化对比、当场拍板决议以及完整三要素（事项+责任人+截止时间）行动项的评审会应评「优秀」（25–28分），不可因细节讨论未覆盖全部平台而过度扣分。",
			TargetAgents:      []string{"all"},
			Enabled:           true,
			CreatedBy:         "system",
			CreatedAt:         "2026-12-01 22:00:00",
		},
		{
			ID:                "ts-seed-2",
			SampleType:        "correction",
			Title:             "产研协同会（人工复核错题校准：白板/口头指派行动项）",
			MeetingType:       "专题会",
			TranscriptExcerpt: "会议中主持人已明确指定具体岗位或模块负责人跟进事项并约定下次周会验收，但纪要摘要仅简写为“相关负责人会后推进并在本周同步”。",
			ExpectedScores:    map[string]int{"action": 4, "decision": 4},
			ExpectedTotal:     &tot2,
			ExpectedGrade:     "良好",
			Lesson:            "当逐字稿或纪要已交代清晰责任岗位与推进节点（如“下周例会验收”“研发负责人周五同步”）时，行动项应客观评 3–4 分，切忌机械要求出现完整姓名而误判 1 分触发硬伤降级。",
			TargetAgents:      []string{"all"},
			Enabled:           true,
			CreatedBy:         "system",
			CreatedAt:         "2026-12-01 22:00:00",
		},
	}
}

// GetModelProvidersRaw 返回含完整 API Key 的供应商列表（仅限后端内部调用，严禁直接返回给前端）
func (s *Store) GetModelProvidersRaw(ctx context.Context) []ModelProvider {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'ai_providers'`).Scan(&raw)
	if err != nil {
		return DefaultModelProviders()
	}
	list := []ModelProvider{}
	if json.Unmarshal(raw, &list) != nil || len(list) == 0 {
		return DefaultModelProviders()
	}
	// 确保内置默认通道始终存在
	hasDef := false
	for _, p := range list {
		if p.ID == "default_cluster" {
			hasDef = true
			break
		}
	}
	if !hasDef {
		list = append(DefaultModelProviders(), list...)
	}
	return list
}

func SanitizeModelProviders(list []ModelProvider) []ModelProvider {
	out := make([]ModelProvider, 0, len(list))
	for _, p := range list {
		cp := p
		cp.HasAPIKey = strings.TrimSpace(p.APIKey) != ""
		cp.APIKeyMask = MaskSecret(p.APIKey)
		cp.APIKey = ""
		if cp.Models == nil {
			cp.Models = []string{}
		}
		if cp.Format == "" {
			cp.Format = "openai"
		}
		out = append(out, cp)
	}
	return out
}

func (s *Store) SaveModelProviders(ctx context.Context, list []ModelProvider, actor string) error {
	b, _ := json.Marshal(list)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('ai_providers', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return err
}

func (s *Store) UpsertModelProvider(ctx context.Context, in ModelProvider, actor string) (ModelProvider, error) {
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	nowStr := time.Now().In(sh).Format("2006-01-02 15:04:05")
	list := s.GetModelProvidersRaw(ctx)
	if strings.TrimSpace(in.ID) == "" {
		in.ID = fmt.Sprintf("prov_%d", time.Now().UnixNano()%100000000)
	}
	if strings.TrimSpace(in.Format) == "" {
		in.Format = "openai"
	}
	in.BaseURL = strings.TrimRight(strings.TrimSpace(in.BaseURL), "/")
	cleanedModels := make([]string, 0, len(in.Models))
	seen := map[string]bool{}
	for _, m := range in.Models {
		tm := strings.TrimSpace(m)
		if tm != "" && !seen[tm] {
			seen[tm] = true
			cleanedModels = append(cleanedModels, tm)
		}
	}
	in.Models = cleanedModels
	in.UpdatedAt = nowStr
	in.UpdatedBy = actor

	found := false
	for i := range list {
		if list[i].ID == in.ID {
			// 若前端未重填 API Key（留空或传脱敏串），保留原 Key
			if strings.TrimSpace(in.APIKey) == "" || strings.Contains(in.APIKey, "****") {
				in.APIKey = list[i].APIKey
			}
			if list[i].IsDefault {
				in.IsDefault = true
			}
			list[i] = in
			found = true
			break
		}
	}
	if !found {
		list = append(list, in)
	}
	if err := s.SaveModelProviders(ctx, list, actor); err != nil {
		return ModelProvider{}, err
	}
	return SanitizeModelProviders([]ModelProvider{in})[0], nil
}

func (s *Store) DeleteModelProvider(ctx context.Context, id, actor string) error {
	if id == "default_cluster" {
		return fmt.Errorf("集群内置默认通道不可删除")
	}
	list := s.GetModelProvidersRaw(ctx)
	next := make([]ModelProvider, 0, len(list))
	for _, p := range list {
		if p.ID != id {
			next = append(next, p)
		}
	}
	return s.SaveModelProviders(ctx, next, actor)
}

func (s *Store) GetAgentBindings(ctx context.Context) AgentBindingsConfig {
	def := DefaultAgentBindings()
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'ai_agent_bindings'`).Scan(&raw)
	if err != nil {
		return def
	}
	var cfg AgentBindingsConfig
	if json.Unmarshal(raw, &cfg) != nil || len(cfg.Agents) == 0 {
		return def
	}
	for k, dv := range def.Agents {
		cur, ok := cfg.Agents[k]
		if !ok {
			cfg.Agents[k] = dv
			continue
		}
		if strings.TrimSpace(cur.AgentKey) == "" {
			cur.AgentKey = k
		}
		if strings.TrimSpace(cur.DisplayName) == "" {
			cur.DisplayName = dv.DisplayName
		}
		if strings.TrimSpace(cur.RoleTag) == "" {
			cur.RoleTag = dv.RoleTag
		}
		if strings.TrimSpace(cur.ProviderID) == "" {
			cur.ProviderID = dv.ProviderID
		}
		if strings.TrimSpace(cur.Model) == "" {
			cur.Model = dv.Model
		}
		cfg.Agents[k] = cur
	}
	return cfg
}

func (s *Store) SaveAgentBindings(ctx context.Context, cfg AgentBindingsConfig, actor string) (AgentBindingsConfig, error) {
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	nowStr := time.Now().In(sh).Format("2006-01-02 15:04:05")
	def := DefaultAgentBindings()
	if cfg.Agents == nil {
		cfg.Agents = map[string]AgentBinding{}
	}
	for k, dv := range def.Agents {
		cur, ok := cfg.Agents[k]
		if !ok {
			cur = dv
		}
		cur.AgentKey = k
		if strings.TrimSpace(cur.DisplayName) == "" {
			cur.DisplayName = dv.DisplayName
		}
		if strings.TrimSpace(cur.RoleTag) == "" {
			cur.RoleTag = dv.RoleTag
		}
		if strings.TrimSpace(cur.ProviderID) == "" {
			cur.ProviderID = "default_cluster"
		}
		if cur.Temperature < 0 {
			cur.Temperature = 0
		}
		if cur.Temperature > 1.5 {
			cur.Temperature = 1.5
		}
		cfg.Agents[k] = cur
	}
	cfg.UpdatedAt = nowStr
	cfg.UpdatedBy = actor
	b, _ := json.Marshal(cfg)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('ai_agent_bindings', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return cfg, err
}

func (s *Store) GetTrainingSamples(ctx context.Context) []AgentTrainingSample {
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT rule_value FROM qc_rules_config WHERE rule_key = 'ai_training_samples'`).Scan(&raw)
	if err != nil {
		return DefaultTrainingSamples()
	}
	list := []AgentTrainingSample{}
	if json.Unmarshal(raw, &list) != nil {
		return DefaultTrainingSamples()
	}
	return list
}

func (s *Store) SaveTrainingSamples(ctx context.Context, list []AgentTrainingSample, actor string) error {
	if list == nil {
		list = []AgentTrainingSample{}
	}
	b, _ := json.Marshal(list)
	_, err := s.Pool.Exec(ctx, `
		INSERT INTO qc_rules_config (rule_key, rule_value, updated_by, updated_at)
		VALUES ('ai_training_samples', $1::jsonb, $2, NOW())
		ON CONFLICT (rule_key) DO UPDATE SET rule_value = EXCLUDED.rule_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
	`, string(b), actor)
	return err
}

func (s *Store) UpsertTrainingSample(ctx context.Context, in AgentTrainingSample, actor string) (AgentTrainingSample, error) {
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	nowStr := time.Now().In(sh).Format("2006-01-02 15:04:05")
	list := s.GetTrainingSamples(ctx)
	if strings.TrimSpace(in.ID) == "" {
		in.ID = fmt.Sprintf("ts_%d", time.Now().UnixNano()%100000000)
	}
	if in.SampleType != "correction" {
		in.SampleType = "benchmark"
	}
	if len(in.TargetAgents) == 0 {
		in.TargetAgents = []string{"all"}
	}
	if in.ExpectedScores == nil {
		in.ExpectedScores = map[string]int{}
	}
	if strings.TrimSpace(in.CreatedBy) == "" {
		in.CreatedBy = actor
	}
	if strings.TrimSpace(in.CreatedAt) == "" {
		in.CreatedAt = nowStr
	}

	found := false
	for i := range list {
		if list[i].ID == in.ID {
			list[i] = in
			found = true
			break
		}
	}
	if !found {
		list = append([]AgentTrainingSample{in}, list...)
	}
	if err := s.SaveTrainingSamples(ctx, list, actor); err != nil {
		return AgentTrainingSample{}, err
	}
	return in, nil
}

func (s *Store) DeleteTrainingSample(ctx context.Context, id, actor string) error {
	list := s.GetTrainingSamples(ctx)
	next := make([]AgentTrainingSample, 0, len(list))
	for _, item := range list {
		if item.ID != id {
			next = append(next, item)
		}
	}
	return s.SaveTrainingSamples(ctx, next, actor)
}

// SelectTrainingSamplesForAgent 为指定 Agent 检索最相关的前 N 条企业标杆与错题本训练样本
func (s *Store) SelectTrainingSamplesForAgent(ctx context.Context, agentKey, title, transcript string, limit int) []map[string]any {
	if limit <= 0 {
		limit = 3
	}
	samples := s.GetTrainingSamples(ctx)
	if len(samples) == 0 {
		return nil
	}
	queryText := strings.ToLower(title + " " + transcript)

	type scored struct {
		item  AgentTrainingSample
		score int
	}
	candidates := make([]scored, 0, len(samples))
	for _, sm := range samples {
		if !sm.Enabled {
			continue
		}
		matchAgent := len(sm.TargetAgents) == 0
		for _, ta := range sm.TargetAgents {
			if ta == "all" || ta == agentKey {
				matchAgent = true
				break
			}
		}
		if !matchAgent {
			continue
		}
		sc := 10
		if sm.SampleType == "correction" {
			sc += 8 // 人工改判错题优先注入
		}
		if sm.MeetingType != "" && strings.Contains(queryText, strings.ToLower(sm.MeetingType)) {
			sc += 10
		}
		// 简单业务词重叠加权
		for _, kw := range []string{"评审", "容灾", "支付", "周会", "例会", "宣贯", "全员", "产研", "供应链", "海外", "预算", "排期", "复盘", "经营"} {
			if strings.Contains(sm.Title+sm.TranscriptExcerpt+sm.Lesson, kw) && strings.Contains(queryText, kw) {
				sc += 4
			}
		}
		candidates = append(candidates, scored{item: sm, score: sc})
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].score > candidates[j].score })
	if len(candidates) > limit {
		candidates = candidates[:limit]
	}
	out := make([]map[string]any, 0, len(candidates))
	for _, c := range candidates {
		sm := c.item
		m := map[string]any{
			"id":                 sm.ID,
			"sample_type":        sm.SampleType,
			"title":              sm.Title,
			"meeting_type":       sm.MeetingType,
			"transcript_excerpt": sm.TranscriptExcerpt,
			"expected_scores":    sm.ExpectedScores,
			"expected_grade":     sm.ExpectedGrade,
			"lesson":             sm.Lesson,
		}
		if sm.ExpectedTotal != nil {
			m["expected_total"] = *sm.ExpectedTotal
		}
		out = append(out, m)
	}
	return out
}
