import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Check,
  ChevronRight,
  Edit3,
  Eye,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { Role, RoleMeta } from '../types';
import { DEPARTMENTS } from '../data/mockData';
import { getRoleMeta, PERMISSION_MATRIX, ROLES } from '../utils/permissions';
import { api, AuditLogItem, FeishuContact, SystemUserRecord } from '../services/api';

interface UserPermissionsViewProps {
  currentUserOpenId: string;
  roleMeta: RoleMeta;
  onSimulateRole: (r: Role) => void;
  onToast: (msg: string) => void;
}

const ROLE_TAG_CLASS: Record<Role, string> = {
  governance_admin: 'tag-purple',
  executive: 'tag-blue',
  dept_head: 'tag-green',
  ops: 'tag-orange',
  organizer: 'tag-gray',
  employee: 'tag-gray',
};

const ACTION_LABELS: Record<string, string> = {
  upsert_user_permission: '新增/授权用户',
  update_user_permission: '变更用户权限',
  delete_user_permission: '移除授权用户',
  update_sensitive_keywords: '修改敏感词库',
  emergency_recall: '紧急敏感撤回',
  submit_appeal: '提交申诉',
  resolve_appeal: '裁定申诉',
  cancel_booking: '取消预约',
  release_room: '提前释放会议室',
};

export const UserPermissionsView: React.FC<UserPermissionsViewProps> = ({
  currentUserOpenId,
  onSimulateRole,
  onToast,
}) => {
  const [tab, setTab] = useState<'users' | 'matrix' | 'audit'>('users');
  const [users, setUsers] = useState<SystemUserRecord[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [auditKeyword, setAuditKeyword] = useState('');

  // 新增/编辑弹窗状态（默认普通员工，角色权限由管理员人工授权）
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<SystemUserRecord | null>(null);
  const [formOpenId, setFormOpenId] = useState('');
  const [formName, setFormName] = useState('');
  const [formRole, setFormRole] = useState<Role>('employee');
  const [formDept, setFormDept] = useState('默认部门');
  const [formBindCode, setFormBindCode] = useState('');
  const [formActive, setFormActive] = useState(true);
  const [formRemark, setFormRemark] = useState('');
  const [saving, setSaving] = useState(false);

  // 飞书通讯录搜索 + 组织架构选人器
  const [showOrgPicker, setShowOrgPicker] = useState(false);
  const [orgSearch, setOrgSearch] = useState('');
  const [orgSearchResults, setOrgSearchResults] = useState<FeishuContact[]>([]);
  const [searchingOrg, setSearchingOrg] = useState(false);
  const [orgBreadcrumbs, setOrgBreadcrumbs] = useState<{ id: string; name: string }[]>([
    { id: '0', name: '全公司组织架构' },
  ]);
  const [orgDepts, setOrgDepts] = useState<{ id: string; name: string; memberCount: number }[]>([]);
  const [orgPeople, setOrgPeople] = useState<FeishuContact[]>([]);
  const [loadingOrg, setLoadingOrg] = useState(false);

  const fetchUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const res = await api.getUsers();
      setUsers(res.items || []);
    } catch (err) {
      onToast(`读取用户列表失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingUsers(false);
    }
  }, [onToast]);

  const fetchAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const res = await api.getAuditLogs();
      setAuditLogs(res.items || []);
    } catch (err) {
      onToast(`读取审计日志失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingAudit(false);
    }
  }, [onToast]);

  useEffect(() => {
    void fetchUsers();
  }, [fetchUsers]);

  useEffect(() => {
    if (tab === 'audit') {
      void fetchAudit();
    }
  }, [tab, fetchAudit]);

  const loadOrgNode = useCallback(async (deptId: string) => {
    setLoadingOrg(true);
    try {
      const res = await api.getOrgTree(deptId);
      setOrgDepts(res.departments || []);
      setOrgPeople(res.people || []);
    } catch (err) {
      onToast(`读取飞书通讯录失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoadingOrg(false);
    }
  }, [onToast]);

  useEffect(() => {
    if (!modalOpen || !orgSearch.trim()) {
      setOrgSearchResults([]);
      return;
    }
    let cancelled = false;
    setSearchingOrg(true);
    const timer = setTimeout(() => {
      api
        .searchContacts(orgSearch.trim())
        .then((res) => {
          if (!cancelled) setOrgSearchResults(res.people || []);
        })
        .catch(() => {
          if (!cancelled) setOrgSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingOrg(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [modalOpen, orgSearch]);

  const openCreateModal = () => {
    setEditingUser(null);
    setFormOpenId('');
    setFormName('');
    setFormRole('employee');
    setFormDept('默认部门');
    setFormBindCode('');
    setFormActive(true);
    setFormRemark('');
    setOrgSearch('');
    setOrgSearchResults([]);
    setShowOrgPicker(false);
    setModalOpen(true);
  };

  const openEditModal = (u: SystemUserRecord) => {
    setEditingUser(u);
    setFormOpenId(u.openId);
    setFormName(u.name);
    setFormRole((u.role as Role) || 'employee');
    setFormDept(u.department || '默认部门');
    setFormBindCode(u.ssoBindCode || '');
    setFormActive(u.isActive);
    setFormRemark(u.remark || '');
    setOrgSearch('');
    setOrgSearchResults([]);
    setShowOrgPicker(false);
    setModalOpen(true);
  };

  const handleSaveUser = async () => {
    if (!formOpenId.trim() || !formName.trim()) {
      onToast('请填写或从飞书通讯录选择用户（需含姓名与 OpenID）');
      return;
    }
    setSaving(true);
    try {
      if (editingUser) {
        await api.updateUser(editingUser.openId, {
          name: formName.trim(),
          role: formRole,
          department: formDept.trim() || '默认部门',
          ssoBindCode: formBindCode.trim(),
          isActive: formActive,
          remark: formRemark.trim(),
        });
        onToast(`已更新「${formName.trim()}」的角色与权限（即时生效）`);
      } else {
        await api.upsertUser({
          openId: formOpenId.trim(),
          name: formName.trim(),
          role: formRole,
          department: formDept.trim() || '默认部门',
          ssoBindCode: formBindCode.trim(),
          isActive: formActive,
          remark: formRemark.trim(),
        });
        onToast(`已授权用户「${formName.trim()}」（${getRoleMeta(formRole).badge}）`);
      }
      setModalOpen(false);
      await fetchUsers();
    } catch (err) {
      onToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleInlineRoleChange = async (u: SystemUserRecord, nextRole: Role) => {
    try {
      await api.updateUser(u.openId, { role: nextRole });
      onToast(`已将「${u.name}」调整为「${getRoleMeta(nextRole).name}」，即时生效`);
      await fetchUsers();
    } catch (err) {
      onToast(`变更角色失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleToggleActive = async (u: SystemUserRecord) => {
    try {
      await api.updateUser(u.openId, { isActive: !u.isActive });
      onToast(u.isActive ? `已停用「${u.name}」的访问权限` : `已重新启用「${u.name}」`);
      await fetchUsers();
    } catch (err) {
      onToast(`状态切换失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDeleteUser = async (u: SystemUserRecord) => {
    if (!window.confirm(`确认移除「${u.name}」的系统授权吗？移除后该账号将无法继续访问管理功能。`)) {
      return;
    }
    try {
      await api.deleteUser(u.openId);
      onToast(`已移除「${u.name}」`);
      await fetchUsers();
    } catch (err) {
      onToast(`移除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const filteredUsers = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (
        q &&
        !u.name.toLowerCase().includes(q) &&
        !u.openId.toLowerCase().includes(q) &&
        !u.department.toLowerCase().includes(q) &&
        !u.ssoBindCode.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [users, keyword, roleFilter]);

  const filteredAudit = useMemo(() => {
    const q = auditKeyword.trim().toLowerCase();
    return auditLogs.filter((l) => {
      if (!q) return true;
      const actionCn = ACTION_LABELS[l.action] || l.action;
      return (
        l.actor.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        actionCn.toLowerCase().includes(q) ||
        l.targetId.toLowerCase().includes(q) ||
        JSON.stringify(l.detail || {}).toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditKeyword]);

  const adminCount = users.filter((u) => u.role === 'governance_admin' && u.isActive).length;
  const managerCount = users.filter(
    (u) => (u.role === 'dept_head' || u.role === 'executive') && u.isActive
  ).length;
  const boundCount = users.filter((u) => Boolean(u.ssoBindCode)).length;
  const disabledCount = users.filter((u) => !u.isActive).length;

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">
            用户与权限管理
            <span className="tag tag-purple" style={{ marginLeft: 10 }}>
              RBAC 实时鉴权
            </span>
          </div>
          <div className="page-sub">
            全员首次飞书登录自动匹配身份并建档为普通员工（无需手动绑定码）；高阶角色由归口管理员人工授予，0 延迟生效并写入不可删除审计日志
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn"
            onClick={() => (tab === 'audit' ? void fetchAudit() : void fetchUsers())}
          >
            <RefreshCw size={14} /> 刷新
          </button>
          <button className="btn btn-primary" onClick={openCreateModal}>
            <UserPlus size={14} /> 添加授权用户
          </button>
        </div>
      </div>

      {/* 顶部统计 KPI */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>已授权用户</span>
            <Users size={15} color="var(--primary)" />
          </div>
          <div className="kpi-value">{users.length}</div>
          <div className="kpi-trend">含 {boundCount} 人已绑定飞书 SSO</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>归口管理员</span>
            <ShieldCheck size={15} color="#722ed1" />
          </div>
          <div className="kpi-value" style={{ color: '#722ed1' }}>
            {adminCount}
          </div>
          <div className="kpi-trend">全量规则、裁定与权限管理</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>管理层 / 部门负责人</span>
            <Building2 size={15} color="var(--success)" />
          </div>
          <div className="kpi-value" style={{ color: 'var(--success)' }}>
            {managerCount}
          </div>
          <div className="kpi-trend">看板与所属部门数据范围隔离</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>已停用账号</span>
            <Lock size={15} color="var(--danger)" />
          </div>
          <div className="kpi-value" style={{ color: disabledCount > 0 ? 'var(--danger)' : 'var(--text-1)' }}>
            {disabledCount}
          </div>
          <div className="kpi-trend">停用后立即阻断所有接口访问</div>
        </div>
      </div>

      {/* 三标签页 */}
      <div className="card card-pad">
        <div className="tabs">
          <button
            className={`tab-btn ${tab === 'users' ? 'active' : ''}`}
            onClick={() => setTab('users')}
          >
            <UserCheck size={14} style={{ verticalAlign: -2, marginRight: 5 }} />
            用户与角色授权 <span className="tag tag-blue">{users.length}</span>
          </button>
          <button
            className={`tab-btn ${tab === 'matrix' ? 'active' : ''}`}
            onClick={() => setTab('matrix')}
          >
            <Shield size={14} style={{ verticalAlign: -2, marginRight: 5 }} />
            6 角色权限矩阵
          </button>
          <button
            className={`tab-btn ${tab === 'audit' ? 'active' : ''}`}
            onClick={() => setTab('audit')}
          >
            <History size={14} style={{ verticalAlign: -2, marginRight: 5 }} />
            权限与敏感操作审计
          </button>
        </div>

        {tab === 'users' && (
          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                marginBottom: 14,
              }}
            >
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1 }}>
                <div style={{ position: 'relative', minWidth: 220, flex: '1 1 220px', maxWidth: 320 }}>
                  <Search
                    size={14}
                    style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
                  />
                  <input
                    className="input"
                    style={{ paddingLeft: 30, width: '100%' }}
                    placeholder="搜索姓名、部门、OpenID、绑定码..."
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                </div>
                <select
                  className="select"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                >
                  <option value="ALL">全部角色</option>
                  {ROLES.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                新同事首次打开会议精灵将自动识别飞书身份并以「普通员工」直接登录，无需手动填绑定码
              </div>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>用户 / OpenID</th>
                    <th>角色权限（可直接调整）</th>
                    <th>管辖 / 所属部门</th>
                    <th>SSO 绑定</th>
                    <th>状态</th>
                    <th>最近登录</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingUsers && users.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 28 }}>
                        正在加载授权用户...
                      </td>
                    </tr>
                  ) : filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 28 }}>
                        暂无匹配的授权用户
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => {
                      const isSelf = u.openId === currentUserOpenId;
                      return (
                        <tr key={u.openId} style={{ opacity: u.isActive ? 1 : 0.6 }}>
                          <td>
                            <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span>{u.name}</span>
                              {isSelf && <span className="tag tag-blue">当前账号</span>}
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text-3)', fontFamily: 'monospace' }}>
                              {u.openId}
                            </div>
                            {u.remark && (
                              <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                                备注：{u.remark}
                              </div>
                            )}
                          </td>
                          <td>
                            <select
                              className="select"
                              style={{ fontSize: 12, padding: '4px 8px', minWidth: 150 }}
                              value={u.role}
                              onChange={(e) => void handleInlineRoleChange(u, e.target.value as Role)}
                            >
                              {ROLES.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <span className="tag tag-gray">{u.department || '默认部门'}</span>
                          </td>
                          <td>
                            {u.ssoBindCode ? (
                              <span
                                className="tag tag-green"
                                title={u.ssoBindCode}
                                style={{ fontFamily: 'monospace' }}
                              >
                                <KeyRound size={11} /> 已绑定 ({u.ssoBindCode.slice(0, 8)}…)
                              </span>
                            ) : (
                              <span className="tag tag-gray">首次登录自动绑定</span>
                            )}
                          </td>
                          <td>
                            <button
                              className={`tag ${u.isActive ? 'tag-green' : 'tag-red'}`}
                              style={{ border: 'none', cursor: 'pointer' }}
                              title="点击切换启用/停用状态"
                              onClick={() => void handleToggleActive(u)}
                            >
                              {u.isActive ? '启用中' : '已停用'}
                            </button>
                          </td>
                          <td style={{ fontSize: 12, color: 'var(--text-3)' }}>
                            {u.lastLoginAt || '尚未登录'}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                className="btn btn-sm"
                                title="编辑用户/部门/SSO绑定码"
                                onClick={() => openEditModal(u)}
                              >
                                <Edit3 size={13} /> 编辑
                              </button>
                              {!isSelf && (
                                <button
                                  className="btn btn-sm btn-danger"
                                  title="移除授权"
                                  onClick={() => void handleDeleteUser(u)}
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'matrix' && (
          <div>
            <div className="alert alert-info" style={{ marginBottom: 14 }}>
              <ShieldCheck size={15} />
              <span>
                下表为全系统 6 类角色的页面入口、两级敏感字段与治理操作权限边界。点击角色列顶部的「预览视角」可直接切换前端视图体验对应权限效果（不影响自身真实管理员身份）。
              </span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ minWidth: 210 }}>权限项 / 说明</th>
                    {ROLES.map((r) => (
                      <th key={r.id} style={{ textAlign: 'center', minWidth: 118 }}>
                        <div style={{ marginBottom: 4 }}>
                          <span className={`tag ${ROLE_TAG_CLASS[r.id]}`}>{r.badge}</span>
                        </div>
                        <button
                          className="btn btn-sm"
                          style={{ fontSize: 11, padding: '2px 7px', height: 24 }}
                          onClick={() => onSimulateRole(r.id)}
                        >
                          <Eye size={11} /> 预览视角
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {PERMISSION_MATRIX.map((row) => (
                    <tr key={row.key}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                          <span className="tag tag-gray" style={{ fontSize: 10 }}>
                            {row.category}
                          </span>
                          <span>{row.label}</span>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                          {row.desc}
                        </div>
                      </td>
                      {ROLES.map((r) => {
                        const g = row.grants[r.id];
                        const note = row.scopedNote?.[r.id];
                        return (
                          <td key={r.id} style={{ textAlign: 'center' }}>
                            {g === 'full' ? (
                              <span className="tag tag-green">
                                <Check size={11} /> 全量
                              </span>
                            ) : g === 'scoped' ? (
                              <span className="tag tag-blue">{note || '按范围'}</span>
                            ) : (
                              <span style={{ color: 'var(--text-4)', fontSize: 12 }}>—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', minWidth: 240, flex: '1 1 240px', maxWidth: 360 }}>
                <Search
                  size={14}
                  style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
                />
                <input
                  className="input"
                  style={{ paddingLeft: 30, width: '100%' }}
                  placeholder="搜索操作人、动作、目标 ID..."
                  value={auditKeyword}
                  onChange={(e) => setAuditKeyword(e.target.value)}
                />
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-3)', alignSelf: 'center' }}>
                共 {filteredAudit.length} 条不可删除审计记录
              </span>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 155 }}>时间</th>
                    <th style={{ width: 130 }}>操作人 / 角色</th>
                    <th style={{ width: 135 }}>动作</th>
                    <th style={{ width: 150 }}>对象</th>
                    <th>变更明细</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingAudit && auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 24 }}>
                        正在加载审计日志...
                      </td>
                    </tr>
                  ) : filteredAudit.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-3)', padding: 24 }}>
                        暂无审计日志
                      </td>
                    </tr>
                  ) : (
                    filteredAudit.map((l) => (
                      <tr key={l.id}>
                        <td style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--text-3)' }}>
                          {l.time}
                        </td>
                        <td>
                          <div style={{ fontWeight: 500 }}>{l.actor}</div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            {getRoleMeta((l.role as Role) || 'organizer').badge}
                          </div>
                        </td>
                        <td>
                          <span className="tag tag-blue">{ACTION_LABELS[l.action] || l.action}</span>
                        </td>
                        <td style={{ fontSize: 12, fontFamily: 'monospace' }}>
                          {l.targetType}:{l.targetId}
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-2)', wordBreak: 'break-all' }}>
                          {JSON.stringify(l.detail)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* 新增 / 编辑授权用户弹窗（居中白底卡片 + 飞书选人 + 6 角色可视化授权） */}
      {modalOpen && (
        <div className="modal-backdrop modal-center" onClick={() => setModalOpen(false)}>
          <div
            className="modal-box user-auth-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="user-auth-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div className="user-auth-head-icon">
                  <UserPlus size={18} color="#ffffff" />
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text-1)' }}>
                    {editingUser ? `编辑授权 · ${editingUser.name}` : '添加 / 授权飞书用户'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    所有成员默认普通员工，高阶角色由归口管理员人工授予并即时生效
                  </div>
                </div>
              </div>
              <button className="btn btn-sm" style={{ padding: '0 7px' }} onClick={() => setModalOpen(false)}>
                <X size={15} />
              </button>
            </div>

            <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* 1. 选择飞书用户 */}
              <div className="user-auth-section">
                <div className="user-auth-section-title">
                  <span>1. 飞书成员身份</span>
                  {!editingUser && (
                    <button
                      type="button"
                      className={`btn btn-sm ${showOrgPicker ? 'btn-primary' : ''}`}
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => {
                        const next = !showOrgPicker;
                        setShowOrgPicker(next);
                        if (next && orgDepts.length === 0 && orgPeople.length === 0) {
                          setOrgBreadcrumbs([{ id: '0', name: '全公司组织架构' }]);
                          void loadOrgNode('0');
                        }
                      }}
                    >
                      <Plus size={12} />
                      {showOrgPicker ? '收起组织架构' : '按部门树挑选'}
                    </button>
                  )}
                </div>

                {!editingUser && (
                  <div style={{ position: 'relative', marginBottom: 10 }}>
                    <Search
                      size={14}
                      style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
                    />
                    <input
                      className="input"
                      style={{ width: '100%', paddingLeft: 32, height: 34 }}
                      placeholder="输入同事姓名快速搜索飞书通讯录，或点右上角按部门树挑选..."
                      value={orgSearch}
                      onChange={(e) => setOrgSearch(e.target.value)}
                    />
                    {orgSearch.trim() && (
                      <div className="user-auth-search-dropdown">
                        {searchingOrg ? (
                          <div style={{ padding: 10, fontSize: 12, color: 'var(--text-3)' }}>
                            正在检索飞书通讯录...
                          </div>
                        ) : orgSearchResults.length === 0 ? (
                          <div style={{ padding: 10, fontSize: 12, color: 'var(--text-3)' }}>
                            未找到匹配成员，可点击「按部门树挑选」或手动填写 OpenID
                          </div>
                        ) : (
                          orgSearchResults.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              className="user-auth-pick-row"
                              onClick={() => {
                                setFormOpenId(p.id);
                                setFormName(p.name);
                                if (p.department) setFormDept(p.department);
                                setOrgSearch('');
                                setOrgSearchResults([]);
                              }}
                            >
                              <div className="user-auth-avatar">{p.name.slice(-2)}</div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                                <div style={{ fontSize: 11, color: 'var(--text-3)', fontFamily: 'monospace' }}>
                                  {p.id}
                                </div>
                              </div>
                              <span className="tag tag-blue">选择</span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}

                {!editingUser && showOrgPicker && (
                  <div className="user-auth-org-box">
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, marginBottom: 8, fontSize: 12 }}>
                      {orgBreadcrumbs.map((b, idx) => (
                        <React.Fragment key={b.id}>
                          {idx > 0 && <ChevronRight size={12} color="var(--text-3)" />}
                          <button
                            type="button"
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: idx === orgBreadcrumbs.length - 1 ? 'var(--text-1)' : 'var(--primary)',
                              fontWeight: idx === orgBreadcrumbs.length - 1 ? 600 : 400,
                              cursor: 'pointer',
                              padding: '2px 4px',
                            }}
                            onClick={() => {
                              setOrgBreadcrumbs(orgBreadcrumbs.slice(0, idx + 1));
                              void loadOrgNode(b.id);
                            }}
                          >
                            {b.name}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>

                    {loadingOrg ? (
                      <div style={{ fontSize: 12, color: 'var(--text-3)', padding: 10 }}>正在读取飞书部门...</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {orgDepts.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            className="user-auth-pick-row"
                            onClick={() => {
                              setOrgBreadcrumbs((prev) => [...prev, { id: d.id, name: d.name }]);
                              void loadOrgNode(d.id);
                            }}
                          >
                            <Building2 size={14} color="var(--primary)" />
                            <span style={{ flex: 1, fontWeight: 500, fontSize: 13 }}>{d.name}</span>
                            <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                              {d.memberCount} 人 <ChevronRight size={12} style={{ verticalAlign: -2 }} />
                            </span>
                          </button>
                        ))}
                        {orgPeople.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className="user-auth-pick-row"
                            onClick={() => {
                              setFormOpenId(p.id);
                              setFormName(p.name);
                              const curDept = orgBreadcrumbs[orgBreadcrumbs.length - 1]?.name;
                              if (curDept && curDept !== '全公司组织架构') {
                                setFormDept(curDept);
                              }
                              setShowOrgPicker(false);
                            }}
                          >
                            <div className="user-auth-avatar">{p.name.slice(-2)}</div>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                              <div style={{ fontSize: 11, color: 'var(--text-3)', fontFamily: 'monospace' }}>
                                {p.id}
                              </div>
                            </div>
                            <span className="tag tag-blue">选中</span>
                          </button>
                        ))}
                        {orgDepts.length === 0 && orgPeople.length === 0 && (
                          <div style={{ fontSize: 12, color: 'var(--text-3)', padding: 8 }}>
                            该部门下暂无子部门或成员
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr', gap: 10 }}>
                  <div>
                    <label className="form-label">用户姓名 *</label>
                    <input
                      className="input"
                      style={{ width: '100%' }}
                      placeholder="如：李梦源"
                      value={formName}
                      onChange={(e) => setFormName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="form-label">飞书 OpenID *</label>
                    <input
                      className="input"
                      style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
                      placeholder="ou_xxxxxxxx..."
                      disabled={Boolean(editingUser)}
                      value={formOpenId}
                      onChange={(e) => setFormOpenId(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {/* 2. 分配角色（6 角色卡片选择器） */}
              <div className="user-auth-section">
                <div className="user-auth-section-title">
                  <span>2. 授予角色权限（默认普通员工）</span>
                  <span className={`tag ${ROLE_TAG_CLASS[formRole]}`}>
                    已选：{getRoleMeta(formRole).badge}
                  </span>
                </div>
                <div className="auth-role-grid">
                  {ROLES.map((r) => {
                    const selected = formRole === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={`auth-role-card ${selected ? 'active' : ''}`}
                        onClick={() => setFormRole(r.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <span style={{ fontWeight: 600, fontSize: 13 }}>{r.badge}</span>
                          {selected && (
                            <span className="auth-role-check">
                              <Check size={11} color="#fff" />
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.4, marginTop: 3 }}>
                          {r.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3. 部门、SSO 绑定与启停 */}
              <div className="user-auth-section">
                <div className="user-auth-section-title">
                  <span>3. 部门范围与登录配置</span>
                </div>
                <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                  <div>
                    <label className="form-label">管辖 / 所属部门</label>
                    <input
                      className="input"
                      list="me-dept-options"
                      style={{ width: '100%' }}
                      placeholder="如：运营治理部"
                      value={formDept}
                      onChange={(e) => setFormDept(e.target.value)}
                    />
                    <datalist id="me-dept-options">
                      {DEPARTMENTS.map((d) => (
                        <option key={d} value={d} />
                      ))}
                      <option value="运营治理部" />
                      <option value="数字化与运营效率部" />
                      <option value="总经办" />
                    </datalist>
                  </div>
                  <div>
                    <label className="form-label">备注（可选）</label>
                    <input
                      className="input"
                      style={{ width: '100%' }}
                      placeholder="如：华南区部门负责人"
                      value={formRemark}
                      onChange={(e) => setFormRemark(e.target.value)}
                    />
                  </div>
                </div>

                <details style={{ marginBottom: 10 }}>
                  <summary style={{ fontSize: 12, color: 'var(--text-3)', cursor: 'pointer', userSelect: 'none' }}>
                    高级选项：SSO 绑定码（正常情况首次登录会自动绑定，仅同名冲突时需手动填写）
                  </summary>
                  <div style={{ marginTop: 8 }}>
                    <input
                      className="input"
                      style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
                      placeholder="留空即可，同事首次登录时系统自动识别绑定"
                      value={formBindCode}
                      onChange={(e) => setFormBindCode(e.target.value)}
                    />
                  </div>
                </details>

                <div className="user-auth-active-bar">
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>账号访问状态</div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      关闭后立即拦截该账号的所有页面与接口请求
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`auth-toggle ${formActive ? 'on' : ''}`}
                    onClick={() => setFormActive((v) => !v)}
                    aria-label="切换账号启停"
                  >
                    <span className="auth-toggle-knob" />
                  </button>
                </div>
              </div>
            </div>

            <div className="panel-footer" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                变更将实时同步 Redis 权限缓存并记入审计日志
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setModalOpen(false)}>
                  取消
                </button>
                <button className="btn btn-primary" disabled={saving} onClick={() => void handleSaveUser()}>
                  {saving ? '保存中...' : '保存并立即生效'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
