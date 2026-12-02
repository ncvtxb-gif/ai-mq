import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  FileText,
  Gavel,
  HelpCircle,
  Link2,
  Lock,
  MessageSquareWarning,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { DimensionKey, QCRecord, RoleMeta } from '../types';
import {
  canEmergencyRecall,
  canRerunWithin24h,
  canSeeExcludeReason,
  canSeeMinutesLink,
  canSeeTranscriptAndQuotes,
  canSubmitAppeal,
} from '../utils/permissions';
import { DIMENSION_LABELS } from '../engine/qcEngine';
import { QCABSummary } from '../services/api';

interface QCUserViewProps {
  records: QCRecord[];
  initialRecordId?: string | null;
  abGroup?: 'a' | 'b' | 'c';
  abSummary?: QCABSummary | null;
  aCount?: number;
  bCount?: number;
  cCount?: number;
  onSwitchGroup?: (group: 'a' | 'b' | 'c') => void;
  roleMeta: RoleMeta;
  notifyMode: 'realtime' | 'digest';
  onChangeNotifyMode: (mode: 'realtime' | 'digest') => void;
  onRerun24h: (qcId: string) => void;
  onEmergencyRecall: (qcId: string, reason: string) => void;
  onSubmitAppeal: (qcId: string, dims: DimensionKey[], reason: string) => void;
  onToast: (msg: string) => void;
}

export const QCUserView: React.FC<QCUserViewProps> = ({
  records,
  initialRecordId = null,
  abGroup = 'a',
  abSummary,
  aCount,
  bCount,
  cCount,
  onSwitchGroup,
  roleMeta,
  notifyMode,
  onChangeNotifyMode,
  onRerun24h,
  onEmergencyRecall,
  onSubmitAppeal,
  onToast,
}) => {
  const [scope, setScope] = useState<'participated' | 'organized'>('participated');
  const [gradeFilter, setGradeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [keyword, setKeyword] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(
    initialRecordId || records[0]?.id || null
  );

  React.useEffect(() => {
    if (initialRecordId && records.some((r) => String(r.id) === String(initialRecordId))) {
      setSelectedId(String(initialRecordId));
    }
  }, [initialRecordId, records]);

  // 详情页交互状态
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [highlightedPara, setHighlightedPara] = useState<number | null>(null);
  const [showAiOriginal, setShowAiOriginal] = useState(false);
  const paraRefs = useRef<Record<number, HTMLDivElement | null>>({});

  // 弹窗状态
  const [cardPreviewRecord, setCardPreviewRecord] = useState<QCRecord | null>(null);
  const [appealModalOpen, setAppealModalOpen] = useState(false);
  const [appealDims, setAppealDims] = useState<DimensionKey[]>(['decision']);
  const [appealReason, setAppealReason] = useState('');
  const [recallModalOpen, setRecallModalOpen] = useState(false);
  const [recallReason, setRecallReason] = useState('会议中途临时涉及敏感人事/薪酬讨论');

  const canSeeABSwitch = roleMeta.id === 'governance_admin' || roleMeta.id === 'ops';

  const visibleRecords = useMemo(() => {
    return records.filter((r) => {
      // 权限过滤：仅归口管理员可看全量，其余角色仅看本人发起或实际参与的会议
      if (roleMeta.id !== 'governance_admin' && !r.isCurrentUserParticipant && !r.isCurrentUserOrganizer) {
        return false;
      }

      if (scope === 'organized' && !r.isCurrentUserOrganizer && r.organizer !== roleMeta.userName) {
        return false;
      }
      if (gradeFilter !== 'all' && r.finalGrade !== gradeFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (keyword.trim() && !r.title.toLowerCase().includes(keyword.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [records, roleMeta, scope, gradeFilter, statusFilter, keyword]);

  const selectedRecord =
    visibleRecords.find((r) => r.id === selectedId) ?? visibleRecords[0] ?? null;

  const jumpToParagraph = (idx: number | null) => {
    if (!idx) return;
    setHighlightedPara(idx);
    const el = paraRefs.current[idx];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const renderGradeTag = (rec: QCRecord) => {
    if (rec.status === '不质检') return <span className="tag tag-gray">不质检</span>;
    if (rec.status === '已撤回') return <span className="tag tag-gray">敏感已撤回</span>;
    if (rec.status === '信息不足') return <span className="tag tag-purple">信息不足</span>;
    if (rec.status === '已作废') return <span className="tag tag-gray">申诉作废</span>;
    if (!rec.finalGrade) return <span className="tag tag-blue">{rec.status}</span>;
    const cls =
      rec.finalGrade === '优秀'
        ? 'tag-green'
        : rec.finalGrade === '良好'
        ? 'tag-orange'
        : 'tag-red';
    const icon = rec.finalGrade === '优秀' ? '🟢' : rec.finalGrade === '良好' ? '🟡' : '🔴';
    return (
      <span className={`tag ${cls}`}>
        {icon} {rec.finalGrade} · {rec.finalTotal}/30
      </span>
    );
  };

  const showTranscript =
    selectedRecord && canSeeTranscriptAndQuotes(roleMeta.id, selectedRecord, roleMeta.department);
  const showMinutesLink =
    selectedRecord && canSeeMinutesLink(roleMeta.id, selectedRecord, roleMeta.department);
  const showExclude = canSeeExcludeReason(roleMeta.id);

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>
              {canSeeABSwitch
                ? `AI 会议质检中心 · ${
                    abGroup === 'c'
                      ? 'C 组（Qwen4-Max）'
                      : abGroup === 'b'
                      ? 'B 组（Hermes Agent）'
                      : 'A 组（直连大模型）'
                  }`
                : 'AI 会议质检'}
            </span>
            {canSeeABSwitch && (
              <span
                className={`tag ${
                  abGroup === 'c' ? 'tag-green' : abGroup === 'b' ? 'tag-blue' : 'tag-purple'
                }`}
              >
                {abGroup === 'c'
                  ? 'Qwen4-Max 影子对比 · 不推飞书'
                  : abGroup === 'b'
                  ? '全功能 Agent 影子对比 · 不推飞书'
                  : '生产正式组 · 写入统计并推飞书'}
              </span>
            )}
          </div>
          <div className="page-sub">
            {canSeeABSwitch && abGroup === 'c'
              ? 'C 组直连 Qwen4-Max（深度思考）独立质检，复用同一套门控、原文校验与算分引擎，用于 A/B/C 横向效果对比'
              : canSeeABSwitch && abGroup === 'b'
              ? 'B 组由 Nous Hermes Agent（全功能模式，底层 deepseek-v4.1-flash-1017）独立质检，复用同一套门控、原文校验与算分引擎，用于 A/B/C 效果对比'
              : '仅展示您发起或实际参与的会议质检结果 · 先分数后证据，不作个人绩效依据'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              background: '#fff',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: '3px 10px',
              fontSize: 12,
            }}
          >
            <Bell size={13} color="var(--primary)" />
            <span>推送策略：</span>
            <select
              style={{ border: 'none', outline: 'none', background: 'transparent', fontSize: 12 }}
              value={notifyMode}
              onChange={(e) => {
                const mode = e.target.value as 'realtime' | 'digest';
                onChangeNotifyMode(mode);
                onToast(
                  mode === 'digest'
                    ? '已开启防打扰模式：仅「待改进/信息不足」即时推，优/良于 18:30 合并推送日报卡'
                    : '已切换为逐场实时推送飞书卡片'
                );
              }}
            >
              <option value="digest">防打扰（待改进实时 + 18:30汇总）</option>
              <option value="realtime">全量逐场实时推送</option>
            </select>
          </div>
          {selectedRecord && (
            <button
              className="btn"
              onClick={() => setCardPreviewRecord(selectedRecord)}
            >
              <Send size={14} /> 预览飞书推送卡片
            </button>
          )}
        </div>
      </div>

      {/* A/B 质检分组切换与实时对比条（仅管理员与运维可见） */}
      {canSeeABSwitch && onSwitchGroup && (
        <div
          className="card"
          style={{
            marginBottom: 12,
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              className={`btn btn-sm ${abGroup === 'a' ? 'btn-primary' : ''}`}
              onClick={() => onSwitchGroup('a')}
            >
              A 组 · 直连 DeepSeek（{aCount ?? records.length}）
            </button>
            <button
              className={`btn btn-sm ${abGroup === 'b' ? 'btn-primary' : ''}`}
              onClick={() => onSwitchGroup('b')}
            >
              B 组 · Hermes Agent（{bCount ?? 0}）
            </button>
            <button
              className={`btn btn-sm ${abGroup === 'c' ? 'btn-primary' : ''}`}
              onClick={() => onSwitchGroup('c')}
            >
              C 组 · Qwen4-Max（{cCount ?? 0}）
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12, color: 'var(--text-2)', flexWrap: 'wrap' }}>
            {abSummary && abSummary.runs > 0 ? (
              <>
                <span>{abGroup === 'c' ? 'C 组对比场次：' : 'B 组对比场次：'}<b>{abSummary.runs}</b></span>
                <span>平均分差：<b>{abSummary.avgAbsScoreDiff.toFixed(1)}</b> 分</span>
                <span>等级一致率：<b>{(abSummary.gradeAgreeRate * 100).toFixed(0)}%</b></span>
                <span>引用校验通过：<b>{(abSummary.avgQuoteVerified * 100).toFixed(0)}%</b></span>
                <span>平均耗时：<b>{(abSummary.avgLatencyMs / 1000).toFixed(1)}s</b></span>
              </>
            ) : (
              <span>
                {abGroup === 'c'
                  ? 'C 组（Qwen4-Max）已就绪：新会议完成质检后将自动同步触发 C 组并记录对比指标'
                  : 'A/B/C 三组并行已就绪：新会议完成质检后将自动同步触发 B 组（Hermes）与 C 组（Qwen4-Max）'}
              </span>
            )}
          </div>
        </div>
      )}

      {/* 顶部筛选栏 */}
      <div className="card filter-bar">
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className={`chip ${scope === 'participated' ? 'active' : ''}`}
            onClick={() => setScope('participated')}
          >
            我参与的 / 权限内
          </button>
          <button
            className={`chip ${scope === 'organized' ? 'active' : ''}`}
            onClick={() => setScope('organized')}
          >
            我组织的
          </button>
        </div>

        <select
          className="select"
          value={gradeFilter}
          onChange={(e) => setGradeFilter(e.target.value)}
        >
          <option value="all">全部等级</option>
          <option value="优秀">🟢 优秀 (24–30)</option>
          <option value="良好">🟡 良好 (18–23)</option>
          <option value="待改进">🔴 待改进 (6–17)</option>
        </select>

        <select
          className="select"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">全部状态</option>
          <option value="已质检">已质检</option>
          <option value="信息不足">信息不足（门控拦截）</option>
          <option value="复核中">复核中</option>
          <option value="已改判">已改判（双轨）</option>
          <option value="不质检">不质检（硬排除）</option>
          <option value="已撤回">敏感已撤回</option>
        </select>

        <div style={{ position: 'relative', marginLeft: 'auto', minWidth: 200 }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
          />
          <input
            className="input"
            style={{ paddingLeft: 30, width: '100%' }}
            placeholder="搜索会议主题..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
      </div>

      {/* 主体：左侧吸顶场次列表 + 右侧无留白平衡五区详情 */}
      <div className="qc-workspace-grid">
        {/* 左侧场次列表（吸顶滚动，彻底消除左下角空白区） */}
        <div className="card qc-list-panel">
          <div
            style={{
              fontSize: 12,
              color: 'var(--text-3)',
              padding: '4px 6px 10px',
              display: 'flex',
              justifyContent: 'space-between',
              flexShrink: 0,
            }}
          >
            <span>共 {visibleRecords.length} 场会议</span>
            <span>点击切换详情</span>
          </div>
          <div className="qc-list-scroll">
            {visibleRecords.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-3)', fontSize: 13, lineHeight: 1.7 }}>
                <div style={{ fontWeight: 600, color: 'var(--text-2)', marginBottom: 4 }}>暂无属于您的质检会议</div>
                <div>仅展示您发起或实际参与的会议质检结果，他人会议受隐私权限隔离不可见。</div>
              </div>
            ) : (
              visibleRecords.map((rec) => {
                const active = selectedRecord?.id === rec.id;
                return (
                  <div
                    key={rec.id}
                    onClick={() => {
                      setSelectedId(rec.id);
                      setHighlightedPara(null);
                      setShowAiOriginal(false);
                    }}
                    style={{
                      padding: '12px',
                      borderRadius: 8,
                      marginBottom: 8,
                      cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--primary)' : 'var(--border)'}`,
                      background: active ? 'var(--primary-lighter)' : '#fff',
                      transition: 'all 0.15s',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 6,
                        alignItems: 'flex-start',
                      }}
                    >
                      <div style={{ fontWeight: 600, fontSize: 13, lineHeight: '19px' }}>
                        {rec.title}
                      </div>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginTop: 8,
                        gap: 6,
                        flexWrap: 'wrap',
                      }}
                    >
                      {renderGradeTag(rec)}
                      <span className="tag tag-gray">{rec.meetingType}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 6 }}>
                      {rec.date} {rec.startTime} · {rec.deptSnapshot}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 右侧质检详情五区 */}
        {selectedRecord ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* A. 场次信息 */}
            <div className="card card-pad">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  flexWrap: 'wrap',
                  marginBottom: 12,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h2 style={{ fontSize: 18, fontWeight: 600 }}>{selectedRecord.title}</h2>
                    {renderGradeTag(selectedRecord)}
                    {selectedRecord.reviewInfo && (
                      <span className="tag tag-purple">
                        <Gavel size={12} /> 含人工复核
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                    标准版本：{selectedRecord.standardVersion} · {selectedRecord.weightTemplate} ·
                    模型：{selectedRecord.modelName}
                  </div>
                </div>

                {/* 发起人 / 归口快捷操作 */}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {canRerunWithin24h(roleMeta.id, selectedRecord) &&
                    (selectedRecord.status === '已质检' || selectedRecord.status === '信息不足') && (
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          onRerun24h(selectedRecord.id);
                          onToast('已同步飞书最新修订纪要并完成重跑（24h 内限 1 次）');
                        }}
                      >
                        <RefreshCw size={13} /> 补充纪要重跑（剩 {1 - selectedRecord.rerunCount} 次）
                      </button>
                    )}
                  {canEmergencyRecall(roleMeta.id, selectedRecord) &&
                    selectedRecord.status !== '不质检' &&
                    selectedRecord.status !== '已撤回' && (
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => setRecallModalOpen(true)}
                      >
                        <ShieldAlert size={13} /> 一键敏感撤回
                      </button>
                    )}
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
                  gap: 10,
                  background: '#fafbfc',
                  padding: 12,
                  borderRadius: 8,
                  fontSize: 13,
                }}
              >
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>会议类型 / 地点</div>
                  <div style={{ fontWeight: 500 }}>
                    {selectedRecord.meetingType} · {selectedRecord.location}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>时间与时长</div>
                  <div style={{ fontWeight: 500 }}>
                    {selectedRecord.date} {selectedRecord.startTime}–{selectedRecord.endTime}（实
                    {selectedRecord.actualMinutes}m）
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>发起人 / 部门快照</div>
                  <div style={{ fontWeight: 500 }}>
                    {selectedRecord.organizer} · {selectedRecord.deptSnapshot}
                    {selectedRecord.bookedByProxy && (
                      <span className="tag tag-blue" style={{ marginLeft: 4 }}>
                        代约覆盖
                      </span>
                    )}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    参会统计（
                    {selectedRecord.attendanceMode === 'VC_ACTUAL' ? '线上VC实到' : '纯线下RSVP'}）
                  </div>
                  <div style={{ fontWeight: 500 }}>
                    {selectedRecord.attendanceMode === 'VC_ACTUAL' ? (
                      <>
                        实到 {selectedRecord.attendedOrRsvpCount}/{selectedRecord.invitedCount}（
                        {Math.round(
                          (selectedRecord.attendedOrRsvpCount / selectedRecord.invitedCount) * 100
                        )}
                        %）
                        {selectedRecord.absentNames.length > 0 && (
                          <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            未入会：{selectedRecord.absentNames.join('、')}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        日程接受 {selectedRecord.attendedOrRsvpCount}/{selectedRecord.invitedCount}
                        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          纯线下无打卡，不强算缺席人
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 特殊状态：不质检 / 已撤回 / 信息不足 */}
            {selectedRecord.status === '不质检' || selectedRecord.status === '已撤回' ? (
              <div className="card card-pad">
                <div className="alert alert-info" style={{ marginBottom: 0 }}>
                  <Lock size={16} />
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {selectedRecord.status === '已撤回'
                        ? '该会议已由发起人或归口管理员紧急撤回，按规则豁免质检'
                        : '该会议按规则不参与质检'}
                    </div>
                    <div style={{ fontSize: 12, marginTop: 4 }}>
                      {showExclude ? (
                        <span style={{ color: 'var(--danger)' }}>
                          【仅归口管理员可见原因】{selectedRecord.excludeReason}
                        </span>
                      ) : (
                        '为保护会议隐私，具体排除或撤回原因仅归口部门管理员可见。切换到右上角「归口部门管理员」角色可查看原因。'
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : selectedRecord.status === '信息不足' ? (
              <div className="card card-pad">
                <div className="alert alert-warn">
                  <AlertTriangle size={16} />
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      纪要质量前置门控拦截：信息不足（暂不评级，不计入待改进）
                    </div>
                    <div style={{ marginTop: 4 }}>{selectedRecord.insufficientReason}</div>
                  </div>
                </div>
                <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                  提示：点击右上角「补充纪要重跑」可模拟发起人补充完整纪要后重新触发 AI 质检。
                </div>
              </div>
            ) : (
              <>
                {/* B + D（左列等高堆叠）与 C（右列 AI 流光动效卡）严格底边对齐，彻底消除中间大块空白 */}
                <div className="qc-detail-grid">
                  {/* 左侧堆叠列：B. 会议原文（自适应撑满） + D. AI 改进建议 */}
                  <div className="qc-left-stack">
                    {/* B. 会议原文 */}
                    <div className="card card-pad qc-transcript-card">
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 10,
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <FileText size={16} color="var(--primary)" />
                          B. 会议原文（智能纪要）
                        </div>
                        {showMinutesLink && selectedRecord.minutesUrl ? (
                          <a
                            href={selectedRecord.minutesUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              onToast('已记录纪要原文访问审计日志');
                            }}
                            className="tag tag-blue"
                            style={{ textDecoration: 'none' }}
                          >
                            <ExternalLink size={12} /> 飞书智能纪要原文（高敏授权）
                          </a>
                        ) : (
                          <span
                            className="tag tag-gray"
                            title="PRD v0.93 两级字段权限：妙记链接仅发起人、部门负责人、归口可见"
                          >
                            <Lock size={12} /> 妙记链接无查看权限
                          </span>
                        )}
                      </div>

                      {showTranscript ? (
                        <>
                          <div style={{ position: 'relative', marginBottom: 10 }}>
                            <Search
                              size={13}
                              style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
                            />
                            <input
                              className="input"
                              style={{ width: '100%', paddingLeft: 28, height: 30, fontSize: 12 }}
                              placeholder="搜索原文关键词高亮..."
                              value={transcriptQuery}
                              onChange={(e) => setTranscriptQuery(e.target.value)}
                            />
                          </div>
                          <div className="transcript-box">
                            {selectedRecord.transcript.map((p) => {
                              const isHl = highlightedPara === p.index;
                              const kw = transcriptQuery.trim();
                              const matchKw = kw && p.text.includes(kw);
                              return (
                                <div
                                  key={p.index}
                                  ref={(el) => {
                                    paraRefs.current[p.index] = el;
                                  }}
                                  className={`para-item ${isHl || matchKw ? 'highlighted' : ''}`}
                                >
                                  <div
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      fontSize: 12,
                                      color: 'var(--text-3)',
                                      marginBottom: 4,
                                    }}
                                  >
                                    <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                                      P{p.index} · {p.speaker}
                                    </span>
                                    <span>{p.time}</span>
                                  </div>
                                  <div style={{ fontSize: 13, lineHeight: '21px' }}>{p.text}</div>
                                </div>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <div className="alert alert-info" style={{ marginBottom: 0 }}>
                          <EyeOff size={16} />
                          <div>
                            <div style={{ fontWeight: 600 }}>当前角色无权查看会议原文</div>
                            <div style={{ fontSize: 12, marginTop: 2 }}>
                              依据 PRD v0.93 权限矩阵：管理层与运维默认仅看聚合与得分层，查看原文片段需归口授权（切换为参会人/发起人/部门负责人/归口可体验原文锚点）。
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* D. AI 改进建议（紧贴原文下方，填满视觉空间并便于对照原文） */}
                    <div className="card card-pad qc-suggestions-card">
                      <div
                        style={{
                          fontWeight: 600,
                          marginBottom: 10,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <Sparkles size={15} color="#7c3aed" />
                          D. AI 改进建议
                        </span>
                        <span className="tag tag-purple">四要素强约束</span>
                      </div>
                      {selectedRecord.suggestions.length === 0 ? (
                        <div style={{ fontSize: 13, color: 'var(--text-3)' }}>
                          本场整体表现良好，暂无必须整改的阻断项建议。
                        </div>
                      ) : (
                        selectedRecord.suggestions.map((s, idx) => (
                          <div
                            key={s.id}
                            style={{
                              padding: 12,
                              borderRadius: 8,
                              border: '1px solid var(--border)',
                              background: '#fafbfc',
                              marginBottom: idx === selectedRecord.suggestions.length - 1 ? 0 : 8,
                              fontSize: 13,
                            }}
                          >
                            <div style={{ fontWeight: 600, marginBottom: 6 }}>
                              建议 {idx + 1}：{s.issue}
                            </div>
                            <div style={{ display: 'grid', gap: 5, color: 'var(--text-2)' }}>
                              <div>
                                <strong>建议动作：</strong>
                                {s.action}
                              </div>
                              <div>
                                <strong>建议责任角色：</strong>
                                <span className="tag tag-blue">{s.ownerRole}</span>
                              </div>
                              <div>
                                <strong>下次验证方式：</strong>
                                {s.verification}
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  {/*
                    C. AI 质检结果（磨砂玻璃悬浮质感卡片）
                    From Uiverse.io by SteveBloX - https://uiverse.io/SteveBloX/dangerous-warthog-85
                    MIT License, Copyright (c) SteveBloX (SteveBloX)
                  */}
                  <div key={selectedRecord.id} className="ai-result-card">
                    <div className="ai-result-inner">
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
                        <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                          <Sparkles size={16} color="#4f46e5" className="ai-sparkle-icon" />
                          <span>C. AI 质检结果（总分 {selectedRecord.finalTotal} / 30）</span>
                          <span className="ai-badge-live" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>AI 原文引证引擎</span>
                        </div>
                        {selectedRecord.reviewInfo && (
                          <button
                            className="btn btn-sm"
                            onClick={() => setShowAiOriginal((v) => !v)}
                          >
                            {showAiOriginal
                              ? '切换回人工复核生效分'
                              : `对比 AI 原始分 (${selectedRecord.aiTotal}分/${selectedRecord.aiGrade})`}
                          </button>
                        )}
                      </div>

                      {selectedRecord.reviewInfo && (
                        <div className="alert alert-success">
                          <Gavel size={15} />
                          <div>
                            <strong>
                              人工复核已改判（{selectedRecord.reviewInfo.conclusion}）：
                            </strong>
                            {selectedRecord.reviewInfo.reason}
                            <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>
                              复核人：{selectedRecord.reviewInfo.reviewer} ·{' '}
                              {selectedRecord.reviewInfo.reviewedAt}（AI 原始结果永久锁定留痕）
                            </div>
                          </div>
                        </div>
                      )}

                      {/* 规则触发与存疑折算说明 */}
                      {selectedRecord.ruleTriggers.map((t, i) => (
                        <div key={i} className="alert alert-info" style={{ padding: '8px 12px' }}>
                          <CheckCircle2 size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>{t}</span>
                        </div>
                      ))}
                      {selectedRecord.conversionNote && (
                        <div className="alert alert-warn" style={{ padding: '8px 12px' }}>
                          <HelpCircle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                          <span>{selectedRecord.conversionNote}</span>
                        </div>
                      )}

                      {/* 六维评分明细（分步缓入动效） */}
                      {(showAiOriginal ? selectedRecord.aiScores : selectedRecord.finalScores).map(
                        (dim, dimIdx) => {
                          const barColor =
                            dim.score === null
                              ? '#c9cdd4'
                              : dim.score >= 4
                              ? 'var(--success)'
                              : dim.score === 3
                              ? 'var(--primary)'
                              : dim.score === 2
                              ? 'var(--warning)'
                              : 'var(--danger)';
                          return (
                            <div
                              key={dim.key}
                              className="dim-row ai-dim-enter"
                              style={{ animationDelay: `${dimIdx * 45}ms` }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 10,
                                  marginBottom: 6,
                                }}
                              >
                                <span style={{ fontWeight: 600, minWidth: 82 }}>{dim.label}</span>
                                <span className="tag tag-gray">权重 {dim.weight}</span>
                                <div className="progress-track">
                                  <div
                                    className="progress-fill"
                                    style={{
                                      width: dim.score === null ? '100%' : `${(dim.score / 5) * 100}%`,
                                      background: barColor,
                                      opacity: dim.score === null ? 0.35 : 1,
                                    }}
                                  />
                                </div>
                                <span
                                  style={{
                                    fontWeight: 700,
                                    minWidth: 52,
                                    textAlign: 'right',
                                    color: barColor,
                                  }}
                                >
                                  {dim.score === null ? '存疑 N/A' : `${dim.score} / 5`}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{dim.reason}</div>
                              {dim.quote && showTranscript && (
                                <button
                                  className="quote-btn"
                                  onClick={() => jumpToParagraph(dim.paragraphIndex)}
                                >
                                  <span>
                                    <Link2 size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                                    证据原文：“{dim.quote}”
                                  </span>
                                  <span style={{ flexShrink: 0, fontWeight: 600 }}>
                                    定位 P{dim.paragraphIndex} →
                                  </span>
                                </button>
                              )}
                            </div>
                          );
                        }
                      )}
                    </div>
                  </div>
                </div>

                {/* E. 申诉区 */}
                <div className="card card-pad">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>E. 申诉通道（5 个工作日闭环 SLA）</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
                        仅本场参会人可对异议维度发起申诉；支持驳回 / 部分成立改判 / 完全成立作废三态闭环
                      </div>
                    </div>
                    {canSubmitAppeal(roleMeta.id, selectedRecord) ? (
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setAppealReason('');
                          setAppealModalOpen(true);
                        }}
                      >
                        <MessageSquareWarning size={14} /> 对此结果有异议，我要申诉
                      </button>
                    ) : (
                      <span className="tag tag-gray">
                        {selectedRecord.status === '复核中'
                          ? '该场次已有申诉在归口复核中（剩余 5 个工作日）'
                          : '仅本场参会人/发起人可提交申诉'}
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>

      {/* 飞书卡片推送预览弹窗 */}
      {cardPreviewRecord && (
        <div
          className="modal-backdrop modal-center"
          onClick={() => setCardPreviewRecord(null)}
        >
          <div className="modal-box" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ fontWeight: 600 }}>飞书机器人卡片推送预览</span>
              <button className="btn btn-sm" onClick={() => setCardPreviewRecord(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="panel-body" style={{ background: '#f2f3f5' }}>
              <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 10 }}>
                推送对象：
                {cardPreviewRecord.attendanceMode === 'VC_ACTUAL'
                  ? `线上/混合会议 → VC 实际到会 ${cardPreviewRecord.attendedOrRsvpCount} 人`
                  : `纯线下会议 → 未明确拒绝的应参会 ${cardPreviewRecord.attendedOrRsvpCount} 人`}
                · 策略：{notifyMode === 'digest' ? '防打扰汇总模式' : '实时逐场推送'}
              </div>
              <div className="lark-card">
                <div
                  className="lark-card-header"
                  style={{
                    background:
                      cardPreviewRecord.status === '已撤回'
                        ? '#86909c'
                        : cardPreviewRecord.finalGrade === '优秀'
                        ? '#00b42a'
                        : cardPreviewRecord.finalGrade === '待改进'
                        ? '#f53f3f'
                        : '#3370ff',
                  }}
                >
                  <span>会议质检结果 · {cardPreviewRecord.title}</span>
                  <span style={{ fontSize: 12, opacity: 0.9 }}>会议精灵</span>
                </div>
                <div className="lark-card-body">
                  {cardPreviewRecord.status === '已撤回' ? (
                    <div style={{ color: 'var(--text-2)', fontSize: 13 }}>
                      该会议已按敏感规则紧急撤回并豁免，不参与质检与统计。
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                        {renderGradeTag(cardPreviewRecord)}
                        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                          {cardPreviewRecord.meetingType} · {cardPreviewRecord.standardVersion}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, color: 'var(--text-1)', marginBottom: 14 }}>
                        {cardPreviewRecord.summaryLine}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--text-3)',
                          marginBottom: 12,
                          paddingTop: 8,
                          borderTop: '1px solid var(--border-light)',
                        }}
                      >
                        提示：质检结果仅用于提升会议效率，不作为个人绩效依据。
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            setCardPreviewRecord(null);
                            onToast('已通过 JSAPI 免登深链跳转至对应质检详情');
                          }}
                        >
                          查看详情（免登直达）
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            setCardPreviewRecord(null);
                            setAppealModalOpen(true);
                          }}
                        >
                          我要申诉
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 申诉弹窗 */}
      {appealModalOpen && selectedRecord && (
        <div className="modal-backdrop modal-center" onClick={() => setAppealModalOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ fontWeight: 600 }}>提交质检申诉 · {selectedRecord.title}</span>
              <button className="btn btn-sm" onClick={() => setAppealModalOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="panel-body">
              <div className="form-group">
                <label className="form-label">异议维度（多选）*</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {(Object.keys(DIMENSION_LABELS) as DimensionKey[]).map((k) => {
                    const active = appealDims.includes(k);
                    return (
                      <button
                        key={k}
                        className={`chip ${active ? 'active' : ''}`}
                        onClick={() =>
                          setAppealDims((prev) =>
                            prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]
                          )
                        }
                      >
                        {DIMENSION_LABELS[k]}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">申诉理由（必填，不少于 20 字）*</label>
                <textarea
                  rows={4}
                  className="textarea"
                  style={{ width: '100%' }}
                  placeholder="请说明异议依据（例如：已在关联飞书文档/白板中落实决议或行动项）"
                  value={appealReason}
                  onChange={(e) => setAppealReason(e.target.value)}
                />
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                  当前 {appealReason.trim().length} 字（需 ≥20 字），归口部门将在 5 个工作日内完成复核
                </div>
              </div>
            </div>
            <div className="panel-footer">
              <button className="btn" onClick={() => setAppealModalOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={appealDims.length === 0 || appealReason.trim().length < 20}
                onClick={() => {
                  onSubmitAppeal(selectedRecord.id, appealDims, appealReason.trim());
                  setAppealModalOpen(false);
                  onToast('申诉已提交至归口部门，已启动 5 个工作日 SLA 倒计时');
                }}
              >
                提交申诉
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 敏感会议一键紧急撤回弹窗 */}
      {recallModalOpen && selectedRecord && (
        <div className="modal-backdrop modal-center" onClick={() => setRecallModalOpen(false)}>
          <div className="modal-box" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <span style={{ fontWeight: 600, color: 'var(--danger)' }}>
                敏感会议紧急撤回（PRD v0.93）
              </span>
              <button className="btn btn-sm" onClick={() => setRecallModalOpen(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="panel-body">
              <div className="alert alert-danger">
                <ShieldAlert size={16} />
                <span>
                  确认后将立即：① 调用飞书 API 更新/撤回已发给参会人的质检卡片；②
                  屏蔽详情页访问；③ 从部门与管理层看板剔除统计；④ 同步归口部门审计留痕。
                </span>
              </div>
              <div className="form-group">
                <label className="form-label">撤回原因（仅归口审计可见）*</label>
                <input
                  className="input"
                  style={{ width: '100%' }}
                  value={recallReason}
                  onChange={(e) => setRecallReason(e.target.value)}
                />
              </div>
            </div>
            <div className="panel-footer">
              <button className="btn" onClick={() => setRecallModalOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-danger"
                disabled={!recallReason.trim()}
                onClick={() => {
                  onEmergencyRecall(selectedRecord.id, recallReason.trim());
                  setRecallModalOpen(false);
                  onToast('已完成紧急撤回：已更新飞书卡片、屏蔽详情并记入归口审计日志');
                }}
              >
                确认紧急撤回
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
