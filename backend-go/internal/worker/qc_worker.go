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
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
	"meeting-elf-core/internal/config"
	"meeting-elf-core/internal/db"
	"meeting-elf-core/internal/feishu"
)

const (
	ProbeQueueKey      = "meeting_elf:qc:fast_probe_zset"
	WorkerHeartbeatPfx = "meeting_elf:qc:worker_hb:"
	ActiveJobsHashKey  = "meeting_elf:qc:active_jobs"
	JobTraceKeyPfx     = "meeting_elf:qc:job_trace:"
)

// 阶梯快探测间隔：覆盖散会后 30s 到 45 分钟，配合 60s 数据库兜底巡检，确保提前散会与拖堂均可自动触发
var ProbeDelays = []time.Duration{
	30 * time.Second,
	30 * time.Second,
	30 * time.Second,
	30 * time.Second,
	60 * time.Second,
	60 * time.Second,
	120 * time.Second,
	120 * time.Second,
	180 * time.Second,
	300 * time.Second,
	300 * time.Second,
	300 * time.Second,
	600 * time.Second,
	600 * time.Second,
}

var (
	casualVideoRegex = regexp.MustCompile(`^.+的视频会议$`)
	casualCallRegex  = regexp.MustCompile(`^\S+和\S+的通话$`)
)

type LiveNodeTrace struct {
	Status    string `json:"status"` // idle | running | passed | blocked | error
	StartedAt int64  `json:"startedAt,omitempty"`
	ElapsedMs int64  `json:"elapsedMs,omitempty"`
	Detail    string `json:"detail,omitempty"`
	Badge     string `json:"badge,omitempty"`
	PodName   string `json:"podName,omitempty"`
}

type ActiveQCJob struct {
	MeetingID   int64                    `json:"meetingId"`
	MeetingNo   string                   `json:"meetingNo,omitempty"`
	Title       string                   `json:"title"`
	RoomName    string                   `json:"roomName"`
	Stage       string                   `json:"stage"`
	CurrentNode string                   `json:"currentNode,omitempty"`
	PodName     string                   `json:"podName"`
	StartedAt   int64                    `json:"startedAt"`
	UpdatedAt   int64                    `json:"updatedAt,omitempty"`
	Finished    bool                     `json:"finished,omitempty"`
	FinalStatus string                   `json:"finalStatus,omitempty"` // passed | blocked | error
	QCID        int64                    `json:"qcId,omitempty"`
	Nodes       map[string]LiveNodeTrace `json:"nodes,omitempty"`
}

type WorkerHeartbeat struct {
	PodName        string        `json:"podName"`
	PoolGroup      string        `json:"poolGroup"`
	Status         string        `json:"status"` // standby | busy
	MaxSlots       int           `json:"maxSlots"`
	BusySlots      int           `json:"busySlots"`
	IdleSlots      int           `json:"idleSlots"`
	ShadowMax      int           `json:"shadowMax"`
	ShadowBusy     int           `json:"shadowBusy"`
	TotalDone      int64         `json:"totalDone"`
	TotalFailed    int64         `json:"totalFailed"`
	StartedAt      int64         `json:"startedAt"`
	LastHeartbeat  int64         `json:"lastHeartbeat"`
	CurrentJobs    []ActiveQCJob `json:"currentJobs"`
}

type QCWorker struct {
	cfg     *config.Config
	store   *db.Store
	rdb     *redis.Client
	feishu  *feishu.Client
	http    *http.Client
	memory  *MemoryEngine
	archive *OpenSearchArchive
	// 影子组调用 Agent，多轮推理耗时更长，单独放宽超时
	shadowHTTP *http.Client

	// 高并发热备槽位控制：主检与 B/C 影子组完全隔离，影子任务绝不堵车正式质检
	maxSlots    int
	shadowMax   int
	sem         chan struct{}
	shadowSem   chan struct{}
	startedAt   time.Time
	totalDone   atomic.Int64
	totalFailed atomic.Int64
	shadowBusy  atomic.Int32

	activeMu   sync.RWMutex
	activeJobs map[int64]ActiveQCJob
}

type ProbeTask struct {
	MeetingID int64 `json:"meetingId"`
	Attempt   int   `json:"attempt"`
}

func NewQCWorker(cfg *config.Config, store *db.Store, rdb *redis.Client, fs *feishu.Client) *QCWorker {
	maxSlots := cfg.WorkerMaxConcurrency
	if maxSlots <= 0 {
		maxSlots = 10
	}
	shadowMax := cfg.ShadowMaxConcurrency
	if shadowMax <= 0 {
		shadowMax = 4
	}
	highConcTransport := &http.Transport{
		MaxIdleConns:        200,
		MaxIdleConnsPerHost: 100,
		MaxConnsPerHost:     100,
		IdleConnTimeout:     90 * time.Second,
	}
	memEng := NewMemoryEngine(cfg, store, rdb)
	archEng := NewOpenSearchArchive(cfg, store, memEng)
	return &QCWorker{
		cfg:        cfg,
		store:      store,
		rdb:        rdb,
		feishu:     fs,
		memory:     memEng,
		archive:    archEng,
		http:       &http.Client{Timeout: 105 * time.Second, Transport: highConcTransport},
		shadowHTTP: &http.Client{Timeout: 300 * time.Second, Transport: highConcTransport},
		maxSlots:   maxSlots,
		shadowMax:  shadowMax,
		sem:        make(chan struct{}, maxSlots),
		shadowSem:  make(chan struct{}, shadowMax),
		startedAt:  time.Now(),
		activeJobs: map[int64]ActiveQCJob{},
	}
}

func (w *QCWorker) Memory() *MemoryEngine {
	return w.memory
}

func (w *QCWorker) Archive() *OpenSearchArchive {
	return w.archive
}

func (w *QCWorker) ScheduleFastProbe(ctx context.Context, meetingID int64, runAt time.Time, attempt int) error {
	if w.rdb == nil {
		return nil
	}
	payload, _ := json.Marshal(ProbeTask{MeetingID: meetingID, Attempt: attempt})
	return w.rdb.ZAdd(ctx, ProbeQueueKey, redis.Z{
		Score:  float64(runAt.Unix()),
		Member: string(payload),
	}).Err()
}

func (w *QCWorker) persistJobTraceLocked(ctx context.Context, job ActiveQCJob, writeActiveHash bool) {
	if w.rdb == nil || job.MeetingID <= 0 {
		return
	}
	b, err := json.Marshal(job)
	if err != nil {
		return
	}
	if writeActiveHash && !job.Finished {
		_ = w.rdb.HSet(ctx, ActiveJobsHashKey, strconv.FormatInt(job.MeetingID, 10), b).Err()
		_ = w.rdb.Expire(ctx, ActiveJobsHashKey, 15*time.Minute).Err()
	}
	// 单独保留 10 分钟完整实时轨迹，便于前端追踪正在执行及刚刚完成的任务
	_ = w.rdb.Set(ctx, JobTraceKeyPfx+strconv.FormatInt(job.MeetingID, 10), b, 10*time.Minute).Err()
}

func (w *QCWorker) setActiveJob(ctx context.Context, meetingID int64, title, roomName, stage string) {
	nowSec := time.Now().Unix()
	w.activeMu.Lock()
	job, exists := w.activeJobs[meetingID]
	if !exists {
		job = ActiveQCJob{
			MeetingID: meetingID,
			Title:     title,
			RoomName:  roomName,
			PodName:   w.cfg.PodName,
			StartedAt: nowSec,
			Nodes:     map[string]LiveNodeTrace{},
		}
	}
	if job.Nodes == nil {
		job.Nodes = map[string]LiveNodeTrace{}
	}
	if title != "" {
		job.Title = title
	}
	if roomName != "" {
		job.RoomName = roomName
	}
	if stage != "" {
		job.Stage = stage
	}
	job.UpdatedAt = nowSec
	w.activeJobs[meetingID] = job
	snap := job
	w.activeMu.Unlock()

	w.persistJobTraceLocked(ctx, snap, true)
}

func (w *QCWorker) updateJobNode(
	ctx context.Context,
	meetingID int64,
	nodeID, status, detail, badge, podName string,
	elapsedMs int64,
	stageLabel string,
) {
	if meetingID <= 0 || nodeID == "" {
		return
	}
	nowMs := time.Now().UnixMilli()
	nowSec := nowMs / 1000

	w.activeMu.Lock()
	job, exists := w.activeJobs[meetingID]
	isActive := exists
	if !exists && w.rdb != nil {
		// 异步三裁判等收尾阶段，任务可能已从 activeJobs 移出，从 Redis 轨迹键读回继续更新
		if raw, err := w.rdb.Get(ctx, JobTraceKeyPfx+strconv.FormatInt(meetingID, 10)).Bytes(); err == nil && len(raw) > 0 {
			_ = json.Unmarshal(raw, &job)
		}
	}
	if job.MeetingID == 0 {
		job.MeetingID = meetingID
		job.PodName = w.cfg.PodName
		job.StartedAt = nowSec
	}
	if job.Nodes == nil {
		job.Nodes = map[string]LiveNodeTrace{}
	}
	prev := job.Nodes[nodeID]
	next := LiveNodeTrace{
		Status:    status,
		StartedAt: prev.StartedAt,
		ElapsedMs: elapsedMs,
		Detail:    detail,
		Badge:     badge,
		PodName:   podName,
	}
	if next.PodName == "" {
		next.PodName = prev.PodName
	}
	if status == "running" {
		if next.StartedAt == 0 {
			next.StartedAt = nowMs
		}
	} else if next.ElapsedMs <= 0 && next.StartedAt > 0 {
		if diff := nowMs - next.StartedAt; diff > 0 {
			next.ElapsedMs = diff
		}
	}
	job.Nodes[nodeID] = next
	if status == "running" || status == "blocked" || status == "error" || job.CurrentNode == "" {
		job.CurrentNode = nodeID
	} else if status == "passed" {
		job.CurrentNode = nodeID
	}
	if stageLabel != "" {
		job.Stage = stageLabel
	}
	job.UpdatedAt = nowSec
	if isActive {
		w.activeJobs[meetingID] = job
	}
	snap := job
	w.activeMu.Unlock()

	w.persistJobTraceLocked(ctx, snap, isActive)
}

func (w *QCWorker) finishJobTrace(ctx context.Context, meetingID int64, finalStatus string, qcID int64, stageLabel string) {
	if meetingID <= 0 {
		return
	}
	nowSec := time.Now().Unix()
	w.activeMu.Lock()
	job, exists := w.activeJobs[meetingID]
	if !exists && w.rdb != nil {
		if raw, err := w.rdb.Get(ctx, JobTraceKeyPfx+strconv.FormatInt(meetingID, 10)).Bytes(); err == nil && len(raw) > 0 {
			_ = json.Unmarshal(raw, &job)
		}
	}
	if job.MeetingID == 0 {
		w.activeMu.Unlock()
		return
	}
	job.Finished = true
	job.FinalStatus = finalStatus
	if qcID > 0 {
		job.QCID = qcID
	}
	if stageLabel != "" {
		job.Stage = stageLabel
	}
	job.UpdatedAt = nowSec
	if exists {
		w.activeJobs[meetingID] = job
	}
	snap := job
	w.activeMu.Unlock()

	w.persistJobTraceLocked(ctx, snap, false)
}

func (w *QCWorker) GetJobTrace(ctx context.Context, meetingID int64) (*ActiveQCJob, bool) {
	if meetingID <= 0 {
		return nil, false
	}
	if w.rdb != nil {
		if raw, err := w.rdb.Get(ctx, JobTraceKeyPfx+strconv.FormatInt(meetingID, 10)).Bytes(); err == nil && len(raw) > 0 {
			var job ActiveQCJob
			if json.Unmarshal(raw, &job) == nil && job.MeetingID > 0 {
				return &job, true
			}
		}
		if raw, err := w.rdb.HGet(ctx, ActiveJobsHashKey, strconv.FormatInt(meetingID, 10)).Bytes(); err == nil && len(raw) > 0 {
			var job ActiveQCJob
			if json.Unmarshal(raw, &job) == nil && job.MeetingID > 0 {
				return &job, true
			}
		}
	}
	w.activeMu.RLock()
	job, ok := w.activeJobs[meetingID]
	w.activeMu.RUnlock()
	if ok {
		return &job, true
	}
	return nil, false
}

func (w *QCWorker) clearActiveJob(ctx context.Context, meetingID int64) {
	w.activeMu.Lock()
	delete(w.activeJobs, meetingID)
	w.activeMu.Unlock()
	if w.rdb != nil {
		_ = w.rdb.HDel(ctx, ActiveJobsHashKey, strconv.FormatInt(meetingID, 10)).Err()
	}
}

func (w *QCWorker) publishHeartbeat(ctx context.Context) {
	if w.rdb == nil {
		return
	}
	w.activeMu.RLock()
	jobs := make([]ActiveQCJob, 0, len(w.activeJobs))
	for _, j := range w.activeJobs {
		jobs = append(jobs, j)
	}
	w.activeMu.RUnlock()
	busy := len(w.sem)
	if len(jobs) > busy {
		busy = len(jobs)
	}
	idle := w.maxSlots - busy
	if idle < 0 {
		idle = 0
	}
	st := "standby"
	if busy > 0 {
		st = "busy"
	}
	hb := WorkerHeartbeat{
		PodName:       w.cfg.PodName,
		PoolGroup:     w.cfg.WorkerPoolGroup,
		Status:        st,
		MaxSlots:      w.maxSlots,
		BusySlots:     busy,
		IdleSlots:     idle,
		ShadowMax:     w.shadowMax,
		ShadowBusy:    int(w.shadowBusy.Load()),
		TotalDone:     w.totalDone.Load(),
		TotalFailed:   w.totalFailed.Load(),
		StartedAt:     w.startedAt.Unix(),
		LastHeartbeat: time.Now().Unix(),
		CurrentJobs:   jobs,
	}
	if b, err := json.Marshal(hb); err == nil {
		_ = w.rdb.Set(ctx, WorkerHeartbeatPfx+w.cfg.PodName, b, 20*time.Second).Err()
	}
}

// StartLoop 静默热备高频并发消费循环：2s 级零堵车抢占消费 + 45s 分布式公平巡检 + 5s 热备心跳上报
func (w *QCWorker) StartLoop(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	sweepTicker := time.NewTicker(45 * time.Second)
	hbTicker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	defer sweepTicker.Stop()
	defer hbTicker.Stop()

	w.publishHeartbeat(ctx)
	if w.memory != nil {
		w.memory.StartBackground(ctx)
	}
	log.Printf("[qc-worker] 静默热备并发池已启动 pod=%s group=%s maxSlots=%d shadowMax=%d feishuQPS=%d",
		w.cfg.PodName, w.cfg.WorkerPoolGroup, w.maxSlots, w.shadowMax, w.cfg.FeishuQPSLimit)

	// 启动 8 秒后先执行一次巡检，避免 Pod 重启漏单
	time.AfterFunc(8*time.Second, func() {
		if ctx.Err() == nil {
			w.sweepPendingMeetings(ctx)
		}
	})
	for {
		select {
		case <-ctx.Done():
			if w.rdb != nil {
				_ = w.rdb.Del(context.Background(), WorkerHeartbeatPfx+w.cfg.PodName).Err()
			}
			return
		case <-hbTicker.C:
			w.publishHeartbeat(ctx)
		case <-ticker.C:
			w.pollDueProbes(ctx)
		case <-sweepTicker.C:
			w.sweepPendingMeetings(ctx)
		}
	}
}

// sweepPendingMeetings 分布式公平兜底巡检：把所有已开始/刚散会/拖堂 4h 内未质检的会议写入共享 ZSET，
// 让全部静默热备 Pod 均摊并发执行（绝不把 50 场压力堆到单个 Pod）
func (w *QCWorker) sweepPendingMeetings(ctx context.Context) {
	if w.store == nil || w.store.Pool == nil || !w.cfg.FeishuReady() {
		return
	}
	if w.rdb != nil {
		ok, err := w.rdb.SetNX(ctx, "meeting_elf:qc:sweep_lock", w.cfg.PodName, 40*time.Second).Result()
		if err != nil || !ok {
			return
		}
	}
	rows, err := w.store.Pool.Query(ctx, `
		SELECT m.id
		FROM meetings m
		WHERE m.enable_minutes = TRUE
		  AND COALESCE(m.meeting_no, '') <> ''
		  AND m.status NOT IN ('已归档', '已取消')
		  AND m.planned_start_at <= NOW()
		  AND m.planned_end_at >= NOW() - INTERVAL '4 hours'
		  AND NOT EXISTS (
		      SELECT 1 FROM qc_records r
		      WHERE r.meeting_id = m.id
		        AND r.is_latest = TRUE
		        AND r.status IN ('已质检', '不质检')
		  )
		ORDER BY m.planned_end_at ASC
		LIMIT 64
	`)
	if err != nil {
		return
	}
	defer rows.Close()
	now := time.Now()
	for rows.Next() {
		var mid int64
		if rows.Scan(&mid) != nil {
			continue
		}
		// 若该会议已在执行锁中，跳过不重复入队
		if w.rdb != nil {
			if exists, _ := w.rdb.Exists(ctx, fmt.Sprintf("meeting_elf:qc:lock:%d", mid)).Result(); exists > 0 {
				continue
			}
			_ = w.ScheduleFastProbe(ctx, mid, now, 0)
		} else {
			go w.runProbeWithSlot(ctx, ProbeTask{MeetingID: mid, Attempt: 0})
		}
	}
}

func (w *QCWorker) pollDueProbes(ctx context.Context) {
	if w.rdb == nil {
		return
	}
	avail := w.maxSlots - len(w.sem)
	if avail <= 0 {
		return // 当前 Pod 槽位已满，留给其他空闲静默热备 Pod 立即抢占
	}
	fetchCount := int64(avail)
	if fetchCount > 64 {
		fetchCount = 64
	}
	nowStr := strconv.FormatInt(time.Now().Unix(), 10)
	items, err := w.rdb.ZRangeByScore(ctx, ProbeQueueKey, &redis.ZRangeBy{
		Min:   "-inf",
		Max:   nowStr,
		Count: fetchCount,
	}).Result()
	if err != nil || len(items) == 0 {
		return
	}
	for _, raw := range items {
		// 非阻塞占本地槽位；若刚好满则立即停止抢占，不从 ZSET 删除
		select {
		case w.sem <- struct{}{}:
		default:
			return
		}
		removed, _ := w.rdb.ZRem(ctx, ProbeQueueKey, raw).Result()
		if removed == 0 {
			<-w.sem
			continue // 已被其他静默热备 Pod 抢占消费
		}
		var task ProbeTask
		if json.Unmarshal([]byte(raw), &task) != nil {
			<-w.sem
			continue
		}
		go func(t ProbeTask) {
			defer func() {
				<-w.sem
				w.publishHeartbeat(ctx)
			}()
			w.executeProbe(ctx, t)
		}(task)
	}
}

func (w *QCWorker) runProbeWithSlot(ctx context.Context, task ProbeTask) {
	w.sem <- struct{}{}
	defer func() {
		<-w.sem
		w.publishHeartbeat(ctx)
	}()
	w.executeProbe(ctx, task)
}

func (w *QCWorker) executeProbe(ctx context.Context, task ProbeTask) {
	lockKey := fmt.Sprintf("meeting_elf:qc:lock:%d", task.MeetingID)
	if w.rdb != nil {
		ok, _ := w.rdb.SetNX(ctx, lockKey, "1", 5*time.Minute).Result()
		if !ok {
			return
		}
		defer w.rdb.Del(ctx, lockKey)
	}

	// 幂等防护：若该会议已产出最新质检结果或已判定不质检，直接归档跳过，绝不重复推送卡片
	var alreadyDone bool
	if w.store.Pool.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM qc_records
			WHERE meeting_id = $1 AND is_latest = TRUE AND status IN ('已质检', '不质检')
		)
	`, task.MeetingID).Scan(&alreadyDone) == nil && alreadyDone {
		_, _ = w.store.Pool.Exec(ctx, `UPDATE meetings SET status = '已归档', updated_at = NOW() WHERE id = $1 AND status <> '已归档'`, task.MeetingID)
		return
	}

	var title, topicLabel, meetingNo, roomName, deptName, orgOpenID, orgName, attMode, feishuEventID string
	var topicID *int64
	var startAt, endAt time.Time
	var humanInvited int
	var manualSensitive, enableMinutes bool
	var bookedAttendeeIDs []string

	err := w.store.Pool.QueryRow(ctx, `
		SELECT title, topic_label, topic_id, COALESCE(meeting_no,''), COALESCE(room_name,'线上视频会议'), stat_dept_name,
		       organizer_open_id, organizer_name, attendance_mode, planned_start_at, planned_end_at,
		       human_invited_count, is_manual_sensitive, enable_minutes,
		       COALESCE(feishu_event_id,''), COALESCE(attendee_open_ids, ARRAY[]::TEXT[])
		FROM meetings WHERE id = $1
	`, task.MeetingID).Scan(
		&title, &topicLabel, &topicID, &meetingNo, &roomName, &deptName,
		&orgOpenID, &orgName, &attMode, &startAt, &endAt,
		&humanInvited, &manualSensitive, &enableMinutes,
		&feishuEventID, &bookedAttendeeIDs,
	)
	if err != nil || meetingNo == "" || !enableMinutes {
		return
	}

	defer w.clearActiveJob(ctx, task.MeetingID)
	w.setActiveJob(ctx, task.MeetingID, title, roomName, "探测飞书智能纪要")
	w.activeMu.Lock()
	if j, ok := w.activeJobs[task.MeetingID]; ok {
		j.MeetingNo = meetingNo
		w.activeJobs[task.MeetingID] = j
	}
	w.activeMu.Unlock()
	w.updateJobNode(ctx, task.MeetingID, "trigger", "passed", fmt.Sprintf("散会快探队列命中（第 %d 次探测 · 会议号 %s）", task.Attempt+1, meetingNo), fmt.Sprintf("第%d次", task.Attempt+1), w.cfg.PodName, 12, "探测飞书智能纪要")
	w.updateJobNode(ctx, task.MeetingID, "worker_pool", "passed", fmt.Sprintf("热备 Worker 抢占槽位并加分布式锁（%s）", w.cfg.PodName), "已分配", w.cfg.PodName, 8, "探测飞书智能纪要")
	w.updateJobNode(ctx, task.MeetingID, "feishu_fetch", "running", fmt.Sprintf("正在通过飞书令牌桶拉取会议 %s 的智能纪要与逐字稿…", meetingNo), "拉取中", w.cfg.PodName, 0, "飞书拉取与限流阀")

	// 前置硬过滤检查
	if reason := w.CheckHardFilter(ctx, title, "", humanInvited, int(endAt.Sub(startAt).Minutes()), manualSensitive); reason != "" {
		w.updateJobNode(ctx, task.MeetingID, "feishu_fetch", "passed", "已跳过拉取（前置规则匹配）", "跳过", w.cfg.PodName, 5, "硬过滤与质量门控")
		w.updateJobNode(ctx, task.MeetingID, "hard_gate", "blocked", "0 Token 硬过滤拦截："+reason, "已拦截", w.cfg.PodName, 5, "硬过滤拦截")
		qcID, _ := w.SaveExcludedRecord(ctx, task.MeetingID, deptName, topicLabel, reason)
		w.finishJobTrace(ctx, task.MeetingID, "blocked", qcID, "硬过滤拦截："+reason)
		return
	}

	started := time.Now()
	queryEnd := endAt.Add(4 * time.Hour)
	if minEnd := time.Now().Add(1 * time.Hour); minEnd.After(queryEnd) {
		queryEnd = minEnd
	}
	fetched, err := w.feishu.FetchIndependentMinutes(ctx, meetingNo, startAt.Add(-30*time.Minute).Unix(), queryEnd.Unix())
	ms := int(time.Since(started).Milliseconds())
	if err != nil || fetched == nil || fetched.State != "read" {
		state := "err"
		errMsg := ""
		if err != nil {
			errMsg = err.Error()
		}
		if fetched != nil {
			state = fetched.State
		}
		// 会议仍在进行中或尚未到计划结束时间且未开始，不刷屏记录失败日志，由 45s 巡检静默继续等待
		if state == "ongoing" || (state == "no_meeting" && time.Now().Before(endAt)) {
			if state == "ongoing" {
				_, _ = w.store.Pool.Exec(ctx, `UPDATE meetings SET status = '进行中', updated_at = NOW() WHERE id = $1 AND status = '待开始'`, task.MeetingID)
			}
			w.updateJobNode(ctx, task.MeetingID, "feishu_fetch", "idle", "会议仍在进行中或尚未散会，等待下次探测", "等待中", w.cfg.PodName, int64(ms), "等待会议结束")
			return
		}
		log.Printf("[qc-probe] pod=%s meeting=%d no=%s attempt=%d state=%s err=%s", w.cfg.PodName, task.MeetingID, meetingNo, task.Attempt+1, state, errMsg)
		w.store.RecordTaskRun(ctx, task.MeetingID, "fast_probe", task.Attempt+1, "probe_minutes", "retry_wait", state+": "+errMsg, ms)
		w.updateJobNode(ctx, task.MeetingID, "feishu_fetch", "running", fmt.Sprintf("智能纪要暂未就绪（%s），已排入重试队列", state), "等待纪要", w.cfg.PodName, int64(ms), "等待飞书纪要生成")
		if state == "waiting_summary" {
			// 智能纪要正在生成中，30s 后快速重试
			_ = w.ScheduleFastProbe(ctx, task.MeetingID, time.Now().Add(30*time.Second), task.Attempt+1)
			return
		}
		if task.Attempt+1 < len(ProbeDelays) {
			nextAt := time.Now().Add(ProbeDelays[task.Attempt+1])
			_ = w.ScheduleFastProbe(ctx, task.MeetingID, nextAt, task.Attempt+1)
		}
		return
	}

	log.Printf("[qc-probe] pod=%s meeting=%d no=%s 命中独立智能纪要 mode=%s actualMins=%d humans=%d", w.cfg.PodName, task.MeetingID, meetingNo, fetched.SourceMode, fetched.ActualMinutes, fetched.HumanAttendees)
	w.store.RecordTaskRun(ctx, task.MeetingID, "fast_probe", task.Attempt+1, "probe_minutes", "success", "已拉取独立智能纪要("+fetched.SourceMode+")", ms)
	w.updateJobNode(ctx, task.MeetingID, "feishu_fetch", "passed", fmt.Sprintf("双源拉取成功（模式 %s · 实到 %d 人 · 时长 %d 分钟）", fetched.SourceMode, fetched.HumanAttendees, fetched.ActualMinutes), fetched.SourceMode, w.cfg.PodName, int64(ms), "硬过滤与质量门控")
	transcriptURL := ""
	if fetched.TranscriptDocToken != "" {
		transcriptURL = fmt.Sprintf("https://feishu.cn/docx/%s", fetched.TranscriptDocToken)
	}
	// 汇总全部真人参会人 open_id（发起人 + 预约参会人 + 飞书日程参会人 + VC/纪要参会人）
	recipientOpenIDs := []string{}
	seenRec := map[string]bool{}
	addRec := func(ids ...string) {
		for _, id := range ids {
			if strings.HasPrefix(id, "ou_") && !seenRec[id] {
				seenRec[id] = true
				recipientOpenIDs = append(recipientOpenIDs, id)
			}
		}
	}
	addRec(orgOpenID)
	addRec(bookedAttendeeIDs...)
	addRec(fetched.AttendeeOpenIDs...)
	if feishuEventID != "" {
		addRec(w.feishu.ListEventAttendeeOpenIDs(ctx, feishuEventID)...)
	}

	// 回写实际时长、实到人数、VC 会议 ID 与参会人列表
	_, _ = w.store.Pool.Exec(ctx, `
		UPDATE meetings
		SET feishu_vc_meeting_id = COALESCE(NULLIF($2,''), feishu_vc_meeting_id),
		    actual_duration_mins = CASE WHEN $3 > 0 THEN $3 ELSE actual_duration_mins END,
		    human_attended_count = CASE WHEN $4 > 0 THEN $4 ELSE human_attended_count END,
		    attendee_open_ids = CASE WHEN cardinality($5::text[]) > 0 THEN $5::text[] ELSE attendee_open_ids END,
		    updated_at = NOW()
		WHERE id = $1
	`, task.MeetingID, fetched.VCMeetingID, fetched.ActualMinutes, fetched.HumanAttendees, recipientOpenIDs)

	res, evalErr := w.EvaluateAndPersist(ctx, EvaluateMeetingInput{
		MeetingID:          task.MeetingID,
		Title:              title,
		TopicLabel:         topicLabel,
		TopicID:            topicID,
		DeptName:           deptName,
		OrganizerOpenID:    orgOpenID,
		OrganizerName:      orgName,
		RecipientOpenIDs:   recipientOpenIDs,
		AttendanceMode:     attMode,
		PlannedMins:        int(endAt.Sub(startAt).Minutes()),
		ActualMins:         fetched.ActualMinutes,
		HumanInvited:       humanInvited,
		HumanAttended:      fetched.HumanAttendees,
		ManualSensitive:    manualSensitive,
		SourceMode:         fetched.SourceMode,
		RawTranscript:      fetched.RawContent,
		VerbatimTranscript: fetched.VerbatimContent,
		SummaryParagraphs:  fetched.SummaryParagraphs,
		VerbatimParagraphs: fetched.VerbatimParagraphs,
		SpeakerStats:       fetched.SpeakerStats,
		AttendeeNames:      fetched.AttendeeNames,
		MediaManifest:      fetched.MediaManifest,
		MinutesURL:         fmt.Sprintf("https://feishu.cn/docx/%s", fetched.NoteDocToken),
		TranscriptURL:      transcriptURL,
		SendFeishuCard:     true,
	})
	if evalErr != nil {
		w.totalFailed.Add(1)
		log.Printf("[qc-probe] pod=%s meeting=%d 自动质检失败: %v", w.cfg.PodName, task.MeetingID, evalErr)
	} else {
		w.totalDone.Add(1)
		log.Printf("[qc-probe] pod=%s meeting=%d 自动质检与全员推送完成: status=%v qcId=%v recipients=%d", w.cfg.PodName, task.MeetingID, res["status"], res["qcId"], len(recipientOpenIDs))
	}
}

func (w *QCWorker) CheckHardFilter(ctx context.Context, title, transcript string, humanCount, durationMins int, manualSensitive bool) string {
	pCfg := w.GetPipelineConfig(ctx)
	minHumans := pCfg.HardGate.MinHumans
	if minHumans <= 0 {
		minHumans = 2
	}
	minMins := pCfg.HardGate.MinMinutes
	if minMins <= 0 {
		minMins = 5
	}
	var reasons []string
	if manualSensitive {
		reasons = append(reasons, "发起人开启「敏感会议手动豁免」")
	}
	if humanCount > 0 && humanCount < minHumans {
		reasons = append(reasons, fmt.Sprintf("剔除会议精灵机器人后真实人类参会数 < %d（仅 %d 人，不参与质检）", minHumans, humanCount))
	}
	if durationMins > 0 && durationMins < minMins {
		reasons = append(reasons, fmt.Sprintf("无效短会（实际时长 %d 分钟 < %d 分钟阈值）", durationMins, minMins))
	}
	if casualVideoRegex.MatchString(strings.TrimSpace(title)) || casualCallRegex.MatchString(strings.TrimSpace(title)) {
		reasons = append(reasons, "命中默认无主题临时通话正则")
	}
	combined := title + " " + transcript
	var hits []string
	for _, kw := range w.store.GetSensitiveKeywords(ctx) {
		if kw != "" && strings.Contains(combined, kw) {
			hits = append(hits, kw)
		}
	}
	if len(hits) > 0 {
		reasons = append(reasons, "命中敏感词库："+strings.Join(hits, "、"))
	}
	return strings.Join(reasons, "；")
}

func (w *QCWorker) SaveExcludedRecord(ctx context.Context, meetingID int64, deptName, topicLabel, reason string) (int64, error) {
	code := fmt.Sprintf("QC-%s-%d", time.Now().Format("20060102"), time.Now().UnixNano()%100000)
	idem := fmt.Sprintf("%d:excluded:%d", meetingID, time.Now().Unix())
	var id int64
	err := w.store.Pool.QueryRow(ctx, `
		INSERT INTO qc_records (
			qc_code, meeting_id, idempotency_key, standard_version,
			dept_snapshot_name, topic_label_snapshot, status,
			exclude_or_recall_reason, included_in_stats, summary_line, model_name
		) VALUES ($1,$2,$3,'v2.1',$4,$5,'不质检',$6,FALSE,'按规则不参与质检','Hard-Filter Engine')
		RETURNING id
	`, code, meetingID, idem, deptName, topicLabel, reason).Scan(&id)
	return id, err
}

type EvaluateMeetingInput struct {
	MeetingID          int64
	Title              string
	TopicLabel         string
	TopicID            *int64
	DeptName           string
	OrganizerOpenID    string
	OrganizerName      string
	RecipientOpenIDs   []string
	AttendanceMode     string
	PlannedMins        int
	ActualMins         int
	HumanInvited       int
	HumanAttended      int
	ManualSensitive    bool
	SourceMode         string
	RawTranscript      string
	VerbatimTranscript string
	SummaryParagraphs  []feishu.DocParagraph
	VerbatimParagraphs []feishu.DocParagraph
	SpeakerStats       []feishu.SpeakerStat
	AttendeeNames      []string
	MediaManifest      []feishu.MediaItem
	MinutesURL         string
	TranscriptURL      string
	SendFeishuCard     bool
}

func (w *QCWorker) EvaluateAndPersist(ctx context.Context, in EvaluateMeetingInput) (map[string]any, error) {
	// 若由手动拉取/重跑直接进入 EvaluateAndPersist，确保在途任务表也有记录并补齐前置节点
	if in.MeetingID > 0 {
		w.activeMu.RLock()
		_, alreadyActive := w.activeJobs[in.MeetingID]
		w.activeMu.RUnlock()
		if !alreadyActive {
			w.setActiveJob(ctx, in.MeetingID, in.Title, "", "硬过滤与质量门控")
			defer w.clearActiveJob(ctx, in.MeetingID)
			w.updateJobNode(ctx, in.MeetingID, "trigger", "passed", "手动触发或自动队列触发质检", "已触发", w.cfg.PodName, 5, "")
			w.updateJobNode(ctx, in.MeetingID, "worker_pool", "passed", fmt.Sprintf("执行节点：%s", w.cfg.PodName), "已分配", w.cfg.PodName, 5, "")
			w.updateJobNode(ctx, in.MeetingID, "feishu_fetch", "passed", fmt.Sprintf("纪要已就绪（模式 %s · 实到 %d 人）", in.SourceMode, in.HumanAttended), "已就绪", w.cfg.PodName, 10, "")
		}
	}
	// 1. 两层三态安全门控（L1 0-Token 快筛 + L2 轻量 AI 语义复核 + 切片级局部遮蔽）
	w.updateJobNode(ctx, in.MeetingID, "hard_gate", "running", "正在执行 0-Token 硬过滤与 AI 三态敏感语义复核…", "校验中", w.cfg.PodName, 0, "硬过滤与智能安全门控")
	filterText := in.RawTranscript
	if in.VerbatimTranscript != "" {
		filterText = filterText + "\n" + in.VerbatimTranscript
	}
	gateRes := w.EvaluateSensitiveGate(ctx, SensitiveGateInput{
		Title:           in.Title,
		Transcript:      filterText,
		DeptName:        in.DeptName,
		HumanCount:      in.HumanInvited,
		DurationMins:    in.ActualMins,
		ManualSensitive: in.ManualSensitive,
	})
	if gateRes.Blocked {
		id, err := w.SaveExcludedRecord(ctx, in.MeetingID, in.DeptName, in.TopicLabel, gateRes.Reason)
		w.updateJobNode(ctx, in.MeetingID, "hard_gate", "blocked", gateRes.Reason, "已拦截", w.cfg.PodName, maxInt64(10, gateRes.LatencyMs), "安全门控拦截")
		w.finishJobTrace(ctx, in.MeetingID, "blocked", id, gateRes.Reason)
		// 即便敏感/保密会不质检，也按合规留痕异步归档全文，同时硬锁 recall_allowed=false 彻底阻断跨会 AI 召回
		if w.archive != nil && in.MeetingID > 0 && (strings.TrimSpace(in.RawTranscript) != "" || strings.TrimSpace(in.VerbatimTranscript) != "") {
			go func(req ArchiveMeetingRequest) {
				actx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				_ = w.archive.ArchiveMeeting(actx, req)
			}(ArchiveMeetingRequest{
				MeetingID:         in.MeetingID,
				Title:             in.Title,
				DeptName:          in.DeptName,
				TopicID:           in.TopicID,
				TopicLabel:        in.TopicLabel,
				MeetingDate:       time.Now().Format("2006-01-02"),
				AttendeeOpenIDs:   in.RecipientOpenIDs,
				AttendeeNames:     in.AttendeeNames,
				SummaryText:       "敏感/保密会议（已封存，禁止 AI 语义召回）",
				RawTranscript:     in.RawTranscript,
				VerbatimText:      in.VerbatimTranscript,
				SensitivityLevel:  gateRes.SensitivityLevel,
				SensitivityReason: gateRes.Reason,
				RecallAllowed:     false,
			})
		}
		return map[string]any{"qcId": id, "status": "不质检", "excludeReason": gateRes.Reason, "gateVerdict": gateRes}, err
	}
	gateBadge := "已放行"
	if gateRes.Verdict == "PARTIAL_SENSITIVE" {
		gateBadge = "局部遮蔽放行"
	} else if gateRes.Verdict == "FALSE_POSITIVE" {
		gateBadge = "AI误报放行"
	}
	w.updateJobNode(ctx, in.MeetingID, "hard_gate", "passed", fmt.Sprintf("%s（时长 %d 分钟 · 参会 %d 人）", gateRes.Reason, in.ActualMins, in.HumanAttended), gateBadge, w.cfg.PodName, maxInt64(10, gateRes.LatencyMs), "双路语义召回与主检质检中")

	sourceMode := in.SourceMode
	if sourceMode == "" {
		if in.RawTranscript != "" && in.VerbatimTranscript != "" {
			sourceMode = "dual_source"
		} else if in.VerbatimTranscript != "" {
			sourceMode = "verbatim_only"
		} else {
			sourceMode = "summary_only"
		}
	}

	hashInput := sourceMode + "\n" + in.RawTranscript + "\n---\n" + in.VerbatimTranscript
	sum := sha256.Sum256([]byte(hashInput))
	contentHash := hex.EncodeToString(sum[:])
	idemKey := fmt.Sprintf("%d:%s:v2.2", in.MeetingID, contentHash[:16])

	// 组装统一段落池（优先使用 Docx 树形解析得到的双源段落，彻底杜绝冒号假发言人）
	paragraphs := buildUnifiedParagraphs(in.SummaryParagraphs, in.VerbatimParagraphs, in.RawTranscript)
	paraJSON, _ := json.Marshal(paragraphs)

	speakerStats := in.SpeakerStats
	if speakerStats == nil {
		speakerStats = []feishu.SpeakerStat{}
	}
	attendeeNames := in.AttendeeNames
	if attendeeNames == nil {
		attendeeNames = []string{}
	}
	mediaManifest := in.MediaManifest
	if mediaManifest == nil {
		mediaManifest = []feishu.MediaItem{}
	}
	metaJSON, _ := json.Marshal(map[string]any{
		"sourceMode":    sourceMode,
		"speakerStats":  speakerStats,
		"attendeeNames": attendeeNames,
		"mediaManifest": mediaManifest,
	})

	effectiveChars := len([]rune(in.RawTranscript))
	if vc := len([]rune(in.VerbatimTranscript)); vc > effectiveChars {
		effectiveChars = vc
	}

	var transcriptID int64
	_ = w.store.Pool.QueryRow(ctx, `
		INSERT INTO meeting_transcripts (
			meeting_id, version_no, content_hash, raw_text, paragraphs, char_count, minutes_url,
			source_mode, transcript_url, verbatim_text, structured_meta
		)
		VALUES ($1, COALESCE((SELECT MAX(version_no)+1 FROM meeting_transcripts WHERE meeting_id=$1), 1), $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10::jsonb)
		RETURNING id
	`, in.MeetingID, contentHash, in.RawTranscript, string(paraJSON), effectiveChars, in.MinutesURL,
		sourceMode, in.TranscriptURL, in.VerbatimTranscript, string(metaJSON)).Scan(&transcriptID)

	// 2. 拉取同「关联事项」最近 2–3 场只读背景摘要
	priorSummaries, priorIDs := w.store.RecentTopicSummaries(ctx, in.TopicID, in.MeetingID)
	if priorSummaries == nil {
		priorSummaries = []db.PriorSummary{}
	}

	// 3. 调用 Python 无状态 AI 质检引擎（双源融合结构化载荷）
	pyStats := make([]map[string]any, 0, len(speakerStats))
	for _, st := range speakerStats {
		pyStats = append(pyStats, map[string]any{
			"speaker":    st.Speaker,
			"turn_count": st.TurnCount,
			"char_count": st.CharCount,
			"share_pct":  st.SharePct,
		})
	}
	pCfg := w.GetPipelineConfig(ctx)
	gateMinChars := pCfg.HardGate.MinChars
	if gateMinChars <= 0 {
		gateMinChars = 150
	}
	wm := w.store.GetWeightMatrix(ctx)
	// 2.5 双路语义上下文预召回（每场会议仅算 1 次查询向量 + 1 次 OpenSearch 混合检索，主检与三裁判复用）
	memCfg := w.store.GetMemoryConfig(ctx)
	var queryEmb []float32
	if w.memory != nil {
		queryEmb = w.memory.GetQueryEmbeddingCached(ctx, memCfg, in.Title+" "+in.TopicLabel+" "+filterText)
	}
	var relatedMeetings []RelatedMeetingHit
	if w.archive != nil && memCfg.ArchiveRecallEnabled {
		relatedMeetings = w.archive.SearchRelatedMeetings(ctx, RelatedMeetingSearchInput{
			CurrentMeetingID: in.MeetingID,
			Title:            in.Title,
			DeptName:         in.DeptName,
			TopicID:          in.TopicID,
			TopicLabel:       in.TopicLabel,
			AttendeeOpenIDs:  in.RecipientOpenIDs,
			QueryText:        filterText,
			QueryEmbedding:   queryEmb,
			Limit:            memCfg.ArchiveTopMeetings,
		})
	}

	aiReq := map[string]any{
		"request_id":      fmt.Sprintf("req_%d", time.Now().UnixNano()),
		"idempotency_key": idemKey,
		"meeting": map[string]any{
			"meeting_id":           in.MeetingID,
			"title":                in.Title,
			"topic_label":          in.TopicLabel,
			"planned_minutes":      in.PlannedMins,
			"actual_minutes":       in.ActualMins,
			"attendance_mode":      in.AttendanceMode,
			"human_invited_count":  in.HumanInvited,
			"human_attended_count": in.HumanAttended,
			"organizer_name":       in.OrganizerName,
			"dept_name":            in.DeptName,
		},
		"transcript": map[string]any{
			"content_hash":   contentHash,
			"source_mode":    sourceMode,
			"raw_text":       in.RawTranscript,
			"verbatim_text":  in.VerbatimTranscript,
			"paragraphs":     paragraphs,
			"speaker_stats":  pyStats,
			"attendee_names": attendeeNames,
		},
		"prior_context": map[string]any{
			"enabled":          len(priorSummaries) > 0,
			"recent_summaries": priorSummaries,
		},
		"related_meetings": relatedMeetings,
		"standard": map[string]any{
			"version":            wm.Version,
			"gate_min_chars":     gateMinChars,
			"type_weight_matrix": wm.ToPythonMap(),
		},
		"_topic_id":            in.TopicID,
		"_query_embedding":     queryEmb,
		"_record_memory_event": true,
	}

	w.updateJobNode(ctx, in.MeetingID, "ai_primary", "running", fmt.Sprintf("正在调用主检 Agent 对 %d 字纪要进行 6 维深度评分与原文锚定…", effectiveChars), "推理中", "", 0, "主检 Agent 深度质检中")
	aiStarted := time.Now()
	aiResp, err := w.CallPythonEngine(ctx, w.EnrichAgentPayload(ctx, "primary", aiReq, in.Title, in.RawTranscript))
	if err != nil {
		w.store.RecordTaskRun(ctx, in.MeetingID, "evaluate", 1, "llm_eval", "failed", err.Error(), 0)
		w.updateJobNode(ctx, in.MeetingID, "ai_primary", "error", "主检引擎调用失败："+err.Error(), "失败", "", time.Since(aiStarted).Milliseconds(), "主检引擎异常")
		w.finishJobTrace(ctx, in.MeetingID, "error", 0, "主检引擎异常")
		return nil, err
	}
	aiElapsed := time.Since(aiStarted).Milliseconds()

	// 4. 事务落库双轨评分与摘要
	statusStr := "已质检"
	included := true
	if aiResp["status"] == "INSUFFICIENT" {
		statusStr = "信息不足"
		included = false
	} else if aiResp["status"] == "FAILED" {
		statusStr = "质检失败"
		included = false
	}

	det, _ := aiResp["deterministic_result"].(map[string]any)
	tel, _ := aiResp["telemetry"].(map[string]any)
	primaryPod := strField(tel, "pod_name")
	primaryModel := strField(tel, "model_name")

	var totalVal *int
	if t, ok := det["total_score"].(float64); ok {
		iv := int(t)
		totalVal = &iv
	}
	var gradeVal *string
	if g, ok := det["grade"].(string); ok && g != "" {
		gradeVal = &g
	}

	if statusStr == "信息不足" {
		w.updateJobNode(ctx, in.MeetingID, "ai_primary", "blocked", fmt.Sprintf("纪要质量门控拦截（%s）", strField(aiResp, "insufficient_reason")), "信息不足", primaryPod, aiElapsed, "纪要信息不足")
	} else if statusStr == "质检失败" {
		w.updateJobNode(ctx, in.MeetingID, "ai_primary", "error", "主检 Agent 评分失败", "失败", primaryPod, aiElapsed, "主检评分失败")
	} else {
		badgeTxt := "已完成"
		if gradeVal != nil && totalVal != nil {
			badgeTxt = fmt.Sprintf("%s %d/30", *gradeVal, *totalVal)
		}
		w.updateJobNode(ctx, in.MeetingID, "ai_primary", "passed", fmt.Sprintf("主检完成：%s · 模型 %s · 会型 %s", badgeTxt, primaryModel, strField(aiResp, "meeting_type")), badgeTxt, primaryPod, aiElapsed, "质检落库与仲裁推送")
	}
	doubtfulCnt := 0
	if d, ok := det["doubtful_count"].(float64); ok {
		doubtfulCnt = int(d)
	}

	scoresJSON, _ := json.Marshal(aiResp["scores"])
	triggersJSON, _ := json.Marshal(det["rule_triggers"])
	contJSON, _ := json.Marshal(aiResp["continuity_notes"])
	sugsJSON, _ := json.Marshal(aiResp["suggestions"])

	// 将旧记录标为非最新
	_, _ = w.store.Pool.Exec(ctx, `UPDATE qc_records SET is_latest = FALSE WHERE meeting_id = $1`, in.MeetingID)

	qcCode := fmt.Sprintf("QC-%s-%d", time.Now().Format("20060102"), time.Now().UnixNano()%100000)
	var qcID int64
	err = w.store.Pool.QueryRow(ctx, `
		INSERT INTO qc_records (
			qc_code, meeting_id, transcript_id, idempotency_key, standard_version,
			weight_template_name, meeting_type, meeting_type_reason,
			dept_snapshot_name, topic_label_snapshot, prior_context_meeting_ids,
			ai_scores, ai_total, ai_grade, final_scores, final_total, final_grade,
			doubtful_count, conversion_note, rule_triggers, topic_alignment_note,
			continuity_notes, suggestions, summary_line, status, insufficient_reason,
			included_in_stats, is_latest, model_name, prompt_tokens, completion_tokens,
			latency_ms, quote_verified_rate, raw_llm_output
		) VALUES (
			$1,$2,$3,$4,'v2.1',$5,$6,$7,$8,$9,$10,
			$11::jsonb,$12,$13,$11::jsonb,$12,$13,
			$14,$15,$16::jsonb,$17,$18::jsonb,$19::jsonb,$20,$21,$22,
			$23,TRUE,$24,$25,$26,$27,$28,$29
		)
		ON CONFLICT (idempotency_key) DO UPDATE SET updated_at = NOW()
		RETURNING id
	`,
		qcCode, in.MeetingID, transcriptID, idemKey,
		strField(aiResp, "weight_template_name"),
		strField(aiResp, "meeting_type"),
		strField(aiResp, "meeting_type_reason"),
		in.DeptName, in.TopicLabel, priorIDs,
		string(scoresJSON), totalVal, gradeVal,
		doubtfulCnt, det["conversion_note"], string(triggersJSON),
		strField(aiResp, "topic_alignment_note"),
		string(contJSON), string(sugsJSON),
		strField(aiResp, "summary_line"), statusStr, aiResp["insufficient_reason"],
		included,
		strField(tel, "model_name"),
		intField(tel, "prompt_tokens"),
		intField(tel, "completion_tokens"),
		intField(tel, "latency_ms"),
		floatField(tel, "quote_verified_rate"),
		strField(tel, "raw_llm_output"),
	).Scan(&qcID)
	if err != nil {
		return nil, err
	}

	// 将主检 Agent 完整推理响应（含 trace_steps、reasoning_content、pod_name）同步归档至 qc_ab_runs(ab_group='primary')，供台账随时点击回放质检思考全过程
	if rawPrimaryResp, mErr := json.Marshal(aiResp); mErr == nil {
		pStatus := strField(aiResp, "status")
		pMType := strField(aiResp, "meeting_type")
		pModel := strField(tel, "model_name")
		pQRate := floatField(tel, "quote_verified_rate")
		pLat := intField(tel, "latency_ms")
		if pLat <= 0 {
			pLat = int(aiElapsed)
		}
		_, _ = w.store.Pool.Exec(ctx, `
			INSERT INTO qc_ab_runs (
				meeting_id, idempotency_key, ab_group, status, meeting_type, total_score, grade,
				baseline_total, baseline_grade, baseline_meeting_type, doubtful_count, quote_verified_rate,
				model_name, prompt_tokens, completion_tokens, latency_ms, error_message, response
			) VALUES ($1,$2,'primary',$3,$4,$5,$6,$5,$6,$4,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
		`, in.MeetingID, idemKey, pStatus, pMType, totalVal, gradeVal, doubtfulCnt, pQRate,
			pModel, intField(tel, "prompt_tokens"), intField(tel, "completion_tokens"), pLat,
			strField(aiResp, "insufficient_reason"), string(rawPrimaryResp))
	}

	// 沉淀单场精炼摘要供同「关联事项」下次会议只读参考，并异步触发 OpenSearch 全文切片归档 + Agent 自动学习记忆
	if statusStr == "已质检" {
		var learnedSummary string
		var learnedDecisions []string
		if nextSum, ok := aiResp["summary_for_next_meeting"].(map[string]any); ok {
			sumText := strField(nextSum, "summary_text")
			learnedSummary = sumText
			if rawDecs, ok := nextSum["key_decisions"].([]any); ok {
				for _, d := range rawDecs {
					if ds, ok := d.(string); ok && strings.TrimSpace(ds) != "" {
						learnedDecisions = append(learnedDecisions, strings.TrimSpace(ds))
					}
				}
			}
			decsB, _ := json.Marshal(nextSum["key_decisions"])
			issuesB, _ := json.Marshal(nextSum["key_open_issues"])
			_, _ = w.store.Pool.Exec(ctx, `
				INSERT INTO meeting_summaries (meeting_id, topic_id, summary_text, key_decisions, key_open_issues, is_visible_to_rag)
				VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,TRUE)
				ON CONFLICT (meeting_id) DO UPDATE SET summary_text = EXCLUDED.summary_text, key_decisions = EXCLUDED.key_decisions, updated_at = NOW()
			`, in.MeetingID, in.TopicID, sumText, string(decsB), string(issuesB))
			if in.TopicID != nil && sumText != "" {
				_, _ = w.store.Pool.Exec(ctx, `UPDATE meeting_topics SET latest_summary = $1, updated_at = NOW() WHERE id = $2`, sumText, *in.TopicID)
			}
		}
		_, _ = w.store.Pool.Exec(ctx, `UPDATE meetings SET status = '已归档', updated_at = NOW() WHERE id = $1`, in.MeetingID)

		// 异步全文切片归档 OpenSearch（带切片级局部遮蔽）
		if w.archive != nil && in.MeetingID > 0 {
			var meetingNo string
			_ = w.store.Pool.QueryRow(ctx, `SELECT COALESCE(meeting_no,'') FROM meetings WHERE id=$1`, in.MeetingID).Scan(&meetingNo)
			go func(req ArchiveMeetingRequest) {
				actx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
				defer cancel()
				_ = w.archive.ArchiveMeeting(actx, req)
			}(ArchiveMeetingRequest{
				MeetingID:         in.MeetingID,
				MeetingNo:         meetingNo,
				Title:             in.Title,
				DeptName:          in.DeptName,
				TopicID:           in.TopicID,
				TopicLabel:        in.TopicLabel,
				MeetingDate:       time.Now().Format("2006-01-02"),
				AttendeeOpenIDs:   in.RecipientOpenIDs,
				AttendeeNames:     in.AttendeeNames,
				SummaryText:       learnedSummary,
				KeyDecisions:      learnedDecisions,
				RawTranscript:     in.RawTranscript,
				VerbatimText:      in.VerbatimTranscript,
				SensitivityLevel:  gateRes.SensitivityLevel,
				SensitivityReason: gateRes.Reason,
				RecallAllowed:     gateRes.RecallAllowed,
				SensitiveSnippets: gateRes.SensitiveSnippets,
			})
		}

		// 异步从本次质检中提炼候选记忆（仅非涉密可召回会议参与学习，遵循双轨二次印证晋升）
		if w.memory != nil && gateRes.RecallAllowed {
			w.memory.LearnFromMeetingAsync(
				in.MeetingID, in.Title, in.DeptName, in.TopicID, in.TopicLabel,
				learnedSummary, learnedDecisions, in.RawTranscript,
			)
		}

		// 三裁判 Agent 交叉投票校验（B 组 Hermes + D 组 Kimi K3.1 Pro + C 组 Qwen4-Max）
		blockPushByTribunal := false
		if pCfg.Tribunal.Enabled {
			if pCfg.Tribunal.Mode == "sync_gate" {
				w.setActiveJob(ctx, in.MeetingID, in.Title, "", "三裁判投票仲裁中")
				tCtx, tCancel := context.WithTimeout(ctx, time.Duration(pCfg.Tribunal.SyncTimeoutSec)*time.Second)
				verdict := w.RunTribunalVoting(tCtx, in.MeetingID, qcID, idemKey, aiReq, aiResp, pCfg)
				tCancel()
				if verdict.Status == "CONSENSUS_DISPUTED" {
					switch pCfg.Tribunal.OnDispute {
					case "block_push":
						blockPushByTribunal = true
						verdict.PushBlocked = true
						_, _ = w.store.Pool.Exec(ctx, `UPDATE qc_records SET status = '复核中', updated_at = NOW() WHERE id = $1`, qcID)
						if vb, vErr := json.Marshal(verdict); vErr == nil {
							_ = w.store.UpdateQCTribunalResult(ctx, qcID, vb)
						}
					case "median_calibrate":
						calTot := verdict.MedianTotal
						calGr := verdict.MedianGrade
						totalVal = &calTot
						gradeVal = &calGr
						verdict.Calibrated = true
						_, _ = w.store.Pool.Exec(ctx, `UPDATE qc_records SET final_total = $1, final_grade = $2, updated_at = NOW() WHERE id = $3`, calTot, calGr, qcID)
						if vb, vErr := json.Marshal(verdict); vErr == nil {
							_ = w.store.UpdateQCTribunalResult(ctx, qcID, vb)
						}
					}
				}
			} else {
				// 默认异步不堵车模式：立即推送主检卡片，同时后台并行跑三裁判投票并回写 qc_records.tribunal_result
				go func(mid, qid int64, ik string, reqCopy, respCopy map[string]any, cfgCopy PipelineConfig) {
					bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
					defer cancel()
					w.RunTribunalVoting(bgCtx, mid, qid, ik, reqCopy, respCopy, cfgCopy)
				}(in.MeetingID, qcID, idemKey, aiReq, aiResp, pCfg)
			}
		}

		// 同步推送飞书交互卡片给全体人类参会人（发起人 + 全部参会人），若开启灰度影子跑批模式则静默跳过推送
		shadowMode := w.store.GetShadowMode(ctx)
		if shadowMode && in.SendFeishuCard {
			w.store.RecordTaskRun(ctx, in.MeetingID, "feishu_push", 1, "shadow_skip", "success", "灰度影子模式生效，已静默落库未推送员工飞书卡片", 0)
			w.updateJobNode(ctx, in.MeetingID, "feishu_push", "passed", "灰度影子模式生效，已静默落库未推送飞书卡片", "影子跳过", w.cfg.PodName, 5, "质检完成（影子模式）")
		} else if blockPushByTribunal {
			w.updateJobNode(ctx, in.MeetingID, "feishu_push", "blocked", "三裁判争议触发阻断推送，已转入人工复核队列", "已阻断", w.cfg.PodName, 5, "争议阻断推送")
		}
		if !shadowMode && !blockPushByTribunal && in.SendFeishuCard && w.cfg.FeishuReady() && gradeVal != nil && totalVal != nil {
			w.updateJobNode(ctx, in.MeetingID, "feishu_push", "running", "正在向全体参会人推送飞书互动质检卡片…", "推送中", w.cfg.PodName, 0, "推送飞书互动卡片")
			pushStarted := time.Now()
			recipients := []string{}
			seen := map[string]bool{}
			addTarget := func(id string) {
				if strings.HasPrefix(id, "ou_") && !seen[id] {
					seen[id] = true
					recipients = append(recipients, id)
				}
			}
			addTarget(in.OrganizerOpenID)
			if pCfg.FeishuPush.PushAllAttendees {
				for _, id := range in.RecipientOpenIDs {
					addTarget(id)
				}
				// 若调用方未传 RecipientOpenIDs（例如手动拉取入口），再补查库里的 attendee_open_ids 与飞书日程参会人
				if len(recipients) <= 1 && in.MeetingID > 0 {
					var evID string
					var dbAtts []string
					if w.store.Pool.QueryRow(ctx, `SELECT COALESCE(feishu_event_id,''), COALESCE(attendee_open_ids, ARRAY[]::TEXT[]) FROM meetings WHERE id=$1`, in.MeetingID).Scan(&evID, &dbAtts) == nil {
						for _, id := range dbAtts {
							addTarget(id)
						}
						if evID != "" {
							for _, id := range w.feishu.ListEventAttendeeOpenIDs(ctx, evID) {
								addTarget(id)
							}
						}
					}
				}
			}
			cardMinURL := in.MinutesURL
			if !pCfg.FeishuPush.IncludeMinutesBtn {
				cardMinURL = ""
			}
			detailURL := fmt.Sprintf("%s/?tab=qc&id=%d", w.cfg.PublicOrigin, qcID)
			cardDims := []feishu.QCCardDim{}
			if rawScores, ok := aiResp["scores"].([]any); ok {
				for _, rs := range rawScores {
					sm, ok := rs.(map[string]any)
					if !ok {
						continue
					}
					lbl, _ := sm["label"].(string)
					if lbl == "" {
						lbl, _ = sm["key"].(string)
					}
					doubtful, _ := sm["is_doubtful"].(bool)
					var scPtr *int
					if sv, ok := sm["score"].(float64); ok {
						iv := int(sv)
						scPtr = &iv
					}
					cardDims = append(cardDims, feishu.QCCardDim{Label: lbl, Score: scPtr, IsDoubtful: doubtful})
				}
			}
			topActions := []string{}
			if rawSugs, ok := aiResp["suggestions"].([]any); ok {
				for _, rs := range rawSugs {
					sm, ok := rs.(map[string]any)
					if !ok {
						continue
					}
					act, _ := sm["action"].(string)
					owner, _ := sm["owner_role"].(string)
					act = strings.TrimSpace(act)
					if act != "" {
						if owner != "" {
							act = fmt.Sprintf("%s（建议：%s）", act, owner)
						}
						topActions = append(topActions, act)
					}
				}
			}
			cardPayload := feishu.QCCardPayload{
				QCID:          qcID,
				Title:         in.Title,
				Grade:         *gradeVal,
				Total:         *totalVal,
				MeetingType:   strField(aiResp, "meeting_type"),
				OrganizerName: in.OrganizerName,
				DeptName:      in.DeptName,
				ActualMins:    in.ActualMins,
				HumanAttended: in.HumanAttended,
				Summary:       strField(aiResp, "summary_line"),
				Dims:          cardDims,
				TopActions:    topActions,
				DetailURL:     detailURL,
				MinutesURL:    cardMinURL,
			}
			sentMsgIDs := []string{}
			var firstErr string
			for _, targetOID := range recipients {
				msgID, sendErr := w.feishu.SendQCCard(ctx, targetOID, cardPayload)
				if sendErr == nil && msgID != "" {
					sentMsgIDs = append(sentMsgIDs, msgID)
				} else if sendErr != nil {
					log.Printf("[qc-push] 推送质检卡片失败 meeting=%d target=%s: %v", in.MeetingID, targetOID, sendErr)
					if firstErr == "" {
						firstErr = sendErr.Error()
					}
				}
			}
			if len(sentMsgIDs) > 0 {
				msgJSON, _ := json.Marshal(sentMsgIDs)
				_, _ = w.store.Pool.Exec(ctx, `UPDATE qc_records SET feishu_card_msg_ids = $1::jsonb WHERE id = $2`, string(msgJSON), qcID)
				w.store.RecordTaskRun(ctx, in.MeetingID, "push_card", 1, "push_card", "success", fmt.Sprintf("已推送给 %d/%d 位参会人", len(sentMsgIDs), len(recipients)), 0)
				w.updateJobNode(ctx, in.MeetingID, "feishu_push", "passed", fmt.Sprintf("已向 %d/%d 位参会人推送飞书互动质检卡片", len(sentMsgIDs), len(recipients)), fmt.Sprintf("%d/%d人", len(sentMsgIDs), len(recipients)), w.cfg.PodName, time.Since(pushStarted).Milliseconds(), "质检与全员推送已完成")
			} else if firstErr != "" {
				w.store.RecordTaskRun(ctx, in.MeetingID, "push_card", 1, "push_card", "failed", fmt.Sprintf("0/%d 成功: %s", len(recipients), firstErr), 0)
				w.updateJobNode(ctx, in.MeetingID, "feishu_push", "error", fmt.Sprintf("飞书推送失败(0/%d): %s", len(recipients), firstErr), "推送失败", w.cfg.PodName, time.Since(pushStarted).Milliseconds(), "飞书推送异常")
			} else {
				w.updateJobNode(ctx, in.MeetingID, "feishu_push", "passed", "无目标收件人，跳过飞书卡片推送", "无需推送", w.cfg.PodName, time.Since(pushStarted).Milliseconds(), "质检已完成")
			}
		}
		finalSt := "passed"
		if blockPushByTribunal {
			finalSt = "blocked"
		}
		w.finishJobTrace(ctx, in.MeetingID, finalSt, qcID, "质检流水线已完成")
	} else {
		fSt := "blocked"
		if statusStr == "质检失败" {
			fSt = "error"
		}
		w.finishJobTrace(ctx, in.MeetingID, fSt, qcID, statusStr)
	}

	w.store.RecordTaskRun(ctx, in.MeetingID, "evaluate", 1, "llm_eval", "success", statusStr, intField(tel, "latency_ms"))
	return map[string]any{"qcId": qcID, "qcCode": qcCode, "status": statusStr, "result": aiResp}, nil
}

// EnrichAgentPayload 根据数据库最新 Agent 绑定配置（OpenAI 兼容供应商 + 模型 + 温度 + 角色审查提示词）、企业训练样本与精炼 Agent 记忆，动态注入单次推理载荷（无需重启 Pod）
func (w *QCWorker) EnrichAgentPayload(ctx context.Context, agentKey string, base map[string]any, title, transcript string) map[string]any {
	cloned := make(map[string]any, len(base)+3)
	for k, v := range base {
		if strings.HasPrefix(k, "_") {
			continue
		}
		cloned[k] = v
	}
	if w.store == nil || w.store.Pool == nil {
		return cloned
	}
	bindings := w.store.GetAgentBindings(ctx)
	b, ok := bindings.Agents[agentKey]
	if !ok {
		return cloned
	}
	providers := w.store.GetModelProvidersRaw(ctx)
	var prov *db.ModelProvider
	for i := range providers {
		if providers[i].ID == b.ProviderID && providers[i].Enabled {
			prov = &providers[i]
			break
		}
	}
	agentLabel := strings.TrimSpace(b.DisplayName)
	if b.RoleTag != "" {
		agentLabel = fmt.Sprintf("%s · %s", agentLabel, b.RoleTag)
	}
	override := map[string]any{
		"model":          strings.TrimSpace(b.Model),
		"temperature":    b.Temperature,
		"agent_name":     agentLabel,
		"persona_prompt": strings.TrimSpace(b.PersonaPrompt),
	}
	if prov != nil && prov.ID != "default_cluster" {
		if strings.TrimSpace(prov.BaseURL) != "" {
			override["base_url"] = strings.TrimRight(strings.TrimSpace(prov.BaseURL), "/")
		}
		if strings.TrimSpace(prov.APIKey) != "" {
			override["api_key"] = strings.TrimSpace(prov.APIKey)
		}
	}
	cloned["llm_override"] = override

	if b.EnableTraining {
		if samples := w.store.SelectTrainingSamplesForAgent(ctx, agentKey, title, transcript, 3); len(samples) > 0 {
			cloned["training_samples"] = samples
		}
	}

	// 动态召回 Magpie 范式精炼记忆（受各 Agent 独立开关与三层 Scope 隔离保护）
	if w.memory != nil {
		var meetingID int64
		var deptName, topicLabel string
		if mMap, ok := base["meeting"].(map[string]any); ok {
			switch v := mMap["meeting_id"].(type) {
			case int64:
				meetingID = v
			case int:
				meetingID = int64(v)
			case float64:
				meetingID = int64(v)
			}
			deptName, _ = mMap["dept_name"].(string)
			topicLabel, _ = mMap["topic_label"].(string)
		}
		var topicID *int64
		if tid, ok := base["_topic_id"].(*int64); ok {
			topicID = tid
		}
		var queryEmb []float32
		if emb, ok := base["_query_embedding"].([]float32); ok {
			queryEmb = emb
		}
		recordEv, _ := base["_record_memory_event"].(bool)
		if mems := w.memory.RecallForMeeting(ctx, agentKey, meetingID, deptName, topicID, topicLabel, title, transcript, queryEmb, recordEv); len(mems) > 0 {
			cloned["memories"] = mems
		}
	}
	return cloned
}

func (w *QCWorker) CallPythonEngine(ctx context.Context, payload map[string]any) (map[string]any, error) {
	return w.callEngine(ctx, w.http, w.cfg.AIEngineURL, payload)
}

func (w *QCWorker) CallShadowEngine(ctx context.Context, payload map[string]any) (map[string]any, error) {
	if w.cfg.AIShadowURL == "" {
		return nil, fmt.Errorf("未配置 B 组（Hermes）引擎地址")
	}
	return w.callEngine(ctx, w.shadowHTTP, w.cfg.AIShadowURL, payload)
}

func (w *QCWorker) CallGroupCEngine(ctx context.Context, payload map[string]any) (map[string]any, error) {
	if w.cfg.AIGroupCURL == "" {
		return nil, fmt.Errorf("未配置民主裁判 3 引擎地址")
	}
	return w.callEngine(ctx, w.shadowHTTP, w.cfg.AIGroupCURL, payload)
}

func (w *QCWorker) CallGroupDEngine(ctx context.Context, payload map[string]any) (map[string]any, error) {
	if w.cfg.AIGroupDURL == "" {
		return nil, fmt.Errorf("未配置民主裁判 2 引擎地址")
	}
	return w.callEngine(ctx, w.shadowHTTP, w.cfg.AIGroupDURL, payload)
}

// runShadowEvaluation 调用影子组引擎（B 组 Hermes / C 组 Qwen）并把结果与 A 组（基线）对照写入 qc_ab_runs。
// 通过独立 shadowSem 限流隔离，绝不挤占正式主检 A 组并发槽位。
func (w *QCWorker) runShadowEvaluation(meetingID int64, idemKey, targetURL, abGroup string, payload, baseline map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[qc-ab] shadow(%s) panic meeting=%d: %v", abGroup, meetingID, r)
		}
	}()
	w.shadowSem <- struct{}{}
	w.shadowBusy.Add(1)
	defer func() {
		w.shadowBusy.Add(-1)
		<-w.shadowSem
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	started := time.Now()
	resp, callErr := w.callEngine(ctx, w.shadowHTTP, targetURL, payload)
	elapsed := int(time.Since(started).Milliseconds())

	baseDet, _ := baseline["deterministic_result"].(map[string]any)
	baseTotal := optInt(baseDet, "total_score")
	baseGrade := optStr(baseDet, "grade")
	baseType := optStr(baseline, "meeting_type")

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
		s := "ERROR"
		status = &s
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
		}
		errMsg = optStr(resp, "insufficient_reason")
		respJSON, _ = json.Marshal(resp)
	}
	if respJSON == nil {
		respJSON = []byte("null")
	}

	dbCtx, dbCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer dbCancel()
	_, err := w.store.Pool.Exec(dbCtx, `
		INSERT INTO qc_ab_runs (
			meeting_id, idempotency_key, ab_group, status, meeting_type, total_score, grade,
			baseline_total, baseline_grade, baseline_meeting_type, doubtful_count, quote_verified_rate,
			model_name, prompt_tokens, completion_tokens, latency_ms, error_message, response
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb)
	`, meetingID, idemKey, abGroup, status, mType, total, grade,
		baseTotal, baseGrade, baseType, doubtful, verifiedRate,
		model, pTok, cTok, latency, errMsg, string(respJSON))
	if err != nil {
		log.Printf("[qc-ab] 写入 qc_ab_runs(%s) 失败 meeting=%d: %v", abGroup, meetingID, err)
	}
}

func (w *QCWorker) callEngine(ctx context.Context, client *http.Client, baseURL string, payload map[string]any) (map[string]any, error) {
	b, _ := json.Marshal(payload)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/internal/v1/qc/evaluate", bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("ai-python http %d: %s", resp.StatusCode, string(raw))
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

var (
	realSpeakerChineseRe = regexp.MustCompile(`^[\p{Han}]{2,4}(?:[（(][^）)]{1,10}[）)])?$`)
	realSpeakerLatinRe   = regexp.MustCompile(`^(?:说话人\s*\d+|[A-Za-z][A-Za-z0-9 _.-]{1,18})$`)
	nonSpeakerSuffixRe   = regexp.MustCompile(`(?:方式|说明|步骤|规则|内容|操作|处理|要求|配置|逻辑|示例|调整|位置|路径|细节|技巧|结论|背景|目标|议程|方案|情况|问题|建议|风险|阶段|时间|主题|链接|记录|摘要|渠道|信息|流转|排期|审批|名称|金额|重量|比例|指标|总结)$`)
)

func looksLikeSpeakerName(prefix string) bool {
	p := strings.TrimSpace(prefix)
	if p == "" || nonSpeakerSuffixRe.MatchString(p) {
		return false
	}
	return realSpeakerChineseRe.MatchString(p) || realSpeakerLatinRe.MatchString(p)
}

func buildUnifiedParagraphs(sumParas, verbParas []feishu.DocParagraph, fallbackRaw string) []map[string]any {
	if len(sumParas) == 0 && len(verbParas) == 0 {
		return splitParagraphs(fallbackRaw)
	}
	out := make([]map[string]any, 0, len(sumParas)+len(verbParas))
	idx := 1
	for _, p := range sumParas {
		if strings.TrimSpace(p.Text) == "" {
			continue
		}
		out = append(out, map[string]any{
			"index":    idx,
			"source":   "summary",
			"section":  p.Section,
			"speaker":  p.Speaker,
			"time":     p.Time,
			"block_id": p.BlockID,
			"text":     p.Text,
		})
		idx++
	}
	for _, p := range verbParas {
		if strings.TrimSpace(p.Text) == "" {
			continue
		}
		out = append(out, map[string]any{
			"index":    idx,
			"source":   "verbatim",
			"section":  "",
			"speaker":  p.Speaker,
			"time":     p.Time,
			"block_id": p.BlockID,
			"text":     p.Text,
		})
		idx++
	}
	return out
}

func splitParagraphs(raw string) []map[string]any {
	lines := strings.Split(raw, "\n")
	out := []map[string]any{}
	idx := 1
	for _, line := range lines {
		clean := strings.TrimSpace(line)
		if clean == "" {
			continue
		}
		speaker := ""
		text := clean
		if pos := strings.IndexAny(clean, "：:"); pos > 0 && pos <= 36 {
			cand := strings.TrimSpace(clean[:pos])
			rest := strings.TrimSpace(clean[pos+1:])
			if rest != "" && looksLikeSpeakerName(cand) {
				speaker = cand
				text = rest
			}
		}
		out = append(out, map[string]any{
			"index":   idx,
			"source":  "summary",
			"speaker": speaker,
			"time":    "",
			"text":    text,
		})
		idx++
	}
	return out
}

func strField(m map[string]any, k string) string {
	if m == nil {
		return ""
	}
	s, _ := m[k].(string)
	return s
}

func intField(m map[string]any, k string) int {
	if m == nil {
		return 0
	}
	f, _ := m[k].(float64)
	return int(f)
}

func floatField(m map[string]any, k string) float64 {
	if m == nil {
		return 0
	}
	f, _ := m[k].(float64)
	return f
}

func optInt(m map[string]any, k string) *int {
	if m == nil {
		return nil
	}
	f, ok := m[k].(float64)
	if !ok {
		return nil
	}
	v := int(f)
	return &v
}

func optStr(m map[string]any, k string) *string {
	if m == nil {
		return nil
	}
	s, ok := m[k].(string)
	if !ok || s == "" {
		return nil
	}
	return &s
}

// GetConcurrencySnapshot 汇总全部在线静默热备 Pod、并发槽位、在途质检任务、待探测队列与近期执行记录
func (w *QCWorker) GetConcurrencySnapshot(ctx context.Context) map[string]any {
	now := time.Now().Unix()
	workers := []WorkerHeartbeat{}
	activeJobs := []ActiveQCJob{}
	queuedProbes := []map[string]any{}

	totalSlots := 0
	usedSlots := 0
	idlePods := 0
	busyPods := 0
	shadowBusyTotal := 0
	shadowMaxTotal := 0

	if w.rdb != nil {
		// 1. 扫描所有在线 Worker Pod 心跳（20s TTL，掉线自动消失）
		var cursor uint64
		for i := 0; i < 10; i++ {
			keys, nextCur, err := w.rdb.Scan(ctx, cursor, WorkerHeartbeatPfx+"*", 100).Result()
			if err != nil {
				break
			}
			for _, k := range keys {
				raw, gErr := w.rdb.Get(ctx, k).Bytes()
				if gErr != nil || len(raw) == 0 {
					continue
				}
				var hb WorkerHeartbeat
				if json.Unmarshal(raw, &hb) == nil && hb.PodName != "" {
					if hb.CurrentJobs == nil {
						hb.CurrentJobs = []ActiveQCJob{}
					}
					workers = append(workers, hb)
					totalSlots += hb.MaxSlots
					usedSlots += hb.BusySlots
					shadowBusyTotal += hb.ShadowBusy
					shadowMaxTotal += hb.ShadowMax
					if hb.BusySlots > 0 {
						busyPods++
					} else {
						idlePods++
					}
				}
			}
			cursor = nextCur
			if cursor == 0 {
				break
			}
		}
		sort.Slice(workers, func(i, j int) bool { return workers[i].PodName < workers[j].PodName })

		// 2. 读取正在执行中的质检流水线任务
		if rawJobs, err := w.rdb.HGetAll(ctx, ActiveJobsHashKey).Result(); err == nil {
			for _, v := range rawJobs {
				var job ActiveQCJob
				if json.Unmarshal([]byte(v), &job) == nil && job.MeetingID > 0 {
					// 过滤超过 15 分钟的陈旧残留
					if now-job.StartedAt < 900 {
						activeJobs = append(activeJobs, job)
					}
				}
			}
		}
		sort.Slice(activeJobs, func(i, j int) bool { return activeJobs[i].StartedAt < activeJobs[j].StartedAt })

		// 3. 读取 Redis ZSET 待探测会议队列（前 30 条）并补全会议主题/会议室名
		if zs, err := w.rdb.ZRangeWithScores(ctx, ProbeQueueKey, 0, 29).Result(); err == nil && len(zs) > 0 {
			mids := make([]int64, 0, len(zs))
			parsedTasks := make([]struct {
				task  ProbeTask
				runAt int64
			}, 0, len(zs))
			for _, z := range zs {
				s, _ := z.Member.(string)
				var pt ProbeTask
				if json.Unmarshal([]byte(s), &pt) == nil && pt.MeetingID > 0 {
					mids = append(mids, pt.MeetingID)
					parsedTasks = append(parsedTasks, struct {
						task  ProbeTask
						runAt int64
					}{task: pt, runAt: int64(z.Score)})
				}
			}
			titleMap := map[int64][3]string{} // [title, roomName, status]
			if w.store != nil && w.store.Pool != nil && len(mids) > 0 {
				rows, qErr := w.store.Pool.Query(ctx, `
					SELECT id, title, COALESCE(room_name, '线上视频会议'), status
					FROM meetings WHERE id = ANY($1)
				`, mids)
				if qErr == nil && rows != nil {
					defer rows.Close()
					for rows.Next() {
						var id int64
						var t, rn, st string
						if rows.Scan(&id, &t, &rn, &st) == nil {
							titleMap[id] = [3]string{t, rn, st}
						}
					}
				}
			}
			shLoc := time.FixedZone("Asia/Shanghai", 8*3600)
			for _, pt := range parsedTasks {
				meta := titleMap[pt.task.MeetingID]
				if meta[2] == "已取消" || meta[2] == "已归档" {
					continue
				}
				title := meta[0]
				if title == "" {
					title = fmt.Sprintf("会议 #%d", pt.task.MeetingID)
				}
				room := meta[1]
				if room == "" {
					room = "线上视频会议"
				}
				queuedProbes = append(queuedProbes, map[string]any{
					"meetingId":   pt.task.MeetingID,
					"title":       title,
					"roomName":    room,
					"attempt":     pt.task.Attempt,
					"scheduledAt": time.Unix(pt.runAt, 0).In(shLoc).Format("01-02 15:04:05"),
					"dueInSec":    pt.runAt - now,
				})
			}
		}
	}

	completedToday := 0
	avgLatencyMs := 0
	recentRuns := []map[string]any{}
	if w.store != nil && w.store.Pool != nil {
		_ = w.store.Pool.QueryRow(ctx, `
			SELECT COUNT(*), COALESCE(AVG(latency_ms)::int, 0)
			FROM qc_records
			WHERE is_latest = TRUE
			  AND status = '已质检'
			  AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'
		`).Scan(&completedToday, &avgLatencyMs)

		rows, err := w.store.Pool.Query(ctx, `
			SELECT r.id, r.meeting_id, COALESCE(m.title, '会议 #' || r.meeting_id),
			       COALESCE(m.room_name, '线上视频会议'),
			       r.trigger_source, r.probe_attempt, r.stage, r.status,
			       COALESCE(r.error_message, ''), COALESCE(r.duration_ms, 0),
			       to_char(r.created_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI:SS')
			FROM qc_task_runs r
			LEFT JOIN meetings m ON m.id = r.meeting_id
			ORDER BY r.id DESC
			LIMIT 20
		`)
		if err == nil && rows != nil {
			defer rows.Close()
			for rows.Next() {
				var id, mid int64
				var title, room, trig, stage, status, msg, ts string
				var attempt, durMs int
				if rows.Scan(&id, &mid, &title, &room, &trig, &attempt, &stage, &status, &msg, &durMs, &ts) == nil {
					recentRuns = append(recentRuns, map[string]any{
						"id": id, "meetingId": mid, "title": title, "roomName": room,
						"trigger": trig, "attempt": attempt, "stage": stage, "status": status,
						"message": msg, "durationMs": durMs, "createdAt": ts,
					})
				}
			}
		}
	}

	idleSlots := totalSlots - usedSlots
	if idleSlots < 0 {
		idleSlots = 0
	}

	recentTribunals := []map[string]any{}
	if w.store != nil && w.store.Pool != nil {
		tRows, tErr := w.store.Pool.Query(ctx, `
			SELECT q.id, m.title, COALESCE(q.ai_total, 0), COALESCE(q.ai_grade, ''),
			       q.tribunal_result, to_char(q.updated_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI')
			FROM qc_records q
			JOIN meetings m ON m.id = q.meeting_id
			WHERE q.is_latest = TRUE AND q.tribunal_result <> '{}'::jsonb
			ORDER BY q.updated_at DESC
			LIMIT 10
		`)
		if tErr == nil && tRows != nil {
			defer tRows.Close()
			for tRows.Next() {
				var qid int64
				var mTitle, pGrade, updAt string
				var pTot int
				var trRaw []byte
				if tRows.Scan(&qid, &mTitle, &pTot, &pGrade, &trRaw, &updAt) == nil {
					var tv map[string]any
					_ = json.Unmarshal(trRaw, &tv)
					recentTribunals = append(recentTribunals, map[string]any{
						"qcId":         qid,
						"title":        mTitle,
						"primaryTotal": pTot,
						"primaryGrade": pGrade,
						"verdict":      tv,
						"updatedAt":    updAt,
					})
				}
			}
		}
	}

	return map[string]any{
		"summary": map[string]any{
			"standbyPods":     len(workers),
			"idlePods":        idlePods,
			"busyPods":        busyPods,
			"totalSlots":      totalSlots,
			"usedSlots":       usedSlots,
			"idleSlots":       idleSlots,
			"shadowBusy":      shadowBusyTotal,
			"shadowMax":       shadowMaxTotal,
			"activeCount":     len(activeJobs),
			"queuedProbes":    len(queuedProbes),
			"completedToday":  completedToday,
			"avgLatencySec":   float64(avgLatencyMs) / 1000.0,
			"feishuQpsLimit":  w.GetPipelineConfig(ctx).FeishuLimiter.FeishuQPS,
			"maxConnsPerPod":  w.cfg.PGMaxConns,
			"timestamp":       now,
		},
		"workers":         workers,
		"activeJobs":      activeJobs,
		"queuedProbes":    queuedProbes,
		"recentRuns":      recentRuns,
		"recentTribunals": recentTribunals,
		"pipelineConfig":  w.GetPipelineConfig(ctx),
	}
}

// GetTribunalAuditDetail 根据 qcID 读取完整的质检全过程：主检 Agent 详情（含 6 维评分/原文引证/思考链）、
// 三位裁判 Agent 的完整推理响应（来自 qc_ab_runs.response）、投票仲裁结论及任务执行流水。
func (w *QCWorker) GetTribunalAuditDetail(ctx context.Context, qcID int64) (map[string]any, error) {
	if w.store == nil || w.store.Pool == nil {
		return nil, fmt.Errorf("数据库未就绪")
	}
	var (
		meetingID                                                       int64
		qcCode, idemKey, status, mType, mTypeReason, deptSnap, topicLbl string
		title, roomName, meetingNo, organizer, sourceMode, summaryLine  string
		modelName, rawLLM, updatedAt                                    string
		plannedMins, actualMins, humanInv, humanAtt, charCount          int
		aiTotal, latencyMs, pTokens, cTokens, doubtfulCnt               int
		aiGrade                                                         string
		quoteRate                                                       float64
		scoresRaw, sugsRaw, triggersRaw, tribunalRaw                    []byte
	)
	err := w.store.Pool.QueryRow(ctx, `
		SELECT q.meeting_id, COALESCE(q.qc_code,''), COALESCE(q.idempotency_key,''), COALESCE(q.status,''),
		       COALESCE(q.meeting_type,'专题会'), COALESCE(q.meeting_type_reason,''),
		       COALESCE(q.dept_snapshot_name,''), COALESCE(q.topic_label_snapshot,''),
		       COALESCE(m.title,''), COALESCE(m.room_name,'线上视频会议'), COALESCE(m.meeting_no,''),
		       COALESCE(m.organizer_name,''),
		       GREATEST(EXTRACT(EPOCH FROM (m.planned_end_at - m.planned_start_at))::int / 60, 0),
		       COALESCE(m.actual_duration_mins, 0), COALESCE(m.human_invited_count, 0), COALESCE(m.human_attended_count, 0),
		       COALESCE(t.source_mode,'summary_only'), COALESCE(t.char_count, 0),
		       COALESCE(q.ai_total, 0), COALESCE(q.ai_grade,''), COALESCE(q.doubtful_count, 0),
		       COALESCE(q.model_name,''), COALESCE(q.prompt_tokens, 0), COALESCE(q.completion_tokens, 0),
		       COALESCE(q.latency_ms, 0), COALESCE(q.quote_verified_rate, 0),
		       COALESCE(q.summary_line,''), COALESCE(q.raw_llm_output,''),
		       COALESCE(q.ai_scores, '[]'::jsonb), COALESCE(q.suggestions, '[]'::jsonb),
		       COALESCE(q.rule_triggers, '[]'::jsonb), COALESCE(q.tribunal_result, '{}'::jsonb),
		       to_char(q.updated_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')
		FROM qc_records q
		JOIN meetings m ON m.id = q.meeting_id
		LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
		WHERE q.id = $1
		LIMIT 1
	`, qcID).Scan(
		&meetingID, &qcCode, &idemKey, &status,
		&mType, &mTypeReason, &deptSnap, &topicLbl,
		&title, &roomName, &meetingNo, &organizer,
		&plannedMins, &actualMins, &humanInv, &humanAtt,
		&sourceMode, &charCount,
		&aiTotal, &aiGrade, &doubtfulCnt,
		&modelName, &pTokens, &cTokens,
		&latencyMs, &quoteRate,
		&summaryLine, &rawLLM,
		&scoresRaw, &sugsRaw, &triggersRaw, &tribunalRaw,
		&updatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("未找到质检记录 #%d", qcID)
	}

	var scoresAny, sugsAny, triggersAny any
	_ = json.Unmarshal(scoresRaw, &scoresAny)
	_ = json.Unmarshal(sugsRaw, &sugsAny)
	_ = json.Unmarshal(triggersRaw, &triggersAny)
	var tribunalObj map[string]any
	_ = json.Unmarshal(tribunalRaw, &tribunalObj)

	// 查询 qc_ab_runs 获取主检(primary)与三位裁判的完整原始响应 JSON（包含 trace_steps、reasoning_content、scores、telemetry）
	abByGroup := map[string]map[string]any{}
	if abRows, abErr := w.store.Pool.Query(ctx, `
		SELECT ab_group, COALESCE(model_name,''), COALESCE(latency_ms, 0),
		       COALESCE(status,''), COALESCE(response, 'null'::jsonb)
		FROM qc_ab_runs
		WHERE meeting_id = $1
		ORDER BY (CASE WHEN idempotency_key = $2 THEN 0 ELSE 1 END) ASC, id DESC
		LIMIT 24
	`, meetingID, idemKey); abErr == nil && abRows != nil {
		defer abRows.Close()
		for abRows.Next() {
			var grp, mName, st string
			var lat int
			var respRaw []byte
			if abRows.Scan(&grp, &mName, &lat, &st, &respRaw) != nil {
				continue
			}
			key := strings.ToLower(strings.TrimSpace(grp))
			if _, exists := abByGroup[key]; exists {
				continue
			}
			var respObj map[string]any
			if json.Unmarshal(respRaw, &respObj) == nil && respObj != nil {
				abByGroup[key] = respObj
			}
		}
	}

	// 将不同历史命名(ab_group)统一映射到 judge1 / judge2 / judge3
	pickJudge := func(candidates ...string) map[string]any {
		for _, c := range candidates {
			k := strings.ToLower(strings.TrimSpace(c))
			if k == "" {
				continue
			}
			if v, ok := abByGroup[k]; ok {
				return v
			}
		}
		return nil
	}
	judge1Eval := pickJudge("judge1", w.cfg.AIShadowGroup, "hermes", "judge_hermes")
	judge2Eval := pickJudge("judge2", w.cfg.AIGroupDGroup, "kimi", "judge_kimi", "group_d")
	judge3Eval := pickJudge("judge3", w.cfg.AIGroupCGroup, "qwen", "judge_qwen", "group_c")

	// 若历史记录尚未在 qc_ab_runs 存 primary 完整响应，则从 qc_records 自动还原标准 Eval 结构与执行轨迹
	primaryEval := abByGroup["primary"]
	if primaryEval == nil {
		primaryEval = map[string]any{
			"status":              "EVALUATED",
			"meeting_type":        mType,
			"meeting_type_reason": mTypeReason,
			"scores":              scoresAny,
			"suggestions":         sugsAny,
			"summary_line":        summaryLine,
			"deterministic_result": map[string]any{
				"total_score":    aiTotal,
				"grade":          aiGrade,
				"doubtful_count": doubtfulCnt,
				"rule_triggers":  triggersAny,
			},
			"telemetry": map[string]any{
				"model_name":          modelName,
				"prompt_tokens":       pTokens,
				"completion_tokens":   cTokens,
				"latency_ms":          latencyMs,
				"quote_verified_rate": quoteRate,
				"perspective_label":   "主检 Agent · 全面综合质检席",
				"raw_llm_output":      rawLLM,
			},
			"trace_steps": []map[string]any{
				{
					"step":       1,
					"title":      "纪要解析与双源段落切片",
					"status":     "passed",
					"elapsed_ms": 20,
					"summary":    fmt.Sprintf("已加载会议纪要（模式 %s · 约 %d 字 · 实到 %d 人）", sourceMode, charCount, humanAtt),
					"details":    []string{fmt.Sprintf("会议主题：%s · 发起人：%s（%s）", title, organizer, deptSnap)},
				},
				{
					"step":       2,
					"title":      "硬过滤与质量门控校验",
					"status":     "passed",
					"elapsed_ms": 10,
					"summary":    fmt.Sprintf("放行进入深度评分（实际时长 %d 分钟 · 参会 %d 人）", actualMins, humanAtt),
					"details":    []string{"通过短会/敏感词/有效字数门控检查"},
				},
				{
					"step":       3,
					"title":      "主检大模型六维推理与原文引证",
					"status":     "passed",
					"elapsed_ms": latencyMs,
					"summary":    fmt.Sprintf("模型 %s 完成六维评估（Prompt %d / Completion %d tokens）", modelName, pTokens, cTokens),
					"details":    []string{fmt.Sprintf("识别会型：%s（%s）", mType, mTypeReason)},
				},
				{
					"step":       4,
					"title":      "rapidfuzz 程序化原文引证锚定",
					"status":     "passed",
					"elapsed_ms": 15,
					"summary":    fmt.Sprintf("原文引证核验通过率 %.0f%%（存疑项 %d 项）", quoteRate*100, doubtfulCnt),
					"details":    []string{"逐条比对大模型摘录原话与飞书纪要段落，防止幻觉打分"},
				},
				{
					"step":       5,
					"title":      "确定性加权算分与规则判定",
					"status":     "passed",
					"elapsed_ms": 5,
					"summary":    fmt.Sprintf("最终判定：%d / 30 分（%s）", aiTotal, aiGrade),
					"details":    []string{summaryLine},
				},
			},
		}
	}

	// 读取该场会议的任务执行流水（探测/拉取/主检/三裁判投票/飞书推送）
	taskRuns := []map[string]any{}
	if trRows, trErr := w.store.Pool.Query(ctx, `
		SELECT id, task_type, stage, status, COALESCE(detail,''), COALESCE(duration_ms, 0),
		       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI:SS')
		FROM qc_task_runs
		WHERE meeting_id = $1
		ORDER BY id ASC
		LIMIT 30
	`, meetingID); trErr == nil && trRows != nil {
		defer trRows.Close()
		for trRows.Next() {
			var rid int64
			var tType, stg, st, det, ts string
			var dur int
			if trRows.Scan(&rid, &tType, &stg, &st, &det, &dur, &ts) == nil {
				taskRuns = append(taskRuns, map[string]any{
					"id":         rid,
					"taskType":   tType,
					"stage":      stg,
					"status":     st,
					"detail":     det,
					"durationMs": dur,
					"time":       ts,
				})
			}
		}
	}

	return map[string]any{
		"qcId":         qcID,
		"qcCode":       qcCode,
		"meetingId":    meetingID,
		"meetingNo":    meetingNo,
		"title":        title,
		"roomName":     roomName,
		"organizer":    organizer,
		"department":   deptSnap,
		"topicLabel":   topicLbl,
		"status":       status,
		"meetingType":  mType,
		"plannedMins":  plannedMins,
		"actualMins":   actualMins,
		"humanInvited": humanInv,
		"humanAttended": humanAtt,
		"sourceMode":   sourceMode,
		"charCount":    charCount,
		"primaryTotal": aiTotal,
		"primaryGrade": aiGrade,
		"updatedAt":    updatedAt,
		"verdict":      tribunalObj,
		"primaryEval":  primaryEval,
		"judgesEval": map[string]any{
			"judge1": judge1Eval,
			"judge2": judge2Eval,
			"judge3": judge3Eval,
		},
		"taskRuns": taskRuns,
	}, nil
}
