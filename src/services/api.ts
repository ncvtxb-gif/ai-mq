export interface SessionInfo {
  ready: boolean;
  authenticated: boolean;
  account: string | null;
  selfId?: string;
  avatar?: string;
  nickname?: string;
  deptPath?: string;
  role?: string;
  department?: string;
  topDepartment?: string;
  topDepartments?: string[];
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

export interface LiveNodeTrace {
  status: 'idle' | 'running' | 'passed' | 'blocked' | 'error';
  startedAt?: number;
  elapsedMs?: number;
  detail?: string;
  badge?: string;
  podName?: string;
}

export interface QCActiveJob {
  meetingId: number;
  meetingNo?: string;
  title: string;
  roomName: string;
  stage: string;
  currentNode?: string;
  podName: string;
  startedAt: number;
  updatedAt?: number;
  finished?: boolean;
  finalStatus?: 'passed' | 'blocked' | 'error';
  qcId?: number;
  nodes?: Record<string, LiveNodeTrace>;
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

export interface TribunalAuditDetailResp {
  qcId: number;
  qcCode: string;
  meetingId: number;
  meetingNo: string;
  title: string;
  roomName: string;
  organizer: string;
  department: string;
  topicLabel: string;
  status: string;
  meetingType: string;
  plannedMins: number;
  actualMins: number;
  humanInvited: number;
  humanAttended: number;
  sourceMode: string;
  charCount: number;
  primaryTotal: number;
  primaryGrade: string;
  updatedAt: string;
  verdict?: TribunalVerdict;
  primaryEval?: Record<string, unknown> | null;
  judgesEval?: {
    judge1?: Record<string, unknown> | null;
    judge2?: Record<string, unknown> | null;
    judge3?: Record<string, unknown> | null;
  };
  taskRuns?: {
    id: number;
    taskType: string;
    stage: string;
    status: string;
    detail: string;
    durationMs: number;
    time: string;
  }[];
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
  kind?: 'user' | 'chat' | 'external';
  nickname?: string;
  avatar?: string;
  department?: string;
}

export interface FeishuJsapiConfig {
  appId: string;
  timestamp: number;
  nonceStr: string;
  signature: string;
}

export interface FeishuDeptSearchHit {
  id: string;
  name: string;
  path: string;
  memberCount: number;
  members?: FeishuContact[];
}

export interface UserBusyStatus {
  busy: boolean;
  conflictRange?: string;
  slots?: [number, number][];
}

export interface VCParticipantDetail {
  openId?: string;
  name: string;
  department?: string;
  isHost: boolean;
  isCohost: boolean;
  isExternal: boolean;
  device?: string;
  location?: string;
  joinTime?: string;
  leaveTime?: string;
  durationSec: number;
  durationText?: string;
  leaveReason?: string;
  audio: boolean;
  video: boolean;
  sharing: boolean;
}

export interface VCSessionDetail {
  vcMeetingId: string;
  topic: string;
  meetingNo: string;
  status: number; // 1=呼叫中, 2=进行中, 3=已结束
  statusLabel: string;
  startTime: number;
  endTime: number;
  startTimeText?: string;
  endTimeText?: string;
  durationSec: number;
  participantCount: number;
  participantCountAccumulated: number;
  noteId?: string;
  hasNote: boolean;
  isExternal: boolean;
  appLink?: string;
  recordingUrl?: string;
  recordingDurationMs?: number;
  useAudio: boolean;
  useVideo: boolean;
  useRecording: boolean;
  useShareScreen: boolean;
  useFollowScreen: boolean;
  usePstn: boolean;
  participants: VCParticipantDetail[];
}

export interface VCMeetingDetailResp {
  meetingNo: string;
  date: string;
  found: boolean;
  sessions: VCSessionDetail[];
  roomMeta?: {
    id: string;
    name: string;
    campus: string;
    floor: string;
    capacity: number;
    devices: string[];
  };
  localMeta?: {
    topicLabel: string;
    description: string;
    organizer: string;
    department: string;
    enableMinutes: boolean;
    isSensitive: boolean;
    invitedCount: number;
  };
  vcError?: string;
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

export interface AgentMemory {
  id: string;
  kind: 'rule' | 'preference' | 'fact' | 'episode';
  scope: 'global' | 'dept' | 'topic';
  deptName: string;
  topicId?: number | null;
  topicLabel: string;
  title: string;
  content: string;
  why: string;
  tags: string[];
  source: 'manual' | 'appeal' | 'auto_qc' | string;
  status: 'candidate' | 'active' | 'archived';
  pinned: boolean;
  evidenceCount: number;
  sourceMeetingIds: number[];
  sourceQcId?: number;
  hasEmbedding: boolean;
  embeddingModel?: string;
  recallCount: number;
  lastRecalledAt?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  archiveReason?: string;
}

export interface AgentMemoryConfig {
  injectEnabled: boolean;
  injectAgents: Record<string, boolean>;
  injectTopK: number;
  injectMaxChars: number;
  autoLearnEnabled: boolean;
  corroborationThreshold: number;
  learnProviderId: string;
  learnModel: string;
  nightlyConsolidateEnabled: boolean;
  consolidateHour: number;
  archiveInactiveDays: number;
  candidateExpireDays: number;
  eventRetainDays: number;
  semanticSearchEnabled: boolean;
  embeddingProviderId: string;
  embeddingModel: string;
  embeddingDims: number;
  archiveRecallEnabled: boolean;
  archiveTopMeetings: number;
  archiveTimeDecayDays: number;
  archiveMinOverlapHumans: number;
  archiveMinOverlapRatio: number;
  rerankEnabled: boolean;
  rerankProviderId: string;
  rerankModel: string;
  aiSensitiveGateEnabled: boolean;
  restrictedDepts: string[];
  lastConsolidatedAt?: string;
  lastConsolidateSummary?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface MemoryActivityStats {
  days: number;
  createdCount: number;
  createdPerDay: number;
  recallHits: number;
  recallQcCount: number;
  totalQcCount: number;
  recallRate: number;
  updatedCount: number;
  updateRate: number;
  cleanedCount: number;
  cleanRate: number;
  activeTotal: number;
  candidateTotal: number;
  archivedTotal: number;
  pinnedTotal: number;
  embeddedTotal: number;
  archivedMeetingsTotal: number;
  recallableMeetingsTotal: number;
  maskedChunksTotal: number;
}

export interface OpenSearchStatus {
  configured: boolean;
  reachable: boolean;
  url: string;
  indexName: string;
  clusterState?: string;
  docCount: number;
  message: string;
}

export interface MeetingArchiveMeta {
  meetingId: number;
  meetingNo: string;
  title: string;
  deptName: string;
  topicId?: number | null;
  topicLabel: string;
  meetingDate: string;
  attendeeOpenIds: string[];
  attendeeNames: string[];
  summaryText: string;
  keyDecisions: string[];
  sensitivityLevel: string;
  sensitivityReason: string;
  recallAllowed: boolean;
  chunkCount: number;
  maskedChunkCount: number;
  openSearchSynced: boolean;
  syncedAt?: string;
  updatedAt?: string;
}

export interface RelatedMeetingHit {
  meetingId: number;
  meetingNo?: string;
  title: string;
  deptName: string;
  topicLabel?: string;
  meetingDate: string;
  score: number;
  summaryText: string;
  keyDecisions: string[];
  matchedSnippets: string[];
  sourceEngine: string;
  matchReason: string;
}

export interface ConsolidationReport {
  runAt: string;
  trigger: string;
  mergedCount: number;
  archivedCount: number;
  expiredCandidates: number;
  eventsCleaned: number;
  protectedCount: number;
  summary: string;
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
          organizerAvatar?: string;
          organizerNick?: string;
          department?: string;
          meetingNo?: string;
          meetingUrl?: string;
          isMine?: boolean;
        }[];
      }[];
      localBookings: {
        id: number;
        roomId: string;
        title: string;
        topicLabel: string;
        organizer: string;
        organizerId?: string;
        organizerAvatar?: string;
        organizerNick?: string;
        department: string;
        start: number;
        end: number;
        isSensitive: boolean;
        isMine?: boolean;
        status: string;
        meetingNo: string;
      }[];
      checkedAt: number;
    }>(
      `/api/v1/rooms?date=${encodeURIComponent(date)}${
        building ? `&building=${encodeURIComponent(building)}` : ''
      }${force ? '&force=true' : ''}`
    ),
  getMeetingVCDetail: (params: { meetingNo?: string; date?: string; roomId?: string }) => {
    const qs = new URLSearchParams();
    if (params.meetingNo) qs.set('meeting_no', params.meetingNo);
    if (params.date) qs.set('date', params.date);
    if (params.roomId) qs.set('room_id', params.roomId);
    return reqJson<VCMeetingDetailResp>(`/api/v1/meetings/vc-detail?${qs.toString()}`);
  },
  searchContacts: (q: string) =>
    reqJson<{ people: FeishuContact[]; departments?: FeishuDeptSearchHit[] }>(
      `/api/v1/contacts/search?q=${encodeURIComponent(q)}`
    ),
  getContactsFreeBusy: (payload: {
    userIds: string[];
    date: string;
    startUnix: number;
    endUnix: number;
  }) =>
    reqJson<{ status: Record<string, UserBusyStatus> }>('/api/v1/contacts/freebusy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getFeishuJsapiConfig: (url: string) =>
    reqJson<FeishuJsapiConfig>(`/api/v1/feishu/jsapi-config?url=${encodeURIComponent(url)}`),
  resolveDepartmentMembers: (departmentIds: string[]) =>
    reqJson<{ people: FeishuContact[] }>('/api/v1/contacts/resolve-departments', {
      method: 'POST',
      body: JSON.stringify({ departmentIds }),
    }),
  resolveP2PChats: (
    items: {
      chatId: string;
      openId?: string;
      name: string;
      avatar?: string;
      chatTypeHint?: string;
      hasUserType?: boolean;
    }[],
    date?: string
  ) =>
    reqJson<{
      items: {
        chatId: string;
        openId?: string;
        kind: 'user' | 'chat' | 'external';
        name: string;
        nickname?: string;
        avatar?: string;
        department?: string;
        isExternal: boolean;
      }[];
      daySlots?: Record<string, [number, number][]>;
    }>('/api/v1/contacts/resolve-p2p', {
      method: 'POST',
      body: JSON.stringify({ items, date }),
    }),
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
        genes?: { dept: string; count: number }[];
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
  getQCJobTrace: (meetingId: number) =>
    reqJson<{ found: boolean; meetingId?: number; job?: QCActiveJob }>(
      `/api/v1/qc/jobs/${meetingId}/trace`
    ),
  getTribunalAuditDetail: (qcId: number) =>
    reqJson<TribunalAuditDetailResp>(`/api/v1/qc/tribunal/${qcId}/detail`),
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
      todayInputTokens?: number;
      todayOutputTokens?: number;
      totalInputTokens?: number;
      totalOutputTokens?: number;
      todayCostCny?: number;
      totalCostCny?: number;
      avgCostPerMeetingCny?: number;
      costByModel?: {
        modelName: string;
        calls: number;
        todayInputTokens: number;
        todayOutputTokens: number;
        totalInputTokens: number;
        totalOutputTokens: number;
        inputPricePer1M: number;
        outputPricePer1M: number;
        todayCostCny: number;
        totalCostCny: number;
      }[];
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
  // Agent 记忆中心 & OpenSearch 全文语义归档
  getMemoryOverview: (days: 7 | 30 = 7) =>
    reqJson<{ config: AgentMemoryConfig; stats: MemoryActivityStats; openSearch: OpenSearchStatus }>(
      `/api/v1/memories/overview?days=${days}`
    ),
  updateMemoryConfig: (cfg: AgentMemoryConfig) =>
    reqJson<{ ok: boolean; config: AgentMemoryConfig }>('/api/v1/memories/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  getMemories: (params: { status?: string; kind?: string; scope?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.kind) qs.set('kind', params.kind);
    if (params.scope) qs.set('scope', params.scope);
    if (params.q) qs.set('q', params.q);
    return reqJson<{ items: AgentMemory[] }>(`/api/v1/memories?${qs.toString()}`);
  },
  createMemory: (payload: Partial<AgentMemory>) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>('/api/v1/memories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateMemory: (id: string, payload: Partial<AgentMemory>) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  promoteMemory: (id: string) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
    }),
  archiveMemory: (id: string, reason?: string) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || '' }),
    }),
  restoreMemory: (id: string) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}/restore`, {
      method: 'POST',
    }),
  togglePinMemory: (id: string, pinned: boolean) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}/pin`, {
      method: 'POST',
      body: JSON.stringify({ pinned }),
    }),
  promoteMemoryGlobal: (id: string) =>
    reqJson<{ ok: boolean; memory: AgentMemory }>(`/api/v1/memories/${encodeURIComponent(id)}/promote-global`, {
      method: 'POST',
    }),
  deleteMemory: (id: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  consolidateMemories: () =>
    reqJson<{ ok: boolean; report: ConsolidationReport }>('/api/v1/memories/consolidate', {
      method: 'POST',
    }),
  backfillMemoryEmbeddings: () =>
    reqJson<{ ok: boolean; updated: number; failed: number }>('/api/v1/memories/backfill-embeddings', {
      method: 'POST',
    }),
  getArchiveMeetings: (q?: string) =>
    reqJson<{ items: MeetingArchiveMeta[]; openSearch: OpenSearchStatus }>(
      `/api/v1/archive/meetings${q ? `?q=${encodeURIComponent(q)}` : ''}`
    ),
  searchArchiveMeetings: (payload: { query: string; deptName?: string; topicLabel?: string; limit?: number }) =>
    reqJson<{ ok: boolean; hits: RelatedMeetingHit[]; latencyMs: number; usedVector: boolean }>('/api/v1/archive/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleArchiveRecall: (meetingId: number, recallAllowed: boolean, reason?: string) =>
    reqJson<{ ok: boolean }>(`/api/v1/archive/meetings/${meetingId}/recall-toggle`, {
      method: 'POST',
      body: JSON.stringify({ recallAllowed, reason: reason || '' }),
    }),
  backfillArchiveMeetings: () =>
    reqJson<{ ok: boolean; synced: number; skipped: number }>('/api/v1/archive/backfill', {
      method: 'POST',
    }),
};
