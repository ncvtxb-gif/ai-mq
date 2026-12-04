package worker

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// SensitiveGateInput AI 三态语义门控输入
type SensitiveGateInput struct {
	Title           string
	Transcript      string
	DeptName        string
	Visibility      string // public | private | default
	HumanCount      int
	DurationMins    int
	ManualSensitive bool
}

// SensitiveGateResult 两层三态安全门控结果
type SensitiveGateResult struct {
	Blocked           bool     `json:"blocked"`           // 是否拦截不参与质检
	SensitivityLevel  string   `json:"sensitivityLevel"`  // normal | partial_masked | sensitive | confidential
	RecallAllowed     bool     `json:"recallAllowed"`     // 归档后整场是否允许被其他会议语义召回
	Verdict           string   `json:"verdict"`           // PASS | FALSE_POSITIVE | PARTIAL_SENSITIVE | WHOLE_SENSITIVE | HARD_BLOCK
	Reason            string   `json:"reason"`            // 面向用户/流水线画布展示的判定理由
	HitKeywords       []string `json:"hitKeywords"`       // 命中的敏感词
	SensitiveSnippets []string `json:"sensitiveSnippets"` // 局部涉密片段特征词（仅 PARTIAL_SENSITIVE 时用于 OpenSearch 切片级局部遮蔽）
	UsedAI            bool     `json:"usedAi"`
	ModelName         string   `json:"modelName,omitempty"`
	LatencyMs         int64    `json:"latencyMs,omitempty"`
}

// EvaluateSensitiveGate 两层安全门控：
//   L1（0 Token 快筛）：无词直放；手动保密 / 私密日程 / 标题直中敏感词 直接整场拦截并禁止召回；
//   L2（轻量 AI 三态复核）：仅「标题正常 + 正文偶发命中敏感词」时抽取前后 ±200 字交快模型判定：
//      - FALSE_POSITIVE（正常业务提及）→ 放行质检 + 正常归档召回
//      - PARTIAL_SENSITIVE（局部几分钟涉密）→ 放行质检 + OpenSearch 仅遮蔽涉密切片
//      - WHOLE_SENSITIVE（标题伪装整场涉密）→ 拦截不质检 + 整场禁止召回
func (w *QCWorker) EvaluateSensitiveGate(ctx context.Context, in SensitiveGateInput) SensitiveGateResult {
	started := time.Now()
	pCfg := w.GetPipelineConfig(ctx)
	memCfg := w.store.GetMemoryConfig(ctx)
	minHumans := pCfg.HardGate.MinHumans
	if minHumans <= 0 {
		minHumans = 2
	}
	minMins := pCfg.HardGate.MinMinutes
	if minMins <= 0 {
		minMins = 5
	}

	// 1. 先检查非敏感类的基础硬过滤（人数 / 时长 / 临时通话）
	var basicBlock []string
	if in.HumanCount > 0 && in.HumanCount < minHumans {
		basicBlock = append(basicBlock, fmt.Sprintf("剔除会议精灵机器人后真实人类参会数 < %d（仅 %d 人，不参与质检）", minHumans, in.HumanCount))
	}
	if in.DurationMins > 0 && in.DurationMins < minMins {
		basicBlock = append(basicBlock, fmt.Sprintf("无效短会（实际时长 %d 分钟 < %d 分钟阈值）", in.DurationMins, minMins))
	}
	if casualVideoRegex.MatchString(strings.TrimSpace(in.Title)) || casualCallRegex.MatchString(strings.TrimSpace(in.Title)) {
		basicBlock = append(basicBlock, "命中默认无主题临时通话正则")
	}

	// 2. L1 显式保密标记（0 Token）
	if in.ManualSensitive {
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: "confidential",
			RecallAllowed:    false,
			Verdict:          "WHOLE_SENSITIVE",
			Reason:           "发起人开启「敏感会议手动豁免」（0-Token 快筛：整场不质检且禁止跨会语义召回）",
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}
	if strings.EqualFold(strings.TrimSpace(in.Visibility), "private") {
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: "confidential",
			RecallAllowed:    false,
			Verdict:          "WHOLE_SENSITIVE",
			Reason:           "飞书日程标记为私密（private），整场不质检且禁止跨会语义召回",
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}

	// 受限部门标记：归档时默认禁止跨会召回（但不一定阻止本场质检，除非同时命中敏感词）
	deptRestricted := false
	for _, rd := range memCfg.RestrictedDepts {
		rd = strings.TrimSpace(rd)
		if rd != "" && strings.Contains(in.DeptName, rd) {
			deptRestricted = true
			break
		}
	}

	// 3. 扫描标题与正文敏感词
	keywords := w.store.GetSensitiveKeywords(ctx)
	var titleHits []string
	var bodyHits []string
	for _, kw := range keywords {
		kw = strings.TrimSpace(kw)
		if kw == "" {
			continue
		}
		if strings.Contains(in.Title, kw) {
			titleHits = append(titleHits, kw)
		}
		if strings.Contains(in.Transcript, kw) {
			bodyHits = append(bodyHits, kw)
		}
	}

	// L1：标题直接命中敏感词 → 0 Token 直接判整场敏感
	if len(titleHits) > 0 {
		allHits := dedupStrings(append(titleHits, bodyHits...))
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: "sensitive",
			RecallAllowed:    false,
			Verdict:          "WHOLE_SENSITIVE",
			Reason:           fmt.Sprintf("会议标题命中敏感词库（%s），0-Token 快筛判定整场敏感，不质检且禁止跨会召回", strings.Join(titleHits, "、")),
			HitKeywords:      allHits,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}

	// 若命中基础硬过滤（人数/短会/临时通话）
	if len(basicBlock) > 0 {
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: boolStr(deptRestricted, "sensitive", "normal"),
			RecallAllowed:    !deptRestricted && in.HumanCount > 2,
			Verdict:          "HARD_BLOCK",
			Reason:           strings.Join(basicBlock, "；"),
			HitKeywords:      bodyHits,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}

	// L1：标题与正文均未命中敏感词 → 0 Token 直接放行（覆盖 ~90% 正常会议）
	if len(bodyHits) == 0 {
		reason := "0-Token 快筛通过（未命中敏感词与硬过滤阈值）"
		level := "normal"
		recallAllowed := true
		if deptRestricted {
			level = "sensitive"
			recallAllowed = false
			reason = fmt.Sprintf("质检放行，但归属部门「%s」属于受限保密部门，归档默认禁止跨会语义召回", in.DeptName)
		} else if in.HumanCount > 0 && in.HumanCount <= 2 {
			level = "sensitive"
			recallAllowed = false
			reason = "质检放行，但属于 ≤2 人极小范围沟通，归档默认禁止跨会语义召回"
		}
		return SensitiveGateResult{
			Blocked:          false,
			SensitivityLevel: level,
			RecallAllowed:    recallAllowed,
			Verdict:          "PASS",
			Reason:           reason,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}

	// 4. L2：标题正常，但正文偶发命中敏感词
	if !memCfg.AISensitiveGateEnabled || w.memory == nil {
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: "sensitive",
			RecallAllowed:    false,
			Verdict:          "WHOLE_SENSITIVE",
			Reason:           "命中敏感词库：" + strings.Join(bodyHits, "、"),
			HitKeywords:      bodyHits,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	}

	windows := extractKeywordWindows(in.Transcript, bodyHits, 200, 4)
	sysPrompt := `你是企业会议合规与安全门控审核员。现在有一场标题正常的企业会议，在纪要/逐字稿中偶发命中了敏感关键词。
请你结合命中词前后上下文，严格判断以下三态之一，且只输出合法 JSON：
1. "FALSE_POSITIVE"：纯属正常业务讨论中顺带提及词汇（例如“下周安排两场研发面试”“合同转法务过审”“客户来访接待”“听说人事部下周发调薪通知”），不涉及任何具体人员薪资、裁员名单、保密并购/诉讼细节。
2. "PARTIAL_SENSITIVE"：会议主体是正常业务讨论，但其中局部几分钟确实聊到了具体员工薪资/绩效/裁员/法务纠纷等敏感内容。此类会议应照常质检，仅在全文归档时把局部涉密切片遮蔽。
3. "WHOLE_SENSITIVE"：虽然标题伪装成普通沟通，但实质上整场会议就是在讨论薪酬定级、裁员辞退、核心并购、内部审计/舞弊调查或高管机密事项。

输出 JSON 格式：
{"verdict":"FALSE_POSITIVE|PARTIAL_SENSITIVE|WHOLE_SENSITIVE","reason":"一句话清晰说明判定依据（不超过60字）","sensitive_snippets":["若为PARTIAL_SENSITIVE，列出需要遮蔽的1-3个简短关键原词或短句，否则为空数组"]}`

	userPrompt := fmt.Sprintf("【会议标题】%s\n【归属部门】%s\n【正文命中词】%s\n【命中上下文窗口】\n%s",
		in.Title, in.DeptName, strings.Join(bodyHits, "、"), strings.Join(windows, "\n---\n"))

	raw, modelUsed, err := w.memory.CallFastJSON(ctx, memCfg.LearnProviderID, memCfg.LearnModel, sysPrompt, userPrompt)
	if err != nil {
		// 优雅降级：AI 不可用时，命中 ≥3 个不同敏感词保守拦截；否则按局部涉密处理并遮蔽对应切片，避免一刀切误杀又防止泄密
		if len(bodyHits) >= 3 {
			return SensitiveGateResult{
				Blocked:          true,
				SensitivityLevel: "sensitive",
				RecallAllowed:    false,
				Verdict:          "WHOLE_SENSITIVE",
				Reason:           fmt.Sprintf("正文高频命中 %d 类敏感词（%s），保守拦截（AI 复核降级：%v）", len(bodyHits), strings.Join(bodyHits, "、"), err),
				HitKeywords:      bodyHits,
				LatencyMs:        time.Since(started).Milliseconds(),
			}
		}
		return SensitiveGateResult{
			Blocked:           false,
			SensitivityLevel:  "partial_masked",
			RecallAllowed:     !deptRestricted,
			Verdict:           "PARTIAL_SENSITIVE",
			Reason:            fmt.Sprintf("正文偶发命中敏感词（%s），AI 复核超时降级为放行质检并在归档中自动遮蔽命中切片", strings.Join(bodyHits, "、")),
			HitKeywords:       bodyHits,
			SensitiveSnippets: bodyHits,
			LatencyMs:         time.Since(started).Milliseconds(),
		}
	}

	var parsed struct {
		Verdict           string   `json:"verdict"`
		Reason            string   `json:"reason"`
		SensitiveSnippets []string `json:"sensitive_snippets"`
	}
	if err := json.Unmarshal([]byte(extractJSONObject(raw)), &parsed); err != nil {
		return SensitiveGateResult{
			Blocked:           false,
			SensitivityLevel:  "partial_masked",
			RecallAllowed:     !deptRestricted,
			Verdict:           "PARTIAL_SENSITIVE",
			Reason:            fmt.Sprintf("AI 复核返回非标准格式，安全降级为放行质检并局部遮蔽敏感词切片（%s）", strings.Join(bodyHits, "、")),
			HitKeywords:       bodyHits,
			SensitiveSnippets: bodyHits,
			UsedAI:            true,
			ModelName:         modelUsed,
			LatencyMs:         time.Since(started).Milliseconds(),
		}
	}

	verdict := strings.ToUpper(strings.TrimSpace(parsed.Verdict))
	reason := strings.TrimSpace(parsed.Reason)
	switch verdict {
	case "FALSE_POSITIVE":
		if reason == "" {
			reason = fmt.Sprintf("AI 语义复核判定正文命中词（%s）属于正常业务顺带提及，放行质检与归档", strings.Join(bodyHits, "、"))
		}
		return SensitiveGateResult{
			Blocked:          false,
			SensitivityLevel: boolStr(deptRestricted, "sensitive", "normal"),
			RecallAllowed:    !deptRestricted,
			Verdict:          "FALSE_POSITIVE",
			Reason:           "AI 三态门控[误报放行]：" + reason,
			HitKeywords:      bodyHits,
			UsedAI:           true,
			ModelName:        modelUsed,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	case "WHOLE_SENSITIVE":
		if reason == "" {
			reason = fmt.Sprintf("AI 语义复核判定整场实质为保密/敏感沟通（命中：%s）", strings.Join(bodyHits, "、"))
		}
		return SensitiveGateResult{
			Blocked:          true,
			SensitivityLevel: "sensitive",
			RecallAllowed:    false,
			Verdict:          "WHOLE_SENSITIVE",
			Reason:           "AI 三态门控[整场涉密拦截]：" + reason,
			HitKeywords:      bodyHits,
			UsedAI:           true,
			ModelName:        modelUsed,
			LatencyMs:        time.Since(started).Milliseconds(),
		}
	default:
		if reason == "" {
			reason = fmt.Sprintf("AI 语义复核判定仅局部片段涉及敏感信息（%s），照常质检并在归档中遮蔽涉密切片", strings.Join(bodyHits, "、"))
		}
		snippets := dedupStrings(append(parsed.SensitiveSnippets, bodyHits...))
		return SensitiveGateResult{
			Blocked:           false,
			SensitivityLevel:  "partial_masked",
			RecallAllowed:     !deptRestricted,
			Verdict:           "PARTIAL_SENSITIVE",
			Reason:            "AI 三态门控[局部遮蔽放行]：" + reason,
			HitKeywords:       bodyHits,
			SensitiveSnippets: snippets,
			UsedAI:            true,
			ModelName:         modelUsed,
			LatencyMs:         time.Since(started).Milliseconds(),
		}
	}
}

func extractKeywordWindows(text string, keywords []string, radius int, maxWindows int) []string {
	runes := []rune(text)
	if len(runes) == 0 {
		return nil
	}
	out := make([]string, 0, maxWindows)
	seenStarts := []int{}
	for _, kw := range keywords {
		kwRunes := []rune(kw)
		if len(kwRunes) == 0 {
			continue
		}
		idx := runeIndex(runes, kwRunes)
		if idx < 0 {
			continue
		}
		overlap := false
		for _, prev := range seenStarts {
			if absInt(prev-idx) < radius {
				overlap = true
				break
			}
		}
		if overlap {
			continue
		}
		seenStarts = append(seenStarts, idx)
		start := idx - radius
		if start < 0 {
			start = 0
		}
		end := idx + len(kwRunes) + radius
		if end > len(runes) {
			end = len(runes)
		}
		out = append(out, fmt.Sprintf("[命中词：%s] ...%s...", kw, string(runes[start:end])))
		if len(out) >= maxWindows {
			break
		}
	}
	return out
}

func runeIndex(haystack, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return -1
	}
	for i := 0; i <= len(haystack)-len(needle); i++ {
		ok := true
		for j := 0; j < len(needle); j++ {
			if haystack[i+j] != needle[j] {
				ok = false
				break
			}
		}
		if ok {
			return i
		}
	}
	return -1
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

func boolStr(cond bool, a, b string) string {
	if cond {
		return a
	}
	return b
}

func dedupStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func extractJSONObject(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "```json")
	s = strings.TrimPrefix(s, "```")
	s = strings.TrimSuffix(s, "```")
	s = strings.TrimSpace(s)
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start >= 0 && end > start {
		return s[start : end+1]
	}
	return s
}
