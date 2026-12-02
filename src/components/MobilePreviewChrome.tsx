import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  BatteryCharging,
  Building2,
  Calendar,
  ClipboardList,
  Cpu,
  LayoutGrid,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Signal,
  Smartphone,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import { Role, RoleMeta } from '../types';
import {
  canSeeAdminMeetings,
  canSeeDeptDashboard,
  canSeeExecDashboard,
  canSeeQcGovernance,
  canSeeUserPermissions,
} from '../utils/permissions';

export type MobileNavKey =
  | 'booking'
  | 'qc_user'
  | 'admin_meetings'
  | 'qc_gov'
  | 'exec_dash'
  | 'dept_dash'
  | 'user_perms'
  | 'forbidden';

export type H5DevicePreset = 'standard' | 'compact' | 'max';

export const H5_PRESETS: Record<
  H5DevicePreset,
  { label: string; width: number; height: number; tag: string }
> = {
  compact: { label: '小屏紧凑', width: 375, height: 760, tag: '375px' },
  standard: { label: '飞书标准', width: 393, height: 812, tag: '393px' },
  max: { label: '大屏 Max', width: 430, height: 860, tag: '430px' },
};

const NAV_TITLES: Record<MobileNavKey, string> = {
  booking: '会议室预约',
  qc_user: 'AI 会议质检',
  exec_dash: '管理层看板',
  dept_dash: '部门看板',
  admin_meetings: '会议管理',
  qc_gov: 'AI 质检管理',
  user_perms: '用户与权限',
  forbidden: '无权访问',
};

interface MobilePreviewShellProps {
  activeNav: MobileNavKey;
  onSelectNav: (nav: MobileNavKey) => void;
  role: Role;
  roleMeta: RoleMeta;
  pendingAppealCount: number;
  devicePreset: H5DevicePreset;
  onChangePreset: (p: H5DevicePreset) => void;
  onExitPreview: () => void;
  onRefresh: () => void;
  isRealMobile?: boolean;
  onToggleIdentity?: () => void;
  identityPopover?: React.ReactNode;
  children: React.ReactNode;
}

export const MobilePreviewShell: React.FC<MobilePreviewShellProps> = ({
  activeNav,
  onSelectNav,
  role,
  roleMeta,
  pendingAppealCount,
  devicePreset,
  onChangePreset,
  onExitPreview,
  onRefresh,
  isRealMobile = false,
  onToggleIdentity,
  identityPopover,
  children,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const [clockText, setClockText] = useState(() => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });

  useEffect(() => {
    const t = setInterval(() => {
      const d = new Date();
      setClockText(
        `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      );
    }, 30000);
    return () => clearInterval(t);
  }, []);

  const canExec = canSeeExecDashboard(role);
  const canDept = canSeeDeptDashboard(role);
  const canMeetings = canSeeAdminMeetings(role);
  const canGov = canSeeQcGovernance(role);
  const canPerms = canSeeUserPermissions(role);

  const primaryDashNav: MobileNavKey | null = canExec
    ? 'exec_dash'
    : canDept
    ? 'dept_dash'
    : null;

  const moreItems: { key: MobileNavKey; label: string; desc: string; icon: React.ReactNode; badge?: number }[] = [];
  if (canExec && canDept) {
    moreItems.push({
      key: 'dept_dash',
      label: '部门看板',
      desc: '按部门维度查看会议质量趋势',
      icon: <Building2 size={18} color="var(--primary)" />,
    });
  }
  if (canMeetings) {
    moreItems.push({
      key: 'admin_meetings',
      label: '会议管理',
      desc: '今日全部会议室排期与脱敏台账',
      icon: <ClipboardList size={18} color="var(--primary)" />,
    });
  }
  if (canGov) {
    moreItems.push({
      key: 'qc_gov',
      label: 'AI 质检管理',
      desc: '沙盒导入、申诉裁定与监控熔断',
      icon: <Cpu size={18} color="#722ed1" />,
      badge: pendingAppealCount > 0 ? pendingAppealCount : undefined,
    });
  }
  if (canPerms) {
    moreItems.push({
      key: 'user_perms',
      label: '用户与权限',
      desc: 'RBAC 角色授权、SSO 在线绑定与审计',
      icon: <ShieldCheck size={18} color="var(--success)" />,
    });
  }

  const isMoreActive = moreItems.some((m) => m.key === activeNav);

  const tabBar = (
    <nav className={`h5-tabbar ${isRealMobile ? 'h5-tabbar-fixed' : ''}`}>
      <button
        className={`h5-tab-item ${activeNav === 'booking' ? 'active' : ''}`}
        onClick={() => {
          setMoreOpen(false);
          onSelectNav('booking');
        }}
      >
        <Calendar size={19} />
        <span>预约</span>
      </button>

      <button
        className={`h5-tab-item ${activeNav === 'qc_user' ? 'active' : ''}`}
        onClick={() => {
          setMoreOpen(false);
          onSelectNav('qc_user');
        }}
      >
        <Sparkles size={19} />
        <span>质检</span>
      </button>

      {primaryDashNav && (
        <button
          className={`h5-tab-item ${activeNav === primaryDashNav ? 'active' : ''}`}
          onClick={() => {
            setMoreOpen(false);
            onSelectNav(primaryDashNav);
          }}
        >
          <BarChart3 size={19} />
          <span>{primaryDashNav === 'exec_dash' ? '看板' : '部门'}</span>
        </button>
      )}

      {moreItems.length > 0 && (
        <button
          className={`h5-tab-item ${isMoreActive || moreOpen ? 'active' : ''}`}
          onClick={() => setMoreOpen((v) => !v)}
        >
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <LayoutGrid size={19} />
            {pendingAppealCount > 0 && <span className="h5-dot-badge" />}
          </span>
          <span>治理</span>
        </button>
      )}
    </nav>
  );

  const moreSheet = moreOpen && (
    <div
      className={`h5-sheet-backdrop ${isRealMobile ? 'h5-sheet-backdrop-fixed' : ''}`}
      onClick={() => setMoreOpen(false)}
    >
      <div className="h5-sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="h5-sheet-header">
          <span style={{ fontWeight: 600, fontSize: 14 }}>管理与治理模块</span>
          <button className="btn btn-sm" onClick={() => setMoreOpen(false)}>
            <X size={14} />
          </button>
        </div>
        <div className="h5-sheet-grid">
          {moreItems.map((item) => (
            <button
              key={item.key}
              className={`h5-sheet-card ${activeNav === item.key ? 'active' : ''}`}
              onClick={() => {
                onSelectNav(item.key);
                setMoreOpen(false);
              }}
            >
              <div className="h5-sheet-card-top">
                {item.icon}
                {item.badge && <span className="nav-badge">{item.badge}</span>}
              </div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>{item.label}</div>
              <div style={{ fontSize: 11, color: 'var(--text-3)', lineHeight: 1.35 }}>
                {item.desc}
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  // 真实手机窄屏访问：超薄高度毛玻璃悬浮顶栏 + 全屏内容 + 悬浮毛玻璃胶囊底部 TabBar
  if (isRealMobile) {
    return (
      <div className="h5-real-mobile-wrap">
        <header className="h5-glass-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span className="h5-glass-title">{NAV_TITLES[activeNav] || '会议精灵'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, position: 'relative' }}>
            <button
              type="button"
              className="h5-glass-identity"
              onClick={onToggleIdentity}
            >
              <span>{roleMeta.userName}</span>
              <span className="h5-glass-role">{roleMeta.badge}</span>
            </button>
            {identityPopover}
            <button
              type="button"
              className="h5-glass-icon-btn"
              title="刷新"
              onClick={onRefresh}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </header>
        <div className="main-content mobile-frame h5-real-content">{children}</div>
        {moreSheet}
        {tabBar}
      </div>
    );
  }

  const preset = H5_PRESETS[devicePreset];

  return (
    <div className="h5-workbench">
      {/* 顶部 H5 预览工作台控制条 */}
      <div className="h5-device-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="tag tag-blue">
            <Smartphone size={12} /> 飞书移动端 H5 预览
          </span>
          <div className="h5-preset-group">
            {(Object.keys(H5_PRESETS) as H5DevicePreset[]).map((key) => {
              const p = H5_PRESETS[key];
              return (
                <button
                  key={key}
                  className={`h5-preset-btn ${devicePreset === key ? 'active' : ''}`}
                  onClick={() => onChangePreset(key)}
                >
                  {p.label} · {p.tag}
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            当前视角：{roleMeta.userName}（{roleMeta.badge}）
          </span>
          <button className="btn btn-sm btn-primary" onClick={onExitPreview}>
            <Monitor size={13} /> 返回桌面视图
          </button>
        </div>
      </div>

      {/* 仿真手机真机外壳（transform 创建 containing block，使全屏预约 Sheet 完美约束在手机屏内） */}
      <div
        className="h5-phone-shell"
        style={{ width: preset.width, height: preset.height }}
      >
        {/* 顶部刘海/状态栏（半透明毛玻璃） */}
        <div className="h5-statusbar">
          <span className="h5-status-time">{clockText}</span>
          <div className="h5-dynamic-island" />
          <div className="h5-status-icons">
            <Signal size={12} />
            <Wifi size={12} />
            <BatteryCharging size={14} />
          </div>
        </div>

        {/* 飞书 H5 超薄高度毛玻璃悬浮导航栏 */}
        <div className="h5-navbar h5-navbar-glass">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span className="h5-navbar-title">{NAV_TITLES[activeNav] || '会议精灵'}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="h5-glass-role">{roleMeta.badge}</span>
            <button
              className="h5-glass-icon-btn"
              title="刷新数据"
              onClick={onRefresh}
            >
              <RefreshCw size={13} />
            </button>
          </div>
        </div>

        {/* 独立滚动内容区（内容平滑滚动穿过上下毛玻璃栏下方） */}
        <div className="h5-viewport">
          <div className="main-content mobile-frame">{children}</div>
        </div>

        {moreSheet}
        {tabBar}

        {/* 底部 Home Indicator */}
        <div className="h5-home-indicator">
          <div className="h5-home-bar" />
        </div>
      </div>
    </div>
  );
};
