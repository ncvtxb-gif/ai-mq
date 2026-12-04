package feishu

import (
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"
	"meeting-elf-core/internal/config"
)

var (
	shanghaiLoc    = time.FixedZone("Asia/Shanghai", 8*3600)
	meetingNoRegex = regexp.MustCompile(`(\d{9})`)
)

type Client struct {
	cfg  *config.Config
	rdb  *redis.Client
	http *http.Client

	dirMu    sync.RWMutex
	dirExp   time.Time
	dirBlds  []Building
	dirRooms map[string]RoomInfo

	orgMapMu        sync.RWMutex
	orgMapExp       time.Time
	orgUserDept     map[string]string
	orgUserTopDept  map[string]string
	orgUserDeptPath map[string]string
	orgUserName     map[string]string
	orgUserNick     map[string]string
	orgUserAvatar   map[string]string
	orgTopDepts     []string
	orgDeptCatalog  []orgDeptEntry

	jsapiMu     sync.Mutex
	jsapiTicket string
	jsapiExp    time.Time
}

type JSAPIConfig struct {
	AppID     string `json:"appId"`
	Timestamp int64  `json:"timestamp"`
	NonceStr  string `json:"nonceStr"`
	Signature string `json:"signature"`
}

type Building struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type BusySlot struct {
	Start           int64  `json:"start"`
	End             int64  `json:"end"`
	UID             string `json:"uid,omitempty"`
	OriginalTime    int64  `json:"originalTime,omitempty"`
	Title           string `json:"title,omitempty"`
	Organizer       string `json:"organizer,omitempty"`
	OrganizerID     string `json:"organizerId,omitempty"`
	OrganizerAvatar string `json:"organizerAvatar,omitempty"`
	OrganizerNick   string `json:"organizerNick,omitempty"`
	Department      string `json:"department,omitempty"`
	MeetingNo       string `json:"meetingNo,omitempty"`
	MeetingURL      string `json:"meetingUrl,omitempty"`
	IsMine          bool   `json:"isMine,omitempty"`
}

type RoomInfo struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"`
	BuildingID  string      `json:"buildingId"`
	Building    string      `json:"campus"`
	Floor       string      `json:"floor"`
	Capacity    int         `json:"capacity"`
	Disabled    bool        `json:"disabled"`
	Equipment   []string    `json:"devices"`
	Busy        [][2]int64  `json:"busy"`
	BusyDetails []BusySlot  `json:"busyDetails,omitempty"`
}

type Contact struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Nickname   string `json:"nickname,omitempty"`
	Avatar     string `json:"avatar,omitempty"`
	Department string `json:"department,omitempty"`
}

type DeptSearchHit struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Path        string    `json:"path"`
	MemberCount int       `json:"memberCount"`
	Members     []Contact `json:"members,omitempty"`
}

type UserBusyStatus struct {
	Busy          bool       `json:"busy"`
	ConflictRange string     `json:"conflictRange,omitempty"`
	Slots         [][2]int64 `json:"slots,omitempty"`
}

type orgDeptEntry struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Path        string   `json:"path"`
	MemberCount int      `json:"memberCount"`
	MemberIDs   []string `json:"memberIds,omitempty"`
}

type BookingRequest struct {
	Title               string
	TopicLabel          string
	StartUnix           int64
	EndUnix             int64
	IsAllDay            bool
	Recurrence          string // "", "FREQ=DAILY", "FREQ=WEEKLY", "FREQ=WEEKLY;INTERVAL=2", "FREQ=MONTHLY"
	AttendeeIDs         []string
	AttendeeChatIDs     []string
	AttendeeAbility     string // none | can_see_others | can_invite_others | can_modify_event
	AllowAttendeesStart bool
	RoomID              string
	Location            string
	RequestID           string
	Description         string
	Reminders           []int  // e.g. [5, 15]
	Visibility          string // default | public | private
	FreeBusyStatus      string // busy | free
	AttachmentTokens    []string
	CreateMeetingGroup  bool
}

type BookingResult struct {
	Status        string `json:"status"`
	EventID       string `json:"eventId"`
	MeetingNo     string `json:"meetingNo"`
	MeetingURL    string `json:"meetingUrl"`
	AppLink       string `json:"link"`
	RoomStatus    string `json:"roomStatus"`
	ChatID        string `json:"chatId,omitempty"`
	ChatWarning   string `json:"chatWarning,omitempty"`
	AutoRecord    bool   `json:"autoRecord"`
	AttendeeCount int    `json:"attendeeCount"`
	Message       string `json:"message,omitempty"`
}

type OrgDepartment struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	MemberCount int    `json:"memberCount"`
}

type FetchedMinutes struct {
	VCMeetingID        string         `json:"vcMeetingId"`
	MeetingTopic       string         `json:"meetingTopic"`
	NoteID             string         `json:"noteId"`
	NoteDocToken       string         `json:"noteDocToken"`
	TranscriptDocToken string         `json:"transcriptDocToken,omitempty"`
	SourceMode         string         `json:"sourceMode"` // dual_source | summary_only | verbatim_only
	StartTime          int64          `json:"startTime"`
	EndTime            int64          `json:"endTime"`
	ActualMinutes      int            `json:"actualMinutes"`
	HumanAttendees     int            `json:"humanAttendees"`
	AttendeeNames      []string       `json:"attendeeNames,omitempty"`
	AttendeeOpenIDs    []string       `json:"attendeeOpenIds,omitempty"`
	ImageCount         int            `json:"imageCount"`
	BoardCount         int            `json:"boardCount"`
	TableCount         int            `json:"tableCount"`
	MediaManifest      []MediaItem    `json:"mediaManifest,omitempty"`
	RawContent         string         `json:"rawContent"`
	VerbatimContent    string         `json:"verbatimContent,omitempty"`
	SummaryParagraphs  []DocParagraph `json:"summaryParagraphs,omitempty"`
	VerbatimParagraphs []DocParagraph `json:"verbatimParagraphs,omitempty"`
	SpeakerStats       []SpeakerStat  `json:"speakerStats,omitempty"`
	State              string         `json:"state"` // read | waiting | no_meeting | no_note | permission_denied
}

func NewClient(cfg *config.Config, rdb *redis.Client) *Client {
	transport := &http.Transport{
		MaxIdleConns:        200,
		MaxIdleConnsPerHost: 100,
		MaxConnsPerHost:     100,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
	}
	return &Client{
		cfg: cfg,
		rdb: rdb,
		http: &http.Client{
			Timeout:   20 * time.Second,
			Transport: transport,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// acquireFeishuRateSlot 基于 Redis 秒级计数令牌桶的分布式平滑限流，支持流水线编排器热更新 QPS 阈值
func (c *Client) acquireFeishuRateSlot(ctx context.Context) {
	if c.rdb == nil || c.cfg == nil {
		return
	}
	limit := int64(c.cfg.FeishuQPSLimit)
	if raw, err := c.rdb.Get(ctx, "meeting_elf:qc:runtime_feishu_qps").Result(); err == nil && raw != "" {
		if n, pErr := strconv.ParseInt(strings.TrimSpace(raw), 10, 64); pErr == nil && n > 0 {
			limit = n
		}
	}
	if limit <= 0 {
		return
	}
	for attempt := 0; attempt < 5; attempt++ {
		sec := time.Now().Unix()
		key := fmt.Sprintf("meeting_elf:rl:feishu:%d", sec)
		cnt, err := c.rdb.Incr(ctx, key).Result()
		if err != nil {
			return
		}
		if cnt == 1 {
			_ = c.rdb.Expire(ctx, key, 2*time.Second).Err()
		}
		if cnt <= limit {
			return
		}
		// 超过每秒平滑阈值，退避到下一秒窗口并带轻微抖动
		wait := time.Duration(180+attempt*120) * time.Millisecond
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

func (c *Client) apiCall(ctx context.Context, method, path string, body any, token string) (map[string]any, string, error) {
	var bodyBytes []byte
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, "", err
		}
		bodyBytes = b
	}

	var lastOut map[string]any
	var lastTrace string
	var lastErr error

	for attempt := 0; attempt < 3; attempt++ {
		c.acquireFeishuRateSlot(ctx)
		var bodyReader io.Reader
		if bodyBytes != nil {
			bodyReader = bytes.NewReader(bodyBytes)
		}
		req, err := http.NewRequestWithContext(ctx, method, "https://open.feishu.cn/open-apis"+path, bodyReader)
		if err != nil {
			return nil, "", err
		}
		req.Header.Set("Accept", "application/json")
		if bodyBytes != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := c.http.Do(req)
		if err != nil {
			lastErr = err
			if attempt < 2 && ctx.Err() == nil {
				time.Sleep(time.Duration(300*(attempt+1)) * time.Millisecond)
				continue
			}
			return nil, "", err
		}
		traceID := resp.Header.Get("x-tt-logid")
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		resp.Body.Close()
		if readErr != nil {
			return nil, traceID, readErr
		}
		// HTTP 429 / 502 / 503 自动退避重试
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusBadGateway || resp.StatusCode == http.StatusServiceUnavailable {
			lastTrace = traceID
			lastErr = fmt.Errorf("feishu http %d trace=%s", resp.StatusCode, traceID)
			if attempt < 2 && ctx.Err() == nil {
				time.Sleep(time.Duration(500*(attempt+1)) * time.Millisecond)
				continue
			}
			return nil, traceID, lastErr
		}
		var out map[string]any
		if err := json.Unmarshal(raw, &out); err != nil {
			return nil, traceID, fmt.Errorf("feishu invalid json (http %d, trace %s)", resp.StatusCode, traceID)
		}
		if code, ok := out["code"].(float64); !ok || int(code) != 0 {
			codeInt := int(code)
			msg, _ := out["msg"].(string)
			lastOut = out
			lastTrace = traceID
			lastErr = fmt.Errorf("feishu code=%v msg=%s trace=%s", out["code"], msg, traceID)
			// 飞书应用频控错误码（99991400 / 99991401）自动退避重试，避免并发雪崩
			if (codeInt == 99991400 || codeInt == 99991401) && attempt < 2 && ctx.Err() == nil {
				time.Sleep(time.Duration(600*(attempt+1)) * time.Millisecond)
				continue
			}
			return out, traceID, lastErr
		}
		return out, traceID, nil
	}
	return lastOut, lastTrace, lastErr
}

func (c *Client) TenantToken(ctx context.Context) (string, error) {
	if !c.cfg.FeishuReady() {
		return "", errors.New("FEISHU_APP_ID / FEISHU_APP_SECRET 未配置")
	}
	cacheKey := "meeting_elf:tenant_token:" + c.cfg.FeishuAppID
	if c.rdb != nil {
		if tok, err := c.rdb.Get(ctx, cacheKey).Result(); err == nil && tok != "" {
			return tok, nil
		}
	}
	out, _, err := c.apiCall(ctx, http.MethodPost, "/auth/v3/tenant_access_token/internal", map[string]string{
		"app_id":     c.cfg.FeishuAppID,
		"app_secret": c.cfg.FeishuSecret,
	}, "")
	if err != nil {
		return "", err
	}
	tok, _ := out["tenant_access_token"].(string)
	expire := 5400
	if e, ok := out["expire"].(float64); ok && e > 120 {
		expire = int(e) - 120
	}
	if c.rdb != nil && tok != "" {
		_ = c.rdb.Set(ctx, cacheKey, tok, time.Duration(expire)*time.Second).Err()
	}
	return tok, nil
}

type AnyCrossUserInfo struct {
	Sub         string
	Name        string
	Email       string
	PhoneNumber string
	OpenID      string
	RawKeys     []string
}

// ReadAnyCrossUserInfo 交换 AnyCross OIDC 令牌并同时解析 id_token + userinfo 中的全部身份字段，支持首次登录免绑定码自动识别飞书身份
func (c *Client) ReadAnyCrossUserInfo(ctx context.Context, code string) (*AnyCrossUserInfo, error) {
	issuer := fmt.Sprintf("https://anycross.feishu.cn/sso/%s", c.cfg.SSOApp)
	callback := c.cfg.PublicOrigin + "/auth/feishu/callback"

	form := url.Values{
		"grant_type":    {"authorization_code"},
		"code":          {code},
		"redirect_uri":  {callback},
		"client_id":     {c.cfg.SSOClientID},
		"client_secret": {c.cfg.SSOClientSec},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, issuer+"/oidc/token", strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var tokResp map[string]any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&tokResp); err != nil {
		return nil, err
	}
	accessTok, _ := tokResp["access_token"].(string)
	if accessTok == "" {
		return nil, errors.New("empty oidc access_token")
	}

	info := &AnyCrossUserInfo{}
	keySet := map[string]bool{}
	absorb := func(m map[string]any) {
		for k := range m {
			keySet[k] = true
		}
		if s, _ := m["sub"].(string); s != "" && info.Sub == "" {
			info.Sub = strings.TrimSpace(s)
		}
		for _, nk := range []string{"name", "nickname", "preferred_username", "given_name"} {
			if s, _ := m[nk].(string); strings.TrimSpace(s) != "" && info.Name == "" {
				info.Name = strings.TrimSpace(s)
			}
		}
		if s, _ := m["email"].(string); strings.TrimSpace(s) != "" && info.Email == "" {
			info.Email = strings.TrimSpace(s)
		}
		for _, pk := range []string{"phone_number", "mobile", "phone"} {
			if s, _ := m[pk].(string); strings.TrimSpace(s) != "" && info.PhoneNumber == "" {
				info.PhoneNumber = strings.TrimSpace(s)
			}
		}
		for _, okKey := range []string{"open_id", "feishu_open_id"} {
			if s, _ := m[okKey].(string); strings.HasPrefix(strings.TrimSpace(s), "ou_") && info.OpenID == "" {
				info.OpenID = strings.TrimSpace(s)
			}
		}
	}

	// 1. 解析 id_token JWT payload（若包含身份字段）
	if idTok, _ := tokResp["id_token"].(string); idTok != "" {
		parts := strings.Split(idTok, ".")
		if len(parts) >= 2 {
			if payloadBytes, decErr := base64.RawURLEncoding.DecodeString(parts[1]); decErr == nil {
				var claims map[string]any
				if json.Unmarshal(payloadBytes, &claims) == nil {
					absorb(claims)
				}
			}
		}
	}

	// 2. 拉取 /oidc/userinfo
	uReq, err := http.NewRequestWithContext(ctx, http.MethodGet, issuer+"/oidc/userinfo", nil)
	if err != nil {
		return nil, err
	}
	uReq.Header.Set("Authorization", "Bearer "+accessTok)
	uReq.Header.Set("Accept", "application/json")
	uResp, err := c.http.Do(uReq)
	if err != nil {
		return nil, err
	}
	defer uResp.Body.Close()
	var uOut map[string]any
	if err := json.NewDecoder(io.LimitReader(uResp.Body, 65536)).Decode(&uOut); err != nil {
		return nil, err
	}
	absorb(uOut)

	if info.Sub == "" {
		return nil, errors.New("empty oidc sub")
	}
	for k := range keySet {
		info.RawKeys = append(info.RawKeys, k)
	}
	sort.Strings(info.RawKeys)
	return info, nil
}

// AnyCross OIDC 交换 subject 与 binding_code（兼容旧调用方）
func (c *Client) ReadAnyCrossSubject(ctx context.Context, code string) (string, error) {
	info, err := c.ReadAnyCrossUserInfo(ctx, code)
	if err != nil {
		return "", err
	}
	return info.Sub, nil
}

// ResolveOpenIDByContact 通过邮箱或手机号调用飞书 contact/v3/users/batch_get_id 精准反查唯一 open_id
func (c *Client) ResolveOpenIDByContact(ctx context.Context, email, phone string) string {
	email = strings.TrimSpace(email)
	phone = strings.TrimSpace(phone)
	if (email == "" && phone == "") || !c.cfg.FeishuReady() {
		return ""
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return ""
	}
	body := map[string]any{}
	if email != "" {
		body["emails"] = []string{email}
	}
	if phone != "" {
		mobiles := []string{phone}
		clean := strings.ReplaceAll(strings.ReplaceAll(phone, " ", ""), "-", "")
		if strings.HasPrefix(clean, "+86") {
			mobiles = append(mobiles, strings.TrimPrefix(clean, "+86"))
		} else if len(clean) == 11 {
			mobiles = append(mobiles, "+86"+clean)
		}
		body["mobiles"] = mobiles
	}
	out, _, err := c.apiCall(ctx, http.MethodPost, "/contact/v3/users/batch_get_id?user_id_type=open_id", body, token)
	if err != nil {
		return ""
	}
	data, _ := out["data"].(map[string]any)
	list, _ := data["user_list"].([]any)
	for _, raw := range list {
		m, _ := raw.(map[string]any)
		uid, _ := m["user_id"].(string)
		if strings.HasPrefix(uid, "ou_") {
			return uid
		}
	}
	return ""
}

// ResolveUniqueUserByName 通过飞书企业花名册按精确姓名反查唯一在职员工的 open_id 与部门（同名冲突时返回 ambiguous=true 防止错绑）
func (c *Client) ResolveUniqueUserByName(ctx context.Context, name string) (openID, dept string, ambiguous bool) {
	name = strings.TrimSpace(name)
	if name == "" || !c.cfg.FeishuReady() {
		return "", "", false
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return "", "", false
	}
	resp, _, apiErr := c.apiCall(ctx, http.MethodPost, "/directory/v1/employees/search?employee_id_type=open_id", map[string]any{
		"query":           name,
		"page_request":    map[string]int{"page_size": 20},
		"required_fields": []string{"base_info.employee_id", "base_info.name", "base_info.departments.name"},
	}, token)
	if apiErr != nil {
		return "", "", false
	}
	data, _ := resp["data"].(map[string]any)
	emps, _ := data["employees"].([]any)
	type hit struct {
		id   string
		dept string
	}
	var exact []hit
	for _, raw := range emps {
		m, _ := raw.(map[string]any)
		base, _ := m["base_info"].(map[string]any)
		id, _ := base["employee_id"].(string)
		if !strings.HasPrefix(id, "ou_") {
			continue
		}
		nameObj, _ := base["name"].(map[string]any)
		nameInner, _ := nameObj["name"].(map[string]any)
		defVal, _ := nameInner["default_value"].(string)
		i18n, _ := nameInner["i18n_value"].(map[string]any)
		zhVal, _ := i18n["zh_cn"].(string)
		if strings.TrimSpace(defVal) != name && strings.TrimSpace(zhVal) != name {
			continue
		}
		dName := ""
		if depts, ok := base["departments"].([]any); ok && len(depts) > 0 {
			if dm, ok := depts[0].(map[string]any); ok {
				if dn, ok := dm["name"].(map[string]any); ok {
					dName, _ = dn["default_value"].(string)
				}
			}
		}
		exact = append(exact, hit{id: id, dept: strings.TrimSpace(dName)})
	}
	if len(exact) == 1 {
		return exact[0].id, exact[0].dept, false
	}
	if len(exact) > 1 {
		return "", "", true
	}
	return "", "", false
}

func (c *Client) BindingCode(subject string) string {
	issuer := fmt.Sprintf("https://anycross.feishu.cn/sso/%s", c.cfg.SSOApp)
	b, _ := json.Marshal([]string{issuer, c.cfg.SSOClientID, subject})
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func (c *Client) pagedItems(ctx context.Context, path, field, token string, extra url.Values) ([]map[string]any, error) {
	var all []map[string]any
	pageToken := ""
	for guard := 0; guard < 20; guard++ {
		q := url.Values{"page_size": {"50"}}
		for k, vs := range extra {
			for _, v := range vs {
				q.Add(k, v)
			}
		}
		if pageToken != "" {
			q.Set("page_token", pageToken)
		}
		out, _, err := c.apiCall(ctx, http.MethodGet, path+"?"+q.Encode(), nil, token)
		if err != nil {
			return nil, err
		}
		data, _ := out["data"].(map[string]any)
		if rawList, ok := data[field].([]any); ok {
			for _, item := range rawList {
				if m, ok := item.(map[string]any); ok {
					all = append(all, m)
				}
			}
		}
		hasMore, _ := data["has_more"].(bool)
		if !hasMore {
			break
		}
		nextTok, _ := data["page_token"].(string)
		if nextTok == "" || nextTok == pageToken {
			break
		}
		pageToken = nextTok
	}
	return all, nil
}

// swrEnvelope Redis 软硬双 TTL 缓存封装：软 TTL 到期后立即返回旧值并异步单飞刷新，彻底消除请求侧冷击穿
type swrEnvelope[T any] struct {
	FetchedAt int64 `json:"fetchedAt"`
	Data      T     `json:"data"`
}

func (c *Client) tryAcquireRefreshLock(ctx context.Context, lockKey string, ttl time.Duration) bool {
	if c.rdb == nil {
		return true
	}
	ok, err := c.rdb.SetNX(ctx, lockKey, "1", ttl).Result()
	return err == nil && ok
}

type roomDirectoryCache struct {
	Buildings []Building          `json:"buildings"`
	Rooms     map[string]RoomInfo `json:"rooms"`
}

const (
	redisDirKeyV2      = "meeting_elf:cache:room_directory_v2"
	redisRoomBusyPfxV4 = "meeting_elf:cache:room_busy_v4:"
	redisCalEventsV2   = "meeting_elf:cache:recent_cal_events_v2"
	redisOrgTreePfxV1  = "meeting_elf:cache:org_tree_v2:"
	redisOrgUserMapV3  = "meeting_elf:cache:org_user_dept_map_v3"

	roomDirSoftTTL     = 5 * time.Minute
	roomDirHardTTL     = 60 * time.Minute
	roomBusySoftTTL    = 30 * time.Second
	roomBusyHardTTL    = 15 * time.Minute
	roomBusyPastSoft   = 30 * time.Minute
	roomBusyPastHard   = 24 * time.Hour
	calEventsSoftTTL   = 45 * time.Second
	calEventsHardTTL   = 30 * time.Minute
	orgTreeSoftTTL     = 10 * time.Minute
	orgTreeHardTTL     = 60 * time.Minute
	orgUserMapSoftTTL  = 30 * time.Minute
	orgUserMapHardTTL  = 6 * time.Hour
)

func (c *Client) RoomDirectory(ctx context.Context) ([]Building, map[string]RoomInfo, error) {
	c.dirMu.RLock()
	if time.Now().Before(c.dirExp) && c.dirRooms != nil {
		b, r := c.dirBlds, c.dirRooms
		c.dirMu.RUnlock()
		return b, r, nil
	}
	c.dirMu.RUnlock()

	// 优先读多副本共享 Redis SWR 缓存（毫秒级命中；软过期后异步刷新不阻塞请求）
	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, redisDirKeyV2).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[roomDirectoryCache]
			if json.Unmarshal(raw, &env) == nil && len(env.Data.Rooms) > 0 {
				c.dirMu.Lock()
				c.dirBlds = env.Data.Buildings
				c.dirRooms = env.Data.Rooms
				c.dirExp = time.Now().Add(2 * time.Minute)
				c.dirMu.Unlock()
				if time.Since(time.Unix(env.FetchedAt, 0)) > roomDirSoftTTL {
					go func() {
						bgCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
						defer cancel()
						if c.tryAcquireRefreshLock(bgCtx, "meeting_elf:lock:refresh_room_dir", 20*time.Second) {
							_, _, _ = c.RefreshRoomDirectory(bgCtx)
						}
					}()
				}
				return env.Data.Buildings, env.Data.Rooms, nil
			}
		}
	}

	return c.RefreshRoomDirectory(ctx)
}

func (c *Client) RefreshRoomDirectory(ctx context.Context) ([]Building, map[string]RoomInfo, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, nil, err
	}
	bRows, err := c.pagedItems(ctx, "/meeting_room/building/list", "buildings", token, nil)
	if err != nil {
		return nil, nil, err
	}
	vcRows, _ := c.pagedItems(ctx, "/vc/v1/rooms", "rooms", token, nil)
	devMap := map[string][]string{}
	for _, vr := range vcRows {
		rid, _ := vr["room_id"].(string)
		if rid == "" {
			continue
		}
		if devs, ok := vr["device"].([]any); ok {
			for _, d := range devs {
				if dm, ok := d.(map[string]any); ok {
					if name, _ := dm["name"].(string); name != "" {
						devMap[rid] = append(devMap[rid], name)
					}
				}
			}
		}
	}

	var buildings []Building
	rooms := map[string]RoomInfo{}
	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, br := range bRows {
		bid, _ := br["building_id"].(string)
		bname, _ := br["name"].(string)
		if bid == "" {
			continue
		}
		buildings = append(buildings, Building{ID: bid, Name: bname})
		wg.Add(1)
		go func(bID, bName string) {
			defer wg.Done()
			rRows, rErr := c.pagedItems(ctx, "/meeting_room/room/list", "rooms", token, url.Values{"building_id": {bID}})
			if rErr != nil {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			for _, rr := range rRows {
				rid, _ := rr["room_id"].(string)
				if rid == "" {
					continue
				}
				capVal, _ := rr["capacity"].(float64)
				disabled, _ := rr["is_disabled"].(bool)
				rname, _ := rr["name"].(string)
				floor, _ := rr["floor_name"].(string)
				eq := devMap[rid]
				if eq == nil {
					eq = []string{}
				}
				rooms[rid] = RoomInfo{
					ID:         rid,
					Name:       rname,
					BuildingID: bID,
					Building:   bName,
					Floor:      floor,
					Capacity:   int(capVal),
					Disabled:   disabled,
					Equipment:  eq,
				}
			}
		}(bid, bname)
	}
	wg.Wait()

	c.dirMu.Lock()
	c.dirBlds = buildings
	c.dirRooms = rooms
	c.dirExp = time.Now().Add(5 * time.Minute)
	c.dirMu.Unlock()

	if c.rdb != nil && len(rooms) > 0 {
		env := swrEnvelope[roomDirectoryCache]{
			FetchedAt: time.Now().Unix(),
			Data:      roomDirectoryCache{Buildings: buildings, Rooms: rooms},
		}
		if b, err := json.Marshal(env); err == nil {
			_ = c.rdb.Set(ctx, redisDirKeyV2, b, roomDirHardTTL).Err()
		}
	}
	return buildings, rooms, nil
}

// GetDayBusyDetailsCached 带 SWR Redis 缓存的当日忙闲详情（含真实会议主题、发起人、归属部门、9 位会议号）：
// - 今日/未来日期：软 30s / 硬 15m
// - 历史日期（< 今天）：软 30m / 硬 24h，避免翻看历史日期重复慢查飞书
func (c *Client) GetDayBusyDetailsCached(ctx context.Context, dateStr string, roomIDs []string, startUnix, endUnix int64, force bool) (map[string][]BusySlot, error) {
	cacheKey := redisRoomBusyPfxV4 + dateStr
	todayStr := time.Now().In(shanghaiLoc).Format("2006-01-02")
	softTTL := roomBusySoftTTL
	hardTTL := roomBusyHardTTL
	if dateStr < todayStr {
		softTTL = roomBusyPastSoft
		hardTTL = roomBusyPastHard
	}
	if !force && c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, cacheKey).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[map[string][]BusySlot]
			if json.Unmarshal(raw, &env) == nil && env.Data != nil {
				if time.Since(time.Unix(env.FetchedAt, 0)) > softTTL {
					idsCopy := append([]string(nil), roomIDs...)
					go func() {
						bgCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
						defer cancel()
						if c.tryAcquireRefreshLock(bgCtx, "meeting_elf:lock:refresh_busy:"+dateStr, 25*time.Second) {
							_, _ = c.GetDayBusyDetailsCached(bgCtx, dateStr, idsCopy, startUnix, endUnix, true)
						}
					}()
				}
				return env.Data, nil
			}
		}
	}
	busy, err := c.RoomBusyDetailsBatch(ctx, roomIDs, startUnix, endUnix)
	if err != nil {
		return nil, err
	}
	if c.rdb != nil {
		env := swrEnvelope[map[string][]BusySlot]{
			FetchedAt: time.Now().Unix(),
			Data:      busy,
		}
		if b, err := json.Marshal(env); err == nil {
			_ = c.rdb.Set(ctx, cacheKey, b, hardTTL).Err()
		}
	}
	return busy, nil
}

// RefreshDayBusyAsync 后台异步刷新指定日期的会议室忙闲缓存（避免删除 key 造成下一次请求冷击穿）
func (c *Client) RefreshDayBusyAsync(dateStr string) {
	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
		defer cancel()
		_, rooms, err := c.RoomDirectory(bgCtx)
		if err != nil || len(rooms) == 0 {
			return
		}
		activeIDs := make([]string, 0, len(rooms))
		for _, r := range rooms {
			if !r.Disabled {
				activeIDs = append(activeIDs, r.ID)
			}
		}
		d, err := time.ParseInLocation("2006-01-02", dateStr, shanghaiLoc)
		if err != nil {
			return
		}
		dayStart := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, shanghaiLoc)
		_, _ = c.GetDayBusyDetailsCached(bgCtx, dateStr, activeIDs, dayStart.Unix(), dayStart.Add(24*time.Hour).Unix(), true)
	}()
}

// StartRoomCacheWarmer 后台分层定时预热（带分布式 NX 锁防多副本重复轰炸飞书）：
// - 会议室目录：每 5 分钟刷新一次（硬 TTL 60m）
// - 今/明/后三天忙闲+真实主题/发起人：每 25 秒刷新一次（软 30s / 硬 15m）
// - 近 30 天飞书日历日程：每 45 秒刷新一次（软 45s / 硬 30m），彻底消除 /bookings/mine 3 秒冷加载
func (c *Client) StartRoomCacheWarmer(ctx context.Context) {
	warmDir := func(force bool) ([]string, bool) {
		if !c.cfg.FeishuReady() {
			return nil, false
		}
		var (
			rooms map[string]RoomInfo
			err   error
		)
		if force && c.tryAcquireRefreshLock(ctx, "meeting_elf:lock:warmer_dir", 240*time.Second) {
			_, rooms, err = c.RefreshRoomDirectory(ctx)
		} else {
			_, rooms, err = c.RoomDirectory(ctx)
		}
		if err != nil || len(rooms) == 0 {
			return nil, false
		}
		activeIDs := make([]string, 0, len(rooms))
		for _, r := range rooms {
			if !r.Disabled {
				activeIDs = append(activeIDs, r.ID)
			}
		}
		return activeIDs, true
	}

	warmBusy := func() {
		if !c.tryAcquireRefreshLock(ctx, "meeting_elf:lock:warmer_busy", 20*time.Second) {
			return
		}
		activeIDs, ok := warmDir(false)
		if !ok {
			return
		}
		now := time.Now().In(shanghaiLoc)
		for _, offset := range []int{0, 1, 2} {
			d := now.AddDate(0, 0, offset)
			dateStr := d.Format("2006-01-02")
			dayStart := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, shanghaiLoc)
			_, _ = c.GetDayBusyDetailsCached(ctx, dateStr, activeIDs, dayStart.Unix(), dayStart.Add(24*time.Hour).Unix(), true)
		}
	}

	warmCal := func() {
		if !c.cfg.FeishuReady() {
			return
		}
		if !c.tryAcquireRefreshLock(ctx, "meeting_elf:lock:warmer_cal", 35*time.Second) {
			return
		}
		_, _ = c.RefreshRecentCalendarEvents(ctx)
	}

	warmOrgMap := func(force bool) {
		if !c.cfg.FeishuReady() {
			return
		}
		if force && c.tryAcquireRefreshLock(ctx, "meeting_elf:lock:warmer_org_map", 25*time.Minute) {
			_, _, _ = c.RefreshOrgUserDeptMap(ctx)
			return
		}
		_, _, _ = c.GetOrgUserDeptMapCached(ctx)
	}

	warmRecentPast := func() {
		if !c.tryAcquireRefreshLock(ctx, "meeting_elf:lock:warmer_past_busy", 10*time.Minute) {
			return
		}
		activeIDs, ok := warmDir(false)
		if !ok {
			return
		}
		now := time.Now().In(shanghaiLoc)
		for _, offset := range []int{-1, -2, -3} {
			d := now.AddDate(0, 0, offset)
			dateStr := d.Format("2006-01-02")
			dayStart := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, shanghaiLoc)
			_, _ = c.GetDayBusyDetailsCached(ctx, dateStr, activeIDs, dayStart.Unix(), dayStart.Add(24*time.Hour).Unix(), false)
		}
	}

	go func() {
		// 启动立即全量预热一轮（全员部门索引 + 目录 + 近3天忙闲 + 过去3天历史忙闲 + 近期日历）
		warmOrgMap(false)
		warmDir(true)
		warmBusy()
		warmCal()
		go warmRecentPast()

		busyTicker := time.NewTicker(25 * time.Second)
		calTicker := time.NewTicker(45 * time.Second)
		dirTicker := time.NewTicker(5 * time.Minute)
		pastTicker := time.NewTicker(15 * time.Minute)
		orgMapTicker := time.NewTicker(30 * time.Minute)
		defer busyTicker.Stop()
		defer calTicker.Stop()
		defer dirTicker.Stop()
		defer pastTicker.Stop()
		defer orgMapTicker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-busyTicker.C:
				warmBusy()
			case <-calTicker.C:
				warmCal()
			case <-dirTicker.C:
				warmDir(true)
			case <-pastTicker.C:
				warmRecentPast()
			case <-orgMapTicker.C:
				warmOrgMap(true)
			}
		}
	}()
}

// RoomBusyDetailsBatch 拉取会议室忙闲并批量反查飞书 /meeting_room/summary/batch_get 补全真实会议主题与会议号
func (c *Client) RoomBusyDetailsBatch(ctx context.Context, roomIDs []string, startUnix, endUnix int64) (map[string][]BusySlot, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}
	result := map[string][]BusySlot{}
	var mu sync.Mutex
	var wg sync.WaitGroup

	tMin := time.Unix(startUnix, 0).In(shanghaiLoc).Format(time.RFC3339)
	tMax := time.Unix(endUnix, 0).In(shanghaiLoc).Format(time.RFC3339)

	for i := 0; i < len(roomIDs); i += 20 {
		endIdx := i + 20
		if endIdx > len(roomIDs) {
			endIdx = len(roomIDs)
		}
		batch := roomIDs[i:endIdx]
		wg.Add(1)
		go func(ids []string) {
			defer wg.Done()
			q := url.Values{"time_min": {tMin}, "time_max": {tMax}}
			for _, id := range ids {
				q.Add("room_ids", id)
			}
			out, _, err := c.apiCall(ctx, http.MethodGet, "/meeting_room/freebusy/batch_get?"+q.Encode(), nil, token)
			if err != nil {
				return
			}
			data, _ := out["data"].(map[string]any)
			fb, _ := data["free_busy"].(map[string]any)
			mu.Lock()
			defer mu.Unlock()
			for _, id := range ids {
				slots := []BusySlot{}
				if arr, ok := fb[id].([]any); ok {
					for _, raw := range arr {
						m, _ := raw.(map[string]any)
						stStr, _ := m["start_time"].(string)
						etStr, _ := m["end_time"].(string)
						st, err1 := time.Parse(time.RFC3339, stStr)
						et, err2 := time.Parse(time.RFC3339, etStr)
						if err1 != nil || err2 != nil || st.Unix() >= endUnix || et.Unix() <= startUnix {
							continue
						}
						uid, _ := m["uid"].(string)
						var origTime int64
						if ot, ok := m["original_time"].(float64); ok {
							origTime = int64(ot)
						}
						orgName, orgID := "", ""
						if org, ok := m["organizer_info"].(map[string]any); ok {
							orgName, _ = org["name"].(string)
							orgID, _ = org["open_id"].(string)
						}
						slots = append(slots, BusySlot{
							Start:        st.Unix(),
							End:          et.Unix(),
							UID:          uid,
							OriginalTime: origTime,
							Organizer:    strings.TrimSpace(orgName),
							OrganizerID:  strings.TrimSpace(orgID),
						})
					}
				}
				result[id] = slots
			}
		}(batch)
	}
	wg.Wait()

	// 批量反查真实会议主题（POST /meeting_room/summary/batch_get，按 40 条分批并发）
	type eventUIDReq struct {
		UID          string `json:"uid"`
		OriginalTime int64  `json:"original_time"`
	}
	uniqueReqs := []eventUIDReq{}
	seenUID := map[string]bool{}
	for _, slots := range result {
		for _, sl := range slots {
			if sl.UID == "" {
				continue
			}
			k := fmt.Sprintf("%s#%d", sl.UID, sl.OriginalTime)
			if !seenUID[k] {
				seenUID[k] = true
				uniqueReqs = append(uniqueReqs, eventUIDReq{UID: sl.UID, OriginalTime: sl.OriginalTime})
			}
		}
	}

	if len(uniqueReqs) > 0 {
		type summaryMeta struct {
			Title      string
			MeetingURL string
			MeetingNo  string
		}
		sumMap := map[string]summaryMeta{}
		var sumMu sync.Mutex
		var sumWg sync.WaitGroup

		for i := 0; i < len(uniqueReqs); i += 40 {
			endIdx := i + 40
			if endIdx > len(uniqueReqs) {
				endIdx = len(uniqueReqs)
			}
			chunk := uniqueReqs[i:endIdx]
			sumWg.Add(1)
			go func(items []eventUIDReq) {
				defer sumWg.Done()
				out, _, err := c.apiCall(ctx, http.MethodPost, "/meeting_room/summary/batch_get", map[string]any{
					"EventUids": items,
				}, token)
				if err != nil {
					return
				}
				data, _ := out["data"].(map[string]any)
				infos, _ := data["EventInfos"].([]any)
				sumMu.Lock()
				defer sumMu.Unlock()
				for _, rawInfo := range infos {
					im, ok := rawInfo.(map[string]any)
					if !ok {
						continue
					}
					uid, _ := im["uid"].(string)
					if uid == "" {
						continue
					}
					var origTime int64
					if ot, ok := im["original_time"].(float64); ok {
						origTime = int64(ot)
					}
					summary, _ := im["summary"].(string)
					mURL, mNo := "", ""
					if vc, ok := im["vchat"].(map[string]any); ok {
						mURL, _ = vc["meeting_url"].(string)
						if m := meetingNoRegex.FindStringSubmatch(mURL); len(m) > 1 {
							mNo = m[1]
						}
					}
					k := fmt.Sprintf("%s#%d", uid, origTime)
					sumMap[k] = summaryMeta{
						Title:      strings.TrimSpace(summary),
						MeetingURL: strings.TrimSpace(mURL),
						MeetingNo:  mNo,
					}
				}
			}(chunk)
		}
		sumWg.Wait()

		for rid, slots := range result {
			for idx := range slots {
				if slots[idx].UID == "" {
					continue
				}
				k := fmt.Sprintf("%s#%d", slots[idx].UID, slots[idx].OriginalTime)
				if meta, ok := sumMap[k]; ok {
					slots[idx].Title = meta.Title
					slots[idx].MeetingURL = meta.MeetingURL
					slots[idx].MeetingNo = meta.MeetingNo
				}
			}
			result[rid] = slots
		}
	}

	// 通过全公司组织架构缓存表批量补全发起人真实归属部门（以及缺失的发起人姓名）
	deptByOID, nameByOID, _ := c.GetOrgUserDeptMapCached(ctx)
	if len(deptByOID) > 0 || len(nameByOID) > 0 {
		// 构建唯一姓名 -> 部门反向索引（仅用于极少数无 open_id 的日程兜底）
		nameCount := make(map[string]int, len(nameByOID))
		deptByUniqueName := make(map[string]string, len(nameByOID))
		for oid, uname := range nameByOID {
			if uname == "" {
				continue
			}
			nameCount[uname]++
			if d := deptByOID[oid]; d != "" {
				deptByUniqueName[uname] = d
			}
		}
		for rid, slots := range result {
			for idx := range slots {
				oid := slots[idx].OrganizerID
				if oid != "" {
					if d := deptByOID[oid]; d != "" {
						slots[idx].Department = d
					}
					if slots[idx].Organizer == "" {
						if nm := nameByOID[oid]; nm != "" {
							slots[idx].Organizer = nm
						}
					}
				} else if slots[idx].Organizer != "" && nameCount[slots[idx].Organizer] == 1 {
					if d := deptByUniqueName[slots[idx].Organizer]; d != "" {
						slots[idx].Department = d
					}
				}
			}
			result[rid] = slots
		}
	}

	return result, nil
}

type orgUserDeptCache struct {
	UserDept     map[string]string `json:"userDept"`
	UserTopDept  map[string]string `json:"userTopDept,omitempty"`
	UserDeptPath map[string]string `json:"userDeptPath,omitempty"`
	UserName     map[string]string `json:"userName"`
	UserNick     map[string]string `json:"userNick,omitempty"`
	UserAvatar   map[string]string `json:"userAvatar,omitempty"`
	TopDepts     []string          `json:"topDepts,omitempty"`
	DeptCatalog  []orgDeptEntry    `json:"deptCatalog,omitempty"`
}

// GetUserProfile 返回指定员工的头像、昵称与部门路径（走内存/Redis 缓存）
func (c *Client) GetUserProfile(ctx context.Context, openID string) Contact {
	oid := strings.TrimSpace(openID)
	if oid == "" {
		return Contact{}
	}
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)
	c.orgMapMu.RLock()
	defer c.orgMapMu.RUnlock()
	return Contact{
		ID:         oid,
		Name:       c.orgUserName[oid],
		Nickname:   c.orgUserNick[oid],
		Avatar:     c.orgUserAvatar[oid],
		Department: c.orgUserDeptPath[oid],
	}
}

// GetUserTopDepartment 返回指定员工所属飞书一级部门，以及全公司飞书一级部门列表（均走内存/Redis SWR 缓存）
func (c *Client) GetUserTopDepartment(ctx context.Context, openID string) (string, []string) {
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)
	c.orgMapMu.RLock()
	topDept := c.orgUserTopDept[strings.TrimSpace(openID)]
	topDepts := append([]string(nil), c.orgTopDepts...)
	c.orgMapMu.RUnlock()
	if len(topDepts) == 0 && c.cfg.FeishuReady() {
		if children, _, err := c.OrgChildren(ctx, "0"); err == nil && len(children) > 0 {
			for _, d := range children {
				if strings.TrimSpace(d.Name) != "" {
					topDepts = append(topDepts, strings.TrimSpace(d.Name))
				}
			}
		}
	}
	return topDept, topDepts
}

// GetOrgUserDeptMapCached 获取全公司 open_id -> 归属部门 & 姓名 映射（进程内存 + Redis SWR 软 30m / 硬 6h）
func (c *Client) GetOrgUserDeptMapCached(ctx context.Context) (map[string]string, map[string]string, error) {
	c.orgMapMu.RLock()
	if time.Now().Before(c.orgMapExp) && len(c.orgUserDept) > 0 {
		d, n := c.orgUserDept, c.orgUserName
		c.orgMapMu.RUnlock()
		return d, n, nil
	}
	c.orgMapMu.RUnlock()

	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, redisOrgUserMapV3).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[orgUserDeptCache]
			if json.Unmarshal(raw, &env) == nil && len(env.Data.UserDept) > 0 {
				c.orgMapMu.Lock()
				c.orgUserDept = env.Data.UserDept
				c.orgUserTopDept = env.Data.UserTopDept
				c.orgUserDeptPath = env.Data.UserDeptPath
				c.orgUserName = env.Data.UserName
				c.orgUserNick = env.Data.UserNick
				c.orgUserAvatar = env.Data.UserAvatar
				c.orgTopDepts = env.Data.TopDepts
				c.orgDeptCatalog = env.Data.DeptCatalog
				c.orgMapExp = time.Now().Add(5 * time.Minute)
				c.orgMapMu.Unlock()
				if time.Since(time.Unix(env.FetchedAt, 0)) > orgUserMapSoftTTL {
					go func() {
						bgCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
						defer cancel()
						if c.tryAcquireRefreshLock(bgCtx, "meeting_elf:lock:refresh_org_user_map", 90*time.Second) {
							_, _, _ = c.RefreshOrgUserDeptMap(bgCtx)
						}
					}()
				}
				return env.Data.UserDept, env.Data.UserName, nil
			}
		}
	}
	return c.RefreshOrgUserDeptMap(ctx)
}

// RefreshOrgUserDeptMap 扫描飞书组织架构树（/contact/v3/departments/0/children?fetch_child=true + find_by_department）
// 构建全公司在职员工 open_id -> 部门/一级部门/部门路径/头像/昵称 与全公司部门目录，写入 Redis 共享缓存。
func (c *Client) RefreshOrgUserDeptMap(ctx context.Context) (map[string]string, map[string]string, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, nil, err
	}
	deptRows, err := c.pagedItems(ctx, "/contact/v3/departments/0/children", "items", token, url.Values{
		"fetch_child":        {"true"},
		"department_id_type": {"open_department_id"},
		"user_id_type":       {"open_id"},
	})
	if err != nil {
		return nil, nil, err
	}

	type deptMeta struct {
		ID          string
		Name        string
		ParentID    string
		MemberCount int
		Depth       int
		TopName     string
		FullPath    string
	}
	depts := make(map[string]*deptMeta, len(deptRows))
	deptOrder := make([]string, 0, len(deptRows))
	topDepts := make([]string, 0, 16)
	seenTop := map[string]bool{}
	for _, row := range deptRows {
		id, _ := row["open_department_id"].(string)
		name, _ := row["name"].(string)
		parentID, _ := row["parent_department_id"].(string)
		cnt, _ := row["member_count"].(float64)
		if st, ok := row["status"].(map[string]any); ok {
			if del, _ := st["is_deleted"].(bool); del {
				continue
			}
		}
		id = strings.TrimSpace(id)
		name = strings.TrimSpace(name)
		parentID = strings.TrimSpace(parentID)
		if id == "" || name == "" {
			continue
		}
		depts[id] = &deptMeta{
			ID:          id,
			Name:        name,
			ParentID:    parentID,
			MemberCount: int(cnt),
		}
		deptOrder = append(deptOrder, id)
		if (parentID == "" || parentID == "0") && !seenTop[name] {
			seenTop[name] = true
			topDepts = append(topDepts, name)
		}
	}

	// 计算每个部门层级深度、一级部门名与完整路径（如 "组织效率部-数字化与流程效率组"）
	var calcDepth func(id string, guard int) int
	calcDepth = func(id string, guard int) int {
		if guard > 12 {
			return 1
		}
		d, ok := depts[id]
		if !ok {
			return 0
		}
		if d.Depth > 0 {
			return d.Depth
		}
		if d.ParentID == "" || d.ParentID == "0" {
			d.Depth = 1
			d.TopName = d.Name
			d.FullPath = d.Name
			return 1
		}
		d.Depth = calcDepth(d.ParentID, guard+1) + 1
		if p, pok := depts[d.ParentID]; pok {
			if p.TopName != "" {
				d.TopName = p.TopName
			} else {
				d.TopName = d.Name
			}
			if p.FullPath != "" {
				d.FullPath = p.FullPath + "-" + d.Name
			} else {
				d.FullPath = d.Name
			}
		} else {
			d.TopName = d.Name
			d.FullPath = d.Name
		}
		return d.Depth
	}
	activeDepts := make([]*deptMeta, 0, len(depts))
	for _, id := range deptOrder {
		d := depts[id]
		calcDepth(id, 0)
		if d.TopName == "" {
			d.TopName = d.Name
		}
		if d.FullPath == "" {
			d.FullPath = d.Name
		}
		if d.MemberCount > 0 {
			activeDepts = append(activeDepts, d)
		}
	}

	userDept := make(map[string]string, 512)
	userTopDept := make(map[string]string, 512)
	userDeptPath := make(map[string]string, 512)
	userDeptDepth := make(map[string]int, 512)
	userName := make(map[string]string, 512)
	userNick := make(map[string]string, 512)
	userAvatar := make(map[string]string, 512)
	deptMembers := make(map[string][]string, len(activeDepts))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)

	for _, d := range activeDepts {
		dm := d
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			uRows, uErr := c.pagedItems(ctx, "/contact/v3/users/find_by_department", "items", token, url.Values{
				"department_id_type": {"open_department_id"},
				"user_id_type":       {"open_id"},
				"department_id":      {dm.ID},
			})
			if uErr != nil || len(uRows) == 0 {
				return
			}
			mu.Lock()
			defer mu.Unlock()
			mids := make([]string, 0, len(uRows))
			for _, row := range uRows {
				oid, _ := row["open_id"].(string)
				nm, _ := row["name"].(string)
				nick, _ := row["nickname"].(string)
				enName, _ := row["en_name"].(string)
				isAgent, _ := row["is_agent"].(bool)
				st, _ := row["status"].(map[string]any)
				oid = strings.TrimSpace(oid)
				nm = strings.TrimSpace(nm)
				if oid == "" || isAgent {
					continue
				}
				if b, _ := st["is_resigned"].(bool); b {
					continue
				}
				if b, _ := st["is_frozen"].(bool); b {
					continue
				}
				mids = append(mids, oid)
				if nm != "" {
					userName[oid] = nm
				}
				nk := strings.TrimSpace(nick)
				if nk == "" {
					nk = strings.TrimSpace(enName)
				}
				if nk != "" {
					userNick[oid] = nk
				}
				if av, ok := row["avatar"].(map[string]any); ok {
					if a72, _ := av["avatar_72"].(string); strings.TrimSpace(a72) != "" {
						userAvatar[oid] = strings.TrimSpace(a72)
					} else if a240, _ := av["avatar_240"].(string); strings.TrimSpace(a240) != "" {
						userAvatar[oid] = strings.TrimSpace(a240)
					}
				}
				if prevDepth, exists := userDeptDepth[oid]; !exists || dm.Depth >= prevDepth {
					userDept[oid] = dm.Name
					userTopDept[oid] = dm.TopName
					userDeptPath[oid] = dm.FullPath
					userDeptDepth[oid] = dm.Depth
				}
			}
			if len(mids) > 0 {
				deptMembers[dm.ID] = mids
			}
		}()
	}
	wg.Wait()

	deptCatalog := make([]orgDeptEntry, 0, len(activeDepts))
	for _, d := range activeDepts {
		mids := deptMembers[d.ID]
		cnt := d.MemberCount
		if len(mids) > cnt {
			cnt = len(mids)
		}
		deptCatalog = append(deptCatalog, orgDeptEntry{
			ID:          d.ID,
			Name:        d.Name,
			Path:        d.FullPath,
			MemberCount: cnt,
			MemberIDs:   mids,
		})
	}

	if len(userDept) > 0 {
		c.orgMapMu.Lock()
		c.orgUserDept = userDept
		c.orgUserTopDept = userTopDept
		c.orgUserDeptPath = userDeptPath
		c.orgUserName = userName
		c.orgUserNick = userNick
		c.orgUserAvatar = userAvatar
		c.orgTopDepts = topDepts
		c.orgDeptCatalog = deptCatalog
		c.orgMapExp = time.Now().Add(5 * time.Minute)
		c.orgMapMu.Unlock()
		if c.rdb != nil {
			env := swrEnvelope[orgUserDeptCache]{
				FetchedAt: time.Now().Unix(),
				Data: orgUserDeptCache{
					UserDept:     userDept,
					UserTopDept:  userTopDept,
					UserDeptPath: userDeptPath,
					UserName:     userName,
					UserNick:     userNick,
					UserAvatar:   userAvatar,
					TopDepts:     topDepts,
					DeptCatalog:  deptCatalog,
				},
			}
			if b, mErr := json.Marshal(env); mErr == nil {
				_ = c.rdb.Set(ctx, redisOrgUserMapV3, b, orgUserMapHardTTL).Err()
			}
		}
	}
	return userDept, userName, nil
}

func (c *Client) RoomBusyBatch(ctx context.Context, roomIDs []string, startUnix, endUnix int64) (map[string][][2]int64, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}
	result := map[string][][2]int64{}
	var mu sync.Mutex
	var wg sync.WaitGroup

	tMin := time.Unix(startUnix, 0).In(shanghaiLoc).Format(time.RFC3339)
	tMax := time.Unix(endUnix, 0).In(shanghaiLoc).Format(time.RFC3339)

	for i := 0; i < len(roomIDs); i += 20 {
		endIdx := i + 20
		if endIdx > len(roomIDs) {
			endIdx = len(roomIDs)
		}
		batch := roomIDs[i:endIdx]
		wg.Add(1)
		go func(ids []string) {
			defer wg.Done()
			q := url.Values{"time_min": {tMin}, "time_max": {tMax}}
			for _, id := range ids {
				q.Add("room_ids", id)
			}
			out, _, err := c.apiCall(ctx, http.MethodGet, "/meeting_room/freebusy/batch_get?"+q.Encode(), nil, token)
			if err != nil {
				return
			}
			data, _ := out["data"].(map[string]any)
			fb, _ := data["free_busy"].(map[string]any)
			mu.Lock()
			defer mu.Unlock()
			for _, id := range ids {
				slots := [][2]int64{}
				if arr, ok := fb[id].([]any); ok {
					for _, raw := range arr {
						m, _ := raw.(map[string]any)
						stStr, _ := m["start_time"].(string)
						etStr, _ := m["end_time"].(string)
						st, err1 := time.Parse(time.RFC3339, stStr)
						et, err2 := time.Parse(time.RFC3339, etStr)
						if err1 == nil && err2 == nil && st.Unix() < endUnix && et.Unix() > startUnix {
							slots = append(slots, [2]int64{st.Unix(), et.Unix()})
						}
					}
				}
				result[id] = slots
			}
		}(batch)
	}
	wg.Wait()
	return result, nil
}

// BookEvent 严格复用已验证的「会议精灵应用身份建日程 + 绑定会议室 + 写owner_id与auto_record」流程
func (c *Client) BookEvent(ctx context.Context, requesterOpenID string, req BookingRequest) (*BookingResult, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}
	if req.RoomID != "" {
		busy, err := c.RoomBusyBatch(ctx, []string{req.RoomID}, req.StartUnix, req.EndUnix)
		if err != nil {
			return nil, errors.New("暂时无法确认会议室忙闲，请稍后重试")
		}
		if len(busy[req.RoomID]) > 0 {
			return &BookingResult{Status: "room_conflict", Message: "所选会议室时段已被飞书侧占用"}, nil
		}
	}

	attendeeSet := map[string]bool{requesterOpenID: true}
	chatSet := map[string]bool{}
	for _, id := range req.AttendeeIDs {
		id = strings.TrimSpace(id)
		if strings.HasPrefix(id, "ou_") {
			attendeeSet[id] = true
		} else if strings.HasPrefix(id, "oc_") {
			chatSet[id] = true
		}
	}
	for _, cid := range req.AttendeeChatIDs {
		cid = strings.TrimSpace(cid)
		if strings.HasPrefix(cid, "oc_") {
			chatSet[cid] = true
		}
	}
	sortedUsers := make([]string, 0, len(attendeeSet))
	for id := range attendeeSet {
		sortedUsers = append(sortedUsers, id)
	}
	sort.Strings(sortedUsers)
	sortedChats := make([]string, 0, len(chatSet))
	for cid := range chatSet {
		sortedChats = append(sortedChats, cid)
	}
	sort.Strings(sortedChats)

	nonce := req.RequestID
	if nonce == "" {
		nonce = uuid.NewString()
	}
	idemSeed := fmt.Sprintf("%s|%s|%s|%d|%d|%s|%s|%s", requesterOpenID, nonce, req.Title, req.StartUnix, req.EndUnix, strings.Join(sortedUsers, ","), strings.Join(sortedChats, ","), req.RoomID)
	idemKey := uuid.NewSHA1(uuid.NameSpaceURL, []byte(idemSeed)).String()

	eventsPath := "/calendar/v4/calendars/" + url.PathEscape(c.cfg.FeishuCalendar) + "/events"
	startTimeObj := map[string]string{"timestamp": strconv.FormatInt(req.StartUnix, 10), "timezone": "Asia/Shanghai"}
	endTimeObj := map[string]string{"timestamp": strconv.FormatInt(req.EndUnix, 10), "timezone": "Asia/Shanghai"}
	if req.IsAllDay {
		stDate := time.Unix(req.StartUnix, 0).In(shanghaiLoc).Format("2006-01-02")
		etDate := time.Unix(req.EndUnix, 0).In(shanghaiLoc).Format("2006-01-02")
		if etDate <= stDate {
			etDate = time.Unix(req.StartUnix, 0).In(shanghaiLoc).AddDate(0, 0, 1).Format("2006-01-02")
		}
		startTimeObj = map[string]string{"date": stDate}
		endTimeObj = map[string]string{"date": etDate}
	}

	createBody := map[string]any{
		"summary":     req.Title,
		"description": fmt.Sprintf("关联事项：%s\n%s", req.TopicLabel, req.Description),
		"start_time":  startTimeObj,
		"end_time":    endTimeObj,
		"vchat": map[string]any{
			"vc_type": "vc",
			"meeting_settings": map[string]any{
				"owner_id":              requesterOpenID,
				"auto_record":           true,
				"allow_attendees_start": req.AllowAttendeesStart,
			},
		},
	}
	if req.Location != "" {
		createBody["location"] = map[string]string{"name": req.Location}
	}
	if req.Visibility != "" {
		createBody["visibility"] = req.Visibility
	}
	if req.FreeBusyStatus != "" {
		createBody["free_busy_status"] = req.FreeBusyStatus
	}
	if req.AttendeeAbility != "" {
		createBody["attendee_ability"] = req.AttendeeAbility
	}
	if req.Recurrence != "" {
		createBody["recurrence"] = req.Recurrence
	}
	if len(req.Reminders) > 0 {
		rems := make([]map[string]int, 0, len(req.Reminders))
		for _, m := range req.Reminders {
			rems = append(rems, map[string]int{"minutes": m})
		}
		createBody["reminders"] = rems
	}
	if len(req.AttachmentTokens) > 0 {
		atts := make([]map[string]string, 0, len(req.AttachmentTokens))
		for _, ft := range req.AttachmentTokens {
			if ft != "" {
				atts = append(atts, map[string]string{"file_token": ft})
			}
		}
		if len(atts) > 0 {
			createBody["attachments"] = atts
		}
	}
	q := url.Values{"user_id_type": {"open_id"}, "idempotency_key": {idemKey}}
	out, _, err := c.apiCall(ctx, http.MethodPost, eventsPath+"?"+q.Encode(), createBody, token)
	if err != nil {
		return nil, err
	}
	evData, _ := out["data"].(map[string]any)
	evObj, _ := evData["event"].(map[string]any)
	eventID, _ := evObj["event_id"].(string)
	appLink, _ := evObj["app_link"].(string)
	vchat, _ := evObj["vchat"].(map[string]any)
	meetingURL, _ := vchat["meeting_url"].(string)
	meetingNo := ""
	if m := meetingNoRegex.FindStringSubmatch(meetingURL); len(m) > 1 {
		meetingNo = m[1]
	}

	attendeesPath := eventsPath + "/" + url.PathEscape(eventID) + "/attendees?user_id_type=open_id"
	roomStatus := ""
	if req.RoomID != "" {
		_, _, err = c.apiCall(ctx, http.MethodPost, attendeesPath, map[string]any{
			"attendees":                []map[string]string{{"type": "resource", "room_id": req.RoomID, "operate_id": requesterOpenID}},
			"add_operator_to_attendee": false,
		}, token)
		if err != nil {
			return &BookingResult{Status: "room_conflict", EventID: eventID, AppLink: appLink, Message: "日程已建但会议室预订失败: " + err.Error()}, nil
		}
		roomStatus = c.checkRoomRSVP(ctx, eventsPath+"/"+url.PathEscape(eventID)+"/attendees", req.RoomID, token)
		if roomStatus == "declined" {
			return &BookingResult{Status: "room_conflict", EventID: eventID, AppLink: appLink, RoomStatus: roomStatus, Message: "飞书拒绝了会议室预订"}, nil
		}
	}

	userAtts := make([]map[string]string, 0, len(sortedUsers))
	for _, uid := range sortedUsers {
		userAtts = append(userAtts, map[string]string{"type": "user", "user_id": uid})
	}
	if len(userAtts) > 0 {
		_, _, _ = c.apiCall(ctx, http.MethodPost, attendeesPath, map[string]any{
			"attendees":         userAtts,
			"need_notification": true,
		}, token)
	}

	// 将通过飞书原生「选群」添加的群聊作为 chat 参与人写入飞书日程（整群成员自动收到日程邀请）
	chatInviteWarn := ""
	if len(sortedChats) > 0 {
		chatAtts := make([]map[string]any, 0, len(sortedChats))
		for _, cid := range sortedChats {
			chatAtts = append(chatAtts, map[string]any{
				"type":        "chat",
				"chat_id":     cid,
				"is_optional": false,
			})
		}
		if _, _, chatErr := c.apiCall(ctx, http.MethodPost, attendeesPath, map[string]any{
			"attendees":         chatAtts,
			"need_notification": true,
		}, token); chatErr != nil {
			chatInviteWarn = "部分群聊参与人未能自动拉入日程（需机器人可见或群允许被拉日程）：" + chatErr.Error()
		}
	}

	// 读回最新日程拿 meeting_url 和 auto_record
	if detailOut, _, err := c.apiCall(ctx, http.MethodGet, eventsPath+"/"+url.PathEscape(eventID)+"?user_id_type=open_id&need_meeting_settings=true", nil, token); err == nil {
		if d, ok := detailOut["data"].(map[string]any); ok {
			if e, ok := d["event"].(map[string]any); ok {
				if vc, ok := e["vchat"].(map[string]any); ok {
					if u, _ := vc["meeting_url"].(string); u != "" {
						meetingURL = u
						if m := meetingNoRegex.FindStringSubmatch(u); len(m) > 1 {
							meetingNo = m[1]
						}
					}
				}
			}
		}
	}

	// 可选：同步创建会议群（依赖 im:chat:create 权限，失败不阻断日程创建并如实提示）
	chatID := ""
	chatWarning := chatInviteWarn
	if req.CreateMeetingGroup {
		cid, cErr := c.CreateMeetingChat(ctx, req.Title, requesterOpenID, sortedUsers, token)
		if cErr != nil {
			msg := "日程已创建，但创建会议群失败（需开通飞书应用 im:chat:create 权限）：" + cErr.Error()
			if chatWarning != "" {
				chatWarning += "；" + msg
			} else {
				chatWarning = msg
			}
		} else {
			chatID = cid
		}
	}

	// 乐观写入当日新占座时段并后台异步刷新缓存（即刻可见且不制造冷击穿）
	dStr := time.Unix(req.StartUnix, 0).In(shanghaiLoc).Format("2006-01-02")
	if c.rdb != nil && req.RoomID != "" {
		busyKey := redisRoomBusyPfxV4 + dStr
		if raw, err := c.rdb.Get(ctx, busyKey).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[map[string][]BusySlot]
			if json.Unmarshal(raw, &env) == nil && env.Data != nil {
				env.Data[req.RoomID] = append(env.Data[req.RoomID], BusySlot{
					Start:       req.StartUnix,
					End:         req.EndUnix,
					Title:       req.Title,
					Organizer:   c.cfg.BookingPeople[requesterOpenID],
					OrganizerID: requesterOpenID,
					MeetingNo:   meetingNo,
					MeetingURL:  meetingURL,
				})
				env.FetchedAt = time.Now().Unix()
				if b, mErr := json.Marshal(env); mErr == nil {
					_ = c.rdb.Set(ctx, busyKey, b, roomBusyHardTTL).Err()
				}
			}
		}
	}
	c.RefreshDayBusyAsync(dStr)
	c.RefreshRecentCalendarEventsAsync()

	return &BookingResult{
		Status:        "confirmed",
		EventID:       eventID,
		MeetingNo:     meetingNo,
		MeetingURL:    meetingURL,
		AppLink:       appLink,
		RoomStatus:    roomStatus,
		ChatID:        chatID,
		ChatWarning:   chatWarning,
		AutoRecord:    true,
		AttendeeCount: len(sortedUsers),
	}, nil
}

func (c *Client) checkRoomRSVP(ctx context.Context, path, roomID, token string) string {
	out, _, err := c.apiCall(ctx, http.MethodGet, path+"?user_id_type=open_id&page_size=50", nil, token)
	if err != nil {
		return "pending"
	}
	data, _ := out["data"].(map[string]any)
	items, _ := data["items"].([]any)
	for _, raw := range items {
		m, _ := raw.(map[string]any)
		if m["type"] == "resource" && m["room_id"] == roomID {
			switch m["rsvp_status"] {
			case "accept":
				return "accepted"
			case "decline", "removed":
				return "declined"
			default:
				return "pending"
			}
		}
	}
	return "missing"
}

// FetchAllMinutesByNo 仅凭 9 位会议号拉取该会议号下所有场次的独立智能纪要。
// 当 startUnix/endUnix 为 0 时，自动按飞书 list_by_no 上限检索最近 89 天内的全部场次。
func (c *Client) FetchAllMinutesByNo(ctx context.Context, meetingNo string, startUnix, endUnix int64) ([]*FetchedMinutes, error) {
	cleanNo := strings.ReplaceAll(strings.TrimSpace(meetingNo), " ", "")
	if len(cleanNo) != 9 {
		return nil, errors.New("会议号必须是 9 位数字")
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}
	if startUnix <= 0 || endUnix <= 0 || endUnix <= startUnix {
		now := time.Now()
		endUnix = now.Add(24 * time.Hour).Unix()
		startUnix = now.Add(-89 * 24 * time.Hour).Unix()
	}

	var allBriefs []map[string]any
	pageToken := ""
	for i := 0; i < 10; i++ {
		q := url.Values{
			"meeting_no": {cleanNo},
			"start_time": {strconv.FormatInt(startUnix, 10)},
			"end_time":   {strconv.FormatInt(endUnix, 10)},
			"page_size":  {"50"},
		}
		if pageToken != "" {
			q.Set("page_token", pageToken)
		}
		lookup, _, err := c.apiCall(ctx, http.MethodGet, "/vc/v1/meetings/list_by_no?"+q.Encode(), nil, token)
		if err != nil {
			return nil, err
		}
		lData, _ := lookup["data"].(map[string]any)
		briefs, _ := lData["meeting_briefs"].([]any)
		for _, b := range briefs {
			if bm, ok := b.(map[string]any); ok {
				allBriefs = append(allBriefs, bm)
			}
		}
		hasMore, _ := lData["has_more"].(bool)
		nextTok, _ := lData["page_token"].(string)
		if !hasMore || nextTok == "" {
			break
		}
		pageToken = nextTok
	}

	if len(allBriefs) == 0 {
		return []*FetchedMinutes{{State: "no_meeting"}}, nil
	}

	results := make([]*FetchedMinutes, 0, len(allBriefs))
	seen := map[string]bool{}
	for _, brief := range allBriefs {
		vcMeetingID := fmt.Sprintf("%v", brief["id"])
		if vcMeetingID == "" || seen[vcMeetingID] {
			continue
		}
		seen[vcMeetingID] = true
		fm, err := c.fetchMinutesForMeetingID(ctx, token, vcMeetingID)
		if err != nil && fm == nil {
			continue
		}
		if fm != nil {
			results = append(results, fm)
		}
	}
	if len(results) == 0 {
		return []*FetchedMinutes{{State: "no_note"}}, nil
	}
	// 按开会时间倒序排列，确保最新一场优先被探测命中
	sort.SliceStable(results, func(i, j int) bool {
		return results[i].StartTime > results[j].StartTime
	})
	return results, nil
}

// FetchIndependentMinutes 严格实现 4 步应用身份独立智能纪要读取链路（供单场探测使用）：
// 1. /vc/v1/meetings/list_by_no -> meeting_id
// 2. /vc/v1/meetings/{meeting_id} -> note_id & 真实人数
// 3. /vc/v1/notes/{note_id} -> artifacts[].doc_token（兼容 note_doc_token）
// 4. /docx/v1/documents/{doc_token}/raw_content -> 纪要全文
func (c *Client) FetchIndependentMinutes(ctx context.Context, meetingNo string, startUnix, endUnix int64) (*FetchedMinutes, error) {
	all, err := c.FetchAllMinutesByNo(ctx, meetingNo, startUnix, endUnix)
	if err != nil {
		return nil, err
	}
	// 若最新一场仍在开会中，直接返回 ongoing，避免误把进行中的残缺记录拿去质检
	if len(all) > 0 && all[0].State == "ongoing" {
		return all[0], nil
	}
	// 优先返回最新一场状态为 read 的纪要
	for _, fm := range all {
		if fm.State == "read" {
			return fm, nil
		}
	}
	return all[0], nil
}

func (c *Client) fetchMinutesForMeetingID(ctx context.Context, token, vcMeetingID string) (*FetchedMinutes, error) {
	// Step 2: 查会议详情获取 note_id、实际时长、真实人类参会数与参会人 open_id
	detail, _, err := c.apiCall(ctx, http.MethodGet, "/vc/v1/meetings/"+url.PathEscape(vcMeetingID)+"?user_id_type=open_id", nil, token)
	if err != nil {
		return nil, err
	}
	dData, _ := detail["data"].(map[string]any)
	meetingObj, _ := dData["meeting"].(map[string]any)
	topic, _ := meetingObj["topic"].(string)
	vcStatus := strings.TrimSpace(fmt.Sprintf("%v", meetingObj["status"]))
	st, _ := strconv.ParseInt(fmt.Sprintf("%v", meetingObj["start_time"]), 10, 64)
	et, _ := strconv.ParseInt(fmt.Sprintf("%v", meetingObj["end_time"]), 10, 64)
	// 飞书 VC status: 1=呼叫中, 2=进行中, 3=已结束；未结束或无结束时间时禁止提前质检
	if vcStatus == "1" || vcStatus == "2" || et <= 0 {
		return &FetchedMinutes{
			VCMeetingID:  vcMeetingID,
			MeetingTopic: topic,
			StartTime:    st,
			EndTime:      et,
			State:        "ongoing",
		}, nil
	}
	actualMins := 0
	if st > 0 && et > st {
		actualMins = int((et - st) / 60)
	}
	pCount := 0
	vcOpenIDs := []string{}
	if ps, ok := meetingObj["participants"].([]any); ok && len(ps) > 0 {
		seenUID := map[string]bool{}
		for _, rawP := range ps {
			pm, ok := rawP.(map[string]any)
			if !ok {
				continue
			}
			// 剔除明显非真人（如会议室终端、机器人/应用账号）
			uType := fmt.Sprintf("%v", pm["user_type"])
			if uType != "" && uType != "<nil>" && uType != "1" {
				continue
			}
			uid := fmt.Sprintf("%v", pm["id"])
			if uid != "" && uid != "<nil>" {
				if seenUID[uid] {
					continue
				}
				seenUID[uid] = true
				if strings.HasPrefix(uid, "ou_") {
					vcOpenIDs = append(vcOpenIDs, uid)
				}
			}
			pCount++
		}
	}
	if pCount == 0 {
		pCount, _ = strconv.Atoi(fmt.Sprintf("%v", meetingObj["participant_count"]))
	}

	// 兼容不同版本返回字段中的 note_id
	noteID, _ := meetingObj["note_id"].(string)
	if noteID == "" {
		if batchOut, _, bErr := c.apiCall(ctx, http.MethodGet, "/vc/v1/meetings?meeting_ids="+url.QueryEscape(vcMeetingID), nil, token); bErr == nil {
			if bd, ok := batchOut["data"].(map[string]any); ok {
				if ms, ok := bd["meetings"].([]any); ok && len(ms) > 0 {
					if m0, ok := ms[0].(map[string]any); ok {
						noteID, _ = m0["note_id"].(string)
					}
				}
			}
		}
	}
	if noteID == "" {
		return &FetchedMinutes{
			VCMeetingID:    vcMeetingID,
			MeetingTopic:   topic,
			StartTime:      st,
			EndTime:        et,
			ActualMinutes:  actualMins,
			HumanAttendees: pCount,
			State:          "no_note",
		}, nil
	}

	// Step 3: 查 note 详情获取 doc_token（新版飞书在 note.artifacts[].doc_token：1=智能纪要，2=文字记录）
	noteOut, _, err := c.apiCall(ctx, http.MethodGet, "/vc/v1/notes/"+url.PathEscape(noteID), nil, token)
	if err != nil {
		return &FetchedMinutes{
			VCMeetingID:  vcMeetingID,
			MeetingTopic: topic,
			NoteID:       noteID,
			State:        "permission_denied",
		}, err
	}
	nData, _ := noteOut["data"].(map[string]any)
	noteObj, _ := nData["note"].(map[string]any)

	var candidateTokens []string
	var summaryToken, transcriptToken string
	if arts, ok := noteObj["artifacts"].([]any); ok {
		for _, a := range arts {
			am, ok := a.(map[string]any)
			if !ok {
				continue
			}
			dt, _ := am["doc_token"].(string)
			if dt == "" {
				continue
			}
			aType, _ := am["artifact_type"].(float64)
			if int(aType) == 1 && summaryToken == "" {
				summaryToken = dt
			} else if int(aType) == 2 && transcriptToken == "" {
				transcriptToken = dt
			} else {
				candidateTokens = append(candidateTokens, dt)
			}
		}
	}
	// 确定智能纪要（artifact_type=1）与文字记录/逐字稿（artifact_type=2）双源 token
	if summaryToken == "" && len(candidateTokens) > 0 {
		summaryToken = candidateTokens[0]
	}
	if summaryToken == "" {
		if legacy, _ := noteObj["note_doc_token"].(string); legacy != "" {
			summaryToken = legacy
		}
	}

	if summaryToken == "" && transcriptToken == "" {
		return &FetchedMinutes{
			VCMeetingID:  vcMeetingID,
			MeetingTopic: topic,
			NoteID:       noteID,
			State:        "waiting",
		}, nil
	}

	// Step 4: 双源树形拉取（同时读取智能纪要 blocks + 文字记录 blocks，零新增权限；失败时自动降级 raw_content）
	var (
		sumBlocks, verbBlocks []map[string]any
		sumRawFallback        string
		verbRawFallback       string
		lastErr               error
	)

	fetchDocRaw := func(dt string) (string, error) {
		docOut, _, dErr := c.apiCall(ctx, http.MethodGet, "/docx/v1/documents/"+url.PathEscape(dt)+"/raw_content", nil, token)
		if dErr != nil {
			return "", dErr
		}
		docData, _ := docOut["data"].(map[string]any)
		txt, _ := docData["content"].(string)
		return txt, nil
	}

	if summaryToken != "" {
		if blks, bErr := c.pagedItems(ctx, "/docx/v1/documents/"+url.PathEscape(summaryToken)+"/blocks", "items", token, nil); bErr == nil && len(blks) > 0 {
			sumBlocks = blks
		} else {
			if bErr != nil {
				lastErr = bErr
			}
			if raw, rErr := fetchDocRaw(summaryToken); rErr == nil && strings.TrimSpace(raw) != "" {
				sumRawFallback = raw
			} else if rErr != nil {
				lastErr = rErr
			}
		}
	}

	if transcriptToken != "" {
		if blks, bErr := c.pagedItems(ctx, "/docx/v1/documents/"+url.PathEscape(transcriptToken)+"/blocks", "items", token, nil); bErr == nil && len(blks) > 0 {
			verbBlocks = blks
		} else {
			if raw, rErr := fetchDocRaw(transcriptToken); rErr == nil && strings.TrimSpace(raw) != "" {
				verbRawFallback = raw
			}
		}
	}

	// 批量解析两篇文档中出现的全部 @mention open_id -> 真实姓名（带 Redis 缓存）
	mentionIDs := CollectMentionUserIDs(sumBlocks, verbBlocks)
	nameMap := c.ResolveUserNames(ctx, mentionIDs, token)

	parsedSum := ParseSummaryBlocks(sumBlocks, nameMap)
	parsedVerb := ParseVerbatimBlocks(verbBlocks, nameMap)

	summaryText := strings.TrimSpace(parsedSum.CleanText)
	if summaryText == "" && strings.TrimSpace(sumRawFallback) != "" {
		summaryText = strings.TrimSpace(sumRawFallback)
	}
	verbatimText := strings.TrimSpace(parsedVerb.CleanText)
	if verbatimText == "" && strings.TrimSpace(verbRawFallback) != "" {
		verbatimText = strings.TrimSpace(verbRawFallback)
	}

	if summaryText == "" && verbatimText == "" {
		primaryTok := summaryToken
		if primaryTok == "" {
			primaryTok = transcriptToken
		}
		if lastErr != nil {
			return &FetchedMinutes{
				VCMeetingID:  vcMeetingID,
				MeetingTopic: topic,
				NoteID:       noteID,
				NoteDocToken: primaryTok,
				State:        "permission_denied",
			}, lastErr
		}
		return &FetchedMinutes{
			VCMeetingID:  vcMeetingID,
			MeetingTopic: topic,
			NoteID:       noteID,
			NoteDocToken: primaryTok,
			State:        "waiting",
		}, nil
	}

	// 刚散会 3 分钟内若飞书 AI 智能纪要尚未生成完整（仅先出了逐字稿或纪要正文 < 80 字），先等待 1-2 个探测周期以获取完整双源纪要
	if et > 0 && time.Now().Unix()-et < 180 && len([]rune(summaryText)) < 80 {
		primaryTok := summaryToken
		if primaryTok == "" {
			primaryTok = transcriptToken
		}
		return &FetchedMinutes{
			VCMeetingID:  vcMeetingID,
			MeetingTopic: topic,
			StartTime:    st,
			EndTime:      et,
			NoteID:       noteID,
			NoteDocToken: primaryTok,
			State:        "waiting_summary",
		}, nil
	}

	sourceMode := "summary_only"
	if summaryText != "" && verbatimText != "" {
		sourceMode = "dual_source"
	} else if summaryText == "" && verbatimText != "" {
		sourceMode = "verbatim_only"
	}

	primaryTok := summaryToken
	primaryContent := summaryText
	if primaryTok == "" {
		primaryTok = transcriptToken
		primaryContent = verbatimText
	} else if primaryContent == "" {
		primaryContent = verbatimText
	}

	// 合并 VC 实到参会人 open_id 与智能纪要文档 @mention 参会人 open_id
	mergedOpenIDs := []string{}
	seenOID := map[string]bool{}
	for _, oid := range append(vcOpenIDs, parsedSum.AttendeeIDs...) {
		if strings.HasPrefix(oid, "ou_") && !seenOID[oid] {
			seenOID[oid] = true
			mergedOpenIDs = append(mergedOpenIDs, oid)
		}
	}
	// 若 VC 接口未返回参会人数，回退到文档元信息 @mention 参会人数
	if pCount <= 0 && len(mergedOpenIDs) > 0 {
		pCount = len(mergedOpenIDs)
	}

	return &FetchedMinutes{
		VCMeetingID:        vcMeetingID,
		MeetingTopic:       topic,
		NoteID:             noteID,
		NoteDocToken:       primaryTok,
		TranscriptDocToken: transcriptToken,
		SourceMode:         sourceMode,
		StartTime:          st,
		EndTime:            et,
		ActualMinutes:      actualMins,
		HumanAttendees:     pCount,
		AttendeeNames:      parsedSum.AttendeeNames,
		AttendeeOpenIDs:    mergedOpenIDs,
		ImageCount:         parsedSum.ImageCount,
		BoardCount:         parsedSum.BoardCount,
		TableCount:         parsedSum.TableCount,
		MediaManifest:      parsedSum.MediaManifest,
		RawContent:         primaryContent,
		VerbatimContent:    verbatimText,
		SummaryParagraphs:  parsedSum.Paragraphs,
		VerbatimParagraphs: parsedVerb.Paragraphs,
		SpeakerStats:       parsedVerb.SpeakerStats,
		State:              "read",
	}, nil
}

// ListEventAttendeeOpenIDs 读取飞书日程中的全部真人参会人 open_id（过滤会议室等非人类资源）
func (c *Client) ListEventAttendeeOpenIDs(ctx context.Context, eventID string) []string {
	if eventID == "" || strings.HasPrefix(eventID, "evt_local_") || !c.cfg.FeishuReady() {
		return nil
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil
	}
	path := "/calendar/v4/calendars/" + url.PathEscape(c.cfg.FeishuCalendar) + "/events/" + url.PathEscape(eventID) + "/attendees"
	rows, err := c.pagedItems(ctx, path, "items", token, url.Values{"user_id_type": {"open_id"}})
	if err != nil {
		return nil
	}
	out := []string{}
	seen := map[string]bool{}
	for _, r := range rows {
		aType, _ := r["type"].(string)
		if aType != "user" {
			continue
		}
		uid, _ := r["user_id"].(string)
		if strings.HasPrefix(uid, "ou_") && !seen[uid] {
			seen[uid] = true
			out = append(out, uid)
		}
	}
	return out
}

// ListEventAttendeeOpenIDsCached 带 30 分钟 Redis 缓存读取飞书日程全部真人参会人 open_id（用于「会议基因」部门因子聚合）
func (c *Client) ListEventAttendeeOpenIDsCached(ctx context.Context, eventID string) []string {
	if eventID == "" || strings.HasPrefix(eventID, "evt_local_") || !c.cfg.FeishuReady() {
		return nil
	}
	cacheKey := "meeting_elf:cache:ev_atts:" + eventID
	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, cacheKey).Bytes(); err == nil && len(raw) > 0 {
			var cached []string
			if json.Unmarshal(raw, &cached) == nil {
				return cached
			}
		}
	}
	ids := c.ListEventAttendeeOpenIDs(ctx, eventID)
	if ids == nil {
		ids = []string{}
	}
	if c.rdb != nil {
		if b, err := json.Marshal(ids); err == nil {
			_ = c.rdb.Set(ctx, cacheKey, b, 30*time.Minute).Err()
		}
	}
	return ids
}

type QCCardDim struct {
	Label      string
	Score      *int
	IsDoubtful bool
}

type QCCardPayload struct {
	QCID          int64
	Title         string
	Grade         string
	Total         int
	MeetingType   string
	OrganizerName string
	DeptName      string
	ActualMins    int
	HumanAttended int
	Summary       string
	Dims          []QCCardDim
	TopActions    []string
	DetailURL     string
	MinutesURL    string
	IsPreview     bool
}

// SendQCCard 向参会人发送生动美观的飞书交互质检卡片并返回 message_id（支持一键敏感撤回）
func (c *Client) SendQCCard(ctx context.Context, openID string, p QCCardPayload) (string, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return "", err
	}
	headerColor := "blue"
	headerEmoji := "✨"
	gradeEmoji := "💙"
	gradeComment := "节奏不错，再补齐细节就能拿高分！"
	tagColor := "blue"
	switch p.Grade {
	case "优秀":
		headerColor = "green"
		headerEmoji = "🏆"
		gradeEmoji = "💚"
		gradeComment = "高质量高效会议，值得点赞复用！"
		tagColor = "green"
	case "待改进":
		headerColor = "orange"
		headerEmoji = "📌"
		gradeEmoji = "🧡"
		gradeComment = "发现几处提效空间，会后花 2 分钟复盘更顺畅～"
		tagColor = "orange"
	}

	mType := p.MeetingType
	if mType == "" {
		mType = "专题会"
	}
	subParts := []string{mType}
	if p.HumanAttended > 0 {
		subParts = append(subParts, fmt.Sprintf("%d 位参会人", p.HumanAttended))
	}
	if p.ActualMins > 0 {
		subParts = append(subParts, fmt.Sprintf("实开 %d 分钟", p.ActualMins))
	}
	orgText := p.OrganizerName
	if orgText == "" {
		orgText = "会议发起人"
	}

	elements := []any{
		map[string]any{
			"tag": "div",
			"fields": []any{
				map[string]any{
					"is_short": true,
					"text": map[string]string{
						"tag":     "lark_md",
						"content": fmt.Sprintf("**📊 综合评级**\n%s **%s · %d / 30 分**", gradeEmoji, p.Grade, p.Total),
					},
				},
				map[string]any{
					"is_short": true,
					"text": map[string]string{
						"tag":     "lark_md",
						"content": fmt.Sprintf("**🏷️ 会议模板**\n%s（权重适配）", mType),
					},
				},
				map[string]any{
					"is_short": true,
					"text": map[string]string{
						"tag":     "lark_md",
						"content": fmt.Sprintf("**👤 发起人**\n%s", orgText),
					},
				},
				map[string]any{
					"is_short": true,
					"text": map[string]string{
						"tag":     "lark_md",
						"content": fmt.Sprintf("**⏱️ 参会与时长**\n%d 人 · %d 分钟", maxIntLocal(p.HumanAttended, 1), maxIntLocal(p.ActualMins, 1)),
					},
				},
			},
		},
		map[string]any{"tag": "hr"},
		map[string]any{
			"tag": "markdown",
			"content": fmt.Sprintf("**💬 AI 一句话点评**\n%s\n<font color='grey'>%s</font>", p.Summary, gradeComment),
		},
	}

	// 六维速览（每行 2 项，带彩色圆点，一眼扫清强弱项）
	if len(p.Dims) > 0 {
		var dimLines []string
		for i := 0; i < len(p.Dims); i += 2 {
			fmtDim := func(d QCCardDim) string {
				if d.IsDoubtful || d.Score == nil {
					return fmt.Sprintf("⚪ %s <font color='grey'>存疑 N/A</font>", d.Label)
				}
				dot := "🟢"
				if *d.Score <= 2 {
					dot = "🔴"
				} else if *d.Score == 3 {
					dot = "🟠"
				}
				return fmt.Sprintf("%s %s **%d/5**", dot, d.Label, *d.Score)
			}
			line := fmtDim(p.Dims[i])
			if i+1 < len(p.Dims) {
				line += "　｜　" + fmtDim(p.Dims[i+1])
			}
			dimLines = append(dimLines, line)
		}
		elements = append(elements,
			map[string]any{"tag": "hr"},
			map[string]any{
				"tag":     "markdown",
				"content": "**🎯 六维评分速览**\n" + strings.Join(dimLines, "\n"),
			},
		)
	}

	// 核心提效动作（最多展示前 2 条最值得落地的动作）
	if len(p.TopActions) > 0 {
		var actLines []string
		for idx, act := range p.TopActions {
			if idx >= 2 {
				break
			}
			actLines = append(actLines, fmt.Sprintf("%d. %s", idx+1, act))
		}
		elements = append(elements,
			map[string]any{"tag": "hr"},
			map[string]any{
				"tag":     "markdown",
				"content": "**💡 优先提效建议**\n" + strings.Join(actLines, "\n"),
			},
		)
	}

	footerText := "🛡️ 会议精灵 AI 质检助手 · 质检结果仅用于复盘提效，不作为个人绩效依据"
	if p.IsPreview {
		footerText = "👀 本条为新版卡片样式预览 · 正式质检结果仅用于复盘提效，不作为个人绩效依据"
	}

	// 使用飞书 AppLink 在飞书客户端内直接打开会议精灵（不再跳出外部浏览器），并附带真实飞书纪要原文直达按钮
	appPath := "/?tab=qc"
	if p.QCID > 0 {
		appPath = fmt.Sprintf("/?tab=qc&id=%d", p.QCID)
	}
	inAppURL := p.DetailURL
	if c.cfg.FeishuAppID != "" {
		inAppURL = fmt.Sprintf(
			"https://applink.feishu.cn/client/web_app/open?appId=%s&mode=window&path=%s",
			url.QueryEscape(c.cfg.FeishuAppID),
			url.QueryEscape(appPath),
		)
	}
	actions := []any{
		map[string]any{
			"tag":  "button",
			"text": map[string]string{"tag": "plain_text", "content": "🔎 查看完整评分与原文证据"},
			"type": "primary",
			"multi_url": map[string]string{
				"url":         p.DetailURL,
				"pc_url":      inAppURL,
				"ios_url":     inAppURL,
				"android_url": inAppURL,
			},
		},
	}
	if strings.HasPrefix(p.MinutesURL, "https://") {
		actions = append(actions, map[string]any{
			"tag":  "button",
			"text": map[string]string{"tag": "plain_text", "content": "📄 打开飞书纪要原文"},
			"type": "default",
			"url":  p.MinutesURL,
		})
	}

	elements = append(elements,
		map[string]any{"tag": "hr"},
		map[string]any{
			"tag":     "action",
			"actions": actions,
		},
		map[string]any{
			"tag": "note",
			"elements": []any{
				map[string]string{"tag": "plain_text", "content": footerText},
			},
		},
	)

	card := map[string]any{
		"config": map[string]any{"wide_screen_mode": true},
		"header": map[string]any{
			"template": headerColor,
			"title":    map[string]string{"tag": "plain_text", "content": fmt.Sprintf("%s 会议质检报告 · %s", headerEmoji, p.Title)},
			"subtitle": map[string]string{"tag": "plain_text", "content": strings.Join(subParts, " · ")},
			"text_tag_list": []any{
				map[string]any{
					"tag":   "text_tag",
					"text":  map[string]string{"tag": "plain_text", "content": fmt.Sprintf("%s %d/30", p.Grade, p.Total)},
					"color": tagColor,
				},
			},
		},
		"elements": elements,
	}
	cardBytes, _ := json.Marshal(card)
	out, _, err := c.apiCall(ctx, http.MethodPost, "/im/v1/messages?receive_id_type=open_id", map[string]any{
		"receive_id": openID,
		"msg_type":   "interactive",
		"content":    string(cardBytes),
	}, token)
	if err != nil {
		return "", err
	}
	data, _ := out["data"].(map[string]any)
	msgID, _ := data["message_id"].(string)
	return msgID, nil
}

func maxIntLocal(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// RecallQCCard 一键敏感撤回：将已发出的飞书卡片覆盖为「已按规则豁免」
func (c *Client) RecallQCCard(ctx context.Context, messageID string) error {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return err
	}
	card := map[string]any{
		"header": map[string]any{
			"template": "grey",
			"title":    map[string]string{"tag": "plain_text", "content": "会议质检结果（已豁免）"},
		},
		"elements": []any{
			map[string]any{
				"tag":     "markdown",
				"content": "该会议已按敏感规则紧急撤回并豁免，不参与质检与统计。",
			},
		},
	}
	cardBytes, _ := json.Marshal(card)
	_, _, err = c.apiCall(ctx, http.MethodPatch, "/im/v1/messages/"+url.PathEscape(messageID), map[string]any{
		"content": string(cardBytes),
	}, token)
	return err
}

// SearchContactsAndDepts 搜索全公司联系人（含真实飞书头像、昵称与完整部门路径）及匹配部门（含成员列表）
func (c *Client) SearchContactsAndDepts(ctx context.Context, keyword string) ([]Contact, []DeptSearchHit, error) {
	keyword = strings.TrimSpace(keyword)
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)

	c.orgMapMu.RLock()
	nameMap := c.orgUserName
	nickMap := c.orgUserNick
	avatarMap := c.orgUserAvatar
	pathMap := c.orgUserDeptPath
	deptMap := c.orgUserDept
	catalog := c.orgDeptCatalog
	c.orgMapMu.RUnlock()

	makeContact := func(id, fallbackName string) Contact {
		nm := nameMap[id]
		if nm == "" {
			nm = fallbackName
		}
		dp := pathMap[id]
		if dp == "" {
			dp = deptMap[id]
		}
		return Contact{
			ID:         id,
			Name:       nm,
			Nickname:   nickMap[id],
			Avatar:     avatarMap[id],
			Department: dp,
		}
	}

	if keyword == "" {
		out := make([]Contact, 0, len(c.cfg.BookingPeople))
		for id, name := range c.cfg.BookingPeople {
			out = append(out, makeContact(id, name))
		}
		return out, []DeptSearchHit{}, nil
	}

	seen := map[string]bool{}
	people := make([]Contact, 0, 24)
	addPerson := func(id, fallbackName string) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			return
		}
		ct := makeContact(id, fallbackName)
		if ct.Name == "" {
			return
		}
		seen[id] = true
		people = append(people, ct)
	}

	// 1) 调用飞书花名册搜索（支持拼音如 zhu、中文、英文名模糊匹配）并用本地全员索引补全头像/昵称/部门路径
	if token, err := c.TenantToken(ctx); err == nil {
		resp, _, apiErr := c.apiCall(ctx, http.MethodPost, "/directory/v1/employees/search?employee_id_type=open_id", map[string]any{
			"query":           keyword,
			"page_request":    map[string]int{"page_size": 20},
			"required_fields": []string{"base_info.employee_id", "base_info.name"},
		}, token)
		if apiErr == nil {
			data, _ := resp["data"].(map[string]any)
			emps, _ := data["employees"].([]any)
			for _, raw := range emps {
				m, _ := raw.(map[string]any)
				base, _ := m["base_info"].(map[string]any)
				id, _ := base["employee_id"].(string)
				nameObj, _ := base["name"].(map[string]any)
				nameInner, _ := nameObj["name"].(map[string]any)
				name, _ := nameInner["default_value"].(string)
				addPerson(id, name)
			}
		}
	}

	// 2) 本地内存全员索引补充匹配（支持按姓名、昵称/英文名、部门路径匹配）
	low := strings.ToLower(keyword)
	for id, nm := range nameMap {
		if len(people) >= 25 {
			break
		}
		if seen[id] {
			continue
		}
		if strings.Contains(strings.ToLower(nm), low) ||
			strings.Contains(strings.ToLower(nickMap[id]), low) ||
			strings.Contains(strings.ToLower(pathMap[id]), low) {
			addPerson(id, nm)
		}
	}

	// 3) 匹配全公司部门（支持按部门名/完整路径搜索并一键拉入部门直属成员）
	depts := make([]DeptSearchHit, 0, 8)
	for _, d := range catalog {
		if len(depts) >= 8 {
			break
		}
		if strings.Contains(strings.ToLower(d.Name), low) || strings.Contains(strings.ToLower(d.Path), low) {
			members := make([]Contact, 0, len(d.MemberIDs))
			for i, mid := range d.MemberIDs {
				if i >= 40 {
					break
				}
				ct := makeContact(mid, "")
				if ct.Name != "" {
					members = append(members, ct)
				}
			}
			if len(members) == 0 && d.MemberCount <= 0 {
				continue
			}
			depts = append(depts, DeptSearchHit{
				ID:          d.ID,
				Name:        d.Name,
				Path:        d.Path,
				MemberCount: d.MemberCount,
				Members:     members,
			})
		}
	}

	if len(people) == 0 {
		for id, name := range c.cfg.BookingPeople {
			if strings.Contains(strings.ToLower(name), low) {
				addPerson(id, name)
			}
		}
	}
	return people, depts, nil
}

func (c *Client) SearchContacts(ctx context.Context, keyword string) ([]Contact, error) {
	people, _, err := c.SearchContactsAndDepts(ctx, keyword)
	return people, err
}

// LookupOrgUserProfiles 从本地全员缓存快速返回头像、昵称与姓名->open_id 映射（用于会议室预约卡片展示预定者头像与发起单聊）
func (c *Client) LookupOrgUserProfiles(ctx context.Context) (avatarByID, nickByID, idByName map[string]string) {
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)
	c.orgMapMu.RLock()
	defer c.orgMapMu.RUnlock()
	avatarByID = make(map[string]string, len(c.orgUserAvatar))
	for k, v := range c.orgUserAvatar {
		avatarByID[k] = v
	}
	nickByID = make(map[string]string, len(c.orgUserNick))
	for k, v := range c.orgUserNick {
		nickByID[k] = v
	}
	idByName = make(map[string]string, len(c.orgUserName))
	for uid, nm := range c.orgUserName {
		k := strings.TrimSpace(nm)
		if k != "" {
			if _, exists := idByName[k]; !exists {
				idByName[k] = uid
			}
		}
	}
	return avatarByID, nickByID, idByName
}

// GetUsersFreeBusy 批量查询指定参会人在给定日期与时间段的忙碌时段（MGET + 飞书 /freebusy/batch 每批 10 人 1 次请求 + 3 分钟缓存）
func (c *Client) GetUsersFreeBusy(ctx context.Context, openIDs []string, dateStr string, startUnix, endUnix int64) map[string]UserBusyStatus {
	res := make(map[string]UserBusyStatus, len(openIDs))
	if len(openIDs) == 0 || !c.cfg.FeishuReady() {
		return res
	}
	d, err := time.ParseInLocation("2006-01-02", dateStr, shanghaiLoc)
	if err != nil {
		if startUnix > 0 {
			d = time.Unix(startUnix, 0).In(shanghaiLoc)
		} else {
			d = time.Now().In(shanghaiLoc)
		}
		dateStr = d.Format("2006-01-02")
	}
	dayStart := time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, shanghaiLoc)
	tMin := dayStart.Format(time.RFC3339)
	tMax := dayStart.Add(24 * time.Hour).Format(time.RFC3339)

	seen := map[string]bool{}
	uniqueIDs := make([]string, 0, len(openIDs))
	for _, id := range openIDs {
		id = strings.TrimSpace(id)
		if strings.HasPrefix(id, "ou_") && !seen[id] {
			seen[id] = true
			uniqueIDs = append(uniqueIDs, id)
			if len(uniqueIDs) >= 50 {
				break
			}
		}
	}
	if len(uniqueIDs) == 0 {
		return res
	}

	type busyPair struct {
		Start int64 `json:"s"`
		End   int64 `json:"e"`
	}

	userPairs := make(map[string][]busyPair, len(uniqueIDs))
	missIDs := make([]string, 0, len(uniqueIDs))

	// 1) 一次性 Redis MGET 读取已缓存的当日忙闲
	if c.rdb != nil {
		keys := make([]string, len(uniqueIDs))
		for i, uid := range uniqueIDs {
			keys[i] = fmt.Sprintf("meeting_elf:cache:user_fb:%s:%s", uid, dateStr)
		}
		if vals, mErr := c.rdb.MGet(ctx, keys...).Result(); mErr == nil && len(vals) == len(uniqueIDs) {
			for i, v := range vals {
				var rawBytes []byte
				switch tv := v.(type) {
				case string:
					rawBytes = []byte(tv)
				case []byte:
					rawBytes = tv
				}
				if len(rawBytes) > 0 {
					var pairs []busyPair
					if json.Unmarshal(rawBytes, &pairs) == nil {
						userPairs[uniqueIDs[i]] = pairs
						continue
					}
				}
				missIDs = append(missIDs, uniqueIDs[i])
			}
		} else {
			missIDs = append(missIDs, uniqueIDs...)
		}
	} else {
		missIDs = append(missIDs, uniqueIDs...)
	}

	// 2) 未命中部分按每批 10 人并发调用飞书 /calendar/v4/freebusy/batch（1 次请求查 10 人）
	if len(missIDs) > 0 {
		if token, tokErr := c.TenantToken(ctx); tokErr == nil {
			var mu sync.Mutex
			var wg sync.WaitGroup
			for i := 0; i < len(missIDs); i += 10 {
				end := i + 10
				if end > len(missIDs) {
					end = len(missIDs)
				}
				batch := missIDs[i:end]
				wg.Add(1)
				go func(ids []string) {
					defer wg.Done()
					out, _, apiErr := c.apiCall(ctx, http.MethodPost, "/calendar/v4/freebusy/batch?user_id_type=open_id", map[string]any{
						"time_min": tMin,
						"time_max": tMax,
						"user_ids": ids,
					}, token)
					if apiErr != nil {
						return
					}
					data, _ := out["data"].(map[string]any)
					lists, _ := data["freebusy_lists"].([]any)
					batchResult := make(map[string][]busyPair, len(ids))
					for _, uid := range ids {
						batchResult[uid] = []busyPair{}
					}
					for _, raw := range lists {
						entry, _ := raw.(map[string]any)
						uid, _ := entry["user_id"].(string)
						if uid == "" {
							continue
						}
						items, _ := entry["freebusy_items"].([]any)
						pairs := make([]busyPair, 0, len(items))
						for _, it := range items {
							m, _ := it.(map[string]any)
							stStr, _ := m["start_time"].(string)
							etStr, _ := m["end_time"].(string)
							st, e1 := time.Parse(time.RFC3339, stStr)
							et, e2 := time.Parse(time.RFC3339, etStr)
							if e1 == nil && e2 == nil && et.After(st) {
								pairs = append(pairs, busyPair{Start: st.Unix(), End: et.Unix()})
							}
						}
						batchResult[uid] = pairs
					}
					mu.Lock()
					for uid, pairs := range batchResult {
						userPairs[uid] = pairs
					}
					mu.Unlock()

					if c.rdb != nil {
						pipe := c.rdb.Pipeline()
						for uid, pairs := range batchResult {
							if b, mErr := json.Marshal(pairs); mErr == nil {
								cacheKey := fmt.Sprintf("meeting_elf:cache:user_fb:%s:%s", uid, dateStr)
								pipe.Set(ctx, cacheKey, b, 3*time.Minute)
							}
						}
						_, _ = pipe.Exec(ctx)
					}
				}(batch)
			}
			wg.Wait()
		}
	}

	// 3) 组装返回（含全天 slots，供前端改时间时 0ms 本地秒算冲突）
	for _, uid := range uniqueIDs {
		pairs := userPairs[uid]
		slots := make([][2]int64, 0, len(pairs))
		var stOut UserBusyStatus
		for _, p := range pairs {
			slots = append(slots, [2]int64{p.Start, p.End})
			if !stOut.Busy && startUnix > 0 && endUnix > startUnix && startUnix < p.End && endUnix > p.Start {
				stOut.Busy = true
				stOut.ConflictRange = fmt.Sprintf(
					"%s–%s",
					time.Unix(p.Start, 0).In(shanghaiLoc).Format("15:04"),
					time.Unix(p.End, 0).In(shanghaiLoc).Format("15:04"),
				)
			}
		}
		stOut.Slots = slots
		res[uid] = stOut
	}
	return res
}

// DeleteEvent 取消飞书日程
func (c *Client) DeleteEvent(ctx context.Context, eventID string) error {
	if eventID == "" || !c.cfg.FeishuReady() {
		return nil
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return err
	}
	path := "/calendar/v4/calendars/" + url.PathEscape(c.cfg.FeishuCalendar) + "/events/" + url.PathEscape(eventID) + "?need_notification=true"
	_, _, err = c.apiCall(ctx, http.MethodDelete, path, nil, token)
	return err
}

// PatchEventEndTime 提前结束并释放会议室（更新飞书日程结束时间）
func (c *Client) PatchEventEndTime(ctx context.Context, eventID string, newEndUnix int64) error {
	if eventID == "" || !c.cfg.FeishuReady() {
		return nil
	}
	token, err := c.TenantToken(ctx)
	if err != nil {
		return err
	}
	path := "/calendar/v4/calendars/" + url.PathEscape(c.cfg.FeishuCalendar) + "/events/" + url.PathEscape(eventID) + "?user_id_type=open_id"
	_, _, err = c.apiCall(ctx, http.MethodPatch, path, map[string]any{
		"end_time": map[string]string{
			"timestamp": strconv.FormatInt(newEndUnix, 10),
			"timezone":  "Asia/Shanghai",
		},
	}, token)
	return err
}

type CalendarEventItem struct {
	EventID    string `json:"eventId"`
	Title      string `json:"title"`
	StartUnix  int64  `json:"start"`
	EndUnix    int64  `json:"end"`
	MeetingNo  string `json:"meetingNo"`
	MeetingURL string `json:"meetingUrl"`
	AppLink    string `json:"appLink"`
	Status     string `json:"status"`
}

// ListRecentCalendarEvents 拉取会议精灵日历近 30 天真实日程（SWR：软 45s / 硬 30m + Worker 后台定时预热）
func (c *Client) ListRecentCalendarEvents(ctx context.Context) ([]CalendarEventItem, error) {
	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, redisCalEventsV2).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[[]CalendarEventItem]
			if json.Unmarshal(raw, &env) == nil && env.Data != nil {
				if time.Since(time.Unix(env.FetchedAt, 0)) > calEventsSoftTTL {
					go func() {
						bgCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
						defer cancel()
						if c.tryAcquireRefreshLock(bgCtx, "meeting_elf:lock:refresh_cal_events", 20*time.Second) {
							_, _ = c.RefreshRecentCalendarEvents(bgCtx)
						}
					}()
				}
				return env.Data, nil
			}
		}
	}
	return c.RefreshRecentCalendarEvents(ctx)
}

// RefreshRecentCalendarEventsAsync 后台异步刷新近 30 天日历缓存（避免删除 key 引发 3 秒冷查询）
func (c *Client) RefreshRecentCalendarEventsAsync() {
	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_, _ = c.RefreshRecentCalendarEvents(bgCtx)
	}()
}

// RefreshRecentCalendarEvents 强制从飞书拉取近 30 天日历事件并写入 Redis SWR 缓存
func (c *Client) RefreshRecentCalendarEvents(ctx context.Context) ([]CalendarEventItem, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}
	anchor := strconv.FormatInt(time.Now().Add(-30*24*time.Hour).Unix(), 10)
	path := "/calendar/v4/calendars/" + url.PathEscape(c.cfg.FeishuCalendar) + "/events"
	rows, err := c.pagedItems(ctx, path, "items", token, url.Values{"anchor_time": {anchor}})
	if err != nil {
		return nil, err
	}
	out := make([]CalendarEventItem, 0, len(rows))
	for _, ev := range rows {
		evID, _ := ev["event_id"].(string)
		if evID == "" {
			continue
		}
		stObj, _ := ev["start_time"].(map[string]any)
		etObj, _ := ev["end_time"].(map[string]any)
		st, _ := strconv.ParseInt(fmt.Sprintf("%v", stObj["timestamp"]), 10, 64)
		et, _ := strconv.ParseInt(fmt.Sprintf("%v", etObj["timestamp"]), 10, 64)
		if st == 0 || et == 0 {
			continue
		}
		title, _ := ev["summary"].(string)
		if title == "" {
			title = "未命名会议"
		}
		vc, _ := ev["vchat"].(map[string]any)
		mURL, _ := vc["meeting_url"].(string)
		mNo := ""
		if m := meetingNoRegex.FindStringSubmatch(mURL); len(m) > 1 {
			mNo = m[1]
		}
		appLink, _ := ev["app_link"].(string)
		status, _ := ev["status"].(string)
		out = append(out, CalendarEventItem{
			EventID:    evID,
			Title:      title,
			StartUnix:  st,
			EndUnix:    et,
			MeetingNo:  mNo,
			MeetingURL: mURL,
			AppLink:    appLink,
			Status:     status,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartUnix > out[j].StartUnix })
	if c.rdb != nil {
		env := swrEnvelope[[]CalendarEventItem]{
			FetchedAt: time.Now().Unix(),
			Data:      out,
		}
		if b, mErr := json.Marshal(env); mErr == nil {
			_ = c.rdb.Set(ctx, redisCalEventsV2, b, calEventsHardTTL).Err()
		}
	}
	return out, nil
}

type orgTreeCache struct {
	Departments []OrgDepartment `json:"departments"`
	People      []Contact       `json:"people"`
}

// OrgChildren 拉取飞书真实组织架构：子部门 + 当前部门在职人员（带 SWR 软 10m / 硬 60m Redis 缓存）
func (c *Client) OrgChildren(ctx context.Context, deptID string) ([]OrgDepartment, []Contact, error) {
	if deptID == "" {
		deptID = "0"
	}
	cacheKey := redisOrgTreePfxV1 + deptID
	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, cacheKey).Bytes(); err == nil && len(raw) > 0 {
			var env swrEnvelope[orgTreeCache]
			if json.Unmarshal(raw, &env) == nil {
				if time.Since(time.Unix(env.FetchedAt, 0)) > orgTreeSoftTTL {
					dID := deptID
					go func() {
						bgCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
						defer cancel()
						if c.tryAcquireRefreshLock(bgCtx, "meeting_elf:lock:refresh_org:"+dID, 20*time.Second) {
							_, _, _ = c.refreshOrgChildren(bgCtx, dID)
						}
					}()
				}
				return env.Data.Departments, env.Data.People, nil
			}
		}
	}
	return c.refreshOrgChildren(ctx, deptID)
}

func (c *Client) refreshOrgChildren(ctx context.Context, deptID string) ([]OrgDepartment, []Contact, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, nil, err
	}
	depts := []OrgDepartment{}
	if dRows, dErr := c.pagedItems(ctx, "/contact/v3/departments/"+url.PathEscape(deptID)+"/children", "items", token, url.Values{
		"department_id_type": {"open_department_id"},
		"user_id_type":       {"open_id"},
	}); dErr == nil {
		for _, row := range dRows {
			id, _ := row["open_department_id"].(string)
			name, _ := row["name"].(string)
			cnt, _ := row["member_count"].(float64)
			if id != "" && name != "" {
				depts = append(depts, OrgDepartment{ID: id, Name: name, MemberCount: int(cnt)})
			}
		}
	}

	people := []Contact{}
	if deptID != "0" {
		if uRows, uErr := c.pagedItems(ctx, "/contact/v3/users/find_by_department", "items", token, url.Values{
			"department_id_type": {"open_department_id"},
			"user_id_type":       {"open_id"},
			"department_id":      {deptID},
		}); uErr == nil {
			for _, row := range uRows {
				id, _ := row["open_id"].(string)
				name, _ := row["name"].(string)
				isAgent, _ := row["is_agent"].(bool)
				st, _ := row["status"].(map[string]any)
				if id == "" || name == "" || isAgent {
					continue
				}
				if b, _ := st["is_resigned"].(bool); b {
					continue
				}
				if b, _ := st["is_frozen"].(bool); b {
					continue
				}
				nick, _ := row["nickname"].(string)
				if nick == "" {
					nick, _ = row["en_name"].(string)
				}
				avatar := ""
				if avObj, ok := row["avatar"].(map[string]any); ok {
					avatar, _ = avObj["avatar_72"].(string)
					if avatar == "" {
						avatar, _ = avObj["avatar_origin"].(string)
					}
				}
				people = append(people, Contact{ID: id, Name: name, Nickname: nick, Avatar: avatar})
			}
		}
	}
	if c.rdb != nil {
		env := swrEnvelope[orgTreeCache]{
			FetchedAt: time.Now().Unix(),
			Data:      orgTreeCache{Departments: depts, People: people},
		}
		if b, mErr := json.Marshal(env); mErr == nil {
			_ = c.rdb.Set(ctx, redisOrgTreePfxV1+deptID, b, orgTreeHardTTL).Err()
		}
	}
	return depts, people, nil
}

// CreateMeetingChat 创建会议群并拉入参会人
func (c *Client) CreateMeetingChat(ctx context.Context, title, ownerOpenID string, userIDs []string, token string) (string, error) {
	out, _, err := c.apiCall(ctx, http.MethodPost, "/im/v1/chats?user_id_type=open_id", map[string]any{
		"name":         title,
		"description":  "由会议精灵自动创建的会议沟通群",
		"owner_id":     ownerOpenID,
		"user_id_list": userIDs,
		"chat_mode":    "group",
		"chat_type":    "private",
	}, token)
	if err != nil {
		return "", err
	}
	data, _ := out["data"].(map[string]any)
	cid, _ := data["chat_id"].(string)
	return cid, nil
}

// UploadCalendarAttachment 上传日程附件到飞书云空间获取 file_token（需 drive:file:upload 权限）
func (c *Client) UploadCalendarAttachment(ctx context.Context, fileName string, fileBytes []byte) (string, error) {
	token, err := c.TenantToken(ctx)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("file_name", fileName)
	_ = mw.WriteField("parent_type", "calendar_event_attachment")
	_ = mw.WriteField("size", strconv.Itoa(len(fileBytes)))
	part, err := mw.CreateFormFile("file", fileName)
	if err != nil {
		return "", err
	}
	if _, err := part.Write(fileBytes); err != nil {
		return "", err
	}
	_ = mw.Close()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://open.feishu.cn/open-apis/drive/v1/medias/upload_all", &buf)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", fmt.Errorf("feishu upload invalid json (http %d)", resp.StatusCode)
	}
	if code, ok := out["code"].(float64); !ok || int(code) != 0 {
		msg, _ := out["msg"].(string)
		return "", fmt.Errorf("飞书附件上传失败(code=%v): %s", out["code"], msg)
	}
	data, _ := out["data"].(map[string]any)
	ft, _ := data["file_token"].(string)
	if ft == "" {
		return "", errors.New("飞书未返回 file_token")
	}
	return ft, nil
}

// VCParticipantDetail 飞书视频会议线上参会人脱敏明细
type VCParticipantDetail struct {
	OpenID       string `json:"openId,omitempty"`
	Name         string `json:"name"`
	Department   string `json:"department,omitempty"`
	IsHost       bool   `json:"isHost"`
	IsCohost     bool   `json:"isCohost"`
	IsExternal   bool   `json:"isExternal"`
	Device       string `json:"device,omitempty"`
	Location     string `json:"location,omitempty"`
	JoinTime     string `json:"joinTime,omitempty"`
	LeaveTime    string `json:"leaveTime,omitempty"`
	DurationSec  int64  `json:"durationSec"`
	DurationText string `json:"durationText,omitempty"`
	LeaveReason  string `json:"leaveReason,omitempty"`
	Audio        bool   `json:"audio"`
	Video        bool   `json:"video"`
	Sharing      bool   `json:"sharing"`
}

// VCSessionDetail 单场飞书视频会议实时/历史运行详情
type VCSessionDetail struct {
	VCMeetingID                 string                `json:"vcMeetingId"`
	Topic                       string                `json:"topic"`
	MeetingNo                   string                `json:"meetingNo"`
	Status                      int                   `json:"status"`      // 1=呼叫中, 2=进行中, 3=已结束
	StatusLabel                 string                `json:"statusLabel"` // 呼叫中 / 进行中 / 已结束
	StartTime                   int64                 `json:"startTime"`
	EndTime                     int64                 `json:"endTime"`
	StartTimeText               string                `json:"startTimeText,omitempty"`
	EndTimeText                 string                `json:"endTimeText,omitempty"`
	DurationSec                 int64                 `json:"durationSec"`
	ParticipantCount            int                   `json:"participantCount"`
	ParticipantCountAccumulated int                   `json:"participantCountAccumulated"`
	NoteID                      string                `json:"noteId,omitempty"`
	HasNote                     bool                  `json:"hasNote"`
	IsExternal                  bool                  `json:"isExternal"`
	AppLink                     string                `json:"appLink,omitempty"`
	RecordingURL                string                `json:"recordingUrl,omitempty"`
	RecordingDurationMs         int64                 `json:"recordingDurationMs,omitempty"`
	UseAudio                    bool                  `json:"useAudio"`
	UseVideo                    bool                  `json:"useVideo"`
	UseRecording                bool                  `json:"useRecording"`
	UseShareScreen              bool                  `json:"useShareScreen"`
	UseFollowScreen             bool                  `json:"useFollowScreen"`
	UsePSTN                     bool                  `json:"usePstn"`
	Participants                []VCParticipantDetail `json:"participants"`
}

func formatDurationCN(sec int64) string {
	if sec <= 0 {
		return "0秒"
	}
	h := sec / 3600
	m := (sec % 3600) / 60
	s := sec % 60
	if h > 0 {
		return fmt.Sprintf("%d小时%d分", h, m)
	}
	if m > 0 {
		return fmt.Sprintf("%d分%d秒", m, s)
	}
	return fmt.Sprintf("%d秒", s)
}

func parseInt64Any(v any) int64 {
	switch t := v.(type) {
	case float64:
		return int64(t)
	case int64:
		return t
	case int:
		return int64(t)
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(t), 10, 64)
		return n
	default:
		return 0
	}
}

func formatClockUnix(ts int64) string {
	if ts <= 0 {
		return ""
	}
	return time.Unix(ts, 0).In(shanghaiLoc).Format("15:04:05")
}

func trimFeishuTimeLabel(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	// 形如 "2026.12.02 18:48:55 (GMT+08:00)" -> "18:48:55"
	if idx := strings.Index(s, " "); idx > 0 {
		rest := strings.TrimSpace(s[idx+1:])
		if sp := strings.Index(rest, " "); sp > 0 {
			return rest[:sp]
		}
		return rest
	}
	return s
}

// GetVCMeetingLiveDetail 按 9 位会议号与日期窗口查询飞书视频会议实时/历史详情（带 Redis 短缓存）
func (c *Client) GetVCMeetingLiveDetail(ctx context.Context, meetingNo string, startUnix, endUnix int64) ([]VCSessionDetail, error) {
	meetingNo = strings.TrimSpace(meetingNo)
	if meetingNo == "" || !c.cfg.FeishuReady() {
		return []VCSessionDetail{}, nil
	}
	cacheKey := fmt.Sprintf("meeting_elf:cache:vc_detail_v1:%s:%d:%d", meetingNo, startUnix, endUnix)
	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, cacheKey).Bytes(); err == nil && len(raw) > 0 {
			var cached []VCSessionDetail
			if json.Unmarshal(raw, &cached) == nil {
				return cached, nil
			}
		}
	}

	token, err := c.TenantToken(ctx)
	if err != nil {
		return nil, err
	}

	q := url.Values{
		"meeting_no": {meetingNo},
		"start_time": {strconv.FormatInt(startUnix, 10)},
		"end_time":   {strconv.FormatInt(endUnix, 10)},
		"page_size":  {"10"},
	}
	listResp, _, err := c.apiCall(ctx, http.MethodGet, "/vc/v1/meetings/list_by_no?"+q.Encode(), nil, token)
	if err != nil {
		return nil, err
	}
	listData, _ := listResp["data"].(map[string]any)
	briefs, _ := listData["meeting_briefs"].([]any)
	if len(briefs) == 0 {
		if c.rdb != nil {
			_ = c.rdb.Set(ctx, cacheKey, "[]", 30*time.Second).Err()
		}
		return []VCSessionDetail{}, nil
	}

	deptByOID, nameByOID, _ := c.GetOrgUserDeptMapCached(ctx)

	maxSessions := len(briefs)
	if maxSessions > 5 {
		maxSessions = 5
	}
	sessions := make([]VCSessionDetail, 0, maxSessions)
	var mu sync.Mutex
	var wg sync.WaitGroup

	for i := 0; i < maxSessions; i++ {
		bm, _ := briefs[i].(map[string]any)
		vcID, _ := bm["id"].(string)
		vcID = strings.TrimSpace(vcID)
		if vcID == "" {
			continue
		}
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			detailPath := "/vc/v1/meetings/" + url.PathEscape(id) + "?with_participants=true&with_meeting_ability=true&user_id_type=open_id"
			detResp, _, dErr := c.apiCall(ctx, http.MethodGet, detailPath, nil, token)
			if dErr != nil {
				return
			}
			dData, _ := detResp["data"].(map[string]any)
			mObj, _ := dData["meeting"].(map[string]any)
			if mObj == nil {
				return
			}

			statusInt := int(parseInt64Any(mObj["status"]))
			statusLabel := "未知"
			switch statusInt {
			case 1:
				statusLabel = "呼叫中"
			case 2:
				statusLabel = "进行中"
			case 3:
				statusLabel = "已结束"
			}
			st := parseInt64Any(mObj["start_time"])
			et := parseInt64Any(mObj["end_time"])
			durSec := int64(0)
			if st > 0 {
				if et > st {
					durSec = et - st
				} else if statusInt == 2 {
					nowSec := time.Now().Unix()
					if nowSec > st {
						durSec = nowSec - st
					}
				}
			}

			topic, _ := mObj["topic"].(string)
			mno, _ := mObj["meeting_no"].(string)
			noteID, _ := mObj["note_id"].(string)
			appLink, _ := mObj["app_link"].(string)
			isExt, _ := mObj["is_external_to_operator"].(bool)
			pCount := int(parseInt64Any(mObj["participant_count"]))
			pAccum := int(parseInt64Any(mObj["participant_count_accumulated"]))

			ability, _ := mObj["ability"].(map[string]any)
			useAudio, _ := ability["use_audio"].(bool)
			useVideo, _ := ability["use_video"].(bool)
			useRec, _ := ability["use_recording"].(bool)
			useShare, _ := ability["use_share_screen"].(bool)
			useFollow, _ := ability["use_follow_screen"].(bool)
			usePSTN, _ := ability["use_pstn"].(bool)

			// 1) 从 meetings/{id}.participants 解析基础参会人 + 主持人标记
			rawParts, _ := mObj["participants"].([]any)
			baseParts := make([]VCParticipantDetail, 0, len(rawParts))
			hostByName := map[string]bool{}
			cohostByName := map[string]bool{}
			for _, rp := range rawParts {
				pm, _ := rp.(map[string]any)
				oid, _ := pm["id"].(string)
				isHost, _ := pm["is_host"].(bool)
				isCohost, _ := pm["is_cohost"].(bool)
				pExt, _ := pm["is_external"].(bool)
				fj := parseInt64Any(pm["first_join_time"])
				fl := parseInt64Any(pm["final_leave_time"])
				inDur := parseInt64Any(pm["in_meeting_duration"])
				name := nameByOID[oid]
				dept := deptByOID[oid]
				if name == "" {
					if pExt {
						name = "外部参会人"
					} else if oid != "" {
						name = oid
					} else {
						name = "参会人"
					}
				}
				if isHost {
					hostByName[name] = true
				}
				if isCohost {
					cohostByName[name] = true
				}
				baseParts = append(baseParts, VCParticipantDetail{
					OpenID:       oid,
					Name:         name,
					Department:   dept,
					IsHost:       isHost,
					IsCohost:     isCohost,
					IsExternal:   pExt,
					JoinTime:     formatClockUnix(fj),
					LeaveTime:    formatClockUnix(fl),
					DurationSec:  inDur,
					DurationText: formatDurationCN(inDur),
				})
			}

			// 2) 并发补充：录制链接 + participant_list（含设备、城市、离会原因、音视频/共享标记）
			var subWg sync.WaitGroup
			var recURL string
			var recDurMs int64
			var richParts []VCParticipantDetail

			if useRec {
				subWg.Add(1)
				go func() {
					defer subWg.Done()
					recResp, _, rErr := c.apiCall(ctx, http.MethodGet, "/vc/v1/meetings/"+url.PathEscape(id)+"/recording", nil, token)
					if rErr != nil {
						return
					}
					rData, _ := recResp["data"].(map[string]any)
					recObj, _ := rData["recording"].(map[string]any)
					if recObj != nil {
						recURL, _ = recObj["url"].(string)
						recDurMs = parseInt64Any(recObj["duration"])
					}
				}()
			}

			if st > 0 && (statusInt == 2 || statusInt == 3) {
				subWg.Add(1)
				go func() {
					defer subWg.Done()
					ms := "2" // 已结束
					qEnd := et
					if statusInt == 2 {
						ms = "1" // 进行中
						qEnd = time.Now().Unix()
					}
					if qEnd <= st {
						qEnd = st + 60
					}
					pq := url.Values{
						"meeting_start_time": {strconv.FormatInt(st, 10)},
						"meeting_end_time":   {strconv.FormatInt(qEnd, 10)},
						"meeting_status":     {ms},
						"meeting_no":         {mno},
						"user_id_type":       {"open_id"},
						"page_size":          {"50"},
					}
					pResp, _, pErr := c.apiCall(ctx, http.MethodGet, "/vc/v1/participant_list?"+pq.Encode(), nil, token)
					if pErr != nil {
						return
					}
					pData, _ := pResp["data"].(map[string]any)
					items, _ := pData["participants"].([]any)
					for _, item := range items {
						im, _ := item.(map[string]any)
						pName, _ := im["participant_name"].(string)
						pDept, _ := im["department"].(string)
						device, _ := im["device"].(string)
						loc, _ := im["location"].(string)
						jTime, _ := im["join_time"].(string)
						lTime, _ := im["leave_time"].(string)
						inStr, _ := im["time_in_meeting"].(string)
						lReason, _ := im["leave_reason"].(string)
						pExt, _ := im["is_external"].(bool)
						pAudio, _ := im["audio"].(bool)
						pVideo, _ := im["video"].(bool)
						pShare, _ := im["sharing"].(bool)

						// 尝试匹配主持人/联席主持人（participant_name 可能是 "吴伟(Ben)"）
						isH, isCH := false, false
						for bn := range hostByName {
							if bn != "" && (pName == bn || strings.HasPrefix(pName, bn+"(") || strings.HasPrefix(pName, bn+"（")) {
								isH = true
								break
							}
						}
						for bn := range cohostByName {
							if bn != "" && (pName == bn || strings.HasPrefix(pName, bn+"(") || strings.HasPrefix(pName, bn+"（")) {
								isCH = true
								break
							}
						}
						richParts = append(richParts, VCParticipantDetail{
							Name:         strings.TrimSpace(pName),
							Department:   strings.TrimSpace(pDept),
							IsHost:       isH,
							IsCohost:     isCH,
							IsExternal:   pExt,
							Device:       strings.TrimSpace(device),
							Location:     strings.TrimSpace(loc),
							JoinTime:     trimFeishuTimeLabel(jTime),
							LeaveTime:    trimFeishuTimeLabel(lTime),
							DurationText: strings.TrimSpace(inStr),
							LeaveReason:  strings.TrimSpace(lReason),
							Audio:        pAudio,
							Video:        pVideo,
							Sharing:      pShare,
						})
					}
				}()
			}
			subWg.Wait()

			finalParts := baseParts
			if len(richParts) > 0 {
				finalParts = richParts
			}
			if pCount == 0 && len(finalParts) > 0 {
				pCount = len(finalParts)
			}

			sess := VCSessionDetail{
				VCMeetingID:                 id,
				Topic:                       strings.TrimSpace(topic),
				MeetingNo:                   strings.TrimSpace(mno),
				Status:                      statusInt,
				StatusLabel:                 statusLabel,
				StartTime:                   st,
				EndTime:                     et,
				StartTimeText:               formatClockUnix(st),
				EndTimeText:                 formatClockUnix(et),
				DurationSec:                 durSec,
				ParticipantCount:            pCount,
				ParticipantCountAccumulated: pAccum,
				NoteID:                      strings.TrimSpace(noteID),
				HasNote:                     strings.TrimSpace(noteID) != "",
				IsExternal:                  isExt,
				AppLink:                     strings.TrimSpace(appLink),
				RecordingURL:                strings.TrimSpace(recURL),
				RecordingDurationMs:         recDurMs,
				UseAudio:                    useAudio,
				UseVideo:                    useVideo,
				UseRecording:                useRec,
				UseShareScreen:              useShare,
				UseFollowScreen:             useFollow,
				UsePSTN:                     usePSTN,
				Participants:                finalParts,
			}
			mu.Lock()
			sessions = append(sessions, sess)
			mu.Unlock()
		}(vcID)
	}
	wg.Wait()

	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].StartTime > sessions[j].StartTime
	})

	if c.rdb != nil {
		ttl := 3 * time.Minute
		for _, s := range sessions {
			if s.Status == 1 || s.Status == 2 {
				ttl = 15 * time.Second
				break
			}
		}
		if b, mErr := json.Marshal(sessions); mErr == nil {
			_ = c.rdb.Set(ctx, cacheKey, b, ttl).Err()
		}
	}
	return sessions, nil
}

// GetJSAPITicket 获取并缓存飞书网页应用 jsapi_ticket（有效期 2 小时，提前 5 分钟过期刷新）
func (c *Client) GetJSAPITicket(ctx context.Context) (string, error) {
	if !c.cfg.FeishuReady() {
		return "", errors.New("飞书应用凭据未配置")
	}
	const redisTicketKey = "meeting_elf:cache:feishu_jsapi_ticket"

	c.jsapiMu.Lock()
	if c.jsapiTicket != "" && time.Now().Before(c.jsapiExp) {
		t := c.jsapiTicket
		c.jsapiMu.Unlock()
		return t, nil
	}
	c.jsapiMu.Unlock()

	if c.rdb != nil {
		if raw, err := c.rdb.Get(ctx, redisTicketKey).Result(); err == nil && strings.TrimSpace(raw) != "" {
			c.jsapiMu.Lock()
			c.jsapiTicket = strings.TrimSpace(raw)
			c.jsapiExp = time.Now().Add(5 * time.Minute)
			c.jsapiMu.Unlock()
			return strings.TrimSpace(raw), nil
		}
	}

	token, err := c.TenantToken(ctx)
	if err != nil {
		return "", err
	}
	out, _, err := c.apiCall(ctx, http.MethodPost, "/jssdk/ticket/get", map[string]any{}, token)
	if err != nil {
		return "", err
	}
	data, _ := out["data"].(map[string]any)
	ticket, _ := data["ticket"].(string)
	ticket = strings.TrimSpace(ticket)
	if ticket == "" {
		return "", errors.New("飞书未返回有效的 jsapi_ticket")
	}
	expireIn := 7200
	if expF, ok := data["expire_in"].(float64); ok && expF > 600 {
		expireIn = int(expF)
	}
	ttl := time.Duration(expireIn-300) * time.Second
	if ttl < 5*time.Minute {
		ttl = 5 * time.Minute
	}
	if c.rdb != nil {
		_ = c.rdb.Set(ctx, redisTicketKey, ticket, ttl).Err()
	}
	c.jsapiMu.Lock()
	c.jsapiTicket = ticket
	c.jsapiExp = time.Now().Add(ttl)
	c.jsapiMu.Unlock()
	return ticket, nil
}

// SignJSAPI 按飞书官方规范生成 h5sdk.config 鉴权参数（13 位毫秒级时间戳 + 小写 SHA1 签名）
func (c *Client) SignJSAPI(ctx context.Context, rawURL string) (*JSAPIConfig, error) {
	cleanURL := strings.TrimSpace(rawURL)
	if idx := strings.Index(cleanURL, "#"); idx >= 0 {
		cleanURL = cleanURL[:idx]
	}
	if cleanURL == "" {
		return nil, errors.New("页面 URL 不能为空")
	}
	ticket, err := c.GetJSAPITicket(ctx)
	if err != nil {
		return nil, err
	}
	nonceStr := strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	tsMs := time.Now().UnixMilli()
	verifyStr := fmt.Sprintf("jsapi_ticket=%s&noncestr=%s&timestamp=%d&url=%s", ticket, nonceStr, tsMs, cleanURL)
	sum := sha1.Sum([]byte(verifyStr))
	sig := strings.ToLower(hex.EncodeToString(sum[:]))
	return &JSAPIConfig{
		AppID:     c.cfg.FeishuAppID,
		Timestamp: tsMs,
		NonceStr:  nonceStr,
		Signature: sig,
	}, nil
}

// ResolveDepartmentMembers 将飞书部门 open_department_id 批量展开为在职成员（含头像与部门路径）
func (c *Client) ResolveDepartmentMembers(ctx context.Context, deptIDs []string) []Contact {
	if len(deptIDs) == 0 {
		return []Contact{}
	}
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)

	c.orgMapMu.RLock()
	catalog := c.orgDeptCatalog
	nameMap := c.orgUserName
	nickMap := c.orgUserNick
	avatarMap := c.orgUserAvatar
	pathMap := c.orgUserDeptPath
	c.orgMapMu.RUnlock()

	catalogByID := make(map[string]orgDeptEntry, len(catalog))
	for _, d := range catalog {
		catalogByID[d.ID] = d
	}

	seen := map[string]bool{}
	out := make([]Contact, 0, 32)
	addMember := func(uid, fallbackName, fallbackNick, fallbackAvatar, fallbackDept string) {
		if uid == "" || seen[uid] || len(out) >= 120 {
			return
		}
		nm := nameMap[uid]
		if nm == "" {
			nm = fallbackName
		}
		if nm == "" {
			return
		}
		nick := nickMap[uid]
		if nick == "" {
			nick = fallbackNick
		}
		av := avatarMap[uid]
		if av == "" {
			av = fallbackAvatar
		}
		dp := pathMap[uid]
		if dp == "" {
			dp = fallbackDept
		}
		seen[uid] = true
		out = append(out, Contact{
			ID:         uid,
			Name:       nm,
			Nickname:   nick,
			Avatar:     av,
			Department: dp,
		})
	}

	token, tokErr := c.TenantToken(ctx)
	for _, rawID := range deptIDs {
		did := strings.TrimSpace(rawID)
		if did == "" {
			continue
		}
		if entry, ok := catalogByID[did]; ok {
			for _, mid := range entry.MemberIDs {
				addMember(mid, "", "", "", entry.Path)
			}
			// 若选中的是上级部门，同步递归展开其子部门成员（上限 120 人）
			if entry.Path != "" {
				prefix := entry.Path + "-"
				for _, sub := range catalog {
					if strings.HasPrefix(sub.Path, prefix) {
						for _, mid := range sub.MemberIDs {
							addMember(mid, "", "", "", sub.Path)
						}
					}
				}
			}
			if len(out) > 0 {
				continue
			}
		}
		if tokErr != nil {
			continue
		}
		if uRows, uErr := c.pagedItems(ctx, "/contact/v3/users/find_by_department", "items", token, url.Values{
			"department_id_type": {"open_department_id"},
			"user_id_type":       {"open_id"},
			"department_id":      {did},
		}); uErr == nil {
			for _, row := range uRows {
				id, _ := row["open_id"].(string)
				name, _ := row["name"].(string)
				isAgent, _ := row["is_agent"].(bool)
				st, _ := row["status"].(map[string]any)
				if id == "" || name == "" || isAgent {
					continue
				}
				if b, _ := st["is_resigned"].(bool); b {
					continue
				}
				if b, _ := st["is_frozen"].(bool); b {
					continue
				}
				nick, _ := row["nickname"].(string)
				if nick == "" {
					nick, _ = row["en_name"].(string)
				}
				av := ""
				if avObj, ok := row["avatar"].(map[string]any); ok {
					av, _ = avObj["avatar_72"].(string)
					if av == "" {
						av, _ = avObj["avatar_origin"].(string)
					}
				}
				addMember(id, name, nick, av, "")
			}
		}
	}
	return out
}

type P2PResolveItem struct {
	ChatID       string `json:"chatId"`
	OpenID       string `json:"openId,omitempty"`
	Name         string `json:"name"`
	Avatar       string `json:"avatar"`
	ChatTypeHint string `json:"chatTypeHint,omitempty"` // "p2p" | "group" | ""
	HasUserType  bool   `json:"hasUserType,omitempty"`
}

type ResolvedP2PContact struct {
	ChatID     string `json:"chatId"`
	OpenID     string `json:"openId,omitempty"`
	Kind       string `json:"kind"` // "user" | "chat" | "external"
	Name       string `json:"name"`
	Nickname   string `json:"nickname,omitempty"`
	Avatar     string `json:"avatar,omitempty"`
	Department string `json:"department,omitempty"`
	IsExternal bool   `json:"isExternal"`
}

func extractAvatarKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if i := strings.Index(s, "?"); i >= 0 {
		s = s[:i]
	}
	if i := strings.LastIndex(s, "/"); i >= 0 && i+1 < len(s) {
		s = s[i+1:]
	}
	// 飞书头像 URL 末段常见格式如 v3_00xx_uuid_g.jpg 或 72x72_xxx，去掉扩展名
	s = strings.TrimSuffix(s, ".jpg")
	s = strings.TrimSuffix(s, ".png")
	s = strings.TrimSuffix(s, ".webp")
	if len(s) < 10 {
		return ""
	}
	return strings.ToLower(s)
}

func stripParenSuffix(name string) string {
	s := strings.TrimSpace(name)
	for _, sep := range []string{"(", "（"} {
		if idx := strings.Index(s, sep); idx > 0 {
			s = strings.TrimSpace(s[:idx])
		}
	}
	return s
}

// ResolveP2PChats 将 tt.chooseChat 返回的所有条目精准区分并解析：内部同事还原为真实 open_id（恢复忙闲冲突检测），群聊标 chat，外部人标 external
func (c *Client) ResolveP2PChats(ctx context.Context, requesterOpenID string, items []P2PResolveItem) []ResolvedP2PContact {
	if len(items) == 0 {
		return []ResolvedP2PContact{}
	}
	_, _, _ = c.GetOrgUserDeptMapCached(ctx)

	c.orgMapMu.RLock()
	nameMap := c.orgUserName
	nickMap := c.orgUserNick
	avatarMap := c.orgUserAvatar
	pathMap := c.orgUserDeptPath
	c.orgMapMu.RUnlock()

	avatarIndex := make(map[string]string, len(avatarMap))
	for uid, av := range avatarMap {
		if key := extractAvatarKey(av); key != "" {
			avatarIndex[key] = uid
		}
	}
	nameIndex := make(map[string][]string, len(nameMap))
	for uid, nm := range nameMap {
		k := strings.ToLower(strings.TrimSpace(nm))
		if k != "" {
			nameIndex[k] = append(nameIndex[k], uid)
		}
	}

	token, _ := c.TenantToken(ctx)
	results := make([]ResolvedP2PContact, 0, len(items))

	for _, it := range items {
		rawName := strings.TrimSpace(it.Name)
		baseName := stripParenSuffix(rawName)
		hint := strings.ToLower(strings.TrimSpace(it.ChatTypeHint))
		matchedUID := ""

		// 0) 若前端已直接拿到 ou_ open_id
		if strings.HasPrefix(it.OpenID, "ou_") {
			matchedUID = it.OpenID
		} else if strings.HasPrefix(it.ChatID, "ou_") {
			matchedUID = it.ChatID
		}

		// 1) 优先通过头像指纹精确匹配内部同事（群聊绝不会复用员工个人头像哈希）
		if matchedUID == "" {
			if key := extractAvatarKey(it.Avatar); key != "" {
				if uid, ok := avatarIndex[key]; ok {
					matchedUID = uid
				}
			}
		}

		// 2) 通过姓名 / 昵称在本地 1000+ 全员索引中精确匹配（覆盖无自定义照片、用默认文字头像的同事如「谭杰」；
		// 即使客户端 SDK 未返回或误报 chatType，短人名且不含「群」字仍能精准命中唯一同事）
		canMatchByName := baseName != "" && (hint != "group" || (len([]rune(baseName)) <= 4 && !strings.Contains(rawName, "群")))
		if matchedUID == "" && canMatchByName {
			if uids := nameIndex[strings.ToLower(baseName)]; len(uids) == 1 {
				matchedUID = uids[0]
			} else if len(uids) > 1 {
				lowRaw := strings.ToLower(rawName)
				for _, uid := range uids {
					nk := strings.ToLower(strings.TrimSpace(nickMap[uid]))
					if nk != "" && strings.Contains(lowRaw, nk) {
						matchedUID = uid
						break
					}
				}
				if matchedUID == "" {
					matchedUID = uids[0]
				}
			}
		}

		// 3) 仅对极少数可能是新入职同事的短人名并发查花名册，避免对群聊/外部联系人做无效串行慢请求
		// （已移除会触发大量无权限慢失败的 /im/v1/chats/:id/members 串行调用）
		if matchedUID == "" && hint != "group" && baseName != "" && len([]rune(baseName)) <= 4 && !strings.Contains(rawName, "群") && token != "" {
			if resp, _, apiErr := c.apiCall(ctx, http.MethodPost, "/directory/v1/employees/search?employee_id_type=open_id", map[string]any{
				"query":           baseName,
				"page_request":    map[string]int{"page_size": 5},
				"required_fields": []string{"base_info.employee_id", "base_info.name"},
			}, token); apiErr == nil {
				data, _ := resp["data"].(map[string]any)
				emps, _ := data["employees"].([]any)
				for _, raw := range emps {
					m, _ := raw.(map[string]any)
					base, _ := m["base_info"].(map[string]any)
					id, _ := base["employee_id"].(string)
					nameObj, _ := base["name"].(map[string]any)
					nameInner, _ := nameObj["name"].(map[string]any)
					nm, _ := nameInner["default_value"].(string)
					if strings.HasPrefix(id, "ou_") && strings.EqualFold(strings.TrimSpace(nm), baseName) {
						matchedUID = id
						break
					}
				}
			}
		}

		if matchedUID != "" {
			nm := nameMap[matchedUID]
			if nm == "" {
				nm = baseName
			}
			av := avatarMap[matchedUID]
			if av == "" {
				av = it.Avatar
			}
			results = append(results, ResolvedP2PContact{
				ChatID:     it.ChatID,
				OpenID:     matchedUID,
				Kind:       "user",
				Name:       nm,
				Nickname:   nickMap[matchedUID],
				Avatar:     av,
				Department: pathMap[matchedUID],
				IsExternal: false,
			})
			continue
		}

		// 5) 未命中内部同事：若明确是单聊或携带 userType 则为外部联系人，否则视为飞书群聊
		if hint == "p2p" || it.HasUserType {
			results = append(results, ResolvedP2PContact{
				ChatID:     it.ChatID,
				OpenID:     "",
				Kind:       "external",
				Name:       rawName,
				Avatar:     it.Avatar,
				Department: "外部联系人",
				IsExternal: true,
			})
		} else {
			results = append(results, ResolvedP2PContact{
				ChatID:     it.ChatID,
				OpenID:     "",
				Kind:       "chat",
				Name:       rawName,
				Avatar:     it.Avatar,
				Department: "飞书群聊（整群受邀）",
				IsExternal: false,
			})
		}
	}
	return results
}
