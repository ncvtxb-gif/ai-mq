package config

import (
	"encoding/json"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	Port                 string
	Mode                 string // api | worker | all
	PodName              string
	WorkerPoolGroup      string
	WorkerMaxConcurrency int
	ShadowMaxConcurrency int
	FeishuQPSLimit       int
	PGMaxConns           int
	DatabaseURL          string
	RedisAddr            string
	RedisPassword        string
	OpenSearchURL        string
	OpenSearchUser       string
	OpenSearchPass       string
	OpenSearchIndex      string
	AIEngineURL          string
	AIShadowURL          string // B 组（Hermes）引擎地址，为空则不做 B 组影子对比
	AIShadowGroup        string
	AIGroupCURL          string // C 组（Qwen4-Max）引擎地址，为空则不做 C 组影子对比
	AIGroupCGroup        string
	AIGroupDURL          string // D 组（Kimi K3.1 Pro）第 3 裁判引擎地址
	AIGroupDGroup        string
	PublicOrigin         string
	FeishuAppID          string
	FeishuSecret         string
	FeishuCalendar       string
	SSOApp               string
	SSOClientID          string
	SSOClientSec         string
	SSOSubjects          map[string]string
	BookingPeople        map[string]string
	AdminOpenIDs         map[string]bool
	DevBypassAuth        bool
}

func Load() *Config {
	host, _ := os.Hostname()
	podName := envOr("POD_NAME", host)
	if podName == "" {
		podName = "meeting-elf-local"
	}
	c := &Config{
		Port:                 envOr("PORT", "8080"),
		Mode:                 envOr("RUN_MODE", "all"),
		PodName:              podName,
		WorkerPoolGroup:      envOr("WORKER_POOL_GROUP", "hot-standby"),
		WorkerMaxConcurrency: envInt("WORKER_MAX_CONCURRENCY", 10),
		ShadowMaxConcurrency: envInt("SHADOW_MAX_CONCURRENCY", 4),
		FeishuQPSLimit:       envInt("FEISHU_QPS_LIMIT", 25),
		PGMaxConns:           envInt("PG_MAX_CONNS", 15),
		DatabaseURL:          envOr("DATABASE_URL", "postgres://meeting:meeting@postgres:5432/meeting_elf?sslmode=disable"),
		RedisAddr:            envOr("REDIS_ADDR", "redis:6379"),
		RedisPassword:        os.Getenv("REDIS_PASSWORD"),
		OpenSearchURL:        strings.TrimRight(os.Getenv("OPENSEARCH_URL"), "/"),
		OpenSearchUser:       os.Getenv("OPENSEARCH_USERNAME"),
		OpenSearchPass:       os.Getenv("OPENSEARCH_PASSWORD"),
		OpenSearchIndex:      envOr("OPENSEARCH_ARCHIVE_INDEX", "meeting_archive_chunks_v1"),
		AIEngineURL:          strings.TrimRight(envOr("AI_ENGINE_URL", "http://meeting-elf-ai:8000"), "/"),
		AIShadowURL:          strings.TrimRight(os.Getenv("AI_SHADOW_ENGINE_URL"), "/"),
		AIShadowGroup:        envOr("AI_SHADOW_GROUP", "hermes"),
		AIGroupCURL:          strings.TrimRight(os.Getenv("AI_GROUP_C_ENGINE_URL"), "/"),
		AIGroupCGroup:        envOr("AI_GROUP_C_GROUP", "qwen"),
		AIGroupDURL:          strings.TrimRight(os.Getenv("AI_GROUP_D_ENGINE_URL"), "/"),
		AIGroupDGroup:        envOr("AI_GROUP_D_GROUP", "kimi"),
		PublicOrigin:         strings.TrimRight(os.Getenv("PUBLIC_ORIGIN"), "/"),
		FeishuAppID:          os.Getenv("FEISHU_APP_ID"),
		FeishuSecret:         os.Getenv("FEISHU_APP_SECRET"),
		FeishuCalendar:       os.Getenv("FEISHU_CALENDAR_ID"),
		SSOApp:               os.Getenv("SSO_APP"),
		SSOClientID:          os.Getenv("SSO_CLIENT_ID"),
		SSOClientSec:         os.Getenv("SSO_CLIENT_SECRET"),
		SSOSubjects:          map[string]string{},
		BookingPeople:        map[string]string{},
		AdminOpenIDs:         map[string]bool{},
		DevBypassAuth:        os.Getenv("DEV_BYPASS_AUTH") == "true",
	}

	if raw := os.Getenv("SSO_SUBJECTS"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &c.SSOSubjects)
	}
	if raw := os.Getenv("BOOKING_ATTENDEES"); raw != "" {
		_ = json.Unmarshal([]byte(raw), &c.BookingPeople)
	}
	if raw := os.Getenv("ADMIN_OPEN_IDS"); raw != "" {
		for _, id := range strings.Split(raw, ",") {
			if s := strings.TrimSpace(id); s != "" {
				c.AdminOpenIDs[s] = true
			}
		}
	}
	return c
}

func (c *Config) SSOReady() bool {
	return c.PublicOrigin != "" && c.SSOApp != "" && c.SSOClientID != "" && c.SSOClientSec != ""
}

func (c *Config) FeishuReady() bool {
	return c.FeishuAppID != "" && c.FeishuSecret != ""
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}
