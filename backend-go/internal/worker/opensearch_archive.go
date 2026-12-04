package worker

import (
	"bytes"
	"context"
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

	"meeting-elf-core/internal/config"
	"meeting-elf-core/internal/db"
)

type OpenSearchStatus struct {
	Configured   bool   `json:"configured"`
	Reachable    bool   `json:"reachable"`
	URL          string `json:"url"`
	IndexName    string `json:"indexName"`
	ClusterState string `json:"clusterState,omitempty"`
	DocCount     int64  `json:"docCount"`
	Message      string `json:"message"`
}

type ArchiveMeetingRequest struct {
	MeetingID         int64
	MeetingNo         string
	Title             string
	DeptName          string
	TopicID           *int64
	TopicLabel        string
	MeetingDate       string
	AttendeeOpenIDs   []string
	AttendeeNames     []string
	SummaryText       string
	KeyDecisions      []string
	RawTranscript     string
	VerbatimText      string
	SensitivityLevel  string
	SensitivityReason string
	RecallAllowed     bool
	SensitiveSnippets []string // 局部遮蔽特征词（仅遮蔽命中的 chunk）
}

type RelatedMeetingSearchInput struct {
	CurrentMeetingID int64
	Title            string
	DeptName         string
	TopicID          *int64
	TopicLabel       string
	AttendeeOpenIDs  []string
	QueryText        string
	QueryEmbedding   []float32
	Limit            int
}

type RelatedMeetingHit struct {
	MeetingID       int64    `json:"meetingId"`
	MeetingNo       string   `json:"meetingNo,omitempty"`
	Title           string   `json:"title"`
	DeptName        string   `json:"deptName"`
	TopicLabel      string   `json:"topicLabel,omitempty"`
	MeetingDate     string   `json:"meetingDate"`
	Score           float64  `json:"score"`
	SummaryText     string   `json:"summaryText"`
	KeyDecisions    []string `json:"keyDecisions"`
	MatchedSnippets []string `json:"matchedSnippets"`
	SourceEngine    string   `json:"sourceEngine"` // opensearch_hybrid | opensearch_bm25 | pg_fallback
	MatchReason     string   `json:"matchReason"`
}

type OpenSearchArchive struct {
	cfg    *config.Config
	store  *db.Store
	http   *http.Client
	memory *MemoryEngine

	mu          sync.Mutex
	indexReady  bool
	indexDims   int
	lastPingAt  time.Time
	lastPingOK  bool
	lastPingMsg string
}

func NewOpenSearchArchive(cfg *config.Config, store *db.Store, mem *MemoryEngine) *OpenSearchArchive {
	return &OpenSearchArchive{
		cfg:    cfg,
		store:  store,
		memory: mem,
		http: &http.Client{
			Timeout: 8 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        50,
				MaxIdleConnsPerHost: 20,
				IdleConnTimeout:     60 * time.Second,
			},
		},
	}
}

func (a *OpenSearchArchive) indexName() string {
	if a.cfg != nil && strings.TrimSpace(a.cfg.OpenSearchIndex) != "" {
		return strings.TrimSpace(a.cfg.OpenSearchIndex)
	}
	return "meeting_archive_chunks_v1"
}

func (a *OpenSearchArchive) doReq(ctx context.Context, method, path string, body []byte, contentType string) ([]byte, int, error) {
	if a.cfg == nil || strings.TrimSpace(a.cfg.OpenSearchURL) == "" {
		return nil, 0, fmt.Errorf("未配置 OPENSEARCH_URL")
	}
	u := strings.TrimRight(a.cfg.OpenSearchURL, "/") + path
	var reader io.Reader
	if len(body) > 0 {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, reader)
	if err != nil {
		return nil, 0, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	} else if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if a.cfg.OpenSearchUser != "" {
		req.SetBasicAuth(a.cfg.OpenSearchUser, a.cfg.OpenSearchPass)
	}
	resp, err := a.http.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	return b, resp.StatusCode, nil
}

func (a *OpenSearchArchive) Status(ctx context.Context) OpenSearchStatus {
	st := OpenSearchStatus{
		Configured: a.cfg != nil && strings.TrimSpace(a.cfg.OpenSearchURL) != "",
		IndexName:  a.indexName(),
	}
	if a.cfg != nil {
		st.URL = a.cfg.OpenSearchURL
	}
	if !st.Configured {
		st.Message = "未配置 OPENSEARCH_URL，已自动优雅降级为 PostgreSQL 摘要混合召回"
		return st
	}
	b, code, err := a.doReq(ctx, http.MethodGet, "/_cluster/health", nil, "")
	if err != nil || code >= 400 {
		st.Message = fmt.Sprintf("OpenSearch 暂不可达（自动优雅降级至 PG 检索）：%v", err)
		if err == nil {
			st.Message = fmt.Sprintf("OpenSearch HTTP %d（自动优雅降级至 PG 检索）", code)
		}
		return st
	}
	var health struct {
		Status string `json:"status"`
	}
	_ = json.Unmarshal(b, &health)
	st.Reachable = true
	st.ClusterState = health.Status

	cb, ccode, cerr := a.doReq(ctx, http.MethodGet, "/"+a.indexName()+"/_count", nil, "")
	if cerr == nil && ccode == 200 {
		var cnt struct {
			Count int64 `json:"count"`
		}
		_ = json.Unmarshal(cb, &cnt)
		st.DocCount = cnt.Count
		st.Message = fmt.Sprintf("OpenSearch 集群健康（%s），全文切片索引已就绪（%d 条切片）", health.Status, cnt.Count)
	} else {
		st.Message = fmt.Sprintf("OpenSearch 集群健康（%s），索引将在首次归档时自动创建", health.Status)
	}
	return st
}

// EnsureIndex 幂等初始化 OpenSearch 全文归档与 k-NN 向量索引
func (a *OpenSearchArchive) EnsureIndex(ctx context.Context, dims int) error {
	if a.cfg == nil || strings.TrimSpace(a.cfg.OpenSearchURL) == "" {
		return fmt.Errorf("未配置 OPENSEARCH_URL")
	}
	if dims <= 0 {
		dims = 1024
	}
	a.mu.Lock()
	if a.indexReady && a.indexDims == dims {
		a.mu.Unlock()
		return nil
	}
	a.mu.Unlock()

	_, code, err := a.doReq(ctx, http.MethodHead, "/"+a.indexName(), nil, "")
	if err == nil && code == 200 {
		a.mu.Lock()
		a.indexReady = true
		a.indexDims = dims
		a.mu.Unlock()
		return nil
	}
	if err != nil {
		return err
	}

	mapping := map[string]any{
		"settings": map[string]any{
			"index": map[string]any{
				"number_of_shards":   2,
				"number_of_replicas": 0,
				"knn":                true,
				"refresh_interval":   "5s",
			},
			"analysis": map[string]any{
				"analyzer": map[string]any{
					"zh_default": map[string]any{
						"type": "cjk",
					},
				},
			},
		},
		"mappings": map[string]any{
			"properties": map[string]any{
				"meeting_id":        map[string]any{"type": "long"},
				"meeting_no":        map[string]any{"type": "keyword"},
				"chunk_index":       map[string]any{"type": "integer"},
				"chunk_type":        map[string]any{"type": "keyword"},
				"title":             map[string]any{"type": "text", "analyzer": "zh_default"},
				"dept_name":         map[string]any{"type": "keyword"},
				"topic_id":          map[string]any{"type": "long"},
				"topic_label":       map[string]any{"type": "text", "analyzer": "zh_default", "fields": map[string]any{"raw": map[string]any{"type": "keyword"}}},
				"meeting_date":      map[string]any{"type": "keyword"},
				"archived_ts":       map[string]any{"type": "long"},
				"attendee_open_ids": map[string]any{"type": "keyword"},
				"attendee_names":    map[string]any{"type": "keyword"},
				"summary_text":      map[string]any{"type": "text", "analyzer": "zh_default"},
				"key_decisions":     map[string]any{"type": "text", "analyzer": "zh_default"},
				"sensitivity_level": map[string]any{"type": "keyword"},
				"recall_allowed":    map[string]any{"type": "boolean"},
				"text":              map[string]any{"type": "text", "analyzer": "zh_default"},
				"embedding": map[string]any{
					"type":      "knn_vector",
					"dimension": dims,
					"method": map[string]any{
						"name":       "hnsw",
						"space_type": "cosinesimil",
						"engine":     "lucene",
						"parameters": map[string]any{
							"ef_construction": 128,
							"m":               16,
						},
					},
				},
			},
		},
	}
	b, _ := json.Marshal(mapping)
	respBody, putCode, putErr := a.doReq(ctx, http.MethodPut, "/"+a.indexName(), b, "application/json")
	if putErr != nil {
		return putErr
	}
	if putCode >= 400 && !strings.Contains(string(respBody), "resource_already_exists_exception") {
		return fmt.Errorf("create opensearch index failed HTTP %d: %s", putCode, string(respBody))
	}
	a.mu.Lock()
	a.indexReady = true
	a.indexDims = dims
	a.mu.Unlock()
	return nil
}

// ArchiveMeeting 对单场会议进行全文切片、局部敏感遮蔽与双写归档（PG 耐久元数据 + OpenSearch 全文向量切片）
func (a *OpenSearchArchive) ArchiveMeeting(ctx context.Context, req ArchiveMeetingRequest) error {
	if req.MeetingID <= 0 {
		return nil
	}
	memCfg := a.store.GetMemoryConfig(ctx)
	if req.MeetingDate == "" {
		req.MeetingDate = time.Now().Format("2006-01-02")
	}
	if req.SensitivityLevel == "" {
		req.SensitivityLevel = "normal"
	}

	type chunkDoc struct {
		Index         int
		ChunkType     string
		Text          string
		RecallAllowed bool
	}

	chunks := make([]chunkDoc, 0, 24)
	// Chunk 0：会议精炼摘要 + 核心决议（会议级高密度文档）
	headParts := []string{fmt.Sprintf("会议主题：%s", req.Title)}
	if req.TopicLabel != "" && req.TopicLabel != "无" {
		headParts = append(headParts, "关联事项："+req.TopicLabel)
	}
	if req.SummaryText != "" {
		headParts = append(headParts, "核心摘要："+req.SummaryText)
	}
	if len(req.KeyDecisions) > 0 {
		headParts = append(headParts, "核心决议："+strings.Join(req.KeyDecisions, "；"))
	}
	headText := strings.Join(headParts, "\n")
	headMasked := !req.RecallAllowed || chunkContainsAny(headText, req.SensitiveSnippets)
	chunks = append(chunks, chunkDoc{
		Index:         0,
		ChunkType:     "summary",
		Text:          headText,
		RecallAllowed: !headMasked,
	})

	// 正文切片：优先逐字稿，其次智能纪要全文，按 ~550 字切分带 80 字重叠
	fullSource := strings.TrimSpace(req.VerbatimText)
	chunkType := "verbatim"
	if len([]rune(fullSource)) < 120 {
		fullSource = strings.TrimSpace(req.RawTranscript)
		chunkType = "minutes"
	}
	textChunks := splitTextChunks(fullSource, 550, 80, 60)
	maskedCount := 0
	if headMasked {
		maskedCount++
	}
	for i, tc := range textChunks {
		isMasked := !req.RecallAllowed || chunkContainsAny(tc, req.SensitiveSnippets)
		if isMasked {
			maskedCount++
		}
		chunks = append(chunks, chunkDoc{
			Index:         i + 1,
			ChunkType:     chunkType,
			Text:          tc,
			RecallAllowed: !isMasked,
		})
	}

	// 可选批量生成切片向量（仅当开启按意思搜索且 OpenSearch 可达时）
	var embeddings [][]float32
	osSynced := false
	if a.cfg != nil && strings.TrimSpace(a.cfg.OpenSearchURL) != "" {
		if err := a.EnsureIndex(ctx, memCfg.EmbeddingDims); err == nil {
			if memCfg.SemanticSearchEnabled && a.memory != nil {
				texts := make([]string, 0, len(chunks))
				for _, c := range chunks {
					// 禁止召回的涉密切片也不必发往外部 Embedding 接口，物理保护敏感原文
					if !c.RecallAllowed {
						texts = append(texts, "")
					} else {
						texts = append(texts, c.Text)
					}
				}
				embeddings = a.memory.BatchEmbedNonEmpty(ctx, memCfg, texts)
			}

			var bulkBuf bytes.Buffer
			nowSec := time.Now().Unix()
			topicIDVal := int64(0)
			if req.TopicID != nil {
				topicIDVal = *req.TopicID
			}
			for i, c := range chunks {
				docID := fmt.Sprintf("m%d_c%d", req.MeetingID, c.Index)
				metaLine, _ := json.Marshal(map[string]any{
					"index": map[string]any{"_index": a.indexName(), "_id": docID},
				})
				doc := map[string]any{
					"meeting_id":        req.MeetingID,
					"meeting_no":        req.MeetingNo,
					"chunk_index":       c.Index,
					"chunk_type":        c.ChunkType,
					"title":             req.Title,
					"dept_name":         req.DeptName,
					"topic_id":          topicIDVal,
					"topic_label":       req.TopicLabel,
					"meeting_date":      req.MeetingDate,
					"archived_ts":       nowSec,
					"attendee_open_ids": req.AttendeeOpenIDs,
					"attendee_names":    req.AttendeeNames,
					"summary_text":      req.SummaryText,
					"key_decisions":     req.KeyDecisions,
					"sensitivity_level": boolStr(c.RecallAllowed, req.SensitivityLevel, "masked_chunk"),
					"recall_allowed":    c.RecallAllowed,
					"text":              c.Text,
				}
				if i < len(embeddings) && len(embeddings[i]) == memCfg.EmbeddingDims {
					doc["embedding"] = embeddings[i]
				}
				docLine, _ := json.Marshal(doc)
				bulkBuf.Write(metaLine)
				bulkBuf.WriteByte('\n')
				bulkBuf.Write(docLine)
				bulkBuf.WriteByte('\n')
			}
			_, code, berr := a.doReq(ctx, http.MethodPost, "/_bulk", bulkBuf.Bytes(), "application/x-ndjson")
			if berr == nil && code < 300 {
				osSynced = true
			} else if berr != nil {
				log.Printf("[archive-os] meeting=%d 写入 OpenSearch 失败（已降级留存 PG 元数据）: %v", req.MeetingID, berr)
			}
		}
	}

	return a.store.UpsertMeetingArchiveMeta(ctx, db.MeetingArchiveMeta{
		MeetingID:         req.MeetingID,
		MeetingNo:         req.MeetingNo,
		Title:             req.Title,
		DeptName:          req.DeptName,
		TopicID:           req.TopicID,
		TopicLabel:        req.TopicLabel,
		MeetingDate:       req.MeetingDate,
		AttendeeOpenIDs:   req.AttendeeOpenIDs,
		AttendeeNames:     req.AttendeeNames,
		SummaryText:       req.SummaryText,
		KeyDecisions:      req.KeyDecisions,
		SensitivityLevel:  req.SensitivityLevel,
		SensitivityReason: req.SensitivityReason,
		RecallAllowed:     req.RecallAllowed,
		ChunkCount:        len(chunks),
		MaskedChunkCount:  maskedCount,
		OpenSearchSynced:  osSynced,
	})
}

// UpdateMeetingRecallAllowed 管理员一键封存/解封已归档会议（双写 PG + OpenSearch）
func (a *OpenSearchArchive) UpdateMeetingRecallAllowed(ctx context.Context, meetingID int64, allowed bool, reason string) error {
	if err := a.store.SetMeetingArchiveRecallAllowed(ctx, meetingID, allowed, reason); err != nil {
		return err
	}
	if a.cfg != nil && strings.TrimSpace(a.cfg.OpenSearchURL) != "" {
		payload := map[string]any{
			"script": map[string]any{
				"source": "ctx._source.recall_allowed = params.allowed; ctx._source.sensitivity_level = params.level;",
				"lang":   "painless",
				"params": map[string]any{
					"allowed": allowed,
					"level":   boolStr(allowed, "normal", "restricted"),
				},
			},
			"query": map[string]any{
				"term": map[string]any{"meeting_id": meetingID},
			},
		}
		b, _ := json.Marshal(payload)
		_, _, _ = a.doReq(ctx, http.MethodPost, "/"+a.indexName()+"/_update_by_query?conflicts=proceed&refresh=true", b, "application/json")
	}
	return nil
}

// SearchRelatedMeetings 高并发语义 + 中文 BM25 混合召回相关历史会议（自动带 Pre-Filter 防泄密 + 协作重叠防高管串台 + 可选 Rerank + PG 优雅降级）
func (a *OpenSearchArchive) SearchRelatedMeetings(ctx context.Context, in RelatedMeetingSearchInput) []RelatedMeetingHit {
	memCfg := a.store.GetMemoryConfig(ctx)
	if !memCfg.ArchiveRecallEnabled {
		return nil
	}
	limit := in.Limit
	if limit <= 0 {
		limit = memCfg.ArchiveTopMeetings
	}
	if limit <= 0 {
		limit = 3
	}

	// 优先走 OpenSearch Hybrid（BM25 + k-NN RRF 融合 + 时间衰减）
	if a.cfg != nil && strings.TrimSpace(a.cfg.OpenSearchURL) != "" {
		if hits, ok := a.searchOpenSearch(ctx, in, memCfg, limit); ok {
			return hits
		}
	}
	// 优雅降级：OpenSearch 尚未部署或不可达时，走 PG meeting_archive_meta 词元 + 协作隔离 + 时间衰减召回
	return a.searchPGFallback(ctx, in, memCfg, limit)
}

func (a *OpenSearchArchive) searchOpenSearch(ctx context.Context, in RelatedMeetingSearchInput, cfg db.AgentMemoryConfig, limit int) ([]RelatedMeetingHit, bool) {
	queryStr := strings.TrimSpace(in.Title + " " + in.TopicLabel + " " + truncateRunes(in.QueryText, 400))
	if queryStr == "" {
		return nil, false
	}

	preFilters := []any{
		map[string]any{"term": map[string]any{"recall_allowed": true}},
	}
	mustNot := []any{}
	if in.CurrentMeetingID > 0 {
		mustNot = append(mustNot, map[string]any{"term": map[string]any{"meeting_id": in.CurrentMeetingID}})
	}

	// 1. BM25 检索 Top 25 切片
	bm25Req := map[string]any{
		"size": 25,
		"_source": []string{
			"meeting_id", "meeting_no", "title", "dept_name", "topic_id", "topic_label",
			"meeting_date", "archived_ts", "attendee_open_ids", "summary_text", "key_decisions", "text", "chunk_type",
		},
		"query": map[string]any{
			"bool": map[string]any{
				"filter":   preFilters,
				"must_not": mustNot,
				"must": []any{
					map[string]any{
						"multi_match": map[string]any{
							"query":  queryStr,
							"fields": []string{"title^2.5", "topic_label^2.0", "key_decisions^1.8", "summary_text^1.4", "text"},
						},
					},
				},
			},
		},
	}
	b1, _ := json.Marshal(bm25Req)
	resp1, code1, err1 := a.doReq(ctx, http.MethodPost, "/"+a.indexName()+"/_search", b1, "application/json")
	if err1 != nil || code1 >= 400 {
		return nil, false
	}

	type osHitDoc struct {
		MeetingID       int64    `json:"meeting_id"`
		MeetingNo       string   `json:"meeting_no"`
		Title           string   `json:"title"`
		DeptName        string   `json:"dept_name"`
		TopicID         int64    `json:"topic_id"`
		TopicLabel      string   `json:"topic_label"`
		MeetingDate     string   `json:"meeting_date"`
		ArchivedTS      int64    `json:"archived_ts"`
		AttendeeOpenIDs []string `json:"attendee_open_ids"`
		SummaryText     string   `json:"summary_text"`
		KeyDecisions    []string `json:"key_decisions"`
		Text            string   `json:"text"`
		ChunkType       string   `json:"chunk_type"`
	}
	type osSearchResp struct {
		Hits struct {
			Hits []struct {
				ID     string   `json:"_id"`
				Score  float64  `json:"_score"`
				Source osHitDoc `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}

	var parsedBM25 osSearchResp
	if err := json.Unmarshal(resp1, &parsedBM25); err != nil {
		return nil, false
	}

	type rankedChunk struct {
		Doc      osHitDoc
		RRFScore float64
	}
	chunkMap := map[string]*rankedChunk{}
	for rank, h := range parsedBM25.Hits.Hits {
		chunkMap[h.ID] = &rankedChunk{
			Doc:      h.Source,
			RRFScore: 1.0 / float64(60+rank+1),
		}
	}

	// 2. 若启用语义检索且具备查询向量，再做 k-NN Top 25 切片，并用 RRF（Reciprocal Rank Fusion）融合
	usedVector := false
	if cfg.SemanticSearchEnabled && len(in.QueryEmbedding) == cfg.EmbeddingDims {
		knnReq := map[string]any{
			"size": 25,
			"_source": []string{
				"meeting_id", "meeting_no", "title", "dept_name", "topic_id", "topic_label",
				"meeting_date", "archived_ts", "attendee_open_ids", "summary_text", "key_decisions", "text", "chunk_type",
			},
			"query": map[string]any{
				"knn": map[string]any{
					"embedding": map[string]any{
						"vector": in.QueryEmbedding,
						"k":      25,
						"filter": map[string]any{
							"bool": map[string]any{
								"filter":   preFilters,
								"must_not": mustNot,
							},
						},
					},
				},
			},
		}
		b2, _ := json.Marshal(knnReq)
		if resp2, code2, err2 := a.doReq(ctx, http.MethodPost, "/"+a.indexName()+"/_search", b2, "application/json"); err2 == nil && code2 < 300 {
			var parsedKNN osSearchResp
			if json.Unmarshal(resp2, &parsedKNN) == nil && len(parsedKNN.Hits.Hits) > 0 {
				usedVector = true
				for rank, h := range parsedKNN.Hits.Hits {
					score := 1.25 / float64(60+rank+1) // 向量语义权重略高
					if cur, ok := chunkMap[h.ID]; ok {
						cur.RRFScore += score
					} else {
						chunkMap[h.ID] = &rankedChunk{Doc: h.Source, RRFScore: score}
					}
				}
			}
		}
	}

	// 3. 协作隔离过滤（同部门 OR 同关联事项 OR 共同参会人重叠达标）+ 按 meeting_id 聚合 + 时间衰减
	type aggMeeting struct {
		hit      RelatedMeetingHit
		snippets []string
		bestTS   int64
	}
	agg := map[int64]*aggMeeting{}
	nowSec := time.Now().Unix()
	decaySec := float64(maxInt(cfg.ArchiveTimeDecayDays, 30) * 86400)

	for _, rc := range chunkMap {
		d := rc.Doc
		okCollab, reason := checkCollaborationAccess(in, d.DeptName, d.TopicID, d.TopicLabel, d.AttendeeOpenIDs, cfg)
		if !okCollab {
			continue
		}
		ageSec := float64(maxInt64(0, nowSec-d.ArchivedTS))
		decay := 1.0 / (1.0 + 0.35*(ageSec/decaySec))
		adjScore := rc.RRFScore * decay

		cur, exists := agg[d.MeetingID]
		if !exists {
			cur = &aggMeeting{
				hit: RelatedMeetingHit{
					MeetingID:    d.MeetingID,
					MeetingNo:    d.MeetingNo,
					Title:        d.Title,
					DeptName:     d.DeptName,
					TopicLabel:   d.TopicLabel,
					MeetingDate:  d.MeetingDate,
					SummaryText:  d.SummaryText,
					KeyDecisions: d.KeyDecisions,
					SourceEngine: boolStr(usedVector, "opensearch_hybrid", "opensearch_bm25"),
					MatchReason:  reason,
				},
				bestTS: d.ArchivedTS,
			}
			agg[d.MeetingID] = cur
		}
		cur.hit.Score += adjScore
		if d.ChunkType != "summary" && strings.TrimSpace(d.Text) != "" && len(cur.snippets) < 2 {
			cur.snippets = append(cur.snippets, truncateRunes(strings.TrimSpace(d.Text), 220))
		}
	}

	candidates := make([]RelatedMeetingHit, 0, len(agg))
	for _, m := range agg {
		m.hit.MatchedSnippets = m.snippets
		candidates = append(candidates, m.hit)
	}
	sort.Slice(candidates, func(i, j int) bool { return candidates[i].Score > candidates[j].Score })
	if len(candidates) > 8 {
		candidates = candidates[:8]
	}

	// 4. 可选 Rerank 精排（提升 Top 3 准确率）
	if cfg.RerankEnabled && a.memory != nil && len(candidates) > 1 {
		docs := make([]string, len(candidates))
		for i, c := range candidates {
			docs[i] = c.Title + "\n" + c.SummaryText + "\n" + strings.Join(c.MatchedSnippets, "\n")
		}
		if scores := a.memory.RerankDocuments(ctx, cfg, queryStr, docs); len(scores) == len(candidates) {
			for i := range candidates {
				candidates[i].Score = scores[i]
			}
			sort.Slice(candidates, func(i, j int) bool { return candidates[i].Score > candidates[j].Score })
		}
	}

	if len(candidates) > limit {
		candidates = candidates[:limit]
	}
	for i := range candidates {
		candidates[i].Score = math.Round(candidates[i].Score*1000) / 1000
	}
	return candidates, true
}

func (a *OpenSearchArchive) searchPGFallback(ctx context.Context, in RelatedMeetingSearchInput, cfg db.AgentMemoryConfig, limit int) []RelatedMeetingHit {
	metas, err := a.store.ListMeetingArchiveMeta(ctx, "", 200)
	if err != nil || len(metas) == 0 {
		return nil
	}
	qBigrams := extractBigrams(in.Title + " " + in.TopicLabel + " " + truncateRunes(in.QueryText, 400))
	if len(qBigrams) == 0 {
		return nil
	}
	out := make([]RelatedMeetingHit, 0, limit)
	for _, m := range metas {
		if !m.RecallAllowed || (in.CurrentMeetingID > 0 && m.MeetingID == in.CurrentMeetingID) {
			continue
		}
		var tid int64
		if m.TopicID != nil {
			tid = *m.TopicID
		}
		okCollab, reason := checkCollaborationAccess(in, m.DeptName, tid, m.TopicLabel, m.AttendeeOpenIDs, cfg)
		if !okCollab {
			continue
		}
		docText := m.Title + " " + m.TopicLabel + " " + m.SummaryText + " " + strings.Join(m.KeyDecisions, " ")
		sim := bigramJaccard(qBigrams, extractBigrams(docText))
		if sim < 0.06 {
			continue
		}
		out = append(out, RelatedMeetingHit{
			MeetingID:       m.MeetingID,
			MeetingNo:       m.MeetingNo,
			Title:           m.Title,
			DeptName:        m.DeptName,
			TopicLabel:      m.TopicLabel,
			MeetingDate:     m.MeetingDate,
			Score:           math.Round(sim*1000) / 1000,
			SummaryText:     m.SummaryText,
			KeyDecisions:    m.KeyDecisions,
			MatchedSnippets: []string{truncateRunes(m.SummaryText, 200)},
			SourceEngine:    "pg_fallback",
			MatchReason:     reason,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

// checkCollaborationAccess 防高管/行政单人串台的智能协作隔离：
// 满足以下之一放行：同部门 OR 同关联事项 OR 共同参会人达到重叠门槛（>= MinOverlapHumans 且重叠率 >= MinOverlapRatio）
func checkCollaborationAccess(in RelatedMeetingSearchInput, docDept string, docTopicID int64, docTopicLabel string, docAttendees []string, cfg db.AgentMemoryConfig) (bool, string) {
	// 管理后台演练/试搜模式（无当前会议上下文时允许管理员检索所有 recall_allowed=true）
	if in.CurrentMeetingID == 0 && strings.TrimSpace(in.DeptName) == "" && len(in.AttendeeOpenIDs) == 0 {
		return true, "管理员全局试搜（已过滤保密会）"
	}
	if in.TopicID != nil && *in.TopicID > 0 && docTopicID == *in.TopicID {
		return true, "同关联事项"
	}
	if t := strings.TrimSpace(in.TopicLabel); t != "" && t != "无" && strings.EqualFold(t, strings.TrimSpace(docTopicLabel)) {
		return true, "同关联事项"
	}
	if d := strings.TrimSpace(in.DeptName); d != "" && strings.EqualFold(d, strings.TrimSpace(docDept)) {
		return true, "同归属部门"
	}
	if len(in.AttendeeOpenIDs) > 0 && len(docAttendees) > 0 {
		set := make(map[string]bool, len(in.AttendeeOpenIDs))
		for _, id := range in.AttendeeOpenIDs {
			if s := strings.TrimSpace(id); s != "" {
				set[s] = true
			}
		}
		overlap := 0
		for _, id := range docAttendees {
			if set[strings.TrimSpace(id)] {
				overlap++
			}
		}
		minBase := len(set)
		if len(docAttendees) < minBase {
			minBase = len(docAttendees)
		}
		ratio := 0.0
		if minBase > 0 {
			ratio = float64(overlap) / float64(minBase)
		}
		if overlap >= cfg.ArchiveMinOverlapHumans && ratio >= cfg.ArchiveMinOverlapRatio {
			return true, fmt.Sprintf("跨部门协作（共同参会 %d 人 / 重叠 %.0f%%）", overlap, ratio*100)
		}
	}
	return false, ""
}

func splitTextChunks(text string, chunkRunes, overlapRunes, maxChunks int) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	runes := []rune(text)
	if len(runes) <= chunkRunes {
		return []string{text}
	}
	step := chunkRunes - overlapRunes
	if step < 100 {
		step = 100
	}
	out := make([]string, 0, minInt(maxChunks, len(runes)/step+1))
	for start := 0; start < len(runes) && len(out) < maxChunks; start += step {
		end := start + chunkRunes
		if end > len(runes) {
			end = len(runes)
		}
		seg := strings.TrimSpace(string(runes[start:end]))
		if seg != "" {
			out = append(out, seg)
		}
		if end == len(runes) {
			break
		}
	}
	return out
}

func chunkContainsAny(text string, needles []string) bool {
	if text == "" || len(needles) == 0 {
		return false
	}
	for _, n := range needles {
		n = strings.TrimSpace(n)
		if n != "" && strings.Contains(text, n) {
			return true
		}
	}
	return false
}

func truncateRunes(s string, maxLen int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= maxLen {
		return string(r)
	}
	return string(r[:maxLen]) + "…"
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
