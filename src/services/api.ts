export interface SessionInfo {
  ready: boolean;
  authenticated: boolean;
  account: string | null;
  selfId?: string;
  role?: string;
  department?: string;
  csrf?: string;
  feishuReady?: boolean;
  loginUrl?: string;
  quickContacts?: { id: string; name: string }[];
}

export interface SystemUserRecord {
  id: number;
  openId: string;
  name: string;
  role: string;
  department: string;
  ssoBindCode: string;
  isActive: boolean;
  remark: string;
  lastLoginAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogItem {
  id: number;
  actor: string;
  role: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
  time: string;
}

export interface SystemStatus {
  postgres: boolean;
  redis: boolean;
  aiEngine: {
    connected: boolean;
    llmConfigured: boolean;
    llmModel: string;
  };
  aiShadow?: {
    enabled: boolean;
    connected: boolean;
    llmConfigured: boolean;
    llmModel: string;
    abGroup: string;
  };
  aiGroupC?: {
    enabled: boolean;
    connected: boolean;
    llmConfigured: boolean;
    llmModel: string;
    abGroup: string;
  };
  feishuReady: boolean;
  buildingsCount: number;
  roomsCount: number;
  ssoReady: boolean;
}

export interface QCABSummary {
  runs: number;
  evaluatedRate: number;
  avgAbsScoreDiff: number;
  gradeAgreeRate: number;
  typeAgreeRate: number;
  avgQuoteVerified: number;
  avgLatencyMs: number;
}

export interface QCActiveJob {
  meetingId: number;
  title: string;
  roomName: string;
  stage: string;
  podName: string;
  startedAt: number;
}

export interface QCWorkerPodStatus {
  podName: string;
  poolGroup: string;
  status: 'standby' | 'busy';
  maxSlots: number;
  busySlots: number;
  idleSlots: number;
  shadowMax: number;
  shadowBusy: number;
  totalDone: number;
  totalFailed: number;
  startedAt: number;
  lastHeartbeat: number;
  currentJobs: QCActiveJob[];
}

export interface JudgeAgentCfg {
  enabled: boolean;
  label: string;
  model: string;
  pods: number;
  timeoutSec: number;
}

export interface PipelineConfig {
  version: string;
  updatedBy?: string;
  updatedAt?: string;
  trigger: {
    pollSec: number;
    sweepSec: number;
    overtimeHours: number;
    waitSummarySec: number;
  };
  workerPool: {
    standbyPods: number;
    hpaMaxPods: number;
    slotsPerPod: number;
    shadowPerPod: number;
  };
  feishuLimiter: {
    feishuQps: number;
    retryMax: number;
    dualSource: boolean;
  };
  hardGate: {
    minMinutes: number;
    minHumans: number;
    minChars: number;
  };
  primaryAI: {
    aiPods: number;
    llmConcurrency: number;
    avgSec: number;
    autoRetry429: boolean;
  };
  feishuPush: {
    pushAllAttendees: boolean;
    includeMinutesBtn: boolean;
    allowRecall: boolean;
  };
  judges: {
    hermes: JudgeAgentCfg;
    kimi: JudgeAgentCfg;
    qwen: JudgeAgentCfg;
  };
  tribunal: {
    enabled: boolean;
    mode: 'async_audit' | 'sync_gate';
    quorum: number;
    maxScoreDiff: number;
    syncTimeoutSec: number;
    onDispute: 'flag_review' | 'median_calibrate' | 'block_push';
  };
  nodePositions: Record<string, { x: number; y: number }>;
}

export interface JudgeVote {
  agent: string;
  label: string;
  model: string;
  status: string;
  total: number | null;
  grade: string;
  diff: number | null;
  vote: 'APPROVE' | 'CHALLENGE' | 'ABSTAIN';
  reason: string;
  latencyMs: number;
}

export interface TribunalVerdict {
  enabled: boolean;
  mode: string;
  status: 'CONSENSUS_APPROVED' | 'CONSENSUS_DISPUTED' | 'SPLIT_DECISION' | 'SKIPPED';
  verdictLabel: string;
  approveVotes: number;
  challengeVotes: number;
  abstainVotes: number;
  quorum: number;
  maxScoreDiff: number;
  primaryTotal: number;
  primaryGrade: string;
  medianTotal: number;
  medianGrade: string;
  calibrated: boolean;
  pushBlocked: boolean;
  onDispute: string;
  votes: JudgeVote[];
  decidedAt: string;
}

export interface RecentTribunalRecord {
  qcId: number;
  title: string;
  primaryTotal: number;
  primaryGrade: string;
  verdict: TribunalVerdict;
  updatedAt: string;
}

export interface QCConcurrencySnapshot {
  summary: {
    standbyPods: number;
    idlePods: number;
    busyPods: number;
    totalSlots: number;
    usedSlots: number;
    idleSlots: number;
    shadowBusy: number;
    shadowMax: number;
    activeCount: number;
    queuedProbes: number;
    completedToday: number;
    avgLatencySec: number;
    feishuQpsLimit: number;
    maxConnsPerPod: number;
    timestamp: number;
  };
  workers: QCWorkerPodStatus[];
  activeJobs: QCActiveJob[];
  queuedProbes: {
    meetingId: number;
    title: string;
    roomName: string;
    attempt: number;
    scheduledAt: string;
    dueInSec: number;
  }[];
  recentRuns: {
    id: number;
    meetingId: number;
    title: string;
    roomName: string;
    trigger: string;
    attempt: number;
    stage: string;
    status: string;
    message: string;
    durationMs: number;
    createdAt: string;
  }[];
  recentTribunals?: RecentTribunalRecord[];
  pipelineConfig?: PipelineConfig;
}

export interface TypeWeightRuleConfig {
  meetingType: string;
  weights: {
    goal: number;
    discussion: number;
    decision: number;
    action: number;
    efficiency: number;
    role: number;
  };
  exemptActionHardFlaw: boolean;
  exemptKeyThreshold: boolean;
}

export interface WeightMatrixConfig {
  version: string;
  updatedAt: string;
  updatedBy: string;
  rules: TypeWeightRuleConfig[];
}

export interface ModelProvider {
  id: string;
  name: string;
  format: string; // 'openai'
  baseUrl: string;
  apiKey?: string;
  apiKeyMask?: string;
  hasApiKey?: boolean;
  models: string[];
  enabled: boolean;
  isDefault?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface AgentBinding {
  agentKey: 'primary' | 'judge1' | 'judge2' | 'judge3' | string;
  displayName: string;
  roleTag: string;
  providerId: string;
  model: string;
  temperature: number;
  personaPrompt: string;
  enabled: boolean;
  enableTraining: boolean;
}

export interface AgentBindingsConfig {
  updatedAt?: string;
  updatedBy?: string;
  agents: Record<string, AgentBinding>;
}

export interface AgentTrainingSample {
  id: string;
  sampleType: 'benchmark' | 'correction';
  title: string;
  meetingType: string;
  transcriptExcerpt: string;
  expectedScores: Record<string, number>;
  expectedTotal: number | null;
  expectedGrade: string;
  lesson: string;
  targetAgents: string[];
  sourceQcId?: number;
  enabled: boolean;
  createdBy?: string;
  createdAt?: string;
}

export interface FeishuContact {
  id: string;
  name: string;
  department?: string;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.message || `HTTP ${resp.status}`);
  }
  return data as T;
}

export const api = {
  getSession: () => reqJson<SessionInfo>('/api/session'),
  logout: () => reqJson<{ ok: boolean }>('/api/logout', { method: 'POST' }),
  getSystemStatus: () => reqJson<SystemStatus>('/api/v1/system/status'),
  getRooms: (date: string, building?: string, force = false) =>
    reqJson<{
      source: string;
      date: string;
      buildings: { id: string; name: string }[];
      building: string;
      rooms: {
        id: string;
        name: string;
        buildingId: string;
        campus: string;
        floor: string;
        capacity: number;
        disabled: boolean;
        devices: string[];
        busy: [number, number][];
        busyDetails?: {
          start: number;
          end: number;
          uid?: string;
          originalTime?: number;
          title?: string;
          organizer?: string;
          organizerId?: string;
          meetingNo?: string;
          meetingUrl?: string;
        }[];
      }[];
      localBookings: {
        id: number;
        roomId: string;
        title: string;
        topicLabel: string;
        organizer: string;
        department: string;
        start: number;
        end: number;
        isSensitive: boolean;
        status: string;
        meetingNo: string;
      }[];
      checkedAt: number;
    }>(
      `/api/v1/rooms?date=${encodeURIComponent(date)}${
        building ? `&building=${encodeURIComponent(building)}` : ''
      }${force ? '&force=true' : ''}`
    ),
  searchContacts: (q: string) =>
    reqJson<{ people: FeishuContact[] }>(`/api/v1/contacts/search?q=${encodeURIComponent(q)}`),
  getOrgTree: (deptId = '0') =>
    reqJson<{
      deptId: string;
      departments: { id: string; name: string; memberCount: number }[];
      people: FeishuContact[];
    }>(`/api/v1/org/tree?dept_id=${encodeURIComponent(deptId)}`),
  uploadAttachment: async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    const resp = await fetch('/api/v1/attachments/upload', {
      method: 'POST',
      credentials: 'include',
      body: fd,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.message || `HTTP ${resp.status}`);
    return data as { fileToken: string; fileName: string; size: number };
  },
  suggestTopics: (q: string) =>
    reqJson<{ items: { id: number; name: string; meetingCount: number; latestSummary: string }[] }>(
      `/api/v1/topics/suggest?q=${encodeURIComponent(q)}`
    ),
  createBooking: (payload: Record<string, unknown>) =>
    reqJson<{
      id: number;
      meetingCode: string;
      status: string;
      feishu?: {
        status?: string;
        eventId?: string;
        meetingNo?: string;
        link?: string;
        roomStatus?: string;
        message?: string;
      };
    }>('/api/v1/bookings', { method: 'POST', body: JSON.stringify(payload) }),
  getMyBookings: () =>
    reqJson<{
      items: {
        id: number | string;
        meetingCode: string;
        eventId: string;
        meetingNo: string;
        title: string;
        topicLabel: string;
        bookingType: string;
        roomId: string;
        roomName: string;
        campus: string;
        organizer: string;
        department: string;
        start: number;
        end: number;
        attendeeCount: number;
        isSensitive: boolean;
        isRecurring: boolean;
        hasMinutes: boolean;
        appLink: string;
        status: string;
        source: string;
      }[];
    }>('/api/v1/bookings/mine'),
  cancelBooking: (id: number | string) =>
    reqJson<{ ok: boolean }>(`/api/v1/bookings/${id}/cancel`, { method: 'POST' }),
  releaseBooking: (id: number | string) =>
    reqJson<{ ok: boolean }>(`/api/v1/bookings/${id}/release`, { method: 'POST' }),
  getQCRecords: (group: 'a' | 'b' | 'c' = 'a') =>
    reqJson<{ items: Record<string, unknown>[]; group?: string }>(
      `/api/v1/qc/records?group=${group}`
    ),
  getQCABSummary: (group: 'b' | 'c' = 'b') =>
    reqJson<QCABSummary>(`/api/v1/qc/ab/summary?group=${group}`),
  getQCConcurrency: () =>
    reqJson<QCConcurrencySnapshot>('/api/v1/qc/concurrency'),
  getPipelineConfig: () =>
    reqJson<PipelineConfig>('/api/v1/qc/pipeline-config'),
  savePipelineConfig: (cfg: PipelineConfig) =>
    reqJson<{ ok: boolean; config: PipelineConfig; scale?: Record<string, unknown> }>(
      '/api/v1/qc/pipeline-config',
      { method: 'PUT', body: JSON.stringify(cfg) }
    ),
  runLiveTribunalTest: (qcId?: number) =>
    reqJson<{
      ok: boolean;
      qcId: number;
      meetingId: number;
      meetingTitle: string;
      primaryTotal: number;
      primaryGrade: string;
      verdict: TribunalVerdict;
    }>('/api/v1/qc/tribunal/test', {
      method: 'POST',
      body: JSON.stringify({ qcId: qcId || 0 }),
    }),
  fetchMinutesByNo: (payload: {
    meetingNo: string;
    startTime?: string;
    endTime?: string;
    topicLabel?: string;
    deptName?: string;
    title?: string;
    vcMeetingId?: string;
  }) =>
    reqJson<{
      ok: boolean;
      state?: string;
      message?: string;
      fetchedCount?: number;
      totalBriefs?: number;
      fetchedChars?: number;
      evaluation?: Record<string, unknown>;
    }>('/api/v1/qc/fetch-by-no', { method: 'POST', body: JSON.stringify(payload) }),
  previewMinutesByNo: (payload: {
    meetingNo: string;
    startTime?: string;
    endTime?: string;
  }) =>
    reqJson<{
      ok: boolean;
      meetingNo: string;
      totalBriefs: number;
      readableCount: number;
      message?: string;
      items: {
        index: number;
        vcMeetingId: string;
        title: string;
        topicLabel?: string;
        deptName?: string;
        sourceMode?: string;
        startTime: number;
        endTime: number;
        dateLabel: string;
        startHour: number;
        actualMinutes: number;
        humanAttendees: number;
        attendeeNames?: string[];
        imageCount?: number;
        boardCount?: number;
        tableCount?: number;
        charCount: number;
        verbatimCharCount?: number;
        state: string;
        noteDocToken: string;
        minutesUrl: string;
        transcriptUrl?: string;
        rawContent: string;
        verbatimContent?: string;
        summaryParagraphs?: Record<string, unknown>[];
        verbatimParagraphs?: Record<string, unknown>[];
        speakerStats?: {
          speaker: string;
          openId?: string;
          turnCount: number;
          charCount: number;
          sharePct: number;
        }[];
      }[];
    }>('/api/v1/qc/preview-by-no', { method: 'POST', body: JSON.stringify(payload) }),
  getQCMetrics: () =>
    reqJson<{
      totalMeetings: number;
      todayMeetings: number;
      evaluatedCount: number;
      insufficientCount: number;
      excludedCount: number;
      failedCount: number;
      coverageRate: number;
      avgQuoteVerifiedRate: number;
      totalDoubtfulDims: number;
      todayTokens: number;
      totalTokens: number;
      dailyTokenBudget: number;
      tokenBudgetPct: number;
      abPairedCount: number;
      abGradeAgreeRate: number;
      abAvgDiff: number;
      sensitive14dTotal: number;
      sensitive14dExempt: number;
      sensitive14dRate: number;
      sensitiveAnomalies: { name: string; total: number; sens: number; rate: number }[];
      recentTaskRuns: {
        id: number;
        meetingId: number;
        title: string;
        meetingNo: string;
        source: string;
        stage: string;
        status: string;
        message: string;
        durationMs: number;
        createdAt: string;
      }[];
    }>('/api/v1/qc/metrics'),
  sandboxEvaluate: (payload: Record<string, unknown>) =>
    reqJson<Record<string, unknown>>('/api/v1/qc/sandbox/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rerunQC: (qcId: string | number) =>
    reqJson<{ ok: boolean }>(`/api/v1/qc/records/${qcId}/rerun`, { method: 'POST' }),
  recallQC: (qcId: string | number, reason: string) =>
    reqJson<{ ok: boolean; recalledCards: number }>(`/api/v1/qc/records/${qcId}/recall`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  submitAppeal: (qcId: string | number, dimensions: string[], reason: string) =>
    reqJson<{ ok: boolean; appealCode: string }>(`/api/v1/qc/records/${qcId}/appeals`, {
      method: 'POST',
      body: JSON.stringify({ dimensions, reason }),
    }),
  getAppeals: () => reqJson<{ items: Record<string, unknown>[] }>('/api/v1/appeals'),
  resolveAppeal: (
    appealId: string | number,
    conclusion: string,
    reason: string,
    overrides?: Record<string, number>,
    saveAsTrainingSample?: boolean
  ) =>
    reqJson<{ ok: boolean }>(`/api/v1/appeals/${appealId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ conclusion, reason, overrides, saveAsTrainingSample }),
    }),
  getSensitiveKeywords: () => reqJson<{ keywords: string[] }>('/api/v1/rules/sensitive-keywords'),
  updateSensitiveKeywords: (keywords: string[]) =>
    reqJson<{ ok: boolean; keywords: string[] }>('/api/v1/rules/sensitive-keywords', {
      method: 'PUT',
      body: JSON.stringify({ keywords }),
    }),
  getWeightMatrix: () => reqJson<WeightMatrixConfig>('/api/v1/rules/weight-matrix'),
  updateWeightMatrix: (cfg: WeightMatrixConfig) =>
    reqJson<{ ok: boolean; matrix: WeightMatrixConfig }>('/api/v1/rules/weight-matrix', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  getShadowMode: () => reqJson<{ enabled: boolean }>('/api/v1/rules/shadow-mode'),
  updateShadowMode: (enabled: boolean) =>
    reqJson<{ ok: boolean; enabled: boolean }>('/api/v1/rules/shadow-mode', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  getAIProviders: () => reqJson<{ items: ModelProvider[] }>('/api/v1/ai/providers'),
  createAIProvider: (payload: Partial<ModelProvider>) =>
    reqJson<{ ok: boolean; provider: ModelProvider }>('/api/v1/ai/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAIProvider: (id: string, payload: Partial<ModelProvider>) =>
    reqJson<{ ok: boolean; provider: ModelProvider }>(`/api/v1/ai/providers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteAIProvider: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/ai/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  testAIProvider: (payload: { providerId?: string; baseUrl?: string; apiKey?: string }) =>
    reqJson<{ ok: boolean; latencyMs?: number; models?: string[]; message: string }>('/api/v1/ai/providers/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getAIAgents: () => reqJson<AgentBindingsConfig>('/api/v1/ai/agents'),
  updateAIAgents: (cfg: AgentBindingsConfig) =>
    reqJson<{ ok: boolean; config: AgentBindingsConfig }>('/api/v1/ai/agents', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  getTrainingSamples: () => reqJson<{ items: AgentTrainingSample[] }>('/api/v1/ai/training-samples'),
  createTrainingSample: (payload: Partial<AgentTrainingSample>) =>
    reqJson<{ ok: boolean; sample: AgentTrainingSample }>('/api/v1/ai/training-samples', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTrainingSample: (id: string, payload: Partial<AgentTrainingSample>) =>
    reqJson<{ ok: boolean; sample: AgentTrainingSample }>(`/api/v1/ai/training-samples/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteTrainingSample: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/ai/training-samples/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getUsers: () => reqJson<{ items: SystemUserRecord[] }>('/api/v1/users'),
  upsertUser: (payload: {
    openId: string;
    name: string;
    role: string;
    department: string;
    ssoBindCode?: string;
    isActive?: boolean;
    remark?: string;
  }) =>
    reqJson<{ ok: boolean; user: SystemUserRecord }>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUser: (
    openId: string,
    payload: {
      name?: string;
      role?: string;
      department?: string;
      ssoBindCode?: string;
      isActive?: boolean;
      remark?: string;
    }
  ) =>
    reqJson<{ ok: boolean; user: SystemUserRecord }>(`/api/v1/users/${encodeURIComponent(openId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteUser: (openId: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/users/${encodeURIComponent(openId)}`, {
      method: 'DELETE',
    }),
  getAuditLogs: () => reqJson<{ items: AuditLogItem[] }>('/api/v1/audit-logs'),
};
