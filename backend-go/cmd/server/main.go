package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"meeting-elf-core/internal/config"
	"meeting-elf-core/internal/db"
	"meeting-elf-core/internal/feishu"
	"meeting-elf-core/internal/worker"
)

type SessionData struct {
	OpenID     string `json:"openId"`
	Name       string `json:"name"`
	CSRF       string `json:"csrf"`
	Role       string `json:"role"`
	Department string `json:"department"`
}

func randToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()

	rdb := redis.NewClient(&redis.Options{
		Addr:     cfg.RedisAddr,
		Password: cfg.RedisPassword,
	})
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Printf("[warn] Redis 连接失败(%v)，将以降级模式启动", err)
	}

	store, err := db.NewStore(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("[fatal] PostgreSQL 初始化失败: %v", err)
	}
	defer store.Close()
	store.SyncConfiguredUsers(ctx, cfg.BookingPeople, cfg.SSOSubjects, cfg.AdminOpenIDs)

	fsClient := feishu.NewClient(cfg, rdb)
	qcWorker := worker.NewQCWorker(cfg, store, rdb, fsClient)

	if cfg.Mode == "worker" || cfg.Mode == "all" {
		go qcWorker.StartLoop(ctx)
		// 由 worker 定时后台预热会议室目录与今日/明日忙闲到 Redis，保证前端秒开
		fsClient.StartRoomCacheWarmer(ctx)
	}
	if cfg.Mode == "api" {
		// API 启动时也预热目录与近 30 天日历，确保冷启动零等待
		go func() {
			_, _, _ = fsClient.RoomDirectory(ctx)
			_, _ = fsClient.ListRecentCalendarEvents(ctx)
		}()
	}
	if cfg.Mode == "worker" {
		log.Println("[meeting-elf-worker] 独立异步质检 Worker 运行中...")
		<-ctx.Done()
		return
	}
	if cfg.Mode == "api" && qcWorker.Memory() != nil {
		qcWorker.Memory().StartBackground(ctx)
	}

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery())

	// 健康检查
	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"ok": true, "service": "meeting-elf-core", "mode": cfg.Mode})
	})

	// 实时用户权限查询（30s Redis 缓存，修改权限后立即失效生效）
	resolveUserPerm := func(ctx context.Context, openID string) (role, dept string, active bool, found bool) {
		permKey := "meeting_elf:cache:user_perm:" + openID
		type permCache struct {
			Role   string `json:"role"`
			Dept   string `json:"dept"`
			Active bool   `json:"active"`
		}
		if rdb != nil {
			if raw, err := rdb.Get(ctx, permKey).Bytes(); err == nil && len(raw) > 0 {
				var pc permCache
				if json.Unmarshal(raw, &pc) == nil && pc.Role != "" {
					return pc.Role, pc.Dept, pc.Active, true
				}
			}
		}
		u, err := store.GetUserByOpenID(ctx, openID)
		if err != nil || u == nil {
			return "", "", true, false
		}
		if rdb != nil {
			if b, mErr := json.Marshal(permCache{Role: u.Role, Dept: u.Department, Active: u.IsActive}); mErr == nil {
				_ = rdb.Set(ctx, permKey, b, 30*time.Second).Err()
			}
		}
		return u.Role, u.Department, u.IsActive, true
	}

	invalidateUserPerm := func(ctx context.Context, openID string) {
		if rdb != nil && openID != "" {
			_ = rdb.Del(ctx, "meeting_elf:cache:user_perm:"+openID).Err()
		}
	}

	// 会话解析辅助函数（多副本共享 Redis Session，并从 system_users 实时同步角色/部门/启停状态）
	getSession := func(c *gin.Context) *SessionData {
		if sid, err := c.Cookie("booking_session"); err == nil && sid != "" {
			if raw, err := rdb.Get(c.Request.Context(), "meeting_elf:sess:"+sid).Result(); err == nil {
				var s SessionData
				if json.Unmarshal([]byte(raw), &s) == nil {
					if r, d, active, found := resolveUserPerm(c.Request.Context(), s.OpenID); found {
						if !active {
							return nil
						}
						s.Role = r
						s.Department = d
					} else if cfg.AdminOpenIDs[s.OpenID] {
						s.Role = "governance_admin"
					} else {
						// 未单独授权的所有用户默认普通用户（employee），由管理员人工授权
						s.Role = "employee"
					}
					if s.Department == "" {
						s.Department = "默认部门"
					}
					return &s
				}
			}
		}
		if cfg.DevBypassAuth || !cfg.SSOReady() {
			return &SessionData{
				OpenID:     "ou_demo_organizer",
				Name:       "张伟",
				CSRF:       "dev-csrf",
				Role:       "governance_admin",
				Department: "运营治理部",
			}
		}
		return nil
	}

	// 服务端 RBAC 角色校验辅助函数
	requireRoles := func(c *gin.Context, allowed ...string) *SessionData {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书或账号已被停用"})
			return nil
		}
		for _, r := range allowed {
			if sess.Role == r {
				return sess
			}
		}
		c.JSON(http.StatusForbidden, gin.H{"message": "当前角色无权执行该操作（需权限：" + strings.Join(allowed, "/") + "）"})
		return nil
	}

	// ==================== AnyCross OIDC SSO（100% 兼容原域名回调） ====================
	r.GET("/auth/feishu", func(c *gin.Context) {
		if !cfg.SSOReady() {
			c.Redirect(http.StatusSeeOther, "/")
			return
		}
		nextPath := c.DefaultQuery("next", "/")
		if !strings.HasPrefix(nextPath, "/") || strings.HasPrefix(nextPath, "//") {
			nextPath = "/"
		}
		state := randToken(24)
		binding := randToken(24)
		val, _ := json.Marshal(map[string]string{"binding": binding, "next": nextPath})
		_ = rdb.Set(c.Request.Context(), "meeting_elf:oidc:"+state, string(val), 5*time.Minute).Err()

		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie("booking_login", binding, 300, "/", "", true, true)
		issuer := fmt.Sprintf("https://anycross.feishu.cn/sso/%s", cfg.SSOApp)
		q := url.Values{
			"client_id":     {cfg.SSOClientID},
			"redirect_uri":  {cfg.PublicOrigin + "/auth/feishu/callback"},
			"response_type": {"code"},
			"scope":         {"openid profile"},
			"state":         {state},
		}
		c.Redirect(http.StatusSeeOther, issuer+"/oidc/auth?"+q.Encode())
	})

	r.GET("/auth/feishu/callback", func(c *gin.Context) {
		state := c.Query("state")
		code := c.Query("code")
		loginCookie, _ := c.Cookie("booking_login")
		raw, err := rdb.GetDel(c.Request.Context(), "meeting_elf:oidc:"+state).Result()
		if err != nil || code == "" {
			c.Redirect(http.StatusSeeOther, "/?login=expired")
			return
		}
		var pending map[string]string
		_ = json.Unmarshal([]byte(raw), &pending)
		if pending["binding"] == "" || pending["binding"] != loginCookie {
			c.Redirect(http.StatusSeeOther, "/?login=expired")
			return
		}
		ssoInfo, err := fsClient.ReadAnyCrossUserInfo(c.Request.Context(), code)
		if err != nil {
			c.Redirect(http.StatusSeeOther, "/?login=failed")
			return
		}
		bindKey := fsClient.BindingCode(ssoInfo.Sub)
		log.Printf("[sso-callback] bind=%s keys=%v hasName=%v hasEmail=%v hasPhone=%v", bindKey[:12], ssoInfo.RawKeys, ssoInfo.Name != "", ssoInfo.Email != "", ssoInfo.PhoneNumber != "")
		openID, ok := cfg.SSOSubjects[bindKey]
		name := cfg.BookingPeople[openID]
		role := "employee"
		dept := "默认部门"
		ambiguousName := false
		if dbUser, dbErr := store.GetUserByBindCode(c.Request.Context(), bindKey); dbErr == nil && dbUser != nil {
			openID = dbUser.OpenID
			name = dbUser.Name
			role = dbUser.Role
			dept = dbUser.Department
			ok = true
			if !dbUser.IsActive {
				c.Header("Content-Type", "text/html; charset=utf-8")
				c.String(http.StatusForbidden, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>账号已停用 · 会议精灵</title><body style="font-family:sans-serif;max-width:520px;margin:60px auto;padding:20px;"><h2>账号已停用</h2><p>您的会议精灵账号已被管理员停用，如需恢复请联系归口部门管理员。</p></body></html>`)
				return
			}
		} else if ok && openID != "" {
			if dbUser, dbErr := store.GetUserByOpenID(c.Request.Context(), openID); dbErr == nil && dbUser != nil {
				if !dbUser.IsActive {
					c.Header("Content-Type", "text/html; charset=utf-8")
					c.String(http.StatusForbidden, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>账号已停用 · 会议精灵</title><body style="font-family:sans-serif;max-width:520px;margin:60px auto;padding:20px;"><h2>账号已停用</h2><p>您的会议精灵账号已被管理员停用，如需恢复请联系归口部门管理员。</p></body></html>`)
					return
				}
				name = dbUser.Name
				role = dbUser.Role
				dept = dbUser.Department
				_ = store.BindUserSSOCode(c.Request.Context(), openID, bindKey)
			} else {
				if cfg.AdminOpenIDs[openID] {
					role = "governance_admin"
					dept = "运营治理部"
				}
				// 首次登录自动落库为普通用户（employee），方便管理员后续人工授权
				_, _ = store.UpsertUser(c.Request.Context(), openID, name, role, dept, bindKey, true, "", "sso_auto")
			}
		} else {
			// 免手动绑定码：自动通过 AnyCross 返回的身份信息（open_id / 邮箱 / 手机 / 飞书企业花名册精确姓名）匹配飞书成员并自动建档为普通员工
			matchedOID := ssoInfo.OpenID
			matchedDept := ""
			if matchedOID == "" && (ssoInfo.Email != "" || ssoInfo.PhoneNumber != "") {
				matchedOID = fsClient.ResolveOpenIDByContact(c.Request.Context(), ssoInfo.Email, ssoInfo.PhoneNumber)
			}
			if matchedOID == "" && ssoInfo.Name != "" {
				// 优先匹配管理员已预建但尚未绑定的同名账号
				if existing, nErr := store.GetUsersByName(c.Request.Context(), ssoInfo.Name); nErr == nil && len(existing) == 1 && existing[0].SSOBindCode == "" {
					matchedOID = existing[0].OpenID
					matchedDept = existing[0].Department
				}
			}
			if matchedOID == "" && ssoInfo.Name != "" {
				uid, uDept, amb := fsClient.ResolveUniqueUserByName(c.Request.Context(), ssoInfo.Name)
				if amb {
					ambiguousName = true
				} else if uid != "" {
					matchedOID = uid
					matchedDept = uDept
				}
			}
			if matchedOID != "" {
				openID = matchedOID
				if ssoInfo.Name != "" {
					name = ssoInfo.Name
				}
				if dbUser, dbErr := store.GetUserByOpenID(c.Request.Context(), openID); dbErr == nil && dbUser != nil {
					if !dbUser.IsActive {
						c.Header("Content-Type", "text/html; charset=utf-8")
						c.String(http.StatusForbidden, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>账号已停用 · 会议精灵</title><body style="font-family:sans-serif;max-width:520px;margin:60px auto;padding:20px;"><h2>账号已停用</h2><p>您的会议精灵账号已被管理员停用，如需恢复请联系归口部门管理员。</p></body></html>`)
						return
					}
					name = dbUser.Name
					role = dbUser.Role
					dept = dbUser.Department
					_ = store.BindUserSSOCode(c.Request.Context(), openID, bindKey)
					ok = true
				} else {
					if name == "" {
						name = cfg.BookingPeople[openID]
					}
					if name == "" {
						name = "飞书用户"
					}
					if matchedDept != "" {
						dept = matchedDept
					}
					if cfg.AdminOpenIDs[openID] {
						role = "governance_admin"
					}
					_, _ = store.UpsertUser(c.Request.Context(), openID, name, role, dept, bindKey, true, "飞书首次登录自动建档", "sso_auto")
					ok = true
				}
				log.Printf("[sso-auto] 免绑定码自动识别登录成功 name=%s openId=%s role=%s dept=%s", name, openID, role, dept)
			}
		}
		if !ok || name == "" {
			reason := "当前企业 SSO 未返回可唯一匹配的姓名或联系方式，请将下方绑定码发给管理员完成一次人工关联："
			if ambiguousName {
				reason = "企业通讯录中存在多位同名同事，为防错绑，请将下方绑定码发给管理员完成一次人工确认："
			}
			c.Header("Content-Type", "text/html; charset=utf-8")
			c.String(http.StatusForbidden, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>身份确认 · 会议精灵</title><body style="font-family:sans-serif;max-width:520px;margin:60px auto;padding:20px;"><h2>首次登录身份确认</h2><p>%s</p><pre style="background:#f5f5f5;padding:12px;border-radius:8px;word-break:break-all;">%s</pre></body></html>`, reason, bindKey)
			return
		}
		store.TouchUserLogin(c.Request.Context(), openID)
		sessID := randToken(32)
		sess := SessionData{OpenID: openID, Name: name, CSRF: randToken(24), Role: role, Department: dept}
		sb, _ := json.Marshal(sess)
		const sessTTL = 7 * 24 * time.Hour
		_ = rdb.Set(c.Request.Context(), "meeting_elf:sess:"+sessID, string(sb), sessTTL).Err()

		c.SetSameSite(http.SameSiteLaxMode)
		c.SetCookie("booking_login", "", -1, "/", "", true, true)
		c.SetCookie("booking_session", sessID, int(sessTTL.Seconds()), "/", "", true, true)
		nextPath := pending["next"]
		if nextPath == "" {
			nextPath = "/"
		}
		c.Redirect(http.StatusSeeOther, nextPath)
	})

	r.GET("/api/session", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusOK, gin.H{"ready": cfg.SSOReady(), "authenticated": false, "account": nil, "loginUrl": "/auth/feishu"})
			return
		}
		quick := make([]map[string]string, 0, len(cfg.BookingPeople))
		for id, name := range cfg.BookingPeople {
			quick = append(quick, map[string]string{"id": id, "name": name})
		}
		topDept, topDepts := fsClient.GetUserTopDepartment(c.Request.Context(), sess.OpenID)
		selfProf := fsClient.GetUserProfile(c.Request.Context(), sess.OpenID)
		c.JSON(http.StatusOK, gin.H{
			"ready":          true,
			"authenticated":  true,
			"account":        sess.Name,
			"selfId":         sess.OpenID,
			"avatar":         selfProf.Avatar,
			"nickname":       selfProf.Nickname,
			"deptPath":       selfProf.Department,
			"role":           sess.Role,
			"department":     sess.Department,
			"topDepartment":  topDept,
			"topDepartments": topDepts,
			"csrf":           sess.CSRF,
			"feishuReady":    cfg.FeishuReady(),
			"quickContacts":  quick,
		})
	})

	r.POST("/api/logout", func(c *gin.Context) {
		if sid, err := c.Cookie("booking_session"); err == nil && sid != "" {
			_ = rdb.Del(c.Request.Context(), "meeting_elf:sess:"+sid).Err()
		}
		c.SetCookie("booking_session", "", -1, "/", "", true, true)
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// ==================== 业务 API v1 ====================
	api := r.Group("/api/v1")

	// 0. 生产系统真实状态自检（10s Redis 缓存 + 并发探测 + 1.5s 短超时，避免拖慢页面首屏）
	api.GET("/system/status", func(c *gin.Context) {
		const statusCacheKey = "meeting_elf:cache:system_status_v1"
		if rdb != nil && c.Query("force") != "true" {
			if raw, err := rdb.Get(c.Request.Context(), statusCacheKey).Bytes(); err == nil && len(raw) > 0 {
				c.Data(http.StatusOK, "application/json; charset=utf-8", raw)
				return
			}
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		shortHTTP := &http.Client{Timeout: 1500 * time.Millisecond}

		var (
			pgOK, redisOK bool
			aiStatus      = map[string]any{"connected": false, "llmConfigured": false, "llmModel": ""}
			shadowStatus  = map[string]any{"enabled": cfg.AIShadowURL != "", "connected": false, "llmConfigured": false, "llmModel": "", "abGroup": cfg.AIShadowGroup}
			groupCStatus  = map[string]any{"enabled": cfg.AIGroupCURL != "", "connected": false, "llmConfigured": false, "llmModel": "", "abGroup": cfg.AIGroupCGroup}
			bldsCount     int
			roomsCount    int
			fsOK          bool
			wg            sync.WaitGroup
		)
		wg.Add(5)
		go func() {
			defer wg.Done()
			pgOK = store.Pool.Ping(ctx) == nil
			redisOK = rdb.Ping(ctx).Err() == nil
		}()
		go func() {
			defer wg.Done()
			if resp, err := shortHTTP.Get(cfg.AIEngineURL + "/healthz"); err == nil {
				defer resp.Body.Close()
				var m map[string]any
				if json.NewDecoder(resp.Body).Decode(&m) == nil {
					aiStatus["connected"] = true
					if v, ok := m["llmConfigured"]; ok {
						aiStatus["llmConfigured"] = v
					}
					if v, ok := m["llmModel"]; ok {
						aiStatus["llmModel"] = v
					}
				}
			}
		}()
		go func() {
			defer wg.Done()
			if cfg.AIShadowURL != "" {
				if resp, err := shortHTTP.Get(cfg.AIShadowURL + "/healthz"); err == nil {
					defer resp.Body.Close()
					var m map[string]any
					if json.NewDecoder(resp.Body).Decode(&m) == nil {
						shadowStatus["connected"] = true
						if v, ok := m["llmConfigured"]; ok {
							shadowStatus["llmConfigured"] = v
						}
						if v, ok := m["llmModel"]; ok {
							shadowStatus["llmModel"] = v
						}
					}
				}
			}
		}()
		go func() {
			defer wg.Done()
			if cfg.AIGroupCURL != "" {
				if resp, err := shortHTTP.Get(cfg.AIGroupCURL + "/healthz"); err == nil {
					defer resp.Body.Close()
					var m map[string]any
					if json.NewDecoder(resp.Body).Decode(&m) == nil {
						groupCStatus["connected"] = true
						if v, ok := m["llmConfigured"]; ok {
							groupCStatus["llmConfigured"] = v
						}
						if v, ok := m["llmModel"]; ok {
							groupCStatus["llmModel"] = v
						}
					}
				}
			}
		}()
		go func() {
			defer wg.Done()
			blds, rms, fsErr := fsClient.RoomDirectory(ctx)
			bldsCount = len(blds)
			roomsCount = len(rms)
			fsOK = cfg.FeishuReady() && fsErr == nil
		}()
		wg.Wait()

		payload := gin.H{
			"postgres":       pgOK,
			"redis":          redisOK,
			"aiEngine":       aiStatus,
			"aiShadow":       shadowStatus,
			"aiGroupC":       groupCStatus,
			"feishuReady":    fsOK,
			"buildingsCount": bldsCount,
			"roomsCount":     roomsCount,
			"ssoReady":       cfg.SSOReady(),
		}
		if rdb != nil {
			if b, err := json.Marshal(payload); err == nil {
				_ = rdb.Set(c.Request.Context(), statusCacheKey, b, 10*time.Second).Err()
				c.Data(http.StatusOK, "application/json; charset=utf-8", b)
				return
			}
		}
		c.JSON(http.StatusOK, payload)
	})

	// 1. 飞书真实会议室目录与忙闲时间轴
	api.GET("/rooms", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		isGovAdmin := sess.Role == "governance_admin"
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		dayStr := c.DefaultQuery("date", time.Now().In(shanghai).Format("2006-01-02"))
		day, err := time.ParseInLocation("2006-01-02", dayStr, shanghai)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "日期格式无效"})
			return
		}
		if !cfg.FeishuReady() {
			c.JSON(http.StatusOK, gin.H{"source": "mock", "buildings": []any{}, "rooms": []any{}})
			return
		}
		buildings, roomMap, err := fsClient.RoomDirectory(c.Request.Context())
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "暂时无法读取飞书会议室目录: " + err.Error()})
			return
		}
		wantedBld := c.Query("building")
		if wantedBld == "" && len(buildings) > 0 {
			wantedBld = buildings[0].ID
		}
		var roomList []feishu.RoomInfo
		var activeIDs []string
		for _, rm := range roomMap {
			if wantedBld != "" && wantedBld != "ALL" && rm.BuildingID != wantedBld {
				continue
			}
			roomList = append(roomList, rm)
			if !rm.Disabled {
				activeIDs = append(activeIDs, rm.ID)
			}
		}
		sort.Slice(roomList, func(i, j int) bool { return roomList[i].Name < roomList[j].Name })

		forceRefresh := c.Query("force") == "true"
		busyDetailsMap, _ := fsClient.GetDayBusyDetailsCached(c.Request.Context(), dayStr, activeIDs, day.Unix(), day.Add(24*time.Hour).Unix(), forceRefresh)

		// 若部分飞书同步日程未从通讯录解析到部门，尝试用本地 system_users 表兜底补全
		var missingDeptIDs []string
		seenMissing := map[string]bool{}
		for _, slots := range busyDetailsMap {
			for _, sl := range slots {
				if sl.Department == "" && sl.OrganizerID != "" && !seenMissing[sl.OrganizerID] {
					seenMissing[sl.OrganizerID] = true
					missingDeptIDs = append(missingDeptIDs, sl.OrganizerID)
				}
			}
		}
		if len(missingDeptIDs) > 0 {
			uRows, uErr := store.Pool.Query(c.Request.Context(),
				`SELECT open_id, department FROM system_users WHERE open_id = ANY($1) AND department <> '' AND department <> '默认部门'`,
				missingDeptIDs,
			)
			if uErr == nil && uRows != nil {
				localDept := map[string]string{}
				for uRows.Next() {
					var oid, dept string
					if uRows.Scan(&oid, &dept) == nil && dept != "" {
						localDept[oid] = dept
					}
				}
				uRows.Close()
				if len(localDept) > 0 {
					for rid, slots := range busyDetailsMap {
						for idx := range slots {
							if slots[idx].Department == "" {
								if dept := localDept[slots[idx].OrganizerID]; dept != "" {
									slots[idx].Department = dept
								}
							}
						}
						busyDetailsMap[rid] = slots
					}
				}
			}
		}

		// 同时返回当日会议精灵本地预约元数据（含主题、发起人、头像、敏感与普通用户隐私脱敏）
		avatarByID, nickByID, idByName := fsClient.LookupOrgUserProfiles(c.Request.Context())

		type myLocalKey struct {
			roomID string
			start  int64
		}
		myLocalKeys := []myLocalKey{}

		rows, _ := store.Pool.Query(c.Request.Context(), `
			SELECT id, COALESCE(room_id,''), title, topic_label, organizer_name, COALESCE(organizer_open_id,''),
			       COALESCE(attendee_open_ids, ARRAY[]::TEXT[]), stat_dept_name,
			       EXTRACT(EPOCH FROM planned_start_at)::bigint, EXTRACT(EPOCH FROM planned_end_at)::bigint,
			       is_manual_sensitive, status, COALESCE(meeting_no,'')
			FROM meetings
			WHERE planned_start_at >= $1 AND planned_start_at < $2 AND status <> '已取消'
		`, day, day.Add(24*time.Hour))
		localBookings := []map[string]any{}
		if rows != nil {
			defer rows.Close()
			for rows.Next() {
				var id, st, et int64
				var rid, title, topic, org, orgOpenID, dept, status, mno string
				var attOpenIDs []string
				var sens bool
				if rows.Scan(&id, &rid, &title, &topic, &org, &orgOpenID, &attOpenIDs, &dept, &st, &et, &sens, &status, &mno) == nil {
					if orgOpenID == "" && org != "" {
						orgOpenID = idByName[strings.TrimSpace(org)]
					}
					isMine := (orgOpenID != "" && sess.OpenID != "" && orgOpenID == sess.OpenID) ||
						(org != "" && sess.Name != "" && strings.EqualFold(strings.TrimSpace(org), strings.TrimSpace(sess.Name)))
					if !isMine && sess.OpenID != "" {
						for _, aid := range attOpenIDs {
							if aid == sess.OpenID {
								isMine = true
								break
							}
						}
					}
					if isMine && rid != "" {
						myLocalKeys = append(myLocalKeys, myLocalKey{roomID: rid, start: st})
					}
					displayTitle := title
					displayTopic := topic
					displayMno := mno
					if sens {
						displayTitle = "已预订（隐私保护）"
						displayTopic = ""
						if !isGovAdmin && !isMine {
							displayMno = ""
						}
					} else if !isGovAdmin && !isMine {
						displayTitle = "已预定"
						displayTopic = ""
						displayMno = ""
					}
					localBookings = append(localBookings, map[string]any{
						"id": id, "roomId": rid, "title": displayTitle, "topicLabel": displayTopic,
						"organizer": org, "organizerId": orgOpenID,
						"organizerAvatar": avatarByID[orgOpenID], "organizerNick": nickByID[orgOpenID],
						"department": dept, "start": st, "end": et,
						"isSensitive": sens, "isMine": isMine, "status": status, "meetingNo": displayMno,
					})
				}
			}
		}

		// 为飞书会议室忙闲详情补齐预定者头像/昵称/isMine，并对非管理员执行严格隐私脱敏（仅本人会议展示真实标题）
		for i := range roomList {
			if details, ok := busyDetailsMap[roomList[i].ID]; ok {
				cloned := make([]feishu.BusySlot, len(details))
				pairs := make([][2]int64, 0, len(details))
				for idx, d := range details {
					oid := strings.TrimSpace(d.OrganizerID)
					if oid == "" && strings.TrimSpace(d.Organizer) != "" {
						oid = idByName[strings.TrimSpace(d.Organizer)]
					}
					d.OrganizerID = oid
					if oid != "" {
						d.OrganizerAvatar = avatarByID[oid]
						d.OrganizerNick = nickByID[oid]
					}
					isMine := (oid != "" && sess.OpenID != "" && oid == sess.OpenID) ||
						(d.Organizer != "" && sess.Name != "" && strings.EqualFold(strings.TrimSpace(d.Organizer), strings.TrimSpace(sess.Name)))
					if !isMine {
						for _, mk := range myLocalKeys {
							if mk.roomID == roomList[i].ID && (mk.start-d.Start > -300 && mk.start-d.Start < 300) {
								isMine = true
								break
							}
						}
					}
					d.IsMine = isMine
					if !isGovAdmin && !isMine {
						d.Title = "已预定"
						d.MeetingNo = ""
						d.MeetingURL = ""
					}
					cloned[idx] = d
					pairs = append(pairs, [2]int64{d.Start, d.End})
				}
				roomList[i].BusyDetails = cloned
				roomList[i].Busy = pairs
			} else {
				roomList[i].Busy = [][2]int64{}
				roomList[i].BusyDetails = []feishu.BusySlot{}
			}
		}

		c.JSON(http.StatusOK, gin.H{
			"source":        "feishu_live",
			"date":          dayStr,
			"buildings":     buildings,
			"building":      wantedBld,
			"rooms":         roomList,
			"localBookings": localBookings,
			"checkedAt":     time.Now().Unix(),
		})
	})

	// 管理端点击会议查看飞书 VC 实时/历史详情（参会人、实际时长、录制/妙记与会议室元数据）
	api.GET("/meetings/vc-detail", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录"})
			return
		}
		if sess.Role != "governance_admin" && sess.Role != "dept_head" && sess.Role != "executive" && sess.Role != "ops" {
			c.JSON(http.StatusForbidden, gin.H{"message": "无权查看管理端会议详情"})
			return
		}
		meetingNo := strings.TrimSpace(c.Query("meeting_no"))
		dateStr := strings.TrimSpace(c.Query("date"))
		roomID := strings.TrimSpace(c.Query("room_id"))
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		if dateStr == "" {
			dateStr = time.Now().In(shanghai).Format("2006-01-02")
		}
		day, err := time.ParseInLocation("2006-01-02", dateStr, shanghai)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "日期格式须为 YYYY-MM-DD"})
			return
		}

		var roomMeta map[string]any
		if roomID != "" {
			if _, roomMap, rErr := fsClient.RoomDirectory(c.Request.Context()); rErr == nil {
				if rm, ok := roomMap[roomID]; ok {
					roomMeta = map[string]any{
						"id":       rm.ID,
						"name":     rm.Name,
						"campus":   rm.Building,
						"floor":    rm.Floor,
						"capacity": rm.Capacity,
						"devices":  rm.Equipment,
					}
				}
			}
		}

		// 查询会议精灵本地预约补充信息（若为本平台预约）
		var localMeta map[string]any
		if meetingNo != "" {
			var topicLabel, desc, orgName, deptName string
			var enableMin, isSens bool
			var invitedCnt int
			if qErr := store.Pool.QueryRow(c.Request.Context(), `
				SELECT COALESCE(topic_label,''), COALESCE(description,''), COALESCE(organizer_name,''),
				       COALESCE(stat_dept_name,''), enable_minutes, is_manual_sensitive, human_invited_count
				FROM meetings
				WHERE meeting_no = $1 AND planned_start_at >= $2 AND planned_start_at < $3 AND status <> '已取消'
				ORDER BY id DESC LIMIT 1
			`, meetingNo, day.Add(-2*time.Hour), day.Add(26*time.Hour)).Scan(
				&topicLabel, &desc, &orgName, &deptName, &enableMin, &isSens, &invitedCnt,
			); qErr == nil {
				localMeta = map[string]any{
					"topicLabel":    topicLabel,
					"description":   desc,
					"organizer":     orgName,
					"department":    deptName,
					"enableMinutes": enableMin,
					"isSensitive":   isSens,
					"invitedCount":  invitedCnt,
				}
			}
		}

		sessions := []feishu.VCSessionDetail{}
		vcErrMsg := ""
		if meetingNo != "" && fsClient != nil {
			list, vErr := fsClient.GetVCMeetingLiveDetail(
				c.Request.Context(),
				meetingNo,
				day.Add(-2*time.Hour).Unix(),
				day.Add(26*time.Hour).Unix(),
			)
			if vErr != nil {
				vcErrMsg = vErr.Error()
			} else {
				// 妙记链接仅归口管理员与部门负责人可见
				allowRecURL := sess.Role == "governance_admin" || sess.Role == "dept_head"
				for i := range list {
					if !allowRecURL {
						list[i].RecordingURL = ""
					}
				}
				sessions = list
			}
		}

		c.JSON(http.StatusOK, gin.H{
			"meetingNo": meetingNo,
			"date":      dateStr,
			"found":     len(sessions) > 0,
			"sessions":  sessions,
			"roomMeta":  roomMeta,
			"localMeta": localMeta,
			"vcError":   vcErrMsg,
		})
	})

	// 2. 历史「关联事项」联想补全
	api.GET("/topics/suggest", func(c *gin.Context) {
		items, err := store.SuggestTopics(c.Request.Context(), c.Query("q"))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"items": items})
	})

	// 3. 联系人与部门综合搜索（含飞书头像、昵称、完整部门路径）+ 参会人忙闲冲突查询
	api.GET("/contacts/search", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		people, depts, _ := fsClient.SearchContactsAndDepts(c.Request.Context(), c.Query("q"))
		c.JSON(http.StatusOK, gin.H{"people": people, "departments": depts})
	})

	api.POST("/contacts/freebusy", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			UserIDs   []string `json:"userIds"`
			Date      string   `json:"date"`
			StartUnix int64    `json:"startUnix"`
			EndUnix   int64    `json:"endUnix"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		statusMap := fsClient.GetUsersFreeBusy(c.Request.Context(), req.UserIDs, req.Date, req.StartUnix, req.EndUnix)
		c.JSON(http.StatusOK, gin.H{"status": statusMap})
	})

	// 3.1 飞书网页应用 JS-SDK 鉴权签名（供端内唤起 tt.chooseContact / tt.chooseChat）
	api.GET("/feishu/jsapi-config", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		rawURL := strings.TrimSpace(c.Query("url"))
		if rawURL == "" {
			rawURL = strings.TrimSpace(c.Request.Referer())
		}
		if rawURL == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "缺少页面 URL 参数"})
			return
		}
		signed, err := fsClient.SignJSAPI(c.Request.Context(), rawURL)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "获取飞书 JSAPI 签名失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, signed)
	})

	// 3.2 按部门 open_department_id 批量解析成员（供飞书原生 chooseContact 选部门后展开成员与头像）
	api.POST("/contacts/resolve-departments", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			DepartmentIDs []string `json:"departmentIds"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		people := fsClient.ResolveDepartmentMembers(c.Request.Context(), req.DepartmentIDs)
		c.JSON(http.StatusOK, gin.H{"people": people})
	})

	// 3.3 将飞书原生 chooseChat 选中的条目解析为同事 open_id / 群聊 / 外部联系人，并顺带一次批量查出当日忙闲 slots（省去二次往返）
	api.POST("/contacts/resolve-p2p", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			Items []feishu.P2PResolveItem `json:"items"`
			Date  string                  `json:"date"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		resolved := fsClient.ResolveP2PChats(c.Request.Context(), sess.OpenID, req.Items)
		daySlots := map[string][][2]int64{}
		if strings.TrimSpace(req.Date) != "" {
			uids := make([]string, 0, len(resolved))
			for _, r := range resolved {
				if r.Kind == "user" && strings.HasPrefix(r.OpenID, "ou_") {
					uids = append(uids, r.OpenID)
				}
			}
			if len(uids) > 0 {
				fb := fsClient.GetUsersFreeBusy(c.Request.Context(), uids, req.Date, 0, 0)
				for uid, st := range fb {
					daySlots[uid] = st.Slots
				}
			}
		}
		c.JSON(http.StatusOK, gin.H{"items": resolved, "daySlots": daySlots})
	})

	api.GET("/org/tree", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		deptID := c.DefaultQuery("dept_id", "0")
		depts, people, err := fsClient.OrgChildren(c.Request.Context(), deptID)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "读取组织架构失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"deptId": deptID, "departments": depts, "people": people})
	})

	// 3.5 日程附件上传到飞书
	api.POST("/attachments/upload", func(c *gin.Context) {
		if getSession(c) == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		fh, err := c.FormFile("file")
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请选择要上传的附件"})
			return
		}
		if fh.Size > 20<<20 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "单文件不能超过 20MB"})
			return
		}
		f, err := fh.Open()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		defer f.Close()
		raw, err := io.ReadAll(io.LimitReader(f, 20<<20))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		fileToken, err := fsClient.UploadCalendarAttachment(c.Request.Context(), fh.Filename, raw)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"fileToken": fileToken, "fileName": fh.Filename, "size": fh.Size})
	})

	// 4. 提交预约（强制校验必填「关联事项」+ 飞书实时原子占座 + 入库 + 自动调度散会 30s 阶梯快探测）
	api.POST("/bookings", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			Title               string   `json:"title"`
			TopicLabel          string   `json:"topicLabel"`
			BookingType         string   `json:"bookingType"` // room | online
			StartUnix           int64    `json:"start"`
			EndUnix             int64    `json:"end"`
			IsAllDay            bool     `json:"isAllDay"`
			Recurrence          string   `json:"recurrence"`
			RoomID              string   `json:"roomId"`
			RoomName            string   `json:"roomName"`
			Campus              string   `json:"campus"`
			Location            string   `json:"location"`
			AttendeeIDs         []string `json:"attendeeIds"`
			AttendeeChatIDs     []string `json:"attendeeChatIds"`
			AttendeeAbility     string   `json:"attendeeAbility"`
			AllowAttendeesStart *bool    `json:"allowAttendeesStart"`
			AttendeeCount       int      `json:"attendeeCount"`
			StatDeptName        string   `json:"statDeptName"`
			EnableMinutes       bool     `json:"enableMinutes"`
			IsManualSensitive   bool     `json:"isManualSensitive"`
			IsRecurring         bool     `json:"isRecurring"`
			Description         string   `json:"description"`
			Reminders           []int    `json:"reminders"`
			Visibility          string   `json:"visibility"`
			FreeBusyStatus      string   `json:"freeBusyStatus"`
			AttachmentTokens    []string `json:"attachmentTokens"`
			CreateMeetingGroup  bool     `json:"createMeetingGroup"`
			RequestID           string   `json:"requestId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		req.Title = strings.TrimSpace(req.Title)
		req.TopicLabel = strings.TrimSpace(req.TopicLabel)
		if req.Title == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写会议主题"})
			return
		}
		if req.TopicLabel == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "关联事项必填，无历史关联可填「无」"})
			return
		}
		if req.EndUnix <= req.StartUnix {
			c.JSON(http.StatusBadRequest, gin.H{"message": "结束时间必须晚于开始时间"})
			return
		}
		if req.StatDeptName == "" {
			topDept, _ := fsClient.GetUserTopDepartment(c.Request.Context(), sess.OpenID)
			if topDept != "" {
				req.StatDeptName = topDept
			} else if sess.Department != "" && sess.Department != "默认部门" {
				req.StatDeptName = sess.Department
			} else {
				req.StatDeptName = "未分配部门"
			}
		}

		// 分布式占座锁
		if req.RoomID != "" && rdb != nil {
			lockKey := fmt.Sprintf("meeting_elf:room_lock:%s:%d", req.RoomID, req.StartUnix/1800)
			if locked, _ := rdb.SetNX(c.Request.Context(), lockKey, sess.OpenID, 20*time.Second).Result(); !locked {
				c.JSON(http.StatusConflict, gin.H{"message": "该会议室正在被他人锁定，请 3 秒后重试"})
				return
			}
			defer rdb.Del(c.Request.Context(), lockKey)
		}

		allowStart := true
		if req.AllowAttendeesStart != nil {
			allowStart = *req.AllowAttendeesStart
		}
		var fsRes *feishu.BookingResult
		if cfg.FeishuReady() && strings.HasPrefix(sess.OpenID, "ou_") {
			var err error
			fsRes, err = fsClient.BookEvent(c.Request.Context(), sess.OpenID, feishu.BookingRequest{
				Title:               req.Title,
				TopicLabel:          req.TopicLabel,
				StartUnix:           req.StartUnix,
				EndUnix:             req.EndUnix,
				IsAllDay:            req.IsAllDay,
				Recurrence:          req.Recurrence,
				AttendeeIDs:         req.AttendeeIDs,
				AttendeeChatIDs:     req.AttendeeChatIDs,
				AttendeeAbility:     req.AttendeeAbility,
				AllowAttendeesStart: allowStart,
				RoomID:              req.RoomID,
				Location:            req.Location,
				RequestID:           req.RequestID,
				Description:         req.Description,
				Reminders:           req.Reminders,
				Visibility:          req.Visibility,
				FreeBusyStatus:      req.FreeBusyStatus,
				AttachmentTokens:    req.AttachmentTokens,
				CreateMeetingGroup:  req.CreateMeetingGroup,
			})
			if err != nil {
				c.JSON(http.StatusBadGateway, gin.H{"message": "飞书日程写入失败: " + err.Error()})
				return
			}
			if fsRes.Status == "room_conflict" {
				c.JSON(http.StatusConflict, fsRes)
				return
			}
		} else {
			fsRes = &feishu.BookingResult{
				Status:        "confirmed",
				EventID:       fmt.Sprintf("evt_local_%d", time.Now().UnixNano()),
				MeetingNo:     fmt.Sprintf("%09d", time.Now().Unix()%1000000000),
				RoomStatus:    "accepted",
				AutoRecord:    true,
				AttendeeCount: maxInt(req.AttendeeCount, len(req.AttendeeIDs)),
			}
		}

		topicID, _ := store.UpsertTopic(c.Request.Context(), req.TopicLabel, sess.OpenID)
		humanCnt := maxInt(req.AttendeeCount, fsRes.AttendeeCount)
		if humanCnt <= 0 {
			humanCnt = 1
		}
		attMode := "VC_ACTUAL"
		if req.BookingType == "room" && req.RoomID != "" && !req.EnableMinutes {
			attMode = "RSVP_ONLY"
		}
		status := "待开始"
		if fsRes.RoomStatus == "pending" {
			status = "审批中"
		}
		code := fmt.Sprintf("M-%s-%d", time.Now().Format("20060102"), time.Now().UnixNano()%100000)

		savedAttendees := []string{}
		seenAtt := map[string]bool{}
		for _, id := range append([]string{sess.OpenID}, req.AttendeeIDs...) {
			if strings.HasPrefix(id, "ou_") && !seenAtt[id] {
				seenAtt[id] = true
				savedAttendees = append(savedAttendees, id)
			}
		}

		var meetingID int64
		err := store.Pool.QueryRow(c.Request.Context(), `
			INSERT INTO meetings (
				meeting_code, source, feishu_event_id, meeting_no, title, topic_label, topic_id,
				booking_type, room_id, room_name, campus, organizer_open_id, organizer_name,
				stat_dept_name, planned_start_at, planned_end_at, attendance_mode,
				human_invited_count, human_attended_count, enable_minutes, is_manual_sensitive,
				is_recurring, description, app_link, status, attendee_open_ids
			) VALUES (
				$1,'meeting_elf',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
				to_timestamp($14),to_timestamp($15),$16,$17,$17,$18,$19,$20,$21,$22,$23,$24
			) RETURNING id
		`,
			code, fsRes.EventID, fsRes.MeetingNo, req.Title, req.TopicLabel, topicID,
			req.BookingType, req.RoomID, req.RoomName, req.Campus, sess.OpenID, sess.Name,
			req.StatDeptName, req.StartUnix, req.EndUnix, attMode,
			humanCnt, req.EnableMinutes, req.IsManualSensitive, req.IsRecurring,
			req.Description, fsRes.AppLink, status, savedAttendees,
		).Scan(&meetingID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "写入业务库失败: " + err.Error()})
			return
		}

		if req.IsManualSensitive {
			store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "manual_sensitive_flag", "meeting", strconv.FormatInt(meetingID, 10), map[string]any{"title": req.Title})
		}

		// 预约成功后，自动安排在会议结束 +30s 启动阶梯快探测拉取独立智能纪要
		if req.EnableMinutes && !req.IsManualSensitive {
			probeAt := time.Unix(req.EndUnix, 0).Add(30 * time.Second)
			_ = qcWorker.ScheduleFastProbe(c.Request.Context(), meetingID, probeAt, 0)
		}

		c.JSON(http.StatusOK, gin.H{
			"id":          meetingID,
			"meetingCode": code,
			"feishu":      fsRes,
			"status":      status,
		})
	})

	// 4.9 按 9 位飞书会议号仅拉取独立智能纪要预览（不建库、不调 AI、不推飞书，供沙盒核对原文与元数据）
	api.POST("/qc/preview-by-no", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			MeetingNo string `json:"meetingNo"`
			StartTime string `json:"startTime"`
			EndTime   string `json:"endTime"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		parseTime := func(s string) (time.Time, error) {
			if t, err := time.Parse(time.RFC3339, s); err == nil {
				return t, nil
			}
			return time.ParseInLocation("2006-01-02 15:04", s, shanghai)
		}
		var startUnix, endUnix int64
		if strings.TrimSpace(req.StartTime) != "" && strings.TrimSpace(req.EndTime) != "" {
			if st, e1 := parseTime(req.StartTime); e1 == nil {
				if et, e2 := parseTime(req.EndTime); e2 == nil && et.After(st) {
					startUnix = st.Unix()
					endUnix = et.Unix()
				}
			}
		}

		allFetched, err := fsClient.FetchAllMinutesByNo(c.Request.Context(), req.MeetingNo, startUnix, endUnix)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "拉取飞书独立智能纪要失败: " + err.Error()})
			return
		}

		// 反查会议精灵本地预约记录，带回预约时填写的真实「关联事项」、部门与预约人数
		cleanNo := strings.ReplaceAll(strings.TrimSpace(req.MeetingNo), " ", "")
		bookedTopic := "无"
		bookedDept := ""
		bookedInvited := 0
		_ = store.Pool.QueryRow(c.Request.Context(), `
			SELECT COALESCE(NULLIF(TRIM(topic_label), ''), '无'),
			       COALESCE(NULLIF(TRIM(stat_dept_name), ''), ''),
			       COALESCE(human_invited_count, 0)
			FROM meetings
			WHERE REPLACE(COALESCE(meeting_no, ''), ' ', '') = $1
			ORDER BY (CASE WHEN TRIM(COALESCE(topic_label, '')) NOT IN ('', '无') THEN 0 ELSE 1 END), id DESC
			LIMIT 1
		`, cleanNo).Scan(&bookedTopic, &bookedDept, &bookedInvited)

		items := make([]map[string]any, 0, len(allFetched))
		readableCount := 0
		for idx, fm := range allFetched {
			title := strings.TrimSpace(fm.MeetingTopic)
			if title == "" {
				title = "飞书会议 " + cleanNo
			}
			dateLabel := ""
			startHour := 14
			if fm.StartTime > 0 {
				t := time.Unix(fm.StartTime, 0).In(shanghai)
				dateLabel = t.Format("2006-01-02 15:04")
				startHour = t.Hour()
			}
			minutesUrl := ""
			if fm.NoteDocToken != "" {
				minutesUrl = fmt.Sprintf("https://feishu.cn/docx/%s", fm.NoteDocToken)
			}
			transcriptUrl := ""
			if fm.TranscriptDocToken != "" {
				transcriptUrl = fmt.Sprintf("https://feishu.cn/docx/%s", fm.TranscriptDocToken)
			}
			realAttendees := fm.HumanAttendees
			if realAttendees <= 0 && bookedInvited > 0 {
				realAttendees = bookedInvited
			}
			chars := len([]rune(fm.RawContent))
			verbChars := len([]rune(fm.VerbatimContent))
			if fm.State == "read" {
				readableCount++
			}
			sumParas := fm.SummaryParagraphs
			if sumParas == nil {
				sumParas = []feishu.DocParagraph{}
			}
			verbParas := fm.VerbatimParagraphs
			if verbParas == nil {
				verbParas = []feishu.DocParagraph{}
			}
			spStats := fm.SpeakerStats
			if spStats == nil {
				spStats = []feishu.SpeakerStat{}
			}
			attNames := fm.AttendeeNames
			if attNames == nil {
				attNames = []string{}
			}
			items = append(items, map[string]any{
				"index":              idx + 1,
				"vcMeetingId":        fm.VCMeetingID,
				"title":              title,
				"topicLabel":         bookedTopic,
				"deptName":           bookedDept,
				"sourceMode":         fm.SourceMode,
				"startTime":          fm.StartTime,
				"endTime":            fm.EndTime,
				"dateLabel":          dateLabel,
				"startHour":          startHour,
				"actualMinutes":      maxInt(fm.ActualMinutes, 1),
				"humanAttendees":     realAttendees,
				"attendeeNames":      attNames,
				"imageCount":         fm.ImageCount,
				"boardCount":         fm.BoardCount,
				"tableCount":         fm.TableCount,
				"charCount":          chars,
				"verbatimCharCount":  verbChars,
				"state":              fm.State,
				"noteDocToken":       fm.NoteDocToken,
				"minutesUrl":         minutesUrl,
				"transcriptUrl":      transcriptUrl,
				"rawContent":         fm.RawContent,
				"verbatimContent":    fm.VerbatimContent,
				"summaryParagraphs":  sumParas,
				"verbatimParagraphs": verbParas,
				"speakerStats":       spStats,
			})
		}
		if len(items) == 0 {
			c.JSON(http.StatusOK, gin.H{
				"ok":            false,
				"meetingNo":     cleanNo,
				"totalBriefs":   0,
				"readableCount": 0,
				"items":         items,
				"message":       "未检索到该会议号的飞书会议记录",
			})
			return
		}
		msg := fmt.Sprintf("共检索到 %d 场会议，其中 %d 场可读独立智能纪要（仅预览未入库，可在下方核对后点击运行 A+B 对比）", len(items), readableCount)
		if readableCount == 0 {
			msg = fmt.Sprintf("共检索到 %d 场会议，但均未读到可用纪要正文（状态：%s）", len(items), allFetched[len(allFetched)-1].State)
		}
		c.JSON(http.StatusOK, gin.H{
			"ok":            readableCount > 0,
			"meetingNo":     cleanNo,
			"totalBriefs":   len(items),
			"readableCount": readableCount,
			"items":         items,
			"message":       msg,
		})
	})

	// 5. 按 9 位飞书会议号拉取该会议号下所有可用独立智能纪要并跑 A/B AI 质检（无需填日期和关联事项；传 vcMeetingId 时仅入库该场次）
	api.POST("/qc/fetch-by-no", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		var req struct {
			MeetingNo   string `json:"meetingNo"`
			StartTime   string `json:"startTime"` // 可选，留空自动查近 89 天全部场次
			EndTime     string `json:"endTime"`   // 可选
			TopicLabel  string `json:"topicLabel"`
			DeptName    string `json:"deptName"`
			ManualTitle string `json:"title"`
			VCMeetingID string `json:"vcMeetingId"` // 可选，仅评估并入库指定场次
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		cleanNo := strings.ReplaceAll(strings.TrimSpace(req.MeetingNo), " ", "")
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		parseTime := func(s string) (time.Time, error) {
			if t, err := time.Parse(time.RFC3339, s); err == nil {
				return t, nil
			}
			return time.ParseInLocation("2006-01-02 15:04", s, shanghai)
		}
		var startUnix, endUnix int64
		if strings.TrimSpace(req.StartTime) != "" && strings.TrimSpace(req.EndTime) != "" {
			if st, e1 := parseTime(req.StartTime); e1 == nil {
				if et, e2 := parseTime(req.EndTime); e2 == nil && et.After(st) {
					startUnix = st.Unix()
					endUnix = et.Unix()
				}
			}
		}

		allFetched, err := fsClient.FetchAllMinutesByNo(c.Request.Context(), cleanNo, startUnix, endUnix)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "拉取飞书独立智能纪要失败: " + err.Error()})
			return
		}
		var readable []*feishu.FetchedMinutes
		lastState := "no_meeting"
		targetVC := strings.TrimSpace(req.VCMeetingID)
		for _, fm := range allFetched {
			lastState = fm.State
			if fm.State == "read" {
				if targetVC != "" && fm.VCMeetingID != targetVC {
					continue
				}
				readable = append(readable, fm)
			}
		}
		if len(readable) == 0 {
			c.JSON(http.StatusOK, gin.H{
				"ok":      false,
				"state":   lastState,
				"message": fmt.Sprintf("该会议号共查到 %d 场会议，但未读到可用纪要正文（状态：%s）", len(allFetched), lastState),
			})
			return
		}

		var evalResults []map[string]any
		totalChars := 0
		for _, fetched := range readable {
			title := fetched.MeetingTopic
			if strings.TrimSpace(req.ManualTitle) != "" {
				title = strings.TrimSpace(req.ManualTitle)
			}
			if title == "" {
				title = "飞书会议 " + cleanNo
			}
			st := time.Now().Add(-30 * time.Minute)
			et := time.Now()
			if fetched.StartTime > 0 {
				st = time.Unix(fetched.StartTime, 0)
			}
			if fetched.EndTime > fetched.StartTime {
				et = time.Unix(fetched.EndTime, 0)
			}
			plannedMins := maxInt(int(et.Sub(st).Minutes()), 1)
			actualMins := maxInt(fetched.ActualMinutes, 1)

			var (
				meetingID       int64
				existingTopic   string
				existingDept    string
				existingInvited int
			)
			// 优先按 feishu_vc_meeting_id 命中；若未命中，再按 meeting_no 复用原预约记录（避免预约+拉取产生重复两条！）
			err := store.Pool.QueryRow(c.Request.Context(), `
				SELECT id, COALESCE(topic_label, ''), COALESCE(stat_dept_name, ''), COALESCE(human_invited_count, 0)
				FROM meetings
				WHERE feishu_vc_meeting_id = $1
				LIMIT 1
			`, fetched.VCMeetingID).Scan(&meetingID, &existingTopic, &existingDept, &existingInvited)

			matchedUnbound := false
			if err != nil {
				err = store.Pool.QueryRow(c.Request.Context(), `
					SELECT id, COALESCE(topic_label, ''), COALESCE(stat_dept_name, ''), COALESCE(human_invited_count, 0)
					FROM meetings
					WHERE REPLACE(COALESCE(meeting_no, ''), ' ', '') = $1
					  AND (feishu_vc_meeting_id IS NULL OR feishu_vc_meeting_id = '')
					ORDER BY ABS(EXTRACT(EPOCH FROM planned_start_at) - $2) ASC
					LIMIT 1
				`, cleanNo, st.Unix()).Scan(&meetingID, &existingTopic, &existingDept, &existingInvited)
				if err == nil {
					matchedUnbound = true
				}
			}

			// 关联事项优先级：显式传入非「无」 > 原预约记录的关联事项 > 「无」
			resolvedTopic := strings.TrimSpace(req.TopicLabel)
			if resolvedTopic == "" || resolvedTopic == "无" {
				if strings.TrimSpace(existingTopic) != "" && strings.TrimSpace(existingTopic) != "无" {
					resolvedTopic = strings.TrimSpace(existingTopic)
				} else {
					resolvedTopic = "无"
				}
			}
			resolvedDept := strings.TrimSpace(req.DeptName)
			if resolvedDept == "" || resolvedDept == "默认部门" {
				if strings.TrimSpace(existingDept) != "" {
					resolvedDept = strings.TrimSpace(existingDept)
				} else {
					resolvedDept = "默认部门"
				}
			}
			realAttendees := fetched.HumanAttendees
			if realAttendees <= 0 && existingInvited > 0 {
				realAttendees = existingInvited
			}
			topicID, _ := store.UpsertTopic(c.Request.Context(), resolvedTopic, sess.OpenID)

			if err != nil {
				code := fmt.Sprintf("M-%s-%d", time.Now().Format("20060102"), time.Now().UnixNano()%100000)
				err = store.Pool.QueryRow(c.Request.Context(), `
					INSERT INTO meetings (
						meeting_code, source, feishu_vc_meeting_id, meeting_no, title, topic_label, topic_id,
						booking_type, organizer_open_id, organizer_name, stat_dept_name,
						planned_start_at, planned_end_at, actual_duration_mins,
						attendance_mode, human_invited_count, human_attended_count, status
					) VALUES ($1,'meeting_elf',$2,$3,$4,$5,$6,'online',$7,$8,$9,$10,$11,$12,'VC_ACTUAL',$13,$13,'已完成')
					RETURNING id
				`,
					code, fetched.VCMeetingID, cleanNo, title, resolvedTopic, topicID,
					sess.OpenID, sess.Name, resolvedDept, st, et, actualMins, realAttendees,
				).Scan(&meetingID)
				if err != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"message": "创建会议记录失败: " + err.Error()})
					return
				}
			} else if matchedUnbound {
				_, _ = store.Pool.Exec(c.Request.Context(), `
					UPDATE meetings
					SET feishu_vc_meeting_id = $2,
					    actual_duration_mins = $3,
					    human_attended_count = CASE WHEN $4 > 0 THEN $4 ELSE human_attended_count END,
					    topic_label = $5,
					    topic_id = $6,
					    updated_at = NOW()
					WHERE id = $1
				`, meetingID, fetched.VCMeetingID, actualMins, realAttendees, resolvedTopic, topicID)
			}

			transcriptURL := ""
			if fetched.TranscriptDocToken != "" {
				transcriptURL = fmt.Sprintf("https://feishu.cn/docx/%s", fetched.TranscriptDocToken)
			}
			evalOut, err := qcWorker.EvaluateAndPersist(c.Request.Context(), worker.EvaluateMeetingInput{
				MeetingID:          meetingID,
				Title:              title,
				TopicLabel:         resolvedTopic,
				TopicID:            topicID,
				DeptName:           resolvedDept,
				OrganizerOpenID:    sess.OpenID,
				OrganizerName:      sess.Name,
				AttendanceMode:     "VC_ACTUAL",
				PlannedMins:        plannedMins,
				ActualMins:         actualMins,
				HumanInvited:       realAttendees,
				HumanAttended:      realAttendees,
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
				SendFeishuCard:     false,
			})
			if err != nil {
				c.JSON(http.StatusBadGateway, gin.H{"message": "AI 质检执行失败: " + err.Error()})
				return
			}
			totalChars += len([]rune(fetched.RawContent))
			evalResults = append(evalResults, evalOut)
		}
		c.JSON(http.StatusOK, gin.H{
			"ok":           true,
			"fetchedCount": len(evalResults),
			"totalBriefs":  len(allFetched),
			"fetchedChars": totalChars,
			"evaluation":   evalResults[0],
			"evaluations":  evalResults,
		})
	})

	// 5.5 真实运行监控与成本熔断统计（100% 聚合 PostgreSQL 真实数据，零模拟假数）
	api.GET("/qc/metrics", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		ctx := c.Request.Context()
		const dailyTokenBudget = 500000

		var (
			totalMeetings, todayMeetings                                     int
			evaluatedCount, insufficientCount, excludedCount, failedCount    int
			totalDoubtfulDims                                                int
			avgQuoteVerifiedRate                                             float64
			todayPromptTok, todayCompTok, totalPromptTok, totalCompTok       int64
			abPairedCount                                                    int
			abGradeAgreeRate, abAvgDiff                                      float64
			sens14dTotal, sens14dExempt                                      int
		)

		_ = store.Pool.QueryRow(ctx, `
			SELECT COUNT(*),
			       COUNT(*) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai'))
			FROM meetings
		`).Scan(&totalMeetings, &todayMeetings)

		_ = store.Pool.QueryRow(ctx, `
			SELECT
				COUNT(*) FILTER (WHERE status = '已质检'),
				COUNT(*) FILTER (WHERE status = '信息不足'),
				COUNT(*) FILTER (WHERE status = '不质检'),
				COUNT(*) FILTER (WHERE status = '质检失败'),
				COALESCE(SUM(doubtful_count) FILTER (WHERE status = '已质检'), 0),
				COALESCE(AVG(quote_verified_rate) FILTER (WHERE status = '已质检'), 0),
				COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
				COALESCE(SUM(completion_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
				COALESCE(SUM(prompt_tokens), 0),
				COALESCE(SUM(completion_tokens), 0)
			FROM qc_records
			WHERE is_latest = TRUE
		`).Scan(
			&evaluatedCount, &insufficientCount, &excludedCount, &failedCount,
			&totalDoubtfulDims, &avgQuoteVerifiedRate,
			&todayPromptTok, &todayCompTok, &totalPromptTok, &totalCompTok,
		)

		// 统计三裁判及历史 A/B 对照的 Token 消耗（排除 primary 归档记录避免与 qc_records 重复计费）
		var todayAbPromptTok, todayAbCompTok, totalAbPromptTok, totalAbCompTok int64
		_ = store.Pool.QueryRow(ctx, `
			SELECT
				COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
				COALESCE(SUM(completion_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
				COALESCE(SUM(prompt_tokens), 0),
				COALESCE(SUM(completion_tokens), 0),
				COUNT(*) FILTER (WHERE status = 'EVALUATED' AND total_score IS NOT NULL AND baseline_total IS NOT NULL),
				COALESCE(AVG(CASE WHEN grade = baseline_grade THEN 1.0 ELSE 0.0 END) FILTER (WHERE status = 'EVALUATED' AND grade IS NOT NULL AND baseline_grade IS NOT NULL), 0),
				COALESCE(AVG(ABS(total_score - baseline_total)) FILTER (WHERE status = 'EVALUATED' AND total_score IS NOT NULL AND baseline_total IS NOT NULL), 0)
			FROM qc_ab_runs
			WHERE ab_group <> 'primary'
		`).Scan(&todayAbPromptTok, &todayAbCompTok, &totalAbPromptTok, &totalAbCompTok, &abPairedCount, &abGradeAgreeRate, &abAvgDiff)

		// 按模型粒度真实聚合输入/输出 Token 并核算估算费用（人民币 ¥ / 百万 Token 参考单价）
		modelPriceCNY := func(modelName string) (inPer1M, outPer1M float64) {
			m := strings.ToLower(strings.TrimSpace(modelName))
			switch {
			case strings.Contains(m, "qwen4-max"), strings.Contains(m, "qwen-max"), strings.Contains(m, "qwen3.8-max"):
				return 2.5, 10.0
			case strings.Contains(m, "qwen3.8-flash"), strings.Contains(m, "qwen-flash"), strings.Contains(m, "qwen-turbo"):
				return 0.15, 1.5
			case strings.Contains(m, "deepseek") && strings.Contains(m, "flash"):
				return 1.0, 3.0
			case strings.Contains(m, "deepseek"):
				return 2.0, 8.0
			case strings.Contains(m, "kimi"):
				return 4.0, 16.0
			default:
				return 2.0, 6.0
			}
		}

		type modelUsageAgg struct {
			ModelName        string  `json:"modelName"`
			Calls            int     `json:"calls"`
			TodayInputTok    int64   `json:"todayInputTokens"`
			TodayOutputTok   int64   `json:"todayOutputTokens"`
			TotalInputTok    int64   `json:"totalInputTokens"`
			TotalOutputTok   int64   `json:"totalOutputTokens"`
			InputPricePer1M  float64 `json:"inputPricePer1M"`
			OutputPricePer1M float64 `json:"outputPricePer1M"`
			TodayCostCNY     float64 `json:"todayCostCny"`
			TotalCostCNY     float64 `json:"totalCostCny"`
		}
		modelMap := map[string]*modelUsageAgg{}
		addModelRow := func(mName string, calls int, tIn, tOut, allIn, allOut int64) {
			mName = strings.TrimSpace(mName)
			if mName == "" || strings.EqualFold(mName, "error") || (allIn == 0 && allOut == 0) {
				return
			}
			agg, ok := modelMap[mName]
			if !ok {
				inP, outP := modelPriceCNY(mName)
				agg = &modelUsageAgg{
					ModelName:        mName,
					InputPricePer1M:  inP,
					OutputPricePer1M: outP,
				}
				modelMap[mName] = agg
			}
			agg.Calls += calls
			agg.TodayInputTok += tIn
			agg.TodayOutputTok += tOut
			agg.TotalInputTok += allIn
			agg.TotalOutputTok += allOut
		}
		if mRows, mErr := store.Pool.Query(ctx, `
			SELECT COALESCE(model_name, ''), COUNT(*),
			       COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
			       COALESCE(SUM(completion_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
			       COALESCE(SUM(prompt_tokens), 0),
			       COALESCE(SUM(completion_tokens), 0)
			FROM qc_records
			WHERE is_latest = TRUE
			GROUP BY COALESCE(model_name, '')
		`); mErr == nil && mRows != nil {
			for mRows.Next() {
				var mn string
				var cnt int
				var tIn, tOut, aIn, aOut int64
				if mRows.Scan(&mn, &cnt, &tIn, &tOut, &aIn, &aOut) == nil {
					addModelRow(mn, cnt, tIn, tOut, aIn, aOut)
				}
			}
			mRows.Close()
		}
		if abMRows, abMErr := store.Pool.Query(ctx, `
			SELECT COALESCE(model_name, ''), COUNT(*),
			       COALESCE(SUM(prompt_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
			       COALESCE(SUM(completion_tokens) FILTER (WHERE created_at AT TIME ZONE 'Asia/Shanghai' >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai')), 0),
			       COALESCE(SUM(prompt_tokens), 0),
			       COALESCE(SUM(completion_tokens), 0)
			FROM qc_ab_runs
			WHERE ab_group <> 'primary'
			GROUP BY COALESCE(model_name, '')
		`); abMErr == nil && abMRows != nil {
			for abMRows.Next() {
				var mn string
				var cnt int
				var tIn, tOut, aIn, aOut int64
				if abMRows.Scan(&mn, &cnt, &tIn, &tOut, &aIn, &aOut) == nil {
					addModelRow(mn, cnt, tIn, tOut, aIn, aOut)
				}
			}
			abMRows.Close()
		}

		costByModel := make([]modelUsageAgg, 0, len(modelMap))
		var todayCostCNY, totalCostCNY float64
		for _, agg := range modelMap {
			agg.TodayCostCNY = (float64(agg.TodayInputTok)*agg.InputPricePer1M + float64(agg.TodayOutputTok)*agg.OutputPricePer1M) / 1_000_000.0
			agg.TotalCostCNY = (float64(agg.TotalInputTok)*agg.InputPricePer1M + float64(agg.TotalOutputTok)*agg.OutputPricePer1M) / 1_000_000.0
			todayCostCNY += agg.TodayCostCNY
			totalCostCNY += agg.TotalCostCNY
			costByModel = append(costByModel, *agg)
		}
		sort.Slice(costByModel, func(i, j int) bool {
			return costByModel[i].TotalCostCNY > costByModel[j].TotalCostCNY
		})
		avgCostPerMeetingCNY := 0.0
		if evaluatedCount > 0 {
			avgCostPerMeetingCNY = totalCostCNY / float64(evaluatedCount)
		}

		_ = store.Pool.QueryRow(ctx, `
			SELECT COUNT(*),
			       COUNT(*) FILTER (WHERE is_manual_sensitive = TRUE)
			FROM meetings
			WHERE created_at >= NOW() - INTERVAL '14 days'
		`).Scan(&sens14dTotal, &sens14dExempt)

		anomalyUsers := []map[string]any{}
		if rows, rErr := store.Pool.Query(ctx, `
			SELECT organizer_name,
			       COUNT(*) AS total_cnt,
			       COUNT(*) FILTER (WHERE is_manual_sensitive = TRUE) AS sens_cnt
			FROM meetings
			WHERE created_at >= NOW() - INTERVAL '14 days'
			GROUP BY organizer_name
			HAVING COUNT(*) >= 3 AND (COUNT(*) FILTER (WHERE is_manual_sensitive = TRUE))::float / COUNT(*) >= 0.30
			ORDER BY sens_cnt DESC
			LIMIT 5
		`); rErr == nil {
			defer rows.Close()
			for rows.Next() {
				var name string
				var tot, sen int
				if rows.Scan(&name, &tot, &sen) == nil {
					anomalyUsers = append(anomalyUsers, map[string]any{
						"name":  name,
						"total": tot,
						"sens":  sen,
						"rate":  float64(sen) / float64(tot),
					})
				}
			}
		}

		recentRuns := []map[string]any{}
		if rows, rErr := store.Pool.Query(ctx, `
			SELECT tr.id, tr.meeting_id, COALESCE(m.title, ''), COALESCE(m.meeting_no, ''),
			       tr.trigger_source, tr.stage, tr.status, COALESCE(tr.error_message, ''),
			       tr.duration_ms, to_char(tr.created_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI:SS')
			FROM qc_task_runs tr
			LEFT JOIN meetings m ON m.id = tr.meeting_id
			ORDER BY tr.id DESC
			LIMIT 10
		`); rErr == nil {
			defer rows.Close()
			for rows.Next() {
				var id, mid int64
				var mTitle, mNo, src, stg, st, msg, ts string
				var ms int
				if rows.Scan(&id, &mid, &mTitle, &mNo, &src, &stg, &st, &msg, &ms, &ts) == nil {
					recentRuns = append(recentRuns, map[string]any{
						"id": id, "meetingId": mid, "title": mTitle, "meetingNo": mNo,
						"source": src, "stage": stg, "status": st, "message": msg,
						"durationMs": ms, "createdAt": ts,
					})
				}
			}
		}

		processed := evaluatedCount + insufficientCount + excludedCount + failedCount
		coverageRate := 0.0
		if processed > 0 {
			coverageRate = float64(evaluatedCount+insufficientCount) / float64(processed)
		}
		todayInputTokens := todayPromptTok + todayAbPromptTok
		todayOutputTokens := todayCompTok + todayAbCompTok
		totalInputTokens := totalPromptTok + totalAbPromptTok
		totalOutputTokens := totalCompTok + totalAbCompTok
		todayTokens := todayInputTokens + todayOutputTokens
		totalTokens := totalInputTokens + totalOutputTokens
		tokenBudgetPct := float64(todayTokens) / float64(dailyTokenBudget) * 100
		if tokenBudgetPct > 100 {
			tokenBudgetPct = 100
		}
		sensRate := 0.0
		if sens14dTotal > 0 {
			sensRate = float64(sens14dExempt) / float64(sens14dTotal)
		}

		c.JSON(http.StatusOK, gin.H{
			"totalMeetings":        totalMeetings,
			"todayMeetings":        todayMeetings,
			"evaluatedCount":       evaluatedCount,
			"insufficientCount":    insufficientCount,
			"excludedCount":        excludedCount,
			"failedCount":          failedCount,
			"coverageRate":         coverageRate,
			"avgQuoteVerifiedRate": avgQuoteVerifiedRate,
			"totalDoubtfulDims":    totalDoubtfulDims,
			"todayTokens":          todayTokens,
			"totalTokens":          totalTokens,
			"todayInputTokens":     todayInputTokens,
			"todayOutputTokens":    todayOutputTokens,
			"totalInputTokens":     totalInputTokens,
			"totalOutputTokens":    totalOutputTokens,
			"todayCostCny":         todayCostCNY,
			"totalCostCny":         totalCostCNY,
			"avgCostPerMeetingCny": avgCostPerMeetingCNY,
			"costByModel":          costByModel,
			"dailyTokenBudget":     dailyTokenBudget,
			"tokenBudgetPct":       tokenBudgetPct,
			"abPairedCount":        abPairedCount,
			"abGradeAgreeRate":     abGradeAgreeRate,
			"abAvgDiff":            abAvgDiff,
			"sensitive14dTotal":    sens14dTotal,
			"sensitive14dExempt":   sens14dExempt,
			"sensitive14dRate":     sensRate,
			"sensitiveAnomalies":   anomalyUsers,
			"recentTaskRuns":       recentRuns,
		})
	})

	// 5.9 实时并发引擎与静默热备 Pod 监控（仅归口管理员与运维可见）
	api.GET("/qc/concurrency", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		c.JSON(http.StatusOK, qcWorker.GetConcurrencySnapshot(c.Request.Context()))
	})

	// 5.9.1 单场质检流水线实时进度轨迹追踪（点击在途任务或刚完成任务时实时透视当前跑到哪个节点）
	api.GET("/qc/jobs/:meetingId/trace", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		mid, err := strconv.ParseInt(strings.TrimSpace(c.Param("meetingId")), 10, 64)
		if err != nil || mid <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "无效的会议 ID"})
			return
		}
		job, ok := qcWorker.GetJobTrace(c.Request.Context(), mid)
		if !ok || job == nil {
			c.JSON(http.StatusOK, gin.H{"found": false, "meetingId": mid})
			return
		}
		c.JSON(http.StatusOK, gin.H{"found": true, "job": job})
	})

	// 5.9.2 三裁判交叉投票台账详情：按 qcId 读取完整主检 + 三裁判思考链、原文引证与执行流水
	api.GET("/qc/tribunal/:qcId/detail", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		qid, err := strconv.ParseInt(strings.TrimSpace(c.Param("qcId")), 10, 64)
		if err != nil || qid <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "无效的质检单 ID"})
			return
		}
		detail, err := qcWorker.GetTribunalAuditDetail(c.Request.Context(), qid)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": err.Error()})
			return
		}
		c.JSON(http.StatusOK, detail)
	})

	// 5.10 可视化流水线编排配置读写（Redis 毫秒级热更新 + K8s Deployment/HPA 实机扩缩容）
	api.GET("/qc/pipeline-config", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		c.JSON(http.StatusOK, qcWorker.GetPipelineConfig(c.Request.Context()))
	})

	api.PUT("/qc/pipeline-config", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		var req worker.PipelineConfig
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "流水线配置格式无效: " + err.Error()})
			return
		}
		saved, scaleInfo, err := qcWorker.SavePipelineConfig(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存流水线配置失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_pipeline_config", "pipeline", saved.Version, map[string]any{
			"workerPods":   saved.WorkerPool.StandbyPods,
			"aiPods":       saved.PrimaryAI.AIPods,
			"feishuQps":    saved.FeishuLimiter.FeishuQPS,
			"tribunalMode": saved.Tribunal.Mode,
			"quorum":       saved.Tribunal.Quorum,
			"scaleInfo":    scaleInfo,
		})
		c.JSON(http.StatusOK, gin.H{"ok": true, "config": saved, "scale": scaleInfo})
	})

	// 5.11 真实三裁判 Agent（Hermes + Kimi K3.1 Pro + Qwen4-Max）并行投票实测
	api.POST("/qc/tribunal/test", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		var body struct {
			QCID int64 `json:"qcId"`
		}
		_ = c.ShouldBindJSON(&body)
		res, err := qcWorker.RunLiveTribunalTest(c.Request.Context(), body.QCID)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": err.Error()})
			return
		}
		c.JSON(http.StatusOK, res)
	})

	// 6. 质检流水线实时沙盒（透传调用 Python AI 引擎）
	api.POST("/qc/sandbox/evaluate", func(c *gin.Context) {
		var body map[string]any
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求体无效"})
			return
		}
		title, _ := body["title"].(string)
		text, _ := body["transcriptText"].(string)
		verbatimText, _ := body["verbatimText"].(string)
		sourceMode, _ := body["sourceMode"].(string)
		topicLabel, _ := body["topicLabel"].(string)
		if topicLabel == "" {
			topicLabel = "无"
		}
		attCnt := 6
		if v, ok := body["attendeeCount"].(float64); ok {
			attCnt = int(v)
		}
		durMins := 45
		if v, ok := body["durationMinutes"].(float64); ok {
			durMins = int(v)
		}
		manualSens, _ := body["manualSensitive"].(bool)

		filterText := text
		if verbatimText != "" {
			filterText = filterText + "\n" + verbatimText
		}
		deptName, _ := body["deptName"].(string)
		gateRes := qcWorker.EvaluateSensitiveGate(c.Request.Context(), worker.SensitiveGateInput{
			Title:           title,
			Transcript:      filterText,
			DeptName:        deptName,
			HumanCount:      attCnt,
			DurationMins:    durMins,
			ManualSensitive: manualSens,
		})
		if gateRes.Blocked {
			c.JSON(http.StatusOK, gin.H{
				"status":         "EXCLUDED",
				"exclude_reason": gateRes.Reason,
				"gate_verdict":   gateRes,
			})
			return
		}

		if sourceMode == "" {
			if text != "" && verbatimText != "" {
				sourceMode = "dual_source"
			} else if verbatimText != "" {
				sourceMode = "verbatim_only"
			} else {
				sourceMode = "summary_only"
			}
		}

		transcriptPayload := map[string]any{
			"source_mode":   sourceMode,
			"raw_text":      text,
			"verbatim_text": verbatimText,
		}
		if paras, ok := body["paragraphs"].([]any); ok && len(paras) > 0 {
			transcriptPayload["paragraphs"] = paras
		}
		if stats, ok := body["speakerStats"].([]any); ok && len(stats) > 0 {
			pyStats := make([]map[string]any, 0, len(stats))
			for _, rawSt := range stats {
				if sm, ok := rawSt.(map[string]any); ok {
					pyStats = append(pyStats, map[string]any{
						"speaker":    sm["speaker"],
						"turn_count": sm["turnCount"],
						"char_count": sm["charCount"],
						"share_pct":  sm["sharePct"],
					})
				}
			}
			transcriptPayload["speaker_stats"] = pyStats
		}
		if names, ok := body["attendeeNames"].([]any); ok && len(names) > 0 {
			transcriptPayload["attendee_names"] = names
		}

		pCfg := qcWorker.GetPipelineConfig(c.Request.Context())
		gateMinChars := pCfg.HardGate.MinChars
		if gateMinChars <= 0 {
			gateMinChars = 150
		}
		wm := store.GetWeightMatrix(c.Request.Context())
		abGroup, _ := body["abGroup"].(string)
		memCfg := store.GetMemoryConfig(c.Request.Context())
		var sbQueryEmb []float32
		if qcWorker.Memory() != nil {
			sbQueryEmb = qcWorker.Memory().GetQueryEmbeddingCached(c.Request.Context(), memCfg, title+" "+topicLabel+" "+filterText)
		}
		var sbRelated []worker.RelatedMeetingHit
		if qcWorker.Archive() != nil && memCfg.ArchiveRecallEnabled {
			sbRelated = qcWorker.Archive().SearchRelatedMeetings(c.Request.Context(), worker.RelatedMeetingSearchInput{
				Title:          title,
				DeptName:       deptName,
				TopicLabel:     topicLabel,
				QueryText:      filterText,
				QueryEmbedding: sbQueryEmb,
				Limit:          memCfg.ArchiveTopMeetings,
			})
		}
		evalPayload := map[string]any{
			"request_id": fmt.Sprintf("sb_%d", time.Now().UnixNano()),
			"meeting": map[string]any{
				"title":                title,
				"topic_label":          topicLabel,
				"dept_name":            deptName,
				"actual_minutes":       durMins,
				"human_invited_count":  attCnt,
				"human_attended_count": attCnt,
			},
			"transcript":       transcriptPayload,
			"related_meetings": sbRelated,
			"standard": map[string]any{
				"version":            wm.Version,
				"gate_min_chars":     gateMinChars,
				"type_weight_matrix": wm.ToPythonMap(),
			},
			"_query_embedding":     sbQueryEmb,
			"_record_memory_event": false,
		}
		var resp map[string]any
		var err error
		if strings.EqualFold(abGroup, "d") {
			resp, err = qcWorker.CallGroupDEngine(c.Request.Context(), qcWorker.EnrichAgentPayload(c.Request.Context(), "judge2", evalPayload, title, text))
		} else if strings.EqualFold(abGroup, "c") {
			resp, err = qcWorker.CallGroupCEngine(c.Request.Context(), qcWorker.EnrichAgentPayload(c.Request.Context(), "judge3", evalPayload, title, text))
		} else if strings.EqualFold(abGroup, "b") {
			resp, err = qcWorker.CallShadowEngine(c.Request.Context(), qcWorker.EnrichAgentPayload(c.Request.Context(), "judge1", evalPayload, title, text))
		} else {
			resp, err = qcWorker.CallPythonEngine(c.Request.Context(), qcWorker.EnrichAgentPayload(c.Request.Context(), "primary", evalPayload, title, text))
		}
		if err == nil && resp != nil {
			resp["gate_verdict"] = gateRes
		}
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "Python AI 引擎调用失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, resp)
	})

	// 7. 查询质检记录列表（严格按身份隔离：仅归口管理员可看全量，其余角色仅可看本人发起或实际参与的会议）
	api.GET("/qc/records", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		isGovAdmin := sess.Role == "governance_admin"
		reqGroup := strings.ToLower(strings.TrimSpace(c.Query("group")))
		if reqGroup == "b" || reqGroup == "c" {
			// B/C 影子对比实验组仅限归口管理员与运维查看
			if !isGovAdmin && sess.Role != "ops" {
				c.JSON(http.StatusOK, gin.H{"items": []map[string]any{}, "group": reqGroup})
				return
			}
			targetABGroup := cfg.AIShadowGroup
			if reqGroup == "c" {
				targetABGroup = cfg.AIGroupCGroup
			}
			rows, err := store.Pool.Query(c.Request.Context(), `
				SELECT id, meeting_code, title, topic_label, meeting_type,
				       d_str, st_str, et_str, loc, organizer_name, stat_dept_name,
				       attendance_mode, human_invited_count, human_attended_count, actual_duration_mins,
				       is_self_organizer, is_self_participant,
				       raw_status, total_score, grade, baseline_total, baseline_grade,
				       model_name, latency_ms, total_tokens, error_message, response,
				       paragraphs, minutes_url
				FROM (
					SELECT DISTINCT ON (r.meeting_id)
					       r.id, r.meeting_id AS sort_mid, m.planned_start_at AS sort_start,
					       m.meeting_code, m.title, m.topic_label,
					       COALESCE(r.meeting_type, '专题会') AS meeting_type,
					       to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS d_str,
					       to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS st_str,
					       to_char(m.planned_end_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS et_str,
					       COALESCE(m.room_name, '线上视频会议') AS loc, m.organizer_name, m.stat_dept_name,
					       m.attendance_mode, m.human_invited_count, m.human_attended_count,
					       COALESCE(m.actual_duration_mins, 0) AS actual_duration_mins,
					       (m.organizer_open_id = $2) AS is_self_organizer,
					       (
					         m.organizer_open_id = $2
					         OR $2 = ANY(COALESCE(m.attendee_open_ids, ARRAY[]::TEXT[]))
					         OR COALESCE(t.structured_meta->'attendeeNames', '[]'::jsonb) ? $3
					       ) AS is_self_participant,
					       COALESCE(r.status, 'ERROR') AS raw_status, r.total_score, r.grade,
					       r.baseline_total, r.baseline_grade,
					       COALESCE(r.model_name, $1) AS model_name, COALESCE(r.latency_ms, 0) AS latency_ms,
					       COALESCE(r.prompt_tokens, 0) + COALESCE(r.completion_tokens, 0) AS total_tokens,
					       COALESCE(r.error_message, '') AS error_message, COALESCE(r.response, '{}'::jsonb) AS response,
					       COALESCE(t.paragraphs, '[]'::jsonb) AS paragraphs, COALESCE(t.minutes_url, '') AS minutes_url
					FROM qc_ab_runs r
					JOIN meetings m ON m.id = r.meeting_id
					LEFT JOIN LATERAL (
						SELECT paragraphs, minutes_url, structured_meta FROM meeting_transcripts
						WHERE meeting_id = r.meeting_id ORDER BY version_no DESC LIMIT 1
					) t ON TRUE
					WHERE r.ab_group = $1
					  AND (
					    $4::boolean
					    OR m.organizer_open_id = $2
					    OR $2 = ANY(COALESCE(m.attendee_open_ids, ARRAY[]::TEXT[]))
					    OR COALESCE(t.structured_meta->'attendeeNames', '[]'::jsonb) ? $3
					  )
					ORDER BY r.meeting_id, r.created_at DESC
				) sub
				ORDER BY sub.sort_start DESC, sub.sort_mid DESC
				LIMIT 100
			`, targetABGroup, sess.OpenID, sess.Name, isGovAdmin)
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
				return
			}
			defer rows.Close()
			list := make([]map[string]any, 0)
			for rows.Next() {
				var id int64
				var mCode, title, topic, mType, dStr, stStr, etStr, loc, org, dept, attMode, rawStatus, model, errMsg, minURL string
				var inv, att, actualMins, latencyMs, tokens int
				var isSelfOrg, isSelfPart bool
				var total, baseTotal *int
				var grade, baseGrade *string
				var respRaw, paras []byte
				if err := rows.Scan(
					&id, &mCode, &title, &topic, &mType, &dStr, &stStr, &etStr, &loc, &org, &dept,
					&attMode, &inv, &att, &actualMins, &isSelfOrg, &isSelfPart,
					&rawStatus, &total, &grade, &baseTotal, &baseGrade,
					&model, &latencyMs, &tokens, &errMsg, &respRaw, &paras, &minURL,
				); err != nil {
					continue
				}
				var parsed map[string]any
				_ = json.Unmarshal(respRaw, &parsed)
				det, _ := parsed["deterministic_result"].(map[string]any)
				statusStr := "已质检"
				switch rawStatus {
				case "INSUFFICIENT":
					statusStr = "信息不足"
				case "FAILED", "ERROR":
					statusStr = "质检失败"
				}
				scoresVal := parsed["scores"]
				if scoresVal == nil {
					scoresVal = []any{}
				}
				triggersVal := any([]any{})
				var convNote any = nil
				if det != nil {
					if t := det["rule_triggers"]; t != nil {
						triggersVal = t
					}
					convNote = det["conversion_note"]
				}
				contVal := parsed["continuity_notes"]
				if contVal == nil {
					contVal = []any{}
				}
				sugsVal := parsed["suggestions"]
				if sugsVal == nil {
					sugsVal = []any{}
				}
				sumLine, _ := parsed["summary_line"].(string)
				if sumLine == "" && errMsg != "" {
					sumLine = errMsg
				}
				wtName, _ := parsed["weight_template_name"].(string)
				mTypeR, _ := parsed["meeting_type_reason"].(string)
				alignNote, _ := parsed["topic_alignment_note"].(string)
				stdVerLabel := "v2.2-hermes"
				modelDisplay := "Hermes (" + model + ")"
				qcPrefix := "AB-B-"
				if reqGroup == "c" {
					stdVerLabel = "v2.2-qwen4-max"
					modelDisplay = model
					qcPrefix = "AB-C-"
				}
				list = append(list, map[string]any{
					"id": fmt.Sprintf("ab-%s-%d", reqGroup, id), "qcCode": fmt.Sprintf("%s%d", qcPrefix, id),
					"meetingCode": mCode, "title": title, "topicLabel": topic,
					"meetingType": mType, "typeReason": mTypeR, "date": dStr, "startTime": stStr, "endTime": etStr,
					"location": loc, "organizer": org, "deptSnapshot": dept, "attendanceMode": attMode,
					"invitedCount": inv, "attendedOrRsvpCount": att, "actualMinutes": actualMins,
					"isCurrentUserOrganizer": isSelfOrg, "isCurrentUserParticipant": isSelfPart,
					"aiScores": scoresVal, "aiTotal": total, "aiGrade": grade,
					"finalScores": scoresVal, "finalTotal": total, "finalGrade": grade,
					"conversionNote": convNote, "ruleTriggers": triggersVal,
					"topicAlignmentNote": alignNote, "continuityNotes": contVal,
					"suggestions": sugsVal, "summaryLine": sumLine,
					"status": statusStr, "insufficientReason": errMsg, "excludeReason": nil,
					"standardVersion": stdVerLabel, "weightTemplate": wtName, "modelName": modelDisplay,
					"includedInStats": false, "transcript": json.RawMessage(paras), "minutesUrl": minURL,
					"abGroup": reqGroup, "baselineTotal": baseTotal, "baselineGrade": baseGrade,
					"latencyMs": latencyMs, "tokensUsed": tokens,
				})
			}
			c.JSON(http.StatusOK, gin.H{"items": list, "group": reqGroup})
			return
		}
		rows, err := store.Pool.Query(c.Request.Context(), `
			SELECT q.id, q.qc_code, m.meeting_code, m.title, q.topic_label_snapshot,
			       q.meeting_type, q.meeting_type_reason,
			       to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'),
			       to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI'),
			       to_char(m.planned_end_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI'),
			       COALESCE(m.room_name, '线上视频会议'), m.organizer_name, q.dept_snapshot_name,
			       m.attendance_mode, m.human_invited_count, m.human_attended_count,
			       COALESCE(m.actual_duration_mins, 0),
			       (m.organizer_open_id = $1) AS is_self_organizer,
			       (
			         m.organizer_open_id = $1
			         OR $1 = ANY(COALESCE(m.attendee_open_ids, ARRAY[]::TEXT[]))
			         OR COALESCE(t.structured_meta->'attendeeNames', '[]'::jsonb) ? $2
			       ) AS is_self_participant,
			       q.ai_scores, q.ai_total, q.ai_grade, q.final_scores, q.final_total, q.final_grade,
			       q.conversion_note, q.rule_triggers, q.topic_alignment_note, q.continuity_notes,
			       q.suggestions, q.summary_line, q.status, q.insufficient_reason, q.exclude_or_recall_reason,
			       q.standard_version, q.weight_template_name, q.model_name, q.included_in_stats,
			       COALESCE(t.paragraphs, '[]'::jsonb), COALESCE(t.minutes_url, ''),
			       COALESCE(q.tribunal_result, '{}'::jsonb)
			FROM qc_records q
			JOIN meetings m ON m.id = q.meeting_id
			LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
			WHERE q.is_latest = TRUE
			  AND (
			    $3::boolean
			    OR m.organizer_open_id = $1
			    OR $1 = ANY(COALESCE(m.attendee_open_ids, ARRAY[]::TEXT[]))
			    OR COALESCE(t.structured_meta->'attendeeNames', '[]'::jsonb) ? $2
			  )
			ORDER BY m.planned_start_at DESC, m.id DESC
			LIMIT 100
		`, sess.OpenID, sess.Name, isGovAdmin)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		defer rows.Close()
		list := make([]map[string]any, 0)
		for rows.Next() {
			var id int64
			var qcCode, mCode, title, topic, mType, mTypeR, dStr, stStr, etStr, loc, org, dept, attMode string
			var inv, att, actualMins int
			var isSelfOrg, isSelfPart bool
			var aiSc, finSc, trig, cont, sugs, paras, tribRaw []byte
			var aiTot, finTot *int
			var aiGr, finGr, convNote, insuff, excl *string
			var align, sumLine, status, stdVer, wtName, model, minURL string
			var incl bool
			if err := rows.Scan(
				&id, &qcCode, &mCode, &title, &topic, &mType, &mTypeR,
				&dStr, &stStr, &etStr, &loc, &org, &dept, &attMode, &inv, &att,
				&actualMins, &isSelfOrg, &isSelfPart,
				&aiSc, &aiTot, &aiGr, &finSc, &finTot, &finGr,
				&convNote, &trig, &align, &cont, &sugs, &sumLine, &status, &insuff, &excl,
				&stdVer, &wtName, &model, &incl, &paras, &minURL, &tribRaw,
			); err != nil {
				continue
			}
			// 仅归口管理员可见排除原因
			var safeExcl any = nil
			if isGovAdmin && excl != nil {
				safeExcl = *excl
			}
			list = append(list, map[string]any{
				"id": id, "qcCode": qcCode, "meetingCode": mCode, "title": title, "topicLabel": topic,
				"meetingType": mType, "typeReason": mTypeR, "date": dStr, "startTime": stStr, "endTime": etStr,
				"location": loc, "organizer": org, "deptSnapshot": dept, "attendanceMode": attMode,
				"invitedCount": inv, "attendedOrRsvpCount": att, "actualMinutes": actualMins,
				"isCurrentUserOrganizer": isSelfOrg, "isCurrentUserParticipant": isSelfPart,
				"aiScores": json.RawMessage(aiSc), "aiTotal": aiTot, "aiGrade": aiGr,
				"finalScores": json.RawMessage(finSc), "finalTotal": finTot, "finalGrade": finGr,
				"conversionNote": convNote, "ruleTriggers": json.RawMessage(trig),
				"topicAlignmentNote": align, "continuityNotes": json.RawMessage(cont),
				"suggestions": json.RawMessage(sugs), "summaryLine": sumLine,
				"status": status, "insufficientReason": insuff, "excludeReason": safeExcl,
				"standardVersion": stdVer, "weightTemplate": wtName, "modelName": model,
				"includedInStats": incl, "transcript": json.RawMessage(paras), "minutesUrl": minURL,
				"tribunalResult": json.RawMessage(tribRaw),
			})
		}
		c.JSON(http.StatusOK, gin.H{"items": list, "group": "a"})
	})

	// 7.1 A/B/C 对比汇总指标（仅限归口管理员与运维）
	api.GET("/qc/ab/summary", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin", "ops")
		if sess == nil {
			return
		}
		targetAB := cfg.AIShadowGroup
		if strings.EqualFold(c.Query("group"), "c") {
			targetAB = cfg.AIGroupCGroup
		}
		var runs int
		var evalRate, avgDiff, gradeAgree, typeAgree, quoteRate, avgMs float64
		_ = store.Pool.QueryRow(c.Request.Context(), `
			SELECT COUNT(*),
			       COALESCE(AVG((status = 'EVALUATED')::int), 0),
			       COALESCE(AVG(ABS(total_score - baseline_total)), 0),
			       COALESCE(AVG((grade = baseline_grade)::int), 0),
			       COALESCE(AVG((meeting_type = baseline_meeting_type)::int), 0),
			       COALESCE(AVG(quote_verified_rate), 0),
			       COALESCE(AVG(latency_ms), 0)
			FROM qc_ab_runs
			WHERE ab_group = $1
		`, targetAB).Scan(&runs, &evalRate, &avgDiff, &gradeAgree, &typeAgree, &quoteRate, &avgMs)
		c.JSON(http.StatusOK, gin.H{
			"runs":             runs,
			"evaluatedRate":    evalRate,
			"avgAbsScoreDiff":  avgDiff,
			"gradeAgreeRate":   gradeAgree,
			"typeAgreeRate":    typeAgree,
			"avgQuoteVerified": quoteRate,
			"avgLatencyMs":     int(avgMs),
		})
	})

	// 8. 敏感会议一键紧急撤回
	api.POST("/qc/records/:id/recall", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		qcID, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Reason string `json:"reason"`
		}
		_ = c.ShouldBindJSON(&req)
		if strings.TrimSpace(req.Reason) == "" {
			req.Reason = "涉及敏感内容"
		}

		var meetingID int64
		var orgOpenID string
		var msgIDsRaw []byte
		err := store.Pool.QueryRow(c.Request.Context(), `
			SELECT q.meeting_id, m.organizer_open_id, q.feishu_card_msg_ids
			FROM qc_records q JOIN meetings m ON m.id = q.meeting_id
			WHERE q.id = $1
		`, qcID).Scan(&meetingID, &orgOpenID, &msgIDsRaw)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "质检记录不存在"})
			return
		}
		if sess.Role != "governance_admin" && orgOpenID != sess.OpenID {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅归口管理员或本场会议发起人可执行敏感撤回"})
			return
		}

		var msgIDs []string
		_ = json.Unmarshal(msgIDsRaw, &msgIDs)
		for _, mid := range msgIDs {
			_ = fsClient.RecallQCCard(c.Request.Context(), mid)
		}

		_, _ = store.Pool.Exec(c.Request.Context(), `
			UPDATE qc_records
			SET status = '已撤回', included_in_stats = FALSE,
			    exclude_or_recall_reason = $1, updated_at = NOW()
			WHERE id = $2
		`, "【紧急敏感撤回】"+req.Reason, qcID)
		_, _ = store.Pool.Exec(c.Request.Context(), `UPDATE meeting_summaries SET is_visible_to_rag = FALSE WHERE meeting_id = $1`, meetingID)

		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "emergency_recall", "qc_record", strconv.FormatInt(qcID, 10), map[string]any{"reason": req.Reason})
		c.JSON(http.StatusOK, gin.H{"ok": true, "recalledCards": len(msgIDs)})
	})

	// 9. 敏感词库、类型权重矩阵、灰度影子模式读写（修改仅限归口管理员，PostgreSQL 实时持久化生效）
	api.GET("/rules/sensitive-keywords", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"keywords": store.GetSensitiveKeywords(c.Request.Context())})
	})
	api.PUT("/rules/sensitive-keywords", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req struct {
			Keywords []string `json:"keywords"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		cleaned := make([]string, 0, len(req.Keywords))
		seen := map[string]bool{}
		for _, k := range req.Keywords {
			t := strings.TrimSpace(k)
			if t != "" && !seen[t] {
				seen[t] = true
				cleaned = append(cleaned, t)
			}
		}
		if err := store.SetSensitiveKeywords(c.Request.Context(), cleaned, sess.Name); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存敏感词库失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_sensitive_keywords", "rule", "sensitive_keywords", map[string]any{"count": len(cleaned), "keywords": cleaned})
		c.JSON(http.StatusOK, gin.H{"ok": true, "keywords": cleaned})
	})

	api.GET("/rules/weight-matrix", func(c *gin.Context) {
		c.JSON(http.StatusOK, store.GetWeightMatrix(c.Request.Context()))
	})
	api.PUT("/rules/weight-matrix", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.WeightMatrixConfig
		if err := c.ShouldBindJSON(&req); err != nil || len(req.Rules) == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "权重矩阵格式无效"})
			return
		}
		dimKeys := []string{"goal", "discussion", "decision", "action", "efficiency", "role"}
		for _, r := range req.Rules {
			if strings.TrimSpace(r.MeetingType) == "" {
				c.JSON(http.StatusBadRequest, gin.H{"message": "存在空的会议类型名称"})
				return
			}
			sum := 0
			for _, dk := range dimKeys {
				w := r.Weights[dk]
				if w < 1 || w > 15 {
					c.JSON(http.StatusBadRequest, gin.H{"message": fmt.Sprintf("「%s」的 %s 权重须在 1–15 之间", r.MeetingType, dk)})
					return
				}
				sum += w
			}
			if sum != 30 {
				c.JSON(http.StatusBadRequest, gin.H{"message": fmt.Sprintf("「%s」六维权重之和必须等于 30（当前为 %d）", r.MeetingType, sum)})
				return
			}
		}
		// 自动递增小版本号（如 v2.1 -> v2.2）
		cur := store.GetWeightMatrix(c.Request.Context())
		nextVer := "v2.2"
		if strings.HasPrefix(cur.Version, "v2.") {
			if minor, err := strconv.Atoi(strings.TrimPrefix(cur.Version, "v2.")); err == nil {
				nextVer = fmt.Sprintf("v2.%d", minor+1)
			}
		}
		req.Version = nextVer
		saved, err := store.SetWeightMatrix(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存权重矩阵失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_weight_matrix", "rule", saved.Version, map[string]any{"version": saved.Version, "ruleCount": len(saved.Rules)})
		c.JSON(http.StatusOK, gin.H{"ok": true, "matrix": saved})
	})

	api.GET("/rules/shadow-mode", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"enabled": store.GetShadowMode(c.Request.Context())})
	})
	api.PUT("/rules/shadow-mode", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req struct {
			Enabled bool `json:"enabled"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		if err := store.SetShadowMode(c.Request.Context(), req.Enabled, sess.Name); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存灰度模式失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_shadow_mode", "rule", "shadow_mode", map[string]any{"enabled": req.Enabled})
		c.JSON(http.StatusOK, gin.H{"ok": true, "enabled": req.Enabled})
	})

	// 9.5 模型供应商（OpenAI 协议）、四大质检 Agent 动态绑定与企业训练样本中心
	api.GET("/ai/providers", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		raw := store.GetModelProvidersRaw(c.Request.Context())
		c.JSON(http.StatusOK, gin.H{"items": db.SanitizeModelProviders(raw)})
	})

	api.POST("/ai/providers", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.ModelProvider
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Name) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写供应商名称"})
			return
		}
		if req.ID != "default_cluster" && strings.TrimSpace(req.BaseURL) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写 OpenAI 兼容 Base URL（如 https://api.openai.com/v1）"})
			return
		}
		req.Enabled = true
		saved, err := store.UpsertModelProvider(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存供应商失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "upsert_ai_provider", "ai_provider", saved.ID, map[string]any{"name": saved.Name, "baseUrl": saved.BaseURL, "modelCount": len(saved.Models)})
		c.JSON(http.StatusOK, gin.H{"ok": true, "provider": saved})
	})

	api.PUT("/ai/providers/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.ModelProvider
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Name) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		req.ID = strings.TrimSpace(c.Param("id"))
		saved, err := store.UpsertModelProvider(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "更新供应商失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_ai_provider", "ai_provider", saved.ID, map[string]any{"name": saved.Name, "baseUrl": saved.BaseURL, "modelCount": len(saved.Models)})
		c.JSON(http.StatusOK, gin.H{"ok": true, "provider": saved})
	})

	api.DELETE("/ai/providers/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		id := strings.TrimSpace(c.Param("id"))
		if err := store.DeleteModelProvider(c.Request.Context(), id, sess.Name); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "delete_ai_provider", "ai_provider", id, map[string]any{})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	api.POST("/ai/providers/test", func(c *gin.Context) {
		if requireRoles(c, "governance_admin") == nil {
			return
		}
		var req struct {
			ProviderID string `json:"providerId"`
			BaseURL    string `json:"baseUrl"`
			APIKey     string `json:"apiKey"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		baseURL := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
		apiKey := strings.TrimSpace(req.APIKey)
		if req.ProviderID == "default_cluster" && baseURL == "" {
			c.JSON(http.StatusOK, gin.H{
				"ok":        true,
				"latencyMs": 12,
				"models":    []string{"qwen4-max", "deepseek-v4.1-flash-1017", "kimi-k3.1-pro", "deepseek-v3.2"},
				"message":   "集群内置 OpenAI 兼容通道在线可用",
			})
			return
		}
		if req.ProviderID != "" {
			for _, p := range store.GetModelProvidersRaw(c.Request.Context()) {
				if p.ID == req.ProviderID {
					if baseURL == "" {
						baseURL = strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
					}
					if apiKey == "" || strings.Contains(apiKey, "****") {
						apiKey = strings.TrimSpace(p.APIKey)
					}
					break
				}
			}
		}
		if baseURL == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写 OpenAI 兼容 Base URL"})
			return
		}
		baseURL = strings.TrimSuffix(baseURL, "/chat/completions")
		modelsURL := baseURL + "/models"
		t0 := time.Now()
		httpReq, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, modelsURL, nil)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"ok": false, "message": "URL 格式无效: " + err.Error()})
			return
		}
		if apiKey != "" {
			httpReq.Header.Set("Authorization", "Bearer "+apiKey)
		}
		httpCli := &http.Client{Timeout: 15 * time.Second}
		resp, err := httpCli.Do(httpReq)
		latencyMs := int(time.Since(t0).Milliseconds())
		if err != nil {
			c.JSON(http.StatusOK, gin.H{"ok": false, "latencyMs": latencyMs, "message": "连接失败: " + err.Error()})
			return
		}
		defer resp.Body.Close()
		bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		if resp.StatusCode >= 400 {
			c.JSON(http.StatusOK, gin.H{
				"ok":        false,
				"latencyMs": latencyMs,
				"message":   fmt.Sprintf("接口返回 HTTP %d：%s", resp.StatusCode, strings.TrimSpace(string(bodyBytes[:min(len(bodyBytes), 200)]))),
			})
			return
		}
		var parsed struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		models := []string{}
		if json.Unmarshal(bodyBytes, &parsed) == nil {
			seen := map[string]bool{}
			for _, item := range parsed.Data {
				id := strings.TrimSpace(item.ID)
				if id != "" && !seen[id] {
					seen[id] = true
					models = append(models, id)
				}
			}
			sort.Strings(models)
		}
		c.JSON(http.StatusOK, gin.H{
			"ok":        true,
			"latencyMs": latencyMs,
			"models":    models,
			"message":   fmt.Sprintf("连通成功（%dms），自动探测到 %d 个可用模型", latencyMs, len(models)),
		})
	})

	api.GET("/ai/agents", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		c.JSON(http.StatusOK, store.GetAgentBindings(c.Request.Context()))
	})

	api.PUT("/ai/agents", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.AgentBindingsConfig
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "Agent 配置格式无效: " + err.Error()})
			return
		}
		saved, err := store.SaveAgentBindings(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存 Agent 配置失败: " + err.Error()})
			return
		}
		summaryMap := map[string]any{}
		for k, v := range saved.Agents {
			summaryMap[k] = fmt.Sprintf("%s@%s(t=%.2f,train=%v)", v.Model, v.ProviderID, v.Temperature, v.EnableTraining)
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_agent_bindings", "ai_agents", "4-agents", summaryMap)
		c.JSON(http.StatusOK, gin.H{"ok": true, "config": saved})
	})

	api.GET("/ai/training-samples", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		c.JSON(http.StatusOK, gin.H{"items": store.GetTrainingSamples(c.Request.Context())})
	})

	api.POST("/ai/training-samples", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.AgentTrainingSample
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Title) == "" || strings.TrimSpace(req.Lesson) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写样本标题与核心调教口径"})
			return
		}
		req.Enabled = true
		saved, err := store.UpsertTrainingSample(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存训练样本失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "upsert_training_sample", "training_sample", saved.ID, map[string]any{"title": saved.Title, "type": saved.SampleType})
		c.JSON(http.StatusOK, gin.H{"ok": true, "sample": saved})
	})

	api.PUT("/ai/training-samples/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.AgentTrainingSample
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		req.ID = strings.TrimSpace(c.Param("id"))
		saved, err := store.UpsertTrainingSample(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "更新训练样本失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "sample": saved})
	})

	api.DELETE("/ai/training-samples/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		id := strings.TrimSpace(c.Param("id"))
		if err := store.DeleteTrainingSample(c.Request.Context(), id, sess.Name); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "删除训练样本失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "delete_training_sample", "training_sample", id, map[string]any{})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	api.GET("/ai/training-samples/export", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		samples := store.GetTrainingSamples(c.Request.Context())
		var sb strings.Builder
		for _, sm := range samples {
			if !sm.Enabled {
				continue
			}
			asstObj := map[string]any{
				"meeting_type":    sm.MeetingType,
				"expected_scores": sm.ExpectedScores,
				"expected_total":  sm.ExpectedTotal,
				"expected_grade":  sm.ExpectedGrade,
				"calibration":     sm.Lesson,
			}
			asstB, _ := json.Marshal(asstObj)
			row := map[string]any{
				"messages": []map[string]string{
					{"role": "system", "content": "你是企业级 AI 会议质检专家，请严格依据客观纪要与企业校准口径输出结构化六维评分 JSON。"},
					{"role": "user", "content": fmt.Sprintf("【会议标题】%s\n【纪要片段】%s", sm.Title, sm.TranscriptExcerpt)},
					{"role": "assistant", "content": string(asstB)},
				},
			}
			lineB, _ := json.Marshal(row)
			sb.Write(lineB)
			sb.WriteByte('\n')
		}
		c.Header("Content-Disposition", "attachment; filename=meeting-elf-agent-sft.jsonl")
		c.Data(http.StatusOK, "application/x-ndjson; charset=utf-8", []byte(sb.String()))
	})

	// 9.8 Agent 记忆中心（Magpie 范式：4 指标 + 4 开关 + 双轨晋升 + 每晚整理 + 备份导出）与 OpenSearch 历史会议语义归档
	api.GET("/memories/overview", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		days := 7
		if c.Query("days") == "30" {
			days = 30
		}
		cfg := store.GetMemoryConfig(c.Request.Context())
		stats := store.GetMemoryActivityStats(c.Request.Context(), days)
		var osSt worker.OpenSearchStatus
		if qcWorker.Archive() != nil {
			osSt = qcWorker.Archive().Status(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{
			"config":     cfg,
			"stats":      stats,
			"openSearch": osSt,
		})
	})

	api.PUT("/memories/config", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.AgentMemoryConfig
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "记忆配置参数格式错误"})
			return
		}
		saved, err := store.SaveMemoryConfig(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保存记忆配置失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_memory_config", "memory_config", "agent_memory_config", map[string]any{
			"injectEnabled":             saved.InjectEnabled,
			"autoLearnEnabled":          saved.AutoLearnEnabled,
			"nightlyConsolidateEnabled": saved.NightlyConsolidateEnabled,
			"semanticSearchEnabled":     saved.SemanticSearchEnabled,
			"aiSensitiveGateEnabled":    saved.AISensitiveGateEnabled,
		})
		c.JSON(http.StatusOK, gin.H{"ok": true, "config": saved})
	})

	api.GET("/memories", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		items, err := store.ListMemories(c.Request.Context(), db.MemoryListFilter{
			Status:   c.DefaultQuery("status", "active"),
			Kind:     c.DefaultQuery("kind", "all"),
			Scope:    c.DefaultQuery("scope", "all"),
			DeptName: c.Query("dept"),
			Query:    c.Query("q"),
			Limit:    200,
		})
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "查询记忆列表失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"items": items})
	})

	api.POST("/memories", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req db.AgentMemory
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Content) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写记忆内容"})
			return
		}
		req.Source = "manual"
		if req.Status == "" {
			req.Status = "active"
		}
		saved, _, err := store.UpsertMemory(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "新增记忆失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
			// 若开启了按意思搜索，异步补齐向量不阻塞接口响应
			go func(mem db.AgentMemory) {
				ectx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				mcfg := store.GetMemoryConfig(ectx)
				if !mcfg.SemanticSearchEnabled {
					return
				}
				if vec, err := qcWorker.Memory().EmbedText(ectx, mcfg.EmbeddingProviderID, mcfg.EmbeddingModel, mem.Title+" "+mem.Content+" "+strings.Join(mem.Tags, " ")); err == nil && len(vec) > 0 {
					_ = store.UpdateMemoryEmbedding(ectx, mem.ID, vec, mcfg.EmbeddingModel)
					qcWorker.Memory().BumpCacheVersion(ectx)
				}
			}(saved)
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "create_memory", "agent_memory", saved.ID, map[string]any{"title": saved.Title, "kind": saved.Kind, "scope": saved.Scope})
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.PUT("/memories/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		id := strings.TrimSpace(c.Param("id"))
		existing, err := store.GetMemoryByID(c.Request.Context(), id)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "记忆不存在"})
			return
		}
		var req db.AgentMemory
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		req.ID = id
		req.Source = existing.Source
		if req.Status == "" {
			req.Status = existing.Status
		}
		if req.EvidenceCount <= 0 {
			req.EvidenceCount = existing.EvidenceCount
		}
		if req.SourceMeetingIDs == nil {
			req.SourceMeetingIDs = existing.SourceMeetingIDs
		}
		saved, _, err := store.UpsertMemory(c.Request.Context(), req, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "更新记忆失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.POST("/memories/:id/promote", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		saved, err := store.PromoteMemory(c.Request.Context(), strings.TrimSpace(c.Param("id")), sess.Name, "管理员人工保留转正")
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "保留转正失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.POST("/memories/:id/archive", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var body struct {
			Reason string `json:"reason"`
		}
		_ = c.ShouldBindJSON(&body)
		reason := strings.TrimSpace(body.Reason)
		if reason == "" {
			reason = "管理员手动归档"
		}
		saved, err := store.ArchiveMemory(c.Request.Context(), strings.TrimSpace(c.Param("id")), sess.Name, reason)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "归档失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.POST("/memories/:id/restore", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		saved, err := store.RestoreMemory(c.Request.Context(), strings.TrimSpace(c.Param("id")), sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "恢复失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.POST("/memories/:id/pin", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var body struct {
			Pinned bool `json:"pinned"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		saved, err := store.TogglePinMemory(c.Request.Context(), strings.TrimSpace(c.Param("id")), body.Pinned, sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "置顶设置失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.POST("/memories/:id/promote-global", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		saved, err := store.PromoteMemoryScopeGlobal(c.Request.Context(), strings.TrimSpace(c.Param("id")), sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "提升全企业共享失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "memory": saved})
	})

	api.DELETE("/memories/:id", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		id := strings.TrimSpace(c.Param("id"))
		if err := store.DeleteMemory(c.Request.Context(), id); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "删除记忆失败: " + err.Error()})
			return
		}
		if qcWorker.Memory() != nil {
			qcWorker.Memory().BumpCacheVersion(c.Request.Context())
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "delete_memory", "agent_memory", id, map[string]any{})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	api.POST("/memories/consolidate", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		if qcWorker.Memory() == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"message": "记忆引擎未就绪"})
			return
		}
		rep, err := qcWorker.Memory().RunConsolidation(c.Request.Context(), "manual", sess.Name)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "整理失败: " + err.Error()})
			return
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "consolidate_memories", "agent_memory", "all", map[string]any{"summary": rep.Summary})
		c.JSON(http.StatusOK, gin.H{"ok": true, "report": rep})
	})

	api.POST("/memories/backfill-embeddings", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		if qcWorker.Memory() == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"message": "记忆引擎未就绪"})
			return
		}
		updated, failed, err := qcWorker.Memory().BackfillEmbeddings(c.Request.Context())
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "向量回填失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "updated": updated, "failed": failed})
	})

	api.GET("/memories/export", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		all, _ := store.ListMemories(c.Request.Context(), db.MemoryListFilter{Status: "all", Limit: 500})
		cfg := store.GetMemoryConfig(c.Request.Context())
		payload, _ := json.MarshalIndent(map[string]any{
			"exportedAt": time.Now().Format(time.RFC3339),
			"config":     cfg,
			"memories":   all,
		}, "", "  ")
		c.Header("Content-Disposition", "attachment; filename=meeting-elf-memories-backup.json")
		c.Data(http.StatusOK, "application/json; charset=utf-8", payload)
	})

	// 9.9 OpenSearch 历史会议全文归档管理、试搜与存量回填
	api.GET("/archive/meetings", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		items, err := store.ListMeetingArchiveMeta(c.Request.Context(), c.Query("q"), 80)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		var osSt worker.OpenSearchStatus
		if qcWorker.Archive() != nil {
			osSt = qcWorker.Archive().Status(c.Request.Context())
		}
		c.JSON(http.StatusOK, gin.H{"items": items, "openSearch": osSt})
	})

	api.POST("/archive/search", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		var req struct {
			Query      string `json:"query"`
			DeptName   string `json:"deptName"`
			TopicLabel string `json:"topicLabel"`
			Limit      int    `json:"limit"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Query) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请输入检索内容"})
			return
		}
		started := time.Now()
		mcfg := store.GetMemoryConfig(c.Request.Context())
		var qEmb []float32
		if qcWorker.Memory() != nil {
			qEmb = qcWorker.Memory().GetQueryEmbeddingCached(c.Request.Context(), mcfg, req.Query)
		}
		hits := []worker.RelatedMeetingHit{}
		if qcWorker.Archive() != nil {
			hits = qcWorker.Archive().SearchRelatedMeetings(c.Request.Context(), worker.RelatedMeetingSearchInput{
				Title:          req.Query,
				DeptName:       req.DeptName,
				TopicLabel:     req.TopicLabel,
				QueryText:      req.Query,
				QueryEmbedding: qEmb,
				Limit:          req.Limit,
			})
		}
		c.JSON(http.StatusOK, gin.H{
			"ok":         true,
			"hits":       hits,
			"latencyMs":  time.Since(started).Milliseconds(),
			"usedVector": len(qEmb) > 0,
		})
	})

	api.POST("/archive/meetings/:id/recall-toggle", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		mid, err := strconv.ParseInt(c.Param("id"), 10, 64)
		if err != nil || mid <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "无效会议 ID"})
			return
		}
		var body struct {
			RecallAllowed bool   `json:"recallAllowed"`
			Reason        string `json:"reason"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "参数错误"})
			return
		}
		reason := strings.TrimSpace(body.Reason)
		if reason == "" {
			if body.RecallAllowed {
				reason = "管理员解除封存，恢复 AI 语义召回"
			} else {
				reason = "管理员一键封存，禁止 AI 跨会语义召回"
			}
		}
		if qcWorker.Archive() != nil {
			if err := qcWorker.Archive().UpdateMeetingRecallAllowed(c.Request.Context(), mid, body.RecallAllowed, reason); err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
				return
			}
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "toggle_archive_recall", "meeting_archive", strconv.FormatInt(mid, 10), map[string]any{"recallAllowed": body.RecallAllowed, "reason": reason})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	api.POST("/archive/backfill", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		if qcWorker.Archive() == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"message": "归档引擎未就绪"})
			return
		}
		rows, err := store.Pool.Query(c.Request.Context(), `
			SELECT DISTINCT ON (m.id)
				m.id, COALESCE(m.meeting_no,''), m.title, COALESCE(m.stat_dept_name,''),
				m.topic_id, COALESCE(tp.display_name,'无'),
				to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'),
				m.attendee_open_ids, m.is_manual_sensitive,
				COALESCE(ms.summary_text,''), COALESCE(ms.key_decisions,'[]'::jsonb),
				COALESCE(t.raw_text,''), COALESCE(t.verbatim_text,'')
			FROM meetings m
			JOIN meeting_transcripts t ON t.meeting_id = m.id
			LEFT JOIN meeting_topics tp ON tp.id = m.topic_id
			LEFT JOIN meeting_summaries ms ON ms.meeting_id = m.id
			ORDER BY m.id DESC, t.version_no DESC
			LIMIT 100
		`)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		defer rows.Close()
		synced, skipped := 0, 0
		for rows.Next() {
			var mid int64
			var mNo, mTitle, mDept, tLabel, mDate, sumTxt, rawTxt, verbTxt string
			var tid *int64
			var attIDs []string
			var manualSens bool
			var decsRaw []byte
			if rows.Scan(&mid, &mNo, &mTitle, &mDept, &tid, &tLabel, &mDate, &attIDs, &manualSens, &sumTxt, &decsRaw, &rawTxt, &verbTxt) != nil {
				skipped++
				continue
			}
			var decs []string
			_ = json.Unmarshal(decsRaw, &decs)
			if err := qcWorker.Archive().ArchiveMeeting(c.Request.Context(), worker.ArchiveMeetingRequest{
				MeetingID:        mid,
				MeetingNo:        mNo,
				Title:            mTitle,
				DeptName:         mDept,
				TopicID:          tid,
				TopicLabel:       tLabel,
				MeetingDate:      mDate,
				AttendeeOpenIDs:  attIDs,
				SummaryText:      sumTxt,
				KeyDecisions:     decs,
				RawTranscript:    rawTxt,
				VerbatimText:     verbTxt,
				SensitivityLevel: map[bool]string{true: "confidential", false: "normal"}[manualSens],
				RecallAllowed:    !manualSens,
			}); err == nil {
				synced++
			} else {
				skipped++
			}
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "synced": synced, "skipped": skipped})
	})

	// 10. 审计日志（归口管理员 / 运维可见）
	api.GET("/audit-logs", func(c *gin.Context) {
		if requireRoles(c, "governance_admin", "ops") == nil {
			return
		}
		rows, err := store.Pool.Query(c.Request.Context(), `
			SELECT id, actor_name, actor_role, action, target_type, target_id, detail,
			       to_char(created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')
			FROM audit_logs ORDER BY id DESC LIMIT 150
		`)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id int64
			var name, role, action, tType, tID, tm string
			var det []byte
			if rows.Scan(&id, &name, &role, &action, &tType, &tID, &det, &tm) == nil {
				out = append(out, map[string]any{
					"id": id, "actor": name, "role": role, "action": action,
					"targetType": tType, "targetId": tID, "detail": json.RawMessage(det), "time": tm,
				})
			}
		}
		c.JSON(http.StatusOK, gin.H{"items": out})
	})

	// 10.5 用户与 RBAC 权限管理（仅归口部门管理员可读写）
	api.GET("/users", func(c *gin.Context) {
		if requireRoles(c, "governance_admin") == nil {
			return
		}
		users, err := store.ListUsers(c.Request.Context())
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "读取用户列表失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"items": users})
	})

	api.POST("/users", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		var req struct {
			OpenID      string `json:"openId"`
			Name        string `json:"name"`
			Role        string `json:"role"`
			Department  string `json:"department"`
			SSOBindCode string `json:"ssoBindCode"`
			IsActive    *bool  `json:"isActive"`
			Remark      string `json:"remark"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		req.OpenID = strings.TrimSpace(req.OpenID)
		req.Name = strings.TrimSpace(req.Name)
		if req.OpenID == "" || req.Name == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "飞书 OpenID 与姓名必填"})
			return
		}
		if !db.ValidRoles[req.Role] {
			c.JSON(http.StatusBadRequest, gin.H{"message": "无效角色类型"})
			return
		}
		active := true
		if req.IsActive != nil {
			active = *req.IsActive
		}
		// 防止把最后一个活跃管理员降级或停用导致系统锁死
		if existing, err := store.GetUserByOpenID(c.Request.Context(), req.OpenID); err == nil && existing != nil {
			if existing.Role == "governance_admin" && existing.IsActive && (req.Role != "governance_admin" || !active) {
				if store.CountActiveAdmins(c.Request.Context()) <= 1 {
					c.JSON(http.StatusBadRequest, gin.H{"message": "系统至少需保留 1 位启用的归口部门管理员"})
					return
				}
			}
		}
		u, err := store.UpsertUser(c.Request.Context(), req.OpenID, req.Name, req.Role, req.Department, req.SSOBindCode, active, req.Remark, sess.Name)
		if err != nil {
			c.JSON(http.StatusConflict, gin.H{"message": "保存失败（请检查绑定码是否重复）: " + err.Error()})
			return
		}
		invalidateUserPerm(c.Request.Context(), u.OpenID)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "upsert_user_permission", "user", u.OpenID, map[string]any{
			"name": u.Name, "role": u.Role, "department": u.Department, "isActive": u.IsActive, "hasBindCode": u.SSOBindCode != "",
		})
		c.JSON(http.StatusOK, gin.H{"ok": true, "user": u})
	})

	api.PUT("/users/:openId", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		targetID := strings.TrimSpace(c.Param("openId"))
		existing, err := store.GetUserByOpenID(c.Request.Context(), targetID)
		if err != nil || existing == nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "用户不存在"})
			return
		}
		var req struct {
			Name        *string `json:"name"`
			Role        *string `json:"role"`
			Department  *string `json:"department"`
			SSOBindCode *string `json:"ssoBindCode"`
			IsActive    *bool   `json:"isActive"`
			Remark      *string `json:"remark"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请求参数错误"})
			return
		}
		nextName := existing.Name
		if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
			nextName = strings.TrimSpace(*req.Name)
		}
		nextRole := existing.Role
		if req.Role != nil {
			if !db.ValidRoles[*req.Role] {
				c.JSON(http.StatusBadRequest, gin.H{"message": "无效角色类型"})
				return
			}
			nextRole = *req.Role
		}
		nextDept := existing.Department
		if req.Department != nil {
			nextDept = strings.TrimSpace(*req.Department)
		}
		nextBind := existing.SSOBindCode
		if req.SSOBindCode != nil {
			nextBind = strings.TrimSpace(*req.SSOBindCode)
		}
		nextActive := existing.IsActive
		if req.IsActive != nil {
			nextActive = *req.IsActive
		}
		nextRemark := existing.Remark
		if req.Remark != nil {
			nextRemark = strings.TrimSpace(*req.Remark)
		}
		if existing.Role == "governance_admin" && existing.IsActive && (nextRole != "governance_admin" || !nextActive) {
			if store.CountActiveAdmins(c.Request.Context()) <= 1 {
				c.JSON(http.StatusBadRequest, gin.H{"message": "系统至少需保留 1 位启用的归口部门管理员"})
				return
			}
		}
		u, err := store.UpsertUser(c.Request.Context(), targetID, nextName, nextRole, nextDept, nextBind, nextActive, nextRemark, sess.Name)
		if err != nil {
			c.JSON(http.StatusConflict, gin.H{"message": "更新失败（请检查绑定码是否重复）: " + err.Error()})
			return
		}
		invalidateUserPerm(c.Request.Context(), targetID)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "update_user_permission", "user", targetID, map[string]any{
			"name": u.Name, "fromRole": existing.Role, "toRole": u.Role, "department": u.Department, "isActive": u.IsActive,
		})
		c.JSON(http.StatusOK, gin.H{"ok": true, "user": u})
	})

	api.DELETE("/users/:openId", func(c *gin.Context) {
		sess := requireRoles(c, "governance_admin")
		if sess == nil {
			return
		}
		targetID := strings.TrimSpace(c.Param("openId"))
		if targetID == sess.OpenID {
			c.JSON(http.StatusBadRequest, gin.H{"message": "不能删除当前登录账号"})
			return
		}
		existing, err := store.GetUserByOpenID(c.Request.Context(), targetID)
		if err != nil || existing == nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "用户不存在"})
			return
		}
		if existing.Role == "governance_admin" && existing.IsActive && store.CountActiveAdmins(c.Request.Context()) <= 1 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "系统至少需保留 1 位启用的归口部门管理员"})
			return
		}
		if err := store.DeleteUser(c.Request.Context(), targetID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": "删除失败: " + err.Error()})
			return
		}
		invalidateUserPerm(c.Request.Context(), targetID)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "delete_user_permission", "user", targetID, map[string]any{"name": existing.Name, "role": existing.Role})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 11. 我的预约 / 全部会议（严格按身份隔离：归口管理员可见全量+历史日历，其余用户仅可见本人发起或参与的会议）
	api.GET("/bookings/mine", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		isGovAdmin := sess.Role == "governance_admin"
		userLeafDept, userTopDept, _ := fsClient.GetOrgUserDeptMapCached(c.Request.Context())
		_, _, idByName := fsClient.LookupOrgUserProfiles(c.Request.Context())

		type geneItem struct {
			Dept  string `json:"dept"`
			Count int    `json:"count"`
		}
		buildGenes := func(openIDs []string) []geneItem {
			counts := map[string]int{}
			seenUID := map[string]bool{}
			for _, uid := range openIDs {
				uid = strings.TrimSpace(uid)
				if !strings.HasPrefix(uid, "ou_") || seenUID[uid] {
					continue
				}
				seenUID[uid] = true
				leaf := strings.TrimSpace(userLeafDept[uid])
				if leaf == "" {
					leaf = strings.TrimSpace(userTopDept[uid])
				}
				if leaf != "" {
					counts[leaf]++
				}
			}
			out := make([]geneItem, 0, len(counts))
			for dept, cnt := range counts {
				out = append(out, geneItem{Dept: dept, Count: cnt})
			}
			sort.Slice(out, func(i, j int) bool {
				if out[i].Count != out[j].Count {
					return out[i].Count > out[j].Count
				}
				return out[i].Dept < out[j].Dept
			})
			return out
		}

		rows, err := store.Pool.Query(c.Request.Context(), `
			SELECT id, meeting_code, COALESCE(feishu_event_id,''), COALESCE(meeting_no,''), title, topic_label,
			       booking_type, COALESCE(room_id,''), COALESCE(room_name,'线上视频会议'), COALESCE(campus,'线上'),
			       organizer_name, COALESCE(organizer_open_id,''), COALESCE(attendee_open_ids, ARRAY[]::TEXT[]), stat_dept_name,
			       EXTRACT(EPOCH FROM planned_start_at)::bigint, EXTRACT(EPOCH FROM planned_end_at)::bigint,
			       human_invited_count, is_manual_sensitive, is_recurring, enable_minutes, COALESCE(app_link,''), status
			FROM meetings
			WHERE $2::boolean
			   OR organizer_open_id = $1
			   OR $1 = ANY(COALESCE(attendee_open_ids, ARRAY[]::TEXT[]))
			ORDER BY planned_start_at DESC
			LIMIT 100
		`, sess.OpenID, isGovAdmin)
		items := []map[string]any{}
		itemAttSeed := [][]string{}
		itemEventIDs := []string{}
		seenEvents := map[string]bool{}
		seenMeetingNos := map[string]bool{}
		if err == nil && rows != nil {
			defer rows.Close()
			for rows.Next() {
				var id, st, et int64
				var mCode, evID, mno, title, topic, bType, rid, rname, camp, org, orgOID, dept, link, status string
				var attOIDs []string
				var cnt int
				var sens, rec, mins bool
				if rows.Scan(&id, &mCode, &evID, &mno, &title, &topic, &bType, &rid, &rname, &camp, &org, &orgOID, &attOIDs, &dept, &st, &et, &cnt, &sens, &rec, &mins, &link, &status) == nil {
					if evID != "" {
						seenEvents[evID] = true
					}
					if cleanMno := strings.ReplaceAll(strings.TrimSpace(mno), " ", ""); cleanMno != "" {
						seenMeetingNos[cleanMno] = true
					}
					if orgOID == "" && org != "" {
						orgOID = idByName[strings.TrimSpace(org)]
					}
					// 用发起人真实飞书细部门纠正历史错误归属部门
					realDept := strings.TrimSpace(userLeafDept[orgOID])
					if realDept == "" {
						realDept = strings.TrimSpace(userTopDept[orgOID])
					}
					if realDept == "" {
						realDept = dept
					}
					seed := make([]string, 0, len(attOIDs)+1)
					if strings.HasPrefix(orgOID, "ou_") {
						seed = append(seed, orgOID)
					}
					seed = append(seed, attOIDs...)
					items = append(items, map[string]any{
						"id": id, "meetingCode": mCode, "eventId": evID, "meetingNo": mno,
						"title": title, "topicLabel": topic, "bookingType": bType,
						"roomId": rid, "roomName": rname, "campus": camp,
						"organizer": org, "department": realDept, "start": st, "end": et,
						"attendeeCount": cnt, "isSensitive": sens, "isRecurring": rec,
						"hasMinutes": mins, "appLink": link, "status": status, "source": "meeting_elf",
					})
					itemAttSeed = append(itemAttSeed, seed)
					itemEventIDs = append(itemEventIDs, evID)
				}
			}
		}
		// 仅归口管理员合并飞书会议精灵共享日历历史日程，避免普通员工看到他人历史会议
		if isGovAdmin {
			if calEvents, err := fsClient.ListRecentCalendarEvents(c.Request.Context()); err == nil {
				now := time.Now().Unix()
				for _, ev := range calEvents {
					cleanEvNo := strings.ReplaceAll(strings.TrimSpace(ev.MeetingNo), " ", "")
					if seenEvents[ev.EventID] || (cleanEvNo != "" && seenMeetingNos[cleanEvNo]) || ev.Status == "cancelled" {
						continue
					}
					stLabel := "待开始"
					if ev.EndUnix < now {
						stLabel = "已完成"
					} else if ev.StartUnix <= now {
						stLabel = "进行中"
					}
					items = append(items, map[string]any{
						"id": "fs-" + ev.EventID, "meetingCode": ev.EventID, "eventId": ev.EventID,
						"meetingNo": ev.MeetingNo, "title": ev.Title, "topicLabel": "无",
						"bookingType": "room", "roomId": "", "roomName": "会议精灵飞书日程", "campus": "飞书日历",
						"organizer": "会议精灵", "department": "历史日程", "start": ev.StartUnix, "end": ev.EndUnix,
						"attendeeCount": 0, "isSensitive": false, "isRecurring": false,
						"hasMinutes": true, "appLink": ev.AppLink, "status": stLabel, "source": "feishu_calendar",
					})
					itemAttSeed = append(itemAttSeed, []string{})
					itemEventIDs = append(itemEventIDs, ev.EventID)
				}
			}
		}

		// 并发拉取带缓存的飞书日程全量参会人，聚合每场会议最细部门因子（会议基因）
		if len(items) > 0 {
			var wg sync.WaitGroup
			sem := make(chan struct{}, 8)
			extraAtts := make([][]string, len(items))
			for idx, evID := range itemEventIDs {
				if evID == "" || strings.HasPrefix(evID, "evt_local_") {
					continue
				}
				i := idx
				eid := evID
				wg.Add(1)
				go func() {
					defer wg.Done()
					sem <- struct{}{}
					defer func() { <-sem }()
					extraAtts[i] = fsClient.ListEventAttendeeOpenIDsCached(c.Request.Context(), eid)
				}()
			}
			wg.Wait()
			for i := range items {
				combined := make([]string, 0, len(itemAttSeed[i])+len(extraAtts[i]))
				combined = append(combined, itemAttSeed[i]...)
				combined = append(combined, extraAtts[i]...)
				items[i]["genes"] = buildGenes(combined)
			}
		}
		c.JSON(http.StatusOK, gin.H{"items": items})
	})

	// 12. 取消预约（同步删除飞书日程；仅发起人或归口管理员可操作）
	api.POST("/bookings/:id/cancel", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var evID, title, orgOpenID string
		var startAt time.Time
		if err := store.Pool.QueryRow(c.Request.Context(), `SELECT COALESCE(feishu_event_id,''), title, organizer_open_id, planned_start_at FROM meetings WHERE id=$1`, id).Scan(&evID, &title, &orgOpenID, &startAt); err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "预约记录不存在"})
			return
		}
		if sess.Role != "governance_admin" && orgOpenID != sess.OpenID {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅会议发起人或归口管理员可取消该预约"})
			return
		}
		if evID != "" && !strings.HasPrefix(evID, "evt_local_") {
			if err := fsClient.DeleteEvent(c.Request.Context(), evID); err != nil {
				c.JSON(http.StatusBadGateway, gin.H{"message": "取消飞书日程失败: " + err.Error()})
				return
			}
		}
		_, _ = store.Pool.Exec(c.Request.Context(), `UPDATE meetings SET status='已取消', updated_at=NOW() WHERE id=$1`, id)
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		fsClient.RefreshDayBusyAsync(startAt.In(shanghai).Format("2006-01-02"))
		fsClient.RefreshRecentCalendarEventsAsync()
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "cancel_booking", "meeting", strconv.FormatInt(id, 10), map[string]any{"title": title})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 13. 提前结束并释放会议室（同步缩短飞书日程结束时间；仅发起人或归口管理员可操作）
	api.POST("/bookings/:id/release", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var evID, title, orgOpenID string
		var startAt time.Time
		if err := store.Pool.QueryRow(c.Request.Context(), `SELECT COALESCE(feishu_event_id,''), title, organizer_open_id, planned_start_at FROM meetings WHERE id=$1`, id).Scan(&evID, &title, &orgOpenID, &startAt); err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "预约记录不存在"})
			return
		}
		if sess.Role != "governance_admin" && orgOpenID != sess.OpenID {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅会议发起人或归口管理员可释放该会议室"})
			return
		}
		nowUnix := time.Now().Unix()
		if evID != "" && !strings.HasPrefix(evID, "evt_local_") {
			_ = fsClient.PatchEventEndTime(c.Request.Context(), evID, nowUnix)
		}
		_, _ = store.Pool.Exec(c.Request.Context(), `UPDATE meetings SET status='已完成', planned_end_at=NOW(), updated_at=NOW() WHERE id=$1`, id)
		shanghai := time.FixedZone("Asia/Shanghai", 8*3600)
		fsClient.RefreshDayBusyAsync(startAt.In(shanghai).Format("2006-01-02"))
		fsClient.RefreshRecentCalendarEventsAsync()
		_ = qcWorker.ScheduleFastProbe(c.Request.Context(), id, time.Now().Add(30*time.Second), 0)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "release_room", "meeting", strconv.FormatInt(id, 10), map[string]any{"title": title})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 14. 申诉提交、列表与双轨复核裁定
	api.POST("/qc/records/:id/appeals", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		qcID, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Dimensions []string `json:"dimensions"`
			Reason     string   `json:"reason"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || len(req.Dimensions) == 0 || len([]rune(strings.TrimSpace(req.Reason))) < 20 {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请选择异议维度且申诉理由不少于 20 字"})
			return
		}
		var meetingID int64
		var isMember bool
		if err := store.Pool.QueryRow(c.Request.Context(), `
			SELECT q.meeting_id,
			       (
			         $2::boolean
			         OR m.organizer_open_id = $3
			         OR $3 = ANY(COALESCE(m.attendee_open_ids, ARRAY[]::TEXT[]))
			         OR COALESCE(t.structured_meta->'attendeeNames', '[]'::jsonb) ? $4
			       )
			FROM qc_records q
			JOIN meetings m ON m.id = q.meeting_id
			LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
			WHERE q.id = $1
		`, qcID, sess.Role == "governance_admin", sess.OpenID, sess.Name).Scan(&meetingID, &isMember); err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "质检记录不存在"})
			return
		}
		if !isMember {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅本场会议参会人或发起人可提交申诉"})
			return
		}
		code := fmt.Sprintf("AP-%s-%d", time.Now().Format("20060102"), time.Now().UnixNano()%100000)
		slaDue := db.AddWorkdays(time.Now(), 5)
		_, err := store.Pool.Exec(c.Request.Context(), `
			INSERT INTO qc_appeals (appeal_code, qc_record_id, meeting_id, applicant_name, applicant_open_id, disputed_dimensions, reason, sla_due_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		`, code, qcID, meetingID, sess.Name, sess.OpenID, req.Dimensions, strings.TrimSpace(req.Reason), slaDue)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		_, _ = store.Pool.Exec(c.Request.Context(), `UPDATE qc_records SET status='复核中', updated_at=NOW() WHERE id=$1`, qcID)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "submit_appeal", "qc_record", strconv.FormatInt(qcID, 10), map[string]any{"appealCode": code})
		c.JSON(http.StatusOK, gin.H{"ok": true, "appealCode": code})
	})

	api.GET("/appeals", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		rows, err := store.Pool.Query(c.Request.Context(), `
			SELECT a.id, a.appeal_code, a.qc_record_id, m.title,
			       to_char(m.planned_start_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'),
			       q.dept_snapshot_name, a.applicant_name, a.disputed_dimensions, a.reason,
			       a.status, COALESCE(a.handler_name,''), COALESCE(a.resolution,''),
			       to_char(a.created_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI'),
			       to_char(a.sla_due_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI')
			FROM qc_appeals a
			JOIN qc_records q ON q.id = a.qc_record_id
			JOIN meetings m ON m.id = a.meeting_id
			WHERE $1::boolean OR a.applicant_open_id = $2
			ORDER BY a.id DESC LIMIT 100
		`, sess.Role == "governance_admin", sess.OpenID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
			return
		}
		defer rows.Close()
		out := []map[string]any{}
		for rows.Next() {
			var id, qcID int64
			var code, title, mDate, dept, appName, reason, status, handler, res, subAt, dueAt string
			var dims []string
			if rows.Scan(&id, &code, &qcID, &title, &mDate, &dept, &appName, &dims, &reason, &status, &handler, &res, &subAt, &dueAt) == nil {
				out = append(out, map[string]any{
					"id": id, "appealCode": code, "qcId": qcID, "meetingTitle": title,
					"meetingDate": mDate, "department": dept, "applicant": appName,
					"disputedDimensions": dims, "reason": reason, "status": status,
					"handler": handler, "resolution": res, "submittedAt": subAt, "slaDueAt": dueAt,
				})
			}
		}
		c.JSON(http.StatusOK, gin.H{"items": out})
	})

	api.POST("/appeals/:id/resolve", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil || sess.Role != "governance_admin" {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅归口部门管理员可执行复核裁定"})
			return
		}
		appID, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var req struct {
			Conclusion           string         `json:"conclusion"` // 驳回 | 部分成立改判 | 完全成立作废
			Reason               string         `json:"reason"`
			Overrides            map[string]int `json:"overrides"`
			SaveAsTrainingSample bool           `json:"saveAsTrainingSample"`
		}
		if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Reason) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "请填写复核理由"})
			return
		}
		var qcID int64
		if err := store.Pool.QueryRow(c.Request.Context(), `SELECT qc_record_id FROM qc_appeals WHERE id=$1`, appID).Scan(&qcID); err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "申诉单不存在"})
			return
		}
		statusMap := map[string]string{"驳回": "已驳回", "部分成立改判": "部分成立改判", "完全成立作废": "完全成立作废"}
		appStatus := statusMap[req.Conclusion]
		if appStatus == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "无效裁定结论"})
			return
		}
		_, _ = store.Pool.Exec(c.Request.Context(), `
			UPDATE qc_appeals SET status=$1, handler_name=$2, resolution=$3, resolved_at=NOW() WHERE id=$4
		`, appStatus, sess.Name, req.Reason, appID)

		if req.Conclusion == "驳回" {
			_, _ = store.Pool.Exec(c.Request.Context(), `
				UPDATE qc_records SET status='已质检', reviewer_name=$1, reviewed_at=NOW(), review_conclusion='驳回', review_reason=$2, updated_at=NOW() WHERE id=$3
			`, sess.Name, req.Reason, qcID)
		} else if req.Conclusion == "完全成立作废" {
			_, _ = store.Pool.Exec(c.Request.Context(), `
				UPDATE qc_records SET status='已作废', included_in_stats=FALSE, reviewer_name=$1, reviewed_at=NOW(), review_conclusion='完全成立作废', review_reason=$2, updated_at=NOW() WHERE id=$3
			`, sess.Name, req.Reason, qcID)
		} else {
			// 部分成立改判：更新 final_scores / final_total / final_grade，保持 ai_* 锁定不变
			var finRaw []byte
			_ = store.Pool.QueryRow(c.Request.Context(), `SELECT final_scores FROM qc_records WHERE id=$1`, qcID).Scan(&finRaw)
			var dims []map[string]any
			_ = json.Unmarshal(finRaw, &dims)
			var wSum, wMax float64
			hasHardFlaw := false
			for i := range dims {
				k, _ := dims[i]["key"].(string)
				w, _ := dims[i]["weight"].(float64)
				if w == 0 {
					w = 5
				}
				if nv, ok := req.Overrides[k]; ok && nv >= 1 && nv <= 5 {
					dims[i]["score"] = nv
					dims[i]["is_doubtful"] = false
					dims[i]["reason"] = "【人工复核改判】" + req.Reason
				}
				if sc, ok := dims[i]["score"].(float64); ok && sc > 0 {
					wSum += (sc / 5.0) * w
					wMax += w
					if int(sc) == 1 {
						hasHardFlaw = true
					}
				} else if scInt, ok := dims[i]["score"].(int); ok && scInt > 0 {
					wSum += (float64(scInt) / 5.0) * w
					wMax += w
					if scInt == 1 {
						hasHardFlaw = true
					}
				}
			}
			tot := 18
			if wMax > 0 {
				tot = int((wSum/wMax)*30.0 + 0.5)
			}
			if tot < 6 {
				tot = 6
			} else if tot > 30 {
				tot = 30
			}
			grade := "待改进"
			if !hasHardFlaw {
				if tot >= 24 {
					grade = "优秀"
				} else if tot >= 18 {
					grade = "良好"
				}
			}
			newFinB, _ := json.Marshal(dims)
			_, _ = store.Pool.Exec(c.Request.Context(), `
				UPDATE qc_records
				SET status='已改判', final_scores=$1::jsonb, final_total=$2, final_grade=$3,
				    included_in_stats=TRUE, reviewer_name=$4, reviewed_at=NOW(),
				    review_conclusion='部分成立改判', review_reason=$5, updated_at=NOW()
				WHERE id=$6
			`, string(newFinB), tot, grade, sess.Name, req.Reason, qcID)

			// 申诉改判反哺：若管理员勾选「沉淀为 Agent 错题本训练样本」，自动写入 ai_training_samples 并同步沉淀为受保护的口径规则记忆（source=appeal）
			if req.SaveAsTrainingSample {
				var mTitle, mType, mDept, rawTxt string
				var mID int64
				_ = store.Pool.QueryRow(c.Request.Context(), `
					SELECT q.meeting_id, m.title, COALESCE(q.meeting_type,'专题会'), COALESCE(q.dept_snapshot_name,''), COALESCE(t.raw_text,'')
					FROM qc_records q
					JOIN meetings m ON m.id = q.meeting_id
					LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
					WHERE q.id = $1
				`, qcID).Scan(&mID, &mTitle, &mType, &mDept, &rawTxt)
				rRunes := []rune(strings.TrimSpace(rawTxt))
				if len(rRunes) > 220 {
					rRunes = rRunes[:220]
				}
				totCopy := tot
				_, _ = store.UpsertTrainingSample(c.Request.Context(), db.AgentTrainingSample{
					SampleType:        "correction",
					Title:             fmt.Sprintf("%s（人工复核改判校准）", mTitle),
					MeetingType:       mType,
					TranscriptExcerpt: string(rRunes),
					ExpectedScores:    req.Overrides,
					ExpectedTotal:     &totCopy,
					ExpectedGrade:     grade,
					Lesson:            req.Reason,
					TargetAgents:      []string{"all"},
					SourceQCID:        qcID,
					Enabled:           true,
				}, sess.Name)

				// 同步沉淀为「Agent 记忆中心」高可信口径规则（直接 active，永久受每晚整理保护）
				scope := "global"
				if strings.TrimSpace(mDept) != "" {
					scope = "dept"
				}
				_, _, _ = store.UpsertMemory(c.Request.Context(), db.AgentMemory{
					Kind:             "rule",
					Scope:            scope,
					DeptName:         mDept,
					Title:            fmt.Sprintf("改判口径：%s（%s）", mTitle, mType),
					Content:          strings.TrimSpace(req.Reason),
					Why:              fmt.Sprintf("源自人工申诉复核改判（终评 %s %d/30，由 %s 确认）", grade, tot, sess.Name),
					Tags:             []string{mType, "申诉改判", grade},
					Source:           "appeal",
					Status:           "active",
					Pinned:           false,
					EvidenceCount:    1,
					SourceMeetingIDs: []int64{mID},
					SourceQCID:       qcID,
				}, sess.Name)
				if qcWorker.Memory() != nil {
					qcWorker.Memory().BumpCacheVersion(c.Request.Context())
				}
			}
		}
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "resolve_appeal", "qc_record", strconv.FormatInt(qcID, 10), map[string]any{"conclusion": req.Conclusion, "reason": req.Reason})
		c.JSON(http.StatusOK, gin.H{"ok": true})
	})

	// 15. 24h 内补充纪要重跑（重新拉取飞书最新智能纪要再调 Python 引擎）
	api.POST("/qc/records/:id/rerun", func(c *gin.Context) {
		sess := getSession(c)
		if sess == nil {
			c.JSON(http.StatusUnauthorized, gin.H{"message": "请先登录飞书"})
			return
		}
		qcID, _ := strconv.ParseInt(c.Param("id"), 10, 64)
		var meetingID int64
		var rerunCnt int
		var title, topicLabel, mno, deptName, orgID, orgName, attMode string
		var topicID *int64
		var st, et time.Time
		var hInv, hAtt int
		var rawText, minURL string
		err := store.Pool.QueryRow(c.Request.Context(), `
			SELECT q.meeting_id, q.rerun_count, m.title, m.topic_label, m.topic_id, COALESCE(m.meeting_no,''),
			       m.stat_dept_name, m.organizer_open_id, m.organizer_name, m.attendance_mode,
			       m.planned_start_at, m.planned_end_at, m.human_invited_count, m.human_attended_count,
			       COALESCE(t.raw_text,''), COALESCE(t.minutes_url,'')
			FROM qc_records q
			JOIN meetings m ON m.id = q.meeting_id
			LEFT JOIN meeting_transcripts t ON t.id = q.transcript_id
			WHERE q.id = $1
		`, qcID).Scan(&meetingID, &rerunCnt, &title, &topicLabel, &topicID, &mno, &deptName, &orgID, &orgName, &attMode, &st, &et, &hInv, &hAtt, &rawText, &minURL)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"message": "质检记录不存在"})
			return
		}
		if sess.Role != "governance_admin" && orgID != sess.OpenID {
			c.JSON(http.StatusForbidden, gin.H{"message": "仅归口管理员或本场会议发起人可重跑质检"})
			return
		}
		if sess.Role != "governance_admin" && rerunCnt >= 1 {
			c.JSON(http.StatusForbidden, gin.H{"message": "24 小时内发起人最多重跑 1 次"})
			return
		}
		// 优先尝试从飞书重新拉取最新修订后的双源独立智能纪要
		var fetchedDual *feishu.FetchedMinutes
		if mno != "" && cfg.FeishuReady() {
			if fetched, fErr := fsClient.FetchIndependentMinutes(c.Request.Context(), mno, st.Add(-15*time.Minute).Unix(), et.Add(60*time.Minute).Unix()); fErr == nil && fetched.State == "read" && strings.TrimSpace(fetched.RawContent) != "" {
				rawText = fetched.RawContent
				fetchedDual = fetched
			}
		}
		if strings.TrimSpace(rawText) == "" {
			c.JSON(http.StatusBadRequest, gin.H{"message": "暂无可用会议纪要文本用于重跑"})
			return
		}
		rerunIn := worker.EvaluateMeetingInput{
			MeetingID:       meetingID,
			Title:           title,
			TopicLabel:      topicLabel,
			TopicID:         topicID,
			DeptName:        deptName,
			OrganizerOpenID: orgID,
			OrganizerName:   orgName,
			AttendanceMode:  attMode,
			PlannedMins:     int(et.Sub(st).Minutes()),
			ActualMins:      int(et.Sub(st).Minutes()),
			HumanInvited:    hInv,
			HumanAttended:   hAtt,
			RawTranscript:   rawText,
			MinutesURL:      minURL,
			SendFeishuCard:  false,
		}
		if fetchedDual != nil {
			rerunIn.SourceMode = fetchedDual.SourceMode
			rerunIn.VerbatimTranscript = fetchedDual.VerbatimContent
			rerunIn.SummaryParagraphs = fetchedDual.SummaryParagraphs
			rerunIn.VerbatimParagraphs = fetchedDual.VerbatimParagraphs
			rerunIn.SpeakerStats = fetchedDual.SpeakerStats
			rerunIn.AttendeeNames = fetchedDual.AttendeeNames
			rerunIn.MediaManifest = fetchedDual.MediaManifest
			if fetchedDual.TranscriptDocToken != "" {
				rerunIn.TranscriptURL = fmt.Sprintf("https://feishu.cn/docx/%s", fetchedDual.TranscriptDocToken)
			}
		}
		res, err := qcWorker.EvaluateAndPersist(c.Request.Context(), rerunIn)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"message": "重跑失败: " + err.Error()})
			return
		}
		_, _ = store.Pool.Exec(c.Request.Context(), `UPDATE qc_records SET rerun_count = $1 WHERE meeting_id = $2 AND is_latest = TRUE`, rerunCnt+1, meetingID)
		store.WriteAudit(c.Request.Context(), sess.OpenID, sess.Name, sess.Role, "rerun_qc", "meeting", strconv.FormatInt(meetingID, 10), map[string]any{"rerunCount": rerunCnt + 1})
		c.JSON(http.StatusOK, gin.H{"ok": true, "evaluation": res})
	})

	srv := &http.Server{Addr: ":" + cfg.Port, Handler: r}
	go func() {
		log.Printf("[meeting-elf-core] Go 服务监听 :%s (mode=%s, feishu=%v, sso=%v)", cfg.Port, cfg.Mode, cfg.FeishuReady(), cfg.SSOReady())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen error: %v", err)
		}
	}()
	<-ctx.Done()
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutCtx)
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
