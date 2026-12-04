import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  Server,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import {
  AgentBinding,
  AgentBindingsConfig,
  api,
  ModelProvider,
  PipelineConfig,
  QCActiveJob,
  QCConcurrencySnapshot,
  TribunalAuditDetailResp,
  TribunalVerdict,
} from '../services/api';

export type PipelineNodeId =
  | 'trigger'
  | 'worker_pool'
  | 'feishu_fetch'
  | 'hard_gate'
  | 'ai_primary'
  | 'tribunal'
  | 'feishu_push'
  | 'judge_hermes'
  | 'judge_kimi'
  | 'judge_qwen';

export interface PipelineTraceStep {
  step: number;
  title: string;
  status: 'passed' | 'blocked' | 'warning' | 'error';
  elapsed_ms: number;
  summary: string;
  details: string[];
}

export interface PipelineDemoNodeState {
  status: 'idle' | 'running' | 'passed' | 'blocked' | 'error';
  badge?: string;
  startedAt?: number;
  elapsedMs?: number;
  summary?: string;
  logs?: string[];
  evalData?: Record<string, unknown> | null;
  voteInfo?: {
    primaryTotal: number;
    judgeTotal: number | null;
    diff: number | null;
    vote: 'APPROVE' | 'CHALLENGE' | 'ABSTAIN';
    reason: string;
  };
}

export interface PipelineDemoTrace {
  active: boolean;
  meetingTitle?: string;
  focusNode?: PipelineNodeId | null;
  nodes: Partial<Record<PipelineNodeId, PipelineDemoNodeState>>;
}

interface QCPipelineEditorProps {
  onToast: (msg: string) => void;
  demoTrace?: PipelineDemoTrace | null;
  topDemoBar?: React.ReactNode;
  extraMiddleContent?: React.ReactNode;
  providers?: ModelProvider[];
  agentBindings?: AgentBindingsConfig | null;
  onSaveAgentBindings?: (next: AgentBindingsConfig) => Promise<void>;
}

type NodeId = PipelineNodeId;

interface NodeMeta {
  id: NodeId;
  title: string;
  subtitle: string;
  width: number;
  accent: string;
  kind: 'primary' | 'gate' | 'success' | 'judge' | 'tribunal';
}

interface EdgeSpec {
  id: string;
  from: NodeId;
  to: NodeId;
  fromPort: 'right' | 'left' | 'bottom' | 'top';
  toPort: 'right' | 'left' | 'bottom' | 'top';
  lane: 'primary' | 'judge' | 'vote';
}

const NODE_META: Record<NodeId, NodeMeta> = {
  trigger: {
    id: 'trigger',
    title: '散会触发器',
    subtitle: '2s 抢占 + 45s 兜底',
    width: 184,
    accent: '#3370ff',
    kind: 'primary',
  },
  worker_pool: {
    id: 'worker_pool',
    title: '静默热备调度池',
    subtitle: 'Go 并发分发 + 心跳',
    width: 202,
    accent: '#3370ff',
    kind: 'primary',
  },
  feishu_fetch: {
    id: 'feishu_fetch',
    title: '飞书拉取与限流阀',
    subtitle: '双源纪要 + 令牌桶',
    width: 190,
    accent: '#3370ff',
    kind: 'primary',
  },
  hard_gate: {
    id: 'hard_gate',
    title: '硬过滤与质量门控',
    subtitle: '0 Token 拦截短会/敏感',
    width: 192,
    accent: '#e65180',
    kind: 'gate',
  },
  ai_primary: {
    id: 'ai_primary',
    title: '主检 Agent',
    subtitle: '全面综合质检 · 原文锚点',
    width: 214,
    accent: '#3370ff',
    kind: 'primary',
  },
  tribunal: {
    id: 'tribunal',
    title: '三裁判民主投票仲裁',
    subtitle: '多数制确认主检合理',
    width: 230,
    accent: '#722ed1',
    kind: 'tribunal',
  },
  feishu_push: {
    id: 'feishu_push',
    title: '全员飞书卡片推送',
    subtitle: 'AppLink + 原文双按钮',
    width: 200,
    accent: '#00b365',
    kind: 'success',
  },
  judge_hermes: {
    id: 'judge_hermes',
    title: '裁判 Agent 1',
    subtitle: '执行严审席 · 决议/行动',
    width: 218,
    accent: '#f59e0b',
    kind: 'judge',
  },
  judge_kimi: {
    id: 'judge_kimi',
    title: '裁判 Agent 2',
    subtitle: '效率事实席 · 效率/事实',
    width: 218,
    accent: '#f59e0b',
    kind: 'judge',
  },
  judge_qwen: {
    id: 'judge_qwen',
    title: '裁判 Agent 3',
    subtitle: '客观平衡席 · 角色/公平',
    width: 218,
    accent: '#f59e0b',
    kind: 'judge',
  },
};

const EDGES: EdgeSpec[] = [
  // Row 1: Left -> Right
  { id: 'e1', from: 'trigger', to: 'worker_pool', fromPort: 'right', toPort: 'left', lane: 'primary' },
  { id: 'e2', from: 'worker_pool', to: 'feishu_fetch', fromPort: 'right', toPort: 'left', lane: 'primary' },
  { id: 'e3', from: 'feishu_fetch', to: 'hard_gate', fromPort: 'right', toPort: 'left', lane: 'primary' },
  // S-Curve Turn: Hard Gate -> Primary AI
  { id: 'e4', from: 'hard_gate', to: 'ai_primary', fromPort: 'bottom', toPort: 'top', lane: 'primary' },
  // Row 2: Right -> Left (Primary AI -> Tribunal -> Feishu Push)
  { id: 'e5', from: 'ai_primary', to: 'tribunal', fromPort: 'left', toPort: 'right', lane: 'primary' },
  { id: 'e6', from: 'tribunal', to: 'feishu_push', fromPort: 'left', toPort: 'right', lane: 'primary' },
  // Primary AI fans out to 3 Referee Agents
  { id: 'e7', from: 'ai_primary', to: 'judge_hermes', fromPort: 'bottom', toPort: 'top', lane: 'judge' },
  { id: 'e8', from: 'ai_primary', to: 'judge_kimi', fromPort: 'bottom', toPort: 'top', lane: 'judge' },
  { id: 'e9', from: 'ai_primary', to: 'judge_qwen', fromPort: 'bottom', toPort: 'top', lane: 'judge' },
  // 3 Referee Agents cast votes up into Tribunal
  { id: 'e10', from: 'judge_hermes', to: 'tribunal', fromPort: 'top', toPort: 'bottom', lane: 'vote' },
  { id: 'e11', from: 'judge_kimi', to: 'tribunal', fromPort: 'top', toPort: 'bottom', lane: 'vote' },
  { id: 'e12', from: 'judge_qwen', to: 'tribunal', fromPort: 'top', toPort: 'bottom', lane: 'vote' },
];

const DEFAULT_CFG: PipelineConfig = {
  version: 'v2.4-tribunal-dag',
  trigger: { pollSec: 2, sweepSec: 45, overtimeHours: 4, waitSummarySec: 180 },
  workerPool: { standbyPods: 6, hpaMaxPods: 12, slotsPerPod: 10, shadowPerPod: 4 },
  feishuLimiter: { feishuQps: 25, retryMax: 3, dualSource: true },
  hardGate: { minMinutes: 5, minHumans: 2, minChars: 150 },
  primaryAI: { aiPods: 6, llmConcurrency: 20, avgSec: 42, autoRetry429: true },
  feishuPush: { pushAllAttendees: true, includeMinutesBtn: true, allowRecall: true },
  judges: {
    hermes: { enabled: true, label: '民主裁判 1 · 执行严审席', model: 'deepseek-v4.1-flash-1017', pods: 1, timeoutSec: 90 },
    kimi: { enabled: true, label: '民主裁判 2 · 效率事实席', model: 'deepseek-v4.1-flash-1017', pods: 1, timeoutSec: 90 },
    qwen: { enabled: true, label: '民主裁判 3 · 客观平衡席', model: 'deepseek-v4.1-flash-1017', pods: 1, timeoutSec: 90 },
  },
  tribunal: {
    enabled: true,
    mode: 'async_audit',
    quorum: 2,
    maxScoreDiff: 3,
    syncTimeoutSec: 90,
    onDispute: 'flag_review',
  },
  nodePositions: {
    trigger: { x: 24, y: 28 },
    worker_pool: { x: 244, y: 24 },
    feishu_fetch: { x: 476, y: 28 },
    hard_gate: { x: 696, y: 28 },
    feishu_push: { x: 24, y: 206 },
    tribunal: { x: 286, y: 202 },
    ai_primary: { x: 590, y: 206 },
    judge_hermes: { x: 148, y: 388 },
    judge_kimi: { x: 398, y: 388 },
    judge_qwen: { x: 650, y: 388 },
  },
};

const NODE_HEIGHT = 96;

function getPortCoord(
  id: NodeId,
  port: 'right' | 'left' | 'bottom' | 'top',
  positions: Record<string, { x: number; y: number }>
): { x: number; y: number } {
  const pos = positions[id] || DEFAULT_CFG.nodePositions[id];
  const w = NODE_META[id].width;
  const h = id === 'worker_pool' ? 116 : NODE_HEIGHT;
  if (port === 'right') return { x: pos.x + w, y: pos.y + h / 2 };
  if (port === 'left') return { x: pos.x, y: pos.y + h / 2 };
  if (port === 'bottom') return { x: pos.x + w / 2, y: pos.y + h };
  return { x: pos.x + w / 2, y: pos.y };
}

function buildEdgePath(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  fromPort: EdgeSpec['fromPort'],
  toPort: EdgeSpec['toPort']
): string {
  const dx = Math.abs(p2.x - p1.x);
  const dy = Math.abs(p2.y - p1.y);
  let c1x = p1.x;
  let c1y = p1.y;
  let c2x = p2.x;
  let c2y = p2.y;
  const pullH = Math.max(36, dx * 0.42);
  const pullV = Math.max(36, dy * 0.48);

  if (fromPort === 'right') c1x += pullH;
  if (fromPort === 'left') c1x -= pullH;
  if (fromPort === 'bottom') c1y += pullV;
  if (fromPort === 'top') c1y -= pullV;

  if (toPort === 'right') c2x += pullH;
  if (toPort === 'left') c2x -= pullH;
  if (toPort === 'bottom') c2y += pullV;
  if (toPort === 'top') c2y -= pullV;

  return `M ${p1.x} ${p1.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
}

export const QCPipelineEditor: React.FC<QCPipelineEditorProps> = ({
  onToast,
  demoTrace = null,
  topDemoBar = null,
  extraMiddleContent = null,
  providers: propProviders,
  agentBindings: propBindings,
  onSaveAgentBindings,
}) => {
  const [concData, setConcData] = useState<QCConcurrencySnapshot | null>(null);
  const [cfg, setCfg] = useState<PipelineConfig>(DEFAULT_CFG);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [selectedId, setSelectedId] = useState<NodeId>('ai_primary');
  const [inspectorMode, setInspectorMode] = useState<'thinking' | 'config'>('thinking');
  const [showRawJson, setShowRawJson] = useState(false);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [scaleBanner, setScaleBanner] = useState('');
  const [localProviders, setLocalProviders] = useState<ModelProvider[]>([]);
  const [draftBindings, setDraftBindings] = useState<AgentBindingsConfig | null>(null);
  const [savingAgentKey, setSavingAgentKey] = useState<string>('');

  const activeProviders = propProviders && propProviders.length > 0 ? propProviders : localProviders;
  const activeBindings = draftBindings || propBindings || null;

  useEffect(() => {
    if (propBindings) {
      setDraftBindings(propBindings);
    }
  }, [propBindings]);

  useEffect(() => {
    if (propProviders && propBindings) return;
    Promise.all([
      api.getAIProviders().catch(() => null),
      api.getAIAgents().catch(() => null),
    ]).then(([pRes, aRes]) => {
      if (pRes?.items) setLocalProviders(pRes.items);
      if (aRes?.agents) setDraftBindings(aRes);
    });
  }, [propProviders, propBindings]);

  const nodeToAgentKey = (id: NodeId): 'primary' | 'judge1' | 'judge2' | 'judge3' | null => {
    if (id === 'ai_primary') return 'primary';
    if (id === 'judge_hermes') return 'judge1';
    if (id === 'judge_kimi') return 'judge2';
    if (id === 'judge_qwen') return 'judge3';
    return null;
  };

  const getDynamicNodeSubtitle = (id: NodeId): string => {
    const aKey = nodeToAgentKey(id);
    if (aKey && activeBindings?.agents?.[aKey]) {
      const b = activeBindings.agents[aKey];
      const modelLabel = b.model || '未选模型';
      return `${b.roleTag || NODE_META[id].subtitle} · ${modelLabel}`;
    }
    return NODE_META[id].subtitle;
  };

  const updateDraftAgent = (agentKey: string, patch: Partial<AgentBinding>) => {
    setDraftBindings((prev) => {
      if (!prev) return prev;
      const cur = prev.agents[agentKey];
      if (!cur) return prev;
      return {
        ...prev,
        agents: {
          ...prev.agents,
          [agentKey]: { ...cur, ...patch },
        },
      };
    });
  };

  const handleSaveSingleAgent = async (agentKey: string) => {
    if (!activeBindings) return;
    setSavingAgentKey(agentKey);
    try {
      if (onSaveAgentBindings) {
        await onSaveAgentBindings(activeBindings);
      } else {
        const res = await api.updateAIAgents(activeBindings);
        if (res.config) setDraftBindings(res.config);
        onToast(`${activeBindings.agents[agentKey]?.displayName || agentKey} 模型与提示词已热生效（无需重启 Pod）`);
      }
    } catch (e) {
      onToast(`保存 Agent 配置失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingAgentKey('');
    }
  };

  // 实时追踪生产在途质检任务（点击「正在执行中的质检流水线」或蓝色「质检中」Worker Pod 进入）
  const [trackedJobId, setTrackedJobId] = useState<number | null>(null);
  const [trackedJob, setTrackedJob] = useState<QCActiveJob | null>(null);
  // 点击「三裁判交叉投票仲裁台账」复盘历史质检全过程（主检 + 三裁判思考链 + 原文引证 + 流水）
  const [replayedAudit, setReplayedAudit] = useState<TribunalAuditDetailResp | null>(null);
  const [loadingAuditId, setLoadingAuditId] = useState<number | null>(null);
  const canvasCardRef = useRef<HTMLDivElement | null>(null);

  const buildLiveJobTrace = useCallback((job: QCActiveJob | null): PipelineDemoTrace | null => {
    if (!job) return null;
    const nodes: Partial<Record<PipelineNodeId, PipelineDemoNodeState>> = {};
    const validIds: PipelineNodeId[] = [
      'trigger',
      'worker_pool',
      'feishu_fetch',
      'hard_gate',
      'ai_primary',
      'judge_hermes',
      'judge_kimi',
      'judge_qwen',
      'tribunal',
      'feishu_push',
    ];
    const rawNodes = job.nodes || {};
    let hasRawNodes = false;
    for (const id of validIds) {
      const n = rawNodes[id];
      if (!n) continue;
      hasRawNodes = true;
      const logs: string[] = [];
      if (n.podName) logs.push(`执行节点：${n.podName}`);
      if (n.detail) logs.push(n.detail);
      if (n.elapsedMs && n.elapsedMs > 0) logs.push(`耗时：${(n.elapsedMs / 1000).toFixed(1)}s`);
      nodes[id] = {
        status: n.status || 'idle',
        badge: n.badge,
        startedAt: n.startedAt,
        elapsedMs: n.elapsedMs,
        summary: n.detail,
        logs,
      };
    }

    // 兼容无 nodes 细粒度字段的旧任务：根据 stage 兜底推导进度
    if (!hasRawNodes) {
      const startMs = job.startedAt > 0 ? job.startedAt * 1000 : Date.now();
      nodes.trigger = { status: 'passed', badge: '已触发', summary: '散会探测队列命中' };
      nodes.worker_pool = {
        status: 'passed',
        badge: '已分配',
        summary: `执行 Pod：${job.podName}`,
        logs: [`执行节点：${job.podName}`],
      };
      if (job.stage.includes('探测') || job.stage.includes('拉取') || job.stage.includes('纪要')) {
        nodes.feishu_fetch = { status: 'running', badge: '拉取中', startedAt: startMs, summary: job.stage };
      } else if (job.stage.includes('裁判') || job.stage.includes('仲裁')) {
        nodes.feishu_fetch = { status: 'passed', badge: '已完成', summary: '飞书双源纪要已拉取' };
        nodes.hard_gate = { status: 'passed', badge: '已放行', summary: '硬过滤校验通过' };
        nodes.ai_primary = { status: 'passed', badge: '已完成', summary: '主检 Agent 评分完成' };
        nodes.judge_hermes = { status: 'running', badge: '评审中', startedAt: startMs, summary: job.stage };
        nodes.judge_kimi = { status: 'running', badge: '评审中', startedAt: startMs, summary: job.stage };
        nodes.judge_qwen = { status: 'running', badge: '评审中', startedAt: startMs, summary: job.stage };
        nodes.tribunal = { status: 'running', badge: '仲裁中', startedAt: startMs, summary: job.stage };
      } else if (job.stage.includes('推送')) {
        nodes.feishu_fetch = { status: 'passed', badge: '已完成', summary: '飞书双源纪要已拉取' };
        nodes.hard_gate = { status: 'passed', badge: '已放行', summary: '硬过滤校验通过' };
        nodes.ai_primary = { status: 'running', badge: '评分中', startedAt: startMs, summary: job.stage };
      } else {
        nodes.ai_primary = { status: 'running', badge: '执行中', startedAt: startMs, summary: job.stage };
      }
    }

    let focusNode: PipelineNodeId | null = null;
    for (const id of validIds) {
      if (nodes[id]?.status === 'running') {
        focusNode = id;
        break;
      }
    }
    if (!focusNode && job.currentNode && validIds.includes(job.currentNode as PipelineNodeId)) {
      focusNode = job.currentNode as PipelineNodeId;
    }

    const anyRunning = validIds.some((id) => nodes[id]?.status === 'running');
    return {
      active: !job.finished || anyRunning,
      meetingTitle: job.title,
      focusNode,
      nodes,
    };
  }, []);

  const buildAuditReplayTrace = useCallback((d: TribunalAuditDetailResp | null): PipelineDemoTrace | null => {
    if (!d) return null;
    const runs = d.taskRuns || [];
    const probeRuns = runs.filter((r) => r.stage === 'probe_minutes' || r.taskType === 'fast_probe');
    const pushRuns = runs.filter((r) => r.stage === 'push_card' || r.taskType === 'feishu_push');
    const lastProbe = probeRuns[probeRuns.length - 1];
    const lastPush = pushRuns[pushRuns.length - 1];

    const votes = d.verdict?.votes || [];
    const findVote = (agentKey: string) =>
      votes.find((v) => v.agent.toLowerCase() === agentKey);

    const makeJudgeNode = (
      agentKey: 'judge1' | 'judge2' | 'judge3',
      evalObj?: Record<string, unknown> | null
    ): PipelineDemoNodeState => {
      const v = findVote(agentKey);
      const tel = (evalObj?.telemetry || {}) as Record<string, unknown>;
      const lat =
        typeof tel.latency_ms === 'number'
          ? tel.latency_ms
          : v?.latencyMs || 0;
      const badge =
        v && v.total !== null
          ? `${v.vote === 'APPROVE' ? '赞成' : v.vote === 'CHALLENGE' ? '质疑' : '弃权'} ${v.total}分`
          : v?.status === 'DISABLED'
          ? '已关闭'
          : evalObj
          ? '已完成'
          : '无记录';
      const status: PipelineDemoNodeState['status'] =
        v?.status === 'ERROR'
          ? 'error'
          : v?.status === 'DISABLED'
          ? 'idle'
          : evalObj || v
          ? 'passed'
          : 'idle';
      return {
        status,
        badge,
        elapsedMs: lat,
        summary: v?.reason || '独立多视角质检完成',
        logs: v ? [`模型：${v.model}`, v.reason] : [],
        evalData: evalObj || null,
        voteInfo: v
          ? {
              primaryTotal: d.primaryTotal,
              judgeTotal: v.total,
              diff: v.diff,
              vote: v.vote,
              reason: v.reason,
            }
          : undefined,
      };
    };

    const pTel = (d.primaryEval?.telemetry || {}) as Record<string, unknown>;
    const pLat = typeof pTel.latency_ms === 'number' ? pTel.latency_ms : 0;
    const verdictStatus = d.verdict?.status;

    const nodes: Partial<Record<PipelineNodeId, PipelineDemoNodeState>> = {
      trigger: {
        status: 'passed',
        badge: d.meetingNo || '已触发',
        summary: `会议「${d.title}」已触发自动散会探测与质检`,
        logs: [
          `会议号：${d.meetingNo || '-'} · 发起人：${d.organizer}（${d.department}）`,
          `会议室：${d.roomName} · 排期 ${d.plannedMins} 分钟 / 实际 ${d.actualMins} 分钟`,
        ],
      },
      worker_pool: {
        status: 'passed',
        badge: `${d.humanAttended}/${d.humanInvited || d.humanAttended}人`,
        summary: `静默热备调度池完成槽位分配与落库（单号 ${d.qcCode}）`,
        logs: runs.slice(0, 8).map((r) => `[${r.time}] ${r.stage} · ${r.status}：${r.detail}`),
      },
      feishu_fetch: {
        status: 'passed',
        badge: d.sourceMode || 'summary_only',
        elapsedMs: lastProbe?.durationMs || 0,
        summary: `已拉取飞书纪要（模式 ${d.sourceMode} · 约 ${d.charCount} 字 · 实到 ${d.humanAttended} 人）`,
        logs: probeRuns.map((r) => `[${r.time}] ${r.status} (${(r.durationMs / 1000).toFixed(1)}s)：${r.detail}`),
      },
      hard_gate: {
        status: 'passed',
        badge: '已放行',
        summary: `通过短会/敏感词/有效字数门控校验（时长 ${d.actualMins} 分钟 · ${d.charCount} 字）`,
        logs: [`关联事项：${d.topicLabel || '无'}`, `识别会型：${d.meetingType}`],
      },
      ai_primary: {
        status: 'passed',
        badge: `${d.primaryGrade} ${d.primaryTotal}/30`,
        elapsedMs: pLat,
        summary: `主检 Agent 完成评分：${d.primaryTotal}/30（${d.primaryGrade}）`,
        evalData: d.primaryEval || null,
      },
      judge_hermes: makeJudgeNode('judge1', d.judgesEval?.judge1),
      judge_kimi: makeJudgeNode('judge2', d.judgesEval?.judge2),
      judge_qwen: makeJudgeNode('judge3', d.judgesEval?.judge3),
      tribunal: {
        status: verdictStatus === 'CONSENSUS_DISPUTED' ? 'blocked' : 'passed',
        badge: d.verdict
          ? `赞成 ${d.verdict.approveVotes}/3`
          : '已完成',
        summary: d.verdict?.verdictLabel || '三裁判交叉投票仲裁完成',
        logs: votes.map(
          (v) =>
            `${v.label || v.agent.toUpperCase()}（${v.model}）：${v.vote} · ${v.reason}`
        ),
      },
      feishu_push: {
        status: lastPush?.status === 'failed' ? 'error' : 'passed',
        badge: lastPush ? (lastPush.stage === 'shadow_skip' ? '影子跳过' : '已推送') : '已落库',
        summary: lastPush?.detail || '质检结果已落库归档',
        logs: pushRuns.map((r) => `[${r.time}] ${r.status}：${r.detail}`),
      },
    };

    return {
      active: false,
      meetingTitle: d.title,
      focusNode: 'ai_primary',
      nodes,
    };
  }, []);

  const liveJobTrace = useMemo(() => buildLiveJobTrace(trackedJob), [trackedJob, buildLiveJobTrace]);
  const auditReplayTrace = useMemo(() => buildAuditReplayTrace(replayedAudit), [replayedAudit, buildAuditReplayTrace]);
  const effectiveTrace: PipelineDemoTrace | null = liveJobTrace || auditReplayTrace || demoTrace;

  const startTrackingJob = useCallback((job: QCActiveJob) => {
    setReplayedAudit(null);
    setTrackedJobId(job.meetingId);
    setTrackedJob(job);
    setInspectorMode('thinking');
    setShowRawJson(false);
    const trace = buildLiveJobTrace(job);
    if (trace?.focusNode) {
      setSelectedId(trace.focusNode);
    }
    canvasCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void api
      .getQCJobTrace(job.meetingId)
      .then((res) => {
        if (res.found && res.job) {
          setTrackedJob(res.job);
        }
      })
      .catch(() => {});
  }, [buildLiveJobTrace]);

  const openTribunalAuditReplay = useCallback(async (qcId: number) => {
    setLoadingAuditId(qcId);
    try {
      const detail = await api.getTribunalAuditDetail(qcId);
      setTrackedJobId(null);
      setTrackedJob(null);
      setReplayedAudit(detail);
      setSelectedId('ai_primary');
      setInspectorMode('thinking');
      setShowRawJson(false);
      canvasCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      onToast(`加载质检过程失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoadingAuditId(null);
    }
  }, [onToast]);

  // 当用户手动启动演练控制台时，退出生产任务追踪与台账复盘避免画布状态冲突
  useEffect(() => {
    if (demoTrace?.active && (trackedJobId !== null || replayedAudit !== null)) {
      setTrackedJobId(null);
      setTrackedJob(null);
      setReplayedAudit(null);
    }
  }, [demoTrace?.active, trackedJobId, replayedAudit]);

  // 2s 高频轮询被追踪的生产质检任务轨迹，实时更新画布进度
  useEffect(() => {
    if (trackedJobId === null) return;
    let alive = true;
    const poll = async () => {
      try {
        const res = await api.getQCJobTrace(trackedJobId);
        if (!alive) return;
        if (res.found && res.job) {
          setTrackedJob(res.job);
        }
      } catch {
        // ignore transient errors
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [trackedJobId]);

  // 当实时演练或生产任务追踪启动时，自动切到「质检思考全过程」面板并启动 200ms 计时器显示思考秒数
  useEffect(() => {
    if (!effectiveTrace?.active) return;
    setInspectorMode('thinking');
    const t = window.setInterval(() => setNowTick(Date.now()), 200);
    return () => window.clearInterval(t);
  }, [effectiveTrace?.active]);

  // 演练开始或追踪任务推进到新节点时自动聚焦对应节点（仍允许用户随时自由点击任意 Pod）
  useEffect(() => {
    if (effectiveTrace?.focusNode) {
      setSelectedId(effectiveTrace.focusNode);
      setInspectorMode('thinking');
      setShowRawJson(false);
    }
  }, [effectiveTrace?.focusNode]);

  // 真实三裁判投票实测状态
  const [testingTribunal, setTestingTribunal] = useState(false);
  const [liveTribunalResult, setLiveTribunalResult] = useState<{
    meetingTitle: string;
    primaryTotal: number;
    primaryGrade: string;
    verdict: TribunalVerdict;
  } | null>(null);

  // 压测仿真状态
  const [burstCount, setBurstCount] = useState<number>(37);
  const [simRunning, setSimRunning] = useState(false);
  const [simStats, setSimStats] = useState({ queued: 0, active: 0, done: 0, blocked: 0, voted: 0 });
  const [simPodLoads, setSimPodLoads] = useState<number[]>([]);
  const simTimerRef = useRef<number | null>(null);

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const loadSnapshot = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const snap = await api.getQCConcurrency();
      setConcData(snap);
      if (snap.pipelineConfig && !dirtyRef.current) {
        setCfg((prev) => ({
          ...DEFAULT_CFG,
          ...snap.pipelineConfig,
          nodePositions: {
            ...DEFAULT_CFG.nodePositions,
            ...(snap.pipelineConfig?.nodePositions || prev.nodePositions),
          },
        }));
      }
    } catch (e) {
      if (!silent) {
        onToast(`读取并发集群状态失败：${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadSnapshot(false);
    if (!autoRefresh) return;
    const t = window.setInterval(() => {
      void loadSnapshot(true);
    }, 5000);
    return () => window.clearInterval(t);
  }, [autoRefresh, loadSnapshot]);

  useEffect(() => {
    return () => {
      if (simTimerRef.current) window.clearInterval(simTimerRef.current);
    };
  }, []);

  const updateCfg = (updater: (prev: PipelineConfig) => PipelineConfig) => {
    setCfg((prev) => updater(prev));
    setDirty(true);
  };

  const handleSaveAndDeploy = async () => {
    setSaving(true);
    setScaleBanner('');
    try {
      const res = await api.savePipelineConfig(cfg);
      setCfg(res.config);
      setDirty(false);
      const scaled = (res.scale?.scaled || {}) as Record<string, string>;
      const scaledText = Object.entries(scaled)
        .map(([k, v]) => `${k.replace('meeting-elf-', '')}:${v}`)
        .join(' · ');
      const msg = scaledText
        ? `流水线已热更新至 Redis 并同步 K8s 扩缩容（${scaledText}）`
        : '流水线配置已保存并毫秒级热更新至全部 Worker Pod';
      setScaleBanner(msg);
      onToast(msg);
      setTimeout(() => void loadSnapshot(true), 2500);
    } catch (e) {
      onToast(`发布失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleResetLayout = () => {
    updateCfg((prev) => ({
      ...prev,
      nodePositions: { ...DEFAULT_CFG.nodePositions },
    }));
    onToast('已恢复默认 S 型三行画布排版，点击「发布并生效」保存');
  };

  const handleRunRealTribunal = async () => {
    if (testingTribunal) return;
    setTestingTribunal(true);
    onToast('已并行唤醒 3 位 DeepSeek 民主裁判（执行严审席 / 效率事实席 / 客观平衡席），约 20–30 秒出投票结果...');
    try {
      const res = await api.runLiveTribunalTest();
      setLiveTribunalResult({
        meetingTitle: res.meetingTitle,
        primaryTotal: res.primaryTotal,
        primaryGrade: res.primaryGrade,
        verdict: res.verdict,
      });
      onToast(`三裁判投票完成：${res.verdict.verdictLabel}`);
      void loadSnapshot(true);
    } catch (e) {
      onToast(`三裁判投票实测失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTestingTribunal(false);
    }
  };

  const stopSim = () => {
    if (simTimerRef.current) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
    }
    setSimRunning(false);
    setSimPodLoads([]);
    setSimStats({ queued: 0, active: 0, done: 0, blocked: 0, voted: 0 });
  };

  const toggleBurstSim = () => {
    if (simRunning) {
      stopSim();
      return;
    }
    setSimRunning(true);
    const pods = Math.max(1, cfg.workerPool.standbyPods);
    const slotsPerPod = Math.max(1, cfg.workerPool.slotsPerPod);
    const maxSlots = Math.min(pods * slotsPerPod, cfg.primaryAI.aiPods * cfg.primaryAI.llmConcurrency);
    let queued = burstCount;
    let done = 0;
    let blocked = 0;
    let voted = 0;
    const loads = Array(pods).fill(0);
    let inFlight: { podIdx: number; ttl: number; blocked: boolean }[] = [];

    setSimPodLoads([...loads]);
    setSimStats({ queued, active: 0, done: 0, blocked: 0, voted: 0 });

    simTimerRef.current = window.setInterval(() => {
      const qpsStep = Math.max(2, Math.ceil(cfg.feishuLimiter.feishuQps / 5));
      let pushed = 0;
      while (queued > 0 && inFlight.length < maxSlots && pushed < qpsStep) {
        let bestIdx = 0;
        for (let i = 1; i < loads.length; i++) {
          if (loads[i] < loads[bestIdx]) bestIdx = i;
        }
        if (loads[bestIdx] >= slotsPerPod) break;
        queued--;
        loads[bestIdx]++;
        const isBlk = Math.random() < 0.08;
        inFlight.push({
          podIdx: bestIdx,
          ttl: isBlk ? 6 : Math.max(10, Math.round(cfg.primaryAI.avgSec * 0.65)),
          blocked: isBlk,
        });
        pushed++;
      }
      const next: typeof inFlight = [];
      for (const job of inFlight) {
        job.ttl--;
        if (job.ttl <= 0) {
          if (loads[job.podIdx] > 0) loads[job.podIdx]--;
          if (job.blocked) {
            blocked++;
          } else {
            done++;
            if (cfg.tribunal.enabled) voted++;
          }
        } else {
          next.push(job);
        }
      }
      inFlight = next;
      setSimPodLoads([...loads]);
      setSimStats({ queued, active: inFlight.length, done, blocked, voted });
      if (queued === 0 && inFlight.length === 0) {
        if (simTimerRef.current) {
          window.clearInterval(simTimerRef.current);
          simTimerRef.current = null;
        }
        setSimRunning(false);
        onToast(`仿真压测完成：${burstCount} 场全部清空（正式推送 ${done} 场 · 门控拦截 ${blocked} 场 · 三裁判投票 ${voted} 场）`);
      }
    }, 180);
  };

  // 计算当前编排理论并发与堵车预警
  const capacity = useMemo(() => {
    const workerSlots = cfg.workerPool.standbyPods * cfg.workerPool.slotsPerPod;
    const aiSlots = cfg.primaryAI.aiPods * cfg.primaryAI.llmConcurrency;
    const effective = Math.min(workerSlots, aiSlots);
    const rounds = Math.ceil(burstCount / Math.max(1, effective));
    const eta = Math.round(
      rounds * cfg.primaryAI.avgSec +
        Math.ceil((burstCount * 3) / Math.max(5, cfg.feishuLimiter.feishuQps)) +
        cfg.trigger.pollSec
    );
    const enabledJudges = [cfg.judges.hermes.enabled, cfg.judges.kimi.enabled, cfg.judges.qwen.enabled].filter(Boolean).length;
    return { workerSlots, aiSlots, effective, rounds, eta, congested: burstCount > effective, enabledJudges };
  }, [cfg, burstCount]);

  const isNodeEnabled = (id: NodeId): boolean => {
    if (id === 'judge_hermes') return cfg.judges.hermes.enabled;
    if (id === 'judge_kimi') return cfg.judges.kimi.enabled;
    if (id === 'judge_qwen') return cfg.judges.qwen.enabled;
    if (id === 'tribunal') return cfg.tribunal.enabled;
    return true;
  };

  const getNodeBadge = (id: NodeId): string => {
    switch (id) {
      case 'trigger':
        return `${cfg.trigger.pollSec}s 抢占 · 拖堂 ${cfg.trigger.overtimeHours}h`;
      case 'worker_pool':
        return `${cfg.workerPool.standbyPods} Pod × ${cfg.workerPool.slotsPerPod} 槽 = ${capacity.workerSlots} 并发`;
      case 'feishu_fetch':
        return `限流 ${cfg.feishuLimiter.feishuQps} QPS · 重试 ${cfg.feishuLimiter.retryMax} 次`;
      case 'hard_gate':
        return `≥${cfg.hardGate.minMinutes}分 · ≥${cfg.hardGate.minHumans}人 · ≥${cfg.hardGate.minChars}字`;
      case 'ai_primary':
        return `${cfg.primaryAI.aiPods} Pod · 均耗时 ${cfg.primaryAI.avgSec}s`;
      case 'tribunal':
        return cfg.tribunal.enabled
          ? `${cfg.tribunal.quorum}/3 多数 · ±${cfg.tribunal.maxScoreDiff}分 · ${cfg.tribunal.mode === 'sync_gate' ? '同步门禁' : '异步审计'}`
          : '已关闭投票仲裁';
      case 'feishu_push':
        return cfg.feishuPush.pushAllAttendees ? '全体参会人 · 双按钮直达' : '仅推送发起人';
      case 'judge_hermes':
        return cfg.judges.hermes.enabled ? `${cfg.judges.hermes.pods} Pod · 超时 ${cfg.judges.hermes.timeoutSec}s` : '已关闭';
      case 'judge_kimi':
        return cfg.judges.kimi.enabled ? `${cfg.judges.kimi.pods} Pod · 超时 ${cfg.judges.kimi.timeoutSec}s` : '已关闭';
      case 'judge_qwen':
        return cfg.judges.qwen.enabled ? `${cfg.judges.qwen.pods} Pod · 超时 ${cfg.judges.qwen.timeoutSec}s` : '已关闭';
    }
  };

  // 节点拖拽处理
  const dragStateRef = useRef<{
    id: NodeId;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const onNodePointerDown = (id: NodeId, e: React.PointerEvent<HTMLDivElement>) => {
    const pos = cfg.nodePositions[id] || DEFAULT_CFG.nodePositions[id];
    dragStateRef.current = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onNodePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) st.moved = true;
    if (!st.moved) return;
    const w = NODE_META[st.id].width;
    const nx = Math.max(12, Math.min(910 - w, Math.round(st.origX + dx)));
    const ny = Math.max(12, Math.min(445, Math.round(st.origY + dy)));
    setCfg((prev) => ({
      ...prev,
      nodePositions: {
        ...prev.nodePositions,
        [st.id]: { x: nx, y: ny },
      },
    }));
    setDirty(true);
  };

  const onNodePointerUp = (id: NodeId, e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStateRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      dragStateRef.current = null;
    }
    setSelectedId(id);
    if (effectiveTrace?.nodes?.[id] && effectiveTrace.nodes[id]?.status !== 'idle') {
      setInspectorMode('thinking');
    }
  };

  const onlinePods = concData?.workers || [];
  const totalOnlineSlots = concData?.summary.totalSlots || capacity.workerSlots;
  const usedOnlineSlots = simRunning ? simStats.active : (concData?.summary.usedSlots || 0);

  const renderThinkingPanel = () => {
    const nodeTrace = effectiveTrace?.nodes?.[selectedId];
    const hasAnyDemo = Boolean(effectiveTrace && Object.keys(effectiveTrace.nodes || {}).length > 0);
    const tStatus = nodeTrace?.status || 'idle';
    const isAiNode =
      selectedId === 'ai_primary' ||
      selectedId === 'judge_hermes' ||
      selectedId === 'judge_kimi' ||
      selectedId === 'judge_qwen';

    const quickPodLinks: { id: NodeId; label: string }[] = [
      { id: 'ai_primary', label: '主检 Agent' },
      { id: 'judge_hermes', label: '裁判 Agent 1' },
      { id: 'judge_kimi', label: '裁判 Agent 2' },
      { id: 'judge_qwen', label: '裁判 Agent 3' },
      { id: 'tribunal', label: '投票仲裁' },
    ];

    const quickSwitcher = hasAnyDemo ? (
      <div
        style={{
          display: 'flex',
          gap: 4,
          flexWrap: 'wrap',
          paddingBottom: 8,
          borderBottom: '1px dashed var(--border)',
        }}
      >
        {quickPodLinks.map((item) => {
          const st = effectiveTrace?.nodes?.[item.id]?.status || 'idle';
          const isCur = selectedId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSelectedId(item.id);
                setShowRawJson(false);
              }}
              style={{
                border: isCur ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                background: isCur ? '#eff6ff' : st === 'passed' ? '#ecfdf5' : st === 'running' ? '#fffbeb' : '#fff',
                color: isCur ? '#1d4ed8' : 'var(--text-2)',
                borderRadius: 99,
                padding: '2px 8px',
                fontSize: 11,
                fontWeight: isCur ? 700 : 500,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background:
                    st === 'running'
                      ? '#f59e0b'
                      : st === 'passed'
                      ? '#10b981'
                      : st === 'blocked' || st === 'error'
                      ? '#ef4444'
                      : '#cbd5e1',
                }}
              />
              {item.label}
            </button>
          );
        })}
      </div>
    ) : null;

    if (!nodeTrace || tStatus === 'idle') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {quickSwitcher}
          <div
            style={{
              padding: '18px 14px',
              borderRadius: 10,
              background: '#f8fafc',
              border: '1px dashed #cbd5e1',
              textAlign: 'center',
              color: 'var(--text-2)',
              lineHeight: 1.7,
            }}
          >
            <Brain size={24} color="var(--primary)" style={{ marginBottom: 6 }} />
            <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--text-1)', marginBottom: 4 }}>
              透视「{NODE_META[selectedId].title}」质检思考全过程
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {hasAnyDemo
                ? '本次演练暂未流经该节点（可能已被上游拦截或正在排队），点击上方气泡或画布上已点亮的节点即可查看完整推理轨迹。'
                : '在画布上方选择预设场景或输入 9 位飞书会议号，点击「启动可视化质检演练」后，点击主检 Pod 或任一民主裁判 Pod 即可实时查看大模型推理思路、原文引证核验与投票依据。'}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginTop: 10 }}
              onClick={() => setInspectorMode('config')}
            >
              <Settings size={12} /> 切换到节点参数配置
            </button>
          </div>
        </div>
      );
    }

    // 实时思考中（running 状态）
    if (tStatus === 'running') {
      const sec = nodeTrace.startedAt ? Math.max(0.1, (nowTick - nodeTrace.startedAt) / 1000) : 0;
      const liveStages = isAiNode
        ? [
            { at: 0, title: '1. 双源纪要段落切片与发言人结构化', desc: '按自然段建立 #段 编号索引，提取发言占比特征' },
            { at: 1.2, title: '2. 纪要质量门控与硬过滤校验', desc: '确认非敏感会议且有效字数满足阈值' },
            {
              at: 2.5,
              title:
                selectedId === 'ai_primary'
                  ? `3. 主检 Agent（${activeBindings?.agents?.primary?.model || 'LLM'}）深度链式推理中...`
                  : selectedId === 'judge_hermes'
                  ? `3. 裁判 Agent 1（${activeBindings?.agents?.judge1?.model || 'LLM'}）聚焦决议与行动项审计...`
                  : selectedId === 'judge_kimi'
                  ? `3. 裁判 Agent 2（${activeBindings?.agents?.judge2?.model || 'LLM'}）聚焦议程时长与数据核查...`
                  : `3. 裁判 Agent 3（${activeBindings?.agents?.judge3?.model || 'LLM'}）聚焦角色分工与公平校准...`,
              desc: '逐项评估目标/讨论/决议/行动项/效率/角色六大维度，并抽取逐字原话证据',
            },
            { at: 16, title: '4. rapidfuzz 原文引证逐字锚定', desc: '对比引用片段与双源段落池相似度，防大模型幻觉' },
            { at: 24, title: '5. 确定性权重算分与门槛判级', desc: '按会议类型权重折算总分，准备输出思考链与裁定' },
          ]
        : [
            { at: 0, title: '节点实时执行中...', desc: nodeTrace.summary || '正在处理当前流水线阶段' },
          ];

      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {quickSwitcher}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: 'linear-gradient(135deg, #eef2ff 0%, #f5f3ff 100%)',
              border: '1px solid #c7d2fe',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span style={{ fontWeight: 700, fontSize: 12.5, color: '#3730a3', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Sparkles size={13} className="ai-sparkle-icon" />
                正在实时深度思考中...
              </span>
              <span style={{ fontFamily: 'monospace', fontWeight: 700, fontSize: 12, color: '#4f46e5' }}>
                {sec.toFixed(1)}s
              </span>
            </div>
            <div style={{ fontSize: 11.5, color: '#4338ca' }}>
              {nodeTrace.summary || `${NODE_META[selectedId].title} 正在分析「${effectiveTrace?.meetingTitle || '当前会议'}」`}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {liveStages.map((st, idx) => {
              const isDone = idx < liveStages.length - 1 && sec >= liveStages[idx + 1].at;
              const isCur = !isDone && sec >= st.at;
              return (
                <div
                  key={st.title}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: `1px solid ${isCur ? '#93c5fd' : isDone ? '#a7f3d0' : '#e2e8f0'}`,
                    background: isCur ? '#eff6ff' : isDone ? '#f0fdf4' : '#f8fafc',
                    opacity: !isDone && !isCur ? 0.55 : 1,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }}>
                    {isDone ? (
                      <CheckCircle2 size={13} color="#10b981" />
                    ) : isCur ? (
                      <span className="ai-pulse-dot" />
                    ) : (
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#cbd5e1' }} />
                    )}
                    <span>{st.title}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3, paddingLeft: 19 }}>{st.desc}</div>
                </div>
              );
            })}
          </div>

          {nodeTrace.logs && nodeTrace.logs.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--text-2)', background: '#f8fafc', padding: 8, borderRadius: 8 }}>
              {nodeTrace.logs.map((line, i) => (
                <div key={i}>• {line}</div>
              ))}
            </div>
          )}
        </div>
      );
    }

    // 异常或拦截
    if (tStatus === 'error' || tStatus === 'blocked') {
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {quickSwitcher}
          <div
            style={{
              padding: '12px',
              borderRadius: 10,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              color: '#991b1b',
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              {tStatus === 'blocked' ? <ShieldAlert size={15} /> : <AlertTriangle size={15} />}
              {tStatus === 'blocked' ? '已被质检门控 0 Token 拦截' : '节点执行异常'}
            </div>
            <div style={{ fontSize: 12, lineHeight: 1.6 }}>{nodeTrace.summary || nodeTrace.badge}</div>
          </div>
          {nodeTrace.logs && nodeTrace.logs.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {nodeTrace.logs.map((line, i) => (
                <div
                  key={i}
                  style={{
                    fontSize: 11.5,
                    padding: '6px 9px',
                    borderRadius: 6,
                    background: '#fff5f5',
                    border: '1px solid #fee2e2',
                    color: '#7f1d1d',
                  }}
                >
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    // AI 主检或三席民主裁判：展示完整真实思考链 + 5 步执行轨迹 + 原文核验 + 投票
    const evalData = nodeTrace.evalData;
    if (isAiNode && evalData) {
      const det = (evalData.deterministic_result || {}) as Record<string, unknown>;
      const tel = (evalData.telemetry || {}) as Record<string, unknown>;
      const traceSteps = Array.isArray(evalData.trace_steps)
        ? (evalData.trace_steps as PipelineTraceStep[])
        : [];
      const scores = Array.isArray(evalData.scores) ? (evalData.scores as Record<string, unknown>[]) : [];
      const total = typeof det.total_score === 'number' ? det.total_score : null;
      const grade = typeof det.grade === 'string' ? det.grade : '';
      const reasoningContent = typeof tel.reasoning_content === 'string' ? tel.reasoning_content.trim() : '';
      const modelName = String(tel.model_name || '');
      const podName = String(tel.pod_name || '');
      const perspectiveLabel = String(tel.perspective_label || '');
      const latencyMs = typeof tel.latency_ms === 'number' ? tel.latency_ms : nodeTrace.elapsedMs || 0;
      const qRate = typeof tel.quote_verified_rate === 'number' ? tel.quote_verified_rate : null;
      const mType = String(evalData.meeting_type || '');
      const mTypeReason = String(evalData.meeting_type_reason || '');

      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {quickSwitcher}

          {/* 顶部 Pod 元信息与总分结论 */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: selectedId === 'ai_primary' ? '#eff6ff' : '#fffbeb',
              border: `1px solid ${selectedId === 'ai_primary' ? '#bfdbfe' : '#fde68a'}`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--text-1)' }}>
                {total !== null ? `${total} / 30 分 · ${grade}` : String(evalData.status || '已完成')}
              </span>
              <span className="tag tag-green" style={{ fontSize: 11 }}>
                耗时 {(latencyMs / 1000).toFixed(1)}s
                {qRate !== null ? ` · 引证 ${(qRate * 100).toFixed(0)}%` : ''}
              </span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 4, lineHeight: 1.6 }}>
              <div>
                模型：<strong style={{ fontFamily: 'monospace' }}>{modelName || '-'}</strong>
                {perspectiveLabel ? ` · 视角：${perspectiveLabel}` : ''}
              </div>
              {podName && (
                <div>
                  执行 Pod：<span style={{ fontFamily: 'monospace', color: 'var(--text-3)' }}>{podName}</span>
                </div>
              )}
              {mType && (
                <div>
                  场景识别：<strong>{mType}</strong>
                  {mTypeReason ? `（${mTypeReason}）` : ''}
                </div>
              )}
            </div>
          </div>

          {/* 民主裁判投票对照卡片 */}
          {nodeTrace.voteInfo && (
            <div
              style={{
                padding: '9px 11px',
                borderRadius: 8,
                background: nodeTrace.voteInfo.vote === 'APPROVE' ? '#ecfdf5' : '#fef2f2',
                border: `1px solid ${nodeTrace.voteInfo.vote === 'APPROVE' ? '#a7f3d0' : '#fecaca'}`,
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700 }}>
                <span>🗳️ 民主裁判投票立场</span>
                <span
                  className={`tag ${
                    nodeTrace.voteInfo.vote === 'APPROVE'
                      ? 'tag-green'
                      : nodeTrace.voteInfo.vote === 'CHALLENGE'
                      ? 'tag-red'
                      : 'tag-gray'
                  }`}
                  style={{ fontSize: 10.5 }}
                >
                  {nodeTrace.voteInfo.vote === 'APPROVE' ? '✅ 赞成主检合理' : '⚠️ 质疑存在偏差'}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 4 }}>{nodeTrace.voteInfo.reason}</div>
            </div>
          )}

          {/* 模型原生 Chain-of-Thought 思考原文（若模型返回 reasoning_content） */}
          {reasoningContent && (
            <div
              style={{
                padding: '10px 11px',
                borderRadius: 9,
                background: '#0f172a',
                color: '#e2e8f0',
                fontSize: 11.5,
                lineHeight: 1.65,
              }}
            >
              <div style={{ fontWeight: 700, color: '#93c5fd', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
                <Brain size={13} /> 模型原生深度思考链（Reasoning CoT）
              </div>
              <div style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }}>{reasoningContent}</div>
            </div>
          )}

          {/* 真实 5 步执行与思考轨迹时间轴 */}
          {traceSteps.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-1)', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Brain size={13} color="var(--primary)" /> 完整质检推理轨迹（{traceSteps.length} 步真实回执）
              </div>
              {traceSteps.map((st) => (
                <div
                  key={st.step}
                  style={{
                    borderLeft: `2.5px solid ${
                      st.status === 'blocked' || st.status === 'error'
                        ? '#ef4444'
                        : st.status === 'warning'
                        ? '#f59e0b'
                        : '#10b981'
                    }`,
                    padding: '6px 9px',
                    background: '#f8fafc',
                    borderRadius: '0 8px 8px 0',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-1)' }}>
                      Step {st.step}. {st.title}
                    </span>
                    <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: 'var(--text-3)' }}>
                      +{st.elapsed_ms >= 1000 ? `${(st.elapsed_ms / 1000).toFixed(1)}s` : `${st.elapsed_ms}ms`}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-2)', marginTop: 2 }}>{st.summary}</div>
                  {st.details && st.details.length > 0 && (
                    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {st.details.map((d, di) => (
                        <div
                          key={di}
                          style={{
                            fontSize: 11,
                            color: 'var(--text-3)',
                            lineHeight: 1.5,
                            paddingLeft: 8,
                            borderLeft: '1.5px solid #e2e8f0',
                          }}
                        >
                          {d}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 六维打分与原文引证明细 */}
          {scores.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-1)' }}>六维逐项研判与原文引证</div>
              {scores.map((s, idx) => (
                <div
                  key={idx}
                  style={{
                    padding: '7px 9px',
                    borderRadius: 7,
                    background: '#fff',
                    border: '1px solid var(--border)',
                    fontSize: 11.5,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 600 }}>
                    <span>{String(s.label || s.key || '')}</span>
                    <span>
                      <strong style={{ color: 'var(--primary)' }}>
                        {s.is_doubtful || s.score === null ? '存疑' : `${String(s.score)}/5`}
                      </strong>
                      {Boolean(s.quote) && (
                        <span style={{ marginLeft: 5, color: s.quote_verified ? '#10b981' : '#f59e0b' }}>
                          {s.quote_verified ? '✓ 原文命中' : '⚠ 未精确命中'}
                        </span>
                      )}
                    </span>
                  </div>
                  <div style={{ color: 'var(--text-2)', marginTop: 2, lineHeight: 1.5 }}>{String(s.reason || '')}</div>
                  {Boolean(s.quote) && (
                    <div
                      style={{
                        marginTop: 4,
                        paddingLeft: 6,
                        borderLeft: '2px solid #cbd5e1',
                        fontSize: 11,
                        color: 'var(--text-3)',
                      }}
                    >
                      “{String(s.quote)}”
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 可折叠原始 JSON */}
          <div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: '100%', justifyContent: 'center', fontSize: 11.5 }}
              onClick={() => setShowRawJson((v) => !v)}
            >
              {showRawJson ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {showRawJson ? '收起原始结构化回执 JSON' : '展开原始结构化回执 JSON'}
            </button>
            {showRawJson && (
              <pre
                style={{
                  marginTop: 6,
                  padding: 8,
                  borderRadius: 8,
                  background: '#0f172a',
                  color: '#cbd5e1',
                  fontSize: 10.5,
                  maxHeight: 220,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {JSON.stringify(evalData, null, 2)}
              </pre>
            )}
          </div>
        </div>
      );
    }

    // 投票仲裁节点（tribunal）：展示三裁判票箱 + 一键跳转各裁判思考链
    if (selectedId === 'tribunal') {
      const judgeIds: NodeId[] = ['judge_hermes', 'judge_kimi', 'judge_qwen'];
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {quickSwitcher}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 10,
              background: '#f5f3ff',
              border: '1px solid #ddd6fe',
            }}
          >
            <div style={{ fontWeight: 700, fontSize: 13, color: '#6d28d9' }}>
              🗳️ {nodeTrace.badge || '三裁判民主投票仲裁结论'}
            </div>
            {nodeTrace.summary && (
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4, lineHeight: 1.6 }}>{nodeTrace.summary}</div>
            )}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {judgeIds.map((jid) => {
              const jt = effectiveTrace?.nodes?.[jid];
              const vi = jt?.voteInfo;
              return (
                <div
                  key={jid}
                  onClick={() => setSelectedId(jid)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                    <span style={{ fontWeight: 700 }}>{NODE_META[jid].title}</span>
                    {vi ? (
                      <span
                        className={`tag ${vi.vote === 'APPROVE' ? 'tag-green' : vi.vote === 'CHALLENGE' ? 'tag-red' : 'tag-gray'}`}
                        style={{ fontSize: 10.5 }}
                      >
                        {vi.vote === 'APPROVE' ? '✅ 赞成' : '⚠️ 质疑'}
                      </span>
                    ) : (
                      <span className="tag tag-gray" style={{ fontSize: 10.5 }}>{jt?.status || '等待'}</span>
                    )}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 3 }}>
                    {vi ? vi.reason : jt?.badge || '点击查看该裁判思考全过程'}
                  </div>
                </div>
              );
            })}
          </div>
          {nodeTrace.logs && nodeTrace.logs.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--text-2)', background: '#f8fafc', padding: 8, borderRadius: 8, lineHeight: 1.6 }}>
              {nodeTrace.logs.map((line, i) => (
                <div key={i}>• {line}</div>
              ))}
            </div>
          )}
        </div>
      );
    }

    // 其他常规节点（trigger / worker_pool / feishu_fetch / hard_gate / feishu_push）
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {quickSwitcher}
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            background: '#ecfdf5',
            border: '1px solid #a7f3d0',
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 13, color: '#065f46' }}>
            ✓ {nodeTrace.badge || '阶段已通过'}
          </div>
          {nodeTrace.summary && (
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4, lineHeight: 1.6 }}>{nodeTrace.summary}</div>
          )}
        </div>
        {nodeTrace.logs && nodeTrace.logs.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {nodeTrace.logs.map((line, i) => (
              <div
                key={i}
                style={{
                  fontSize: 11.5,
                  padding: '6px 9px',
                  borderRadius: 6,
                  background: '#f8fafc',
                  border: '1px solid var(--border)',
                  color: 'var(--text-2)',
                }}
              >
                {line}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 顶部工具栏 */}
      <div
        className="card card-pad"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Layers size={16} color="var(--primary)" />
            <span>并发引擎与静默 Pod · 可视化流水线编排器</span>
            <span className={`tag ${capacity.congested ? 'tag-orange' : 'tag-green'}`}>
              {capacity.congested
                ? `压测需 ${capacity.rounds} 批排队（${capacity.workerSlots} 槽 < ${burstCount} 场）`
                : `零堵车 · ${capacity.workerSlots} 并发槽位全覆盖 ${burstCount} 场`}
            </span>
            <span className="tag tag-purple">
              三裁判投票团（{capacity.enabledJudges}/3 启用 · {cfg.tribunal.quorum}/3 多数制）
            </span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
            支持拖拽重新排版、单击节点调整参数并点击「发布并生效」热更新 Redis + 实机 K8s Pod 扩缩容；可随时发起真实三裁判投票实测。
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', background: '#f5f6f7', borderRadius: 6, padding: 2 }}>
            {[5, 37, 60].map((cnt) => (
              <button
                key={cnt}
                type="button"
                className={`btn btn-sm ${burstCount === cnt ? 'btn-primary' : ''}`}
                style={{
                  border: 'none',
                  background: burstCount === cnt ? undefined : 'transparent',
                  height: 26,
                  fontSize: 12,
                }}
                onClick={() => setBurstCount(cnt)}
              >
                {cnt === 5 ? '日常 5 场' : cnt === 37 ? '37 间满载' : '高峰 60 场'}
              </button>
            ))}
          </div>

          <button className="btn btn-sm" onClick={toggleBurstSim}>
            {simRunning ? <Square size={13} /> : <Play size={13} />}
            {simRunning ? '停止仿真' : '仿真压测'}
          </button>

          <button
            className="btn btn-sm"
            style={{ borderColor: '#722ed1', color: '#722ed1', background: '#f9f0ff' }}
            disabled={testingTribunal}
            onClick={() => void handleRunRealTribunal()}
          >
            <Scale size={13} />
            {testingTribunal ? '三裁判投票中...' : '真实三裁判投票实测'}
          </button>

          <button
            className="btn btn-sm btn-primary"
            disabled={saving}
            onClick={() => void handleSaveAndDeploy()}
          >
            <Save size={13} />
            {saving ? '下发中...' : dirty ? '发布并生效 *' : '发布并生效'}
          </button>
        </div>
      </div>

      {scaleBanner && (
        <div className="alert alert-success" style={{ margin: 0 }}>
          <CheckCircle2 size={15} />
          <div style={{ fontSize: 12.5 }}>{scaleBanner}</div>
        </div>
      )}

      {/* 4 项集群实时 KPI */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>在线静默热备 Pod</span>
            <Server size={15} color="var(--success)" />
          </div>
          <div className="kpi-value" style={{ color: 'var(--success)' }}>
            {concData?.summary.standbyPods ?? cfg.workerPool.standbyPods}
          </div>
          <div className="kpi-trend">
            空闲 {concData?.summary.idlePods ?? 0} · 执行中 {concData?.summary.busyPods ?? 0} · HPA 上限 {cfg.workerPool.hpaMaxPods}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>主检实时并发槽位</span>
            <Activity size={15} color="var(--primary)" />
          </div>
          <div className="kpi-value" style={{ color: 'var(--primary)' }}>
            {usedOnlineSlots} / {totalOnlineSlots}
          </div>
          <div className="kpi-trend">
            {simRunning
              ? `仿真排队 ${simStats.queued} · 已推 ${simStats.done} · 投票 ${simStats.voted}`
              : `A 组 AI ${cfg.primaryAI.aiPods} Pod · 飞书限流 ${cfg.feishuLimiter.feishuQps} QPS`}
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>三裁判交叉投票团</span>
            <Scale size={15} color="#722ed1" />
          </div>
          <div className="kpi-value" style={{ color: '#722ed1' }}>
            {capacity.enabledJudges} Agent
          </div>
          <div className="kpi-trend">
            裁判 Agent 1/2/3 多视角独立席位 · 阈值 ±{cfg.tribunal.maxScoreDiff} 分
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>今日自动质检 / 预计清空</span>
            <Zap size={15} color="var(--success)" />
          </div>
          <div className="kpi-value">
            {concData?.summary.completedToday ?? 0} 场
          </div>
          <div className="kpi-trend">
            实测均耗时 {(concData?.summary.avgLatencySec ?? 0).toFixed(1)}s · {burstCount} 场预计 ~{capacity.eta}s
          </div>
        </div>
      </div>

      {/* 单场会议可视化演练控制台（由父组件传入，置顶于画布上方，方便汇报一键演示） */}
      {topDemoBar}

      {/* 主工作区：左侧可拖拽 S 型流水线画布 + 右侧思考过程 / 节点参数面板 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 395px', gap: 14, alignItems: 'start' }}>
        {/* 画布卡片 */}
        <div ref={canvasCardRef} className="card" style={{ overflow: 'hidden' }}>
          {trackedJob && (
            <div
              style={{
                padding: '9px 14px',
                background: trackedJob.finished
                  ? trackedJob.finalStatus === 'blocked' || trackedJob.finalStatus === 'error'
                    ? '#fef2f2'
                    : '#ecfdf5'
                  : '#eff6ff',
                borderBottom: `1px solid ${
                  trackedJob.finished
                    ? trackedJob.finalStatus === 'blocked' || trackedJob.finalStatus === 'error'
                      ? '#fecaca'
                      : '#a7f3d0'
                    : '#bfdbfe'
                }`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <span
                  className={!trackedJob.finished ? 'ai-pulse-dot' : undefined}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: trackedJob.finished
                      ? trackedJob.finalStatus === 'blocked' || trackedJob.finalStatus === 'error'
                        ? '#ef4444'
                        : '#10b981'
                      : '#2563eb',
                    flexShrink: 0,
                  }}
                />
                <strong style={{ color: 'var(--text-1)' }}>
                  {trackedJob.finished ? '生产流水线追踪（已收官）' : '实时追踪生产流水线（2s 刷新）'}：
                </strong>
                <span style={{ fontWeight: 600, color: 'var(--primary)' }}>{trackedJob.title}</span>
                {trackedJob.roomName && <span style={{ color: 'var(--text-3)' }}>· {trackedJob.roomName}</span>}
                <span className={`tag ${trackedJob.finished ? (trackedJob.finalStatus === 'passed' ? 'tag-green' : 'tag-red') : 'tag-blue'}`}>
                  {trackedJob.stage}
                </span>
                <span style={{ fontFamily: 'monospace', fontSize: 11, color: 'var(--text-3)' }}>
                  Pod: {trackedJob.podName.replace('meeting-elf-worker-', 'worker-')}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ height: 24, fontSize: 11 }}
                onClick={() => {
                  setTrackedJobId(null);
                  setTrackedJob(null);
                }}
              >
                退出追踪
              </button>
            </div>
          )}
          {!trackedJob && replayedAudit && (
            <div
              style={{
                padding: '9px 14px',
                background: '#f5f3ff',
                borderBottom: '1px solid #ddd6fe',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                flexWrap: 'wrap',
                fontSize: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#7c3aed',
                    flexShrink: 0,
                  }}
                />
                <strong style={{ color: '#4c1d95' }}>台账质检全过程复盘：</strong>
                <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>{replayedAudit.title}</span>
                <span className="tag tag-blue">
                  主检 {replayedAudit.primaryTotal}/30 · {replayedAudit.primaryGrade}
                </span>
                {replayedAudit.verdict?.verdictLabel && (
                  <span
                    className={`tag ${
                      replayedAudit.verdict.status === 'CONSENSUS_APPROVED'
                        ? 'tag-green'
                        : replayedAudit.verdict.status === 'CONSENSUS_DISPUTED'
                        ? 'tag-red'
                        : 'tag-orange'
                    }`}
                  >
                    {replayedAudit.verdict.verdictLabel}
                  </span>
                )}
                <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                  点击画布任意 Agent 节点可在右侧透视思考链、6 维打分与原文引证
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ height: 24, fontSize: 11 }}
                onClick={() => setReplayedAudit(null)}
              >
                退出复盘
              </button>
            </div>
          )}
          <div
            style={{
              padding: '10px 14px',
              borderBottom: '1px solid var(--border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 12,
              color: 'var(--text-3)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>流水线拓扑画布（S 型三行编排）</span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 12, height: 2, background: '#3370ff', display: 'inline-block' }} /> 主检高速链路
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 12, height: 2, background: '#f59e0b', display: 'inline-block' }} /> 三裁判独立打分
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 12, height: 2, background: '#722ed1', display: 'inline-block' }} /> 多数制投票回传
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
                5s 心跳刷新
              </label>
              <button className="btn btn-sm" style={{ height: 24, fontSize: 11 }} onClick={handleResetLayout}>
                <RotateCcw size={11} /> 恢复排版
              </button>
              <button className="btn btn-sm" style={{ height: 24, fontSize: 11 }} disabled={loading} onClick={() => void loadSnapshot(false)}>
                <RefreshCw size={11} /> 刷新
              </button>
            </div>
          </div>

          <div
            style={{
              position: 'relative',
              width: '100%',
              height: 520,
              overflow: 'auto',
              backgroundColor: '#f8fafc',
              backgroundImage: 'radial-gradient(#d8dee9 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          >
            <div style={{ position: 'relative', width: 920, height: 510 }}>
              {/* 连线层 SVG */}
              <svg
                width={920}
                height={510}
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
                <defs>
                  <marker id="meArrPrimary" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#3370ff" />
                  </marker>
                  <marker id="meArrJudge" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
                  </marker>
                  <marker id="meArrVote" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#722ed1" />
                  </marker>
                  <marker id="meArrOff" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#cbd5e1" />
                  </marker>
                  <marker id="meArrDone" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
                  </marker>
                  <marker id="meArrBlocked" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
                  </marker>
                </defs>
                {EDGES.map((edge) => {
                  const active = isNodeEnabled(edge.from) && isNodeEnabled(edge.to);
                  const p1 = getPortCoord(edge.from, edge.fromPort, cfg.nodePositions);
                  const p2 = getPortCoord(edge.to, edge.toPort, cfg.nodePositions);
                  const d = buildEdgePath(p1, p2, edge.fromPort, edge.toPort);
                  const fromState = effectiveTrace?.nodes?.[edge.from]?.status;
                  const toState = effectiveTrace?.nodes?.[edge.to]?.status;
                  const hasDemo = Boolean(effectiveTrace && Object.keys(effectiveTrace.nodes || {}).length > 0);
                  const demoFlowing =
                    (fromState === 'passed' && toState === 'running') ||
                    (fromState === 'running' && toState === 'idle' && edge.lane === 'primary');
                  const demoPassed = fromState === 'passed' && toState === 'passed';
                  const demoBlocked = fromState === 'blocked' || toState === 'blocked';
                  const color = !active
                    ? '#cbd5e1'
                    : demoBlocked && toState === 'blocked'
                    ? '#ef4444'
                    : demoPassed
                    ? '#10b981'
                    : demoFlowing
                    ? edge.lane === 'judge'
                      ? '#f59e0b'
                      : edge.lane === 'vote'
                      ? '#722ed1'
                      : '#3370ff'
                    : hasDemo && !demoPassed && !demoFlowing
                    ? '#cbd5e1'
                    : edge.lane === 'judge'
                    ? '#f59e0b'
                    : edge.lane === 'vote'
                    ? '#722ed1'
                    : '#3370ff';
                  const marker = !active
                    ? 'url(#meArrOff)'
                    : demoBlocked && toState === 'blocked'
                    ? 'url(#meArrBlocked)'
                    : demoPassed
                    ? 'url(#meArrDone)'
                    : demoFlowing
                    ? edge.lane === 'judge'
                      ? 'url(#meArrJudge)'
                      : edge.lane === 'vote'
                      ? 'url(#meArrVote)'
                      : 'url(#meArrPrimary)'
                    : hasDemo
                    ? 'url(#meArrOff)'
                    : edge.lane === 'judge'
                    ? 'url(#meArrJudge)'
                    : edge.lane === 'vote'
                    ? 'url(#meArrVote)'
                    : 'url(#meArrPrimary)';
                  const animated =
                    active && (simRunning || demoFlowing || (testingTribunal && edge.lane !== 'primary'));
                  return (
                    <path
                      key={edge.id}
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={demoFlowing || demoPassed ? 2.6 : active ? 2 : 1.5}
                      strokeDasharray={animated ? '7 5' : edge.lane === 'vote' && !demoPassed ? '4 4' : undefined}
                      opacity={active ? (hasDemo && !demoPassed && !demoFlowing ? 0.45 : 0.92) : 0.4}
                      markerEnd={marker}
                    >
                      {animated && (
                        <animate
                          attributeName="stroke-dashoffset"
                          from="24"
                          to="0"
                          dur="0.65s"
                          repeatCount="indefinite"
                        />
                      )}
                    </path>
                  );
                })}
              </svg>

              {/* 节点层 */}
              {(Object.keys(NODE_META) as NodeId[]).map((id) => {
                const meta = NODE_META[id];
                const pos = cfg.nodePositions[id] || DEFAULT_CFG.nodePositions[id];
                const selected = selectedId === id;
                const enabled = isNodeEnabled(id);
                const nodeTrace = effectiveTrace?.nodes?.[id];
                const tStatus = nodeTrace?.status || 'idle';
                const runningSec =
                  tStatus === 'running' && nodeTrace?.startedAt
                    ? Math.max(0.1, (nowTick - nodeTrace.startedAt) / 1000)
                    : null;
                const isAiPod =
                  id === 'ai_primary' || id === 'judge_hermes' || id === 'judge_kimi' || id === 'judge_qwen';
                const borderStyle =
                  tStatus === 'running'
                    ? `2px solid ${meta.kind === 'judge' ? '#f59e0b' : '#3370ff'}`
                    : tStatus === 'blocked' || tStatus === 'error'
                    ? '2px solid #ef4444'
                    : tStatus === 'passed'
                    ? selected
                      ? '2.5px solid #059669'
                      : '1.5px solid #10b981'
                    : selected
                    ? `2px solid ${meta.accent}`
                    : '1px solid var(--border)';
                const shadowStyle =
                  tStatus === 'running'
                    ? meta.kind === 'judge'
                      ? '0 0 0 4px rgba(245, 158, 11, 0.22), 0 8px 20px -4px rgba(245, 158, 11, 0.28)'
                      : '0 0 0 4px rgba(51, 112, 255, 0.22), 0 8px 20px -4px rgba(51, 112, 255, 0.28)'
                    : tStatus === 'blocked' || tStatus === 'error'
                    ? '0 0 0 3px rgba(239, 68, 68, 0.16), 0 6px 16px -4px rgba(239, 68, 68, 0.2)'
                    : selected
                    ? '0 8px 22px -6px rgba(51, 112, 255, 0.28)'
                    : tStatus === 'passed'
                    ? '0 4px 14px -4px rgba(16, 185, 129, 0.22)'
                    : '0 2px 8px rgba(15, 23, 42, 0.06)';
                const bgStyle =
                  tStatus === 'running'
                    ? meta.kind === 'judge'
                      ? 'linear-gradient(180deg, #fffbeb 0%, #ffffff 100%)'
                      : 'linear-gradient(180deg, #eff6ff 0%, #ffffff 100%)'
                    : tStatus === 'blocked' || tStatus === 'error'
                    ? 'linear-gradient(180deg, #fef2f2 0%, #ffffff 100%)'
                    : tStatus === 'passed'
                    ? 'linear-gradient(180deg, #ecfdf5 0%, #ffffff 100%)'
                    : '#fff';

                return (
                  <div
                    key={id}
                    onPointerDown={(e) => onNodePointerDown(id, e)}
                    onPointerMove={onNodePointerMove}
                    onPointerUp={(e) => onNodePointerUp(id, e)}
                    style={{
                      position: 'absolute',
                      left: pos.x,
                      top: pos.y,
                      width: meta.width,
                      background: bgStyle,
                      borderRadius: 12,
                      padding: '10px 12px',
                      border: borderStyle,
                      boxShadow: shadowStyle,
                      cursor: 'pointer',
                      userSelect: 'none',
                      opacity: enabled ? 1 : 0.52,
                      transition: 'box-shadow 0.2s ease, border-color 0.2s ease, background 0.2s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span
                          className={tStatus === 'running' ? 'ai-pulse-dot' : undefined}
                          style={{
                            width: 9,
                            height: 9,
                            borderRadius: '50%',
                            background:
                              tStatus === 'running'
                                ? meta.kind === 'judge'
                                  ? '#f59e0b'
                                  : '#3370ff'
                                : tStatus === 'passed'
                                ? '#10b981'
                                : tStatus === 'blocked' || tStatus === 'error'
                                ? '#ef4444'
                                : enabled
                                ? meta.accent
                                : '#94a3b8',
                            flexShrink: 0,
                          }}
                        />
                        <span
                          style={{
                            fontWeight: 700,
                            fontSize: 12.5,
                            color: 'var(--text-1)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {meta.title}
                        </span>
                      </div>
                      {tStatus === 'running' ? (
                        <span
                          className={`tag ${meta.kind === 'judge' ? 'tag-orange' : 'tag-blue'}`}
                          style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
                        >
                          思考 {runningSec !== null ? `${runningSec.toFixed(1)}s` : '...'}
                        </span>
                      ) : tStatus === 'passed' ? (
                        <span className="tag tag-green" style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0 }}>
                          {isAiPod ? '✓ 点看思考' : '✓ 通过'}
                        </span>
                      ) : tStatus === 'blocked' ? (
                        <span className="tag tag-red" style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0 }}>
                          拦截
                        </span>
                      ) : tStatus === 'error' ? (
                        <span className="tag tag-red" style={{ fontSize: 10, padding: '1px 5px', flexShrink: 0 }}>
                          异常
                        </span>
                      ) : (meta.kind === 'judge' || meta.kind === 'tribunal') ? (
                        <span
                          className={`tag ${enabled ? (meta.kind === 'tribunal' ? 'tag-purple' : 'tag-orange') : 'tag-gray'}`}
                          style={{ fontSize: 10, padding: '1px 6px', flexShrink: 0 }}
                        >
                          {enabled ? '开' : '关'}
                        </span>
                      ) : null}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-3)',
                        marginTop: 3,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={getDynamicNodeSubtitle(id)}
                    >
                      {getDynamicNodeSubtitle(id)}
                    </div>
                    <div
                      style={{
                        marginTop: 7,
                        padding: '3px 7px',
                        borderRadius: 6,
                        background:
                          tStatus === 'running'
                            ? meta.kind === 'judge'
                              ? '#fef3c7'
                              : '#dbeafe'
                            : tStatus === 'passed'
                            ? '#d1fae5'
                            : tStatus === 'blocked' || tStatus === 'error'
                            ? '#fee2e2'
                            : '#f5f7fa',
                        border: `1px solid ${
                          tStatus === 'running'
                            ? meta.kind === 'judge'
                              ? '#fcd34d'
                              : '#93c5fd'
                            : tStatus === 'passed'
                            ? '#6ee7b7'
                            : tStatus === 'blocked' || tStatus === 'error'
                            ? '#fca5a5'
                            : '#ebedf0'
                        }`,
                        fontSize: 11,
                        fontFamily: 'monospace',
                        fontWeight: tStatus !== 'idle' ? 600 : 400,
                        color:
                          tStatus === 'running'
                            ? meta.kind === 'judge'
                              ? '#92400e'
                              : '#1d4ed8'
                            : tStatus === 'passed'
                            ? '#065f46'
                            : tStatus === 'blocked' || tStatus === 'error'
                            ? '#991b1b'
                            : 'var(--text-2)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                      title={nodeTrace?.badge || getNodeBadge(id)}
                    >
                      {tStatus === 'running'
                        ? nodeTrace?.badge || `🧠 深度推理中 (${runningSec !== null ? `${runningSec.toFixed(1)}s` : '...'})`
                        : nodeTrace?.badge || getNodeBadge(id)}
                    </div>

                    {id === 'worker_pool' && (
                      <div
                        style={{
                          marginTop: 7,
                          paddingTop: 6,
                          borderTop: '1px dashed var(--border)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {Array.from({ length: cfg.workerPool.standbyPods }, (_, i) => {
                            const busy = simRunning
                              ? (simPodLoads[i] || 0) > 0
                              : (onlinePods[i]?.busySlots || 0) > 0;
                            const isOnline = simRunning || i < onlinePods.length;
                            return (
                              <span
                                key={i}
                                title={`Pod-${i + 1}`}
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: '50%',
                                  background: !isOnline ? '#cbd5e1' : busy ? '#3370ff' : '#00b365',
                                }}
                              />
                            );
                          })}
                        </div>
                        <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: 'var(--text-3)' }}>
                          在线 {onlinePods.length}/{cfg.workerPool.standbyPods}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* 底部：真实 K8s 静默热备 Pod 负载机架 */}
          <div style={{ padding: '12px 14px', borderTop: '1px solid var(--border)', background: '#fafbfc' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontWeight: 600, fontSize: 12.5 }}>
                {simRunning ? '压测仿真 · Worker Pod 实时负载' : '生产 K8s · 静默热备 Worker Pod 实时机架（5s 心跳）'}
              </span>
              <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                常驻 {cfg.workerPool.standbyPods} Pod · 峰值 HPA 自动扩至 {cfg.workerPool.hpaMaxPods} Pod
              </span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 8 }}>
              {(simRunning
                ? Array.from({ length: cfg.workerPool.standbyPods }, (_, idx) => ({
                    podName: `sim-worker-${idx + 1}`,
                    busySlots: simPodLoads[idx] || 0,
                    maxSlots: cfg.workerPool.slotsPerPod,
                    totalDone: 0,
                    hbAgo: 0,
                  }))
                : onlinePods.map((w) => ({
                    podName: w.podName,
                    busySlots: w.busySlots,
                    maxSlots: w.maxSlots,
                    totalDone: w.totalDone,
                    hbAgo: Math.max(0, (concData?.summary.timestamp || Math.floor(Date.now() / 1000)) - w.lastHeartbeat),
                  }))
              ).map((p) => {
                const pct = p.maxSlots > 0 ? Math.min(100, Math.round((p.busySlots / p.maxSlots) * 100)) : 0;
                const isBusy = p.busySlots > 0;
                const podJob =
                  !simRunning && isBusy
                    ? (concData?.activeJobs || []).find((aj) => aj.podName === p.podName) || null
                    : null;
                return (
                  <div
                    key={p.podName}
                    onClick={() => {
                      if (podJob) startTrackingJob(podJob);
                    }}
                    title={podJob ? `点击实时追踪「${podJob.title}」在流水线中的执行进度` : p.podName}
                    style={{
                      background: podJob && trackedJobId === podJob.meetingId ? '#eff6ff' : '#fff',
                      border: `1px solid ${isBusy ? 'var(--primary)' : 'var(--border)'}`,
                      borderRadius: 8,
                      padding: '8px 10px',
                      cursor: podJob ? 'pointer' : 'default',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                      <span
                        style={{
                          fontFamily: 'monospace',
                          fontSize: 11,
                          fontWeight: 600,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={p.podName}
                      >
                        {p.podName.replace('meeting-elf-worker-', 'worker-')}
                      </span>
                      <span className={`tag ${isBusy ? 'tag-blue' : 'tag-green'}`} style={{ fontSize: 10, padding: '1px 5px' }}>
                        {isBusy ? '质检中' : '静默热备'}
                      </span>
                    </div>
                    <div style={{ height: 5, background: '#edf0f5', borderRadius: 99, overflow: 'hidden', margin: '6px 0' }}>
                      <div
                        style={{
                          width: `${pct}%`,
                          height: '100%',
                          background: pct > 80 ? 'var(--warning)' : 'var(--primary)',
                          transition: 'width 0.25s ease',
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-3)' }}>
                      <span>槽位 {p.busySlots}/{p.maxSlots}</span>
                      <span>{simRunning ? `${pct}%` : `已完成 ${p.totalDone} · ${p.hbAgo}s`}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* 右侧：节点思考全过程 / 参数配置双模式面板 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="card" style={{ overflow: 'hidden' }}>
            <div
              style={{
                padding: '10px 14px',
                borderBottom: '1px solid var(--border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: NODE_META[selectedId].accent,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontWeight: 700,
                      fontSize: 13.5,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {NODE_META[selectedId].title}
                  </span>
                </div>
                <span style={{ fontSize: 11, fontFamily: 'monospace', color: 'var(--text-3)', flexShrink: 0 }}>
                  {selectedId}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, background: '#f1f5f9', padding: 3, borderRadius: 8 }}>
                <button
                  type="button"
                  onClick={() => setInspectorMode('thinking')}
                  style={{
                    border: 'none',
                    borderRadius: 6,
                    padding: '5px 8px',
                    fontSize: 12,
                    fontWeight: inspectorMode === 'thinking' ? 700 : 500,
                    background: inspectorMode === 'thinking' ? '#fff' : 'transparent',
                    color: inspectorMode === 'thinking' ? 'var(--primary)' : 'var(--text-2)',
                    boxShadow: inspectorMode === 'thinking' ? '0 1px 3px rgba(15,23,42,0.08)' : 'none',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <Brain size={13} /> 质检思考全过程
                </button>
                <button
                  type="button"
                  onClick={() => setInspectorMode('config')}
                  style={{
                    border: 'none',
                    borderRadius: 6,
                    padding: '5px 8px',
                    fontSize: 12,
                    fontWeight: inspectorMode === 'config' ? 700 : 500,
                    background: inspectorMode === 'config' ? '#fff' : 'transparent',
                    color: inspectorMode === 'config' ? 'var(--primary)' : 'var(--text-2)',
                    boxShadow: inspectorMode === 'config' ? '0 1px 3px rgba(15,23,42,0.08)' : 'none',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 5,
                  }}
                >
                  <Settings size={13} /> 节点参数
                </button>
              </div>
            </div>

            {inspectorMode === 'thinking' ? (
              <div
                style={{
                  padding: 12,
                  maxHeight: 590,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {renderThinkingPanel()}
              </div>
            ) : (
            <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5 }}>
              {selectedId === 'tribunal' && (
                <>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                    <span style={{ fontWeight: 600 }}>启用三裁判投票仲裁</span>
                    <input
                      type="checkbox"
                      checked={cfg.tribunal.enabled}
                      onChange={(e) => updateCfg((p) => ({ ...p, tribunal: { ...p.tribunal, enabled: e.target.checked } }))}
                    />
                  </label>

                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>投票执行模式</div>
                    <select
                      className="select"
                      style={{ width: '100%' }}
                      value={cfg.tribunal.mode}
                      onChange={(e) =>
                        updateCfg((p) => ({
                          ...p,
                          tribunal: { ...p.tribunal, mode: e.target.value as 'async_audit' | 'sync_gate' },
                        }))
                      }
                    >
                      <option value="async_audit">异步审计不堵车（主检秒推飞书，三裁判并行投票留痕）</option>
                      <option value="sync_gate">同步门禁先审后推（等三裁判投票后再决定放行/校准/拦截）</option>
                    </select>
                  </div>

                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>多数投票法定票数</div>
                    <select
                      className="select"
                      style={{ width: '100%' }}
                      value={cfg.tribunal.quorum}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, tribunal: { ...p.tribunal, quorum: Number(e.target.value) } }))
                      }
                    >
                      <option value={2}>2 / 3 多数制（推荐：至少 2 位裁判赞成即通过）</option>
                      <option value={3}>3 / 3 全票一致（严格：3 位裁判全部认可才通过）</option>
                    </select>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>赞成票允许最大分差</span>
                      <strong style={{ fontFamily: 'monospace' }}>±{cfg.tribunal.maxScoreDiff} 分</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      value={cfg.tribunal.maxScoreDiff}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, tribunal: { ...p.tribunal, maxScoreDiff: Number(e.target.value) } }))
                      }
                    />
                  </div>

                  <div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>投票判定「偏差争议」时动作</div>
                    <select
                      className="select"
                      style={{ width: '100%' }}
                      value={cfg.tribunal.onDispute}
                      onChange={(e) =>
                        updateCfg((p) => ({
                          ...p,
                          tribunal: {
                            ...p.tribunal,
                            onDispute: e.target.value as 'flag_review' | 'median_calibrate' | 'block_push',
                          },
                        }))
                      }
                    >
                      <option value="flag_review">标红提醒管理员复核（正常保留主检分）</option>
                      <option value="median_calibrate">自动按 4 引擎中位数校准最终得分（同步门禁）</option>
                      <option value="block_push">拦截飞书卡片推送并转入人工裁定（同步门禁）</option>
                    </select>
                  </div>

                  {cfg.tribunal.mode === 'sync_gate' && (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-3)' }}>同步门禁最长等待超时</span>
                        <strong style={{ fontFamily: 'monospace' }}>{cfg.tribunal.syncTimeoutSec}s</strong>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={180}
                        step={15}
                        value={cfg.tribunal.syncTimeoutSec}
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          updateCfg((p) => ({ ...p, tribunal: { ...p.tribunal, syncTimeoutSec: Number(e.target.value) } }))
                        }
                      />
                    </div>
                  )}
                </>
              )}

              {selectedId === 'worker_pool' && (
                <>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>常驻静默热备 Pod（实机 K8s 扩缩容）</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.workerPool.standbyPods} 个</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={12}
                      value={cfg.workerPool.standbyPods}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, workerPool: { ...p.workerPool, standbyPods: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>单 Pod 主检并发槽位</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.workerPool.slotsPerPod} 槽</strong>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={20}
                      value={cfg.workerPool.slotsPerPod}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, workerPool: { ...p.workerPool, slotsPerPod: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>HPA 峰值自动扩容上限</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.workerPool.hpaMaxPods} 个</strong>
                    </div>
                    <input
                      type="range"
                      min={Math.max(6, cfg.workerPool.standbyPods)}
                      max={24}
                      value={cfg.workerPool.hpaMaxPods}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, workerPool: { ...p.workerPool, hpaMaxPods: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>单 Pod 裁判隔离并发槽位</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.workerPool.shadowPerPod} 槽</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={cfg.workerPool.shadowPerPod}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, workerPool: { ...p.workerPool, shadowPerPod: Number(e.target.value) } }))
                      }
                    />
                  </div>
                </>
              )}

              {selectedId === 'trigger' && (
                <>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>Redis 队列抢占周期</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.trigger.pollSec} 秒</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={cfg.trigger.pollSec}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, trigger: { ...p.trigger, pollSec: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>全库兜底巡检周期</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.trigger.sweepSec} 秒</strong>
                    </div>
                    <input
                      type="range"
                      min={15}
                      max={120}
                      step={5}
                      value={cfg.trigger.sweepSec}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, trigger: { ...p.trigger, sweepSec: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>拖堂自动追踪窗口</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.trigger.overtimeHours} 小时</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={8}
                      value={cfg.trigger.overtimeHours}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, trigger: { ...p.trigger, overtimeHours: Number(e.target.value) } }))
                      }
                    />
                  </div>
                </>
              )}

              {selectedId === 'feishu_fetch' && (
                <>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>飞书分布式令牌桶限流（实时热更新）</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.feishuLimiter.feishuQps} QPS</strong>
                    </div>
                    <input
                      type="range"
                      min={5}
                      max={50}
                      step={5}
                      value={cfg.feishuLimiter.feishuQps}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuLimiter: { ...p.feishuLimiter, feishuQps: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>命中 429/99991400 退避重试</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.feishuLimiter.retryMax} 次</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={5}
                      value={cfg.feishuLimiter.retryMax}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuLimiter: { ...p.feishuLimiter, retryMax: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                    <span>双源拉取（智能纪要 + 逐字记录）</span>
                    <input
                      type="checkbox"
                      checked={cfg.feishuLimiter.dualSource}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuLimiter: { ...p.feishuLimiter, dualSource: e.target.checked } }))
                      }
                    />
                  </label>
                </>
              )}

              {selectedId === 'hard_gate' && (
                <>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>最短有效会议时长（实时热更新）</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.hardGate.minMinutes} 分钟</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={15}
                      value={cfg.hardGate.minMinutes}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, hardGate: { ...p.hardGate, minMinutes: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>最少真人参会人数</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.hardGate.minHumans} 人</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={6}
                      value={cfg.hardGate.minHumans}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, hardGate: { ...p.hardGate, minHumans: Number(e.target.value) } }))
                      }
                    />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ color: 'var(--text-3)' }}>最少有效纪要字数门控</span>
                      <strong style={{ fontFamily: 'monospace' }}>{cfg.hardGate.minChars} 字</strong>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={400}
                      step={25}
                      value={cfg.hardGate.minChars}
                      style={{ width: '100%' }}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, hardGate: { ...p.hardGate, minChars: Number(e.target.value) } }))
                      }
                    />
                  </div>
                </>
              )}

              {selectedId === 'ai_primary' && (() => {
                const ab = activeBindings?.agents?.primary;
                const prov = activeProviders.find((p) => p.id === (ab?.providerId || 'default_cluster')) || activeProviders[0];
                const availModels = prov?.models || [];
                return (
                  <>
                    {ab && (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 8,
                          background: '#f5f8ff',
                          border: '1px solid #dbeafe',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 12, color: '#1d4ed8' }}>
                          🤖 主检 Agent 模型与训练绑定（热生效 · 免重启）
                        </div>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>OpenAI 兼容供应商</div>
                          <select
                            className="select"
                            style={{ width: '100%', height: 30, fontSize: 12 }}
                            value={ab.providerId}
                            onChange={(e) => {
                              const nextProv = activeProviders.find((p) => p.id === e.target.value);
                              updateDraftAgent('primary', {
                                providerId: e.target.value,
                                model: nextProv && nextProv.models.length > 0 && !nextProv.models.includes(ab.model) ? nextProv.models[0] : ab.model,
                              });
                            }}
                          >
                            {activeProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>绑定模型（可选预设或手动输入任意模型名）</div>
                          {availModels.length > 0 && (
                            <select
                              className="select"
                              style={{ width: '100%', height: 28, fontSize: 12, marginBottom: 5 }}
                              value={availModels.includes(ab.model) ? ab.model : ''}
                              onChange={(e) => {
                                if (e.target.value) updateDraftAgent('primary', { model: e.target.value });
                              }}
                            >
                              <option value="">-- 从供应商可用模型快选 --</option>
                              {availModels.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          )}
                          <input
                            className="input"
                            style={{ width: '100%', height: 28, fontSize: 12, fontFamily: 'monospace' }}
                            placeholder="手动输入模型 ID（如 qwen4-max / gpt-4o）"
                            value={ab.model}
                            onChange={(e) => updateDraftAgent('primary', { model: e.target.value })}
                          />
                        </div>
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 2 }}>
                            <span style={{ color: 'var(--text-3)' }}>采样温度（Temperature）</span>
                            <strong style={{ fontFamily: 'monospace' }}>{ab.temperature.toFixed(2)}</strong>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1.2}
                            step={0.05}
                            value={ab.temperature}
                            style={{ width: '100%' }}
                            onChange={(e) => updateDraftAgent('primary', { temperature: Number(e.target.value) })}
                          />
                        </div>
                        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
                          <span>启用企业标杆与错题本训练校准</span>
                          <input
                            type="checkbox"
                            checked={ab.enableTraining}
                            onChange={(e) => updateDraftAgent('primary', { enableTraining: e.target.checked })}
                          />
                        </label>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>角色专属审查提示词</div>
                          <textarea
                            rows={3}
                            className="textarea"
                            style={{ width: '100%', fontSize: 11.5 }}
                            value={ab.personaPrompt}
                            onChange={(e) => updateDraftAgent('primary', { personaPrompt: e.target.value })}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={savingAgentKey === 'primary'}
                          onClick={() => void handleSaveSingleAgent('primary')}
                        >
                          <Save size={12} /> {savingAgentKey === 'primary' ? '保存中...' : '保存主检 Agent 配置（立即生效）'}
                        </button>
                      </div>
                    )}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-3)' }}>主检 Agent 热备 Pod（实机 K8s 扩缩容）</span>
                        <strong style={{ fontFamily: 'monospace' }}>{cfg.primaryAI.aiPods} 个</strong>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={12}
                        value={cfg.primaryAI.aiPods}
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          updateCfg((p) => ({ ...p, primaryAI: { ...p.primaryAI, aiPods: Number(e.target.value) } }))
                        }
                      />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-3)' }}>单 Pod LLM 异步并发</span>
                        <strong style={{ fontFamily: 'monospace' }}>{cfg.primaryAI.llmConcurrency} 路</strong>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={40}
                        step={5}
                        value={cfg.primaryAI.llmConcurrency}
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          updateCfg((p) => ({ ...p, primaryAI: { ...p.primaryAI, llmConcurrency: Number(e.target.value) } }))
                        }
                      />
                    </div>
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                      <span>429 / 5xx 抖动自动重试 3 次</span>
                      <input
                        type="checkbox"
                        checked={cfg.primaryAI.autoRetry429}
                        onChange={(e) =>
                          updateCfg((p) => ({ ...p, primaryAI: { ...p.primaryAI, autoRetry429: e.target.checked } }))
                        }
                      />
                    </label>
                  </>
                );
              })()}

              {selectedId === 'feishu_push' && (
                <>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                    <span>推送给全体真人参会人</span>
                    <input
                      type="checkbox"
                      checked={cfg.feishuPush.pushAllAttendees}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuPush: { ...p.feishuPush, pushAllAttendees: e.target.checked } }))
                      }
                    />
                  </label>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                    <span>附带「打开飞书纪要原文」按钮</span>
                    <input
                      type="checkbox"
                      checked={cfg.feishuPush.includeMinutesBtn}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuPush: { ...p.feishuPush, includeMinutesBtn: e.target.checked } }))
                      }
                    />
                  </label>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                    <span>保存卡片 ID 支持一键撤回</span>
                    <input
                      type="checkbox"
                      checked={cfg.feishuPush.allowRecall}
                      onChange={(e) =>
                        updateCfg((p) => ({ ...p, feishuPush: { ...p.feishuPush, allowRecall: e.target.checked } }))
                      }
                    />
                  </label>
                </>
              )}

              {(selectedId === 'judge_hermes' || selectedId === 'judge_kimi' || selectedId === 'judge_qwen') && (() => {
                const key = selectedId === 'judge_hermes' ? 'hermes' : selectedId === 'judge_kimi' ? 'kimi' : 'qwen';
                const agentKey = selectedId === 'judge_hermes' ? 'judge1' : selectedId === 'judge_kimi' ? 'judge2' : 'judge3';
                const j = cfg.judges[key];
                const ab = activeBindings?.agents?.[agentKey];
                const prov = activeProviders.find((p) => p.id === (ab?.providerId || 'default_cluster')) || activeProviders[0];
                const availModels = prov?.models || [];
                return (
                  <>
                    {ab && (
                      <div
                        style={{
                          padding: 10,
                          borderRadius: 8,
                          background: '#fffbeb',
                          border: '1px solid #fde68a',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ fontWeight: 700, fontSize: 12, color: '#b45309' }}>
                          🤖 {ab.displayName} 模型与训练绑定（热生效 · 免重启）
                        </div>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>OpenAI 兼容供应商</div>
                          <select
                            className="select"
                            style={{ width: '100%', height: 30, fontSize: 12 }}
                            value={ab.providerId}
                            onChange={(e) => {
                              const nextProv = activeProviders.find((p) => p.id === e.target.value);
                              updateDraftAgent(agentKey, {
                                providerId: e.target.value,
                                model: nextProv && nextProv.models.length > 0 && !nextProv.models.includes(ab.model) ? nextProv.models[0] : ab.model,
                              });
                            }}
                          >
                            {activeProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>绑定模型（可选预设或手动修改）</div>
                          {availModels.length > 0 && (
                            <select
                              className="select"
                              style={{ width: '100%', height: 28, fontSize: 12, marginBottom: 5 }}
                              value={availModels.includes(ab.model) ? ab.model : ''}
                              onChange={(e) => {
                                if (e.target.value) updateDraftAgent(agentKey, { model: e.target.value });
                              }}
                            >
                              <option value="">-- 从供应商可用模型快选 --</option>
                              {availModels.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          )}
                          <input
                            className="input"
                            style={{ width: '100%', height: 28, fontSize: 12, fontFamily: 'monospace' }}
                            placeholder="手动输入模型 ID"
                            value={ab.model}
                            onChange={(e) => updateDraftAgent(agentKey, { model: e.target.value })}
                          />
                        </div>
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, marginBottom: 2 }}>
                            <span style={{ color: 'var(--text-3)' }}>采样温度（Temperature）</span>
                            <strong style={{ fontFamily: 'monospace' }}>{ab.temperature.toFixed(2)}</strong>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1.2}
                            step={0.05}
                            value={ab.temperature}
                            style={{ width: '100%' }}
                            onChange={(e) => updateDraftAgent(agentKey, { temperature: Number(e.target.value) })}
                          />
                        </div>
                        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
                          <span>启用企业标杆与错题本训练校准</span>
                          <input
                            type="checkbox"
                            checked={ab.enableTraining}
                            onChange={(e) => updateDraftAgent(agentKey, { enableTraining: e.target.checked })}
                          />
                        </label>
                        <div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 3 }}>裁判专属审查提示词</div>
                          <textarea
                            rows={3}
                            className="textarea"
                            style={{ width: '100%', fontSize: 11.5 }}
                            value={ab.personaPrompt}
                            onChange={(e) => updateDraftAgent(agentKey, { personaPrompt: e.target.value })}
                          />
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={savingAgentKey === agentKey}
                          onClick={() => void handleSaveSingleAgent(agentKey)}
                        >
                          <Save size={12} /> {savingAgentKey === agentKey ? '保存中...' : `保存 ${ab.displayName} 配置（立即生效）`}
                        </button>
                      </div>
                    )}
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}>
                      <span style={{ fontWeight: 600 }}>启用该裁判参与投票</span>
                      <input
                        type="checkbox"
                        checked={j.enabled}
                        onChange={(e) =>
                          updateCfg((p) => ({
                            ...p,
                            judges: { ...p.judges, [key]: { ...p.judges[key], enabled: e.target.checked } },
                          }))
                        }
                      />
                    </label>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-3)' }}>独立裁判副本数（实机 K8s）</span>
                        <strong style={{ fontFamily: 'monospace' }}>{j.pods} Pod</strong>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={4}
                        value={j.pods}
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          updateCfg((p) => ({
                            ...p,
                            judges: { ...p.judges, [key]: { ...p.judges[key], pods: Number(e.target.value) } },
                          }))
                        }
                      />
                    </div>
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <span style={{ color: 'var(--text-3)' }}>单次打分超时上限</span>
                        <strong style={{ fontFamily: 'monospace' }}>{j.timeoutSec} 秒</strong>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={300}
                        step={30}
                        value={j.timeoutSec}
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          updateCfg((p) => ({
                            ...p,
                            judges: { ...p.judges, [key]: { ...p.judges[key], timeoutSec: Number(e.target.value) } },
                          }))
                        }
                      />
                    </div>
                  </>
                );
              })()}
            </div>
            )}
          </div>

          {/* 实时三裁判投票实测结果卡 */}
          {liveTribunalResult && (
            <div className="card card-pad" style={{ borderColor: '#722ed1', background: '#fdfbff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: '#722ed1', display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Scale size={14} /> 实测三裁判投票结论
                </span>
                <span
                  className={`tag ${
                    liveTribunalResult.verdict.status === 'CONSENSUS_APPROVED'
                      ? 'tag-green'
                      : liveTribunalResult.verdict.status === 'CONSENSUS_DISPUTED'
                      ? 'tag-red'
                      : 'tag-orange'
                  }`}
                >
                  {liveTribunalResult.verdict.verdictLabel}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>
                会议：<strong>{liveTribunalResult.meetingTitle}</strong> · A 组主检：
                <strong>
                  {liveTribunalResult.primaryTotal}/30（{liveTribunalResult.primaryGrade}）
                </strong>{' '}
                · 4 引擎中位数：
                <strong>
                  {liveTribunalResult.verdict.medianTotal}/30（{liveTribunalResult.verdict.medianGrade}）
                </strong>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {liveTribunalResult.verdict.votes.map((v) => (
                  <div
                    key={v.agent}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      background: '#fff',
                      border: '1px solid var(--border)',
                      fontSize: 11.5,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontWeight: 600 }}>{v.label}</span>
                      <span
                        className={`tag ${
                          v.vote === 'APPROVE' ? 'tag-green' : v.vote === 'CHALLENGE' ? 'tag-red' : 'tag-gray'
                        }`}
                        style={{ fontSize: 10 }}
                      >
                        {v.vote === 'APPROVE' ? '✅ 赞成合理' : v.vote === 'CHALLENGE' ? '⚠️ 质疑偏差' : '弃权'}
                      </span>
                    </div>
                    <div style={{ color: 'var(--text-3)', marginTop: 2 }}>
                      {v.reason}（{(v.latencyMs / 1000).toFixed(1)}s）
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 版本与上次发布信息 */}
          <div className="card card-pad" style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.7 }}>
            <div>
              编排版本：<strong style={{ fontFamily: 'monospace', color: 'var(--text-1)' }}>{cfg.version}</strong>
            </div>
            {cfg.updatedAt && (
              <div>
                上次发布：{cfg.updatedAt}（{cfg.updatedBy || 'system'}）
              </div>
            )}
            <div>
              修改任意参数后点击右上角「发布并生效」，将同时写入 PostgreSQL、刷新 Redis 并在集群内自动触发 K8s Deployment 扩缩容。
            </div>
          </div>
        </div>
      </div>

      {/* 合并后的单场会议双源纪要编辑与四引擎逐维对照明细区 */}
      {extraMiddleContent}

      {/* 历史三裁判投票仲裁记录表 */}
      <div className="card card-pad">
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <span>三裁判交叉投票仲裁台账（最新 10 场）</span>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            点击任意场次即可在上方画布与右侧面板完整透视「主检 + 三裁判」质检全过程
          </span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>会议主题</th>
                <th>A 组主检分</th>
                <th>三位裁判投票明细</th>
                <th>中位数校准参考</th>
                <th>投票仲裁结论</th>
                <th>仲裁时间</th>
                <th style={{ width: 96, textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {!concData?.recentTribunals || concData.recentTribunals.length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 20 }}>
                    暂无三裁判投票记录；点击上方「真实三裁判投票实测」可立即对最新一场真实会议发起并行投票
                  </td>
                </tr>
              ) : (
                concData.recentTribunals.map((row) => {
                  const isReplaying = replayedAudit?.qcId === row.qcId;
                  const isLoadingRow = loadingAuditId === row.qcId;
                  return (
                    <tr
                      key={row.qcId}
                      onClick={() => void openTribunalAuditReplay(row.qcId)}
                      style={{
                        cursor: 'pointer',
                        background: isReplaying ? '#f5f3ff' : undefined,
                      }}
                      title="点击查看本场会议的主检与三裁判完整质检思考过程"
                    >
                      <td style={{ fontWeight: 600, color: 'var(--primary)' }}>{row.title}</td>
                      <td>
                        <span className="tag tag-blue">
                          {row.primaryTotal}/30 · {row.primaryGrade}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {(row.verdict?.votes || []).map((v) => (
                            <span
                              key={v.agent}
                              className={`tag ${
                                v.vote === 'APPROVE' ? 'tag-green' : v.vote === 'CHALLENGE' ? 'tag-red' : 'tag-gray'
                              }`}
                              style={{ fontSize: 11 }}
                              title={v.reason}
                            >
                              {v.agent.toUpperCase()} {v.total !== null ? `${v.total}分` : '弃权'}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {row.verdict?.medianTotal ?? row.primaryTotal}/30（{row.verdict?.medianGrade || row.primaryGrade}）
                      </td>
                      <td>
                        <span
                          className={`tag ${
                            row.verdict?.status === 'CONSENSUS_APPROVED'
                              ? 'tag-green'
                              : row.verdict?.status === 'CONSENSUS_DISPUTED'
                              ? 'tag-red'
                              : 'tag-orange'
                          }`}
                        >
                          {row.verdict?.verdictLabel || '已完成'}
                        </span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--text-3)' }}>{row.verdict?.decidedAt || row.updatedAt}</td>
                      <td style={{ textAlign: 'right' }}>
                        <span
                          className={`tag ${isReplaying ? 'tag-blue' : 'tag-gray'}`}
                          style={{ fontSize: 11 }}
                        >
                          {isLoadingRow ? '加载中…' : isReplaying ? '复盘中' : '看质检过程 →'}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 在途流水线 + 待探测队列 + 最新执行流水 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 14 }}>
        <div className="card card-pad">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              正在执行中的质检流水线（{concData?.activeJobs.length ?? 0}）
            </div>
            {(concData?.activeJobs.length ?? 0) > 0 && (
              <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                点击任意任务可在上方画布实时查看执行进度
              </span>
            )}
          </div>
          {!concData || concData.activeJobs.length === 0 ? (
            <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-3)', fontSize: 12.5 }}>
              当前无正在执行的质检任务，全部热备 Pod 处于零延迟静默待命状态
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>会议 / 会议室</th>
                  <th>阶段</th>
                  <th>执行 Pod</th>
                  <th style={{ width: 88, textAlign: 'right' }}>进度</th>
                </tr>
              </thead>
              <tbody>
                {concData.activeJobs.map((j) => {
                  const isTracking = trackedJobId === j.meetingId;
                  const elapsedSec = Math.max(0, Math.floor(Date.now() / 1000) - (j.startedAt || 0));
                  return (
                    <tr
                      key={j.meetingId}
                      onClick={() => startTrackingJob(j)}
                      style={{
                        cursor: 'pointer',
                        background: isTracking ? '#eff6ff' : undefined,
                      }}
                      title="点击在上方 S 型画布实时追踪该任务跑到哪个节点"
                    >
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--primary)' }}>{j.title}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          {j.roomName}
                          {j.startedAt > 0 ? ` · 已运行 ${elapsedSec}s` : ''}
                        </div>
                      </td>
                      <td>
                        <span className="tag tag-blue">{j.stage}</span>
                      </td>
                      <td style={{ fontFamily: 'monospace', fontSize: 11 }}>{j.podName.slice(-14)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <span
                          className={`tag ${isTracking ? 'tag-green' : 'tag-gray'}`}
                          style={{ fontSize: 11 }}
                        >
                          {isTracking ? '追踪中' : '查看进度 →'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="card card-pad">
          <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>
            待触发自动散会探测队列（{concData?.queuedProbes.length ?? 0}）
          </div>
          {!concData || concData.queuedProbes.length === 0 ? (
            <div style={{ padding: 18, textAlign: 'center', color: 'var(--text-3)', fontSize: 12.5 }}>
              暂无排队待探测会议；新预约会议将自动进入散会探测队列
            </div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>会议 / 会议室</th>
                  <th>计划探测时间</th>
                  <th>次数</th>
                </tr>
              </thead>
              <tbody>
                {concData.queuedProbes.map((q) => (
                  <tr key={`${q.meetingId}-${q.attempt}`}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{q.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{q.roomName}</div>
                    </td>
                    <td style={{ fontSize: 12 }}>{q.scheduledAt}</td>
                    <td><span className="tag tag-gray">第 {q.attempt + 1} 次</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* 最新 20 条执行流水 */}
      <div className="card card-pad">
        <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 10 }}>
          近期并发调度、投票与推送执行流水（最新 20 条）
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>会议 / 会议室</th>
                <th>阶段</th>
                <th>状态</th>
                <th>耗时</th>
                <th>详情</th>
              </tr>
            </thead>
            <tbody>
              {!concData || concData.recentRuns.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 18 }}>
                    暂无执行记录
                  </td>
                </tr>
              ) : (
                concData.recentRuns.map((r) => (
                  <tr key={r.id}>
                    <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{r.createdAt}</td>
                    <td>
                      <div style={{ fontWeight: 500 }}>{r.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{r.roomName}</div>
                    </td>
                    <td><span className="tag tag-gray">{r.stage}</span></td>
                    <td>
                      <span className={`tag ${r.status === 'success' ? 'tag-green' : r.status === 'failed' ? 'tag-red' : 'tag-orange'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td style={{ fontSize: 12 }}>{r.durationMs > 0 ? `${(r.durationMs / 1000).toFixed(1)}s` : '-'}</td>
                    <td style={{ fontSize: 12, color: 'var(--text-2)', maxWidth: 320 }}>{r.message}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
