import React, { useState } from 'react';
import {
  BookOpen,
  Bot,
  CheckCircle2,
  Download,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AgentBinding,
  AgentBindingsConfig,
  AgentTrainingSample,
  api,
  ModelProvider,
} from '../services/api';

interface AIAgentsCenterProps {
  canEdit: boolean;
  providers: ModelProvider[];
  agentBindings: AgentBindingsConfig | null;
  trainingSamples: AgentTrainingSample[];
  onReloadAll: () => Promise<void>;
  onSaveAgentBindings: (next: AgentBindingsConfig) => Promise<void>;
  onToast: (msg: string) => void;
}

const AGENT_ORDER: { key: 'primary' | 'judge1' | 'judge2' | 'judge3'; accent: string; bg: string }[] = [
  { key: 'primary', accent: '#2563eb', bg: '#eff6ff' },
  { key: 'judge1', accent: '#d97706', bg: '#fffbeb' },
  { key: 'judge2', accent: '#d97706', bg: '#fffbeb' },
  { key: 'judge3', accent: '#7c3aed', bg: '#f5f3ff' },
];

export const AIAgentsCenter: React.FC<AIAgentsCenterProps> = ({
  canEdit,
  providers,
  agentBindings,
  trainingSamples,
  onReloadAll,
  onSaveAgentBindings,
  onToast,
}) => {
  // 1. 供应商新增/编辑表单
  const [editingProvId, setEditingProvId] = useState<string>('');
  const [provName, setProvName] = useState('');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provApiKey, setProvApiKey] = useState('');
  const [provModelsText, setProvModelsText] = useState('');
  const [testingProv, setTestingProv] = useState(false);
  const [testResultMsg, setTestResultMsg] = useState('');
  const [savingProv, setSavingProv] = useState(false);

  // 2. 四 Agent 绑定草稿
  const [draftAgents, setDraftAgents] = useState<AgentBindingsConfig | null>(agentBindings);
  const [agentsDirty, setAgentsDirty] = useState(false);
  const [savingAgents, setSavingAgents] = useState(false);

  React.useEffect(() => {
    if (agentBindings && !agentsDirty) {
      setDraftAgents(agentBindings);
    }
  }, [agentBindings, agentsDirty]);

  // 3. 训练样本新增表单
  const [sampleType, setSampleType] = useState<'benchmark' | 'correction'>('benchmark');
  const [sampleTitle, setSampleTitle] = useState('');
  const [sampleMType, setSampleMType] = useState('评审会');
  const [sampleTotal, setSampleTotal] = useState<number>(26);
  const [sampleGrade, setSampleGrade] = useState('优秀');
  const [sampleExcerpt, setSampleExcerpt] = useState('');
  const [sampleLesson, setSampleLesson] = useState('');
  const [savingSample, setSavingSample] = useState(false);

  const resetProvForm = () => {
    setEditingProvId('');
    setProvName('');
    setProvBaseUrl('');
    setProvApiKey('');
    setProvModelsText('');
    setTestResultMsg('');
  };

  const startEditProvider = (p: ModelProvider) => {
    setEditingProvId(p.id);
    setProvName(p.name);
    setProvBaseUrl(p.baseUrl || '');
    setProvApiKey('');
    setProvModelsText((p.models || []).join(', '));
    setTestResultMsg('');
  };

  const handleTestProvider = async () => {
    if (!editingProvId && !provBaseUrl.trim()) {
      onToast('请先填写 OpenAI 兼容 Base URL（如 https://api.openai.com/v1）');
      return;
    }
    setTestingProv(true);
    setTestResultMsg('');
    try {
      const res = await api.testAIProvider({
        providerId: editingProvId || undefined,
        baseUrl: provBaseUrl.trim(),
        apiKey: provApiKey.trim(),
      });
      setTestResultMsg(res.message);
      if (res.ok && res.models && res.models.length > 0) {
        const existing = provModelsText
          .split(/[\n,，]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const merged = Array.from(new Set([...existing, ...res.models.slice(0, 20)]));
        setProvModelsText(merged.join(', '));
        onToast(res.message);
      } else if (!res.ok) {
        onToast(res.message);
      }
    } catch (e) {
      const msg = `测试失败：${e instanceof Error ? e.message : String(e)}`;
      setTestResultMsg(msg);
      onToast(msg);
    } finally {
      setTestingProv(false);
    }
  };

  const handleSaveProvider = async () => {
    if (!provName.trim()) {
      onToast('请填写供应商名称');
      return;
    }
    if (editingProvId !== 'default_cluster' && !provBaseUrl.trim()) {
      onToast('请填写 OpenAI 兼容 Base URL');
      return;
    }
    const models = provModelsText
      .split(/[\n,，]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setSavingProv(true);
    try {
      const payload: Partial<ModelProvider> = {
        name: provName.trim(),
        format: 'openai',
        baseUrl: provBaseUrl.trim(),
        apiKey: provApiKey.trim(),
        models,
        enabled: true,
      };
      if (editingProvId) {
        await api.updateAIProvider(editingProvId, payload);
        onToast(`供应商「${provName.trim()}」已更新并持久化`);
      } else {
        await api.createAIProvider(payload);
        onToast(`已新增 OpenAI 兼容供应商「${provName.trim()}」`);
      }
      resetProvForm();
      await onReloadAll();
    } catch (e) {
      onToast(`保存供应商失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingProv(false);
    }
  };

  const handleDeleteProvider = async (p: ModelProvider) => {
    if (p.isDefault || p.id === 'default_cluster') return;
    try {
      await api.deleteAIProvider(p.id);
      onToast(`已删除供应商「${p.name}」`);
      if (editingProvId === p.id) resetProvForm();
      await onReloadAll();
    } catch (e) {
      onToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const patchAgent = (agentKey: string, patch: Partial<AgentBinding>) => {
    setDraftAgents((prev) => {
      if (!prev || !prev.agents[agentKey]) return prev;
      return {
        ...prev,
        agents: {
          ...prev.agents,
          [agentKey]: { ...prev.agents[agentKey], ...patch },
        },
      };
    });
    setAgentsDirty(true);
  };

  const handleSaveAllAgents = async () => {
    if (!draftAgents) return;
    setSavingAgents(true);
    try {
      await onSaveAgentBindings(draftAgents);
      setAgentsDirty(false);
    } finally {
      setSavingAgents(false);
    }
  };

  const handleCreateSample = async () => {
    if (!sampleTitle.trim() || !sampleLesson.trim()) {
      onToast('请填写样本标题与核心调教口径');
      return;
    }
    setSavingSample(true);
    try {
      await api.createTrainingSample({
        sampleType,
        title: sampleTitle.trim(),
        meetingType: sampleMType,
        expectedTotal: sampleTotal,
        expectedGrade: sampleGrade,
        transcriptExcerpt: sampleExcerpt.trim(),
        lesson: sampleLesson.trim(),
        targetAgents: ['all'],
        enabled: true,
      });
      setSampleTitle('');
      setSampleExcerpt('');
      setSampleLesson('');
      onToast('已写入 Agent 企业训练样本库，下一场会议自动生效！');
      await onReloadAll();
    } catch (e) {
      onToast(`添加样本失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSavingSample(false);
    }
  };

  const handleToggleSample = async (s: AgentTrainingSample) => {
    try {
      await api.updateTrainingSample(s.id, { ...s, enabled: !s.enabled });
      onToast(`${s.enabled ? '已停用' : '已启用'}训练样本「${s.title}」`);
      await onReloadAll();
    } catch (e) {
      onToast(`操作失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleDeleteSample = async (s: AgentTrainingSample) => {
    try {
      await api.deleteTrainingSample(s.id);
      onToast(`已删除训练样本「${s.title}」`);
      await onReloadAll();
    } catch (e) {
      onToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const enabledSampleCnt = trainingSamples.filter((s) => s.enabled).length;
  const correctionCnt = trainingSamples.filter((s) => s.sampleType === 'correction').length;
  const benchmarkCnt = trainingSamples.filter((s) => s.sampleType === 'benchmark').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* 区块 1：OpenAI 格式模型供应商配置 */}
      <div className="card card-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14.5, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Plug size={16} color="var(--primary)" /> 模型供应商接入配置（统一支持 OpenAI 兼容协议）
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
              可接入任意符合 OpenAI Chat Completions 规范的供应商（通义百炼 / DeepSeek / OpenAI / OneAPI / 硅基流动 / 内网 vLLM 等），API Key 脱敏落库
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => void onReloadAll()}>
            <RefreshCw size={13} /> 刷新配置
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 10, marginBottom: 14 }}>
          {providers.map((p) => (
            <div
              key={p.id}
              style={{
                border: editingProvId === p.id ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                borderRadius: 10,
                padding: '10px 12px',
                background: editingProvId === p.id ? '#f5f8ff' : '#fff',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>{p.name}</span>
                <span className="tag tag-green" style={{ fontSize: 10.5 }}>
                  OpenAI 协议
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 4, fontFamily: 'monospace', wordBreak: 'break-all' }}>
                {p.baseUrl || '（使用集群内置 OPENAI_BASE_URL 环境变量）'}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>
                API Key：{p.isDefault && !p.hasApiKey ? '集群内置密钥' : p.apiKeyMask || '未配置'}
              </div>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 7 }}>
                {(p.models || []).slice(0, 8).map((m) => (
                  <span key={m} className="tag tag-gray" style={{ fontSize: 10.5, fontFamily: 'monospace' }}>
                    {m}
                  </span>
                ))}
                {(p.models || []).length > 8 && (
                  <span className="tag tag-gray" style={{ fontSize: 10.5 }}>
                    +{p.models.length - 8}
                  </span>
                )}
              </div>
              {canEdit && (
                <div style={{ display: 'flex', gap: 6, marginTop: 9 }}>
                  <button type="button" className="btn btn-sm" style={{ height: 24, fontSize: 11 }} onClick={() => startEditProvider(p)}>
                    编辑 / 管理模型
                  </button>
                  {!p.isDefault && p.id !== 'default_cluster' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 24, fontSize: 11, color: 'var(--danger)' }}
                      onClick={() => void handleDeleteProvider(p)}
                    >
                      <Trash2 size={11} /> 删除
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {canEdit && (
          <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px dashed #cbd5e1' }}>
            <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{editingProvId ? `编辑供应商（${editingProvId}）` : '新增 OpenAI 格式模型供应商'}</span>
              {editingProvId && (
                <button type="button" className="btn btn-sm" style={{ height: 24, fontSize: 11 }} onClick={resetProvForm}>
                  取消编辑，改为新增
                </button>
              )}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>供应商名称</label>
                <input
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="如：阿里云百炼 / DeepSeek 官方 / 内网 vLLM"
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>OpenAI Base URL</label>
                <input
                  className="input"
                  style={{ width: '100%', fontFamily: 'monospace' }}
                  placeholder="https://api.deepseek.com/v1"
                  disabled={editingProvId === 'default_cluster'}
                  value={provBaseUrl}
                  onChange={(e) => setProvBaseUrl(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>
                  API Key {editingProvId ? '（留空保持原密钥不变）' : ''}
                </label>
                <input
                  type="password"
                  className="input"
                  style={{ width: '100%', fontFamily: 'monospace' }}
                  placeholder="sk-..."
                  disabled={editingProvId === 'default_cluster'}
                  value={provApiKey}
                  onChange={(e) => setProvApiKey(e.target.value)}
                />
              </div>
            </div>
            <div style={{ marginTop: 8 }}>
              <label className="form-label" style={{ fontSize: 11.5 }}>
                可用模型列表（英文逗号分隔；也可点击下方「测试连通」自动探测 `/v1/models`）
              </label>
              <input
                className="input"
                style={{ width: '100%', fontFamily: 'monospace' }}
                placeholder="qwen4-max, deepseek-v4.1-flash-1017, gpt-4o, deepseek-r1"
                value={provModelsText}
                onChange={(e) => setProvModelsText(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" disabled={testingProv} onClick={() => void handleTestProvider()}>
                <Zap size={13} /> {testingProv ? '探测中...' : '测试连通并自动拉取模型'}
              </button>
              <button type="button" className="btn btn-sm btn-primary" disabled={savingProv} onClick={() => void handleSaveProvider()}>
                <Save size={13} /> {savingProv ? '保存中...' : editingProvId ? '保存修改' : '添加供应商'}
              </button>
              {testResultMsg && (
                <span style={{ fontSize: 12, color: testResultMsg.includes('成功') || testResultMsg.includes('在线') ? 'var(--success)' : 'var(--danger)' }}>
                  {testResultMsg}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 区块 2：四大质检 Agent 模型与提示词编排（不约束模型，手动自由切换，热生效） */}
      <div className="card card-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14.5, display: 'flex', alignItems: 'center', gap: 6 }}>
              <Bot size={16} color="#4f46e5" /> 四大质检 Agent 自由模型编排（主检 Agent + 裁判 Agent 1–3）
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
              不约束具体模型：任意 Agent 均可独立绑定不同 OpenAI 供应商与任意可用模型、温度及审查提示词，保存即刻热生效（免重启 K8s Pod）
            </div>
          </div>
          {canEdit && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={savingAgents || !draftAgents || !agentsDirty}
              onClick={() => void handleSaveAllAgents()}
            >
              <Save size={13} /> {savingAgents ? '下发中...' : agentsDirty ? '保存 4 个 Agent 配置（立即生效）*' : '已同步生效'}
            </button>
          )}
        </div>

        {draftAgents && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 12 }}>
            {AGENT_ORDER.map(({ key, accent, bg }) => {
              const ab = draftAgents.agents[key];
              if (!ab) return null;
              const prov = providers.find((p) => p.id === ab.providerId) || providers[0];
              const availModels = prov?.models || [];
              return (
                <div
                  key={key}
                  style={{
                    border: `1px solid ${accent}44`,
                    borderTop: `3px solid ${accent}`,
                    borderRadius: 10,
                    padding: 12,
                    background: '#fff',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--text-1)' }}>{ab.displayName}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{ab.roleTag}</div>
                    </div>
                    <span className="tag" style={{ background: bg, color: accent, fontSize: 11, fontFamily: 'monospace' }}>
                      {ab.model || '未选'}
                    </span>
                  </div>

                  <div>
                    <label className="form-label" style={{ fontSize: 11.5 }}>模型供应商</label>
                    <select
                      className="select"
                      style={{ width: '100%', height: 30, fontSize: 12 }}
                      disabled={!canEdit}
                      value={ab.providerId}
                      onChange={(e) => {
                        const np = providers.find((p) => p.id === e.target.value);
                        patchAgent(key, {
                          providerId: e.target.value,
                          model: np && np.models.length > 0 && !np.models.includes(ab.model) ? np.models[0] : ab.model,
                        });
                      }}
                    >
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="form-label" style={{ fontSize: 11.5 }}>绑定模型（快选或手填任意模型）</label>
                    {availModels.length > 0 && (
                      <select
                        className="select"
                        style={{ width: '100%', height: 28, fontSize: 12, marginBottom: 4 }}
                        disabled={!canEdit}
                        value={availModels.includes(ab.model) ? ab.model : ''}
                        onChange={(e) => {
                          if (e.target.value) patchAgent(key, { model: e.target.value });
                        }}
                      >
                        <option value="">-- 从供应商模型快选 --</option>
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
                      disabled={!canEdit}
                      value={ab.model}
                      onChange={(e) => patchAgent(key, { model: e.target.value })}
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
                      disabled={!canEdit}
                      value={ab.temperature}
                      style={{ width: '100%' }}
                      onChange={(e) => patchAgent(key, { temperature: Number(e.target.value) })}
                    />
                  </div>

                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
                    <span>启用企业标杆与错题本训练</span>
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={ab.enableTraining}
                      onChange={(e) => patchAgent(key, { enableTraining: e.target.checked })}
                    />
                  </label>

                  <div>
                    <label className="form-label" style={{ fontSize: 11.5 }}>角色审查提示词（Persona Prompt）</label>
                    <textarea
                      rows={3}
                      className="textarea"
                      style={{ width: '100%', fontSize: 11.5 }}
                      disabled={!canEdit}
                      value={ab.personaPrompt}
                      onChange={(e) => patchAgent(key, { personaPrompt: e.target.value })}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 区块 3：Agent 企业业务训练中心（黄金标杆库 + 申诉错题本 + JSONL 微调导出） */}
      <div className="card card-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14.5, display: 'flex', alignItems: 'center', gap: 6 }}>
              <BookOpen size={16} color="#059669" /> Agent 训练中心（企业标杆样本库 + 申诉错题本动态校准）
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
              4 个 Agent 推理前自动检索最相似的企业标杆与人工改判错题注入上下文（跨模型通用，换模型不丢经验），并在右侧思考过程面板实时标注命中样本
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span className="tag tag-green">已启用 {enabledSampleCnt} 条</span>
            <span className="tag tag-blue">标杆 {benchmarkCnt}</span>
            <span className="tag tag-orange">错题本 {correctionCnt}</span>
            <a
              href="/api/v1/ai/training-samples/export"
              download="meeting-elf-agent-sft.jsonl"
              className="btn btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <Download size={13} /> 导出 SFT/LoRA 训练集 (.jsonl)
            </a>
          </div>
        </div>

        {canEdit && (
          <div style={{ padding: 12, borderRadius: 10, background: '#f0fdf4', border: '1px solid #bbf7d0', marginBottom: 14 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5, color: '#166534', marginBottom: 8, display: 'flex', alignItems: 'center', gap: 5 }}>
              <Sparkles size={14} /> 新增企业训练样本（录入即生效，亦可在「人工复核与申诉队列」改判时一键沉淀）
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>样本类型</label>
                <select
                  className="select"
                  style={{ width: '100%' }}
                  value={sampleType}
                  onChange={(e) => setSampleType(e.target.value as 'benchmark' | 'correction')}
                >
                  <option value="benchmark">企业标杆范例（标准示范）</option>
                  <option value="correction">人工改判错题（纠偏口径）</option>
                </select>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>会议类型</label>
                <select className="select" style={{ width: '100%' }} value={sampleMType} onChange={(e) => setSampleMType(e.target.value)}>
                  {['评审会', '经营分析会', '周会', '例会', '专题会', '全员会'].map((mt) => (
                    <option key={mt} value={mt}>
                      {mt}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>参考总分 / 评级</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    type="number"
                    min={6}
                    max={30}
                    className="input"
                    style={{ width: '48%' }}
                    value={sampleTotal}
                    onChange={(e) => setSampleTotal(Number(e.target.value))}
                  />
                  <select className="select" style={{ width: '52%' }} value={sampleGrade} onChange={(e) => setSampleGrade(e.target.value)}>
                    <option value="优秀">优秀</option>
                    <option value="良好">良好</option>
                    <option value="待改进">待改进</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>样本标题</label>
                <input
                  className="input"
                  style={{ width: '100%' }}
                  placeholder="如：海外仓新品打样评审会"
                  value={sampleTitle}
                  onChange={(e) => setSampleTitle(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>典型纪要片段特征（可选）</label>
                <textarea
                  rows={2}
                  className="textarea"
                  style={{ width: '100%', fontSize: 12 }}
                  placeholder="描述该场会议的典型讨论片段或争议点..."
                  value={sampleExcerpt}
                  onChange={(e) => setSampleExcerpt(e.target.value)}
                />
              </div>
              <div>
                <label className="form-label" style={{ fontSize: 11.5 }}>核心调教口径 / 评分经验（必填）</label>
                <textarea
                  rows={2}
                  className="textarea"
                  style={{ width: '100%', fontSize: 12 }}
                  placeholder="例如：跨境新品打样评审会若已明确工厂打样周期与成本红线，决策维度应给 4–5 分..."
                  value={sampleLesson}
                  onChange={(e) => setSampleLesson(e.target.value)}
                />
              </div>
            </div>
            <div style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-sm btn-primary" disabled={savingSample} onClick={() => void handleCreateSample()}>
                <Plus size={13} /> {savingSample ? '写入中...' : '录入并立即生效'}
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {trainingSamples.map((s) => (
            <div
              key={s.id}
              style={{
                padding: '10px 12px',
                borderRadius: 9,
                border: '1px solid var(--border)',
                background: s.enabled ? '#fff' : '#f8fafc',
                opacity: s.enabled ? 1 : 0.65,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`tag ${s.sampleType === 'correction' ? 'tag-orange' : 'tag-blue'}`} style={{ fontSize: 11 }}>
                    {s.sampleType === 'correction' ? '人工改判错题本' : '企业标杆范例'}
                  </span>
                  <span style={{ fontWeight: 700, fontSize: 13 }}>{s.title}</span>
                  <span className="tag tag-gray" style={{ fontSize: 10.5 }}>{s.meetingType || '通用'}</span>
                  {s.expectedTotal !== null && (
                    <span className="tag tag-green" style={{ fontSize: 10.5 }}>
                      参考 {s.expectedTotal}/30 · {s.expectedGrade}
                    </span>
                  )}
                </div>
                {canEdit && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button type="button" className="btn btn-sm" style={{ height: 24, fontSize: 11 }} onClick={() => void handleToggleSample(s)}>
                      <CheckCircle2 size={11} /> {s.enabled ? '已启用' : '已停用'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 24, fontSize: 11, color: 'var(--danger)' }}
                      onClick={() => void handleDeleteSample(s)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                )}
              </div>
              {s.transcriptExcerpt && (
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 5 }}>
                  <strong>典型片段：</strong>
                  {s.transcriptExcerpt}
                </div>
              )}
              <div style={{ fontSize: 12, color: 'var(--text-1)', marginTop: 4, lineHeight: 1.6 }}>
                <strong>核心调教口径：</strong>
                {s.lesson}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>
                录入人：{s.createdBy || 'system'} · 时间：{s.createdAt || '-'}
                {s.sourceQcId ? ` · 来源质检单 #${s.sourceQcId}` : ''}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
