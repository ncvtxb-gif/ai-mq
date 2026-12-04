package worker

import (
	"testing"

	"meeting-elf-core/internal/db"
)

func TestCheckCollaborationAccess_AntiExecLeakage(t *testing.T) {
	cfg := db.DefaultAgentMemoryConfig() // minOverlap=2, ratio=0.30

	// 场景 1：仅 1 位高管同时参加两个不同部门的会 -> 必须拦截，防止老板串台泄密
	ok, _ := checkCollaborationAccess(
		RelatedMeetingSearchInput{
			CurrentMeetingID: 100,
			DeptName:         "跨境电商部",
			AttendeeOpenIDs:  []string{"ou_ceo", "ou_a1", "ou_a2", "ou_a3"},
		},
		"研发中心", 0, "无",
		[]string{"ou_ceo", "ou_b1", "ou_b2", "ou_b3"},
		cfg,
	)
	if ok {
		t.Fatalf("expected single shared executive NOT to bridge unrelated departments")
	}

	// 场景 2：跨部门联席会（2 名共同参会人且占比 >= 50%）-> 放行
	ok, reason := checkCollaborationAccess(
		RelatedMeetingSearchInput{
			CurrentMeetingID: 100,
			DeptName:         "跨境电商部",
			AttendeeOpenIDs:  []string{"ou_x1", "ou_x2", "ou_a1", "ou_a2"},
		},
		"供应链中心", 0, "无",
		[]string{"ou_x1", "ou_x2", "ou_b1"},
		cfg,
	)
	if !ok || reason == "" {
		t.Fatalf("expected cross-dept collaboration meeting with 2 shared attendees (67%%) to pass")
	}

	// 场景 3：同归属部门 -> 放行
	ok, _ = checkCollaborationAccess(
		RelatedMeetingSearchInput{
			CurrentMeetingID: 100,
			DeptName:         "研发中心",
			AttendeeOpenIDs:  []string{"ou_1"},
		},
		"研发中心", 0, "无",
		[]string{"ou_9"},
		cfg,
	)
	if !ok {
		t.Fatalf("expected same department to pass")
	}
}

func TestSplitAndMaskChunks(t *testing.T) {
	text := "第一段讨论北美海外仓备货计划，预计下月补货两万件。\n第二段临时提及某员工薪资调整方案与绩效等级。\n第三段回到亚马逊广告投放 ROI 复盘。"
	chunks := splitTextChunks(text, 35, 5, 10)
	if len(chunks) < 2 {
		t.Fatalf("expected multiple chunks, got %d", len(chunks))
	}
	masked := 0
	for _, c := range chunks {
		if chunkContainsAny(c, []string{"薪资调整"}) {
			masked++
		}
	}
	if masked == 0 || masked == len(chunks) {
		t.Fatalf("expected partial chunk masking, masked=%d total=%d", masked, len(chunks))
	}
}

func TestExtractKeywordWindowsAndBigramSimilarity(t *testing.T) {
	wins := extractKeywordWindows("今天周会先复盘Q3毛利率，然后顺带确认下周研发面试安排，最后核对物流船期。", []string{"面试"}, 10, 3)
	if len(wins) != 1 {
		t.Fatalf("expected 1 keyword window, got %d", len(wins))
	}
	s1 := bigramJaccard(extractBigrams("FBA 海外仓断货预警与补货周期"), extractBigrams("亚马逊 FBA 海外仓备货不足与断货复盘"))
	s2 := bigramJaccard(extractBigrams("FBA 海外仓断货预警与补货周期"), extractBigrams("办公室茶水间咖啡机维修通知"))
	if s1 <= s2 {
		t.Fatalf("expected relevant text similarity (%f) > irrelevant (%f)", s1, s2)
	}
	cos := cosineSimilarity([]float32{1, 0, 0}, []float32{1, 0, 0})
	if cos < 0.999 {
		t.Fatalf("expected cosine similarity ~1.0, got %f", cos)
	}
}
