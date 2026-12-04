package worker

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"meeting-elf-core/internal/db"
)

const (
	PipelineCfgCacheKey  = "meeting_elf:qc:pipeline_cfg"
	RuntimeFeishuQPSKey  = "meeting_elf:qc:runtime_feishu_qps"
)

type NodePos struct {
	X int `json:"x"`
	Y int `json:"y"`
}

type TriggerNodeCfg struct {
	PollSec        int `json:"pollSec"`
	SweepSec       int `json:"sweepSec"`
	OvertimeHours  int `json:"overtimeHours"`
	WaitSummarySec int `json:"waitSummarySec"`
}

type WorkerPoolNodeCfg struct {
	StandbyPods  int `json:"standbyPods"`
	HPAMaxPods   int `json:"hpaMaxPods"`
	SlotsPerPod  int `json:"slotsPerPod"`
	ShadowPerPod int `json:"shadowPerPod"`
}

type FeishuLimiterNodeCfg struct {
	FeishuQPS  int  `json:"feishuQps"`
	RetryMax   int  `json:"retryMax"`
	DualSource bool `json:"dualSource"`
}

type HardGateNodeCfg struct {
	MinMinutes int `json:"minMinutes"`
	MinHumans  int `json:"minHumans"`
	MinChars   int `json:"minChars"`
}

type PrimaryAINodeCfg struct {
	AIPods         int  `json:"aiPods"`
	LLMConcurrency int  `json:"llmConcurrency"`
	AvgSec         int  `json:"avgSec"`
	AutoRetry429   bool `json:"autoRetry429"`
}

type FeishuPushNodeCfg struct {
	PushAllAttendees  bool `json:"pushAllAttendees"`
	IncludeMinutesBtn bool `json:"includeMinutesBtn"`
	AllowRecall       bool `json:"allowRecall"`
}

type JudgeAgentCfg struct {
	Enabled    bool   `json:"enabled"`
	Label      string `json:"label"`
	Model      string `json:"model"`
	Pods       int    `json:"pods"`
	TimeoutSec int    `json:"timeoutSec"`
}

type JudgesCfg struct {
	Hermes JudgeAgentCfg `json:"hermes"`
	Kimi   JudgeAgentCfg `json:"kimi"`
	Qwen   JudgeAgentCfg `json:"qwen"`
}

type TribunalNodeCfg struct {
	Enabled        bool   `json:"enabled"`
	Mode           string `json:"mode"`           // async_audit | sync_gate
	Quorum         int    `json:"quorum"`         // 2 (2/3 多数) | 3 (3/3 全票)
	MaxScoreDiff   int    `json:"maxScoreDiff"`   // 单裁判与主检分差 <= 此值记赞成
	SyncTimeoutSec int    `json:"syncTimeoutSec"` // 同步门禁模式最长等待秒数
	OnDispute      string `json:"onDispute"`      // flag_review | median_calibrate | block_push
}

type PipelineConfig struct {
	Version       string               `json:"version"`
	UpdatedBy     string               `json:"updatedBy,omitempty"`
	UpdatedAt     string               `json:"updatedAt,omitempty"`
	Trigger       TriggerNodeCfg       `json:"trigger"`
	WorkerPool    WorkerPoolNodeCfg    `json:"workerPool"`
	FeishuLimiter FeishuLimiterNodeCfg `json:"feishuLimiter"`
	HardGate      HardGateNodeCfg      `json:"hardGate"`
	PrimaryAI     PrimaryAINodeCfg     `json:"primaryAI"`
	FeishuPush    FeishuPushNodeCfg    `json:"feishuPush"`
	Judges        JudgesCfg            `json:"judges"`
	Tribunal      TribunalNodeCfg      `json:"tribunal"`
	NodePositions map[string]NodePos   `json:"nodePositions"`
}

type JudgeVote struct {
	Agent     string `json:"agent"`
	Label     string `json:"label"`
	Model     string `json:"model"`
	Status    string `json:"status"` // EVALUATED | INSUFFICIENT | ERROR | DISABLED
	Total     *int   `json:"total"`
	Grade     string `json:"grade"`
	Diff      *int   `json:"diff"`
	Vote      string `json:"vote"` // APPROVE | CHALLENGE | ABSTAIN
	Reason    string `json:"reason"`
	LatencyMs int    `json:"latencyMs"`
}

type TribunalVerdict struct {
	Enabled        bool        `json:"enabled"`
	Mode           string      `json:"mode"`
	Status         string      `json:"status"` // CONSENSUS_APPROVED | CONSENSUS_DISPUTED | SPLIT_DECISION | SKIPPED
	VerdictLabel   string      `json:"verdictLabel"`
	ApproveVotes   int         `json:"approveVotes"`
	ChallengeVotes int         `json:"challengeVotes"`
	AbstainVotes   int         `json:"abstainVotes"`
	Quorum         int         `json:"quorum"`
	MaxScoreDiff   int         `json:"maxScoreDiff"`
	PrimaryTotal   int         `json:"primaryTotal"`
	PrimaryGrade   string      `json:"primaryGrade"`
	MedianTotal    int         `json:"medianTotal"`
	MedianGrade    string      `json:"medianGrade"`
	Calibrated     bool        `json:"calibrated"`
	PushBlocked    bool        `json:"pushBlocked"`
	OnDispute      string      `json:"onDispute"`
	Votes          []JudgeVote `json:"votes"`
	DecidedAt      string      `json:"decidedAt"`
}

func DefaultPipelineConfig() PipelineConfig {
	// 采用用户确认的 S 型 3 行清晰排版：
	// 第 1 行（左 -> 右）：散会触发器 -> 静默热备调度池 -> 飞书拉取限流阀 -> 硬过滤门控
	// 第 2 行（右 -> 左）：全员飞书卡片推送 <- 三裁判投票仲裁 <- A 组主检 AI 引擎
	// 第 3 行（三裁判并行）：B 组 Hermes 裁判 | D 组 Kimi 裁判 | C 组 Qwen4-Max 裁判
	return PipelineConfig{
		Version: "v2.4-tribunal-dag",
		Trigger: TriggerNodeCfg{
			PollSec:        2,
			SweepSec:       45,
			OvertimeHours:  4,
			WaitSummarySec: 180,
		},
		WorkerPool: WorkerPoolNodeCfg{
			StandbyPods:  6,
			HPAMaxPods:   12,
			SlotsPerPod:  10,
			ShadowPerPod: 4,
		},
		FeishuLimiter: FeishuLimiterNodeCfg{
			FeishuQPS:  25,
			RetryMax:   3,
			DualSource: true,
		},
		HardGate: HardGateNodeCfg{
			MinMinutes: 5,
			MinHumans:  2,
			MinChars:   150,
		},
		PrimaryAI: PrimaryAINodeCfg{
			AIPods:         6,
			LLMConcurrency: 20,
			AvgSec:         42,
			AutoRetry429:   true,
		},
		FeishuPush: FeishuPushNodeCfg{
			PushAllAttendees:  true,
			IncludeMinutesBtn: true,
			AllowRecall:       true,
		},
		Judges: JudgesCfg{
			Hermes: JudgeAgentCfg{Enabled: true, Label: "民主裁判 1 · 执行严审席", Model: "deepseek-v4.1-flash-1017", Pods: 1, TimeoutSec: 90},
			Kimi:   JudgeAgentCfg{Enabled: true, Label: "民主裁判 2 · 效率事实席", Model: "deepseek-v4.1-flash-1017", Pods: 1, TimeoutSec: 90},
			Qwen:   JudgeAgentCfg{Enabled: true, Label: "民主裁判 3 · 客观平衡席", Model: "deepseek-v4.1-flash-1017", Pods: 1, TimeoutSec: 90},
		},
		Tribunal: TribunalNodeCfg{
			Enabled:        true,
			Mode:           "async_audit",
			Quorum:         2,
			MaxScoreDiff:   3,
			SyncTimeoutSec: 90,
			OnDispute:      "flag_review",
		},
		NodePositions: map[string]NodePos{
			"trigger":      {X: 24, Y: 28},
			"worker_pool":  {X: 244, Y: 24},
			"feishu_fetch": {X: 476, Y: 28},
			"hard_gate":    {X: 696, Y: 28},
			"feishu_push":  {X: 24, Y: 206},
			"tribunal":     {X: 286, Y: 202},
			"ai_primary":   {X: 590, Y: 206},
			"judge_hermes": {X: 168, Y: 386},
			"judge_kimi":   {X: 416, Y: 386},
			"judge_qwen":   {X: 664, Y: 386},
		},
	}
}

func sanitizePipelineConfig(in PipelineConfig) PipelineConfig {
	def := DefaultPipelineConfig()
	if in.Version == "" {
		in.Version = def.Version
	}
	clamp := func(v, lo, hi, fb int) int {
		if v == 0 {
			return fb
		}
		if v < lo {
			return lo
		}
		if v > hi {
			return hi
		}
		return v
	}
	in.Trigger.PollSec = clamp(in.Trigger.PollSec, 1, 15, def.Trigger.PollSec)
	in.Trigger.SweepSec = clamp(in.Trigger.SweepSec, 15, 180, def.Trigger.SweepSec)
	in.Trigger.OvertimeHours = clamp(in.Trigger.OvertimeHours, 1, 12, def.Trigger.OvertimeHours)
	in.Trigger.WaitSummarySec = clamp(in.Trigger.WaitSummarySec, 30, 360, def.Trigger.WaitSummarySec)

	in.WorkerPool.StandbyPods = clamp(in.WorkerPool.StandbyPods, 1, 16, def.WorkerPool.StandbyPods)
	in.WorkerPool.HPAMaxPods = clamp(in.WorkerPool.HPAMaxPods, in.WorkerPool.StandbyPods, 24, def.WorkerPool.HPAMaxPods)
	in.WorkerPool.SlotsPerPod = clamp(in.WorkerPool.SlotsPerPod, 2, 30, def.WorkerPool.SlotsPerPod)
	in.WorkerPool.ShadowPerPod = clamp(in.WorkerPool.ShadowPerPod, 1, 12, def.WorkerPool.ShadowPerPod)

	in.FeishuLimiter.FeishuQPS = clamp(in.FeishuLimiter.FeishuQPS, 5, 60, def.FeishuLimiter.FeishuQPS)
	in.FeishuLimiter.RetryMax = clamp(in.FeishuLimiter.RetryMax, 1, 5, def.FeishuLimiter.RetryMax)

	in.HardGate.MinMinutes = clamp(in.HardGate.MinMinutes, 1, 30, def.HardGate.MinMinutes)
	in.HardGate.MinHumans = clamp(in.HardGate.MinHumans, 1, 10, def.HardGate.MinHumans)
	in.HardGate.MinChars = clamp(in.HardGate.MinChars, 50, 600, def.HardGate.MinChars)

	in.PrimaryAI.AIPods = clamp(in.PrimaryAI.AIPods, 1, 16, def.PrimaryAI.AIPods)
	in.PrimaryAI.LLMConcurrency = clamp(in.PrimaryAI.LLMConcurrency, 5, 50, def.PrimaryAI.LLMConcurrency)
	in.PrimaryAI.AvgSec = clamp(in.PrimaryAI.AvgSec, 5, 60, def.PrimaryAI.AvgSec)

	if in.Judges.Hermes.Label == "" {
		in.Judges.Hermes = def.Judges.Hermes
	} else {
		in.Judges.Hermes.Pods = clamp(in.Judges.Hermes.Pods, 1, 6, def.Judges.Hermes.Pods)
		in.Judges.Hermes.TimeoutSec = clamp(in.Judges.Hermes.TimeoutSec, 30, 360, def.Judges.Hermes.TimeoutSec)
	}
	if in.Judges.Kimi.Label == "" {
		in.Judges.Kimi = def.Judges.Kimi
	} else {
		in.Judges.Kimi.Pods = clamp(in.Judges.Kimi.Pods, 1, 6, def.Judges.Kimi.Pods)
		in.Judges.Kimi.TimeoutSec = clamp(in.Judges.Kimi.TimeoutSec, 30, 300, def.Judges.Kimi.TimeoutSec)
	}
	if in.Judges.Qwen.Label == "" {
		in.Judges.Qwen = def.Judges.Qwen
	} else {
		in.Judges.Qwen.Pods = clamp(in.Judges.Qwen.Pods, 1, 6, def.Judges.Qwen.Pods)
		in.Judges.Qwen.TimeoutSec = clamp(in.Judges.Qwen.TimeoutSec, 30, 300, def.Judges.Qwen.TimeoutSec)
	}

	if in.Tribunal.Mode != "sync_gate" {
		in.Tribunal.Mode = "async_audit"
	}
	in.Tribunal.Quorum = clamp(in.Tribunal.Quorum, 1, 3, def.Tribunal.Quorum)
	in.Tribunal.MaxScoreDiff = clamp(in.Tribunal.MaxScoreDiff, 1, 8, def.Tribunal.MaxScoreDiff)
	in.Tribunal.SyncTimeoutSec = clamp(in.Tribunal.SyncTimeoutSec, 30, 240, def.Tribunal.SyncTimeoutSec)
	if in.Tribunal.OnDispute != "median_calibrate" && in.Tribunal.OnDispute != "block_push" {
		in.Tribunal.OnDispute = "flag_review"
	}
	if len(in.NodePositions) == 0 {
		in.NodePositions = def.NodePositions
	} else {
		for k, pos := range def.NodePositions {
			if _, ok := in.NodePositions[k]; !ok {
				in.NodePositions[k] = pos
			}
		}
	}
	return in
}

func (w *QCWorker) GetPipelineConfig(ctx context.Context) PipelineConfig {
	if w.rdb != nil {
		if raw, err := w.rdb.Get(ctx, PipelineCfgCacheKey).Bytes(); err == nil && len(raw) > 0 {
			var cfg PipelineConfig
			if json.Unmarshal(raw, &cfg) == nil {
				return sanitizePipelineConfig(cfg)
			}
		}
	}
	if w.store != nil && w.store.Pool != nil {
		if raw, err := w.store.GetPipelineConfigRaw(ctx); err == nil && len(raw) > 0 {
			var cfg PipelineConfig
			if json.Unmarshal(raw, &cfg) == nil {
				cfg = sanitizePipelineConfig(cfg)
				if w.rdb != nil {
					if b, mErr := json.Marshal(cfg); mErr == nil {
						_ = w.rdb.Set(ctx, PipelineCfgCacheKey, b, 15*time.Second).Err()
					}
				}
				return cfg
			}
		}
	}
	return DefaultPipelineConfig()
}

func (w *QCWorker) SavePipelineConfig(ctx context.Context, in PipelineConfig, actor string) (PipelineConfig, map[string]any, error) {
	cfg := sanitizePipelineConfig(in)
	cfg.UpdatedBy = actor
	cfg.UpdatedAt = time.Now().In(time.FixedZone("Asia/Shanghai", 8*3600)).Format("2006-01-02 15:04:05")
	b, err := json.Marshal(cfg)
	if err != nil {
		return cfg, nil, err
	}
	if w.store != nil && w.store.Pool != nil {
		if err := w.store.SavePipelineConfigRaw(ctx, b, actor); err != nil {
			return cfg, nil, err
		}
	}
	if w.rdb != nil {
		_ = w.rdb.Set(ctx, PipelineCfgCacheKey, b, 15*time.Second).Err()
		_ = w.rdb.Set(ctx, RuntimeFeishuQPSKey, strconv.Itoa(cfg.FeishuLimiter.FeishuQPS), 24*time.Hour).Err()
	}
	scaleInfo := w.ApplyK8sReplicas(ctx, cfg)
	return cfg, scaleInfo, nil
}

// ApplyK8sReplicas 使用命名空间内最小权限 ServiceAccount 热更新 K8s Deployment 副本数与 HPA 区间
func (w *QCWorker) ApplyK8sReplicas(ctx context.Context, cfg PipelineConfig) map[string]any {
	tokenBytes, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/token")
	if err != nil || len(tokenBytes) == 0 {
		return map[string]any{"inCluster": false, "message": "非集群内环境，已写入 Redis 热更新"}
	}
	caBytes, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/ca.crt")
	if err != nil {
		return map[string]any{"inCluster": false, "message": "未读取到集群 CA"}
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(caBytes)
	k8sClient := &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{RootCAs: pool},
		},
	}
	token := strings.TrimSpace(string(tokenBytes))
	host := os.Getenv("KUBERNETES_SERVICE_HOST")
	port := os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" || port == "" {
		return map[string]any{"inCluster": false}
	}
	baseURL := fmt.Sprintf("https://%s:%s", host, port)
	ns := "meeting-elf"
	if b, nErr := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace"); nErr == nil && strings.TrimSpace(string(b)) != "" {
		ns = strings.TrimSpace(string(b))
	}

	patchJSON := func(apiPath string, body map[string]any) error {
		jb, _ := json.Marshal(body)
		req, rErr := http.NewRequestWithContext(ctx, http.MethodPatch, baseURL+apiPath, bytes.NewReader(jb))
		if rErr != nil {
			return rErr
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/strategic-merge-patch+json")
		resp, dErr := k8sClient.Do(req)
		if dErr != nil {
			return dErr
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return fmt.Errorf("http %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
		}
		return nil
	}

	applied := map[string]string{}
	targets := []struct {
		name     string
		replicas int
	}{
		{"meeting-elf-worker", cfg.WorkerPool.StandbyPods},
		{"meeting-elf-ai", cfg.PrimaryAI.AIPods},
		{"meeting-elf-ai-hermes", cfg.Judges.Hermes.Pods},
		{"meeting-elf-ai-kimi", cfg.Judges.Kimi.Pods},
		{"meeting-elf-ai-qwen", cfg.Judges.Qwen.Pods},
	}
	for _, t := range targets {
		if pErr := patchJSON(fmt.Sprintf("/apis/apps/v1/namespaces/%s/deployments/%s/scale", ns, t.name), map[string]any{
			"spec": map[string]any{"replicas": t.replicas},
		}); pErr != nil {
			applied[t.name] = "skip: " + pErr.Error()
		} else {
			applied[t.name] = fmt.Sprintf("replicas=%d", t.replicas)
		}
	}
	// 同步更新 HPA 上下限
	_ = patchJSON(fmt.Sprintf("/apis/autoscaling/v2/namespaces/%s/horizontalpodautoscalers/meeting-elf-worker-hpa", ns), map[string]any{
		"spec": map[string]any{"minReplicas": cfg.WorkerPool.StandbyPods, "maxReplicas": cfg.WorkerPool.HPAMaxPods},
	})
	_ = patchJSON(fmt.Sprintf("/apis/autoscaling/v2/namespaces/%s/horizontalpodautoscalers/meeting-elf-ai-hpa", ns), map[string]any{
		"spec": map[string]any{"minReplicas": cfg.PrimaryAI.AIPods, "maxReplicas": maxIntLocal(cfg.PrimaryAI.AIPods, cfg.WorkerPool.HPAMaxPods)},
	})
	return map[string]any{"inCluster": true, "scaled": applied}
}

func maxIntLocal(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func gradeForScore(total int) string {
	if total >= 24 {
		return "优秀"
	}
	if total >= 18 {
		return "良好"
	}
	return "待改进"
}

// RunTribunalVoting 并行调度 3 个独立裁判 Agent（B 组 Hermes、D 组 Kimi K3.1 Pro、C 组 Qwen4-Max）
// 对主检 A 组评分进行独立对照打分，并按投票制（2/3 或 3/3 多数）输出最终仲裁结论并落库。
func (w *QCWorker) RunTribunalVoting(
	ctx context.Context,
	meetingID, qcID int64,
	idemKey string,
	aiReq, baseline map[string]any,
	pCfg PipelineConfig,
) TribunalVerdict {
	shLoc := time.FixedZone("Asia/Shanghai", 8*3600)
	baseDet, _ := baseline["deterministic_result"].(map[string]any)
	baseTotalPtr := optInt(baseDet, "total_score")
	baseGradePtr := optStr(baseDet, "grade")
	baseTypePtr := optStr(baseline, "meeting_type")
	primaryTotal := 0
	if baseTotalPtr != nil {
		primaryTotal = *baseTotalPtr
	}
	primaryGrade := ""
	if baseGradePtr != nil {
		primaryGrade = *baseGradePtr
	}

	verdict := TribunalVerdict{
		Enabled:      pCfg.Tribunal.Enabled,
		Mode:         pCfg.Tribunal.Mode,
		Status:       "SKIPPED",
		VerdictLabel: "未启用三裁判投票",
		Quorum:       pCfg.Tribunal.Quorum,
		MaxScoreDiff: pCfg.Tribunal.MaxScoreDiff,
		PrimaryTotal: primaryTotal,
		PrimaryGrade: primaryGrade,
		MedianTotal:  primaryTotal,
		MedianGrade:  primaryGrade,
		OnDispute:    pCfg.Tribunal.OnDispute,
		Votes:        []JudgeVote{},
		DecidedAt:    time.Now().In(shLoc).Format("2006-01-02 15:04:05"),
	}
	if !pCfg.Tribunal.Enabled {
		return verdict
	}

	type judgeSpec struct {
		agentKey string
		nodeID   string
		abGroup  string
		url      string
		cfg      JudgeAgentCfg
	}
	specs := []judgeSpec{
		{agentKey: "judge1", nodeID: "judge_hermes", abGroup: w.cfg.AIShadowGroup, url: w.cfg.AIShadowURL, cfg: pCfg.Judges.Hermes},
		{agentKey: "judge2", nodeID: "judge_kimi", abGroup: w.cfg.AIGroupDGroup, url: w.cfg.AIGroupDURL, cfg: pCfg.Judges.Kimi},
		{agentKey: "judge3", nodeID: "judge_qwen", abGroup: w.cfg.AIGroupCGroup, url: w.cfg.AIGroupCURL, cfg: pCfg.Judges.Qwen},
	}

	if meetingID > 0 {
		w.updateJobNode(ctx, meetingID, "tribunal", "running", "正在汇总三位裁判 Agent 并行投票结果…", "投票中", w.cfg.PodName, 0, "三裁判并行投票仲裁中")
	}

	votes := make([]JudgeVote, len(specs))
	var wg sync.WaitGroup
	for idx, sp := range specs {
		if !sp.cfg.Enabled || sp.url == "" {
			votes[idx] = JudgeVote{
				Agent:  sp.agentKey,
				Label:  sp.cfg.Label,
				Model:  sp.cfg.Model,
				Status: "DISABLED",
				Vote:   "ABSTAIN",
				Reason: "已在编排器关闭或未配置服务地址",
			}
			continue
		}
		if meetingID > 0 {
			w.updateJobNode(ctx, meetingID, sp.nodeID, "running", fmt.Sprintf("%s 正在独立复审评分…", sp.cfg.Label), "评审中", "", 0, "")
		}
		wg.Add(1)
		go func(i int, s judgeSpec) {
			defer wg.Done()
			defer func() {
				if r := recover(); r != nil {
					log.Printf("[tribunal] judge=%s panic: %v", s.agentKey, r)
				}
			}()
			w.shadowSem <- struct{}{}
			w.shadowBusy.Add(1)
			defer func() {
				w.shadowBusy.Add(-1)
				<-w.shadowSem
			}()

			timeout := time.Duration(s.cfg.TimeoutSec) * time.Second
			if timeout <= 0 {
				timeout = 150 * time.Second
			}
			jCtx, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()

			started := time.Now()
			mTitle := ""
			if mt, ok := aiReq["meeting"].(map[string]any); ok {
				mTitle, _ = mt["title"].(string)
			}
			mText := ""
			if tr, ok := aiReq["transcript"].(map[string]any); ok {
				mText, _ = tr["raw_text"].(string)
			}
			judgePayload := w.EnrichAgentPayload(jCtx, s.agentKey, aiReq, mTitle, mText)
			resp, callErr := w.callEngine(jCtx, w.shadowHTTP, s.url, judgePayload)
			elapsed := int(time.Since(started).Milliseconds())

			jv := JudgeVote{
				Agent:     s.agentKey,
				Label:     s.cfg.Label,
				Model:     s.cfg.Model,
				LatencyMs: elapsed,
			}

			var (
				status, mType, grade, model, errMsg *string
				total, doubtful                     *int
				verifiedRate                        *float64
				pTok, cTok                          int
				respJSON                            []byte
			)
			latency := elapsed
			if callErr != nil {
				e := callErr.Error()
				errMsg = &e
				st := "ERROR"
				status = &st
				jv.Status = "ERROR"
				jv.Vote = "ABSTAIN"
				jv.Reason = "调用超时或异常：" + e
				respJSON = []byte("null")
			} else {
				det, _ := resp["deterministic_result"].(map[string]any)
				tel, _ := resp["telemetry"].(map[string]any)
				status = optStr(resp, "status")
				mType = optStr(resp, "meeting_type")
				total = optInt(det, "total_score")
				grade = optStr(det, "grade")
				doubtful = optInt(det, "doubtful_count")
				model = optStr(tel, "model_name")
				if v, ok := tel["quote_verified_rate"].(float64); ok {
					verifiedRate = &v
				}
				pTok = intField(tel, "prompt_tokens")
				cTok = intField(tel, "completion_tokens")
				if l := intField(tel, "latency_ms"); l > 0 {
					latency = l
					jv.LatencyMs = l
				}
				if model != nil && *model != "" {
					jv.Model = *model
				}
				errMsg = optStr(resp, "insufficient_reason")
				respJSON, _ = json.Marshal(resp)

				if status != nil {
					jv.Status = *status
				}
				if total != nil && (status == nil || *status == "EVALUATED") {
					jv.Total = total
					if grade != nil {
						jv.Grade = *grade
					}
					diff := int(math.Abs(float64(*total - primaryTotal)))
					jv.Diff = &diff
					gradeMatch := jv.Grade == primaryGrade
					if diff <= pCfg.Tribunal.MaxScoreDiff && (gradeMatch || diff <= 2) {
						jv.Vote = "APPROVE"
						jv.Reason = fmt.Sprintf("独立评 %d 分（%s），与主引擎分差仅 %d 分，判定合理", *total, jv.Grade, diff)
					} else {
						jv.Vote = "CHALLENGE"
						jv.Reason = fmt.Sprintf("独立评 %d 分（%s），与主引擎（%d 分/%s）偏差 %d 分，提出质疑", *total, jv.Grade, primaryTotal, primaryGrade, diff)
					}
				} else {
					jv.Vote = "ABSTAIN"
					jv.Reason = "裁判返回非有效评分状态，自动弃权"
				}
			}
			votes[i] = jv
			if meetingID > 0 {
				nodeSt := "passed"
				nodeBadge := jv.Vote
				if jv.Status == "ERROR" {
					nodeSt = "error"
					nodeBadge = "异常"
				} else if jv.Total != nil {
					if jv.Vote == "APPROVE" {
						nodeBadge = fmt.Sprintf("赞成 %d分", *jv.Total)
					} else if jv.Vote == "CHALLENGE" {
						nodeBadge = fmt.Sprintf("质疑 %d分", *jv.Total)
					} else {
						nodeBadge = fmt.Sprintf("%d分", *jv.Total)
					}
				}
				judgePod := ""
				if resp != nil {
					if tel, ok := resp["telemetry"].(map[string]any); ok {
						judgePod = strField(tel, "pod_name")
					}
				}
				w.updateJobNode(context.Background(), meetingID, s.nodeID, nodeSt, jv.Reason, nodeBadge, judgePod, int64(jv.LatencyMs), "")
			}

			// 同步写入 qc_ab_runs，完整沉淀三裁判跑批明细
			if w.store != nil && w.store.Pool != nil {
				dbCtx, dbCancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer dbCancel()
				_, _ = w.store.Pool.Exec(dbCtx, `
					INSERT INTO qc_ab_runs (
						meeting_id, idempotency_key, ab_group, status, meeting_type, total_score, grade,
						baseline_total, baseline_grade, baseline_meeting_type, doubtful_count, quote_verified_rate,
						model_name, prompt_tokens, completion_tokens, latency_ms, error_message, response
					) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)
				`, meetingID, idemKey, s.abGroup, status, mType, total, grade,
					baseTotalPtr, baseGradePtr, baseTypePtr, doubtful, verifiedRate,
					model, pTok, cTok, latency, errMsg, string(respJSON))
			}
		}(idx, sp)
	}
	wg.Wait()

	// 汇总 3 裁判投票与中位数
	scorePool := []int{primaryTotal}
	for _, v := range votes {
		switch v.Vote {
		case "APPROVE":
			verdict.ApproveVotes++
		case "CHALLENGE":
			verdict.ChallengeVotes++
		default:
			verdict.AbstainVotes++
		}
		if v.Total != nil {
			scorePool = append(scorePool, *v.Total)
		}
	}
	sort.Ints(scorePool)
	if len(scorePool) > 0 {
		mid := len(scorePool) / 2
		if len(scorePool)%2 == 1 {
			verdict.MedianTotal = scorePool[mid]
		} else {
			verdict.MedianTotal = int(math.Round(float64(scorePool[mid-1]+scorePool[mid]) / 2.0))
		}
		verdict.MedianGrade = gradeForScore(verdict.MedianTotal)
	}

	verdict.Votes = votes
	verdict.DecidedAt = time.Now().In(shLoc).Format("2006-01-02 15:04:05")

	if verdict.ApproveVotes >= pCfg.Tribunal.Quorum {
		verdict.Status = "CONSENSUS_APPROVED"
		verdict.VerdictLabel = fmt.Sprintf("投票通过（%d/3 赞成主引擎合理）", verdict.ApproveVotes)
	} else if verdict.ChallengeVotes >= pCfg.Tribunal.Quorum {
		verdict.Status = "CONSENSUS_DISPUTED"
		verdict.VerdictLabel = fmt.Sprintf("触发争议（%d/3 裁判质疑偏差 · 建议复核）", verdict.ChallengeVotes)
	} else {
		verdict.Status = "SPLIT_DECISION"
		verdict.VerdictLabel = fmt.Sprintf("票数分歧（赞成 %d / 质疑 %d / 弃权 %d）", verdict.ApproveVotes, verdict.ChallengeVotes, verdict.AbstainVotes)
	}

	if meetingID > 0 {
		tSt := "passed"
		tBadge := fmt.Sprintf("赞成 %d/3", verdict.ApproveVotes)
		if verdict.Status == "CONSENSUS_DISPUTED" {
			tSt = "blocked"
			tBadge = fmt.Sprintf("争议 %d/3", verdict.ChallengeVotes)
		}
		w.updateJobNode(context.Background(), meetingID, "tribunal", tSt, verdict.VerdictLabel, tBadge, w.cfg.PodName, 0, "")
	}

	if qcID > 0 && w.store != nil && w.store.Pool != nil {
		dbCtx, dbCancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer dbCancel()
		if tb, err := json.Marshal(verdict); err == nil {
			_ = w.store.UpdateQCTribunalResult(dbCtx, qcID, tb)
		}
		w.store.RecordTaskRun(dbCtx, meetingID, "tribunal", 1, "tribunal_vote", "success", verdict.VerdictLabel, 0)
	}
	return verdict
}

// RunLiveTribunalTest 支持在流水线编排器一键对真实已质检会议（默认最新一场）发起真实三裁判投票实测
func (w *QCWorker) RunLiveTribunalTest(ctx context.Context, targetQCID int64) (map[string]any, error) {
	if w.store == nil || w.store.Pool == nil {
		return nil, fmt.Errorf("数据库未就绪")
	}
	var (
		qcID, meetingID int64
		title, topicLabel, deptName, orgName, attMode, mType, sourceMode string
		plannedMins, actualMins, hInv, hAtt, primaryTotal                int
		primaryGrade, rawText, verbatimText                              string
		parasRaw, metaRaw                                                []byte
	)
	query := `
		SELECT q.id, q.meeting_id, m.title, q.topic_label_snapshot, q.dept_snapshot_name,
		       m.organizer_name, m.attendance_mode, COALESCE(q.meeting_type,'专题会'),
		       GREATEST(EXTRACT(EPOCH FROM (m.planned_end_at - m.planned_start_at))::int / 60, 15),
		       COALESCE(m.actual_duration_mins, 30), m.human_invited_count, m.human_attended_count,
		       COALESCE(q.ai_total, 0), COALESCE(q.ai_grade, '良好'),
		       COALESCE(t.source_mode, 'summary_only'), COALESCE(t.raw_text, ''), COALESCE(t.verbatim_text, ''),
		       COALESCE(t.paragraphs, '[]'::jsonb), COALESCE(t.structured_meta, '{}'::jsonb)
		FROM qc_records q
		JOIN meetings m ON m.id = q.meeting_id
		LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
		WHERE q.is_latest = TRUE AND q.status IN ('已质检', '复核中', '已改判')
	`
	var err error
	if targetQCID > 0 {
		err = w.store.Pool.QueryRow(ctx, query+` AND q.id = $1 LIMIT 1`, targetQCID).Scan(
			&qcID, &meetingID, &title, &topicLabel, &deptName,
			&orgName, &attMode, &mType, &plannedMins, &actualMins, &hInv, &hAtt,
			&primaryTotal, &primaryGrade, &sourceMode, &rawText, &verbatimText, &parasRaw, &metaRaw,
		)
	} else {
		err = w.store.Pool.QueryRow(ctx, query+` ORDER BY q.id DESC LIMIT 1`).Scan(
			&qcID, &meetingID, &title, &topicLabel, &deptName,
			&orgName, &attMode, &mType, &plannedMins, &actualMins, &hInv, &hAtt,
			&primaryTotal, &primaryGrade, &sourceMode, &rawText, &verbatimText, &parasRaw, &metaRaw,
		)
	}
	if err != nil {
		return nil, fmt.Errorf("未找到可用于实测的已质检会议: %w", err)
	}

	var paragraphs []map[string]any
	_ = json.Unmarshal(parasRaw, &paragraphs)
	var meta map[string]any
	_ = json.Unmarshal(metaRaw, &meta)
	speakerStats := meta["speakerStats"]
	if speakerStats == nil {
		speakerStats = []any{}
	}
	attendeeNames := meta["attendeeNames"]
	if attendeeNames == nil {
		attendeeNames = []any{}
	}

	idemKey := fmt.Sprintf("tribunal_test:%d:%d", qcID, time.Now().Unix())
	aiReq := map[string]any{
		"request_id":      fmt.Sprintf("trib_%d", time.Now().UnixNano()),
		"idempotency_key": idemKey,
		"meeting": map[string]any{
			"meeting_id":           meetingID,
			"title":                title,
			"topic_label":          topicLabel,
			"planned_minutes":      plannedMins,
			"actual_minutes":       actualMins,
			"attendance_mode":      attMode,
			"human_invited_count":  hInv,
			"human_attended_count": hAtt,
			"organizer_name":       orgName,
			"dept_name":            deptName,
		},
		"transcript": map[string]any{
			"content_hash":   idemKey,
			"source_mode":    sourceMode,
			"raw_text":       rawText,
			"verbatim_text":  verbatimText,
			"paragraphs":     paragraphs,
			"speaker_stats":  speakerStats,
			"attendee_names": attendeeNames,
		},
		"prior_context": map[string]any{
			"enabled":          false,
			"recent_summaries": []db.PriorSummary{},
		},
		"standard": map[string]any{
			"version":        "v2.2",
			"gate_min_chars": 150,
		},
	}
	baseline := map[string]any{
		"meeting_type": mType,
		"deterministic_result": map[string]any{
			"total_score": float64(primaryTotal),
			"grade":       primaryGrade,
		},
	}

	pCfg := w.GetPipelineConfig(ctx)
	pCfg.Tribunal.Enabled = true
	verdict := w.RunTribunalVoting(ctx, meetingID, qcID, idemKey, aiReq, baseline, pCfg)
	return map[string]any{
		"ok":           true,
		"qcId":         qcID,
		"meetingId":    meetingID,
		"meetingTitle": title,
		"primaryTotal": primaryTotal,
		"primaryGrade": primaryGrade,
		"verdict":      verdict,
	}, nil
}
