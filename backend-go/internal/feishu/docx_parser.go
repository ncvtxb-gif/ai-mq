package feishu

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// DocParagraph 统一段落模型：严格区分 AI 智能纪要摘要（summary）与真实发言文字记录（verbatim）。
type DocParagraph struct {
	Index   int    `json:"index"`
	Source  string `json:"source"`            // "summary" | "verbatim"
	Section string `json:"section,omitempty"` // 所属章节路径（仅 summary）
	Speaker string `json:"speaker"`           // verbatim 填真实发言人；summary 留空（避免把要点标题切为假发言人）
	Time    string `json:"time,omitempty"`    // verbatim 时间戳（如 00:01:18）
	BlockID string `json:"block_id,omitempty"`
	Text    string `json:"text"`
}

// SpeakerStat 逐字稿发言人客观统计（赋能参会角色与会议类型判定）。
type SpeakerStat struct {
	Speaker   string  `json:"speaker"`
	OpenID    string  `json:"openId,omitempty"`
	TurnCount int     `json:"turnCount"`
	CharCount int     `json:"charCount"`
	SharePct  float64 `json:"sharePct"`
}

// MediaItem 文档内嵌媒体/组件清单（图片、画板、表格等）。
type MediaItem struct {
	Kind    string `json:"kind"` // "image" | "board" | "table"
	Token   string `json:"token,omitempty"`
	Caption string `json:"caption,omitempty"`
	BlockID string `json:"blockId,omitempty"`
}

type ParsedSummaryDoc struct {
	Paragraphs    []DocParagraph
	CleanText     string
	AttendeeIDs   []string
	AttendeeNames []string
	ImageCount    int
	BoardCount    int
	TableCount    int
	MediaManifest []MediaItem
}

type ParsedVerbatimDoc struct {
	Paragraphs   []DocParagraph
	CleanText    string
	SpeakerStats []SpeakerStat
}

var (
	verbatimTimeRe = regexp.MustCompile(`\b(\d{1,2}:\d{2}(?::\d{2})?)\b`)
	speakerLabelRe = regexp.MustCompile(`说话人\s*\d+`)
	footerHeadings = map[string]bool{
		"相关链接": true,
		"相关文档": true,
		"妙记链接": true,
	}
)

// CollectMentionUserIDs 从一批 Docx blocks 中扫描全部 mention_user.user_id，供批量解析姓名。
func CollectMentionUserIDs(blocksList ...[]map[string]any) []string {
	seen := map[string]bool{}
	var ids []string
	for _, blocks := range blocksList {
		for _, blk := range blocks {
			for _, elem := range extractBlockElements(blk) {
				if mu, ok := elem["mention_user"].(map[string]any); ok {
					uid, _ := mu["user_id"].(string)
					uid = strings.TrimSpace(uid)
					if uid != "" && !seen[uid] {
						seen[uid] = true
						ids = append(ids, uid)
					}
				}
			}
		}
	}
	return ids
}

// ResolveUserNames 批量解析飞书 open_id -> 真实姓名（带 24h Redis 缓存，失败不阻断）。
func (c *Client) ResolveUserNames(ctx context.Context, openIDs []string, token string) map[string]string {
	res := make(map[string]string, len(openIDs))
	for _, uid := range openIDs {
		uid = strings.TrimSpace(uid)
		if uid == "" {
			continue
		}
		if _, exists := res[uid]; exists {
			continue
		}
		cacheKey := "meeting_elf:cache:user_name:" + uid
		if c.rdb != nil {
			if cached, err := c.rdb.Get(ctx, cacheKey).Result(); err == nil && cached != "" {
				res[uid] = cached
				continue
			}
		}
		if !strings.HasPrefix(uid, "ou_") {
			continue
		}
		out, _, err := c.apiCall(ctx, http.MethodGet, "/contact/v3/users/"+url.PathEscape(uid)+"?user_id_type=open_id", nil, token)
		if err != nil {
			continue
		}
		data, _ := out["data"].(map[string]any)
		user, _ := data["user"].(map[string]any)
		name, _ := user["name"].(string)
		name = strings.TrimSpace(name)
		if name != "" {
			res[uid] = name
			if c.rdb != nil {
				_ = c.rdb.Set(ctx, cacheKey, name, 24*time.Hour).Err()
			}
		}
	}
	return res
}

// ParseSummaryBlocks 按 Docx 块树形结构解析飞书智能纪要（artifact_type=1）：
// - 还原章节路径、表格行列、分栏（grid/grid_column）、高亮块（callout）、待办（todo）
// - 精准剥离顶部元信息 quote_container、AI 免责声明、底部「相关链接」、反馈组件（add_ons=40）
// - 提取参会人 open_id 列表、图片/画板/表格清单与 block_id 锚点
func ParseSummaryBlocks(blocks []map[string]any, nameMap map[string]string) ParsedSummaryDoc {
	out := ParsedSummaryDoc{
		Paragraphs:    []DocParagraph{},
		AttendeeIDs:   []string{},
		AttendeeNames: []string{},
		MediaManifest: []MediaItem{},
	}
	if len(blocks) == 0 {
		return out
	}

	byID := make(map[string]map[string]any, len(blocks))
	var rootID string
	for _, b := range blocks {
		bid, _ := b["block_id"].(string)
		if bid != "" {
			byID[bid] = b
		}
		if intFieldAny(b["block_type"]) == 1 && rootID == "" {
			rootID = bid
		}
	}
	if rootID == "" {
		rootID, _ = blocks[0]["block_id"].(string)
	}

	seenAtt := map[string]bool{}
	addAttendee := func(uid string) {
		uid = strings.TrimSpace(uid)
		if uid == "" || seenAtt[uid] {
			return
		}
		seenAtt[uid] = true
		out.AttendeeIDs = append(out.AttendeeIDs, uid)
		if name := nameMap[uid]; name != "" {
			out.AttendeeNames = append(out.AttendeeNames, name)
		}
	}

	var sectionPath []string
	inFooter := false
	visited := map[string]bool{}

	currentSection := func() string {
		if len(sectionPath) == 0 {
			return ""
		}
		return strings.Join(sectionPath, " > ")
	}

	emitPara := func(bid, text string) {
		clean := normalizeDocLine(text)
		if clean == "" || isSummaryNoiseLine(clean) {
			return
		}
		out.Paragraphs = append(out.Paragraphs, DocParagraph{
			Index:   len(out.Paragraphs) + 1,
			Source:  "summary",
			Section: currentSection(),
			Speaker: "",
			BlockID: bid,
			Text:    clean,
		})
	}

	var walk func(bid string, inMetaQuote bool)
	walk = func(bid string, inMetaQuote bool) {
		if bid == "" || visited[bid] {
			return
		}
		visited[bid] = true
		blk, ok := byID[bid]
		if !ok {
			return
		}
		bt := intFieldAny(blk["block_type"])

		// 过滤飞书 AI Notes 交互反馈组件（导出时表现为 [该类型的内容暂不支持下载]）
		if bt == 40 {
			return
		}

		// 处理顶部元信息 / AI 免责声明 quote_container (block_type=34)
		if bt == 34 {
			// 先扫描子树文本判断是否为元信息/免责声明容器
			subText := collectSubtreeText(bid, byID, nameMap)
			if isMetaOrDisclaimerContainer(subText) {
				for _, cid := range childIDs(blk) {
					if cb, ok := byID[cid]; ok {
						for _, elem := range extractBlockElements(cb) {
							if mu, ok := elem["mention_user"].(map[string]any); ok {
								uid, _ := mu["user_id"].(string)
								addAttendee(uid)
							}
						}
					}
				}
				return
			}
			for _, cid := range childIDs(blk) {
				walk(cid, false)
			}
			return
		}

		// 标题块 heading1..heading9 (block_type 3..11)
		if bt >= 3 && bt <= 11 {
			txt := normalizeDocLine(renderElementsText(extractBlockElements(blk), nameMap))
			if footerHeadings[txt] {
				inFooter = true
				return
			}
			if inFooter {
				return
			}
			level := bt - 2 // 1..9
			if txt != "" {
				if level <= len(sectionPath) {
					sectionPath = sectionPath[:level-1]
				}
				sectionPath = append(sectionPath, txt)
			}
			for _, cid := range childIDs(blk) {
				walk(cid, false)
			}
			return
		}

		if inFooter {
			return
		}

		switch bt {
		case 1, 19, 24, 25: // page, callout, grid, grid_column
			for _, cid := range childIDs(blk) {
				walk(cid, inMetaQuote)
			}
		case 2, 12, 13, 17: // text, bullet, ordered, todo
			txt := renderElementsText(extractBlockElements(blk), nameMap)
			if bt == 17 {
				if todoObj, ok := blk["todo"].(map[string]any); ok {
					if st, ok := todoObj["style"].(map[string]any); ok {
						if done, _ := st["done"].(bool); done {
							txt = "[已完成待办] " + txt
						} else {
							txt = "[待办] " + txt
						}
					}
				}
			}
			emitPara(bid, txt)
			for _, cid := range childIDs(blk) {
				walk(cid, false)
			}
		case 27: // image
			out.ImageCount++
			imgObj, _ := blk["image"].(map[string]any)
			imgTok, _ := imgObj["token"].(string)
			capObj, _ := imgObj["caption"].(map[string]any)
			caption, _ := capObj["content"].(string)
			out.MediaManifest = append(out.MediaManifest, MediaItem{
				Kind:    "image",
				Token:   imgTok,
				Caption: strings.TrimSpace(caption),
				BlockID: bid,
			})
		case 43: // board (白板 / AI 信息图)
			out.BoardCount++
			brdObj, _ := blk["board"].(map[string]any)
			brdTok, _ := brdObj["token"].(string)
			out.MediaManifest = append(out.MediaManifest, MediaItem{
				Kind:    "board",
				Token:   brdTok,
				BlockID: bid,
			})
		case 31: // table
			out.TableCount++
			out.MediaManifest = append(out.MediaManifest, MediaItem{
				Kind:    "table",
				BlockID: bid,
			})
			tableText := renderTableBlock(blk, byID, nameMap)
			for _, rowLine := range strings.Split(tableText, "\n") {
				emitPara(bid, rowLine)
			}
		default:
			for _, cid := range childIDs(blk) {
				walk(cid, false)
			}
		}
	}

	walk(rootID, false)

	var cleanLines []string
	lastSec := ""
	for _, p := range out.Paragraphs {
		if p.Section != "" && p.Section != lastSec {
			cleanLines = append(cleanLines, "【"+p.Section+"】")
			lastSec = p.Section
		}
		cleanLines = append(cleanLines, p.Text)
	}
	out.CleanText = strings.Join(cleanLines, "\n")
	return out
}

// ParseVerbatimBlocks 按 Docx 块结构解析飞书会议文字记录/逐字稿（artifact_type=2）：
// - 识别每段开头的真实发言人（优先 mention_user 姓名，其次「说话人 N」）与时间戳（如 00:00:48）
// - 合并同一发言人的连续碎句（单段上限 600 字），输出干净逐字稿与发言人统计
func ParseVerbatimBlocks(blocks []map[string]any, nameMap map[string]string) ParsedVerbatimDoc {
	out := ParsedVerbatimDoc{
		Paragraphs:   []DocParagraph{},
		SpeakerStats: []SpeakerStat{},
	}
	if len(blocks) == 0 {
		return out
	}

	byID := make(map[string]map[string]any, len(blocks))
	var rootID string
	for _, b := range blocks {
		bid, _ := b["block_id"].(string)
		if bid != "" {
			byID[bid] = b
		}
		if intFieldAny(b["block_type"]) == 1 && rootID == "" {
			rootID = bid
		}
	}
	if rootID == "" {
		rootID, _ = blocks[0]["block_id"].(string)
	}

	type rawTurn struct {
		speaker string
		openID  string
		ts      string
		blockID string
		text    string
	}
	var turns []rawTurn

	root := byID[rootID]
	for _, cid := range childIDs(root) {
		blk, ok := byID[cid]
		if !ok {
			continue
		}
		bt := intFieldAny(blk["block_type"])
		if bt == 34 || bt == 40 { // 跳过顶部元信息 quote_container 与交互组件
			continue
		}
		if bt != 2 && bt != 12 && bt != 13 {
			continue
		}
		elems := extractBlockElements(blk)
		if len(elems) == 0 {
			continue
		}

		// 按第一个换行符拆分为「发言人+时间戳头」与「发言正文」
		var headerParts []string
		var bodyParts []string
		var mentionUID string
		sawNewline := false
		for _, elem := range elems {
			if mu, ok := elem["mention_user"].(map[string]any); ok {
				uid, _ := mu["user_id"].(string)
				uid = strings.TrimSpace(uid)
				display := nameMap[uid]
				if display == "" {
					display = uid
				}
				if !sawNewline {
					if mentionUID == "" {
						mentionUID = uid
					}
					headerParts = append(headerParts, display)
				} else {
					bodyParts = append(bodyParts, "@"+display)
				}
				continue
			}
			if tr, ok := elem["text_run"].(map[string]any); ok {
				content, _ := tr["content"].(string)
				if !sawNewline {
					if idx := strings.Index(content, "\n"); idx >= 0 {
						headerParts = append(headerParts, content[:idx])
						bodyParts = append(bodyParts, content[idx+1:])
						sawNewline = true
					} else {
						headerParts = append(headerParts, content)
					}
				} else {
					bodyParts = append(bodyParts, content)
				}
			}
		}

		headerStr := strings.TrimSpace(strings.Join(headerParts, ""))
		bodyStr := normalizeDocLine(strings.Join(bodyParts, ""))
		if !sawNewline {
			// 无换行时整行当正文处理（若非元信息噪音）
			bodyStr = normalizeDocLine(headerStr)
			headerStr = ""
		}
		if bodyStr == "" || isSummaryNoiseLine(bodyStr) {
			continue
		}

		ts := ""
		if m := verbatimTimeRe.FindStringSubmatch(headerStr); len(m) > 1 {
			ts = m[1]
		}
		speaker := ""
		if mentionUID != "" && nameMap[mentionUID] != "" {
			speaker = nameMap[mentionUID]
		} else if m := speakerLabelRe.FindString(headerStr); m != "" {
			speaker = m
		} else if headerStr != "" {
			cleanedHeader := strings.TrimSpace(verbatimTimeRe.ReplaceAllString(headerStr, ""))
			if cleanedHeader != "" && len([]rune(cleanedHeader)) <= 24 {
				speaker = cleanedHeader
			}
		}
		if speaker == "" {
			speaker = "未识别发言人"
		}

		turns = append(turns, rawTurn{
			speaker: speaker,
			openID:  mentionUID,
			ts:      ts,
			blockID: cid,
			text:    bodyStr,
		})
	}

	// 合并同一发言人的连续碎句（单段上限 600 字，兼顾语义完整与引用定位精度）
	statMap := map[string]*SpeakerStat{}
	totalChars := 0
	for _, t := range turns {
		tChars := len([]rune(t.text))
		totalChars += tChars
		st, ok := statMap[t.speaker]
		if !ok {
			st = &SpeakerStat{Speaker: t.speaker, OpenID: t.openID}
			statMap[t.speaker] = st
		}
		st.TurnCount++
		st.CharCount += tChars

		if n := len(out.Paragraphs); n > 0 {
			last := &out.Paragraphs[n-1]
			if last.Speaker == t.speaker && len([]rune(last.Text))+tChars <= 600 {
				last.Text = last.Text + " " + t.text
				continue
			}
		}
		out.Paragraphs = append(out.Paragraphs, DocParagraph{
			Index:   len(out.Paragraphs) + 1,
			Source:  "verbatim",
			Speaker: t.speaker,
			Time:    t.ts,
			BlockID: t.blockID,
			Text:    t.text,
		})
	}

	for _, st := range statMap {
		if totalChars > 0 {
			st.SharePct = float64(int(float64(st.CharCount)/float64(totalChars)*1000+0.5)) / 10.0
		}
		out.SpeakerStats = append(out.SpeakerStats, *st)
	}
	sort.Slice(out.SpeakerStats, func(i, j int) bool {
		return out.SpeakerStats[i].CharCount > out.SpeakerStats[j].CharCount
	})

	var lines []string
	for _, p := range out.Paragraphs {
		if p.Time != "" {
			lines = append(lines, fmt.Sprintf("[%s] %s：%s", p.Time, p.Speaker, p.Text))
		} else {
			lines = append(lines, fmt.Sprintf("%s：%s", p.Speaker, p.Text))
		}
	}
	out.CleanText = strings.Join(lines, "\n")
	return out
}

func extractBlockElements(blk map[string]any) []map[string]any {
	for _, key := range []string{
		"text", "bullet", "ordered", "todo", "quote",
		"heading1", "heading2", "heading3", "heading4", "heading5",
		"heading6", "heading7", "heading8", "heading9",
	} {
		if container, ok := blk[key].(map[string]any); ok {
			if rawElems, ok := container["elements"].([]any); ok {
				out := make([]map[string]any, 0, len(rawElems))
				for _, e := range rawElems {
					if em, ok := e.(map[string]any); ok {
						out = append(out, em)
					}
				}
				return out
			}
		}
	}
	return nil
}

func renderElementsText(elems []map[string]any, nameMap map[string]string) string {
	var b strings.Builder
	for _, elem := range elems {
		if tr, ok := elem["text_run"].(map[string]any); ok {
			s, _ := tr["content"].(string)
			b.WriteString(s)
		} else if mu, ok := elem["mention_user"].(map[string]any); ok {
			uid, _ := mu["user_id"].(string)
			if name := nameMap[strings.TrimSpace(uid)]; name != "" {
				b.WriteString("@" + name)
			}
		} else if md, ok := elem["mention_doc"].(map[string]any); ok {
			t, _ := md["title"].(string)
			b.WriteString(t)
		} else if eq, ok := elem["equation"].(map[string]any); ok {
			s, _ := eq["content"].(string)
			b.WriteString(s)
		}
	}
	return b.String()
}

func renderTableBlock(tableBlk map[string]any, byID map[string]map[string]any, nameMap map[string]string) string {
	tObj, _ := tableBlk["table"].(map[string]any)
	prop, _ := tObj["property"].(map[string]any)
	colSize := intFieldAny(prop["column_size"])
	cells := childIDs(tableBlk)
	if len(cells) == 0 {
		return ""
	}
	if colSize <= 0 {
		colSize = 1
	}
	var rows []string
	for i := 0; i < len(cells); i += colSize {
		end := i + colSize
		if end > len(cells) {
			end = len(cells)
		}
		var cols []string
		for _, cid := range cells[i:end] {
			txt := normalizeDocLine(collectSubtreeText(cid, byID, nameMap))
			cols = append(cols, txt)
		}
		joined := strings.TrimSpace(strings.Join(cols, " | "))
		if strings.ReplaceAll(joined, "|", "") != "" {
			rows = append(rows, "| "+joined+" |")
		}
	}
	return strings.Join(rows, "\n")
}

func collectSubtreeText(bid string, byID map[string]map[string]any, nameMap map[string]string) string {
	blk, ok := byID[bid]
	if !ok {
		return ""
	}
	var parts []string
	if txt := strings.TrimSpace(renderElementsText(extractBlockElements(blk), nameMap)); txt != "" {
		parts = append(parts, txt)
	}
	for _, cid := range childIDs(blk) {
		if sub := collectSubtreeText(cid, byID, nameMap); sub != "" {
			parts = append(parts, sub)
		}
	}
	return strings.Join(parts, " ")
}

func childIDs(blk map[string]any) []string {
	raw, ok := blk["children"].([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, x := range raw {
		if s, ok := x.(string); ok && s != "" {
			out = append(out, s)
		}
	}
	return out
}

func intFieldAny(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	default:
		return 0
	}
}

func normalizeDocLine(s string) string {
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.TrimSpace(s)
	for strings.Contains(s, "  ") {
		s = strings.ReplaceAll(s, "  ", " ")
	}
	return s
}

func isMetaOrDisclaimerContainer(text string) bool {
	return strings.Contains(text, "智能会议纪要由 AI 生成") ||
		strings.Contains(text, "会议主题：") ||
		strings.Contains(text, "会议时间：")
}

func isSummaryNoiseLine(clean string) bool {
	if clean == "" || clean == "总结" || clean == "相关链接" || clean == "文字记录" {
		return true
	}
	if strings.Contains(clean, "智能会议纪要由 AI 生成") {
		return true
	}
	if strings.Contains(clean, "[该类型的内容暂不支持下载]") {
		return true
	}
	return false
}
