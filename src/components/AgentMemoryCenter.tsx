import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  Download,
  FileText,
  Globe,
  Lock,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  AgentMemory,
  AgentMemoryConfig,
  api,
  MeetingArchiveMeta,
  MemoryActivityStats,
  ModelProvider,
  OpenSearchStatus,
  RelatedMeetingHit,
} from '../services/api';

interface AgentMemoryCenterProps {
  canEdit: boolean;
  providers: ModelProvider[];
  onToast: (msg: string) => void;
}

const KIND_META: Record<string, { label: string; color: string; bg: string }> = {
  rule: { label: '口径规则', color: '#1d4ed8', bg: '#eff6ff' },
  preference: { label: '治理偏好', color: '#7c3aed', bg: '#f5f3ff' },
  fact: { label: '业务事实/黑话', color: '#047857', bg: '#ecfdf5' },
  episode: { label: '历史共识/未决', color: '#b45309', bg: '#fffbeb' },
};

const SCOPE_META: Record<string, { label: string; color: string }> = {
  global: { label: '全企业共享', color: '#2563eb' },
  dept: { label: '本部门隔离', color: '#059669' },
  topic: { label: '同关联事项', color: '#7c3aed' },
};

const SOURCE_META: Record<string, string> = {
  manual: '人工写入（受保护）',
  appeal: '申诉改判反哺（受保护）',
  auto_qc: '自动学习提炼',
};

const AGENT_CHIPS: { key: string; label: string }[] = [
  { key: 'primary', label: '主检 Agent' },
  { key: 'judge1', label: '裁判 1 · 执行' },
  { key: 'judge2', label: '裁判 2 · 效率' },
  { key: 'judge3', label: '裁判 3 · 平衡' },
];

export const AgentMemoryCenter: React.FC<AgentMemoryCenterProps> = ({
  canEdit,
  providers,
  onToast,
}) => {
  const [days, setDays] = useState<7 | 30>(7);
  const [subMode, setSubMode] = useState<'memories' | 'archive'>('memories');
  const [loading, setLoading] = useState(false);

  const [config, setConfig] = useState<AgentMemoryConfig | null>(null);
  const [stats, setStats] = useState<MemoryActivityStats | null>(null);
  const [osStatus, setOsStatus] = useState<OpenSearchStatus | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [backfillingEmb, setBackfillingEmb] = useState(false);

  // 记忆列表筛选
  const [statusFilter, setStatusFilter] = useState<'active' | 'candidate' | 'archived'>('active');
  const [kindFilter, setKindFilter] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<string>('all');
  const [searchQ, setSearchQ] = useState('');
  const [memories, setMemories] = useState<AgentMemory[]>([]);

  // 新增 / 编辑弹窗面板
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [formKind, setFormKind] = useState<'rule' | 'preference' | 'fact' | 'episode'>('rule');
  const [formScope, setFormScope] = useState<'global' | 'dept' | 'topic'>('global');
  const [formDept, setFormDept] = useState('');
  const [formTopic, setFormTopic] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formWhy, setFormWhy] = useState('');
  const [formTags, setFormTags] = useState('');
  const [formPinned, setFormPinned] = useState(true);
  const [savingMem, setSavingMem] = useState(false);

  // OpenSearch 历史会议归档与语义试搜
  const [archiveList, setArchiveList] = useState<MeetingArchiveMeta[]>([]);
  const [archiveSearchQ, setArchiveSearchQ] = useState('');
  const [archiveSearchDept, setArchiveSearchDept] = useState('');
  const [searchingArchive, setSearchingArchive] = useState(false);
  const [archiveHits, setArchiveHits] = useState<RelatedMeetingHit[]>([]);
  const [archiveSearchMeta, setArchiveSearchMeta] = useState<{ latencyMs: number; usedVector: boolean } | null>(null);
  const [backfillingArchive, setBackfillingArchive] = useState(false);

  const loadOverview = useCallback(async (winDays: 7 | 30 = days) => {
    try {
      const res = await api.getMemoryOverview(winDays);
      setConfig(res.config);
      setStats(res.stats);
      setOsStatus(res.openSearch);
    } catch (e) {
      onToast(`加载记忆中心概览失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [days, onToast]);

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getMemories({
        status: statusFilter,
        kind: kindFilter,
        scope: scopeFilter,
        q: searchQ.trim(),
      });
      setMemories(res.items || []);
    } catch (e) {
      onToast(`加载记忆列表失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, kindFilter, scopeFilter, searchQ, onToast]);

  const loadArchives = useCallback(async () => {
    try {
      const res = await api.getArchiveMeetings();
      setArchiveList(res.items || []);
      if (res.openSearch) setOsStatus(res.openSearch);
    } catch (e) {
      onToast(`加载归档会议列表失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [onToast]);

  useEffect(() => {
    void loadOverview(days);
  }, [days, loadOverview]);

  useEffect(() => {
    if (subMode === 'memories') {
      void loadMemories();
    } else {
      void loadArchives();
    }
  }, [subMode, loadMemories, loadArchives]);

  const persistConfig = async (next: AgentMemoryConfig, toastMsg: string) => {
    if (!canEdit) return;
    setConfig(next);
    setSavingCfg(true);
    try {
      const res = await api.updateMemoryConfig(next);
      setConfig(res.config);
      onToast(toastMsg);
      void loadOverview(days);
    } catch (e) {
      onToast(`保存配置失败：${e instanceof Error ? e.message : String(e)}`);
      void loadOverview(days);
    } finally {
      setSavingCfg(false);
    }
  };

  const openCreateForm = () => {
    setEditingId('');
    setFormKind('rule');
    setFormScope('global');
    setFormDept('');
    setFormTopic('');
    setFormTitle('');
    setFormContent('');
    setFormWhy('');
    setFormTags('');
    setFormPinned(true);
    setShowEditor(true);
  };

  const openEditForm = (m: AgentMemory) => {
    setEditingId(m.id);
    setFormKind(m.kind);
    setFormScope(m.scope);
    setFormDept(m.deptName || '');
    setFormTopic(m.topicLabel || '');
    setFormTitle(m.title || '');
    setFormContent(m.content || '');
    setFormWhy(m.why || '');
    setFormTags((m.tags || []).join(', '));
    setFormPinned(m.pinned);
    setShowEditor(true);
  };

  const handleSaveMemory = async () => {
    if (!formContent.trim()) {
      onToast('请填写记忆内容');
      return;
    }
    if (formScope === 'dept' && !formDept.trim()) {
      onToast('按部门隔离的记忆请填写归属部门名称');
      return;
    }
    if (formScope === 'topic' && !formTopic.trim()) {
      onToast('按关联事项隔离的记忆请填写关联事项名称');
      return;
    }
    setSavingMem(true);
    try {
      const payload: Partial<AgentMemory> = {
        kind: formKind,
        scope: formScope,
        deptName: formDept.trim(),
        topicLabel: formTopic.trim(),
        title: formTitle.trim(),
        content: formContent.trim(),
        why: formWhy.trim(),
        tags: formTags
          .split(/[,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        pinned: formPinned,
        status: 'active',
      };
      if (editingId) {
        await api.updateMemory(editingId, payload);
        onToast('记忆已更新并实时热生效');
      } else {
        await api.createMemory(payload);
        onToast('新记忆已直接生效（人工写入永久受保护）');
      }
      setShowEditor(false);
      await Promise.all([loadMemories(), loadOverview(days)]);
    } catch (e) {
      onToast(`保存记忆失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingMem(false);
    }
  };

  const handleRunConsolidate = async () => {
    setConsolidating(true);
    try {
      const res = await api.consolidateMemories();
      onToast(`整理完成：${res.report.summary}`);
      await Promise.all([loadMemories(), loadOverview(days)]);
    } catch (e) {
      onToast(`整理失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setConsolidating(false);
    }
  };

  const handleBackfillEmb = async () => {
    setBackfillingEmb(true);
    try {
      const res = await api.backfillMemoryEmbeddings();
      onToast(`向量回填完成：成功 ${res.updated} 条，跳过/失败 ${res.failed} 条`);
      await Promise.all([loadMemories(), loadOverview(days)]);
    } catch (e) {
      onToast(`向量回填失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBackfillingEmb(false);
    }
  };

  const handleSearchArchive = async () => {
    if (!archiveSearchQ.trim()) {
      onToast('请输入业务关键词或问题描述');
      return;
    }
    setSearchingArchive(true);
    try {
      const res = await api.searchArchiveMeetings({
        query: archiveSearchQ.trim(),
        deptName: archiveSearchDept.trim() || undefined,
        limit: 5,
      });
      setArchiveHits(res.hits || []);
      setArchiveSearchMeta({ latencyMs: res.latencyMs, usedVector: res.usedVector });
      if ((res.hits || []).length === 0) {
        onToast('未检索到符合隔离条件的相关历史会议');
      }
    } catch (e) {
      onToast(`语义试搜失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSearchingArchive(false);
    }
  };

  const handleBackfillArchive = async () => {
    setBackfillingArchive(true);
    try {
      const res = await api.backfillArchiveMeetings();
      onToast(`历史会议归档回填完成：成功 ${res.synced} 场，跳过 ${res.skipped} 场`);
      await Promise.all([loadArchives(), loadOverview(days)]);
    } catch (e) {
      onToast(`归档回填失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBackfillingArchive(false);
    }
  };

  const activeInjectCount = config
    ? Object.values(config.injectAgents || {}).filter(Boolean).length
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 顶部标题与工具栏（对标 Magpie 记忆页） */}
      <div
        className="card"
        style={{
          padding: '18px 22px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 16, fontWeight: 700 }}>
            <Brain size={18} color="var(--primary)" />
            <span>Agent 记忆中心与全文语义归档</span>
            <span className="tag tag-blue" style={{ fontSize: 11 }}>
              PG 精炼记忆 + OpenSearch 全文归档
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
            主检与三裁判 Agent 对企业口径、部门业务黑话与历史会议的长期记忆；支持二次印证晋升、每晚自动整理与切片级防泄密隔离。
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <a
            href="/api/v1/memories/export"
            className="btn btn-secondary btn-sm"
            style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <Download size={13} /> 备份 JSON
          </a>
          {canEdit && (
            <button
              className="btn btn-secondary btn-sm"
              disabled={consolidating}
              onClick={handleRunConsolidate}
            >
              <Clock size={13} /> {consolidating ? '整理中…' : '立即整理'}
            </button>
          )}
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => {
              void loadOverview(days);
              if (subMode === 'memories') void loadMemories();
              else void loadArchives();
            }}
          >
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      </div>

      {/* 区块 1：记忆活动四指标卡（7 天 / 30 天切换，1:1 对标 Magpie 截图） */}
      <div className="card" style={{ padding: '18px 22px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ fontWeight: 650, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>记忆活动</span>
            {stats && (
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>
                使用中 {stats.activeTotal} · 待确认候选 {stats.candidateTotal} · 置顶保护 {stats.pinnedTotal} · 已建向量 {stats.embeddedTotal}
              </span>
            )}
          </div>
          <div
            style={{
              display: 'inline-flex',
              border: '1px solid var(--border)',
              borderRadius: 8,
              overflow: 'hidden',
              background: '#f8fafc',
            }}
          >
            {([7, 30] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                style={{
                  border: 'none',
                  padding: '4px 12px',
                  fontSize: 12,
                  fontWeight: days === d ? 600 : 400,
                  cursor: 'pointer',
                  background: days === d ? '#ffffff' : 'transparent',
                  color: days === d ? 'var(--text-main)' : 'var(--text-muted)',
                  boxShadow: days === d ? '0 1px 2px rgba(0,0,0,0.06)' : 'none',
                }}
              >
                {d} 天
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 14,
          }}
        >
          <div style={{ padding: '10px 12px', borderBottom: '2px solid #e2e8f0' }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>创建率</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
              {stats ? `${stats.createdPerDay}` : '0'}
              <span style={{ fontSize: 12.5, fontWeight: 500, marginLeft: 4, color: 'var(--text-muted)' }}>条/天</span>
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
              新加的 {stats?.createdCount ?? 0} 个
            </div>
          </div>

          <div style={{ padding: '10px 12px', borderBottom: '2px solid #e2e8f0' }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>召回率</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
              {stats && stats.totalQcCount > 0 ? `${stats.recallRate}%` : '—'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
              {stats && stats.recallHits > 0
                ? `累计命中 ${stats.recallHits} 次（覆盖 ${stats.recallQcCount}/${stats.totalQcCount} 场）`
                : '还没有召回命中'}
            </div>
          </div>

          <div style={{ padding: '10px 12px', borderBottom: '2px solid #e2e8f0' }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>更新率</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
              {stats && stats.updatedCount > 0 ? `${stats.updateRate}%` : '—'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
              更新/印证转正 {stats?.updatedCount ?? 0} 次
            </div>
          </div>

          <div style={{ padding: '10px 12px', borderBottom: '2px solid #e2e8f0' }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>清洗率</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
              {stats && stats.cleanedCount > 0 ? `${stats.cleanRate}%` : '—'}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
              合并与归档清洗 {stats?.cleanedCount ?? 0} 条
            </div>
          </div>
        </div>

        {/* OpenSearch 归档引擎状态条 */}
        {osStatus && (
          <div
            style={{
              marginTop: 14,
              padding: '8px 12px',
              borderRadius: 8,
              background: osStatus.reachable ? '#ecfdf5' : '#fffbeb',
              border: `1px solid ${osStatus.reachable ? '#a7f3d0' : '#fde68a'}`,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: osStatus.reachable ? '#065f46' : '#92400e' }}>
              <Database size={14} />
              <strong>历史会议全文归档引擎：</strong>
              <span>{osStatus.message}</span>
            </div>
            <div style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>
              已归档 {stats?.archivedMeetingsTotal ?? 0} 场 · 可召回 {stats?.recallableMeetingsTotal ?? 0} 场 · 局部遮蔽切片 {stats?.maskedChunksTotal ?? 0} 个
            </div>
          </div>
        )}
      </div>

      {/* 区块 2：5 个核心机制开关（对齐 Magpie 4 开关 + AI 三态语义门控） */}
      {config && (
        <div className="card" style={{ padding: '6px 20px' }}>
          {/* 开关 1：写入 Agent 的指令 */}
          <div style={{ padding: '14px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <FileText size={18} color="#475569" style={{ marginTop: 2 }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>写入 Agent 的指令</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    质检前按三层作用域动态召回 Top {config.injectTopK} 条记忆注入提示词（当前已开启 {activeInjectCount}/4 个 Agent 席位）
                  </div>
                </div>
              </div>
              <input
                type="checkbox"
                checked={config.injectEnabled}
                disabled={!canEdit || savingCfg}
                onChange={(e) =>
                  persistConfig({ ...config, injectEnabled: e.target.checked }, e.target.checked ? '已开启记忆注入 Agent 指令' : '已关闭记忆注入')
                }
                style={{ width: 18, height: 18, cursor: canEdit ? 'pointer' : 'not-allowed' }}
              />
            </div>
            {config.injectEnabled && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, marginLeft: 30, flexWrap: 'wrap' }}>
                {AGENT_CHIPS.map((ag) => {
                  const on = config.injectAgents?.[ag.key] !== false;
                  return (
                    <button
                      key={ag.key}
                      disabled={!canEdit || savingCfg}
                      onClick={() =>
                        persistConfig(
                          {
                            ...config,
                            injectAgents: { ...(config.injectAgents || {}), [ag.key]: !on },
                          },
                          `${ag.label} 记忆注入已${!on ? '开启' : '关闭'}`
                        )
                      }
                      style={{
                        border: `1px solid ${on ? '#2563eb' : '#cbd5e1'}`,
                        background: on ? '#eff6ff' : '#f8fafc',
                        color: on ? '#1d4ed8' : '#64748b',
                        borderRadius: 999,
                        padding: '3px 10px',
                        fontSize: 11.5,
                        cursor: canEdit ? 'pointer' : 'not-allowed',
                      }}
                    >
                      {on ? '✓ ' : ''}
                      {ag.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 开关 2：从会议质检中学习 */}
          <div style={{ padding: '14px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <Sparkles size={18} color="#475569" style={{ marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>从会议质检中学习</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  质检完成后异步提炼业务事实与项目黑话进入候选池。你点「保留」的，或另 {config.corroborationThreshold} 场会议也印证提到的，Agent 才会用到。
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.autoLearnEnabled}
              disabled={!canEdit || savingCfg}
              onChange={(e) =>
                persistConfig({ ...config, autoLearnEnabled: e.target.checked }, e.target.checked ? '已开启从会议质检中自动学习' : '已关闭自动学习')
              }
              style={{ width: 18, height: 18, cursor: canEdit ? 'pointer' : 'not-allowed' }}
            />
          </div>

          {/* 开关 3：每晚整理 */}
          <div style={{ padding: '14px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <Clock size={18} color="#475569" style={{ marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>每晚整理（每日 {String(config.consolidateHour).padStart(2, '0')}:00）</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  合并重复记忆，归档超 {config.archiveInactiveDays} 天零召回记忆，并滚动清理超 {config.eventRetainDays} 天旧日志。人工写入、申诉改判和置顶的永久保持不变。
                  {config.lastConsolidatedAt && (
                    <span style={{ display: 'block', marginTop: 2, color: '#0369a1' }}>
                      上次整理（{config.lastConsolidatedAt}）：{config.lastConsolidateSummary}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.nightlyConsolidateEnabled}
              disabled={!canEdit || savingCfg}
              onChange={(e) =>
                persistConfig({ ...config, nightlyConsolidateEnabled: e.target.checked }, e.target.checked ? '已开启每晚定时整理' : '已关闭每晚定时整理')
              }
              style={{ width: 18, height: 18, cursor: canEdit ? 'pointer' : 'not-allowed' }}
            />
          </div>

          {/* 开关 4：按意思搜索 */}
          <div style={{ padding: '14px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <Search size={18} color="#475569" style={{ marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>按意思搜索（语义向量混合检索）</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  复用 OpenAI 协议 <code>/v1/embeddings</code>（当前模型：<code>{config.embeddingModel}</code>，{config.embeddingDims} 维），同时赋能 PG 记忆余弦精排与 OpenSearch 历史会议 k-NN 检索。
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {canEdit && config.semanticSearchEnabled && (
                <button className="btn btn-secondary btn-sm" disabled={backfillingEmb} onClick={handleBackfillEmb}>
                  {backfillingEmb ? '回填中…' : '回填记忆向量'}
                </button>
              )}
              <input
                type="checkbox"
                checked={config.semanticSearchEnabled}
                disabled={!canEdit || savingCfg}
                onChange={(e) =>
                  persistConfig({ ...config, semanticSearchEnabled: e.target.checked }, e.target.checked ? '已开启按意思搜索（向量语义召回）' : '已切换为轻量词法混合召回')
                }
                style={{ width: 18, height: 18, cursor: canEdit ? 'pointer' : 'not-allowed' }}
              />
            </div>
          </div>

          {/* 开关 5：AI 三态语义安全门控 */}
          <div style={{ padding: '14px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
              <Shield size={18} color="#475569" style={{ marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>AI 三态语义安全门控 + 切片级局部遮蔽</div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  标题正常但正文偶发命中敏感词时，用快模型审阅前后 200 字窗口区分「误报放行 / 局部遮蔽涉密切片 / 整场涉密拦截」，防误杀部门周会且防跨会泄密。
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.aiSensitiveGateEnabled}
              disabled={!canEdit || savingCfg}
              onChange={(e) =>
                persistConfig({ ...config, aiSensitiveGateEnabled: e.target.checked }, e.target.checked ? '已开启 AI 三态语义门控' : '已切换为纯规则敏感词门控')
              }
              style={{ width: 18, height: 18, cursor: canEdit ? 'pointer' : 'not-allowed' }}
            />
          </div>
        </div>
      )}

      {/* 高级配置折叠区 */}
      {config && (
        <div className="card" style={{ padding: '12px 20px' }}>
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 13.5,
              fontWeight: 600,
              color: 'var(--text-main)',
            }}
          >
            {showAdvanced ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            <span>高级参数（模型绑定 / 印证阈值 / OpenSearch 协作隔离与 Rerank）</span>
          </button>

          {showAdvanced && (
            <div style={{ marginTop: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              <div>
                <label className="form-label">自动学习 / 门控复核供应商</label>
                <select
                  className="form-input"
                  value={config.learnProviderId}
                  disabled={!canEdit}
                  onChange={(e) => setConfig({ ...config, learnProviderId: e.target.value })}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                  {!providers.some((p) => p.id === config.learnProviderId) && (
                    <option value={config.learnProviderId}>{config.learnProviderId}</option>
                  )}
                </select>
              </div>
              <div>
                <label className="form-label">自动学习 / 整理 / 门控快模型</label>
                <input
                  className="form-input"
                  value={config.learnModel}
                  disabled={!canEdit}
                  onChange={(e) => setConfig({ ...config, learnModel: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Embedding 供应商</label>
                <select
                  className="form-input"
                  value={config.embeddingProviderId}
                  disabled={!canEdit}
                  onChange={(e) => setConfig({ ...config, embeddingProviderId: e.target.value })}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Embedding 模型名 & 维度</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="form-input"
                    value={config.embeddingModel}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, embeddingModel: e.target.value })}
                    placeholder="text-embedding-v3"
                  />
                  <input
                    type="number"
                    className="form-input"
                    style={{ width: 84 }}
                    value={config.embeddingDims}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, embeddingDims: Number(e.target.value) || 1024 })}
                  />
                </div>
              </div>
              <div>
                <label className="form-label">单次注入 Top-K / 字符预算</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="number"
                    className="form-input"
                    value={config.injectTopK}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, injectTopK: Number(e.target.value) || 6 })}
                  />
                  <input
                    type="number"
                    className="form-input"
                    value={config.injectMaxChars}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, injectMaxChars: Number(e.target.value) || 1400 })}
                  />
                </div>
              </div>
              <div>
                <label className="form-label">候选自动转正印证次数</label>
                <input
                  type="number"
                  className="form-input"
                  min={1}
                  max={10}
                  value={config.corroborationThreshold}
                  disabled={!canEdit}
                  onChange={(e) => setConfig({ ...config, corroborationThreshold: Number(e.target.value) || 2 })}
                />
              </div>
              <div>
                <label className="form-label">历史会议召回 Top 场次 / 时间衰减(天)</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="number"
                    className="form-input"
                    value={config.archiveTopMeetings}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, archiveTopMeetings: Number(e.target.value) || 3 })}
                  />
                  <input
                    type="number"
                    className="form-input"
                    value={config.archiveTimeDecayDays}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, archiveTimeDecayDays: Number(e.target.value) || 90 })}
                  />
                </div>
              </div>
              <div>
                <label className="form-label">跨部门防串台最小共同参会人 / 重叠比</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="number"
                    className="form-input"
                    value={config.archiveMinOverlapHumans}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, archiveMinOverlapHumans: Number(e.target.value) || 2 })}
                  />
                  <input
                    type="number"
                    step="0.05"
                    className="form-input"
                    value={config.archiveMinOverlapRatio}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, archiveMinOverlapRatio: Number(e.target.value) || 0.3 })}
                  />
                </div>
              </div>
              <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingTop: 6 }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={config.archiveRecallEnabled}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, archiveRecallEnabled: e.target.checked })}
                  />
                  启用质检时按语义召回相关历史会议（OpenSearch Hybrid / PG 降级）
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={config.rerankEnabled}
                    disabled={!canEdit}
                    onChange={(e) => setConfig({ ...config, rerankEnabled: e.target.checked })}
                  />
                  启用 Rerank 精排（模型：{config.rerankModel}）
                </label>
                {canEdit && (
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={savingCfg}
                    onClick={() => persistConfig(config, '高级参数已保存并实时热生效')}
                  >
                    <Save size={13} /> {savingCfg ? '保存中…' : '保存高级参数'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 子视图切换：精炼记忆库 vs OpenSearch 历史会议全文归档与试搜 */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className={`btn btn-sm ${subMode === 'memories' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubMode('memories')}
        >
          <Brain size={14} /> 精炼记忆库（{stats?.activeTotal ?? 0} 使用中 / {stats?.candidateTotal ?? 0} 待确认）
        </button>
        <button
          className={`btn btn-sm ${subMode === 'archive' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setSubMode('archive')}
        >
          <Database size={14} /> 历史会议全文归档与语义试搜（{stats?.archivedMeetingsTotal ?? 0} 场）
        </button>
      </div>

      {/* 子视图 A：精炼记忆库 */}
      {subMode === 'memories' && (
        <div className="card" style={{ padding: '16px 20px' }}>
          {/* 搜索与筛选工具条（对标 Magpie 截图） */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ position: 'relative', flex: '1 1 220px' }}>
              <input
                className="form-input"
                placeholder="搜索记忆标题、内容、标签、部门…"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadMemories();
                }}
              />
            </div>
            <select
              className="form-input"
              style={{ width: 130 }}
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
            >
              <option value="all">全部类型</option>
              <option value="rule">口径规则</option>
              <option value="preference">治理偏好</option>
              <option value="fact">业务事实/黑话</option>
              <option value="episode">历史共识/未决</option>
            </select>
            <select
              className="form-input"
              style={{ width: 120 }}
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value)}
            >
              <option value="all">全部作用域</option>
              <option value="global">全企业</option>
              <option value="dept">本部门</option>
              <option value="topic">同议题</option>
            </select>
            <div
              style={{
                display: 'inline-flex',
                border: '1px solid var(--border)',
                borderRadius: 8,
                overflow: 'hidden',
                background: '#f8fafc',
              }}
            >
              {[
                { key: 'active', label: `使用中` },
                { key: 'candidate', label: `待确认 (${stats?.candidateTotal ?? 0})` },
                { key: 'archived', label: `已归档` },
              ].map((st) => (
                <button
                  key={st.key}
                  onClick={() => setStatusFilter(st.key as 'active' | 'candidate' | 'archived')}
                  style={{
                    border: 'none',
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: statusFilter === st.key ? 600 : 400,
                    cursor: 'pointer',
                    background: statusFilter === st.key ? '#ffffff' : 'transparent',
                    color: statusFilter === st.key ? 'var(--text-main)' : 'var(--text-muted)',
                  }}
                >
                  {st.label}
                </button>
              ))}
            </div>
            {canEdit && (
              <button className="btn btn-primary btn-sm" onClick={openCreateForm}>
                <Plus size={14} /> 添加
              </button>
            )}
          </div>

          {/* 新增 / 编辑内联表单 */}
          {showEditor && canEdit && (
            <div
              style={{
                marginBottom: 16,
                padding: 14,
                borderRadius: 10,
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontWeight: 650, fontSize: 13.5 }}>
                {editingId ? '编辑 Agent 记忆' : '手动添加 Agent 记忆（直接生效，永久受每晚整理保护）'}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                <div>
                  <label className="form-label">记忆类型</label>
                  <select className="form-input" value={formKind} onChange={(e) => setFormKind(e.target.value as AgentMemory['kind'])}>
                    <option value="rule">口径规则（rule）</option>
                    <option value="preference">治理偏好（preference）</option>
                    <option value="fact">业务事实/黑话（fact）</option>
                    <option value="episode">历史共识/未决（episode）</option>
                  </select>
                </div>
                <div>
                  <label className="form-label">作用域隔离</label>
                  <select className="form-input" value={formScope} onChange={(e) => setFormScope(e.target.value as AgentMemory['scope'])}>
                    <option value="global">全企业共享（global）</option>
                    <option value="dept">指定部门隔离（dept）</option>
                    <option value="topic">同关联事项隔离（topic）</option>
                  </select>
                </div>
                {formScope === 'dept' && (
                  <div>
                    <label className="form-label">归属部门</label>
                    <input className="form-input" placeholder="如：跨境电商部" value={formDept} onChange={(e) => setFormDept(e.target.value)} />
                  </div>
                )}
                {formScope === 'topic' && (
                  <div>
                    <label className="form-label">关联事项</label>
                    <input className="form-input" placeholder="如：北美仓备货专项" value={formTopic} onChange={(e) => setFormTopic(e.target.value)} />
                  </div>
                )}
                <div>
                  <label className="form-label">记忆标题（选填）</label>
                  <input className="form-input" placeholder="精炼概括，如：SKU 排期评审豁免口径" value={formTitle} onChange={(e) => setFormTitle(e.target.value)} />
                </div>
              </div>
              <div>
                <label className="form-label">记忆正文（独立完整的一条事实或规则指令）</label>
                <textarea
                  className="form-input"
                  rows={3}
                  placeholder="例如：跨境运营周会中提到的 FBA 断货预警指亚马逊美国仓可售天数低于 21 天；此类例会若为纯数据同步，不因缺少拍板决议而扣决议分。"
                  value={formContent}
                  onChange={(e) => setFormContent(e.target.value)}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="form-label">保留依据 / 背景说明（选填）</label>
                  <input className="form-input" placeholder="为什么这条规则/事实成立" value={formWhy} onChange={(e) => setFormWhy(e.target.value)} />
                </div>
                <div>
                  <label className="form-label">检索标签（逗号分隔）</label>
                  <input className="form-input" placeholder="如：跨境, FBA, 周会, 口径" value={formTags} onChange={(e) => setFormTags(e.target.value)} />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
                  <input type="checkbox" checked={formPinned} onChange={(e) => setFormPinned(e.target.checked)} />
                  置顶保护（召回加权，且每晚整理永不合并或归档）
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setShowEditor(false)}>
                    取消
                  </button>
                  <button className="btn btn-primary btn-sm" disabled={savingMem} onClick={handleSaveMemory}>
                    <Save size={13} /> {savingMem ? '保存中…' : '保存并生效'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 记忆列表 */}
          {loading ? (
            <div style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>正在加载记忆库…</div>
          ) : memories.length === 0 ? (
            <div
              style={{
                padding: '32px 16px',
                textAlign: 'center',
                color: 'var(--text-muted)',
                fontSize: 13,
                border: '1px dashed var(--border)',
                borderRadius: 10,
              }}
            >
              {statusFilter === 'candidate'
                ? '暂无待确认候选记忆。开启「从会议质检中学习」后，新提炼的事实会先进入这里等待你保留或二次印证转正。'
                : statusFilter === 'archived'
                ? '暂无已归档记忆。'
                : '还没有记忆。点击右上角「+ 添加」录入企业口径/业务黑话，或在申诉改判、质检后自动沉淀。'}
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {memories.map((m) => {
                const km = KIND_META[m.kind] || KIND_META.fact;
                const sm = SCOPE_META[m.scope] || SCOPE_META.global;
                return (
                  <div
                    key={m.id}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 10,
                      border: `1px solid ${m.pinned ? '#93c5fd' : 'var(--border)'}`,
                      background: m.pinned ? '#f8fbff' : '#ffffff',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {m.pinned && (
                          <span className="tag tag-blue" style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Pin size={10} /> 置顶保护
                          </span>
                        )}
                        <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 7px', borderRadius: 999, color: km.color, background: km.bg }}>
                          {km.label}
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 600, color: sm.color }}>
                          [{sm.label}
                          {m.scope === 'dept' && m.deptName ? ` · ${m.deptName}` : ''}
                          {m.scope === 'topic' && m.topicLabel ? ` · ${m.topicLabel}` : ''}]
                        </span>
                        <strong style={{ fontSize: 13.5 }}>{m.title}</strong>
                      </div>

                      {canEdit && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {m.status === 'candidate' && (
                            <button
                              className="btn btn-primary btn-sm"
                              onClick={async () => {
                                await api.promoteMemory(m.id);
                                onToast('已保留并转正为生效记忆');
                                await Promise.all([loadMemories(), loadOverview(days)]);
                              }}
                            >
                              <CheckCircle2 size={12} /> 保留转正
                            </button>
                          )}
                          {m.status === 'archived' && (
                            <button
                              className="btn btn-primary btn-sm"
                              onClick={async () => {
                                await api.restoreMemory(m.id);
                                onToast('记忆已恢复使用');
                                await Promise.all([loadMemories(), loadOverview(days)]);
                              }}
                            >
                              <RotateCcw size={12} /> 恢复
                            </button>
                          )}
                          {m.status !== 'archived' && (
                            <button
                              className="btn btn-secondary btn-sm"
                              title={m.pinned ? '取消置顶' : '置顶保护'}
                              onClick={async () => {
                                await api.togglePinMemory(m.id, !m.pinned);
                                onToast(m.pinned ? '已取消置顶' : '已置顶保护');
                                await loadMemories();
                              }}
                            >
                              <Pin size={12} />
                            </button>
                          )}
                          {m.scope !== 'global' && m.status !== 'archived' && (
                            <button
                              className="btn btn-secondary btn-sm"
                              title="提升为全企业共享（global）"
                              onClick={async () => {
                                await api.promoteMemoryGlobal(m.id);
                                onToast('已提升为全企业共享记忆');
                                await loadMemories();
                              }}
                            >
                              <Globe size={12} /> 升全企业
                            </button>
                          )}
                          <button className="btn btn-secondary btn-sm" onClick={() => openEditForm(m)}>
                            编辑
                          </button>
                          {m.status !== 'archived' ? (
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={async () => {
                                await api.archiveMemory(m.id);
                                onToast('已移入归档');
                                await Promise.all([loadMemories(), loadOverview(days)]);
                              }}
                            >
                              <Archive size={12} />
                            </button>
                          ) : (
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ color: '#dc2626' }}
                              onClick={async () => {
                                await api.deleteMemory(m.id);
                                onToast('记忆已彻底删除');
                                await Promise.all([loadMemories(), loadOverview(days)]);
                              }}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div style={{ fontSize: 13, color: 'var(--text-main)', marginTop: 8, lineHeight: 1.6 }}>
                      {m.content}
                    </div>
                    {m.why && (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                        依据：{m.why}
                      </div>
                    )}
                    {m.archiveReason && m.status === 'archived' && (
                      <div style={{ fontSize: 12, color: '#b45309', marginTop: 4 }}>
                        归档原因：{m.archiveReason}
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 11.5, color: 'var(--text-muted)' }}>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span>来源：{SOURCE_META[m.source] || m.source}</span>
                        <span>· 印证 {m.evidenceCount} 次</span>
                        <span>· 累计召回 {m.recallCount} 次</span>
                        {m.hasEmbedding && <span style={{ color: '#059669' }}>· 已建语义向量</span>}
                        {(m.tags || []).map((t) => (
                          <span key={t} style={{ background: '#f1f5f9', padding: '1px 6px', borderRadius: 4 }}>
                            #{t}
                          </span>
                        ))}
                      </div>
                      <span>更新于 {m.updatedAt}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 子视图 B：OpenSearch 历史会议全文归档与语义试搜 */}
      {subMode === 'archive' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* 语义试搜面板 */}
          <div className="card" style={{ padding: '16px 20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontWeight: 650, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Search size={15} color="var(--primary)" />
                <span>按语义试搜「相关历史会议」（模拟质检前置召回）</span>
              </div>
              {canEdit && (
                <button className="btn btn-secondary btn-sm" disabled={backfillingArchive} onClick={handleBackfillArchive}>
                  <Database size={13} /> {backfillingArchive ? '回填归档中…' : '回填存量历史会议入库'}
                </button>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="form-input"
                style={{ flex: '2 1 280px' }}
                placeholder="输入业务主题或问题，例如：北美海外仓断货预警、跨境支付网关容灾方案…"
                value={archiveSearchQ}
                onChange={(e) => setArchiveSearchQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSearchArchive();
                }}
              />
              <input
                className="form-input"
                style={{ flex: '1 1 140px' }}
                placeholder="限定部门（留空全局试搜）"
                value={archiveSearchDept}
                onChange={(e) => setArchiveSearchDept(e.target.value)}
              />
              <button className="btn btn-primary btn-sm" disabled={searchingArchive} onClick={handleSearchArchive}>
                {searchingArchive ? '检索中…' : '混合检索试搜'}
              </button>
            </div>

            {archiveSearchMeta && (
              <div style={{ marginTop: 10, fontSize: 12, color: 'var(--text-muted)' }}>
                检索耗时 <strong>{archiveSearchMeta.latencyMs} ms</strong> · 召回 {archiveHits.length} 场相关历史会议 ·{' '}
                {archiveSearchMeta.usedVector ? '已启用向量 + 中文 BM25 RRF 混合排序' : '当前走中文词法/BM25 排序（自动过滤全部保密会与涉密切片）'}
              </div>
            )}

            {archiveHits.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
                {archiveHits.map((h) => (
                  <div
                    key={h.meetingId}
                    style={{
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: '1px solid #bfdbfe',
                      background: '#f8fbff',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                        {h.meetingDate} 《{h.title}》
                        <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 8 }}>
                          {h.deptName || '默认部门'} · {h.matchReason}
                        </span>
                      </div>
                      <span className="tag tag-blue" style={{ fontSize: 11 }}>
                        {h.sourceEngine} · 相关度 {h.score}
                      </span>
                    </div>
                    {h.summaryText && (
                      <div style={{ fontSize: 12.5, marginTop: 6, color: 'var(--text-main)' }}>
                        摘要：{h.summaryText}
                      </div>
                    )}
                    {h.matchedSnippets && h.matchedSnippets.length > 0 && (
                      <div style={{ fontSize: 12, marginTop: 4, color: '#334155', background: '#ffffff', padding: '6px 8px', borderRadius: 6, border: '1px solid #e2e8f0' }}>
                        命中片段：{h.matchedSnippets.join(' / ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 历史归档清单与一键封存 */}
          <div className="card" style={{ padding: '16px 20px' }}>
            <div style={{ fontWeight: 650, fontSize: 14, marginBottom: 12 }}>
              已归档会议台账（支持一键封存 / 解除封存，双写 PG 与 OpenSearch）
            </div>
            {archiveList.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
                暂无已归档会议记录。点击上方「回填存量历史会议入库」或等待下次会议质检完成后自动归档。
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-muted)' }}>
                      <th style={{ padding: '8px 6px' }}>日期 / 会议主题</th>
                      <th style={{ padding: '8px 6px' }}>部门 / 事项</th>
                      <th style={{ padding: '8px 6px' }}>切片 / 局部遮蔽</th>
                      <th style={{ padding: '8px 6px' }}>安全分级 & 召回状态</th>
                      <th style={{ padding: '8px 6px' }}>OpenSearch</th>
                      {canEdit && <th style={{ padding: '8px 6px', textAlign: 'right' }}>操作</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {archiveList.map((m) => (
                      <tr key={m.meetingId} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 6px' }}>
                          <div style={{ fontWeight: 600 }}>{m.title}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                            {m.meetingDate} {m.meetingNo ? `· 会议号 ${m.meetingNo}` : ''}
                          </div>
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          <div>{m.deptName || '—'}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{m.topicLabel || '无'}</div>
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          <span>{m.chunkCount} 切片</span>
                          {m.maskedChunkCount > 0 && (
                            <span className="tag tag-amber" style={{ marginLeft: 6, fontSize: 10.5 }}>
                              遮蔽 {m.maskedChunkCount}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          <span className={`tag ${m.recallAllowed ? 'tag-green' : 'tag-red'}`} style={{ fontSize: 11 }}>
                            {m.recallAllowed ? '允许 AI 召回' : '已封存（禁召回）'}
                          </span>
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            {m.sensitivityLevel}
                            {m.sensitivityReason ? ` · ${m.sensitivityReason.slice(0, 28)}` : ''}
                          </div>
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          <span style={{ color: m.openSearchSynced ? '#059669' : '#d97706', fontSize: 11.5 }}>
                            {m.openSearchSynced ? '已同步索引' : '仅 PG 降级'}
                          </span>
                        </td>
                        {canEdit && (
                          <td style={{ padding: '10px 6px', textAlign: 'right' }}>
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={async () => {
                                await api.toggleArchiveRecall(m.meetingId, !m.recallAllowed);
                                onToast(m.recallAllowed ? '已封存该会议（PG 与 OpenSearch 已实时禁止 AI 召回）' : '已解除封存，恢复 AI 语义召回');
                                await Promise.all([loadArchives(), loadOverview(days)]);
                              }}
                            >
                              {m.recallAllowed ? (
                                <>
                                  <Lock size={12} /> 禁止召回
                                </>
                              ) : (
                                <>
                                  <Unlock size={12} /> 恢复召回
                                </>
                              )}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
