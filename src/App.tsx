import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Cpu,
  Eye,
  LogOut,
  Monitor,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import {
  AppealTicket,
  DimensionKey,
  DimensionScore,
  Grade,
  MeetingRoom,
  MeetingType,
  QCRecord,
  QCStatus,
  Role,
  RoomSlotBooking,
} from './types';
import {
  canSeeAdminMeetings,
  canSeeDeptDashboard,
  canSeeExecDashboard,
  canSeeQcGovernance,
  canSeeUserPermissions,
  getRoleMeta,
  ROLES,
} from './utils/permissions';
import { api, QCABSummary, SessionInfo, SystemStatus } from './services/api';
import { BookingView, MyBookingItem } from './components/BookingView';
import { H5DevicePreset, MobilePreviewShell } from './components/MobilePreviewChrome';

// 次级页面按需懒加载，显著缩小首屏 JS 体积（打开即先出会议室预约）
const QCUserView = lazy(() =>
  import('./components/QCUserView').then((m) => ({ default: m.QCUserView }))
);
const AdminMeetingsView = lazy(() =>
  import('./components/AdminMeetingsView').then((m) => ({ default: m.AdminMeetingsView }))
);
const QCGovernanceView = lazy(() =>
  import('./components/QCGovernanceView').then((m) => ({ default: m.QCGovernanceView }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const UserPermissionsView = lazy(() =>
  import('./components/UserPermissionsView').then((m) => ({ default: m.UserPermissionsView }))
);

type NavKey =
  | 'booking'
  | 'qc_user'
  | 'admin_meetings'
  | 'qc_gov'
  | 'exec_dash'
  | 'dept_dash'
  | 'user_perms'
  | 'forbidden';

function getTodayShanghai(): string {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const sh = new Date(utc + 8 * 3600000);
  return `${sh.getFullYear()}-${String(sh.getMonth() + 1).padStart(2, '0')}-${String(sh.getDate()).padStart(2, '0')}`;
}

function mapServerQCRecord(raw: Record<string, unknown>, currentAccount: string): QCRecord {
  const normalizeDim = (arr: unknown): DimensionScore[] => {
    if (!Array.isArray(arr)) return [];
    return arr.map((d: Record<string, unknown>) => ({
      key: (d.key as DimensionKey) || 'goal',
      label: String(d.label || d.key || ''),
      score: typeof d.score === 'number' ? d.score : null,
      weight: typeof d.weight === 'number' ? d.weight : 5,
      reason: String(d.reason || ''),
      quote: String(d.quote || ''),
      paragraphIndex: typeof d.paragraph_index === 'number' ? d.paragraph_index : null,
      quoteVerified: Boolean(d.quote_verified),
      isDoubtful: Boolean(d.is_doubtful) || d.score === null,
    }));
  };
  const organizer = String(raw.organizer || '');
  return {
    id: String(raw.id ?? ''),
    meetingId: String(raw.meetingCode ?? raw.id ?? ''),
    title: String(raw.title || '未命名会议'),
    meetingType: (raw.meetingType as MeetingType) || '专题会',
    typeReason: String(raw.typeReason || ''),
    date: String(raw.date || ''),
    startTime: String(raw.startTime || ''),
    endTime: String(raw.endTime || ''),
    plannedMinutes: null,
    actualMinutes: typeof raw.actualMinutes === 'number' && raw.actualMinutes > 0 ? raw.actualMinutes : 30,
    location: String(raw.location || '线上视频会议'),
    isOnline: String(raw.location || '').includes('线上'),
    organizer,
    isCurrentUserOrganizer:
      typeof raw.isCurrentUserOrganizer === 'boolean'
        ? raw.isCurrentUserOrganizer
        : Boolean(currentAccount && organizer === currentAccount),
    isCurrentUserParticipant:
      typeof raw.isCurrentUserParticipant === 'boolean'
        ? raw.isCurrentUserParticipant
        : Boolean(currentAccount && organizer === currentAccount),
    deptSnapshot: String(raw.deptSnapshot || '默认部门'),
    attendanceMode: (raw.attendanceMode as 'VC_ACTUAL' | 'RSVP_ONLY') || 'VC_ACTUAL',
    invitedCount: Number(raw.invitedCount || 1),
    attendedOrRsvpCount: Number(raw.attendedOrRsvpCount || 1),
    absentNames: [],
    minutesPublishedAt: String(raw.date || ''),
    isMinutesOnTime: true,
    minutesUrl: String(raw.minutesUrl || ''),
    transcript: Array.isArray(raw.transcript) ? (raw.transcript as QCRecord['transcript']) : [],
    aiScores: normalizeDim(raw.aiScores),
    aiTotal: typeof raw.aiTotal === 'number' ? raw.aiTotal : null,
    aiGrade: (raw.aiGrade as Grade) || null,
    finalScores: normalizeDim(raw.finalScores),
    finalTotal: typeof raw.finalTotal === 'number' ? raw.finalTotal : null,
    finalGrade: (raw.finalGrade as Grade) || null,
    conversionNote: typeof raw.conversionNote === 'string' ? raw.conversionNote : null,
    ruleTriggers: Array.isArray(raw.ruleTriggers) ? (raw.ruleTriggers as string[]) : [],
    suggestions: Array.isArray(raw.suggestions)
      ? (raw.suggestions as Record<string, unknown>[]).map((s, idx) => ({
          id: `sug-${idx}`,
          issue: String(s.issue || ''),
          quoteRef: String(s.quote_ref || ''),
          paragraphIndex: typeof s.paragraph_index === 'number' ? s.paragraph_index : null,
          action: String(s.action || ''),
          ownerRole: String(s.owner_role || '会议主持人'),
          verification: String(s.verification || ''),
        }))
      : [],
    standardVersion: String(raw.standardVersion || 'v2.1'),
    weightTemplate: String(raw.weightTemplate || ''),
    modelName: String(raw.modelName || ''),
    tokensUsed: 0,
    latencySec: 0,
    rerunCount: 0,
    status: (raw.status as QCStatus) || '已质检',
    insufficientReason: typeof raw.insufficientReason === 'string' ? raw.insufficientReason : undefined,
    excludeReason: typeof raw.excludeReason === 'string' ? raw.excludeReason : undefined,
    includedInStats: Boolean(raw.includedInStats),
    summaryLine: String(raw.summaryLine || ''),
    auditLogs: [],
  };
}

function readSessionCache<T>(key: string, maxAgeMs: number): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ts?: number; data?: T };
    if (!parsed || typeof parsed.ts !== 'number' || Date.now() - parsed.ts > maxAgeMs) {
      return null;
    }
    return parsed.data ?? null;
  } catch {
    return null;
  }
}

function writeSessionCache<T>(key: string, data: T): void {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // ignore storage quota errors
  }
}

export const App: React.FC = () => {
  const [activeNav, setActiveNav] = useState<NavKey>(() => {
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('tab') === 'qc') return 'qc_user';
    }
    return 'booking';
  });
  const [bookingSubTab, setBookingSubTab] = useState<'matrix' | 'mine'>('matrix');
  const [initialQcId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return new URLSearchParams(window.location.search).get('id');
    }
    return null;
  });
  const [qcAbGroup, setQcAbGroup] = useState<'a' | 'b' | 'c'>('a');
  const [mobilePreview, setMobilePreview] = useState(false);
  const [h5DevicePreset, setH5DevicePreset] = useState<H5DevicePreset>('standard');
  const [isRealMobile, setIsRealMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );
  const [previewRole, setPreviewRole] = useState<Role | null>(null);
  const [rolePopoverOpen, setRolePopoverOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayShanghai());

  useEffect(() => {
    const onResize = () => setIsRealMobile(window.innerWidth <= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 全部来自真实后端（零 Demo 假数据；使用 sessionStorage 做 0ms 瞬时水合，后台静默刷新最新数据）
  const [sessionLoading, setSessionLoading] = useState(true);
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null);
  const [sysStatus, setSysStatus] = useState<SystemStatus | null>(() =>
    readSessionCache<SystemStatus>('me_cache_sys_status', 5 * 60 * 1000)
  );
  const [rooms, setRooms] = useState<MeetingRoom[]>(() => {
    const cached = readSessionCache<{ date: string; rooms: MeetingRoom[] }>('me_cache_rooms', 10 * 60 * 1000);
    return cached && cached.date === getTodayShanghai() ? cached.rooms : [];
  });
  const [bookings, setBookings] = useState<RoomSlotBooking[]>(() => {
    const cached = readSessionCache<{ date: string; slots: RoomSlotBooking[] }>('me_cache_slots_v4', 3 * 60 * 1000);
    return cached && cached.date === getTodayShanghai() ? cached.slots : [];
  });
  const [myBookings, setMyBookings] = useState<MyBookingItem[]>([]);
  const [qcRecords, setQcRecords] = useState<QCRecord[]>([]);
  const [qcRecordsB, setQcRecordsB] = useState<QCRecord[]>([]);
  const [qcRecordsC, setQcRecordsC] = useState<QCRecord[]>([]);
  const [abSummary, setAbSummary] = useState<QCABSummary | null>(null);
  const [abSummaryC, setAbSummaryC] = useState<QCABSummary | null>(null);
  const [appeals, setAppeals] = useState<AppealTicket[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [roomsError, setRoomsError] = useState('');
  const roomsDateCacheRef = useRef<
    Map<string, { fetchedAt: number; rooms: MeetingRoom[]; slots: RoomSlotBooking[] }>
  >(new Map());
  const roomsReqSeqRef = useRef(0);

  const [notifyMode, setNotifyMode] = useState<'realtime' | 'digest'>('digest');
  const [shadowMode, setShadowMode] = useState<boolean>(false);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  useEffect(() => {
    if (!sessionInfo?.authenticated) return;
    api
      .getShadowMode()
      .then((res) => setShadowMode(Boolean(res.enabled)))
      .catch(() => {});
  }, [sessionInfo?.authenticated]);

  const realRole: Role = (sessionInfo?.role as Role) || 'employee';
  const isRealAdmin = realRole === 'governance_admin';
  const role: Role = isRealAdmin && previewRole ? previewRole : realRole;
  const baseRoleMeta = getRoleMeta(role);
  const roleMeta = {
    ...baseRoleMeta,
    userName: sessionInfo?.account || '未登录',
    department:
      isRealAdmin && previewRole
        ? baseRoleMeta.department
        : sessionInfo?.department || baseRoleMeta.department,
  };
  const isMobileMode = mobilePreview || isRealMobile;
  const isEmployeeOnlyView =
    !canSeeExecDashboard(role) &&
    !canSeeDeptDashboard(role) &&
    !canSeeAdminMeetings(role) &&
    !canSeeQcGovernance(role) &&
    !canSeeUserPermissions(role);

  const isNavAllowed = useCallback(
    (nav: NavKey, r: Role): boolean => {
      if (nav === 'booking' || nav === 'qc_user' || nav === 'forbidden') return true;
      if (nav === 'exec_dash') return canSeeExecDashboard(r);
      if (nav === 'dept_dash') return canSeeDeptDashboard(r);
      if (nav === 'admin_meetings') return canSeeAdminMeetings(r);
      if (nav === 'qc_gov') return canSeeQcGovernance(r);
      if (nav === 'user_perms') return canSeeUserPermissions(r);
      return false;
    },
    []
  );

  const navigateTo = useCallback(
    (nextNav: NavKey) => {
      if (!isNavAllowed(nextNav, role)) {
        setActiveNav('forbidden');
        return;
      }
      setActiveNav(nextNav);
    },
    [isNavAllowed, role]
  );

  useEffect(() => {
    if (!isNavAllowed(activeNav, role)) {
      setActiveNav('booking');
    }
  }, [activeNav, role, isNavAllowed]);

  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  // 拉取飞书指定日期真实会议室与实时忙闲（支持按日期内存缓存秒切 + 请求序号防竞态；force=true 时绕过缓存强刷飞书）
  const loadRoomsForDate = useCallback(async (dateStr: string, force = false) => {
    const reqId = ++roomsReqSeqRef.current;
    const today = getTodayShanghai();
    const cacheTTL = dateStr < today ? 10 * 60 * 1000 : 45 * 1000;
    const memHit = roomsDateCacheRef.current.get(dateStr);
    if (!force && memHit && Date.now() - memHit.fetchedAt < cacheTTL) {
      setRooms(memHit.rooms);
      setBookings(memHit.slots);
      setRoomsError('');
      setLoadingRooms(false);
      return;
    }

    setLoadingRooms(true);
    setRoomsError('');
    try {
      const roomRes = await api.getRooms(dateStr, 'ALL', force);
      if (reqId !== roomsReqSeqRef.current) return;
      const mappedRooms: MeetingRoom[] = (roomRes.rooms || []).map((rm) => ({
        id: rm.id,
        name: rm.name,
        campus: rm.campus || '默认职场',
        floor: rm.floor || '其他',
        capacity: rm.capacity || 0,
        devices: rm.devices || [],
        maxDurationHours: 2,
        requiresApproval: false,
        status: rm.disabled ? 'disabled' : 'active',
        purpose: '飞书实时会议室',
      }));
      setRooms(mappedRooms);
      writeSessionCache('me_cache_rooms', { date: dateStr, rooms: mappedRooms });

      const liveSlots: RoomSlotBooking[] = [];
      const dayStart = new Date(`${dateStr}T00:00:00+08:00`).getTime() / 1000;
      const nowUnix = Math.floor(Date.now() / 1000);
      (roomRes.rooms || []).forEach((rm) => {
        const detailList =
          rm.busyDetails && rm.busyDetails.length > 0
            ? rm.busyDetails
            : (rm.busy || []).map(([start, end]) => ({
                start,
                end,
                title: '',
                organizer: '',
                organizerId: '',
                organizerAvatar: '',
                organizerNick: '',
                department: '',
                meetingNo: '',
                isMine: false,
              }));
        detailList.forEach((slot, idx) => {
          const st = slot.start;
          const et = slot.end;
          const sH = (st - dayStart) / 3600;
          const dur = Math.max(0.25, (et - st) / 3600);
          const matched = (roomRes.localBookings || []).find(
            (lb) => lb.roomId === rm.id && Math.abs(lb.start - st) < 300
          );
          const computedStatus: RoomSlotBooking['status'] =
            et <= nowUnix ? '已完成' : st <= nowUnix ? '进行中' : '待开始';
          const feishuTitle = (slot.title || '').trim();
          const feishuOrg = (slot.organizer || '').trim();
          const feishuOrgId = (slot.organizerId || '').trim();
          const feishuOrgAvatar = (slot.organizerAvatar || '').trim();
          const feishuOrgNick = (slot.organizerNick || '').trim();
          const feishuDept = (slot.department || '').trim();
          const feishuMno = (slot.meetingNo || '').trim();
          const resolvedMno = (matched?.meetingNo || feishuMno || '').trim();
          const isMine = Boolean(matched?.isMine || slot.isMine);
          liveSlots.push({
            id: matched ? `db-${matched.id}` : `fs-${rm.id}-${idx}`,
            roomId: rm.id,
            roomName: rm.name,
            roomCapacity: rm.capacity || 0,
            campus: rm.campus || '默认职场',
            date: dateStr,
            startHour: sH,
            durationHours: dur,
            title: matched ? matched.title : feishuTitle || '已预定',
            organizer: matched ? matched.organizer : feishuOrg || '飞书用户',
            organizerId: (matched?.organizerId || feishuOrgId || '').trim() || undefined,
            organizerAvatar: (matched?.organizerAvatar || feishuOrgAvatar || '').trim() || undefined,
            organizerNick: (matched?.organizerNick || feishuOrgNick || '').trim() || undefined,
            department: matched
              ? matched.department || feishuDept || '未分配部门'
              : feishuDept || '未分配部门',
            meetingNo: resolvedMno || undefined,
            attendeeCount: 0,
            source: matched ? 'meeting_elf' : 'lark_app',
            isSensitive: matched ? matched.isSensitive : false,
            isMine,
            isRecurring: false,
            status: (matched?.status as RoomSlotBooking['status']) || computedStatus,
            hasMinutes: Boolean(matched || feishuMno),
          });
        });
      });
      roomsDateCacheRef.current.set(dateStr, {
        fetchedAt: Date.now(),
        rooms: mappedRooms,
        slots: liveSlots,
      });
      setBookings(liveSlots);
      writeSessionCache('me_cache_slots_v4', { date: dateStr, slots: liveSlots });
    } catch (err) {
      if (reqId !== roomsReqSeqRef.current) return;
      setRoomsError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === roomsReqSeqRef.current) {
        setLoadingRooms(false);
      }
    }
  }, []);

  // 次级后台数据（AI 质检三组记录、AB/AC 汇总、申诉），不与首屏会议室/预约抢占浏览器并发连接
  const loadSecondaryData = useCallback(async (accountName: string, userRole?: string) => {
    const canSeeAB = userRole === 'governance_admin' || userRole === 'ops';
    const tasks: Promise<unknown>[] = [
      api.getQCRecords('a').then((res) => {
        setQcRecords((res.items || []).map((x) => mapServerQCRecord(x, accountName)));
      }),
      api.getAppeals().then((res) => {
        const mappedApp: AppealTicket[] = (res.items || []).map((a: Record<string, unknown>) => ({
          id: String(a.id ?? ''),
          qcId: String(a.qcId ?? ''),
          meetingTitle: String(a.meetingTitle || ''),
          meetingDate: String(a.meetingDate || ''),
          department: String(a.department || ''),
          applicant: String(a.applicant || ''),
          disputedDimensions: Array.isArray(a.disputedDimensions)
            ? (a.disputedDimensions as DimensionKey[])
            : [],
          reason: String(a.reason || ''),
          submittedAt: String(a.submittedAt || ''),
          slaDueAt: String(a.slaDueAt || ''),
          slaRemainingDays: 5,
          status: (a.status as AppealTicket['status']) || '待受理',
          handler: String(a.handler || ''),
          resolution: String(a.resolution || ''),
        }));
        setAppeals(mappedApp);
      }),
    ];
    if (canSeeAB) {
      tasks.push(
        api.getQCRecords('b').then((res) => {
          setQcRecordsB((res.items || []).map((x) => mapServerQCRecord(x, accountName)));
        }),
        api.getQCRecords('c').then((res) => {
          setQcRecordsC((res.items || []).map((x) => mapServerQCRecord(x, accountName)));
        }),
        api.getQCABSummary('b').then((sum) => setAbSummary(sum)),
        api.getQCABSummary('c').then((sum) => setAbSummaryC(sum))
      );
    }
    await Promise.allSettled(tasks);
  }, []);

  const loadBusinessData = useCallback(
    async (accountName: string, userRole?: string) => {
      // 各业务接口独立回写状态，互不阻塞
      await Promise.allSettled([
        api.getSystemStatus().then((st) => {
          setSysStatus(st);
          writeSessionCache('me_cache_sys_status', st);
        }),
        api.getMyBookings().then((res) => {
          const list = res.items || [];
          setMyBookings(list);
        }),
        loadSecondaryData(accountName, userRole ?? sessionInfo?.role),
      ]);
    },
    [loadSecondaryData, sessionInfo?.role]
  );

  // 启动加载真实会话：
  // 1) /system/status 无需鉴权，与 /session 并行提前发出，彻底消除顶部「飞书状态检测中」延迟
  // 2) 会话返回后优先请求首屏必需的 /rooms 与 /bookings/mine，完成后再拉取次级质检/申诉数据，避免 9 路并发拥塞
  useEffect(() => {
    let alive = true;
    api
      .getSystemStatus()
      .then((st) => {
        if (!alive) return;
        setSysStatus(st);
        writeSessionCache('me_cache_sys_status', st);
      })
      .catch(() => {});

    api
      .getSession()
      .then(async (sess) => {
        if (!alive) return;
        setSessionInfo(sess);
        // 自动静默飞书单点登录：非主动退出/登录失败时直接跳转 /auth/feishu，不再展示中间登录按钮页
        if (sess.ready && !sess.authenticated) {
          const sp = new URLSearchParams(window.location.search);
          const isExplicitLogout = sp.get('logout') === '1';
          const hasLoginErr = sp.get('login') === 'failed' || sp.get('login') === 'expired';
          if (!isExplicitLogout && !hasLoginErr) {
            window.location.replace(sess.loginUrl || '/auth/feishu');
            return;
          }
        }
        setSessionLoading(false);
        if (sess.authenticated) {
          await Promise.allSettled([
            loadRoomsForDate(selectedDate),
            api.getMyBookings().then((res) => {
              if (!alive) return;
              const list = res.items || [];
              setMyBookings(list);
            }),
          ]);
          if (alive) {
            void loadSecondaryData(sess.account || '', sess.role);
          }
        }
      })
      .catch((err) => {
        if (!alive) return;
        setSessionLoading(false);
        setRoomsError(`无法连接后端服务（${err instanceof Error ? err.message : String(err)}）`);
      });
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDateChange = (nextDate: string) => {
    setSelectedDate(nextDate);
    if (sessionInfo?.authenticated) {
      void loadRoomsForDate(nextDate);
    }
  };

  const handleTriggerFetchFromHistory = async (item: MyBookingItem) => {
    const startISO = new Date((item.start - 900) * 1000).toISOString();
    const endISO = new Date((item.end + 3600) * 1000).toISOString();
    try {
      const res = await api.fetchMinutesByNo({
        meetingNo: item.meetingNo,
        startTime: startISO,
        endTime: endISO,
        topicLabel: item.topicLabel || '无',
        deptName: item.department || '默认部门',
        title: item.title,
      });
      if (res.ok) {
        pushToast(`已拉取 ${res.fetchedChars} 字真实智能纪要并完成 AI 质检！正在跳转查看详情...`);
        await loadBusinessData(sessionInfo?.account || '');
        setQcAbGroup('a');
        setActiveNav('qc_user');
      } else {
        pushToast(res.message || `暂未读到纪要（状态：${res.state}）`);
      }
    } catch (err) {
      pushToast(`拉取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 加载中
  if (sessionLoading) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-3)',
        }}
      >
        正在校验飞书登录状态...
      </div>
    );
  }

  // 未登录：仅在主动退出登录或 SSO 异常回跳时兜底展示手动重试按钮（正常打开均自动跳转登录）
  if (sessionInfo && sessionInfo.ready && !sessionInfo.authenticated) {
    const sp = new URLSearchParams(window.location.search);
    const loginErr = sp.get('login');
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--bg)',
          padding: 20,
        }}
      >
        <div className="card card-pad" style={{ width: 380, maxWidth: '100%', textAlign: 'center', padding: 32 }}>
          <img
            src="/logo.png"
            alt="会议精灵"
            style={{ width: 56, height: 56, borderRadius: 14, marginBottom: 12 }}
          />
          <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>
            会议精灵 · AI 会议质检
          </h1>
          <p style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 20 }}>
            {loginErr === 'expired'
              ? '飞书登录凭证已过期，请点击下方重新进入'
              : loginErr === 'failed'
              ? '飞书单点登录验证未通过，请重试'
              : '您已退出当前账号，点击下方可重新登录飞书'}
          </p>
          <a
            href={sessionInfo.loginUrl || '/auth/feishu'}
            className="btn btn-primary"
            style={{ width: '100%', height: 40, textDecoration: 'none', fontSize: 14, justifyContent: 'center' }}
          >
            重新使用飞书账号登录
          </a>
        </div>
      </div>
    );
  }

  const pendingAppealCount = appeals.filter((a) => a.status === '待受理').length;

  const lazyFallback = (
    <div
      className="card card-pad"
      style={{
        minHeight: '62vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: 'var(--text-3)',
      }}
    >
      正在加载模块...
    </div>
  );

  const pageContent = (
    <Suspense fallback={lazyFallback}>
      {activeNav === 'booking' && (
        <BookingView
          rooms={rooms}
          bookings={bookings}
          myBookings={myBookings}
          selectedDate={selectedDate}
          loadingRooms={loadingRooms}
          roomsError={roomsError}
          roleMeta={roleMeta}
          selfOpenId={sessionInfo?.selfId || ''}
          selfAvatar={sessionInfo?.avatar || ''}
          selfNickname={sessionInfo?.nickname || ''}
          selfDeptPath={sessionInfo?.deptPath || ''}
          selfTopDept={sessionInfo?.topDepartment || ''}
          topDepartments={sessionInfo?.topDepartments || []}
          quickContacts={sessionInfo?.quickContacts || []}
          isAdmin={role === 'governance_admin'}
          isMobile={isMobileMode}
          controlledSubTab={bookingSubTab}
          onChangeSubTab={setBookingSubTab}
          hideDesktopSubTabs={isEmployeeOnlyView && !isMobileMode}
          onChangeDate={handleDateChange}
          onRefreshRooms={() => void loadRoomsForDate(selectedDate, true)}
          onBookingCreated={async () => {
            await Promise.all([
              loadRoomsForDate(selectedDate, true),
              loadBusinessData(sessionInfo?.account || ''),
            ]);
          }}
          onReleaseBooking={async (id) => {
            await api.releaseBooking(id);
            pushToast('已提前释放会议室并同步缩短飞书日程，30s 后将启动纪要探测');
            await Promise.all([
              loadRoomsForDate(selectedDate),
              loadBusinessData(sessionInfo?.account || ''),
            ]);
          }}
          onCancelBooking={async (id) => {
            await api.cancelBooking(id);
            pushToast('已取消该预约并同步删除飞书日程');
            await Promise.all([
              loadRoomsForDate(selectedDate),
              loadBusinessData(sessionInfo?.account || ''),
            ]);
          }}
          onTriggerFetchQC={handleTriggerFetchFromHistory}
          onToast={pushToast}
        />
      )}

      {activeNav === 'qc_user' && (
        <QCUserView
          key={qcAbGroup}
          initialRecordId={qcAbGroup === 'a' ? initialQcId : null}
          abGroup={qcAbGroup}
          abSummary={qcAbGroup === 'c' ? abSummaryC : abSummary}
          aCount={qcRecords.length}
          bCount={qcRecordsB.length}
          cCount={qcRecordsC.length}
          onSwitchGroup={(g) => setQcAbGroup(g)}
          records={qcAbGroup === 'c' ? qcRecordsC : qcAbGroup === 'b' ? qcRecordsB : qcRecords}
          roleMeta={roleMeta}
          notifyMode={notifyMode}
          onChangeNotifyMode={setNotifyMode}
          onRerun24h={async (qcId) => {
            try {
              await api.rerunQC(qcId);
              pushToast('已重新拉取飞书最新智能纪要并完成重跑');
              await loadBusinessData(sessionInfo?.account || '');
            } catch (e) {
              pushToast(`重跑失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onEmergencyRecall={async (qcId, reason) => {
            try {
              const res = await api.recallQC(qcId, reason);
              pushToast(`紧急撤回成功（已覆盖 ${res.recalledCards} 张飞书卡片并记入审计）`);
              await loadBusinessData(sessionInfo?.account || '');
            } catch (e) {
              pushToast(`撤回失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onSubmitAppeal={async (qcId, dims, reason) => {
            try {
              await api.submitAppeal(qcId, dims, reason);
              pushToast('申诉已写入数据库并启动 5 个工作日 SLA 倒计时');
              await loadBusinessData(sessionInfo?.account || '');
            } catch (e) {
              pushToast(`申诉提交失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onToast={pushToast}
        />
      )}

      {activeNav === 'admin_meetings' && (
        <AdminMeetingsView
          bookings={bookings}
          qcRecords={qcRecords}
          roleMeta={roleMeta}
          selectedDate={selectedDate}
          loadingRooms={loadingRooms}
          onChangeDate={handleDateChange}
          onRefreshRooms={() => void loadRoomsForDate(selectedDate, true)}
          onToast={pushToast}
        />
      )}

      {activeNav === 'qc_gov' && (
        <QCGovernanceView
          qcRecords={qcRecords}
          appeals={appeals}
          roleMeta={roleMeta}
          shadowMode={shadowMode}
          onRefreshData={() => void loadBusinessData(sessionInfo?.account || '')}
          onToggleShadowMode={(val) => {
            setShadowMode(val);
            api
              .updateShadowMode(val)
              .then(() => {
                pushToast(
                  val
                    ? '已持久化开启「影子跑批模式」：Worker 静默质检落库，不向员工推送卡片'
                    : '已持久化切换为「全量推送生效中」：Worker 将向全体参会人推送飞书卡片'
                );
              })
              .catch((e) => {
                setShadowMode(!val);
                pushToast(`灰度模式保存失败：${e instanceof Error ? e.message : String(e)}`);
              });
          }}
          onResolveAppeal={async (appealId, conclusion, reason, overrides, saveAsTrainingSample) => {
            try {
              await api.resolveAppeal(
                appealId,
                conclusion,
                reason,
                overrides as Record<string, number>,
                saveAsTrainingSample
              );
              pushToast(
                saveAsTrainingSample && conclusion === '部分成立改判'
                  ? `已完成双轨复核裁定「${conclusion}」，并已同步沉淀为 Agent 错题本训练样本！`
                  : `已完成双轨复核裁定「${conclusion}」并同步数据库`
              );
              await loadBusinessData(sessionInfo?.account || '');
            } catch (e) {
              pushToast(`裁定失败：${e instanceof Error ? e.message : String(e)}`);
            }
          }}
          onToast={pushToast}
        />
      )}

      {activeNav === 'exec_dash' && (
        <DashboardView
          mode="executive"
          records={qcRecords}
          roleMeta={roleMeta}
          onToast={pushToast}
        />
      )}

      {activeNav === 'dept_dash' && (
        <DashboardView
          mode="department"
          records={qcRecords}
          roleMeta={roleMeta}
          onToast={pushToast}
        />
      )}

      {activeNav === 'user_perms' && (
        <UserPermissionsView
          currentUserOpenId={sessionInfo?.selfId || ''}
          roleMeta={roleMeta}
          onSimulateRole={(targetRole) => {
            if (targetRole === realRole) {
              setPreviewRole(null);
              pushToast('已恢复真实归口管理员视角');
            } else {
              setPreviewRole(targetRole);
              pushToast(`已切换为「${getRoleMeta(targetRole).name}」视角预览`);
            }
          }}
          onToast={pushToast}
        />
      )}

      {activeNav === 'forbidden' && (
        <div className="card card-pad" style={{ textAlign: 'center', padding: 56 }}>
          <ShieldAlert size={42} color="var(--danger)" style={{ marginBottom: 12 }} />
          <h2 style={{ fontSize: 18, marginBottom: 8 }}>403 · 你无权访问该页面</h2>
          <p style={{ fontSize: 13, color: 'var(--text-3)', marginBottom: 16 }}>
            当前角色「{roleMeta.name}」不包含该模块访问权限
          </p>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={() => setActiveNav('booking')}>
              返回会议室预约
            </button>
            {isRealAdmin && previewRole && (
              <button className="btn" onClick={() => setPreviewRole(null)}>
                恢复归口管理员视角
              </button>
            )}
          </div>
        </div>
      )}
    </Suspense>
  );

  const identityPopoverEl = rolePopoverOpen ? (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 119 }}
        onClick={() => setRolePopoverOpen(false)}
      />
      <div className="identity-popover">
        <div className="identity-popover-head">
          <div>
            <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{roleMeta.userName}</span>
              <span className="tag tag-blue">{getRoleMeta(realRole).badge}</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
              部门：{sessionInfo?.department || getRoleMeta(realRole).department}
            </div>
            {sessionInfo?.selfId && (
              <div style={{ fontSize: 11, color: 'var(--text-4)', fontFamily: 'monospace', marginTop: 2 }}>
                {sessionInfo.selfId}
              </div>
            )}
          </div>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-2)', padding: '8px 12px', background: 'var(--bg)', borderRadius: 6, margin: '8px 0' }}>
          {roleMeta.desc}
        </div>

        {isRealAdmin && (
          <>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              style={{ width: '100%', justifyContent: 'center', marginBottom: 10 }}
              onClick={() => {
                setPreviewRole(null);
                setRolePopoverOpen(false);
                setActiveNav('user_perms');
              }}
            >
              <ShieldCheck size={14} /> 打开「用户与权限管理」
            </button>

            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-3)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
              <Eye size={12} /> 角色视角模拟（仅管理员预览体验）
            </div>
            <div className="role-preview-list">
              {ROLES.map((r) => {
                const isCurrent = role === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    className={`role-preview-item ${isCurrent ? 'active' : ''}`}
                    onClick={() => {
                      if (r.id === realRole) {
                        setPreviewRole(null);
                        pushToast('已恢复真实归口管理员视角');
                      } else {
                        setPreviewRole(r.id);
                        pushToast(`正在以「${r.name}」视角预览菜单与数据权限`);
                      }
                      setRolePopoverOpen(false);
                    }}
                  >
                    <span>{r.name}</span>
                    <span className="tag tag-gray" style={{ fontSize: 10 }}>
                      {r.id === realRole ? '真实身份' : isCurrent ? '预览中' : '切换'}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        <div style={{ borderTop: '1px solid var(--border-light)', marginTop: 10, paddingTop: 8 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ width: '100%', justifyContent: 'center', color: 'var(--danger)' }}
            onClick={async () => {
              await api.logout().catch(() => {});
              window.location.href = '/?logout=1';
            }}
          >
            <LogOut size={13} /> 退出登录
          </button>
        </div>
      </div>
    </>
  ) : null;

  return (
    <div className="app-shell">
      {/* 桌面端顶部栏（真手机端隐藏，改由超薄毛玻璃悬浮顶栏接管，释放屏幕空间） */}
      {!isRealMobile && (
      <header className="topbar">
        <div className="brand">
          <img
            src="/logo.png"
            alt="会议精灵"
            style={{ width: 30, height: 30, borderRadius: 8, objectFit: 'contain' }}
          />
          <span>会议精灵 · AI 会议质检</span>
          {isEmployeeOnlyView && !isMobileMode ? (
            <nav className="topbar-nav" aria-label="主导航">
              <button
                type="button"
                className={`topbar-nav-btn ${activeNav === 'booking' && bookingSubTab === 'matrix' ? 'active' : ''}`}
                onClick={() => {
                  setBookingSubTab('matrix');
                  navigateTo('booking');
                }}
              >
                <Building2 size={15} /> 会议室（{rooms.length}）
              </button>
              <button
                type="button"
                className={`topbar-nav-btn ${activeNav === 'booking' && bookingSubTab === 'mine' ? 'active' : ''}`}
                onClick={() => {
                  setBookingSubTab('mine');
                  navigateTo('booking');
                }}
              >
                <Calendar size={15} /> 我的预约与历史日程（{myBookings.length}）
              </button>
              <button
                type="button"
                className={`topbar-nav-btn ${activeNav === 'qc_user' ? 'active' : ''}`}
                onClick={() => navigateTo('qc_user')}
              >
                <Sparkles size={15} /> AI 会议质检
                {qcRecords.length > 0 ? `（${qcRecords.length}）` : ''}
              </button>
            </nav>
          ) : !isEmployeeOnlyView ? (
            <>
              {sysStatus?.feishuReady ? (
                <span className="tag tag-green">
                  <CheckCircle2 size={12} /> 飞书已连通（{sysStatus.buildingsCount} 职场 / {sysStatus.roomsCount} 间）
                </span>
              ) : (
                <span className="tag tag-orange">飞书状态检测中</span>
              )}
              {sysStatus && !sysStatus.aiEngine.llmConfigured && (
                <span
                  className="tag tag-orange"
                  title="请在 K8s meeting-elf-llm-secret 中填入 OPENAI_API_KEY 后重启 meeting-elf-ai"
                >
                  <AlertTriangle size={12} /> 大模型 Key 未配置（当前为规则降级模式）
                </span>
              )}
              {sysStatus?.aiEngine.llmConfigured && (
                <span className="tag tag-purple">
                  <Sparkles size={12} /> A组 LLM：{sysStatus.aiEngine.llmModel}
                </span>
              )}
              {sysStatus?.aiShadow?.enabled && (
                <span
                  className={`tag ${sysStatus.aiShadow.connected ? 'tag-blue' : 'tag-orange'}`}
                  title="三裁判民主投票团（3 × DeepSeek-v4.1-flash 独立席位对照主检 Qwen4-Max 投票）"
                >
                  <Cpu size={12} /> 三裁判团：3× {sysStatus.aiShadow.llmModel || 'deepseek-v4.1-flash-1017'}
                  {sysStatus.aiShadow.connected ? '（已连通）' : '（启动中）'}
                </span>
              )}
            </>
          ) : null}
        </div>

        <div className="topbar-controls">
          {isRealAdmin && (
            <button
              className={`btn btn-sm ${mobilePreview ? 'btn-primary' : ''}`}
              onClick={() => setMobilePreview((v) => !v)}
            >
              {mobilePreview ? <Monitor size={14} /> : <Smartphone size={14} />}
              {mobilePreview ? '桌面视图' : 'H5 预览'}
            </button>
          )}

          {/* 身份与权限胶囊 */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className={`identity-pill ${previewRole ? 'is-previewing' : ''}`}
              onClick={() => setRolePopoverOpen((v) => !v)}
            >
              <span style={{ fontWeight: 600 }}>{roleMeta.userName}</span>
              <span className={`tag ${previewRole ? 'tag-orange' : 'tag-blue'}`}>
                {previewRole ? `预览·${roleMeta.badge}` : roleMeta.badge}
              </span>
              <ChevronDown size={13} color="var(--text-3)" />
            </button>
            {identityPopoverEl}
          </div>

          <button
            className="btn btn-sm"
            title="退出登录"
            onClick={async () => {
              await api.logout().catch(() => {});
              window.location.href = '/?logout=1';
            }}
          >
            <LogOut size={14} />
          </button>
        </div>
      </header>
      )}

      {/* 管理员角色视角预览提醒条 */}
      {isRealAdmin && previewRole && (
        <div className="role-preview-banner">
          <span>
            <Eye size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
            当前正在以 <strong>「{roleMeta.name}」</strong> 视角预览权限边界（菜单入口、敏感字段与 H5 底部导航均已按该角色实时生效）
          </span>
          <button
            className="btn btn-sm"
            style={{ background: '#fff' }}
            onClick={() => {
              setPreviewRole(null);
              pushToast('已恢复归口部门管理员视角');
            }}
          >
            恢复管理员视角
          </button>
        </div>
      )}

      <div className="app-body">
        {!isMobileMode && !isEmployeeOnlyView && (
          <aside className="sidebar">
            <div className="sidebar-group-title">用户端</div>
            <button
              className={`nav-item ${activeNav === 'booking' ? 'active' : ''}`}
              onClick={() => navigateTo('booking')}
            >
              <span className="nav-item-left">
                <Calendar size={16} /> 会议室预约
              </span>
            </button>
            <button
              className={`nav-item ${activeNav === 'qc_user' ? 'active' : ''}`}
              onClick={() => navigateTo('qc_user')}
            >
              <span className="nav-item-left">
                <Sparkles size={16} /> AI 会议质检
              </span>
            </button>

            {(canSeeExecDashboard(role) ||
              canSeeDeptDashboard(role) ||
              canSeeAdminMeetings(role) ||
              canSeeQcGovernance(role) ||
              canSeeUserPermissions(role)) && (
              <div className="sidebar-group-title" style={{ marginTop: 10 }}>
                管理与治理
              </div>
            )}

            {canSeeExecDashboard(role) && (
              <button
                className={`nav-item ${activeNav === 'exec_dash' ? 'active' : ''}`}
                onClick={() => navigateTo('exec_dash')}
              >
                <span className="nav-item-left">
                  <BarChart3 size={16} /> 管理层看板
                </span>
              </button>
            )}

            {canSeeDeptDashboard(role) && (
              <button
                className={`nav-item ${activeNav === 'dept_dash' ? 'active' : ''}`}
                onClick={() => navigateTo('dept_dash')}
              >
                <span className="nav-item-left">
                  <Building2 size={16} /> 部门看板
                </span>
              </button>
            )}

            {canSeeAdminMeetings(role) && (
              <button
                className={`nav-item ${activeNav === 'admin_meetings' ? 'active' : ''}`}
                onClick={() => navigateTo('admin_meetings')}
              >
                <span className="nav-item-left">
                  <ClipboardList size={16} /> 会议管理
                </span>
              </button>
            )}

            {canSeeQcGovernance(role) && (
              <button
                className={`nav-item ${activeNav === 'qc_gov' ? 'active' : ''}`}
                onClick={() => navigateTo('qc_gov')}
              >
                <span className="nav-item-left">
                  <Cpu size={16} /> AI 质检管理
                </span>
                {pendingAppealCount > 0 && (
                  <span className="nav-badge">{pendingAppealCount}</span>
                )}
              </button>
            )}

            {canSeeUserPermissions(role) && (
              <button
                className={`nav-item ${activeNav === 'user_perms' ? 'active' : ''}`}
                onClick={() => navigateTo('user_perms')}
              >
                <span className="nav-item-left">
                  <ShieldCheck size={16} /> 用户与权限
                </span>
              </button>
            )}
          </aside>
        )}

        {isMobileMode ? (
          <MobilePreviewShell
            activeNav={activeNav}
            onSelectNav={(nav) => navigateTo(nav)}
            role={role}
            roleMeta={roleMeta}
            pendingAppealCount={pendingAppealCount}
            devicePreset={h5DevicePreset}
            onChangePreset={setH5DevicePreset}
            onExitPreview={() => setMobilePreview(false)}
            onRefresh={() => {
              void loadRoomsForDate(selectedDate, true);
              void loadBusinessData(sessionInfo?.account || '');
              pushToast('已刷新飞书会议室与最新质检数据');
            }}
            isRealMobile={isRealMobile && !mobilePreview}
            onToggleIdentity={() => setRolePopoverOpen((v) => !v)}
            identityPopover={isRealMobile ? identityPopoverEl : null}
          >
            {pageContent}
          </MobilePreviewShell>
        ) : (
          <main className="main-content">{pageContent}</main>
        )}
      </div>

      <div className="toast-container">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <Sparkles size={14} color="#7aa7ff" />
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export default App;
