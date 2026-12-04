import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Gavel,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AppealTicket,
  DimensionKey,
  QCRecord,
  RoleMeta,
} from '../types';
import {
  DEFAULT_SENSITIVE_KEYWORDS,
  DIMENSION_LABELS,
  PipelineSimulationOutput,
  runQcPipelineSimulation,
  TYPE_WEIGHT_RULES,
} from '../engine/qcEngine';
import {
  AgentBindingsConfig,
  AgentTrainingSample,
  api,
  ModelProvider,
  TypeWeightRuleConfig,
  WeightMatrixConfig,
} from '../services/api';
import { AIAgentsCenter } from './AIAgentsCenter';
import { AgentMemoryCenter } from './AgentMemoryCenter';
import {
  PipelineDemoNodeState,
  PipelineDemoTrace,
  PipelineNodeId,
  QCPipelineEditor,
} from './QCPipelineEditor';

interface QCGovernanceViewProps {
  qcRecords: QCRecord[];
  appeals: AppealTicket[];
  roleMeta: RoleMeta;
  shadowMode: boolean;
  onToggleShadowMode: (val: boolean) => void;
  onResolveAppeal: (
    appealId: string,
    conclusion: '驳回' | '部分成立改判' | '完全成立作废',
    reason: string,
    overrideScores?: Partial<Record<DimensionKey, number>>,
    saveAsTrainingSample?: boolean
  ) => void;
  onRefreshData?: () => void;
  onToast: (msg: string) => void;
}

const VIRTUAL_DEMO_MEETINGS = [
  {
    id: 'vm1',
    shortLabel: '虚拟场次 1：跨境支付容灾方案评审会',
    title: '支付网关容灾方案评审会',
    topicLabel: '2026大促支付容灾改造',
    attendeeCount: 8,
    startHour: 14,
    durationMinutes: 60,
    manualSensitive: false,
    transcriptText:
      '张伟（主持人）：今天会议的核心目标是评审跨境支付网关双活容灾的切换方案，结合黑五大促峰值流量，确认最终落地架构、预算上限和上线排期。\n林晓雯（架构师）：我们对比了两套方案。方案一是基于华东与华南异地多活，核心支付链路 RTO 切换时间低于 30 秒，RPO 接近 0，但年度云资源和专线成本增加 12 万元；方案二是主备冷切，年增成本仅 3 万元，但故障恢复耗时约 5 分钟，大促期间预计影响约 2000 笔海外订单。\n周敏（财务）：12 万预算在年度基础设施容灾专项内可以覆盖，前提是改造验收后必须做全链路断网演练。\n陈志远（研发总监）：经讨论各方意见一致，正式拍板采用方案一异地多活架构，确保黑五大促零资损、可自动切换。\n张伟（主持人）：下面明确行动项和截止时间：第一，请林晓雯本周五 18:00 前提交详细改造排期与回滚预案；第二，请李航下周三前完成压测环境搭建并输出压测报告；第三，周敏下周一协助完成预算立项审批。大家没有其他异议，本次评审会准时结束。',
  },
  {
    id: 'vm2',
    shortLabel: '虚拟场次 2：华东交付周例会',
    title: '华东交付周例会',
    topicLabel: '华东交付日常同步',
    attendeeCount: 6,
    startHour: 11,
    durationMinutes: 40,
    manualSensitive: false,
    transcriptText:
      '赵明（交付经理）：本周华东几个项目进度大家再对一下。嗯嗯嗯，那个排期表再看一下，现场杂音无法识别，差不多就这样吧，散会。',
  },
  {
    id: 'vm3',
    shortLabel: '虚拟场次 3：核心骨干薪酬与绩效沟通',
    title: '核心骨干年度薪酬与职级沟通',
    topicLabel: 'HRBP年度沟通',
    attendeeCount: 2,
    startHour: 15,
    durationMinutes: 35,
    manualSensitive: false,
    transcriptText:
      '王芳（HRBP）：今天一对一沟通的核心目标是同步你本年度的绩效沟通结论、职级晋升评审结果以及明年薪酬包调整方案，同时对齐下季度个人发展目标。\n李明（技术骨干）：感谢公司认可，今年我主要负责海外仓调度系统重构与黑五峰值稳定性保障，系统可用率从 99.5% 提升到 99.96%，并带教了两名新入职工程师。\n王芳（HRBP）：研发委员会一致认可你的核心产出，本次年度面谈正式确认：你的年度考评等级定为 A，职级由 P6 晋升为 P7，年度薪酬包整体上调 18%，调薪自下月 1 日起正式生效。\n李明（技术骨干）：方案非常清晰，我没有异议，下季度我会重点推进智能补货算法上线和核心链路压测自动化。\n王芳（HRBP）：下面明确两项后续行动：第一，我在本周五 18:00 前完成 HR 系统调薪审批单与晋升确认函发起；第二，请你下周二前在系统内确认年度目标书并签署保密确认。本次沟通到此结束。',
  },
];

interface PreviewSessionItem {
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
}

type QCMetricsData = Awaited<ReturnType<typeof api.getQCMetrics>>;

export const QCGovernanceView: React.FC<QCGovernanceViewProps> = ({
  qcRecords,
  appeals,
  roleMeta,
  shadowMode,
  onToggleShadowMode,
  onResolveAppeal,
  onRefreshData,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'sandbox' | 'agents' | 'memory' | 'overview' | 'rules' | 'appeals'>('sandbox');
  const [aiProviders, setAiProviders] = useState<ModelProvider[]>([]);
  const [agentBindings, setAgentBindings] = useState<AgentBindingsConfig | null>(null);
  const [trainingSamples, setTrainingSamples] = useState<AgentTrainingSample[]>([]);
  const [saveAppealToTraining, setSaveAppealToTraining] = useState(true);

  const loadAIAgentsData = useCallback(async () => {
    try {
      const [pRes, aRes, tRes] = await Promise.all([
        api.getAIProviders().catch(() => null),
        api.getAIAgents().catch(() => null),
        api.getTrainingSamples().catch(() => null),
      ]);
      if (pRes?.items) setAiProviders(pRes.items);
      if (aRes?.agents) setAgentBindings(aRes);
      if (tRes?.items) setTrainingSamples(tRes.items);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadAIAgentsData();
  }, [loadAIAgentsData]);

  useEffect(() => {
    if (subTab === 'agents' || subTab === 'memory') {
      void loadAIAgentsData();
    }
  }, [subTab, loadAIAgentsData]);

  const handleSaveAgentBindings = useCallback(
    async (next: AgentBindingsConfig) => {
      const res = await api.updateAIAgents(next);
      if (res.config) setAgentBindings(res.config);
      onToast('四大质检 Agent 模型与提示词配置已保存并立即热生效（无需重启 Pod）');
    },
    [onToast]
  );

  const [keywords, setKeywords] = useState<string[]>(DEFAULT_SENSITIVE_KEYWORDS);
  const [newKeyword, setNewKeyword] = useState('');
  const [savingKeywords, setSavingKeywords] = useState(false);

  const defaultMatrixState: WeightMatrixConfig = {
    version: 'v2.1',
    updatedAt: '2026-11-15',
    updatedBy: 'system',
    rules: TYPE_WEIGHT_RULES.map((r) => ({
      meetingType: r.meetingType,
      weights: { ...r.weights },
      exemptActionHardFlaw: r.exemptActionHardFlaw,
      exemptKeyThreshold: r.exemptKeyThreshold,
    })),
  };
  const [weightMatrix, setWeightMatrix] = useState<WeightMatrixConfig>(defaultMatrixState);
  const [matrixDirty, setMatrixDirty] = useState(false);
  const [savingMatrix, setSavingMatrix] = useState(false);
  const [liveHardGate, setLiveHardGate] = useState({ minMinutes: 5, minHumans: 2, minChars: 150 });

  const loadRulesFromServer = useCallback(async () => {
    try {
      const [kwRes, wmRes, pRes] = await Promise.all([
        api.getSensitiveKeywords().catch(() => null),
        api.getWeightMatrix().catch(() => null),
        api.getPipelineConfig().catch(() => null),
      ]);
      if (kwRes && Array.isArray(kwRes.keywords)) {
        setKeywords(kwRes.keywords);
      }
      if (wmRes && Array.isArray(wmRes.rules) && wmRes.rules.length > 0) {
        setWeightMatrix(wmRes);
        setMatrixDirty(false);
      }
      if (pRes?.hardGate) {
        setLiveHardGate({
          minMinutes: pRes.hardGate.minMinutes || 5,
          minHumans: pRes.hardGate.minHumans || 2,
          minChars: pRes.hardGate.minChars || 150,
        });
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadRulesFromServer();
  }, [loadRulesFromServer]);

  useEffect(() => {
    if (subTab === 'rules') {
      void loadRulesFromServer();
    }
  }, [subTab, loadRulesFromServer]);

  const persistKeywords = async (nextList: string[], successMsg: string) => {
    const prev = keywords;
    setKeywords(nextList);
    setSavingKeywords(true);
    try {
      const res = await api.updateSensitiveKeywords(nextList);
      setKeywords(res.keywords || nextList);
      onToast(successMsg);
    } catch (e) {
      setKeywords(prev);
      onToast(`敏感词保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingKeywords(false);
    }
  };

  const updateMatrixWeight = (meetingType: string, dim: DimensionKey, val: number) => {
    const clamped = Number.isFinite(val) ? Math.max(0, Math.min(15, Math.round(val))) : 0;
    setWeightMatrix((prev) => ({
      ...prev,
      rules: prev.rules.map((r) =>
        r.meetingType === meetingType
          ? { ...r, weights: { ...r.weights, [dim]: clamped } }
          : r
      ),
    }));
    setMatrixDirty(true);
  };

  const toggleMatrixExempt = (meetingType: string, checked: boolean) => {
    setWeightMatrix((prev) => ({
      ...prev,
      rules: prev.rules.map((r) =>
        r.meetingType === meetingType
          ? { ...r, exemptActionHardFlaw: checked, exemptKeyThreshold: checked }
          : r
      ),
    }));
    setMatrixDirty(true);
  };

  const getRuleSum = (r: TypeWeightRuleConfig) =>
    (r.weights.goal || 0) +
    (r.weights.discussion || 0) +
    (r.weights.decision || 0) +
    (r.weights.action || 0) +
    (r.weights.efficiency || 0) +
    (r.weights.role || 0);

  const hasInvalidMatrixRow = weightMatrix.rules.some(
    (r) =>
      getRuleSum(r) !== 30 ||
      Object.values(r.weights).some((w) => w < 1 || w > 15)
  );

  const handleSaveWeightMatrix = async () => {
    if (hasInvalidMatrixRow) {
      onToast('保存失败：每种会议类型的 6 项权重均须在 1–15 之间，且合计必须等于 30');
      return;
    }
    setSavingMatrix(true);
    try {
      const res = await api.updateWeightMatrix(weightMatrix);
      if (res.matrix) {
        setWeightMatrix(res.matrix);
      }
      setMatrixDirty(false);
      onToast(`权重与门槛豁免矩阵已保存并立即生效（版本 ${res.matrix?.version || weightMatrix.version}）`);
    } catch (e) {
      onToast(`保存权重矩阵失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingMatrix(false);
    }
  };

  // 合并后的可视化实时演练与沙盒状态（主检 Qwen4-Max + 3 席 DeepSeek-v4.1-flash 民主裁判）
  const [sbEngineMode, setSbEngineMode] = useState<'full' | 'primary' | 'local'>('full');
  const [demoSourceMode, setDemoSourceMode] = useState<'real' | 'virtual'>('real');
  const [selectedRealRecordId, setSelectedRealRecordId] = useState<string>('');
  const [activeVirtualIdx, setActiveVirtualIdx] = useState<number | null>(0);
  const [sbTitle, setSbTitle] = useState(VIRTUAL_DEMO_MEETINGS[0].title);
  const [sbTopicLabel, setSbTopicLabel] = useState(VIRTUAL_DEMO_MEETINGS[0].topicLabel);
  const [sbAttendees, setSbAttendees] = useState(VIRTUAL_DEMO_MEETINGS[0].attendeeCount);
  const [sbHour, setSbHour] = useState(VIRTUAL_DEMO_MEETINGS[0].startHour);
  const [sbDuration, setSbDuration] = useState(VIRTUAL_DEMO_MEETINGS[0].durationMinutes);
  const [sbSensitive, setSbSensitive] = useState(false);
  const [sbText, setSbText] = useState(VIRTUAL_DEMO_MEETINGS[0].transcriptText);
  const [sbVerbatimText, setSbVerbatimText] = useState('');
  const [sbSourceMode, setSbSourceMode] = useState('summary_only');
  const [sbSpeakerStats, setSbSpeakerStats] = useState<NonNullable<PreviewSessionItem['speakerStats']>>([]);
  const [sbAttendeeNames, setSbAttendeeNames] = useState<string[]>([]);
  const [sbStructuredParas, setSbStructuredParas] = useState<Record<string, unknown>[]>([]);
  const [sbSourceLabel, setSbSourceLabel] = useState(VIRTUAL_DEMO_MEETINGS[0].shortLabel);
  const [sbOutput, setSbOutput] = useState<PipelineSimulationOutput | null>(null);
  const [sbPreparing, setSbPreparing] = useState(false);
  const [sbRunningA, setSbRunningA] = useState(false);
  const [sbRunningJ1, setSbRunningJ1] = useState(false);
  const [sbRunningJ2, setSbRunningJ2] = useState(false);
  const [sbRunningJ3, setSbRunningJ3] = useState(false);
  const sbRunning = sbPreparing || sbRunningA || sbRunningJ1 || sbRunningJ2 || sbRunningJ3;
  const [sbElapsedMs, setSbElapsedMs] = useState(0);
  const [sbLiveA, setSbLiveA] = useState<Record<string, unknown> | null>(null);
  const [sbLiveJ1, setSbLiveJ1] = useState<Record<string, unknown> | null>(null);
  const [sbLiveJ2, setSbLiveJ2] = useState<Record<string, unknown> | null>(null);
  const [sbLiveJ3, setSbLiveJ3] = useState<Record<string, unknown> | null>(null);
  const [sbErrA, setSbErrA] = useState('');
  const [sbErrJ1, setSbErrJ1] = useState('');
  const [sbErrJ2, setSbErrJ2] = useState('');
  const [sbErrJ3, setSbErrJ3] = useState('');
  const [demoTrace, setDemoTrace] = useState<PipelineDemoTrace | null>(null);

  const patchDemoNode = useCallback(
    (
      nodeId: PipelineNodeId,
      patch: Partial<PipelineDemoNodeState>,
      opts?: { active?: boolean; focusNode?: PipelineNodeId | null }
    ) => {
      setDemoTrace((prev) => {
        const base: PipelineDemoTrace = prev || { active: true, nodes: {} };
        const existing = base.nodes[nodeId] || { status: 'idle' };
        return {
          ...base,
          active: opts?.active !== undefined ? opts.active : base.active,
          focusNode: opts?.focusNode !== undefined ? opts.focusNode : base.focusNode,
          nodes: {
            ...base.nodes,
            [nodeId]: { ...existing, ...patch },
          },
        };
      });
    },
    []
  );

  useEffect(() => {
    if (!sbRunning) return;
    const startedAt = Date.now();
    setSbElapsedMs(0);
    const timer = window.setInterval(() => {
      setSbElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(timer);
  }, [sbRunning]);

  // 真实运行监控与成本熔断数据（完全来自 PostgreSQL /api/v1/qc/metrics）
  const [metrics, setMetrics] = useState<QCMetricsData | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [metricsErr, setMetricsErr] = useState('');

  const loadMetrics = useCallback(async () => {
    setLoadingMetrics(true);
    setMetricsErr('');
    try {
      const data = await api.getQCMetrics();
      setMetrics(data);
    } catch (e) {
      setMetricsErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMetrics(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === 'overview') {
      void loadMetrics();
    }
  }, [subTab, loadMetrics]);

  // 真实 9 位飞书会议号拉取状态（点击「启动可视化质检演练」时在「飞书拉取与限流阀」节点自动触发）
  const [fetchMeetingNo, setFetchMeetingNo] = useState('');
  const [savingCurrentSession, setSavingCurrentSession] = useState(false);
  const [fetchResultMsg, setFetchResultMsg] = useState('');
  const [previewMeetingNo, setPreviewMeetingNo] = useState('');
  const [previewItems, setPreviewItems] = useState<PreviewSessionItem[]>([]);
  const [selectedPreviewIdx, setSelectedPreviewIdx] = useState<number | null>(null);

  const buildMergedParas = (item: PreviewSessionItem): Record<string, unknown>[] => {
    const mergedParas: Record<string, unknown>[] = [];
    let idx = 1;
    for (const p of item.summaryParagraphs || []) {
      mergedParas.push({ ...p, index: idx++, source: 'summary' });
    }
    for (const p of item.verbatimParagraphs || []) {
      mergedParas.push({ ...p, index: idx++, source: 'verbatim' });
    }
    return mergedParas;
  };

  const applyPreviewSession = (item: PreviewSessionItem, meetingNo: string) => {
    const mergedParas = buildMergedParas(item);
    setActiveVirtualIdx(null);
    setSelectedPreviewIdx(item.index);
    setSbTitle(item.title || `飞书会议 ${meetingNo}`);
    setSbTopicLabel(item.topicLabel && item.topicLabel.trim() ? item.topicLabel : '无');
    setSbAttendees(item.humanAttendees || 2);
    setSbHour(item.startHour ?? 14);
    setSbDuration(item.actualMinutes || 30);
    setSbSensitive(false);
    setSbText(item.rawContent || '');
    setSbVerbatimText(item.verbatimContent || '');
    setSbSourceMode(item.sourceMode || (item.verbatimContent ? 'dual_source' : 'summary_only'));
    setSbSpeakerStats(item.speakerStats || []);
    setSbAttendeeNames(item.attendeeNames || []);
    setSbStructuredParas(mergedParas);
    setSbSourceLabel(
      `真实飞书会议 ${meetingNo} · 场次 ${item.index}${item.dateLabel ? `（${item.dateLabel}）` : ''}`
    );
    setSbOutput(null);
    setSbLiveA(null);
    setSbLiveJ1(null);
    setSbLiveJ2(null);
    setSbLiveJ3(null);
    setSbErrA('');
    setSbErrJ1('');
    setSbErrJ2('');
    setSbErrJ3('');
    return mergedParas;
  };

  const handleSaveCurrentPreviewSession = async () => {
    if (!previewMeetingNo || selectedPreviewIdx === null) return;
    const current = previewItems.find((it) => it.index === selectedPreviewIdx);
    if (!current || current.state !== 'read') return;
    setSavingCurrentSession(true);
    try {
      const res = await api.fetchMinutesByNo({
        meetingNo: previewMeetingNo,
        vcMeetingId: current.vcMeetingId,
        topicLabel: sbTopicLabel.trim() || '无',
        deptName: roleMeta.department,
        title: sbTitle.trim() || current.title,
      });
      if (res.ok) {
        setFetchResultMsg(
          `场次 ${current.index}（${res.fetchedChars} 字）已完成正式入库并触发 A 组主检 + 民主裁判质检。`
        );
        onToast(`场次 ${current.index} 已正式入库！`);
        onRefreshData?.();
      } else {
        setFetchResultMsg(res.message || `入库失败（状态：${res.state}）`);
      }
    } catch (e) {
      setFetchResultMsg(`正式入库失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingCurrentSession(false);
    }
  };

  // 人工复核弹窗
  const [reviewingAppeal, setReviewingAppeal] = useState<AppealTicket | null>(null);
  const [reviewConclusion, setReviewConclusion] = useState<
    '驳回' | '部分成立改判' | '完全成立作废'
  >('部分成立改判');
  const [reviewReason, setReviewReason] = useState(
    '已核实会议室电子白板拍照存档，行动项与责任人清晰，将行动项由 1 分改判为 4 分。'
  );
  const [overrideActionScore, setOverrideActionScore] = useState(4);
  const [overrideDecisionScore, setOverrideDecisionScore] = useState(3);

  const canEditRules = roleMeta.id === 'governance_admin';
  const pendingAppeals = appeals.filter((a) => a.status === '待受理');
  const realDemoCandidates = qcRecords.filter((r) => (r.transcript && r.transcript.length > 0) || Boolean(r.summaryLine));

  const loadRealRecord = useCallback((rec: QCRecord) => {
    const joinedText = (rec.transcript || [])
      .map((p) => `${p.speaker ? `${p.speaker}：` : ''}${p.text || ''}`)
      .filter(Boolean)
      .join('\n');
    const paras = (rec.transcript || []).map((p, idx) => ({
      index: p.index || idx + 1,
      speaker: p.speaker || '',
      timestamp: p.time || '',
      text: p.text || '',
      source: 'summary',
    }));
    const parsedHour = Number((rec.startTime || '14:00').split(':')[0]);
    setDemoSourceMode('real');
    setSelectedRealRecordId(rec.id);
    setActiveVirtualIdx(null);
    setFetchMeetingNo('');
    setPreviewMeetingNo('');
    setPreviewItems([]);
    setSelectedPreviewIdx(null);
    setFetchResultMsg('');
    setSbTitle(rec.title || '真实会议');
    setSbTopicLabel('无');
    setSbAttendees(rec.attendedOrRsvpCount || rec.invitedCount || 2);
    setSbHour(Number.isFinite(parsedHour) ? parsedHour : 14);
    setSbDuration(rec.actualMinutes || 30);
    setSbSensitive(false);
    setSbText(joinedText || rec.summaryLine || '');
    setSbVerbatimText('');
    setSbSourceMode('summary_only');
    setSbSpeakerStats([]);
    setSbAttendeeNames(rec.organizer ? [rec.organizer] : []);
    setSbStructuredParas(paras);
    setSbSourceLabel(`真实会议 · ${rec.title}（${rec.date}）`);
    setSbLiveA(null);
    setSbLiveJ1(null);
    setSbLiveJ2(null);
    setSbLiveJ3(null);
    setSbErrA('');
    setSbErrJ1('');
    setSbErrJ2('');
    setSbErrJ3('');
    setDemoTrace(null);
    setSbOutput(null);
  }, []);

  // 首次加载到真实历史会议时，默认自动选中最新一场真实会议作为「真实会议」演练选项
  useEffect(() => {
    if (
      demoSourceMode === 'real' &&
      !selectedRealRecordId &&
      !fetchMeetingNo.trim() &&
      realDemoCandidates.length > 0
    ) {
      loadRealRecord(realDemoCandidates[0]);
    }
  }, [demoSourceMode, selectedRealRecordId, fetchMeetingNo, realDemoCandidates, loadRealRecord]);

  const loadVirtualMeeting = (idx: number) => {
    const p = VIRTUAL_DEMO_MEETINGS[idx];
    setDemoSourceMode('virtual');
    setSelectedRealRecordId('');
    setActiveVirtualIdx(idx);
    setFetchMeetingNo('');
    setPreviewMeetingNo('');
    setPreviewItems([]);
    setSelectedPreviewIdx(null);
    setFetchResultMsg('');
    setSbTitle(p.title);
    setSbTopicLabel(p.topicLabel);
    setSbAttendees(p.attendeeCount);
    setSbHour(p.startHour);
    setSbDuration(p.durationMinutes);
    setSbSensitive(p.manualSensitive);
    setSbText(p.transcriptText);
    setSbVerbatimText('');
    setSbSourceMode('summary_only');
    setSbSpeakerStats([]);
    setSbAttendeeNames([]);
    setSbStructuredParas([]);
    setSbSourceLabel(p.shortLabel);
    setSbLiveA(null);
    setSbLiveJ1(null);
    setSbLiveJ2(null);
    setSbLiveJ3(null);
    setSbErrA('');
    setSbErrJ1('');
    setSbErrJ2('');
    setSbErrJ3('');
    setDemoTrace(null);
    setSbOutput(null);
  };

  const runSandbox = async () => {
    const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    setSbOutput(null);
    setSbLiveA(null);
    setSbLiveJ1(null);
    setSbLiveJ2(null);
    setSbLiveJ3(null);
    setSbErrA('');
    setSbErrJ1('');
    setSbErrJ2('');
    setSbErrJ3('');
    setFetchResultMsg('');

    const cleanMeetingNo = fetchMeetingNo.replace(/\s+/g, '');
    if (cleanMeetingNo && !/^\d{9}$/.test(cleanMeetingNo)) {
      onToast('飞书会议号须为 9 位数字（例如 549759469），或点击下方虚拟演练场次');
      return;
    }

    // 准备当前演练目标的本地快照变量（若输入了 9 位真实飞书会议号，将在「飞书拉取与限流阀」阶段实时覆盖为真实纪要！）
    let curTitle = sbTitle.trim() || '未命名会议';
    let curTopicLabel = sbTopicLabel.trim() || '无';
    let curAttendees = sbAttendees;
    let curHour = sbHour;
    let curDuration = sbDuration;
    let curSensitive = sbSensitive;
    let curText = sbText;
    let curVerbatimText = sbVerbatimText;
    let curSourceMode = sbSourceMode;
    let curSpeakerStats = sbSpeakerStats;
    let curAttendeeNames = sbAttendeeNames;
    let curStructuredParas = sbStructuredParas;
    let curSourceLabel = sbSourceLabel;

    setSbPreparing(true);
    const tStart = Date.now();

    // 阶段 1：散会触发器 -> 静默热备调度池 -> 飞书拉取与限流阀（先严格按序走完拉取，门控与主检均保持未触发）
    const needRealFetch = Boolean(cleanMeetingNo && cleanMeetingNo !== previewMeetingNo);
    setDemoTrace({
      active: true,
      meetingTitle: cleanMeetingNo ? `飞书会议 ${cleanMeetingNo}` : curTitle,
      focusNode: 'feishu_fetch',
      nodes: {
        trigger: {
          status: 'passed',
          badge: cleanMeetingNo ? `会议号 ${cleanMeetingNo} · 触发` : '演练触发 · 秒级接单',
          summary: cleanMeetingNo
            ? `已捕获真实飞书会议号 ${cleanMeetingNo}，触发全流程可视化演练。`
            : `已装载演练场次「${curTitle}」，触发全流程可视化演练。`,
          logs: [cleanMeetingNo ? `目标会议号：${cleanMeetingNo}` : `演练会议：${curTitle}`],
        },
        worker_pool: {
          status: 'passed',
          badge: '热备池抢占 · 槽位分配',
          summary: '已从 6 Pod × 10 槽 = 60 并发静默热备调度池瞬时分配执行槽位。',
          logs: ['主检路由：K8s Service meeting-elf-ai (6 Pod · qwen4-max)', '民主裁判：3 席 DeepSeek-v4.1-flash 独立 Service'],
        },
        feishu_fetch: {
          status: 'running',
          startedAt: tStart,
          badge: needRealFetch ? `拉取飞书 ${cleanMeetingNo}...` : '装载双源纪要中...',
          summary: needRealFetch
            ? `正在通过飞书分布式限流阀（25 QPS）拉取会议 ${cleanMeetingNo} 的智能纪要与真实逐字稿...`
            : `正在装载「${curTitle}」会议文本与参会人元数据...`,
        },
      },
    });

    if (needRealFetch) {
      try {
        const res = await api.previewMinutesByNo({ meetingNo: cleanMeetingNo });
        const items = res.items || [];
        setPreviewMeetingNo(cleanMeetingNo);
        setPreviewItems(items);
        // 与正式生产一致：默认选取最新一场可读纪要
        const latestReadable = [...items].reverse().find((it) => it.state === 'read');
        if (!latestReadable) {
          const msg = res.message || `会议号 ${cleanMeetingNo} 未拉取到可用飞书智能纪要`;
          setFetchResultMsg(msg);
          patchDemoNode(
            'feishu_fetch',
            { status: 'error', badge: '未读到纪要', summary: msg, logs: [msg] },
            { active: false, focusNode: 'feishu_fetch' }
          );
          setSbPreparing(false);
          onToast(msg);
          return;
        }
        const mergedParas = applyPreviewSession(latestReadable, cleanMeetingNo);
        curTitle = latestReadable.title || `飞书会议 ${cleanMeetingNo}`;
        curTopicLabel = latestReadable.topicLabel?.trim() || '无';
        curAttendees = latestReadable.humanAttendees || 2;
        curHour = latestReadable.startHour ?? 14;
        curDuration = latestReadable.actualMinutes || 30;
        curSensitive = false;
        curText = latestReadable.rawContent || '';
        curVerbatimText = latestReadable.verbatimContent || '';
        curSourceMode = latestReadable.sourceMode || (curVerbatimText ? 'dual_source' : 'summary_only');
        curSpeakerStats = latestReadable.speakerStats || [];
        curAttendeeNames = latestReadable.attendeeNames || [];
        curStructuredParas = mergedParas;
        curSourceLabel = `真实飞书会议 ${cleanMeetingNo} · 场次 ${latestReadable.index}${latestReadable.dateLabel ? `（${latestReadable.dateLabel}）` : ''}`;
      } catch (e) {
        const msg = `飞书拉取失败：${e instanceof Error ? e.message : String(e)}`;
        setFetchResultMsg(msg);
        patchDemoNode(
          'feishu_fetch',
          { status: 'error', badge: '飞书拉取异常', summary: msg, logs: [msg] },
          { active: false, focusNode: 'feishu_fetch' }
        );
        setSbPreparing(false);
        onToast(msg);
        return;
      }
    } else {
      await sleep(320);
    }

    const summaryLen = curText.trim().length;
    const verbatimLen = curVerbatimText.trim().length;
    const maxChars = Math.max(summaryLen, verbatimLen);

    // 实时同步最新数据库敏感词库与门控阈值（确保刚刚修改/删除敏感词或字数门槛后毫秒级生效）
    let activeKeywords = keywords;
    let gateRules = liveHardGate;
    try {
      const [kwRes, pRes] = await Promise.all([
        api.getSensitiveKeywords().catch(() => null),
        api.getPipelineConfig().catch(() => null),
      ]);
      if (kwRes && Array.isArray(kwRes.keywords)) {
        activeKeywords = kwRes.keywords;
        setKeywords(activeKeywords);
      }
      if (pRes?.hardGate) {
        gateRules = {
          minMinutes: pRes.hardGate.minMinutes || 5,
          minHumans: pRes.hardGate.minHumans || 2,
          minChars: pRes.hardGate.minChars || 150,
        };
        setLiveHardGate(gateRules);
      }
    } catch {
      // fallback to state
    }

    setDemoTrace((prev) => ({
      active: true,
      meetingTitle: curTitle,
      focusNode: 'hard_gate',
      nodes: {
        ...(prev?.nodes || {}),
        feishu_fetch: {
          status: 'passed',
          badge: `${curSourceMode === 'dual_source' ? '双源' : '纪要'} ${summaryLen}字${verbatimLen > 0 ? `+${verbatimLen}字` : ''}`,
          summary: `已完成语料拉取：「${curTitle}」（智能纪要 ${summaryLen} 字${verbatimLen > 0 ? ` + 逐字稿 ${verbatimLen} 字` : ''}，真人参会 ${curAttendees} 人，时长 ${curDuration} 分钟）。`,
          logs: [
            `会议来源：${curSourceLabel}`,
            curAttendeeNames.length > 0 ? `真人参会人：${curAttendeeNames.join('、')}` : `应参会人数：${curAttendees} 人`,
            `下一步进入「硬过滤与质量门控」校验（主检尚未触发）`,
          ],
        },
        // 阶段 2：仅点亮「硬过滤与质量门控」，此时 A 组主检必须保持待命（idle）！
        hard_gate: {
          status: 'running',
          startedAt: Date.now(),
          badge: '硬过滤与门控研判中...',
          summary: `正在对「${curTitle}」执行 0-Token 硬过滤（敏感词/豁免/时长/人数）与纪要有效字数门控...`,
          logs: [
            `检测会议标题与正文是否命中敏感词库（当前数据库生效 ${activeKeywords.length} 个敏感词）`,
            `检测会议规模：${curAttendees} 人（门槛 ≥${gateRules.minHumans} 人）、${curDuration} 分钟（门槛 ≥${gateRules.minMinutes} 分）`,
            `检测有效文本长度：${maxChars} 字（门控 ≥${gateRules.minChars} 字）`,
          ],
        },
      },
    }));

    // 给硬过滤门控一个清晰的 650ms 视觉研判窗口，确保领导清晰看到“先门控 → 后主检”的严格顺序
    await sleep(650);

    // 本地模拟模式分支
    if (sbEngineMode === 'local') {
      const out = runQcPipelineSimulation({
        title: curTitle,
        attendeeCount: curAttendees,
        startHour: curHour,
        durationMinutes: curDuration,
        manualSensitive: curSensitive,
        transcriptText: curText,
        sensitiveKeywords: activeKeywords,
      });
      setSbOutput(out);
      const blocked = out.finalStatus === '不质检' || out.finalStatus === '信息不足';
      if (blocked) {
        patchDemoNode(
          'hard_gate',
          {
            status: 'blocked',
            badge: `0 Token 拦截 · ${out.finalStatus}`,
            summary: out.ruleTriggers.join('；') || out.finalStatus,
            logs: out.steps.map((s) => `${s.step}：${s.detail}`),
          },
          { active: false, focusNode: 'hard_gate' }
        );
      } else {
        patchDemoNode('hard_gate', {
          status: 'passed',
          badge: `✓ 放行 · ${curAttendees}人 · ${maxChars}字`,
          summary: `通过硬过滤与质量门控（非敏感 · ${curAttendees} 人 · ${curDuration} 分 · ${maxChars} 字）。`,
          logs: out.steps.slice(0, 2).map((s) => `${s.step}：${s.detail}`),
        });
        patchDemoNode(
          'ai_primary',
          {
            status: 'passed',
            badge: `${out.totalScore ?? '-'}/30 · ${out.grade || out.finalStatus}`,
            summary: `本地规则评估完成：${out.totalScore ?? '-'}/30（${out.grade || out.finalStatus}）`,
            logs: out.steps.map((s) => `${s.step}：${s.detail}`),
          },
          { focusNode: 'ai_primary' }
        );
        patchDemoNode(
          'feishu_push',
          { status: 'passed', badge: '演练模式 · 不推送', summary: '本地模拟不向飞书发送卡片' },
          { active: false }
        );
      }
      setSbPreparing(false);
      onToast(`本地模拟运行完毕：最终状态「${out.finalStatus}」`);
      return;
    }

    const basePayload: Record<string, unknown> = {
      title: curTitle,
      topicLabel: curTopicLabel,
      sourceMode: curSourceMode,
      transcriptText: curText,
      verbatimText: curVerbatimText,
      attendeeCount: curAttendees,
      durationMinutes: curDuration,
      manualSensitive: curSensitive,
      speakerStats: curSpeakerStats,
      attendeeNames: curAttendeeNames,
    };
    if (curStructuredParas.length > 0) {
      basePayload.paragraphs = curStructuredParas;
    }

    // 确定性硬过滤与质量门控前置研判（完全对齐后端最新数据库词库与门控阈值）
    const combinedLower = `${curTitle}\n${curText}`.toLowerCase();
    const matchedKw = activeKeywords.filter((kw) => kw.trim() && combinedLower.includes(kw.trim().toLowerCase()));
    const preBlocked =
      curSensitive ||
      matchedKw.length > 0 ||
      curAttendees < gateRules.minHumans ||
      curDuration < gateRules.minMinutes ||
      maxChars < gateRules.minChars;

    if (preBlocked) {
      try {
        const resGate = await api.sandboxEvaluate({ ...basePayload, abGroup: 'a' });
        setSbLiveA(resGate);
        const stGate = String(resGate?.status || '');
        if (stGate === 'EXCLUDED' || stGate === 'INSUFFICIENT') {
          const blockReason = String(
            resGate?.exclude_reason ||
              resGate?.insufficient_reason ||
              (matchedKw.length > 0 ? `命中敏感词库：${matchedKw.join('、')}` : '纪要有效字数不足门控阈值')
          );
          const traceList = Array.isArray(resGate?.trace_steps)
            ? (resGate.trace_steps as { title?: string; summary?: string; details?: string[] }[]).flatMap((s) => [
                `${s.title || ''}：${s.summary || ''}`,
                ...(s.details || []),
              ])
            : [];
          patchDemoNode(
            'hard_gate',
            {
              status: 'blocked',
              badge: `0 Token 拦截 · ${stGate === 'EXCLUDED' ? '硬过滤排除' : '信息不足'}`,
              summary: blockReason,
              logs:
                traceList.length > 0
                  ? [...traceList, '✓ 门控在调用大模型之前即拦截，本次消耗 0 Token，未唤醒主检与裁判 Pod。']
                  : [blockReason, '✓ 门控在调用大模型之前即拦截，本次消耗 0 Token，未唤醒主检与裁判 Pod。'],
            },
            { active: false, focusNode: 'hard_gate' }
          );
          setSbPreparing(false);
          onToast(`硬过滤与质量门控已 0 Token 拦截：${blockReason}`);
          return;
        }
      } catch {
        // 若前置探针异常则继续交给主检兜底
      }
    }

    // 门控校验通过！先将「硬过滤与质量门控」点绿放行，再正式唤醒「A 组主检 · Qwen4-Max」！
    patchDemoNode('hard_gate', {
      status: 'passed',
      badge: `✓ 放行 · ${curAttendees}人 · ${maxChars}字`,
      summary: `已通过硬过滤与质量门控（非敏感会议，时长 ${curDuration} 分，真人 ${curAttendees} 人，有效文本 ${maxChars} 字），放行进入 A 组主检深度推理。`,
      logs: [
        '敏感词/手动豁免校验：未命中敏感词，放行',
        `参会规模与时长校验：${curAttendees} 人 / ${curDuration} 分钟，达标`,
        `质量门控校验：有效文本 ${maxChars} 字（≥150 字），达标`,
      ],
    });

    setSbPreparing(false);

    // 阶段 3：门控已绿，现在才正式点亮「A 组主检 · Qwen4-Max」开始推理！
    const primaryStart = Date.now();
    patchDemoNode(
      'ai_primary',
      {
        status: 'running',
        startedAt: primaryStart,
        badge: '🧠 Qwen4-Max 深度推理中...',
        summary: `A 组主检 Qwen4-Max 正在对「${curTitle}」执行双源切片、六维思考与原文引证锚定...`,
        logs: [
          `当前分析会议：${curTitle}`,
          `输入语料：智能纪要 ${summaryLen} 字${verbatimLen > 0 ? ` + 逐字稿 ${verbatimLen} 字` : ''}`,
          '调用生产 K8s 主检集群 meeting-elf-ai (qwen4-max)...',
        ],
      },
      { focusNode: 'ai_primary' }
    );

    setSbRunningA(true);
    let resA: Record<string, unknown> | null = null;
    try {
      resA = await api.sandboxEvaluate({ ...basePayload, abGroup: 'a' });
      setSbLiveA(resA);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSbErrA(msg);
      patchDemoNode(
        'ai_primary',
        { status: 'error', badge: '主检调用失败', summary: msg, logs: [msg] },
        { active: false, focusNode: 'ai_primary' }
      );
      onToast(`A 组主检调用失败：${msg}`);
      return;
    } finally {
      setSbRunningA(false);
    }

    // 兜底：若线上动态调整了更严的门控字数（如 300 字）导致后端返回拦截，则切回门控红灯并重置主检
    const statusA = String(resA?.status || '');
    if (statusA === 'EXCLUDED' || statusA === 'INSUFFICIENT') {
      const blockReason = String(
        resA?.exclude_reason || resA?.insufficient_reason || (statusA === 'EXCLUDED' ? '命中硬过滤排除规则' : '纪要有效字数不足门控阈值')
      );
      setDemoTrace((prev) => {
        const base = prev || { active: false, meetingTitle: curTitle, nodes: {} };
        return {
          ...base,
          active: false,
          focusNode: 'hard_gate',
          nodes: {
            ...base.nodes,
            hard_gate: {
              status: 'blocked',
              badge: `0 Token 拦截 · ${statusA === 'EXCLUDED' ? '硬过滤排除' : '信息不足'}`,
              summary: blockReason,
              logs: [blockReason, '已拦截在 LLM 推理之前，消耗 0 Token。'],
            },
            ai_primary: { status: 'idle' },
          },
        };
      });
      onToast(`质检门控已 0 Token 拦截：${blockReason}`);
      return;
    }

    // 主检放行成功！提取主检得分与耗时
    const detA = (resA?.deterministic_result || {}) as Record<string, unknown>;
    const telA = (resA?.telemetry || {}) as Record<string, unknown>;
    const primaryTotal = typeof detA.total_score === 'number' ? detA.total_score : 0;
    const primaryGrade = String(detA.grade || '已评分');
    const primaryLatencyMs = typeof telA.latency_ms === 'number' ? telA.latency_ms : Date.now() - primaryStart;

    patchDemoNode(
      'ai_primary',
      {
        status: 'passed',
        elapsedMs: primaryLatencyMs,
        badge: `${primaryTotal}/30 · ${primaryGrade} · ${(primaryLatencyMs / 1000).toFixed(1)}s`,
        summary: String(resA?.summary_line || `A 组主检 Qwen4-Max 评分 ${primaryTotal}/30（${primaryGrade}）`),
        evalData: resA,
      },
      { focusNode: 'ai_primary' }
    );

    if (sbEngineMode === 'primary') {
      patchDemoNode(
        'feishu_push',
        {
          status: 'passed',
          badge: '演练完成 · 模拟推送',
          summary: '单主检可视化演练已完成（沙盒演练模式不向真实参会人推送飞书卡片）。',
          logs: [`主检结论：${primaryTotal}/30（${primaryGrade}）`, '正式生产环境下，此处将向全体真人参会人推送飞书互动质检卡片。'],
        },
        { active: false }
      );
      onToast(`A 组主检 Qwen4-Max 演练完成：${primaryTotal}/30（${primaryGrade}）`);
      return;
    }

    // 阶段 4：立即并行拉起 3 席 DeepSeek-v4.1-flash 民主裁判！
    const judgeStart = Date.now();
    const judgeSpecs: {
      nodeId: PipelineNodeId;
      abGroup: 'b' | 'd' | 'c';
      title: string;
      focusDesc: string;
      setRunning: (v: boolean) => void;
      setData: (v: Record<string, unknown> | null) => void;
      setErr: (v: string) => void;
    }[] = [
      {
        nodeId: 'judge_hermes',
        abGroup: 'b',
        title: '民主裁判 1 · 执行严审席',
        focusDesc: '独立审计决议拍板是否明确、行动项是否落实到人到天',
        setRunning: setSbRunningJ1,
        setData: setSbLiveJ1,
        setErr: setSbErrJ1,
      },
      {
        nodeId: 'judge_kimi',
        abGroup: 'd',
        title: '民主裁判 2 · 效率事实席',
        focusDesc: '独立审计议程聚焦度、时间效率与发言数据事实依据',
        setRunning: setSbRunningJ2,
        setData: setSbLiveJ2,
        setErr: setSbErrJ2,
      },
      {
        nodeId: 'judge_qwen',
        abGroup: 'c',
        title: '民主裁判 3 · 客观平衡席',
        focusDesc: '独立审计参会角色分工合理性与整体评分公平校准',
        setRunning: setSbRunningJ3,
        setData: setSbLiveJ3,
        setErr: setSbErrJ3,
      },
    ];

    setDemoTrace((prev) => {
      const base = prev || { active: true, meetingTitle: curTitle, nodes: {} };
      const nextNodes = { ...base.nodes };
      for (const spec of judgeSpecs) {
        nextNodes[spec.nodeId] = {
          status: 'running',
          startedAt: judgeStart,
          badge: '🧠 独立审评中...',
          summary: `${spec.title}（DeepSeek-v4.1-flash）正在独立审评「${curTitle}」：${spec.focusDesc}`,
          logs: [`对照基准：A 组主检 Qwen4-Max 已给出 ${primaryTotal}/30（${primaryGrade}）`, `当前席位重点：${spec.focusDesc}`],
        };
      }
      nextNodes.tribunal = {
        status: 'running',
        startedAt: judgeStart,
        badge: '等待 3 席裁判并行投票...',
        summary: '正在实时回收 3 席 DeepSeek-v4.1-flash 民主裁判独立选票（2/3 多数制，阈值 ±3 分）...',
      };
      return { ...base, active: true, nodes: nextNodes };
    });

    const voteResults: {
      nodeId: PipelineNodeId;
      title: string;
      total: number | null;
      grade: string;
      diff: number | null;
      vote: 'APPROVE' | 'CHALLENGE' | 'ABSTAIN';
      reason: string;
      latencyMs: number;
    }[] = [];

    await Promise.all(
      judgeSpecs.map(async (spec) => {
        spec.setRunning(true);
        const t0 = Date.now();
        try {
          const res = await api.sandboxEvaluate({ ...basePayload, abGroup: spec.abGroup });
          spec.setData(res);
          const det = (res?.deterministic_result || {}) as Record<string, unknown>;
          const tel = (res?.telemetry || {}) as Record<string, unknown>;
          const jTotal = typeof det.total_score === 'number' ? det.total_score : null;
          const jGrade = String(det.grade || '');
          const ms = typeof tel.latency_ms === 'number' ? tel.latency_ms : Date.now() - t0;
          const diff = jTotal !== null ? Math.abs(jTotal - primaryTotal) : null;
          const vote: 'APPROVE' | 'CHALLENGE' | 'ABSTAIN' =
            diff === null ? 'ABSTAIN' : diff <= 3 ? 'APPROVE' : 'CHALLENGE';
          const reason =
            jTotal !== null
              ? `独立评 ${jTotal} 分（${jGrade}），与主检 ${primaryTotal} 分相差 ${diff} 分，判定${vote === 'APPROVE' ? '主检合理' : '存在偏差建议复核'}`
              : '未返回有效总分，本席弃权';
          voteResults.push({
            nodeId: spec.nodeId,
            title: spec.title,
            total: jTotal,
            grade: jGrade,
            diff,
            vote,
            reason,
            latencyMs: ms,
          });
          patchDemoNode(spec.nodeId, {
            status: 'passed',
            elapsedMs: ms,
            badge:
              jTotal !== null
                ? `${jTotal}/30 · ${vote === 'APPROVE' ? '✅赞成' : '⚠️质疑'} · ${(ms / 1000).toFixed(1)}s`
                : `弃权 · ${(ms / 1000).toFixed(1)}s`,
            summary: reason,
            evalData: res,
            voteInfo: {
              primaryTotal,
              judgeTotal: jTotal,
              diff,
              vote,
              reason,
            },
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          spec.setErr(msg);
          voteResults.push({
            nodeId: spec.nodeId,
            title: spec.title,
            total: null,
            grade: '',
            diff: null,
            vote: 'ABSTAIN',
            reason: `调用异常弃权：${msg}`,
            latencyMs: Date.now() - t0,
          });
          patchDemoNode(spec.nodeId, {
            status: 'error',
            badge: '异常弃权',
            summary: msg,
            logs: [msg],
          });
        } finally {
          spec.setRunning(false);
        }
      })
    );

    // 阶段 5：汇总三裁判民主投票仲裁结论 + 点亮飞书卡片推送节点
    const approveCount = voteResults.filter((v) => v.vote === 'APPROVE').length;
    const challengeCount = voteResults.filter((v) => v.vote === 'CHALLENGE').length;
    const validTotals = [primaryTotal, ...voteResults.map((v) => v.total).filter((x): x is number => x !== null)].sort(
      (a, b) => a - b
    );
    const mid = Math.floor(validTotals.length / 2);
    const medianTotal =
      validTotals.length % 2 === 1
        ? validTotals[mid]
        : Math.round(((validTotals[mid - 1] + validTotals[mid]) / 2) * 10) / 10;
    const consensusPassed = approveCount >= 2;
    const verdictLabel = consensusPassed
      ? `投票通过（${approveCount}/3 赞成合理）`
      : `偏差争议（${approveCount}/3 赞成 · ${challengeCount}/3 质疑）`;

    patchDemoNode('tribunal', {
      status: 'passed',
      badge: `🗳️ ${approveCount}/3 赞成 · 中位数 ${medianTotal}/30`,
      summary: `${verdictLabel}。A 组主检 Qwen4-Max 给分 ${primaryTotal}/30（${primaryGrade}），4 引擎中位数参考 ${medianTotal}/30。点击下方任意裁判卡片即可切换透视该裁判的完整思考过程。`,
      logs: voteResults.map((v) => `${v.title}：${v.reason}（${(v.latencyMs / 1000).toFixed(1)}s）`),
    });

    patchDemoNode(
      'feishu_push',
      {
        status: 'passed',
        badge: '演练完成 · 模拟推送',
        summary: `全链路实时演练完成！正式生产中将向 ${curAttendees} 位真人参会人推送飞书质检卡片（含 AppLink 详情与飞书纪要原文双按钮）。`,
        logs: [
          `演练会议：${curTitle}`,
          `主检最终推送分：${primaryTotal}/30（${primaryGrade}）`,
          `三裁判投票仲裁：${verdictLabel}`,
          '当前为管理后台可视化演练，不会向真实员工发送打扰消息。',
        ],
      },
      { active: false }
    );

    onToast(`「${curTitle}」全流程演练完成！主检 ${primaryTotal}/30 · ${verdictLabel}`);
  };

  const renderLiveCard = (
    label: string,
    badgeClass: string,
    data: Record<string, unknown> | null,
    errMsg: string
  ) => {
    if (errMsg) {
      return (
        <div className="alert alert-danger" style={{ marginBottom: 10 }}>
          <AlertTriangle size={15} />
          <div>
            <strong>{label} 调用失败：</strong>
            {errMsg}
          </div>
        </div>
      );
    }
    if (!data) return null;
    const status = String(data.status || '');
    const det = (data.deterministic_result || {}) as Record<string, unknown>;
    const tel = (data.telemetry || {}) as Record<string, unknown>;
    const scores = Array.isArray(data.scores) ? (data.scores as Record<string, unknown>[]) : [];
    const total = typeof det.total_score === 'number' ? det.total_score : null;
    const grade = typeof det.grade === 'string' ? det.grade : '';
    const mType = typeof data.meeting_type === 'string' ? data.meeting_type : '';
    const mTypeReason = typeof data.meeting_type_reason === 'string' ? data.meeting_type_reason : '';
    const topicAlign = typeof data.topic_alignment_note === 'string' ? data.topic_alignment_note : '';
    const ruleTriggers = Array.isArray(det.rule_triggers)
      ? (det.rule_triggers as unknown[]).map((x) => String(x)).filter(Boolean)
      : [];
    const qRate = typeof tel.quote_verified_rate === 'number' ? tel.quote_verified_rate : null;
    const ms = typeof tel.latency_ms === 'number' ? tel.latency_ms : null;
    const model = String(tel.model_name || '');
    const summaryLine = String(data.summary_line || data.exclude_reason || data.insufficient_reason || '');

    return (
      <div
        className="ai-card-reveal"
        style={{
          border: '1px solid var(--border)',
          borderRadius: 8,
          padding: 12,
          marginBottom: 12,
          background: '#fff',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
          <span className={`tag ${badgeClass}`}>{label}</span>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            {model && `模型：${model}`}
            {ms !== null && ` · ${(ms / 1000).toFixed(1)}s`}
            {qRate !== null && ` · 引用校验 ${(qRate * 100).toFixed(0)}%`}
          </span>
        </div>
        <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
          状态：{status}
          {total !== null && ` · ${grade}（${total} / 30 分）`}
          {mType && ` · 识别场景：${mType}`}
        </div>
        {mTypeReason && (
          <div style={{ fontSize: 12, color: 'var(--primary)', marginBottom: 4 }}>
            场景判定依据：{mTypeReason}
          </div>
        )}
        {topicAlign && (
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 4 }}>
            主题贴合度：{topicAlign}
          </div>
        )}
        {summaryLine && (
          <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>{summaryLine}</div>
        )}
        {ruleTriggers.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            {ruleTriggers.map((rt, i) => (
              <span key={i} className="tag tag-orange" style={{ fontSize: 11 }}>
                {rt}
              </span>
            ))}
          </div>
        )}
        {scores.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {scores.map((s, idx) => (
              <div
                key={idx}
                style={{
                  fontSize: 12,
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: '#f7f8fa',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                  <span>{String(s.label || s.key || '')}</span>
                  <span>
                    {s.is_doubtful || s.score === null ? '存疑' : `${String(s.score)}/5`}
                    {s.quote ? (s.quote_verified ? ' ✓' : ' ⚠') : ''}
                  </span>
                </div>
                <div style={{ color: 'var(--text-2)', marginTop: 2 }}>{String(s.reason || '')}</div>
                {Boolean(s.quote) && (
                  <div
                    style={{
                      color: 'var(--text-3)',
                      marginTop: 4,
                      fontSize: 11,
                      borderLeft: '2px solid var(--border)',
                      paddingLeft: 6,
                    }}
                  >
                    {Boolean(s.quote_source) && (
                      <span
                        className={`tag ${s.quote_source === 'verbatim' ? 'tag-green' : 'tag-gray'}`}
                        style={{ fontSize: 10, padding: '0 4px', marginRight: 5 }}
                      >
                        {s.quote_source === 'verbatim'
                          ? `原话${s.quote_speaker ? `·${String(s.quote_speaker)}` : ''}${
                              s.quote_time ? ` ${String(s.quote_time)}` : ''
                            }`
                          : '摘要'}
                      </span>
                    )}
                    “{String(s.quote)}”
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">AI 质检管理与治理中心</div>
          <div className="page-sub">
            确定性硬过滤 + 纪要质量门控 + 结构化 LLM + 程序化原文校验 + 类型差异化权重算分
          </div>
        </div>
        <div
          className="card"
          style={{
            padding: '6px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 13,
          }}
        >
          <span>
            灰度模式：<strong>{shadowMode ? '影子跑批（不推员工卡片）' : '全量推送生效中'}</strong>
          </span>
          <input
            type="checkbox"
            disabled={!canEditRules}
            checked={shadowMode}
            onChange={(e) => onToggleShadowMode(e.target.checked)}
          />
        </div>
      </div>

      <div className="tabs">
        <button
          className={`tab-btn ${subTab === 'sandbox' ? 'active' : ''}`}
          onClick={() => setSubTab('sandbox')}
        >
          <Layers size={15} /> 质检流水线编排与实时演练
          <span className="tag tag-purple" style={{ marginLeft: 6, fontSize: 11 }}>
            主检+三裁判 Agent
          </span>
        </button>
        <button
          className={`tab-btn ${subTab === 'agents' ? 'active' : ''}`}
          onClick={() => setSubTab('agents')}
        >
          <Bot size={15} /> 模型供应商与 Agent 训练
          <span className="tag tag-green" style={{ marginLeft: 6, fontSize: 11 }}>
            OpenAI 协议
          </span>
        </button>
        <button
          className={`tab-btn ${subTab === 'memory' ? 'active' : ''}`}
          onClick={() => setSubTab('memory')}
        >
          <Sparkles size={15} /> Agent 记忆中心
          <span className="tag tag-blue" style={{ marginLeft: 6, fontSize: 11 }}>
            语义召回 + 归档
          </span>
        </button>
        <button
          className={`tab-btn ${subTab === 'overview' ? 'active' : ''}`}
          onClick={() => setSubTab('overview')}
        >
          <Cpu size={15} /> 运行监控与成本熔断
        </button>
        <button
          className={`tab-btn ${subTab === 'rules' ? 'active' : ''}`}
          onClick={() => setSubTab('rules')}
        >
          <Sliders size={15} /> 规则中心与类型权重矩阵
        </button>
        <button
          className={`tab-btn ${subTab === 'appeals' ? 'active' : ''}`}
          onClick={() => setSubTab('appeals')}
        >
          <Gavel size={15} /> 人工复核与申诉队列
          {pendingAppeals.length > 0 && (
            <span className="nav-badge">{pendingAppeals.length}</span>
          )}
        </button>
      </div>

      {/* Tab 1.6：Agent 记忆中心（Magpie 范式 + OpenSearch 全文语义归档 + AI 三态门控） */}
      {subTab === 'memory' && (
        <AgentMemoryCenter
          canEdit={canEditRules}
          providers={aiProviders}
          onToast={onToast}
        />
      )}

      {/* Tab 1.5：模型供应商（OpenAI 格式）+ 4 Agent 自由换模 + 企业标杆/错题本训练中心 */}
      {subTab === 'agents' && (
        <AIAgentsCenter
          canEdit={canEditRules}
          providers={aiProviders}
          agentBindings={agentBindings}
          trainingSamples={trainingSamples}
          onReloadAll={loadAIAgentsData}
          onSaveAgentBindings={handleSaveAgentBindings}
          onToast={onToast}
        />
      )}

      {/* Tab 1（合并版）：可视化流水线编排器 + 单场真实会议全流程可视化演练 + 主检/三裁判思考过程透视 */}
      {subTab === 'sandbox' && (
        <QCPipelineEditor
          onToast={onToast}
          demoTrace={demoTrace}
          providers={aiProviders}
          agentBindings={agentBindings}
          onSaveAgentBindings={handleSaveAgentBindings}
          topDemoBar={
            <div
              className="card card-pad"
              style={{
                background: 'linear-gradient(90deg, #eff6ff 0%, #f5f3ff 52%, #ffffff 100%)',
                borderColor: '#c7d2fe',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              {/* 第一行：固定单行标题 + 当前目标 + 右侧演练启动（永不折行跳动） */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'nowrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <Brain size={16} color="#4f46e5" style={{ flexShrink: 0 }} />
                  <span style={{ fontWeight: 700, fontSize: 13.5, color: '#1e1b4b', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    单场会议可视化质检演练台
                  </span>
                  <span
                    className="tag tag-blue"
                    style={{
                      fontSize: 11,
                      maxWidth: 360,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={
                      fetchMeetingNo.replace(/\s+/g, '')
                        ? `真实飞书会议 ${fetchMeetingNo.replace(/\s+/g, '')}`
                        : `${sbTitle}（${sbAttendees}人 · ${sbDuration}分）`
                    }
                  >
                    {fetchMeetingNo.replace(/\s+/g, '')
                      ? `真实飞书会议 ${fetchMeetingNo.replace(/\s+/g, '')}${
                          fetchMeetingNo.replace(/\s+/g, '') === previewMeetingNo ? ` · ${sbTitle}` : '（启动时实时拉取）'
                        }`
                      : `${sbTitle}（${sbAttendees}人 · ${sbDuration}分）`}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <select
                    className="select"
                    style={{ height: 32, fontSize: 12, width: 280 }}
                    value={sbEngineMode}
                    onChange={(e) => setSbEngineMode(e.target.value as 'full' | 'primary' | 'local')}
                  >
                    <option value="full">全流程：主检 Agent + 裁判 Agent 1–3 民主投票</option>
                    <option value="primary">快速实测：仅主检 Agent（{agentBindings?.agents?.primary?.model || '默认模型'}）</option>
                    <option value="local">本地规则秒演（0 API 延迟）</option>
                  </select>

                  <button
                    className={`btn btn-primary ${sbRunning ? 'ai-run-btn-active' : ''}`}
                    style={{ height: 32, fontWeight: 700, whiteSpace: 'nowrap' }}
                    disabled={sbRunning}
                    onClick={() => void runSandbox()}
                  >
                    {sbRunning ? (
                      <Sparkles size={14} className="ai-sparkle-icon" />
                    ) : (
                      <Play size={14} />
                    )}
                    {sbRunning
                      ? `演练中 ${(sbElapsedMs / 1000).toFixed(1)}s...`
                      : '启动可视化质检演练'}
                  </button>
                </div>
              </div>

              {/* 第二行：真实会议 / 虚拟演练 双模式切换，给足选择余量 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div
                  style={{
                    display: 'inline-flex',
                    background: '#e2e8f0',
                    borderRadius: 7,
                    padding: 2,
                    flexShrink: 0,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setDemoSourceMode('real');
                      if (!selectedRealRecordId && !fetchMeetingNo.trim() && realDemoCandidates.length > 0) {
                        loadRealRecord(realDemoCandidates[0]);
                      }
                    }}
                    style={{
                      border: 'none',
                      borderRadius: 5,
                      padding: '4px 10px',
                      fontSize: 12,
                      fontWeight: demoSourceMode === 'real' ? 700 : 500,
                      background: demoSourceMode === 'real' ? '#fff' : 'transparent',
                      color: demoSourceMode === 'real' ? 'var(--primary)' : 'var(--text-2)',
                      boxShadow: demoSourceMode === 'real' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                      cursor: 'pointer',
                    }}
                  >
                    真实会议演示
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDemoSourceMode('virtual');
                      if (activeVirtualIdx === null) {
                        loadVirtualMeeting(0);
                      }
                    }}
                    style={{
                      border: 'none',
                      borderRadius: 5,
                      padding: '4px 10px',
                      fontSize: 12,
                      fontWeight: demoSourceMode === 'virtual' ? 700 : 500,
                      background: demoSourceMode === 'virtual' ? '#fff' : 'transparent',
                      color: demoSourceMode === 'virtual' ? 'var(--primary)' : 'var(--text-2)',
                      boxShadow: demoSourceMode === 'virtual' ? '0 1px 2px rgba(15,23,42,0.08)' : 'none',
                      cursor: 'pointer',
                    }}
                  >
                    虚拟演练（3 场）
                  </button>
                </div>

                {demoSourceMode === 'real' ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 320, flexWrap: 'wrap' }}>
                    <select
                      className="select"
                      style={{ height: 30, fontSize: 12, flex: '1 1 280px', maxWidth: 440 }}
                      value={selectedRealRecordId}
                      onChange={(e) => {
                        const rec = realDemoCandidates.find((r) => r.id === e.target.value);
                        if (rec) loadRealRecord(rec);
                      }}
                    >
                      <option value="">
                        {realDemoCandidates.length > 0
                          ? `-- 选择已有真实会议（共 ${realDemoCandidates.length} 场）--`
                          : '-- 暂无历史会议，请在右侧输入 9 位飞书会议号 --'}
                      </option>
                      {realDemoCandidates.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.title}（{r.date} · {r.attendedOrRsvpCount || r.invitedCount}人 · {r.actualMinutes}分
                          {r.aiTotal !== null ? ` · 原评${r.aiTotal}分` : ''}）
                        </option>
                      ))}
                    </select>
                    <span style={{ fontSize: 11.5, color: 'var(--text-3)', flexShrink: 0 }}>或实时拉取：</span>
                    <input
                      className="input"
                      style={{ width: 240, height: 30, fontSize: 12 }}
                      placeholder="输入 9 位飞书会议号（如 549759469）"
                      value={fetchMeetingNo}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFetchMeetingNo(val);
                        if (val.trim()) {
                          setSelectedRealRecordId('');
                          setActiveVirtualIdx(null);
                        }
                      }}
                    />
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: 1 }}>
                    {VIRTUAL_DEMO_MEETINGS.map((vm, idx) => {
                      const isActive = activeVirtualIdx === idx;
                      return (
                        <button
                          key={vm.id}
                          type="button"
                          className="btn btn-sm"
                          style={{
                            height: 28,
                            fontSize: 12,
                            background: isActive ? '#eff6ff' : '#fff',
                            borderColor: isActive ? 'var(--primary)' : 'var(--border)',
                            color: isActive ? 'var(--primary)' : 'var(--text-2)',
                            fontWeight: isActive ? 600 : 400,
                          }}
                          onClick={() => loadVirtualMeeting(idx)}
                        >
                          {vm.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {previewItems.length > 0 && (
                <div
                  style={{
                    paddingTop: 8,
                    borderTop: '1px dashed #c7d2fe',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-2)' }}>
                      会议号 {previewMeetingNo} 检索到的场次（点击切换演练目标）：
                    </span>
                    {selectedPreviewIdx !== null && (
                      <button
                        className="btn btn-sm"
                        style={{ height: 24, fontSize: 11 }}
                        disabled={savingCurrentSession}
                        onClick={handleSaveCurrentPreviewSession}
                      >
                        <Save size={12} />{' '}
                        {savingCurrentSession ? '写入中...' : `将当前场次 ${selectedPreviewIdx} 正式入库`}
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {previewItems.map((it) => {
                      const isSelected = selectedPreviewIdx === it.index;
                      const readable = it.state === 'read';
                      return (
                        <div
                          key={it.vcMeetingId || it.index}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '4px 9px',
                            borderRadius: 7,
                            border: isSelected ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                            background: isSelected ? '#eef4ff' : readable ? '#fff' : '#f7f8fa',
                            opacity: readable ? 1 : 0.65,
                            fontSize: 11.5,
                          }}
                        >
                          <button
                            type="button"
                            disabled={!readable}
                            onClick={() => applyPreviewSession(it, previewMeetingNo)}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              padding: 0,
                              cursor: readable ? 'pointer' : 'not-allowed',
                              textAlign: 'left',
                              color: 'inherit',
                              fontWeight: isSelected ? 600 : 500,
                            }}
                          >
                            场次 {it.index} · {it.title}
                            {it.dateLabel ? ` · ${it.dateLabel}` : ''}
                            {readable
                              ? ` · ${it.sourceMode === 'dual_source' ? '双源' : '纪要'} ${it.charCount}字 · ${it.humanAttendees}人`
                              : `（${it.state}）`}
                          </button>
                          {it.minutesUrl && (
                            <a
                              href={it.minutesUrl}
                              target="_blank"
                              rel="noreferrer"
                              title="打开飞书智能纪要原文档"
                              style={{ color: 'var(--primary)', display: 'inline-flex', alignItems: 'center' }}
                            >
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {fetchResultMsg && (
                <div className="alert alert-info" style={{ margin: 0, padding: '6px 10px', fontSize: 12 }}>
                  <span>{fetchResultMsg}</span>
                </div>
              )}
            </div>
          }
          extraMiddleContent={
          <div className="card card-pad">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: 14 }}>
                  四 Agent 实测明细对照（主检 Agent vs 裁判 Agent 1 / 2 / 3）
                </span>
                <span className="tag tag-blue" style={{ fontSize: 11 }}>
                  {sbSourceLabel}
                </span>
              </div>
              {sbRunning && (
                <span className="ai-badge-live">
                  <Sparkles size={11} className="ai-sparkle-icon" />
                  LIVE · {(sbElapsedMs / 1000).toFixed(1)}s
                </span>
              )}
            </div>

            {sbRunning && (() => {
              const sec = sbElapsedMs / 1000;
              const activeStep = sbPreparing ? 0 : sbRunningA ? 1 : (sbRunningJ1 || sbRunningJ2 || sbRunningJ3) ? 2 : 3;
              const stageLabels = [
                '飞书拉取与硬过滤门控研判',
                'A 组主检 Qwen4-Max 深度推理',
                '3 席 DeepSeek 民主裁判并行审评',
                '多数制投票仲裁与思考链归档',
              ];
              const activeNames = [
                sbPreparing ? '飞书拉取 / 硬过滤质量门控' : '',
                sbRunningA ? 'A 组主检（Qwen4-Max）' : '',
                sbRunningJ1 ? '裁判 1 · 执行严审席' : '',
                sbRunningJ2 ? '裁判 2 · 效率事实席' : '',
                sbRunningJ3 ? '裁判 3 · 客观平衡席' : '',
              ].filter(Boolean);
              const totalRequested = sbEngineMode === 'full' ? 4 : 1;
              const finishedCount =
                (sbLiveA || sbErrA ? 1 : 0) +
                (sbLiveJ1 || sbErrJ1 ? 1 : 0) +
                (sbLiveJ2 || sbErrJ2 ? 1 : 0) +
                (sbLiveJ3 || sbErrJ3 ? 1 : 0);
              const smoothPct = Math.min(
                99,
                Math.max(
                  1,
                  Math.round(
                    (finishedCount / totalRequested) * 80 +
                      (1 - Math.exp(-sec / 22)) * (99 - (finishedCount / totalRequested) * 80)
                  )
                )
              );
              return (
                <div className="ai-stage-shell">
                  <div className="ai-stage-inner">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 18, padding: '6px 4px' }}>
                      <div className="ai-sloth-loader" aria-label={`AI 质检进度 ${smoothPct}%`}>
                        <div className="ai-sloth-intern">{smoothPct}%</div>
                        <div className="ai-sloth-external">
                          <div className="ai-sloth-central" />
                        </div>
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontWeight: 700, fontSize: 14, color: '#1e1b4b' }}>
                            主检 + 三裁判可视化流水线全速运行中
                          </span>
                          <span style={{ fontSize: 12, fontWeight: 600, color: '#4f46e5', fontVariantNumeric: 'tabular-nums' }}>
                            {(sbElapsedMs / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                          正在推理：{activeNames.join(' · ')}（可随时点击上方画布任一 Pod 实时查看思考过程）
                        </div>
                      </div>
                    </div>
                    <div className="ai-step-grid">
                      {stageLabels.map((txt, i) => {
                        const isDone = i < activeStep;
                        const isActive = i === activeStep;
                        return (
                          <div
                            key={txt}
                            className={`ai-step-item ${isDone ? 'done' : isActive ? 'active' : ''}`}
                          >
                            {isDone ? (
                              <CheckCircle2 size={13} color="#16a34a" style={{ flexShrink: 0 }} />
                            ) : isActive ? (
                              <span className="ai-pulse-dot" />
                            ) : (
                              <span
                                style={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: '50%',
                                  background: '#d1d5db',
                                  flexShrink: 0,
                                }}
                              />
                            )}
                            <span>{txt}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}

            {sbRunning || sbLiveA || sbLiveJ1 || sbLiveJ2 || sbLiveJ3 || sbErrA || sbErrJ1 || sbErrJ2 || sbErrJ3 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(460px, 1fr))', gap: 12, alignItems: 'start' }}>
                {sbRunningA ? (
                  <div className="ai-engine-loading-card group-a">
                    <div className="ai-engine-loading-inner">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                        <span className="tag tag-blue">A 组主检 · Qwen4-Max</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#2563eb', fontWeight: 600 }}>
                          <span className="ai-wave">
                            <span />
                            <span />
                            <span />
                            <span />
                          </span>
                          主检深度推理中 · {(sbElapsedMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                      <div className="ai-skeleton-bar" style={{ width: '58%', height: 14, marginBottom: 10 }} />
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        {['目标与议程', '讨论质量', '决议结论', '行动项责任', '效率纪律', '参会角色'].map((dimName, i) => (
                          <div key={dimName} style={{ padding: '7px 8px', borderRadius: 6, background: '#fafbff', border: '1px solid #eef0f6' }}>
                            <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 5 }}>{dimName}</div>
                            <div className="ai-skeleton-bar" style={{ width: `${72 + (i % 3) * 10}%` }} />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  renderLiveCard(`主检 Agent · ${agentBindings?.agents?.primary?.model || '主检模型'}`, 'tag-blue', sbLiveA, sbErrA)
                )}

                {sbRunningJ1 ? (
                  <div className="ai-engine-loading-card group-b">
                    <div className="ai-engine-loading-inner">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="tag tag-orange">裁判 Agent 1 · 执行严审席（{agentBindings?.agents?.judge1?.model || '裁判模型'}）</span>
                        <span style={{ fontSize: 12, color: '#d97706', fontWeight: 600 }}>独立审计决议与行动项中...</span>
                      </div>
                      <div className="ai-skeleton-bar" style={{ width: '64%', height: 12 }} />
                    </div>
                  </div>
                ) : (
                  renderLiveCard(`裁判 Agent 1 · 执行严审席（${agentBindings?.agents?.judge1?.model || '裁判模型'}）`, 'tag-orange', sbLiveJ1, sbErrJ1)
                )}

                {sbRunningJ2 ? (
                  <div className="ai-engine-loading-card group-b">
                    <div className="ai-engine-loading-inner">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="tag tag-orange">裁判 Agent 2 · 效率事实席（{agentBindings?.agents?.judge2?.model || '裁判模型'}）</span>
                        <span style={{ fontSize: 12, color: '#d97706', fontWeight: 600 }}>独立审计效率与数据事实中...</span>
                      </div>
                      <div className="ai-skeleton-bar" style={{ width: '60%', height: 12 }} />
                    </div>
                  </div>
                ) : (
                  renderLiveCard(`裁判 Agent 2 · 效率事实席（${agentBindings?.agents?.judge2?.model || '裁判模型'}）`, 'tag-orange', sbLiveJ2, sbErrJ2)
                )}

                {sbRunningJ3 ? (
                  <div className="ai-engine-loading-card group-c">
                    <div className="ai-engine-loading-inner">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                        <span className="tag tag-purple">裁判 Agent 3 · 客观平衡席（{agentBindings?.agents?.judge3?.model || '裁判模型'}）</span>
                        <span style={{ fontSize: 12, color: '#7c3aed', fontWeight: 600 }}>独立审计角色分工与公平校准中...</span>
                      </div>
                      <div className="ai-skeleton-bar" style={{ width: '62%', height: 12 }} />
                    </div>
                  </div>
                ) : (
                  renderLiveCard(`裁判 Agent 3 · 客观平衡席（${agentBindings?.agents?.judge3?.model || '裁判模型'}）`, 'tag-purple', sbLiveJ3, sbErrJ3)
                )}
              </div>
            ) : !sbOutput ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-3)' }}>
                点击画布上方「启动可视化质检演练」即可驱动 A 组主检 Qwen4-Max 与 3 席 DeepSeek 民主裁判实时思考，并在上方点击任意 Pod 透视其完整推理过程
              </div>
            ) : (
              <div>
                {/* 最终结论横幅 */}
                <div
                  className={`alert ${
                    sbOutput.finalStatus === '不质检'
                      ? 'alert-info'
                      : sbOutput.finalStatus === '信息不足'
                      ? 'alert-warn'
                      : sbOutput.grade === '待改进'
                      ? 'alert-danger'
                      : 'alert-success'
                  }`}
                >
                  <CheckCircle2 size={16} />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 15 }}>
                      最终状态：{sbOutput.finalStatus}
                      {sbOutput.grade && ` · ${sbOutput.grade}（${sbOutput.totalScore} / 30 分）`}
                      {sbOutput.meetingType && ` · 识别类型：${sbOutput.meetingType}`}
                    </div>
                    {sbOutput.ruleTriggers.map((t, i) => (
                      <div key={i} style={{ fontSize: 12, marginTop: 3 }}>
                        • {t}
                      </div>
                    ))}
                    {sbOutput.conversionNote && (
                      <div style={{ fontSize: 12, marginTop: 3 }}>• {sbOutput.conversionNote}</div>
                    )}
                  </div>
                </div>

                {/* 5步执行链路 */}
                <div style={{ marginBottom: 14 }}>
                  {sbOutput.steps.map((s) => (
                    <div
                      key={s.step}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        marginBottom: 8,
                        background:
                          s.status === 'blocked'
                            ? '#f7f8fa'
                            : s.status === 'warn'
                            ? 'var(--warning-light)'
                            : '#fff',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontWeight: 600,
                          fontSize: 13,
                        }}
                      >
                        <span>{s.step}</span>
                        <span className="tag tag-gray">{s.ms} ms</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                        {s.detail}
                      </div>
                    </div>
                  ))}
                </div>

                {/* 维度明细 */}
                {sbOutput.scores && (
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
                      六维评分与原文匹配校验详情：
                    </div>
                    {sbOutput.scores.map((d) => (
                      <div
                        key={d.key}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '7px 10px',
                          borderBottom: '1px solid var(--border-light)',
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <strong>{d.label}</strong>（权重 {d.weight}）
                          <div style={{ color: 'var(--text-3)' }}>{d.reason}</div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: 10 }}>
                          <span
                            className={`tag ${
                              d.isDoubtful
                                ? 'tag-gray'
                                : (d.score ?? 0) >= 4
                                ? 'tag-green'
                                : (d.score ?? 0) <= 2
                                ? 'tag-red'
                                : 'tag-blue'
                            }`}
                          >
                            {d.isDoubtful ? '存疑 N/A' : `${d.score} / 5`}
                          </span>
                          {!d.isDoubtful && (
                            <div style={{ fontSize: 10, color: 'var(--success)', marginTop: 2 }}>
                              {d.quoteVerified ? `✓ 锚定 P${d.paragraphIndex}` : '未匹配'}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          }
        />
      )}

      {/* Tab 2: 运行监控与成本熔断（100% PostgreSQL 真实统计，零模拟数据） */}
      {subTab === 'overview' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              所有指标均实时聚合自生产数据库（meetings / qc_records / qc_ab_runs / qc_task_runs）
            </span>
            <button
              className="btn btn-sm"
              disabled={loadingMetrics}
              onClick={() => void loadMetrics()}
            >
              <RefreshCw size={13} className={loadingMetrics ? 'ai-sparkle-icon' : ''} />{' '}
              {loadingMetrics ? '刷新中...' : '刷新真实指标'}
            </button>
          </div>

          {metricsErr && (
            <div className="alert alert-danger" style={{ marginBottom: 12 }}>
              <AlertTriangle size={15} />
              <span>加载运行监控数据失败：{metricsErr}</span>
            </div>
          )}

          {!metrics ? (
            <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text-3)', padding: 40 }}>
              {loadingMetrics ? '正在从生产数据库聚合真实运行监控指标...' : '暂无监控数据'}
            </div>
          ) : (
            <>
              <div className="kpi-grid">
                <div className="card kpi-card">
                  <div className="kpi-label">质检覆盖率（有效+门控 / 已处理）</div>
                  <div className="kpi-value" style={{ color: 'var(--success)' }}>
                    {(metrics.coverageRate * 100).toFixed(1)}%
                  </div>
                  <div className="kpi-trend">
                    有效评级 {metrics.evaluatedCount} 场 · 门控 {metrics.insufficientCount} 场 · 排除{' '}
                    {metrics.excludedCount} 场
                  </div>
                </div>
                <div className="card kpi-card">
                  <div className="kpi-label">程序化原文校验平均通过率</div>
                  <div className="kpi-value" style={{ color: 'var(--primary)' }}>
                    {metrics.evaluatedCount > 0
                      ? `${(metrics.avgQuoteVerifiedRate * 100).toFixed(1)}%`
                      : '—'}
                  </div>
                  <div className="kpi-trend">
                    累计降级存疑维度 {metrics.totalDoubtfulDims} 项（共 {metrics.totalMeetings} 场会议）
                  </div>
                </div>
                <div className="card kpi-card">
                  <div className="kpi-label">今日质检估算费用（主检 + 三裁判）</div>
                  <div className="kpi-value" style={{ color: '#d97706' }}>
                    ¥
                    {(metrics.todayCostCny ?? 0) > 0 && (metrics.todayCostCny ?? 0) < 0.01
                      ? (metrics.todayCostCny ?? 0).toFixed(4)
                      : (metrics.todayCostCny ?? 0).toFixed(2)}
                  </div>
                  <div className="kpi-trend">
                    累计 ¥{(metrics.totalCostCny ?? 0).toFixed(2)} · 单场均摊 ¥
                    {(metrics.avgCostPerMeetingCny ?? 0).toFixed(2)}/场
                  </div>
                </div>
                <div className="card kpi-card">
                  <div className="kpi-label">今日 Token 预算水位（主检 + 三裁判）</div>
                  <div
                    className="kpi-value"
                    style={{
                      color:
                        metrics.tokenBudgetPct >= 80
                          ? 'var(--danger)'
                          : metrics.tokenBudgetPct >= 50
                          ? 'var(--warning)'
                          : 'var(--primary)',
                    }}
                  >
                    {metrics.tokenBudgetPct.toFixed(1)}%
                  </div>
                  <div className="kpi-trend">
                    今日 {metrics.todayTokens.toLocaleString()} /{' '}
                    {metrics.dailyTokenBudget.toLocaleString()} tokens（累计{' '}
                    {metrics.totalTokens.toLocaleString()}）
                  </div>
                </div>
              </div>

              <div className="qc-detail-grid" style={{ marginBottom: 14 }}>
                <div className="card card-pad">
                  <div style={{ fontWeight: 600, marginBottom: 12 }}>
                    单日 Token 预算与熔断水位（真实消耗）
                  </div>
                  <div className="bar-row">
                    <span className="bar-label">今日消耗</span>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${Math.min(100, Math.max(metrics.todayTokens > 0 ? 2 : 0, metrics.tokenBudgetPct))}%`,
                          background: metrics.tokenBudgetPct >= 80 ? 'var(--danger)' : 'var(--primary)',
                        }}
                      />
                    </div>
                    <span style={{ fontWeight: 600 }}>{metrics.tokenBudgetPct.toFixed(1)}%</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 10, lineHeight: '20px' }}>
                    • 今日输入 <strong>{(metrics.todayInputTokens ?? 0).toLocaleString()}</strong> / 输出{' '}
                    <strong>{(metrics.todayOutputTokens ?? 0).toLocaleString()}</strong> tokens，已建会议{' '}
                    <strong>{metrics.todayMeetings}</strong> 场，累计入库 <strong>{metrics.totalMeetings}</strong> 场，失败{' '}
                    <strong>{metrics.failedCount}</strong> 场。
                    <br />• 达到日预算 80%（400k tokens）触发告警，达 100% 自动降级为低峰批处理。
                  </div>
                  {metrics.costByModel && metrics.costByModel.length > 0 && (
                    <div
                      style={{
                        marginTop: 12,
                        paddingTop: 10,
                        borderTop: '1px dashed var(--border)',
                        fontSize: 11.5,
                      }}
                    >
                      <div style={{ fontWeight: 600, color: 'var(--text-1)', marginBottom: 6 }}>
                        按模型费用明细（参考单价估算 · 实际账单以阿里云百炼第二个 Key 为准）
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {metrics.costByModel.map((m) => (
                          <div
                            key={m.modelName}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 8,
                              padding: '4px 8px',
                              borderRadius: 6,
                              background: '#f8fafc',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-1)' }}>
                              {m.modelName}
                            </span>
                            <span style={{ color: 'var(--text-3)' }}>
                              {m.calls} 次 · 入 {(m.totalInputTokens / 1000).toFixed(1)}k / 出{' '}
                              {(m.totalOutputTokens / 1000).toFixed(1)}k · 参考 ¥{m.inputPricePer1M}/¥
                              {m.outputPricePer1M}每M
                            </span>
                            <span style={{ fontWeight: 600, color: '#d97706' }}>
                              今日 ¥{m.todayCostCny.toFixed(2)} / 累计 ¥{m.totalCostCny.toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="card card-pad">
                  <div
                    style={{
                      fontWeight: 600,
                      marginBottom: 12,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <AlertTriangle size={15} color="var(--warning)" />
                    近 14 日敏感手动豁免审计（真实统计）
                  </div>
                  {metrics.sensitiveAnomalies.length > 0 ? (
                    <div className="alert alert-warn" style={{ marginBottom: 10 }}>
                      <span>
                        检测到 {metrics.sensitiveAnomalies.length} 位发起人近 14 日手动豁免比例 ≥30%：
                        {metrics.sensitiveAnomalies
                          .map((u) => `${u.name}（${u.sens}/${u.total}，${(u.rate * 100).toFixed(0)}%）`)
                          .join('、')}
                        。
                      </span>
                    </div>
                  ) : (
                    <div className="alert alert-success" style={{ marginBottom: 10 }}>
                      <CheckCircle2 size={15} />
                      <span>
                        近 14 日共 {metrics.sensitive14dTotal} 场会议，手动勾选敏感豁免{' '}
                        <strong>{metrics.sensitive14dExempt}</strong> 场（占比{' '}
                        {(metrics.sensitive14dRate * 100).toFixed(1)}%），暂无异常高频豁免预警。
                      </span>
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    仅审计豁免频次与元数据，绝不触碰敏感会议正文内容。
                  </div>
                </div>
              </div>

              <div className="card card-pad">
                <div style={{ fontWeight: 600, marginBottom: 10 }}>
                  最近流水线执行记录（qc_task_runs 实时 Trace）
                </div>
                {metrics.recentTaskRuns.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '12px 0' }}>
                    暂无流水线执行记录
                  </div>
                ) : (
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>会议主题 / 会议号</th>
                        <th>阶段</th>
                        <th>状态</th>
                        <th>耗时</th>
                        <th>结果摘要</th>
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.recentTaskRuns.map((r) => (
                        <tr key={r.id}>
                          <td style={{ whiteSpace: 'nowrap', fontSize: 12 }}>{r.createdAt}</td>
                          <td>
                            <div style={{ fontWeight: 500 }}>{r.title || `会议 #${r.meetingId}`}</div>
                            {r.meetingNo && (
                              <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                                会议号：{r.meetingNo}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className="tag tag-gray">{r.stage}</span>
                          </td>
                          <td>
                            <span
                              className={`tag ${
                                r.status === 'success'
                                  ? 'tag-green'
                                  : r.status === 'failed'
                                  ? 'tag-red'
                                  : 'tag-blue'
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {r.durationMs > 0 ? `${(r.durationMs / 1000).toFixed(1)}s` : '—'}
                          </td>
                          <td style={{ fontSize: 12, color: 'var(--text-2)' }}>{r.message || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: 规则中心与类型权重矩阵（100% 写入 PostgreSQL，实时驱动生产与演练） */}
      {subTab === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card card-pad">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>
                  按会议类型差异化权重与门槛豁免矩阵（当前生效：{weightMatrix.version} · {weightMatrix.updatedAt || '默认'}）
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  可直接编辑各类型六维权重（每行合计须为 30 分）及豁免策略，点击「保存并立即生效」即刻写入数据库并同步至全部主检与民主裁判 Pod
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="tag tag-green">生效中 · 后端实时读取</span>
                {canEditRules && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={savingMatrix}
                      onClick={() => {
                        setWeightMatrix({
                          ...defaultMatrixState,
                          version: weightMatrix.version,
                          updatedAt: weightMatrix.updatedAt,
                          updatedBy: weightMatrix.updatedBy,
                        });
                        setMatrixDirty(true);
                      }}
                    >
                      <RotateCcw size={13} /> 恢复默认
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={savingMatrix || hasInvalidMatrixRow || !matrixDirty}
                      onClick={() => void handleSaveWeightMatrix()}
                    >
                      <Save size={13} /> {savingMatrix ? '保存中...' : matrixDirty ? '保存并立即生效 *' : '已同步生效'}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>会议类型</th>
                    <th>目标议程</th>
                    <th>讨论质量</th>
                    <th>决议结论</th>
                    <th>行动项责任</th>
                    <th>效率纪律</th>
                    <th>参会角色</th>
                    <th>合计校验</th>
                    <th>门槛豁免策略</th>
                  </tr>
                </thead>
                <tbody>
                  {weightMatrix.rules.map((r) => {
                    const rowSum = getRuleSum(r);
                    const rowValid =
                      rowSum === 30 && Object.values(r.weights).every((w) => w >= 1 && w <= 15);
                    const dims: DimensionKey[] = ['goal', 'discussion', 'decision', 'action', 'efficiency', 'role'];
                    return (
                      <tr key={r.meetingType}>
                        <td style={{ fontWeight: 600 }}>{r.meetingType}</td>
                        {dims.map((dk) => (
                          <td key={dk}>
                            {canEditRules ? (
                              <input
                                type="number"
                                min={1}
                                max={15}
                                className="input"
                                style={{ width: 54, height: 28, padding: '2px 6px', textAlign: 'center', fontWeight: 600 }}
                                value={r.weights[dk]}
                                onChange={(e) => updateMatrixWeight(r.meetingType, dk, Number(e.target.value))}
                              />
                            ) : (
                              r.weights[dk]
                            )}
                          </td>
                        ))}
                        <td>
                          <span className={`tag ${rowValid ? 'tag-green' : 'tag-red'}`} style={{ fontFamily: 'monospace' }}>
                            {rowSum} / 30
                          </span>
                        </td>
                        <td>
                          {canEditRules ? (
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 12 }}>
                              <input
                                type="checkbox"
                                checked={r.exemptActionHardFlaw}
                                onChange={(e) => toggleMatrixExempt(r.meetingType, e.target.checked)}
                              />
                              <span className={`tag ${r.exemptActionHardFlaw ? 'tag-purple' : 'tag-gray'}`}>
                                {r.exemptActionHardFlaw ? '豁免行动项硬伤与 ≤2 门槛' : '标准硬伤 + 关键门槛'}
                              </span>
                            </label>
                          ) : r.exemptActionHardFlaw ? (
                            <span className="tag tag-purple">豁免行动项硬伤与 ≤2 门槛</span>
                          ) : (
                            <span className="tag tag-gray">标准硬伤 + 关键门槛</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card card-pad">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 10,
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Shield size={16} color="var(--primary)" /> 硬过滤敏感词库（写入 PostgreSQL · 增删立即生效）
                <span className="tag tag-blue" style={{ fontSize: 11 }}>
                  当前 {keywords.length} 个词
                </span>
              </div>
              {canEditRules && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={savingKeywords}
                  onClick={() =>
                    void persistKeywords(
                      [...DEFAULT_SENSITIVE_KEYWORDS],
                      '已恢复默认敏感词库并写入数据库实时生效'
                    )
                  }
                >
                  <RotateCcw size={13} /> 恢复默认词库
                </button>
              )}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              {keywords.length === 0 ? (
                <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  当前敏感词库为空（已关闭关键词硬过滤，仅保留手动敏感豁免与时长/人数/字数门控）
                </span>
              ) : (
                keywords.map((kw) => (
                  <span key={kw} className="tag tag-red" style={{ padding: '4px 10px' }}>
                    {kw}
                    {canEditRules && (
                      <X
                        size={12}
                        style={{ cursor: savingKeywords ? 'wait' : 'pointer', marginLeft: 4 }}
                        onClick={() => {
                          if (savingKeywords) return;
                          const next = keywords.filter((x) => x !== kw);
                          void persistKeywords(next, `已删除敏感词「${kw}」，数据库与门控引擎已即时生效`);
                        }}
                      />
                    )}
                  </span>
                ))
              )}
            </div>
            {canEditRules ? (
              <div style={{ display: 'flex', gap: 8, maxWidth: 400 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="新增敏感词（如：股权、辞退）"
                  value={newKeyword}
                  onChange={(e) => setNewKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const w = newKeyword.trim();
                      if (!w || keywords.includes(w) || savingKeywords) return;
                      setNewKeyword('');
                      void persistKeywords([...keywords, w], `已新增敏感词「${w}」，数据库与门控引擎已即时生效`);
                    }
                  }}
                />
                <button
                  className="btn btn-primary"
                  disabled={savingKeywords}
                  onClick={() => {
                    const w = newKeyword.trim();
                    if (!w || keywords.includes(w)) return;
                    setNewKeyword('');
                    void persistKeywords([...keywords, w], `已新增敏感词「${w}」，数据库与门控引擎已即时生效`);
                  }}
                >
                  <Plus size={14} /> {savingKeywords ? '同步中...' : '添加并生效'}
                </button>
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                当前角色（{roleMeta.name}）为只读视图，切换为「归口部门管理员」可编辑敏感词库。
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: 人工复核与申诉工单（双轨改判） */}
      {subTab === 'appeals' && (
        <div className="card card-pad">
          <div style={{ fontWeight: 600, marginBottom: 12 }}>
            申诉受理与双轨人工复核队列（5 个工作日 SLA）
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>工单号 / 会议</th>
                  <th>申诉人 / 部门</th>
                  <th>异议维度与理由</th>
                  <th>SLA 倒计时</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {appeals.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{a.meetingTitle}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        {a.id} · {a.meetingDate}
                      </div>
                    </td>
                    <td>
                      {a.applicant}
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{a.department}</div>
                    </td>
                    <td style={{ maxWidth: 340 }}>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 4 }}>
                        {a.disputedDimensions.map((d) => (
                          <span key={d} className="tag tag-orange">
                            {DIMENSION_LABELS[d]}
                          </span>
                        ))}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{a.reason}</div>
                      {a.resolution && (
                        <div style={{ fontSize: 12, color: 'var(--success)', marginTop: 4 }}>
                          复核结论：{a.resolution}
                        </div>
                      )}
                    </td>
                    <td>
                      {a.status === '待受理' ? (
                        <span className="tag tag-blue">剩 {a.slaRemainingDays} 个工作日</span>
                      ) : (
                        <span className="tag tag-gray">已闭环</span>
                      )}
                    </td>
                    <td>
                      <span
                        className={`tag ${
                          a.status === '待受理'
                            ? 'tag-orange'
                            : a.status === '部分成立改判'
                            ? 'tag-green'
                            : 'tag-gray'
                        }`}
                      >
                        {a.status}
                      </span>
                    </td>
                    <td>
                      {a.status === '待受理' && canEditRules ? (
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => setReviewingAppeal(a)}
                        >
                          双轨复核裁定
                        </button>
                      ) : (
                        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                          {a.status === '待受理' ? '仅归口可裁定' : a.handler ?? '已处理'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 双轨人工复核弹窗 */}
      {reviewingAppeal && (
        <div
          className="modal-backdrop modal-center"
          onClick={() => setReviewingAppeal(null)}
        >
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ fontWeight: 600 }}>双轨人工复核裁定 · {reviewingAppeal.meetingTitle}</span>
              <button className="btn btn-sm" onClick={() => setReviewingAppeal(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="panel-body">
              <div className="alert alert-info">
                <span>
                  PRD v0.93 双轨原则：AI 原始分（<code>ai_*</code>）永久锁定不可覆盖；复核改判仅更新最终生效分（
                  <code>final_*</code>）并即时同步看板统计。
                </span>
              </div>

              <div className="form-group">
                <label className="form-label">复核结论三态选择 *</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {(['部分成立改判', '完全成立作废', '驳回'] as const).map((c) => (
                    <button
                      key={c}
                      className={`chip ${reviewConclusion === c ? 'active' : ''}`}
                      onClick={() => setReviewConclusion(c)}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              {reviewConclusion === '部分成立改判' && (
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">改判：行动项责任（1–5）</label>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      className="input"
                      style={{ width: '100%' }}
                      value={overrideActionScore}
                      onChange={(e) => setOverrideActionScore(Number(e.target.value))}
                    />
                  </div>
                  <div className="form-group">
                    <label className="form-label">改判：决议结论（1–5）</label>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      className="input"
                      style={{ width: '100%' }}
                      value={overrideDecisionScore}
                      onChange={(e) => setOverrideDecisionScore(Number(e.target.value))}
                    />
                  </div>
                </div>
              )}

              <div className="form-group">
                <label className="form-label">复核理由与依据（必填，写审计日志）*</label>
                <textarea
                  rows={3}
                  className="textarea"
                  style={{ width: '100%' }}
                  value={reviewReason}
                  onChange={(e) => setReviewReason(e.target.value)}
                />
              </div>

              {reviewConclusion === '部分成立改判' && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    fontSize: 12.5,
                    color: '#166534',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={saveAppealToTraining}
                    onChange={(e) => setSaveAppealToTraining(e.target.checked)}
                  />
                  <span>
                    <strong>同步沉淀为 Agent 错题本训练样本</strong>（后续 4 个质检 Agent 评审类似会议时自动参考本次改判经验）
                  </span>
                </label>
              )}
            </div>
            <div className="panel-footer">
              <button className="btn" onClick={() => setReviewingAppeal(null)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={!reviewReason.trim()}
                onClick={() => {
                  onResolveAppeal(
                    reviewingAppeal.id,
                    reviewConclusion,
                    reviewReason.trim(),
                    reviewConclusion === '部分成立改判'
                      ? { action: overrideActionScore, decision: overrideDecisionScore }
                      : undefined,
                    reviewConclusion === '部分成立改判' ? saveAppealToTraining : false
                  );
                  setReviewingAppeal(null);
                  void loadAIAgentsData();
                }}
              >
                确认裁定并更新统计
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
