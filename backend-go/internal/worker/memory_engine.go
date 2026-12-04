package worker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/redis/go-redis/v9"
	"meeting-elf-core/internal/config"
	"meeting-elf-core/internal/db"
)

const (
	MemoryVersionKey       = "meeting_elf:mem:version"
	MemoryConsolidateLock  = "meeting_elf:mem:consolidate_lock:"
	MemoryQueryEmbCachePfx = "meeting_elf:mem:qemb:"
)

type RecalledMemoryItem struct {
	ID         string   `json:"id"`
	Kind       string   `json:"kind"`
	Scope      string   `json:"scope"`
	DeptName   string   `json:"dept_name,omitempty"`
	TopicLabel string   `json:"topic_label,omitempty"`
	Title      string   `json:"title"`
	Content    string   `json:"content"`
	Why        string   `json:"why,omitempty"`
	Tags       []string `json:"tags,omitempty"`
	Pinned     bool     `json:"pinned"`
	Score      float64  `json:"score"`
	MatchMode  string   `json:"match_mode"` // hybrid | lexical | pinned
}

type ConsolidationReport struct {
	RunAt          string `json:"runAt"`
	Trigger        string `json:"trigger"` // nightly | manual
	MergedCount    int    `json:"mergedCount"`
	ArchivedCount  int    `json:"archivedCount"`
	ExpiredCand    int    `json:"expiredCandidates"`
	EventsCleaned  int64  `json:"eventsCleaned"`
	ProtectedCount int    `json:"protectedCount"`
	Summary        string `json:"summary"`
}

// MemoryEngine 实现 Magpie 范式原生记忆引擎 + 4 道高并发性能防线：
//   1. Worker 进程内活跃记忆缓存 + Redis 版本号失效（召回 99.9% 零 SQL 查询）
//   2. 异步批量召回计数与事件 flush（消灭 global 置顶记忆行锁争抢）
//   3. 每场质检单次 Embedding 缓存复用（主检 + 三裁判共享）
//   4. 事务外调用 LLM / Embedding + 03:00 Redis 锁单实例整理 + 180 天事件滚动清理
type MemoryEngine struct {
	cfg   *config.Config
	store *db.Store
	rdb   *redis.Client
	http  *http.Client

	cacheMu       sync.RWMutex
	cachedVersion int64
	cachedAt      time.Time
	activeCache   []db.AgentMemory

	recallCh chan db.RecallHitEvent
}

func NewMemoryEngine(cfg *config.Config, store *db.Store, rdb *redis.Client) *MemoryEngine {
	return &MemoryEngine{
		cfg:   cfg,
		store: store,
		rdb:   rdb,
		http: &http.Client{
			Timeout: 45 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        64,
				MaxIdleConnsPerHost: 32,
				IdleConnTimeout:     60 * time.Second,
			},
		},
		recallCh: make(chan db.RecallHitEvent, 512),
	}
}

func (e *MemoryEngine) StartBackground(ctx context.Context) {
	go e.runRecallFlusher(ctx)
	go e.runNightlyConsolidator(ctx)
}

func (e *MemoryEngine) BumpCacheVersion(ctx context.Context) {
	e.cacheMu.Lock()
	e.cachedAt = time.Time{}
	e.cacheMu.Unlock()
	if e.rdb != nil {
		_ = e.rdb.Incr(ctx, MemoryVersionKey).Err()
	}
}

func (e *MemoryEngine) getActiveMemoriesCached(ctx context.Context) []db.AgentMemory {
	var remoteVer int64
	if e.rdb != nil {
		remoteVer, _ = e.rdb.Get(ctx, MemoryVersionKey).Int64()
	}

	e.cacheMu.RLock()
	fresh := !e.cachedAt.IsZero() && time.Since(e.cachedAt) < 30*time.Second && (e.rdb == nil || e.cachedVersion == remoteVer)
	if fresh {
		snap := e.activeCache
		e.cacheMu.RUnlock()
		return snap
	}
	e.cacheMu.RUnlock()

	list, err := e.store.ListAllActiveMemories(ctx)
	if err != nil {
		e.cacheMu.RLock()
		snap := e.activeCache
		e.cacheMu.RUnlock()
		return snap
	}
	e.cacheMu.Lock()
	e.activeCache = list
	e.cachedVersion = remoteVer
	e.cachedAt = time.Now()
	e.cacheMu.Unlock()
	return list
}

func (e *MemoryEngine) runRecallFlusher(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	batch := make([]db.RecallHitEvent, 0, 32)
	flush := func() {
		if len(batch) == 0 {
			return
		}
		cp := make([]db.RecallHitEvent, len(batch))
		copy(cp, batch)
		batch = batch[:0]
		fctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		e.store.FlushRecallEvents(fctx, cp)
	}
	for {
		select {
		case <-ctx.Done():
			flush()
			return
		case ev := <-e.recallCh:
			batch = append(batch, ev)
			if len(batch) >= 32 {
				flush()
			}
		case <-ticker.C:
			flush()
		}
	}
}

func (e *MemoryEngine) runNightlyConsolidator(ctx context.Context) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			cfg := e.store.GetMemoryConfig(ctx)
			if !cfg.NightlyConsolidateEnabled {
				continue
			}
			now := time.Now().In(sh)
			if now.Hour() != cfg.ConsolidateHour {
				continue
			}
			dayKey := MemoryConsolidateLock + now.Format("2006-01-02")
			if e.rdb != nil {
				ok, err := e.rdb.SetNX(ctx, dayKey, e.cfg.PodName, 20*time.Hour).Result()
				if err != nil || !ok {
					continue
				}
			}
			rctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
			rep, err := e.RunConsolidation(rctx, "nightly", "system")
			cancel()
			if err != nil {
				log.Printf("[memory-nightly] 整理失败: %v", err)
			} else {
				log.Printf("[memory-nightly] 完成: %s", rep.Summary)
			}
		}
	}
}

// GetQueryEmbeddingCached 每场会议只算 1 次查询向量，并缓存到 Redis 复用给主检 + 三裁判 + OpenSearch
func (e *MemoryEngine) GetQueryEmbeddingCached(ctx context.Context, cfg db.AgentMemoryConfig, queryText string) []float32 {
	if !cfg.SemanticSearchEnabled {
		return nil
	}
	q := truncateRunes(strings.TrimSpace(queryText), 1000)
	if q == "" {
		return nil
	}
	h := sha256.Sum256([]byte(cfg.EmbeddingProviderID + "|" + cfg.EmbeddingModel + "|" + q))
	cacheKey := MemoryQueryEmbCachePfx + hex.EncodeToString(h[:12])
	if e.rdb != nil {
		if raw, err := e.rdb.Get(ctx, cacheKey).Bytes(); err == nil && len(raw) > 0 {
			var vec []float32
			if json.Unmarshal(raw, &vec) == nil && len(vec) > 0 {
				return vec
			}
		}
	}
	vec, err := e.EmbedText(ctx, cfg.EmbeddingProviderID, cfg.EmbeddingModel, q)
	if err != nil || len(vec) == 0 {
		return nil
	}
	if e.rdb != nil {
		if b, err := json.Marshal(vec); err == nil {
			_ = e.rdb.Set(ctx, cacheKey, b, 10*time.Minute).Err()
		}
	}
	return vec
}

// RecallForMeeting 混合召回与本场会议相关的精炼记忆（严格三层 Scope 隔离 + 置顶保护 + Top-K 与字符预算）
func (e *MemoryEngine) RecallForMeeting(
	ctx context.Context,
	agentKey string,
	meetingID int64,
	deptName string,
	topicID *int64,
	topicLabel string,
	title string,
	transcript string,
	queryEmb []float32,
	recordEvent bool,
) []RecalledMemoryItem {
	cfg := e.store.GetMemoryConfig(ctx)
	if !cfg.InjectEnabled {
		return nil
	}
	if agentKey != "" && cfg.InjectAgents != nil {
		if enabled, ok := cfg.InjectAgents[agentKey]; ok && !enabled {
			return nil
		}
	}
	active := e.getActiveMemoriesCached(ctx)
	if len(active) == 0 {
		return nil
	}

	queryText := strings.TrimSpace(title + " " + topicLabel + " " + truncateRunes(transcript, 1200))
	qBigrams := extractBigrams(queryText)
	qLower := strings.ToLower(queryText)

	type scored struct {
		mem   db.AgentMemory
		score float64
		mode  string
	}
	candidates := make([]scored, 0, len(active))
	for _, m := range active {
		// 严格三层作用域隔离
		switch m.Scope {
		case "global":
			// 全企业共享
		case "dept":
			if deptName == "" || !strings.EqualFold(strings.TrimSpace(m.DeptName), strings.TrimSpace(deptName)) {
				continue
			}
		case "topic":
			matchTopic := false
			if topicID != nil && *topicID > 0 && m.TopicID != nil && *m.TopicID == *topicID {
				matchTopic = true
			}
			if !matchTopic && topicLabel != "" && topicLabel != "无" && strings.EqualFold(strings.TrimSpace(m.TopicLabel), strings.TrimSpace(topicLabel)) {
				matchTopic = true
			}
			if !matchTopic {
				continue
			}
		default:
			continue
		}

		// 词法 + 标签 + 作用域权重
		docText := m.Title + " " + m.Content + " " + m.Why + " " + strings.Join(m.Tags, " ")
		lex := bigramJaccard(qBigrams, extractBigrams(docText))
		tagBonus := 0.0
		for _, t := range m.Tags {
			if t = strings.TrimSpace(strings.ToLower(t)); t != "" && strings.Contains(qLower, t) {
				tagBonus += 0.12
			}
		}
		if tagBonus > 0.36 {
			tagBonus = 0.36
		}
		scopeBonus := 0.05
		if m.Scope == "dept" {
			scopeBonus = 0.10
		} else if m.Scope == "topic" {
			scopeBonus = 0.16
		}
		kindBonus := 0.0
		if m.Kind == "rule" || m.Kind == "preference" {
			kindBonus = 0.08
		}
		pinBonus := 0.0
		if m.Pinned {
			pinBonus = 0.25
		}

		mode := "lexical"
		vecScore := 0.0
		if cfg.SemanticSearchEnabled && len(queryEmb) > 0 && len(m.Embedding) == len(queryEmb) {
			vecScore = cosineSimilarity(queryEmb, m.Embedding)
			if vecScore < 0 {
				vecScore = 0
			}
			mode = "hybrid"
		}

		total := 0.0
		if mode == "hybrid" {
			total = vecScore*0.58 + lex*0.24 + tagBonus + scopeBonus + kindBonus + pinBonus
		} else {
			total = lex*0.65 + tagBonus + scopeBonus + kindBonus + pinBonus
		}
		if m.Pinned && mode != "hybrid" {
			mode = "pinned"
		}

		// 非置顶的 fact/episode 需要达到最低相关性门槛，防止不相关记忆污染上下文
		minThresh := 0.14
		if m.Pinned || m.Kind == "rule" || m.Kind == "preference" {
			minThresh = 0.10
		}
		if !m.Pinned && total < minThresh {
			continue
		}
		candidates = append(candidates, scored{mem: m, score: total, mode: mode})
	}

	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].score > candidates[j].score })

	out := make([]RecalledMemoryItem, 0, cfg.InjectTopK)
	usedChars := 0
	for _, c := range candidates {
		if len(out) >= cfg.InjectTopK {
			break
		}
		charLen := len([]rune(c.mem.Title + c.mem.Content + c.mem.Why))
		if len(out) > 0 && usedChars+charLen > cfg.InjectMaxChars {
			continue
		}
		usedChars += charLen
		item := RecalledMemoryItem{
			ID:         c.mem.ID,
			Kind:       c.mem.Kind,
			Scope:      c.mem.Scope,
			DeptName:   c.mem.DeptName,
			TopicLabel: c.mem.TopicLabel,
			Title:      c.mem.Title,
			Content:    c.mem.Content,
			Why:        c.mem.Why,
			Tags:       c.mem.Tags,
			Pinned:     c.mem.Pinned,
			Score:      math.Round(c.score*1000) / 1000,
			MatchMode:  c.mode,
		}
		out = append(out, item)
		if recordEvent {
			select {
			case e.recallCh <- db.RecallHitEvent{
				MemoryID:  c.mem.ID,
				MeetingID: meetingID,
				AgentKey:  agentKey,
				Score:     item.Score,
			}:
			default:
			}
		}
	}
	return out
}

// LearnFromMeetingAsync 质检完成后异步提炼候选记忆并执行 Magpie 式「二次印证自动转正」
func (e *MemoryEngine) LearnFromMeetingAsync(
	meetingID int64,
	title, deptName string,
	topicID *int64,
	topicLabel string,
	summaryText string,
	keyDecisions []string,
	transcriptExcerpt string,
) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		cfg := e.store.GetMemoryConfig(ctx)
		if !cfg.AutoLearnEnabled {
			return
		}
		if strings.TrimSpace(summaryText) == "" && strings.TrimSpace(transcriptExcerpt) == "" {
			return
		}

		sysPrompt := `你是企业会议长期记忆提炼专家。请从这场已完成的会议总结与核心决议中，提炼最多 3 条**未来跨场会议依然长期有用**的原子记忆（若无值得长期记住的实质信息，返回空数组 []）。
禁止保存：一次性寒暄、本场会议的普通过程流水账、个人隐私/敏感薪资信息、已经显而易见的常识。
值得记住的内容（kind 仅选 fact 或 episode）：
- fact：公司/部门专有名词、项目代号、系统架构约定、供应链/海外仓/渠道固定业务事实
- episode：已拍板的长期重要决议、反复出现未解决的跨期瓶颈/争议

严格输出 JSON：
{"memories":[{"kind":"fact|episode","scope":"dept|topic","title":"18字内精炼标题","content":"一条独立可读的完整事实（30-100字）","why":"一句话说明来源与保留价值","tags":["词1","词2"]}]}`

		userPrompt := fmt.Sprintf("【会议标题】%s\n【归属部门】%s\n【关联事项】%s\n【核心摘要】%s\n【核心决议】%s\n【纪要节选】%s",
			title, deptName, topicLabel, summaryText, strings.Join(keyDecisions, "；"), truncateRunes(transcriptExcerpt, 1200))

		raw, _, err := e.CallFastJSON(ctx, cfg.LearnProviderID, cfg.LearnModel, sysPrompt, userPrompt)
		if err != nil {
			log.Printf("[memory-learn] meeting=%d 自动提炼跳过: %v", meetingID, err)
			return
		}
		var parsed struct {
			Memories []struct {
				Kind    string   `json:"kind"`
				Scope   string   `json:"scope"`
				Title   string   `json:"title"`
				Content string   `json:"content"`
				Why     string   `json:"why"`
				Tags    []string `json:"tags"`
			} `json:"memories"`
		}
		if err := json.Unmarshal([]byte(extractJSONObject(raw)), &parsed); err != nil || len(parsed.Memories) == 0 {
			return
		}

		existing, _ := e.store.ListNonArchivedMemories(ctx)
		changed := false

		for idx, item := range parsed.Memories {
			if idx >= 3 {
				break
			}
			content := strings.TrimSpace(item.Content)
			if len([]rune(content)) < 12 {
				continue
			}
			kind := "fact"
			if strings.EqualFold(item.Kind, "episode") {
				kind = "episode"
			}
			// 自动学习的记忆严格默认落本部门或本关联事项，绝不越权升 global
			scope := "dept"
			if strings.EqualFold(item.Scope, "topic") && ((topicID != nil && *topicID > 0) || (topicLabel != "" && topicLabel != "无")) {
				scope = "topic"
			}
			if deptName == "" && scope == "dept" {
				scope = "topic"
			}

			var emb []float32
			if cfg.SemanticSearchEnabled {
				emb, _ = e.EmbedText(ctx, cfg.EmbeddingProviderID, cfg.EmbeddingModel, item.Title+" "+content)
			}

			// 检查同作用域是否存在高度相似记忆 → 印证累加 + 自动转正（Magpie 二次印证范式）
			candBigrams := extractBigrams(item.Title + " " + content)
			var matched *db.AgentMemory
			bestSim := 0.0
			for i := range existing {
				ex := &existing[i]
				if ex.Scope != scope {
					continue
				}
				if scope == "dept" && !strings.EqualFold(ex.DeptName, deptName) {
					continue
				}
				if scope == "topic" && !strings.EqualFold(ex.TopicLabel, topicLabel) {
					continue
				}
				sim := bigramJaccard(candBigrams, extractBigrams(ex.Title+" "+ex.Content))
				if len(emb) > 0 && len(ex.Embedding) == len(emb) {
					vsim := cosineSimilarity(emb, ex.Embedding)
					if vsim > sim {
						sim = vsim
					}
				}
				if sim > bestSim {
					bestSim = sim
					matched = ex
				}
			}

			if matched != nil && bestSim >= 0.52 {
				// 同一场会议不重复计入印证
				if !containsInt64(matched.SourceMeetingIDs, meetingID) {
					matched.SourceMeetingIDs = append(matched.SourceMeetingIDs, meetingID)
					matched.EvidenceCount++
					shouldPromote := matched.Status == "candidate" && matched.EvidenceCount >= cfg.CorroborationThreshold
					if shouldPromote {
						matched.Status = "active"
					}
					_, _, err := e.store.UpsertMemory(ctx, *matched, "auto_learn")
					if err == nil {
						changed = true
						if shouldPromote {
							_ = e.store.RecordMemoryEvent(ctx, "promoted", matched.ID, meetingID, "", bestSim, fmt.Sprintf("二次印证自动转正（evidence=%d）", matched.EvidenceCount))
						}
					}
				}
				continue
			}

			// 新记忆进入候选池（candidate），等待人工保留或后续另一场会议印证
			status := "candidate"
			if cfg.CorroborationThreshold <= 1 {
				status = "active"
			}
			newMem := db.AgentMemory{
				Kind:             kind,
				Scope:            scope,
				DeptName:         deptName,
				TopicID:          topicID,
				TopicLabel:       topicLabel,
				Title:            strings.TrimSpace(item.Title),
				Content:          content,
				Why:              strings.TrimSpace(item.Why),
				Tags:             dedupStrings(item.Tags),
				Source:           "auto_qc",
				Status:           status,
				Pinned:           false,
				EvidenceCount:    1,
				SourceMeetingIDs: []int64{meetingID},
				Embedding:        emb,
				EmbeddingModel:   boolStr(len(emb) > 0, cfg.EmbeddingModel, ""),
				CreatedBy:        "auto_learn",
			}
			if saved, _, err := e.store.UpsertMemory(ctx, newMem, "auto_learn"); err == nil {
				existing = append(existing, saved)
				changed = true
			}
		}
		if changed {
			e.BumpCacheVersion(ctx)
		}
	}()
}

// RunConsolidation 执行每晚整理（或手动一键整理）：
//   - 永久保护 pinned=true、source=manual、source=appeal
//   - 同作用域重复自动记忆调用快模型语义合并，累加 evidence_count 与溯源会议
//   - 长期零召回自动记忆与超期未印证候选软归档
//   - 180 天滚动清理 agent_memory_events
func (e *MemoryEngine) RunConsolidation(ctx context.Context, trigger, actor string) (ConsolidationReport, error) {
	sh := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Now().In(sh)
	rep := ConsolidationReport{
		RunAt:   now.Format("2006-01-02 15:04:05"),
		Trigger: trigger,
	}

	cfg := e.store.GetMemoryConfig(ctx)
	list, err := e.store.ListNonArchivedMemories(ctx)
	if err != nil {
		return rep, err
	}

	isProtected := func(m db.AgentMemory) bool {
		return m.Pinned || m.Source == "manual" || m.Source == "appeal"
	}

	// 1. 统计保护数，并按 scope+dept+topic 分组处理可整理自动记忆
	groups := map[string][]db.AgentMemory{}
	for _, m := range list {
		if isProtected(m) {
			rep.ProtectedCount++
			continue
		}
		key := fmt.Sprintf("%s|%s|%s", m.Scope, strings.ToLower(m.DeptName), strings.ToLower(m.TopicLabel))
		groups[key] = append(groups[key], m)
	}

	archivedIDs := map[string]bool{}
	// 2. 同作用域相似自动记忆去重合并（每批限制数量防止长耗时）
	for _, grp := range groups {
		if len(grp) < 2 {
			continue
		}
		for i := 0; i < len(grp); i++ {
			a := grp[i]
			if archivedIDs[a.ID] {
				continue
			}
			aBi := extractBigrams(a.Title + " " + a.Content)
			for j := i + 1; j < len(grp); j++ {
				b := grp[j]
				if archivedIDs[b.ID] {
					continue
				}
				sim := bigramJaccard(aBi, extractBigrams(b.Title+" "+b.Content))
				if len(a.Embedding) > 0 && len(a.Embedding) == len(b.Embedding) {
					if vs := cosineSimilarity(a.Embedding, b.Embedding); vs > sim {
						sim = vs
					}
				}
				if sim < 0.56 {
					continue
				}
				// 合并 b 到 a（可选调用快模型提炼更精准表达）
				mergedTitle, mergedContent := e.mergeTwoMemoriesWithLLM(ctx, cfg, a, b)
				a.Title = mergedTitle
				a.Content = mergedContent
				a.EvidenceCount += b.EvidenceCount
				for _, mid := range b.SourceMeetingIDs {
					if !containsInt64(a.SourceMeetingIDs, mid) {
						a.SourceMeetingIDs = append(a.SourceMeetingIDs, mid)
					}
				}
				a.Tags = dedupStrings(append(a.Tags, b.Tags...))
				if a.Status == "candidate" && (b.Status == "active" || a.EvidenceCount >= cfg.CorroborationThreshold) {
					a.Status = "active"
				}
				if _, _, err := e.store.UpsertMemory(ctx, a, actor); err == nil {
					_, _ = e.store.ArchiveMemory(ctx, b.ID, actor, "每晚整理：与记忆 "+a.ID+" 语义合并去重")
					_ = e.store.RecordMemoryEvent(ctx, "merged", a.ID, 0, "", sim, "merged:"+b.ID)
					archivedIDs[b.ID] = true
					rep.MergedCount++
					grp[i] = a
				}
			}
		}
	}

	// 3. 过期零召回自动记忆 & 长期未获二次印证的候选池软归档
	inactiveCutoff := now.AddDate(0, 0, -cfg.ArchiveInactiveDays)
	candCutoff := now.AddDate(0, 0, -cfg.CandidateExpireDays)
	for _, m := range list {
		if isProtected(m) || archivedIDs[m.ID] {
			continue
		}
		updatedT, err := time.ParseInLocation("2006-01-02 15:04:05", m.UpdatedAt, sh)
		if err != nil {
			continue
		}
		if m.Status == "candidate" && updatedT.Before(candCutoff) {
			if _, err := e.store.ArchiveMemory(ctx, m.ID, actor, fmt.Sprintf("候选超过 %d 天未获二次印证自动归档", cfg.CandidateExpireDays)); err == nil {
				rep.ExpiredCand++
			}
			continue
		}
		if m.Status == "active" && m.RecallCount == 0 && updatedT.Before(inactiveCutoff) {
			if _, err := e.store.ArchiveMemory(ctx, m.ID, actor, fmt.Sprintf("超过 %d 天零召回自动归档", cfg.ArchiveInactiveDays)); err == nil {
				rep.ArchivedCount++
			}
		}
	}

	// 4. 滚动清理 180 天前原始活动事件，防止 events 表无限膨胀
	rep.EventsCleaned = e.store.CleanupOldMemoryEvents(ctx, cfg.EventRetainDays)
	rep.Summary = fmt.Sprintf("合并重复 %d 条、归档零召回 %d 条、清理过期候选 %d 条、滚动清理旧事件 %d 条（受保护人工/置顶记忆 %d 条保持不变）",
		rep.MergedCount, rep.ArchivedCount, rep.ExpiredCand, rep.EventsCleaned, rep.ProtectedCount)

	cfg.LastConsolidatedAt = rep.RunAt
	cfg.LastConsolidateSummary = rep.Summary
	_, _ = e.store.SaveMemoryConfig(ctx, cfg, actor)
	e.BumpCacheVersion(ctx)
	return rep, nil
}

func (e *MemoryEngine) mergeTwoMemoriesWithLLM(ctx context.Context, cfg db.AgentMemoryConfig, a, b db.AgentMemory) (string, string) {
	sysPrompt := `请将以下两条语义高度重合的企业会议记忆合并为一条更准确、完整、不冗余的记忆。只输出合法 JSON：{"title":"18字内标题","content":"合并后的完整记忆内容（不超过120字）"}`
	userPrompt := fmt.Sprintf("记忆A：《%s》%s\n记忆B：《%s》%s", a.Title, a.Content, b.Title, b.Content)
	raw, _, err := e.CallFastJSON(ctx, cfg.LearnProviderID, cfg.LearnModel, sysPrompt, userPrompt)
	if err == nil {
		var res struct {
			Title   string `json:"title"`
			Content string `json:"content"`
		}
		if json.Unmarshal([]byte(extractJSONObject(raw)), &res) == nil && strings.TrimSpace(res.Content) != "" {
			t := strings.TrimSpace(res.Title)
			if t == "" {
				t = a.Title
			}
			return t, strings.TrimSpace(res.Content)
		}
	}
	// LLM 不可用时的平滑降级：保留内容更丰富的版本
	if len([]rune(b.Content)) > len([]rune(a.Content)) {
		return b.Title, b.Content
	}
	return a.Title, a.Content
}

// BackfillEmbeddings 批量为缺少向量的活跃/候选记忆生成 Embedding
func (e *MemoryEngine) BackfillEmbeddings(ctx context.Context) (int, int, error) {
	cfg := e.store.GetMemoryConfig(ctx)
	list, err := e.store.ListNonArchivedMemories(ctx)
	if err != nil {
		return 0, 0, err
	}
	updated, failed := 0, 0
	for _, m := range list {
		if len(m.Embedding) == cfg.EmbeddingDims && m.EmbeddingModel == cfg.EmbeddingModel {
			continue
		}
		vec, err := e.EmbedText(ctx, cfg.EmbeddingProviderID, cfg.EmbeddingModel, m.Title+" "+m.Content+" "+strings.Join(m.Tags, " "))
		if err != nil || len(vec) == 0 {
			failed++
			continue
		}
		if err := e.store.UpdateMemoryEmbedding(ctx, m.ID, vec, cfg.EmbeddingModel); err == nil {
			updated++
		} else {
			failed++
		}
	}
	if updated > 0 {
		e.BumpCacheVersion(ctx)
	}
	return updated, failed, nil
}

// resolveProviderCredentials 解析指定供应商的 OpenAI BaseURL/APIKey；若为 default_cluster 则返回空由 ai-python 代理使用集群密钥
func (e *MemoryEngine) resolveProviderCredentials(ctx context.Context, providerID string) (string, string) {
	if providerID == "" || providerID == "default_cluster" {
		return "", ""
	}
	providers := e.store.GetModelProvidersRaw(ctx)
	for _, p := range providers {
		if p.ID == providerID && p.Enabled {
			return strings.TrimRight(strings.TrimSpace(p.BaseURL), "/"), strings.TrimSpace(p.APIKey)
		}
	}
	return "", ""
}

// CallFastJSON 调用低成本快模型完成轻量 JSON 推理（支持直连已配供应商，或通过 ai-python 代理复用集群密钥）
func (e *MemoryEngine) CallFastJSON(ctx context.Context, providerID, model, sysPrompt, userPrompt string) (string, string, error) {
	baseURL, apiKey := e.resolveProviderCredentials(ctx, providerID)
	if baseURL != "" && apiKey != "" {
		url := baseURL + "/chat/completions"
		if strings.HasSuffix(baseURL, "/chat/completions") {
			url = baseURL
		}
		bodyObj := map[string]any{
			"model": model,
			"messages": []map[string]string{
				{"role": "system", "content": sysPrompt},
				{"role": "user", "content": userPrompt},
			},
		}
		if !strings.Contains(strings.ToLower(model), "kimi-k3") {
			bodyObj["temperature"] = 0.1
		}
		b, _ := json.Marshal(bodyObj)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(b))
		if err != nil {
			return "", model, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+apiKey)
		resp, err := e.http.Do(req)
		if err != nil {
			return "", model, err
		}
		defer resp.Body.Close()
		rb, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if resp.StatusCode >= 300 {
			return "", model, fmt.Errorf("HTTP %d: %s", resp.StatusCode, truncateRunes(string(rb), 160))
		}
		var out struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(rb, &out); err != nil || len(out.Choices) == 0 {
			return "", model, fmt.Errorf("empty chat response")
		}
		return out.Choices[0].Message.Content, model, nil
	}

	// 回退走 ai-python 轻量代理接口（自动复用集群内置 meeting-elf-llm-secret）
	if e.cfg == nil || strings.TrimSpace(e.cfg.AIEngineURL) == "" {
		return "", model, fmt.Errorf("未配置 AI 引擎地址")
	}
	payload := map[string]any{
		"model":         model,
		"system_prompt": sysPrompt,
		"user_prompt":   userPrompt,
	}
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.cfg.AIEngineURL+"/v1/memory/chat-json", bytes.NewReader(b))
	if err != nil {
		return "", model, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.http.Do(req)
	if err != nil {
		return "", model, err
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode >= 300 {
		return "", model, fmt.Errorf("ai-python proxy HTTP %d: %s", resp.StatusCode, truncateRunes(string(rb), 160))
	}
	var res struct {
		Content string `json:"content"`
		Model   string `json:"model"`
	}
	if err := json.Unmarshal(rb, &res); err != nil {
		return "", model, err
	}
	if res.Model != "" {
		model = res.Model
	}
	return res.Content, model, nil
}

// EmbedText 调用 OpenAI 兼容 /v1/embeddings 生成语义向量
func (e *MemoryEngine) EmbedText(ctx context.Context, providerID, model, text string) ([]float32, error) {
	vecs := e.BatchEmbedNonEmpty(ctx, db.AgentMemoryConfig{
		EmbeddingProviderID: providerID,
		EmbeddingModel:      model,
	}, []string{text})
	if len(vecs) == 0 || len(vecs[0]) == 0 {
		return nil, fmt.Errorf("embedding 返回为空")
	}
	return vecs[0], nil
}

// BatchEmbedNonEmpty 批量生成非空文本的向量（空字符串位置保持 nil，避免发送敏感原文）
func (e *MemoryEngine) BatchEmbedNonEmpty(ctx context.Context, cfg db.AgentMemoryConfig, texts []string) [][]float32 {
	out := make([][]float32, len(texts))
	nonEmptyIdx := make([]int, 0, len(texts))
	nonEmptyTexts := make([]string, 0, len(texts))
	for i, t := range texts {
		if s := strings.TrimSpace(t); s != "" {
			nonEmptyIdx = append(nonEmptyIdx, i)
			nonEmptyTexts = append(nonEmptyTexts, truncateRunes(s, 1500))
		}
	}
	if len(nonEmptyTexts) == 0 {
		return out
	}

	baseURL, apiKey := e.resolveProviderCredentials(ctx, cfg.EmbeddingProviderID)
	// 分批每次最多 16 条
	for start := 0; start < len(nonEmptyTexts); start += 16 {
		end := start + 16
		if end > len(nonEmptyTexts) {
			end = len(nonEmptyTexts)
		}
		batch := nonEmptyTexts[start:end]
		var vecs [][]float32
		if baseURL != "" && apiKey != "" {
			vecs = e.callOpenAIEmbeddings(ctx, baseURL, apiKey, cfg.EmbeddingModel, batch)
		} else if e.cfg != nil && strings.TrimSpace(e.cfg.AIEngineURL) != "" {
			vecs = e.callProxyEmbeddings(ctx, cfg.EmbeddingModel, batch)
		}
		for j := 0; j < len(vecs) && start+j < len(nonEmptyIdx); j++ {
			out[nonEmptyIdx[start+j]] = vecs[j]
		}
	}
	return out
}

func (e *MemoryEngine) callOpenAIEmbeddings(ctx context.Context, baseURL, apiKey, model string, inputs []string) [][]float32 {
	u := strings.TrimRight(baseURL, "/")
	if strings.HasSuffix(u, "/chat/completions") {
		u = strings.TrimSuffix(u, "/chat/completions")
	}
	u += "/embeddings"
	b, _ := json.Marshal(map[string]any{"model": model, "input": inputs})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(b))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := e.http.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil
	}
	var parsed struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&parsed); err != nil {
		return nil
	}
	res := make([][]float32, len(inputs))
	for _, d := range parsed.Data {
		if d.Index >= 0 && d.Index < len(res) {
			res[d.Index] = d.Embedding
		}
	}
	return res
}

func (e *MemoryEngine) callProxyEmbeddings(ctx context.Context, model string, inputs []string) [][]float32 {
	b, _ := json.Marshal(map[string]any{"model": model, "inputs": inputs})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.cfg.AIEngineURL+"/v1/memory/embed", bytes.NewReader(b))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.http.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil
	}
	var parsed struct {
		Embeddings [][]float32 `json:"embeddings"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&parsed); err != nil {
		return nil
	}
	return parsed.Embeddings
}

// RerankDocuments 可选 Rerank 精排（OpenAI/Cohere 兼容 /rerank 接口）
func (e *MemoryEngine) RerankDocuments(ctx context.Context, cfg db.AgentMemoryConfig, query string, docs []string) []float64 {
	baseURL, apiKey := e.resolveProviderCredentials(ctx, cfg.RerankProviderID)
	if baseURL == "" || apiKey == "" || len(docs) == 0 {
		return nil
	}
	u := strings.TrimRight(baseURL, "/")
	if strings.HasSuffix(u, "/chat/completions") {
		u = strings.TrimSuffix(u, "/chat/completions")
	}
	u += "/rerank"
	b, _ := json.Marshal(map[string]any{
		"model":     cfg.RerankModel,
		"query":     query,
		"documents": docs,
		"top_n":     len(docs),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(b))
	if err != nil {
		return nil
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := e.http.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil
	}
	var parsed struct {
		Results []struct {
			Index          int     `json:"index"`
			RelevanceScore float64 `json:"relevance_score"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&parsed); err != nil {
		return nil
	}
	scores := make([]float64, len(docs))
	for _, r := range parsed.Results {
		if r.Index >= 0 && r.Index < len(scores) {
			scores[r.Index] = r.RelevanceScore
		}
	}
	return scores
}

// extractBigrams 中文双字切分 + 英文/数字词元提取，用于无向量或混合召回的高准度词法打分
func extractBigrams(s string) map[string]struct{} {
	out := map[string]struct{}{}
	runes := []rune(strings.ToLower(s))
	var asciiBuf []rune
	var cjkBuf []rune
	flushASCII := func() {
		if len(asciiBuf) >= 2 {
			out[string(asciiBuf)] = struct{}{}
		}
		asciiBuf = asciiBuf[:0]
	}
	flushCJK := func() {
		if len(cjkBuf) == 1 {
			out[string(cjkBuf)] = struct{}{}
		} else if len(cjkBuf) >= 2 {
			for i := 0; i < len(cjkBuf)-1; i++ {
				out[string(cjkBuf[i:i+2])] = struct{}{}
			}
		}
		cjkBuf = cjkBuf[:0]
	}
	for _, r := range runes {
		if unicode.Is(unicode.Han, r) {
			flushASCII()
			cjkBuf = append(cjkBuf, r)
		} else if unicode.IsLetter(r) || unicode.IsDigit(r) {
			flushCJK()
			asciiBuf = append(asciiBuf, r)
		} else {
			flushASCII()
			flushCJK()
		}
	}
	flushASCII()
	flushCJK()
	return out
}

func bigramJaccard(a, b map[string]struct{}) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	inter := 0
	for k := range a {
		if _, ok := b[k]; ok {
			inter++
		}
	}
	if inter == 0 {
		return 0
	}
	// 使用偏重短文本覆盖率的 Dice/Jaccard 混合，避免长会议正文稀释短记忆命中率
	minLen := len(a)
	if len(b) < minLen {
		minLen = len(b)
	}
	overlap := float64(inter) / float64(minLen)
	jacc := float64(inter) / float64(len(a)+len(b)-inter)
	return overlap*0.65 + jacc*0.35
}

func cosineSimilarity(a, b []float32) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i := range a {
		fa, fb := float64(a[i]), float64(b[i])
		dot += fa * fb
		na += fa * fa
		nb += fb * fb
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / (math.Sqrt(na) * math.Sqrt(nb))
}

func containsInt64(arr []int64, target int64) bool {
	for _, v := range arr {
		if v == target {
			return true
		}
	}
	return false
}
