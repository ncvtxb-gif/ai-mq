import { QCRecord, Role, RoleMeta } from '../types';

export const ROLES: RoleMeta[] = [
  {
    id: 'employee',
    name: '普通员工（参会人）',
    userName: '林晓雯',
    department: '产研中心',
    badge: '参会人',
    desc: '可预约、查看本场纪要原文引用与建议；不可看妙记链接与管理端',
  },
  {
    id: 'organizer',
    name: '会议发起人',
    userName: '张伟',
    department: '产研中心',
    badge: '发起人',
    desc: '可看本场原文与妙记链接、24h内修订重跑、一键敏感撤回',
  },
  {
    id: 'dept_head',
    name: '部门负责人',
    userName: '陈志远',
    department: '产研中心',
    badge: '部门负责人',
    desc: '仅可看本部门会议明细与部门看板（不可看全公司管理层看板）',
  },
  {
    id: 'executive',
    name: '公司管理层',
    userName: '周明远',
    department: '总经办',
    badge: '管理层',
    desc: '可看全公司管理层看板与得分趋势（发起人默认匿名，原文/妙记需授权）',
  },
  {
    id: 'governance_admin',
    name: '归口部门管理员',
    userName: '王芳',
    department: '运营治理部',
    badge: '归口管理员',
    desc: '全量权限：规则与权重配置、人工复核、申诉处理、排除原因与审计',
  },
  {
    id: 'ops',
    name: '数字化组运维',
    userName: '李航',
    department: '数字化组',
    badge: '运维',
    desc: 'AI流水线调度、运行监控与Token熔断（妙记与原文排查需授权）',
  },
];

export function getRoleMeta(role: Role): RoleMeta {
  return ROLES.find((r) => r.id === role) ?? ROLES[0];
}

export function canSeeAdminMeetings(role: Role): boolean {
  return ['dept_head', 'executive', 'governance_admin'].includes(role);
}

export function canSeeDeptDashboard(role: Role): boolean {
  return ['dept_head', 'executive', 'governance_admin'].includes(role);
}

export function canSeeExecDashboard(role: Role): boolean {
  // PRD v0.93 修复：管理层看板仅公司管理层与归口可见，部门负责人不可看
  return ['executive', 'governance_admin'].includes(role);
}

export function canSeeQcGovernance(role: Role): boolean {
  return ['governance_admin', 'ops'].includes(role);
}

export function canSeeUserPermissions(role: Role): boolean {
  return role === 'governance_admin';
}

export interface PermissionMatrixRow {
  key: string;
  category: '页面入口' | '数据与字段' | '治理与操作';
  label: string;
  desc: string;
  grants: Record<Role, 'full' | 'scoped' | 'none'>;
  scopedNote?: Partial<Record<Role, string>>;
}

export const PERMISSION_MATRIX: PermissionMatrixRow[] = [
  {
    key: 'booking',
    category: '页面入口',
    label: '会议室预约与日程',
    desc: '查看会议室实时忙闲、发起预约、提前释放',
    grants: {
      employee: 'full',
      organizer: 'full',
      dept_head: 'full',
      executive: 'full',
      governance_admin: 'full',
      ops: 'full',
    },
  },
  {
    key: 'qc_user',
    category: '页面入口',
    label: 'AI 会议质检结果',
    desc: '查看会议评分、改进建议与 A/B/C 对比',
    grants: {
      employee: 'scoped',
      organizer: 'scoped',
      dept_head: 'scoped',
      executive: 'full',
      governance_admin: 'full',
      ops: 'full',
    },
    scopedNote: {
      employee: '仅本人参会',
      organizer: '本人发起/参会',
      dept_head: '仅本部门',
    },
  },
  {
    key: 'dept_dash',
    category: '页面入口',
    label: '部门看板',
    desc: '部门维度会议质量趋势与待改进分析',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'scoped',
      executive: 'full',
      governance_admin: 'full',
      ops: 'none',
    },
    scopedNote: { dept_head: '仅本部门' },
  },
  {
    key: 'exec_dash',
    category: '页面入口',
    label: '公司管理层看板',
    desc: '全公司会议效能总览与部门横向对比',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'none',
      executive: 'full',
      governance_admin: 'full',
      ops: 'none',
    },
  },
  {
    key: 'admin_meetings',
    category: '页面入口',
    label: '管理端 · 会议管理台账',
    desc: '查看今日会议室排期全景与脱敏台账导出',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'scoped',
      executive: 'full',
      governance_admin: 'full',
      ops: 'none',
    },
    scopedNote: { dept_head: '仅本部门' },
  },
  {
    key: 'transcript_quotes',
    category: '数据与字段',
    label: '会议纪要原文与证据引用',
    desc: '阅读智能纪要全文、定位 AI 引证段落',
    grants: {
      employee: 'scoped',
      organizer: 'scoped',
      dept_head: 'scoped',
      executive: 'none',
      governance_admin: 'full',
      ops: 'none',
    },
    scopedNote: {
      employee: '仅本人参会',
      organizer: '本人发起/参会',
      dept_head: '仅本部门',
    },
  },
  {
    key: 'minutes_link',
    category: '数据与字段',
    label: '高敏妙记原文链接',
    desc: '跳转飞书云文档/妙记逐字稿（两级脱敏字段）',
    grants: {
      employee: 'none',
      organizer: 'scoped',
      dept_head: 'scoped',
      executive: 'none',
      governance_admin: 'full',
      ops: 'none',
    },
    scopedNote: {
      organizer: '仅本人发起',
      dept_head: '仅本部门',
    },
  },
  {
    key: 'rerun_recall',
    category: '治理与操作',
    label: '24h 修订重跑 / 一键敏感撤回',
    desc: '补充纪要重跑质检或紧急撤回飞书卡片',
    grants: {
      employee: 'none',
      organizer: 'scoped',
      dept_head: 'none',
      executive: 'none',
      governance_admin: 'full',
      ops: 'scoped',
    },
    scopedNote: {
      organizer: '仅本人发起',
      ops: '仅重跑/调度',
    },
  },
  {
    key: 'appeal_submit',
    category: '治理与操作',
    label: '提交质检异议申诉',
    desc: '对评分维度发起 5 工作日 SLA 人工复核申诉',
    grants: {
      employee: 'scoped',
      organizer: 'scoped',
      dept_head: 'none',
      executive: 'none',
      governance_admin: 'none',
      ops: 'none',
    },
    scopedNote: { employee: '本人参会', organizer: '本人发起/参会' },
  },
  {
    key: 'qc_gov_ops',
    category: '治理与操作',
    label: 'AI 质检管理 · 沙盒与监控',
    desc: '沙盒导入/A-B-C 对比、Token 成本与流水线监控',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'none',
      executive: 'none',
      governance_admin: 'full',
      ops: 'full',
    },
  },
  {
    key: 'rules_resolve',
    category: '治理与操作',
    label: '规则敏感词配置与申诉裁定',
    desc: '修改敏感词库、执行双轨复核改判/作废',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'none',
      executive: 'none',
      governance_admin: 'full',
      ops: 'none',
    },
  },
  {
    key: 'user_permissions',
    category: '治理与操作',
    label: '用户与角色权限管理',
    desc: '新增/授权飞书用户、在线绑定 SSO、启停与审计',
    grants: {
      employee: 'none',
      organizer: 'none',
      dept_head: 'none',
      executive: 'none',
      governance_admin: 'full',
      ops: 'none',
    },
  },
];

export function canSeeTranscriptAndQuotes(role: Role, record: QCRecord, dept: string): boolean {
  if (role === 'governance_admin') return true;
  if (role === 'dept_head') return record.deptSnapshot === dept;
  if (role === 'organizer') return Boolean(record.isCurrentUserOrganizer || record.isCurrentUserParticipant);
  if (role === 'employee') return Boolean(record.isCurrentUserParticipant);
  // executive & ops 默认不可见未授权原文
  return false;
}

export function canSeeMinutesLink(role: Role, record: QCRecord, dept: string): boolean {
  // PRD v0.93 两级字段权限：妙记链接仅发起人、部门负责人（本部门）、归口可见
  if (role === 'governance_admin') return true;
  if (role === 'dept_head') return record.deptSnapshot === dept;
  if (role === 'organizer') return Boolean(record.isCurrentUserOrganizer);
  return false;
}

export function canSeeExcludeReason(role: Role): boolean {
  return role === 'governance_admin';
}

export function canEmergencyRecall(role: Role, record: QCRecord): boolean {
  if (role === 'governance_admin') return true;
  if (role === 'organizer' && record.isCurrentUserOrganizer) return true;
  return false;
}

export function canRerunWithin24h(role: Role, record: QCRecord): boolean {
  if (role === 'governance_admin' || role === 'ops') return true;
  if (role === 'organizer' && record.isCurrentUserOrganizer && record.rerunCount < 1) return true;
  return false;
}

export function canSubmitAppeal(role: Role, record: QCRecord): boolean {
  if (record.status !== '已质检' && record.status !== '已改判') return false;
  if (role === 'employee' || role === 'organizer') {
    return Boolean(record.isCurrentUserParticipant || record.isCurrentUserOrganizer);
  }
  return false;
}
