import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlignLeft,
  Bell,
  Briefcase,
  Building2,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  DoorOpen,
  Eye,
  FileText,
  FolderTree,
  Lock,
  MapPin,
  MessageCircle,
  MessageSquarePlus,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  User,
  Users,
  Video,
  X,
} from 'lucide-react';
import { MeetingRoom, RoleMeta, RoomSlotBooking } from '../types';
import { api, FeishuContact, FeishuDeptSearchHit, UserBusyStatus } from '../services/api';
import {
  FeishuPickedDoc,
  invokeFeishuChooseChat,
  invokeFeishuChooseContact,
  invokeFeishuDocsPicker,
  isInFeishuClient,
} from '../utils/feishuSdk';
import { MobileFeishuBooking } from './MobileFeishuBooking';

export interface MyBookingItem {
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
}

interface BookingViewProps {
  rooms: MeetingRoom[];
  bookings: RoomSlotBooking[];
  myBookings: MyBookingItem[];
  selectedDate: string;
  loadingRooms: boolean;
  roomsError: string;
  roleMeta: RoleMeta;
  selfOpenId: string;
  selfAvatar?: string;
  selfNickname?: string;
  selfDeptPath?: string;
  selfTopDept?: string;
  topDepartments?: string[];
  quickContacts: FeishuContact[];
  isAdmin?: boolean;
  isMobile?: boolean;
  controlledSubTab?: 'matrix' | 'mine';
  onChangeSubTab?: (tab: 'matrix' | 'mine') => void;
  hideDesktopSubTabs?: boolean;
  onChangeDate: (dateStr: string) => void;
  onRefreshRooms: () => void;
  onBookingCreated: () => Promise<void>;
  onReleaseBooking: (bookingId: number | string) => Promise<void>;
  onCancelBooking: (bookingId: number | string) => Promise<void>;
  onTriggerFetchQC: (item: MyBookingItem) => Promise<void>;
  onToast: (msg: string) => void;
}

const START_HOUR = 9;
const END_HOUR = 23;
const TOTAL_HOURS = END_HOUR - START_HOUR;
const HOURS = Array.from({ length: TOTAL_HOURS }, (_, i) => START_HOUR + i);

const REMINDER_OPTIONS = [
  { value: 0, label: '日程开始时' },
  { value: 5, label: '提前 5 分钟' },
  { value: 15, label: '提前 15 分钟' },
  { value: 30, label: '提前 30 分钟' },
  { value: 60, label: '提前 1 小时' },
  { value: 1440, label: '提前 1 天' },
];

const AVATAR_PALETTE = ['#3370ff', '#00b42a', '#ff7d00', '#722ed1', '#f53f3f', '#14c9c9', '#eb2f96'];

function pickAvatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

function getShortInitials(name: string): string {
  const s = (name || '').trim();
  if (!s) return '?';
  if (/[\u4e00-\u9fa5]/.test(s)) {
    return s.length >= 2 ? s.slice(-2) : s;
  }
  return s.slice(0, 2).toUpperCase();
}

const ContactAvatar: React.FC<{
  name: string;
  avatar?: string;
  size?: number;
  showSelfCheck?: boolean;
}> = ({ name, avatar, size = 32, showSelfCheck = false }) => {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [avatar]);
  const bg = pickAvatarColor(name || 'user');
  return (
    <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0 }}>
      <span
        className="contact-avatar"
        style={{
          width: size,
          height: size,
          fontSize: Math.max(10, Math.round(size * 0.36)),
          background: avatar && !imgFailed ? '#eef1f6' : bg,
        }}
      >
        {avatar && !imgFailed ? (
          <img src={avatar} alt={name} onError={() => setImgFailed(true)} />
        ) : (
          getShortInitials(name)
        )}
      </span>
      {showSelfCheck && (
        <span
          style={{
            position: 'absolute',
            right: -1,
            bottom: -1,
            width: 11,
            height: 11,
            borderRadius: '50%',
            background: '#00b42a',
            border: '1.5px solid #ffffff',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: '#ffffff',
            fontSize: 7,
            fontWeight: 700,
            lineHeight: 1,
          }}
        >
          ✓
        </span>
      )}
    </span>
  );
};

function renderHighlightedText(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span style={{ color: '#3370ff', fontWeight: 600 }}>{text.slice(idx, idx + q.length)}</span>
      {text.slice(idx + q.length)}
    </>
  );
}

function formatContactLabel(c: FeishuContact): string {
  const nick = (c.nickname || '').trim();
  if (nick && nick.toLowerCase() !== (c.name || '').trim().toLowerCase()) {
    return `${c.name}(${nick})`;
  }
  return c.name;
}

function getShanghaiNow() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utc + 8 * 3600000);
}

function formatDateYMD(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shiftDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function formatDateCN(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const wds = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${y}年${String(m).padStart(2, '0')}月${String(d).padStart(2, '0')}日 (${wds[dt.getDay()]})`;
}

function formatHour(h: number): string {
  const totalMins = clamp(Math.round(h * 60), 0, 23 * 60 + 59);
  const hh = Math.floor(totalMins / 60);
  const mm = totalMins % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function parseTimeToHour(val: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(val.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (Number.isNaN(hh) || Number.isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return (hh * 60 + mm) / 60;
}

function formatDurationCN(startHour: number, endHour: number): string {
  const mins = Math.round((endHour - startHour) * 60);
  if (mins <= 0) return '0分钟';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}分钟`;
  if (m === 0) return `${h}小时`;
  return `${h}小时${m}分`;
}

function nextFiveMinuteHour(now: Date): number {
  const total = now.getHours() * 60 + now.getMinutes();
  const next = Math.min(Math.ceil((total + 1) / 5) * 5, 23 * 60 + 50);
  return next / 60;
}

function formatUnixRange(startUnix: number, endUnix: number): string {
  const s = new Date((startUnix + 8 * 3600) * 1000);
  const e = new Date((endUnix + 8 * 3600) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())} ${pad(s.getUTCHours())}:${pad(s.getUTCMinutes())}–${pad(e.getUTCHours())}:${pad(e.getUTCMinutes())}`;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

interface ActiveDrag {
  roomId: string;
  anchor: number;
  start: number;
  end: number;
  moved: boolean;
  trackRect: DOMRect;
}

export const BookingView: React.FC<BookingViewProps> = ({
  rooms,
  bookings,
  myBookings,
  selectedDate,
  loadingRooms,
  roomsError,
  roleMeta,
  selfOpenId,
  selfAvatar = '',
  selfNickname = '',
  selfDeptPath = '',
  selfTopDept = '',
  topDepartments = [],
  quickContacts,
  isAdmin = false,
  isMobile = false,
  controlledSubTab,
  onChangeSubTab,
  hideDesktopSubTabs = false,
  onChangeDate,
  onRefreshRooms,
  onBookingCreated,
  onReleaseBooking,
  onCancelBooking,
  onTriggerFetchQC,
  onToast,
}) => {
  const [innerSubTab, setInnerSubTab] = useState<'matrix' | 'mine'>('matrix');
  const subTab = controlledSubTab ?? innerSubTab;
  const setSubTab = useCallback(
    (next: 'matrix' | 'mine') => {
      setInnerSubTab(next);
      onChangeSubTab?.(next);
    },
    [onChangeSubTab]
  );

  // 实时上海时间
  const [nowShanghai, setNowShanghai] = useState(() => getShanghaiNow());
  useEffect(() => {
    const t = setInterval(() => setNowShanghai(getShanghaiNow()), 30000);
    return () => clearInterval(t);
  }, []);
  const todayStr = formatDateYMD(nowShanghai);
  const nowMinutes = nowShanghai.getHours() * 60 + nowShanghai.getMinutes();
  const nowHour = nowMinutes / 60;
  const nowLabel = `${String(nowShanghai.getHours()).padStart(2, '0')}:${String(nowShanghai.getMinutes()).padStart(2, '0')}`;

  // 动态提取真实飞书职场/楼层/设备
  const campuses = useMemo(() => {
    const set = new Set<string>();
    rooms.forEach((r) => r.campus && set.add(r.campus));
    return ['全部职场', ...Array.from(set)];
  }, [rooms]);

  const [selectedCampus, setSelectedCampus] = useState<string>('全部职场');
  const [selectedFloor, setSelectedFloor] = useState<string>('全部楼层');
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const [minCapacity, setMinCapacity] = useState<number>(0);

  useEffect(() => {
    if (selectedCampus !== '全部职场' && !campuses.includes(selectedCampus)) {
      setSelectedCampus('全部职场');
    }
  }, [campuses, selectedCampus]);

  const floors = useMemo(() => {
    const set = new Set<string>();
    rooms
      .filter((r) => selectedCampus === '全部职场' || r.campus === selectedCampus)
      .forEach((r) => r.floor && set.add(r.floor));
    return ['全部楼层', ...Array.from(set)];
  }, [rooms, selectedCampus]);

  const allDevices = useMemo(() => {
    const set = new Set<string>();
    rooms.forEach((r) => r.devices.forEach((d) => set.add(d)));
    return Array.from(set);
  }, [rooms]);

  const filteredRooms = useMemo(() => {
    return rooms.filter((r) => {
      if (selectedCampus !== '全部职场' && r.campus !== selectedCampus) return false;
      if (selectedFloor !== '全部楼层' && r.floor !== selectedFloor) return false;
      if (minCapacity > 0 && r.capacity < minCapacity) return false;
      if (selectedDevices.length > 0 && !selectedDevices.every((d) => r.devices.includes(d))) {
        return false;
      }
      return true;
    });
  }, [rooms, selectedCampus, selectedFloor, minCapacity, selectedDevices]);

  // 鼠标按住滑动拖选状态
  const [drag, setDrag] = useState<ActiveDrag | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);

  // 固定图 4 居中浮窗状态
  const [popoverOpen, setPopoverOpen] = useState(false);

  // 飞书官方完整对齐字段
  const [bookingMode, setBookingMode] = useState<'room' | 'online'>('room');
  const [formRoomId, setFormRoomId] = useState<string>('');
  const [formTitle, setFormTitle] = useState('');
  const [formTopicLabel, setFormTopicLabel] = useState('');
  const [topicSuggestions, setTopicSuggestions] = useState<string[]>(['无']);
  const [topicDropdownOpen, setTopicDropdownOpen] = useState(false);
  const [topicError, setTopicError] = useState('');

  // 参会人 + 全公司组织架构树
  const [selectedContacts, setSelectedContacts] = useState<FeishuContact[]>([]);
  const [contactQuery, setContactQuery] = useState('');
  const [contactResults, setContactResults] = useState<FeishuContact[]>([]);
  const [deptResults, setDeptResults] = useState<FeishuDeptSearchHit[]>([]);
  const [contactDropdownOpen, setContactDropdownOpen] = useState(false);
  const [searchingContacts, setSearchingContacts] = useState(false);
  const [userBusyMap, setUserBusyMap] = useState<Record<string, UserBusyStatus>>({});
  const userDaySlotsRef = useRef<
    Map<string, { fetchedAt: number; slots: [number, number][] }>
  >(new Map());
  const [feishuPickerBusy, setFeishuPickerBusy] = useState(false);
  const inFeishuClient = useMemo(() => isInFeishuClient(), []);
  const contactBoxRef = useRef<HTMLDivElement | null>(null);
  const [orgPickerOpen, setOrgPickerOpen] = useState(false);
  const [orgPath, setOrgPath] = useState<{ id: string; name: string }[]>([{ id: '0', name: '全公司组织架构' }]);
  const [orgDepts, setOrgDepts] = useState<{ id: string; name: string; memberCount: number }[]>([]);
  const [orgPeople, setOrgPeople] = useState<FeishuContact[]>([]);
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgError, setOrgError] = useState('');
  const [formAttendeeAbility, setFormAttendeeAbility] = useState('can_invite_others');

  // 时间 / 全天
  const [formStart, setFormStart] = useState<number>(14);
  const [formEnd, setFormEnd] = useState<number>(14.5);
  const [formAllDay, setFormAllDay] = useState(false);

  // 视频 / 会议室 / 地点 / 签到 / 群 / 纪要 / 附件 / 提醒 / 可见性 / 忙闲
  const [formAllowStart, setFormAllowStart] = useState(true);
  const [formMinutesOn, setFormMinutesOn] = useState(true);
  const [formSensitive, setFormSensitive] = useState(false);
  const [formLocation, setFormLocation] = useState('');
  const [formCreateGroup, setFormCreateGroup] = useState(false);
  const [showTimeMore, setShowTimeMore] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [fetchedTopDepts, setFetchedTopDepts] = useState<string[]>([]);
  const [formDocLink, setFormDocLink] = useState('');
  const [formLinkedDocs, setFormLinkedDocs] = useState<FeishuPickedDoc[]>([]);
  const [formDesc, setFormDesc] = useState('');
  const [formAttachments, setFormAttachments] = useState<{ fileToken: string; fileName: string; size: number }[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [formReminders, setFormReminders] = useState<number[]>([5]); // 默认提前 5 分钟，支持多条！
  const [formVisibility, setFormVisibility] = useState('default');
  const [formFreeBusy, setFormFreeBusy] = useState('busy');

  // 飞书一级部门列表：优先使用 /api/session 返回的全公司一级部门，打开弹窗时若为空则兜底拉取一次 org/tree?dept_id=0
  const topDeptOptions = useMemo(() => {
    const base = topDepartments.length > 0 ? topDepartments : fetchedTopDepts;
    const set = new Set<string>();
    base.forEach((d) => {
      const s = (d || '').trim();
      if (s) set.add(s);
    });
    if (selfTopDept.trim()) set.add(selfTopDept.trim());
    return Array.from(set);
  }, [topDepartments, fetchedTopDepts, selfTopDept]);

  const resolvedDefaultDept = useMemo(() => {
    if (selfTopDept.trim()) return selfTopDept.trim();
    if (roleMeta.department && topDeptOptions.includes(roleMeta.department)) {
      return roleMeta.department;
    }
    return topDeptOptions[0] || roleMeta.department || '未分配部门';
  }, [selfTopDept, roleMeta.department, topDeptOptions]);

  const [formDept, setFormDept] = useState(resolvedDefaultDept);

  useEffect(() => {
    if (!popoverOpen || topDepartments.length > 0 || fetchedTopDepts.length > 0) return;
    api
      .getOrgTree('0')
      .then((res) => {
        const names = (res.departments || []).map((d) => d.name).filter(Boolean);
        if (names.length > 0) setFetchedTopDepts(names);
      })
      .catch(() => {});
  }, [popoverOpen, topDepartments.length, fetchedTopDepts.length]);

  useEffect(() => {
    if (resolvedDefaultDept && (!formDept || !topDeptOptions.includes(formDept))) {
      setFormDept(resolvedDefaultDept);
    }
  }, [resolvedDefaultDept, topDeptOptions, formDept]);

  const [confirmNoMinutes, setConfirmNoMinutes] = useState(false);
  const [titleError, setTitleError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [inspectBooking, setInspectBooking] = useState<{
    booking: RoomSlotBooking;
    top: number;
    left: number;
  } | null>(null);

  // 拉取历史「关联事项」联想
  useEffect(() => {
    if (!popoverOpen) return;
    let active = true;
    api
      .suggestTopics(formTopicLabel)
      .then((res) => {
        if (!active) return;
        setTopicSuggestions(Array.from(new Set([...res.items.map((x) => x.name), '无'])));
      })
      .catch(() => active && setTopicSuggestions(['无']));
    return () => {
      active = false;
    };
  }, [popoverOpen, formTopicLabel]);

  // 实时搜索全公司通讯录与部门（带头像、昵称、完整部门路径）
  useEffect(() => {
    if (!popoverOpen) return;
    const q = contactQuery.trim();
    if (!q) {
      setContactResults(quickContacts);
      setDeptResults([]);
      setSearchingContacts(false);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      setSearchingContacts(true);
      api
        .searchContacts(q)
        .then((res) => {
          if (!active) return;
          setContactResults(res.people || []);
          setDeptResults(res.departments || []);
        })
        .catch(() => {
          if (!active) return;
          setContactResults([]);
          setDeptResults([]);
        })
        .finally(() => {
          if (active) setSearchingContacts(false);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [popoverOpen, contactQuery, quickContacts]);

  // 点击选人悬浮框外部时自动收起（拖动滚动条不会误关）
  useEffect(() => {
    if (!contactDropdownOpen) return;
    const handleOutsideClick = (ev: MouseEvent) => {
      if (contactBoxRef.current && !contactBoxRef.current.contains(ev.target as Node)) {
        setContactDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, [contactDropdownOpen]);

  // 实时查询已选参与者在当前时段的飞书日历忙闲状态（仅对个人 open_id 查询，群聊 oc_ 跳过）
  const selectedContactIdsKey = useMemo(
    () =>
      selectedContacts
        .map((c) => c.id)
        .filter((id) => id && id.startsWith('ou_'))
        .join(','),
    [selectedContacts]
  );

  // 融合飞书原生选择器：单击搜索栏直接唤起 tt.chooseChat（同时可选内部同事、外部联系人、内部群与外部群）
  const handleNativeUnifiedPicker = useCallback(async () => {
    if (!inFeishuClient || feishuPickerBusy) return;
    setFeishuPickerBusy(true);
    setContactDropdownOpen(false);
    try {
      const res = await invokeFeishuChooseChat();
      if (res.cancelled || res.items.length === 0) return;

      const resolvedContacts: FeishuContact[] = [];
      try {
        const r = await api.resolveP2PChats(res.items, selectedDate);
        if (r.daySlots) {
          const nowTs = Date.now();
          Object.entries(r.daySlots).forEach(([uid, slots]) => {
            userDaySlotsRef.current.set(`${selectedDate}:${uid}`, {
              fetchedAt: nowTs,
              slots: Array.isArray(slots) ? slots : [],
            });
          });
        }
        (r.items || []).forEach((item) => {
          if (item.kind === 'user' && item.openId && item.openId.startsWith('ou_')) {
            resolvedContacts.push({
              id: item.openId,
              name: item.name,
              nickname: item.nickname || undefined,
              kind: 'user',
              avatar: item.avatar || undefined,
              department: item.department || undefined,
            });
          } else if (item.kind === 'external' && (item.openId || item.chatId)) {
            resolvedContacts.push({
              id: item.openId || item.chatId,
              name: item.name,
              kind: 'external',
              avatar: item.avatar || undefined,
              department: item.department || '外部联系人',
            });
          } else if (item.chatId) {
            resolvedContacts.push({
              id: item.chatId,
              name: item.name,
              kind: 'chat',
              avatar: item.avatar || undefined,
              department: item.department || '飞书群聊（整群受邀）',
            });
          }
        });
      } catch {
        res.items.forEach((it) => {
          const id = it.openId || it.chatId;
          if (!id) return;
          resolvedContacts.push({
            id,
            name: it.name,
            kind: it.openId ? 'user' : it.chatTypeHint === 'p2p' || it.hasUserType ? 'external' : 'chat',
            avatar: it.avatar,
          });
        });
      }

      if (resolvedContacts.length === 0) return;

      let added = 0;
      setSelectedContacts((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const next = [...prev];
        resolvedContacts.forEach((c) => {
          if (c.id && !seen.has(c.id)) {
            seen.add(c.id);
            next.push(c);
            added += 1;
          }
        });
        return next;
      });
      if (added > 0) {
        onToast(`已添加 ${added} 位参与者/群聊`);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e));
    } finally {
      setFeishuPickerBusy(false);
    }
  }, [inFeishuClient, feishuPickerBusy, selectedDate, onToast]);

  const loadOrgNode = useCallback(async (deptId: string) => {
    setOrgLoading(true);
    setOrgError('');
    try {
      const res = await api.getOrgTree(deptId);
      setOrgDepts(res.departments || []);
      setOrgPeople(res.people || []);
    } catch (e) {
      setOrgError(e instanceof Error ? e.message : String(e));
    } finally {
      setOrgLoading(false);
    }
  }, []);

  // 选部门（飞书端内直接唤起原生通讯录选部门并递归展开成员，外部浏览器展开组织树）
  const handlePickDepartment = useCallback(async () => {
    if (!inFeishuClient) {
      const next = !orgPickerOpen;
      setOrgPickerOpen(next);
      if (next) {
        setContactDropdownOpen(false);
        setOrgPath([{ id: '0', name: '全公司组织架构' }]);
        void loadOrgNode('0');
      }
      return;
    }
    if (feishuPickerBusy) return;
    setFeishuPickerBusy(true);
    try {
      const existingUserIds = selectedContacts
        .map((c) => c.id)
        .filter((id) => id.startsWith('ou_'));
      const res = await invokeFeishuChooseContact(existingUserIds);
      if (res.cancelled) return;
      let mergedPeople = [...res.users];
      if (res.departmentIds.length > 0) {
        try {
          const deptRes = await api.resolveDepartmentMembers(res.departmentIds);
          mergedPeople = [...mergedPeople, ...(deptRes.people || [])];
        } catch {
          // 忽略单个部门展开异常
        }
      }
      if (mergedPeople.length === 0) return;
      let added = 0;
      setSelectedContacts((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const next = [...prev];
        mergedPeople.forEach((p) => {
          if (p.id && !seen.has(p.id)) {
            seen.add(p.id);
            next.push({ ...p, kind: 'user' });
            added += 1;
          }
        });
        return next;
      });
      if (added > 0) {
        onToast(`已添加 ${added} 位部门成员`);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e));
    } finally {
      setFeishuPickerBusy(false);
    }
  }, [inFeishuClient, feishuPickerBusy, orgPickerOpen, loadOrgNode, selectedContacts, onToast]);

  // 唤起飞书原生云文档选择器（tt.docsPicker）关联自己的文档
  const handlePickFeishuDocs = useCallback(async () => {
    if (!inFeishuClient || feishuPickerBusy) return;
    setFeishuPickerBusy(true);
    try {
      const res = await invokeFeishuDocsPicker();
      if (res.cancelled || res.docs.length === 0) return;
      let added = 0;
      setFormLinkedDocs((prev) => {
        const seen = new Set(prev.map((d) => d.url));
        const next = [...prev];
        res.docs.forEach((doc) => {
          if (doc.url && !seen.has(doc.url)) {
            seen.add(doc.url);
            next.push(doc);
            added += 1;
          }
        });
        return next;
      });
      if (added > 0) {
        onToast(`已关联 ${added} 篇飞书云文档`);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e));
    } finally {
      setFeishuPickerBusy(false);
    }
  }, [inFeishuClient, feishuPickerBusy, selectedDate, onToast]);
  // 进入页面或切日期时静默预热发起人自己的当日忙闲（打开创建弹窗 0ms 秒出）
  useEffect(() => {
    if (!selfOpenId || !selfOpenId.startsWith('ou_') || selectedDate < todayStr) return;
    const cacheKey = `${selectedDate}:${selfOpenId}`;
    const hit = userDaySlotsRef.current.get(cacheKey);
    if (hit && Date.now() - hit.fetchedAt < 180_000) return;
    const dayStartUnix = Math.floor(new Date(`${selectedDate}T00:00:00+08:00`).getTime() / 1000);
    api
      .getContactsFreeBusy({
        userIds: [selfOpenId],
        date: selectedDate,
        startUnix: dayStartUnix,
        endUnix: dayStartUnix + 86400,
      })
      .then((res) => {
        const st = res.status?.[selfOpenId];
        if (st) {
          userDaySlotsRef.current.set(cacheKey, {
            fetchedAt: Date.now(),
            slots: Array.isArray(st.slots) ? st.slots : [],
          });
        }
      })
      .catch(() => {});
  }, [selfOpenId, selectedDate, todayStr]);

  // 实时计算已选参与者的忙闲状态：本地全天 slots 缓存 0ms 秒算（改时间零延迟），仅对新增未缓存人员发 1 次批量请求
  useEffect(() => {
    if (!popoverOpen || !selectedContactIdsKey) {
      setUserBusyMap({});
      return;
    }
    const dayStartUnix = Math.floor(new Date(`${selectedDate}T00:00:00+08:00`).getTime() / 1000);
    const startUnix = formAllDay ? dayStartUnix : dayStartUnix + Math.round(formStart * 60) * 60;
    const endUnix = formAllDay ? dayStartUnix + 86400 : dayStartUnix + Math.round(formEnd * 60) * 60;
    if (endUnix <= startUnix) {
      setUserBusyMap({});
      return;
    }

    const userIds = selectedContactIdsKey.split(',');
    const nowTs = Date.now();
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const fmtClock = (u: number) => {
      const dt = new Date((u + 8 * 3600) * 1000);
      return `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}`;
    };

    const buildFromCache = () => {
      const out: Record<string, UserBusyStatus> = {};
      userIds.forEach((uid) => {
        const entry = userDaySlotsRef.current.get(`${selectedDate}:${uid}`);
        if (!entry) return;
        let busy = false;
        let conflictRange = '';
        for (const [s, e] of entry.slots) {
          if (startUnix < e && endUnix > s) {
            busy = true;
            conflictRange = `${fmtClock(s)}–${fmtClock(e)}`;
            break;
          }
        }
        out[uid] = { busy, conflictRange: conflictRange || undefined, slots: entry.slots };
      });
      return out;
    };

    // 1) 先用内存缓存 0ms 立即渲染已有人员的忙闲状态
    setUserBusyMap(buildFromCache());

    // 2) 仅对尚未缓存（或超过 3 分钟）的新增人员立刻发起一次批量请求（无 debounce 延迟）
    const missingIds = userIds.filter((uid) => {
      const entry = userDaySlotsRef.current.get(`${selectedDate}:${uid}`);
      return !entry || nowTs - entry.fetchedAt > 180_000;
    });
    if (missingIds.length === 0) return;

    let active = true;
    api
      .getContactsFreeBusy({ userIds: missingIds, date: selectedDate, startUnix, endUnix })
      .then((res) => {
        if (!active) return;
        const fetchedAt = Date.now();
        const stMap = res.status || {};
        missingIds.forEach((uid) => {
          const st = stMap[uid];
          userDaySlotsRef.current.set(`${selectedDate}:${uid}`, {
            fetchedAt,
            slots: Array.isArray(st?.slots) ? st.slots : [],
          });
        });
        setUserBusyMap(buildFromCache());
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [popoverOpen, selectedContactIdsKey, selectedDate, formStart, formEnd, formAllDay]);

  const resetFormDefaults = useCallback(() => {
    setFormTitle('');
    setFormTopicLabel('');
    setFormDesc('');
    setFormDocLink('');
    setFormLinkedDocs([]);
    setFormLocation('');
    setFormAllDay(false);
    setFormAttendeeAbility('can_invite_others');
    setFormAllowStart(true);
    setFormMinutesOn(true);
    setFormSensitive(false);
    setFormCreateGroup(false);
    setShowTimeMore(false);
    setShowAdvanced(false);
    setFormAttachments([]);
    setUploadError('');
    setFormReminders([5]);
    setFormVisibility('default');
    setFormFreeBusy('busy');
    setFormDept(resolvedDefaultDept);
    setConfirmNoMinutes(false);
    setTitleError('');
    setTopicError('');
    setSubmitError('');
    setOrgPickerOpen(false);
    setContactQuery('');
    setContactResults(quickContacts);
    setDeptResults([]);
    setContactDropdownOpen(false);
    setUserBusyMap({});
    if (selfOpenId) {
      setSelectedContacts([
        {
          id: selfOpenId,
          name: roleMeta.userName,
          nickname: selfNickname || undefined,
          avatar: selfAvatar || undefined,
          department: selfDeptPath || selfTopDept || undefined,
        },
      ]);
    } else {
      setSelectedContacts([]);
    }
  }, [selfOpenId, selfAvatar, selfNickname, selfDeptPath, selfTopDept, roleMeta.userName, resolvedDefaultDept, quickContacts]);

  const checkRangeValidation = useCallback(
    (roomId: string, date: string, start: number, end: number, attendees: number, isAllDay = false) => {
      const errors: string[] = [];
      const room = rooms.find((r) => r.id === roomId);
      const duration = Number((end - start).toFixed(2));

      if (!isAllDay && duration <= 0) {
        errors.push('结束时间需晚于开始时间');
      }
      if (date < todayStr || (!isAllDay && date === todayStr && Math.round(start * 60) < nowMinutes)) {
        errors.push('不可为发生在过去的日程预订会议室');
      }
      if (room) {
        if (room.status !== 'active') {
          errors.push(`会议室不可用：${room.statusNote ?? '已停用'}`);
        }
        if (!isAllDay && duration > room.maxDurationHours) {
          errors.push(`预定时长不可超过：${room.maxDurationHours} 小时`);
        }
        if (room.capacity > 0 && attendees > room.capacity) {
          errors.push(`参会人数超过会议室容量（${room.capacity}人）`);
        }
        if (!isAllDay) {
          const overlaps = bookings.some(
            (b) =>
              !b.isOnlineOnly &&
              b.status !== '已取消' &&
              b.roomId === roomId &&
              b.date === date &&
              start < b.startHour + b.durationHours &&
              end > b.startHour
          );
          if (overlaps) {
            errors.push('所选时段与飞书已有预约冲突，请调整时间');
          }
        }
      }
      return errors;
    },
    [rooms, bookings, todayStr, nowMinutes]
  );

  const attendeeCount = Math.max(1, selectedContacts.length);

  const activeVisualSelection = useMemo(() => {
    if (drag) {
      const errs = checkRangeValidation(drag.roomId, selectedDate, drag.start, drag.end, attendeeCount);
      return { roomId: drag.roomId, start: drag.start, end: drag.end, invalid: errs.length > 0 };
    }
    if (popoverOpen && bookingMode === 'room' && formRoomId && !formAllDay) {
      const errs = checkRangeValidation(formRoomId, selectedDate, formStart, formEnd, attendeeCount);
      return { roomId: formRoomId, start: formStart, end: formEnd, invalid: errs.length > 0 };
    }
    return null;
  }, [drag, popoverOpen, bookingMode, formRoomId, formAllDay, selectedDate, formStart, formEnd, attendeeCount, checkRangeValidation]);

  const livePopoverErrors = useMemo(() => {
    if (bookingMode === 'online') {
      const errs: string[] = [];
      if (!formAllDay && Math.round(formEnd * 60) <= Math.round(formStart * 60)) {
        errs.push('结束时间需晚于开始时间');
      }
      if (
        selectedDate < todayStr ||
        (!formAllDay && selectedDate === todayStr && Math.round(formStart * 60) < nowMinutes)
      ) {
        errs.push('不可发起发生在过去时间的线上会议');
      }
      return errs;
    }
    return checkRangeValidation(formRoomId, selectedDate, formStart, formEnd, attendeeCount, formAllDay);
  }, [bookingMode, formRoomId, selectedDate, formStart, formEnd, attendeeCount, formAllDay, todayStr, nowMinutes, checkRangeValidation]);

  const altSlots = useMemo(() => {
    if (bookingMode !== 'room' || !formRoomId || formAllDay) return [];
    const hasConflict = livePopoverErrors.some((e) => e.includes('冲突') || e.includes('过去'));
    if (!hasConflict) return [];
    const duration = Math.min(Math.max(0.5, formEnd - formStart), 2);
    const candidates: number[] = [];
    for (let t = START_HOUR; t + duration <= END_HOUR; t += 0.5) {
      if (selectedDate === todayStr && t < nowHour) continue;
      if (checkRangeValidation(formRoomId, selectedDate, t, t + duration, attendeeCount).length === 0) {
        candidates.push(t);
        if (candidates.length >= 3) break;
      }
    }
    return candidates;
  }, [bookingMode, formRoomId, formAllDay, livePopoverErrors, formStart, formEnd, selectedDate, todayStr, nowHour, attendeeCount, checkRangeValidation]);

  // 鼠标按住开始拖选（30分钟步进）
  const handleTrackMouseDown = (room: MeetingRoom, e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || room.status !== 'active') return;
    if ((e.target as HTMLElement).closest('.gantt-bar')) return;

    // 历史日期不允许拖选或弹出预约窗（仍允许点击已有日程色块查看详情）
    if (selectedDate < todayStr) {
      setInspectBooking(null);
      setPopoverOpen(false);
      onToast('历史日期仅支持查看会议记录，不可预订会议室');
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = clamp(e.clientX - rect.left, 0, rect.width);
    const rawHour = START_HOUR + (relX / rect.width) * TOTAL_HOURS;
    const anchor = clamp(Math.floor(rawHour * 2) / 2, START_HOUR, END_HOUR - 0.5);

    // 今日已完全过去的半小时时段不允许拖选或弹出预约窗
    if (selectedDate === todayStr && Math.round((anchor + 0.5) * 60) <= nowMinutes) {
      setInspectBooking(null);
      setPopoverOpen(false);
      onToast('该时段已过，请选择当前时间之后的空档');
      return;
    }

    const nextDrag: ActiveDrag = {
      roomId: room.id,
      anchor,
      start: anchor,
      end: anchor + 0.5,
      moved: false,
      trackRect: rect,
    };
    dragRef.current = nextDrag;
    setDrag(nextDrag);
    setInspectBooking(null);
    setPopoverOpen(false);
  };

  useEffect(() => {
    if (!drag) return;

    const minAllowedStart =
      selectedDate === todayStr
        ? clamp(Math.floor(nowMinutes / 30) / 2, START_HOUR, END_HOUR - 0.5)
        : START_HOUR;

    const handleMouseMove = (e: MouseEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      const relX = clamp(e.clientX - cur.trackRect.left, 0, cur.trackRect.width);
      const pointerHour = START_HOUR + (relX / cur.trackRect.width) * TOTAL_HOURS;

      let start = cur.anchor;
      let end = cur.anchor + 0.5;
      if (pointerHour >= cur.anchor) {
        start = cur.anchor;
        end = clamp(Math.ceil(pointerHour * 2) / 2, cur.anchor + 0.5, END_HOUR);
      } else {
        start = clamp(Math.floor(pointerHour * 2) / 2, minAllowedStart, cur.anchor);
        end = cur.anchor + 0.5;
      }
      const moved = cur.moved || end - start > 0.5 || start !== cur.anchor;
      const updated: ActiveDrag = { ...cur, start, end, moved };
      dragRef.current = updated;
      setDrag(updated);
    };

    const handleMouseUp = (e: MouseEvent) => {
      const cur = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!cur) return;

      if (selectedDate < todayStr) {
        return;
      }

      // 单击 30 分钟保持 30 分钟（0.5h）；若落在当前正在进行的 30 分钟格内（如 12:36 点 12:30 格），自动顺延到下一个 5 分钟刻度（12:40）方便立即预约
      let finalStart = cur.start;
      let finalEnd = cur.moved ? cur.end : Math.min(cur.start + 0.5, END_HOUR);
      if (selectedDate === todayStr && Math.round(finalEnd * 60) <= nowMinutes) {
        onToast('该时段已过，请选择当前时间之后的空档');
        return;
      }
      if (selectedDate === todayStr && Math.round(finalStart * 60) < nowMinutes && finalEnd * 60 > nowMinutes) {
        finalStart = nextFiveMinuteHour(nowShanghai);
        if (!cur.moved || finalEnd <= finalStart) {
          finalEnd = Math.min(finalStart + 0.5, 23 + 59 / 60);
        }
      }

      setBookingMode('room');
      setFormRoomId(cur.roomId);
      setFormStart(finalStart);
      setFormEnd(finalEnd);
      resetFormDefaults();
      setPopoverOpen(true);
      e.stopPropagation();
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [drag, resetFormDefaults, selectedDate, todayStr, nowMinutes, nowShanghai, onToast]);

  const openQuickCreate = (
    mode: 'room' | 'online',
    preselectRoomId?: string,
    preselectStartHour?: number
  ) => {
    // 若当前停留在历史日期，点击「创建日程 / 线上会议」自动切回今天再弹出，避免带着过去日期报错
    const effectiveDate = selectedDate < todayStr ? todayStr : selectedDate;
    if (selectedDate < todayStr) {
      onChangeDate(todayStr);
    }
    const defaultStart =
      typeof preselectStartHour === 'number' && selectedDate >= todayStr
        ? preselectStartHour
        : effectiveDate === todayStr
        ? nextFiveMinuteHour(nowShanghai)
        : 14;
    setBookingMode(mode);
    setFormRoomId(
      preselectRoomId || filteredRooms.find((r) => r.status === 'active')?.id || rooms[0]?.id || ''
    );
    setFormStart(defaultStart);
    setFormEnd(Math.min(defaultStart + 0.5, 23 + 59 / 60));
    resetFormDefaults();
    setInspectBooking(null);
    setPopoverOpen(true);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingFile(true);
    setUploadError('');
    try {
      const res = await api.uploadAttachment(file);
      setFormAttachments((prev) => [...prev, res]);
      onToast(`附件「${res.fileName}」已上传至飞书`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingFile(false);
      e.target.value = '';
    }
  };

  const handleSaveBooking = async () => {
    setSubmitError('');
    if (!formTitle.trim()) {
      setTitleError('请填写会议主题');
      return;
    }
    if (!formTopicLabel.trim()) {
      setTopicError('关联事项必填，如无历史关联请填「无」');
      return;
    }
    if (livePopoverErrors.length > 0) return;

    if (!formMinutesOn && !formSensitive && !confirmNoMinutes) {
      setConfirmNoMinutes(true);
      return;
    }

    const room = rooms.find((r) => r.id === formRoomId);
    const dayStartUnix = Math.floor(new Date(`${selectedDate}T00:00:00+08:00`).getTime() / 1000);
    const startUnix = formAllDay ? dayStartUnix : dayStartUnix + Math.round(formStart * 60) * 60;
    const endUnix = formAllDay ? dayStartUnix + 86400 : dayStartUnix + Math.round(formEnd * 60) * 60;
    const attendeeUserIds = selectedContacts
      .map((c) => c.id)
      .filter((id) => !id.startsWith('oc_'));
    const attendeeChatIds = selectedContacts
      .map((c) => c.id)
      .filter((id) => id.startsWith('oc_'));
    if (selfOpenId && !attendeeUserIds.includes(selfOpenId)) {
      attendeeUserIds.unshift(selfOpenId);
    }

    const docLines = [
      ...formLinkedDocs.map((d) => `关联会议文档：${d.name} ${d.url}`),
      formDocLink.trim() ? `关联会议文档：${formDocLink.trim()}` : '',
    ].filter(Boolean);

    const combinedDesc = [formDesc.trim(), ...docLines].filter(Boolean).join('\n');

    setSubmitting(true);
    try {
      const res = await api.createBooking({
        title: formTitle.trim(),
        topicLabel: formTopicLabel.trim(),
        bookingType: bookingMode,
        start: startUnix,
        end: endUnix,
        isAllDay: formAllDay,
        recurrence: '',
        roomId: bookingMode === 'room' ? formRoomId : '',
        roomName: bookingMode === 'room' ? room?.name ?? '' : '线上视频会议',
        campus: bookingMode === 'room' ? room?.campus ?? '' : '线上',
        location: formLocation.trim(),
        attendeeIds: attendeeUserIds,
        attendeeChatIds,
        attendeeAbility: formAttendeeAbility,
        allowAttendeesStart: formAllowStart,
        attendeeCount: attendeeUserIds.length + attendeeChatIds.length,
        statDeptName: formDept,
        enableMinutes: formMinutesOn,
        isManualSensitive: formSensitive,
        isRecurring: false,
        description: combinedDesc,
        reminders: formReminders,
        visibility: formVisibility,
        freeBusyStatus: formFreeBusy,
        attachmentTokens: formAttachments.map((a) => a.fileToken),
        createMeetingGroup: formCreateGroup,
      });
      setPopoverOpen(false);
      await onBookingCreated();
      const mno = res.feishu?.meetingNo ? `（会议号 ${res.feishu.meetingNo}）` : '';
      const chatNote = (res.feishu as Record<string, string> | undefined)?.chatWarning
        ? `；注意：${(res.feishu as Record<string, string>).chatWarning}`
        : '';
      onToast(`已写入飞书日程${mno}（含 ${formReminders.length} 条提醒）${chatNote}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const selectedRoomObj = rooms.find((r) => r.id === formRoomId);
  const isPastDate = selectedDate < todayStr;
  const showNowLine = selectedDate === todayStr && nowHour >= START_HOUR && nowHour <= END_HOUR;
  const nowPct = clamp(((nowHour - START_HOUR) / TOTAL_HOURS) * 100, 0, 100);

  // 切到历史日期时自动关闭已打开的创建弹窗；切换任意日期时关闭日程详情浮窗
  useEffect(() => {
    setInspectBooking(null);
    if (selectedDate < todayStr) {
      setPopoverOpen(false);
    }
  }, [selectedDate, todayStr]);

  return (
    <div>
      {/* 顶部子标签与主操作按钮 */}
      {!isMobile && !hideDesktopSubTabs && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button
              className={`tab-btn ${subTab === 'matrix' ? 'active' : ''}`}
              onClick={() => setSubTab('matrix')}
            >
              <Building2 size={15} /> 会议室（{rooms.length}）
            </button>
            <button
              className={`tab-btn ${subTab === 'mine' ? 'active' : ''}`}
              onClick={() => setSubTab('mine')}
            >
              <Calendar size={15} /> 我的预约与历史日程（{myBookings.length}）
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button className="btn btn-sm" onClick={() => openQuickCreate('online')}>
              <Video size={14} /> 线上会议
            </button>
            <button className="btn btn-primary btn-sm" onClick={() => openQuickCreate('room')}>
              <Plus size={14} /> 创建日程
            </button>
          </div>
        </div>
      )}

      {roomsError && (
        <div className="alert alert-danger">
          <AlertCircle size={15} />
          <span>拉取飞书会议室失败：{roomsError}</span>
        </div>
      )}

      {isMobile ? (
        <MobileFeishuBooking
          rooms={filteredRooms}
          allRooms={rooms}
          bookings={bookings}
          myBookings={myBookings}
          selectedDate={selectedDate}
          todayStr={todayStr}
          nowHour={nowHour}
          loadingRooms={loadingRooms}
          campuses={campuses.filter((c) => c !== '全部职场')}
          campusFilter={selectedCampus === '全部职场' ? 'ALL' : selectedCampus}
          onChangeCampus={(v) => setSelectedCampus(v === 'ALL' ? '全部职场' : v)}
          floors={floors.filter((f) => f !== '全部楼层')}
          floorFilter={selectedFloor === '全部楼层' ? 'ALL' : selectedFloor}
          onChangeFloor={(v) => setSelectedFloor(v === 'ALL' ? '全部楼层' : v)}
          allDevices={allDevices}
          deviceFilters={selectedDevices}
          onToggleDevice={(d) =>
            setSelectedDevices((prev) =>
              prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
            )
          }
          onClearDevices={() => setSelectedDevices([])}
          minCapacity={minCapacity}
          onChangeMinCapacity={setMinCapacity}
          onChangeDate={onChangeDate}
          onRefreshRooms={onRefreshRooms}
          onOpenCreate={(mode, rid, stHour) => openQuickCreate(mode, rid, stHour)}
          onInspectBooking={(b, ev) =>
            setInspectBooking({
              booking: b,
              top: Math.min(ev.clientY + 10, window.innerHeight - 190),
              left: Math.min(Math.max(12, ev.clientX - 130), window.innerWidth - 310),
            })
          }
          subTab={subTab}
          onSwitchToMatrix={() => setSubTab('matrix')}
          onSwitchToMine={() => setSubTab('mine')}
          mineContent={
            myBookings.length === 0 ? (
              <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text-3)' }}>
                暂无预约记录，点击右下角 + 即可创建飞书日程
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {myBookings.map((mb) => {
                  const st = new Date(mb.start * 1000);
                  const et = new Date(mb.end * 1000);
                  const dt = `${st.getFullYear()}-${String(st.getMonth() + 1).padStart(2, '0')}-${String(
                    st.getDate()
                  ).padStart(2, '0')}`;
                  const hm = `${String(st.getHours()).padStart(2, '0')}:${String(
                    st.getMinutes()
                  ).padStart(2, '0')}–${String(et.getHours()).padStart(2, '0')}:${String(
                    et.getMinutes()
                  ).padStart(2, '0')}`;
                  return (
                    <div key={mb.id} className="mobile-room-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'flex-start' }}>
                        <div style={{ fontWeight: 600, fontSize: 14 }}>{mb.title}</div>
                        <span className="tag tag-blue" style={{ flexShrink: 0 }}>{mb.status}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
                        {dt} {hm} · {mb.roomName || '线上会议'}
                        {mb.meetingNo ? ` · 会议号 ${mb.meetingNo}` : ''}
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                        {mb.meetingNo && (
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => void onTriggerFetchQC(mb)}
                          >
                            拉取纪要并质检
                          </button>
                        )}
                        {mb.source === 'meeting_elf' && mb.status === '进行中' && (
                          <button
                            className="btn btn-sm"
                            onClick={() => void onReleaseBooking(mb.id)}
                          >
                            提前释放
                          </button>
                        )}
                        {mb.source === 'meeting_elf' && mb.status === '待开始' && (
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={() => void onCancelBooking(mb.id)}
                          >
                            取消预约
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          }
        />
      ) : subTab === 'matrix' ? (
        <>
          {/* 单行筛选工具条 */}
          <div className="matrix-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="date-nav-group">
                <button className="btn btn-sm" onClick={() => onChangeDate(todayStr)}>
                  今天
                </button>
                <button
                  className="btn btn-sm"
                  style={{ padding: '0 7px' }}
                  onClick={() => onChangeDate(shiftDate(selectedDate, -1))}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  className="btn btn-sm"
                  style={{ padding: '0 7px' }}
                  onClick={() => onChangeDate(shiftDate(selectedDate, 1))}
                >
                  <ChevronRight size={14} />
                </button>
                <label className="date-pill-box" style={{ cursor: 'pointer', position: 'relative' }}>
                  <span>{formatDateCN(selectedDate)}</span>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => e.target.value && onChangeDate(e.target.value)}
                    style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
                  />
                  <Calendar size={14} color="var(--text-3)" />
                </label>
              </div>

              <select
                className="select"
                value={selectedCampus}
                onChange={(e) => {
                  setSelectedCampus(e.target.value);
                  setSelectedFloor('全部楼层');
                }}
              >
                {campuses.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                className="select"
                value={selectedFloor}
                onChange={(e) => setSelectedFloor(e.target.value)}
              >
                {floors.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>

              {allDevices.length > 0 && (
                <div style={{ position: 'relative' }}>
                  <button
                    className="btn btn-sm"
                    style={{ height: 32 }}
                    onClick={() => setDeviceMenuOpen((o) => !o)}
                  >
                    设备{selectedDevices.length > 0 ? ` (${selectedDevices.length})` : ''} ▾
                  </button>
                  {deviceMenuOpen && (
                    <div
                      className="card"
                      style={{
                        position: 'absolute',
                        top: 36,
                        left: 0,
                        zIndex: 50,
                        padding: 10,
                        width: 190,
                        maxHeight: 240,
                        overflowY: 'auto',
                        boxShadow: 'var(--shadow-md)',
                      }}
                    >
                      {allDevices.map((dev) => (
                        <label
                          key={dev}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                            padding: '5px 4px',
                            cursor: 'pointer',
                            fontSize: 13,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={selectedDevices.includes(dev)}
                            onChange={() =>
                              setSelectedDevices((prev) =>
                                prev.includes(dev) ? prev.filter((x) => x !== dev) : [...prev, dev]
                              )
                            }
                          />
                          {dev}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  padding: '0 8px',
                  height: 32,
                  gap: 6,
                  background: '#fff',
                  fontSize: 12,
                  color: 'var(--text-2)',
                }}
              >
                <span>容纳人数 ≥</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  style={{ width: 44, border: 'none', outline: 'none', fontSize: 13 }}
                  value={minCapacity || ''}
                  placeholder="不限"
                  onChange={(e) => setMinCapacity(Math.max(0, Number(e.target.value) || 0))}
                />
              </div>

              <button
                className="btn btn-sm"
                style={{ height: 32, padding: '0 9px' }}
                title="强制从飞书刷新实时忙闲"
                disabled={loadingRooms}
                onClick={onRefreshRooms}
              >
                <RefreshCw size={14} className={loadingRooms ? 'ai-sparkle-icon' : ''} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, color: 'var(--text-3)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: '#ddeaff', borderLeft: '2.5px solid #3370ff', display: 'inline-block' }} />
                我的会议
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, background: '#ebedf0', borderLeft: '2.5px solid #9aa1ac', display: 'inline-block' }} />
                他人已预定
              </span>
              {!hideDesktopSubTabs && (
                <span>
                  单击选 30 分钟 · <strong style={{ color: 'var(--primary)' }}>按住横向滑动</strong>选任意时长
                </span>
              )}
              {hideDesktopSubTabs && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginLeft: 4 }}>
                  <button className="btn btn-sm" onClick={() => openQuickCreate('online')}>
                    <Video size={14} /> 线上会议
                  </button>
                  <button className="btn btn-primary btn-sm" onClick={() => openQuickCreate('room')}>
                    <Plus size={14} /> 创建日程
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 二维时间轴矩阵 */}
          <div className="matrix-shell" style={{ position: 'relative' }} onClick={() => setDeviceMenuOpen(false)}>
            {loadingRooms && rooms.length > 0 && (
              <div className="matrix-loading-pill">
                <RefreshCw size={13} className="ai-sparkle-icon" />
                <span>正在同步 {selectedDate} 飞书会议室日程…</span>
              </div>
            )}
            <div className="matrix-scroll">
              <div className="matrix-canvas">
                <div className="matrix-header-row">
                  <div className="matrix-left-head">会议室（{filteredRooms.length}）</div>
                  <div className="matrix-time-axis">
                    {HOURS.map((h) => {
                      // 修复图2重影：当高亮起止时刻正好落在整点时隐藏底层静态标签
                      const hideStatic =
                        activeVisualSelection &&
                        (Math.abs(activeVisualSelection.start - h) < 0.3 ||
                          Math.abs(activeVisualSelection.end - h) < 0.3);
                      return (
                        <div key={h} className="matrix-hour-label">
                          <span style={{ opacity: hideStatic ? 0 : 1 }}>
                            {`${String(h).padStart(2, '0')}:00`}
                          </span>
                        </div>
                      );
                    })}

                    {activeVisualSelection && (
                      <>
                        <div
                          className="matrix-now-label"
                          style={{
                            zIndex: 22,
                            left: `${clamp(((activeVisualSelection.start - START_HOUR) / TOTAL_HOURS) * 100, 0, 100)}%`,
                          }}
                        >
                          <span
                            style={{
                              background: '#ffffff',
                              padding: '1px 5px',
                              borderRadius: 4,
                              color: activeVisualSelection.invalid ? 'var(--danger)' : 'var(--primary)',
                            }}
                          >
                            {formatHour(activeVisualSelection.start)}
                          </span>
                        </div>
                        <div
                          className="matrix-now-label"
                          style={{
                            zIndex: 22,
                            left: `${clamp(((activeVisualSelection.end - START_HOUR) / TOTAL_HOURS) * 100, 0, 100)}%`,
                          }}
                        >
                          <span
                            style={{
                              background: '#ffffff',
                              padding: '1px 5px',
                              borderRadius: 4,
                              color: activeVisualSelection.invalid ? 'var(--danger)' : 'var(--primary)',
                            }}
                          >
                            {formatHour(activeVisualSelection.end)}
                          </span>
                        </div>
                      </>
                    )}

                    {showNowLine && (
                      <div className="matrix-now-label" style={{ left: `${nowPct}%` }}>
                        <span>{nowLabel}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="matrix-body" style={loadingRooms && rooms.length > 0 ? { opacity: 0.55, transition: 'opacity 0.15s' } : undefined}>
                  {showNowLine && (
                    <div
                      className="matrix-now-line"
                      style={{ left: `calc(218px + (100% - 218px) * ${nowPct / 100})` }}
                    />
                  )}

                  {activeVisualSelection && (
                    <>
                      <div
                        className={`matrix-guide-line ${activeVisualSelection.invalid ? 'invalid' : ''}`}
                        style={{
                          left: `calc(218px + (100% - 218px) * ${clamp(
                            (activeVisualSelection.start - START_HOUR) / TOTAL_HOURS,
                            0,
                            1
                          )})`,
                        }}
                      />
                      <div
                        className={`matrix-guide-line ${activeVisualSelection.invalid ? 'invalid' : ''}`}
                        style={{
                          left: `calc(218px + (100% - 218px) * ${clamp(
                            (activeVisualSelection.end - START_HOUR) / TOTAL_HOURS,
                            0,
                            1
                          )})`,
                        }}
                      />
                    </>
                  )}

                  {/* 骨架屏替代大段空白等待 */}
                  {loadingRooms && rooms.length === 0 ? (
                    Array.from({ length: 8 }).map((_, idx) => (
                      <div key={idx} className="matrix-row" style={{ opacity: 0.6 }}>
                        <div className="matrix-room-cell">
                          <div style={{ height: 14, width: '70%', background: '#eceef2', borderRadius: 4 }} />
                          <div style={{ height: 10, width: '45%', background: '#f2f3f5', borderRadius: 4, marginTop: 6 }} />
                        </div>
                        <div className="matrix-track">
                          {HOURS.map((h) => (
                            <div key={h} className="matrix-grid-cell" />
                          ))}
                        </div>
                      </div>
                    ))
                  ) : filteredRooms.length === 0 ? (
                    <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-3)' }}>
                      没有符合条件的会议室，请调整职场、楼层或设备筛选
                    </div>
                  ) : (
                    filteredRooms.map((room) => {
                      const roomBookings = bookings.filter(
                        (b) =>
                          !b.isOnlineOnly &&
                          b.status !== '已取消' &&
                          b.roomId === room.id &&
                          b.date === selectedDate
                      );
                      const rowSel =
                        activeVisualSelection && activeVisualSelection.roomId === room.id
                          ? activeVisualSelection
                          : null;

                      return (
                        <div key={room.id} className="matrix-row">
                          <div
                            className="matrix-room-cell"
                            title={`${room.campus} · ${room.floor} · 容量 ${room.capacity}人`}
                          >
                            <div className="matrix-room-name-line">
                              <span className="matrix-room-name">{room.name}</span>
                              {room.requiresApproval && <span className="badge-approval">需审批</span>}
                              {room.status !== 'active' && <span className="badge-approval">已停用</span>}
                            </div>
                            <div className="matrix-room-meta">
                              <Users size={11} />
                              <span>{room.capacity}</span>
                              {room.devices.length > 0 && (
                                <>
                                  <span>|</span>
                                  <span>{room.devices.join('-')}</span>
                                </>
                              )}
                            </div>
                          </div>

                          <div
                            className={`matrix-track ${room.status !== 'active' ? 'maintenance' : ''} ${
                              isPastDate ? 'past-day' : ''
                            }`}
                            onMouseDown={(e) => handleTrackMouseDown(room, e)}
                          >
                            {room.status !== 'active' ? (
                              <div
                                style={{
                                  gridColumn: '1 / -1',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontSize: 12,
                                  color: 'var(--text-3)',
                                }}
                              >
                                {room.statusNote ?? '该会议室在飞书后台已停用'}
                              </div>
                            ) : (
                              <>
                                {HOURS.map((h) => (
                                  <div key={h} className="matrix-grid-cell" />
                                ))}

                                {showNowLine && (
                                  <div className="matrix-past-mask" style={{ width: `${nowPct}%` }} />
                                )}
                                {selectedDate < todayStr && (
                                  <div className="matrix-past-mask" style={{ width: '100%' }} />
                                )}

                                {roomBookings.map((b) => {
                                  const clampedStart = Math.max(START_HOUR, b.startHour);
                                  const clampedEnd = Math.min(END_HOUR, b.startHour + b.durationHours);
                                  if (clampedEnd <= clampedStart) return null;
                                  const leftPct = ((clampedStart - START_HOUR) / TOTAL_HOURS) * 100;
                                  const widthPct = ((clampedEnd - clampedStart) / TOTAL_HOURS) * 100;
                                  const isMine =
                                    Boolean(b.isMine) ||
                                    (Boolean(selfOpenId) && b.organizerId === selfOpenId) ||
                                    (Boolean(roleMeta.userName) && b.organizer === roleMeta.userName);
                                  const hideTitle = b.isSensitive || (!isAdmin && !isMine);
                                  const cls = isMine
                                    ? 'mine'
                                    : b.status === '审批中'
                                    ? 'approval'
                                    : 'other';
                                  const orgDisplay =
                                    b.organizerNick &&
                                    b.organizerNick.toLowerCase() !== (b.organizer || '').toLowerCase()
                                      ? `${b.organizer} (${b.organizerNick})`
                                      : b.organizer;
                                  return (
                                    <div
                                      key={b.id}
                                      className={`gantt-bar ${cls}`}
                                      style={{
                                        left: `calc(${leftPct}% + 1px)`,
                                        width: `calc(${widthPct}% - 2px)`,
                                      }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setPopoverOpen(false);
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        setInspectBooking({
                                          booking: { ...b, isMine, roomCapacity: b.roomCapacity || room.capacity },
                                          top: clamp(rect.bottom + 8, 68, window.innerHeight - 250),
                                          left: clamp(rect.left, 16, window.innerWidth - 385),
                                        });
                                      }}
                                    >
                                      <div
                                        style={{
                                          fontSize: 12,
                                          fontWeight: 500,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {b.isSensitive ? (
                                          <>
                                            <Lock size={10} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                                            已预定
                                          </>
                                        ) : hideTitle ? (
                                          '已预定'
                                        ) : (
                                          b.title
                                        )}
                                      </div>
                                      <div
                                        style={{
                                          fontSize: 11,
                                          opacity: 0.85,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {orgDisplay}
                                      </div>
                                    </div>
                                  );
                                })}

                                {rowSel && (
                                  <div
                                    className={`drag-selection-block ${rowSel.invalid ? 'invalid' : ''}`}
                                    style={{
                                      left: `${clamp(((rowSel.start - START_HOUR) / TOTAL_HOURS) * 100, 0, 100)}%`,
                                      width: `${clamp(
                                        ((Math.min(rowSel.end, END_HOUR) - Math.max(rowSel.start, START_HOUR)) /
                                          TOTAL_HOURS) *
                                          100,
                                        0,
                                        100
                                      )}%`,
                                    }}
                                  >
                                    {formatHour(rowSel.start)}–{formatHour(rowSel.end)}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* 我的预约与飞书历史日程 */
        <div className="card card-pad">
          {hideDesktopSubTabs && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 12,
              }}
            >
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
                我的预约与历史日程（{myBookings.length}）
              </span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="btn btn-sm" onClick={() => openQuickCreate('online')}>
                  <Video size={14} /> 线上会议
                </button>
                <button className="btn btn-primary btn-sm" onClick={() => openQuickCreate('room')}>
                  <Plus size={14} /> 创建日程
                </button>
              </div>
            </div>
          )}
          {myBookings.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-3)' }}>
              暂无通过会议精灵创建的预约记录，回到时间轴按住拖动即可创建真实飞书日程。
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 250, maxWidth: 250 }}>会议主题 / 关联事项</th>
                    <th>时间与会议号</th>
                    <th>会议室 / 来源</th>
                    <th>发起人 / 部门</th>
                    <th style={{ minWidth: 190 }}>部门基因</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {myBookings.map((b) => {
                    const geneStyles = [
                      { bg: '#eef4ff', color: '#245bdb', border: '#cfe0ff' },
                      { bg: '#ecfdf5', color: '#047857', border: '#bbf7d0' },
                      { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe' },
                      { bg: '#fff7ed', color: '#c2410c', border: '#fed7aa' },
                      { bg: '#ecfeff', color: '#0e7490', border: '#a5f3fc' },
                      { bg: '#fdf2f8', color: '#be185d', border: '#fbcfe8' },
                    ];
                    const pickGeneStyle = (dept: string) => {
                      let h = 0;
                      for (let i = 0; i < dept.length; i += 1) {
                        h = (h * 31 + dept.charCodeAt(i)) >>> 0;
                      }
                      return geneStyles[h % geneStyles.length];
                    };
                    return (
                      <tr key={String(b.id)}>
                        <td
                          style={{
                            width: 250,
                            maxWidth: 250,
                            whiteSpace: 'normal',
                            wordBreak: 'break-word',
                            lineHeight: '20px',
                          }}
                        >
                          <div style={{ fontWeight: 500, wordBreak: 'break-word' }}>
                            {b.title}
                            {b.isSensitive && (
                              <span className="tag tag-gray" style={{ marginLeft: 6 }}>
                                敏感豁免
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 2 }}>
                            关联事项：{b.topicLabel || '无'}
                          </div>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div>{formatUnixRange(b.start, b.end)}</div>
                          {b.meetingNo && (
                            <div style={{ fontSize: 12, color: 'var(--primary)' }}>
                              会议号：{b.meetingNo}
                            </div>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div>{b.roomName}</div>
                          <span className="tag tag-gray">
                            {b.source === 'feishu_calendar' ? '飞书历史日程' : '会议精灵'}
                          </span>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {b.organizer} · {b.department}
                        </td>
                        <td style={{ maxWidth: 260, whiteSpace: 'normal' }}>
                          {b.genes && b.genes.length > 0 ? (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                              {b.genes.map((g) => {
                                const st = pickGeneStyle(g.dept);
                                return (
                                  <span
                                    key={g.dept}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3,
                                      padding: '2px 8px',
                                      borderRadius: 999,
                                      fontSize: 11,
                                      fontWeight: 500,
                                      background: st.bg,
                                      color: st.color,
                                      border: `1px solid ${st.border}`,
                                      lineHeight: '16px',
                                    }}
                                    title={`参与成员所属最细部门：${g.dept}（${g.count}人）`}
                                  >
                                    <span>{g.dept}</span>
                                    {g.count > 1 && (
                                      <span style={{ opacity: 0.78, fontSize: 10 }}>×{g.count}</span>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>—</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <span
                            className={`tag ${
                              b.status === '进行中'
                                ? 'tag-green'
                                : b.status === '审批中'
                                ? 'tag-orange'
                                : b.status === '已取消'
                                ? 'tag-gray'
                                : 'tag-blue'
                            }`}
                          >
                            {b.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 创建日程浮窗：移动端采用飞书原生全屏 Sheet；桌面端用 margin:0 auto 居中，避免 popFade 动画覆盖 transform 导致瞬移 */}
      {popoverOpen && (
        <div
          className={`quick-popover ${isMobile ? 'quick-popover-mobile' : ''}`}
          style={
            isMobile
              ? undefined
              : {
                  top: 56,
                  left: 0,
                  right: 0,
                  margin: '0 auto',
                  width: 560,
                  maxHeight: 'calc(100vh - 76px)',
                }
          }
          onClick={(e) => e.stopPropagation()}
        >
          {/* 顶栏 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: isMobile ? '12px 14px 10px' : '12px 18px 6px',
              borderBottom: '1px solid var(--border-light)',
              flexShrink: 0,
            }}
          >
            {isMobile ? (
              <>
                <button
                  className="fs-sheet-link"
                  onClick={() => setPopoverOpen(false)}
                >
                  取消
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    className={`chip ${bookingMode === 'room' ? 'active' : ''}`}
                    style={{ height: 26, fontSize: 12 }}
                    onClick={() => setBookingMode('room')}
                  >
                    订会议室
                  </button>
                  <button
                    className={`chip ${bookingMode === 'online' ? 'active' : ''}`}
                    style={{ height: 26, fontSize: 12 }}
                    onClick={() => setBookingMode('online')}
                  >
                    纯线上
                  </button>
                </div>
                <button
                  className="fs-sheet-link primary"
                  disabled={
                    submitting ||
                    !formTitle.trim() ||
                    !formTopicLabel.trim() ||
                    livePopoverErrors.length > 0
                  }
                  onClick={() => void handleSaveBooking()}
                >
                  {submitting ? '保存中...' : '保存'}
                </button>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontWeight: 600, fontSize: 15 }}>创建日程</span>
                  <button
                    className={`chip ${bookingMode === 'room' ? 'active' : ''}`}
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => setBookingMode('room')}
                  >
                    订会议室
                  </button>
                  <button
                    className={`chip ${bookingMode === 'online' ? 'active' : ''}`}
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => setBookingMode('online')}
                  >
                    纯线上会议
                  </button>
                </div>
                <button
                  className="btn btn-sm"
                  style={{ border: 'none', padding: '0 6px' }}
                  onClick={() => setPopoverOpen(false)}
                >
                  <X size={16} />
                </button>
              </>
            )}
          </div>

          {/* 滚动表单主体（严格对齐飞书官方字段顺序） */}
          <div style={{ padding: isMobile ? '12px 14px 28px' : '12px 20px 16px', overflowY: 'auto', flex: 1 }}>
            {/* 1. 添加主题（飞书蓝底纹 + 精致必填胶囊） */}
            <div style={{ marginBottom: 12 }}>
              <div
                className={`quick-title-box ${titleError ? 'has-error' : formTitle.trim() ? 'is-filled' : ''}`}
              >
                <input
                  autoFocus={!isMobile}
                  className="quick-title-input"
                  placeholder="添加主题"
                  value={formTitle}
                  onChange={(e) => {
                    setFormTitle(e.target.value);
                    setTitleError('');
                  }}
                />
                {!formTitle.trim() && <span className="quick-title-required-badge">必填</span>}
              </div>
              {titleError && (
                <div className="error-text" style={{ marginTop: 4 }}>
                  <AlertCircle size={12} /> {titleError}
                </div>
              )}
            </div>

            {/* 1.5 必填：关联事项 */}
            <div className="quick-row" style={{ position: 'relative' }}>
              <Sparkles size={15} className="quick-row-icon" color="var(--primary)" />
              <div style={{ flex: 1 }}>
                <input
                  className={`input ${topicError ? 'input-error' : ''}`}
                  style={{ width: '100%', height: 32, fontSize: 13 }}
                  placeholder="关联事项必填（如：打样在库物料处理），无关联可填「无」"
                  value={formTopicLabel}
                  onFocus={() => setTopicDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setTopicDropdownOpen(false), 160)}
                  onChange={(e) => {
                    setFormTopicLabel(e.target.value);
                    setTopicError('');
                    setTopicDropdownOpen(true);
                  }}
                />
                {topicError && (
                  <div className="error-text">
                    <AlertCircle size={12} /> {topicError}
                  </div>
                )}
                {topicDropdownOpen && topicSuggestions.length > 0 && (
                  <div
                    className="card"
                    style={{
                      position: 'absolute',
                      top: 36,
                      left: 27,
                      right: 0,
                      zIndex: 60,
                      padding: 6,
                      boxShadow: 'var(--shadow-md)',
                      maxHeight: 140,
                      overflowY: 'auto',
                    }}
                  >
                    <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '2px 6px 4px' }}>
                      历史关联事项联想：
                    </div>
                    {topicSuggestions
                      .filter(
                        (s) =>
                          !formTopicLabel.trim() ||
                          s.toLowerCase().includes(formTopicLabel.trim().toLowerCase())
                      )
                      .map((item) => (
                        <div
                          key={item}
                          onMouseDown={() => {
                            setFormTopicLabel(item);
                            setTopicError('');
                            setTopicDropdownOpen(false);
                          }}
                          style={{ padding: '5px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 12 }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--bg)')}
                          onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                        >
                          {item}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>

            {/* 2. 参与者：飞书原生风格悬浮滚动选人/选部门 + 头像 + 忙闲冲突提示 */}
            <div className="quick-row">
              <Users size={15} className="quick-row-icon" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div ref={contactBoxRef} style={{ position: 'relative', marginBottom: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <div style={{ position: 'relative', flex: 1 }}>
                      <Search
                        size={13}
                        style={{
                          position: 'absolute',
                          left: 9,
                          top: 8,
                          color: 'var(--text-3)',
                          pointerEvents: 'none',
                        }}
                      />
                      {inFeishuClient ? (
                        <button
                          type="button"
                          className="input"
                          disabled={feishuPickerBusy}
                          onClick={() => void handleNativeUnifiedPicker()}
                          style={{
                            width: '100%',
                            height: 30,
                            paddingLeft: 28,
                            paddingRight: 10,
                            fontSize: 12,
                            textAlign: 'left',
                            color: 'var(--text-3)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            background: '#ffffff',
                          }}
                        >
                          <span
                            style={{
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            添加联系人、群聊或外部成员...
                          </span>
                        </button>
                      ) : (
                        <>
                          <input
                            className="input"
                            style={{ width: '100%', height: 30, paddingLeft: 28, paddingRight: contactQuery ? 24 : 8, fontSize: 12 }}
                            placeholder="添加联系人、拼音或部门..."
                            value={contactQuery}
                            onFocus={() => {
                              if (contactQuery.trim()) setContactDropdownOpen(true);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setContactDropdownOpen(false);
                            }}
                            onChange={(e) => {
                              const v = e.target.value;
                              setContactQuery(v);
                              setContactDropdownOpen(Boolean(v.trim()));
                            }}
                          />
                          {contactQuery && (
                            <button
                              type="button"
                              onClick={() => {
                                setContactQuery('');
                                setContactDropdownOpen(false);
                              }}
                              style={{
                                position: 'absolute',
                                right: 6,
                                top: 6,
                                border: 'none',
                                background: 'transparent',
                                color: 'var(--text-3)',
                                cursor: 'pointer',
                                padding: 2,
                                display: 'inline-flex',
                              }}
                            >
                              <X size={13} />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* 飞书原生风格悬浮可滚动搜索结果（覆盖在表单上方，不顶动下方卡片） */}
                  {contactDropdownOpen && contactQuery.trim() && (
                    <div className="contact-float-dropdown">
                      {searchingContacts ? (
                        <div style={{ padding: '14px 10px', fontSize: 12, color: 'var(--text-3)', textAlign: 'center' }}>
                          正在搜索飞书通讯录与部门...
                        </div>
                      ) : contactResults.length === 0 && deptResults.length === 0 ? (
                        <div style={{ padding: '14px 10px', fontSize: 12, color: 'var(--text-3)', textAlign: 'center' }}>
                          未找到匹配同事或部门，可尝试输入拼音/中文或点击右侧「按部门选人」
                        </div>
                      ) : (
                        <>
                          {contactResults.map((c) => {
                            const picked = selectedContacts.some((s) => s.id === c.id);
                            return (
                              <button
                                key={c.id}
                                type="button"
                                className={`contact-option-row ${picked ? 'is-picked' : ''}`}
                                onClick={() => {
                                  if (!picked) {
                                    setSelectedContacts((prev) => [...prev, c]);
                                  }
                                  setContactQuery('');
                                  setContactDropdownOpen(false);
                                }}
                              >
                                <ContactAvatar name={c.name} avatar={c.avatar} size={34} />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div
                                    style={{
                                      fontSize: 13,
                                      fontWeight: 500,
                                      color: 'var(--text-1)',
                                      lineHeight: '19px',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {renderHighlightedText(formatContactLabel(c), contactQuery)}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 11,
                                      color: 'var(--text-3)',
                                      lineHeight: '16px',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {c.department || '企业通讯录成员'}
                                  </div>
                                </div>
                                {picked && (
                                  <span style={{ fontSize: 11, color: 'var(--primary)', flexShrink: 0 }}>
                                    已添加
                                  </span>
                                )}
                              </button>
                            );
                          })}

                          {deptResults.length > 0 && (
                            <>
                              {contactResults.length > 0 && (
                                <div
                                  style={{
                                    height: 1,
                                    background: 'var(--border-light)',
                                    margin: '4px 8px',
                                  }}
                                />
                              )}
                              {deptResults.map((d) => (
                                <button
                                  key={`dept-${d.id}`}
                                  type="button"
                                  className="contact-option-row"
                                  onClick={() => {
                                    const members = d.members || [];
                                    if (members.length === 0) {
                                      onToast(`「${d.name}」暂无可直接添加的直属成员，请通过「按部门选人」展开子部门`);
                                      return;
                                    }
                                    let addedCount = 0;
                                    setSelectedContacts((prev) => {
                                      const existing = new Set(prev.map((x) => x.id));
                                      const next = [...prev];
                                      members.forEach((m) => {
                                        if (!existing.has(m.id)) {
                                          existing.add(m.id);
                                          next.push(m);
                                          addedCount += 1;
                                        }
                                      });
                                      return next;
                                    });
                                    onToast(
                                      addedCount > 0
                                        ? `已添加「${d.name}」共 ${addedCount} 位成员`
                                        : `「${d.name}」成员均已在参与者列表中`
                                    );
                                    setContactQuery('');
                                    setContactDropdownOpen(false);
                                  }}
                                >
                                  <span
                                    className="contact-avatar"
                                    style={{
                                      width: 34,
                                      height: 34,
                                      background: pickAvatarColor(`dept-${d.name}`),
                                    }}
                                  >
                                    <Users size={16} color="#ffffff" />
                                  </span>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div
                                      style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 6,
                                        fontSize: 13,
                                        fontWeight: 500,
                                        color: 'var(--text-1)',
                                        lineHeight: '19px',
                                      }}
                                    >
                                      <span
                                        style={{
                                          whiteSpace: 'nowrap',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                        }}
                                      >
                                        {renderHighlightedText(d.name, contactQuery)}
                                      </span>
                                      <span style={{ fontSize: 12, color: 'var(--text-3)', fontWeight: 400, flexShrink: 0 }}>
                                        ({d.memberCount})
                                      </span>
                                      <span
                                        style={{
                                          fontSize: 10,
                                          color: '#3370ff',
                                          background: '#eef4ff',
                                          borderRadius: 4,
                                          padding: '0 5px',
                                          lineHeight: '16px',
                                          flexShrink: 0,
                                        }}
                                      >
                                        部门
                                      </span>
                                    </div>
                                    <div
                                      style={{
                                        fontSize: 11,
                                        color: 'var(--text-3)',
                                        lineHeight: '16px',
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                      }}
                                    >
                                      {d.path && d.path !== d.name ? `${d.path} · ` : ''}点击批量添加部门成员
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* 全公司组织架构部门浏览器 */}
                {orgPickerOpen && (
                  <div
                    className="card"
                    style={{
                      padding: 10,
                      marginBottom: 8,
                      background: '#fafbfc',
                      maxHeight: 200,
                      overflowY: 'auto',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 4,
                        fontSize: 12,
                        marginBottom: 8,
                        paddingBottom: 6,
                        borderBottom: '1px solid var(--border-light)',
                      }}
                    >
                      {orgPath.map((node, idx) => (
                        <React.Fragment key={node.id}>
                          {idx > 0 && <span style={{ color: 'var(--text-3)' }}>/</span>}
                          <button
                            type="button"
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: idx === orgPath.length - 1 ? 'var(--text-1)' : 'var(--primary)',
                              fontWeight: idx === orgPath.length - 1 ? 600 : 400,
                              cursor: 'pointer',
                              fontSize: 12,
                            }}
                            onClick={() => {
                              setOrgPath((p) => p.slice(0, idx + 1));
                              void loadOrgNode(node.id);
                            }}
                          >
                            {node.name}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>

                    {orgLoading ? (
                      <div style={{ fontSize: 12, color: 'var(--text-3)', padding: 8 }}>
                        正在加载飞书组织架构...
                      </div>
                    ) : orgError ? (
                      <div style={{ fontSize: 12, color: 'var(--danger)' }}>{orgError}</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {orgDepts.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            className="btn btn-sm"
                            style={{ justifyContent: 'space-between', background: '#fff' }}
                            onClick={() => {
                              setOrgPath((p) => [...p, { id: d.id, name: d.name }]);
                              void loadOrgNode(d.id);
                            }}
                          >
                            <span>📁 {d.name}</span>
                            <span style={{ color: 'var(--text-3)', fontSize: 11 }}>
                              {d.memberCount ? `${d.memberCount} 人` : ''} ›
                            </span>
                          </button>
                        ))}
                        {orgPeople.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 4 }}>
                            {orgPeople.map((p) => {
                              const picked = selectedContacts.some((s) => s.id === p.id);
                              return (
                                <button
                                  key={p.id}
                                  type="button"
                                  className={`chip ${picked ? 'active' : ''}`}
                                  style={{ height: 26, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5, paddingLeft: 4 }}
                                  onClick={() => {
                                    if (picked) {
                                      if (p.id !== selfOpenId) {
                                        setSelectedContacts((prev) => prev.filter((x) => x.id !== p.id));
                                      }
                                    } else {
                                      setSelectedContacts((prev) => [...prev, p]);
                                    }
                                  }}
                                >
                                  <ContactAvatar name={p.name} avatar={p.avatar} size={18} />
                                  <span>{picked ? `✓ ${p.name}` : p.name}</span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {orgDepts.length === 0 && orgPeople.length === 0 && (
                          <div style={{ fontSize: 12, color: 'var(--text-3)' }}>该部门暂无下级或可见成员</div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 已选参与者列表（飞书风格：头像 + 姓名昵称 + 橙色忙闲冲突时钟 + 可滑动） */}
                {(() => {
                  const busyCount = selectedContacts.filter((p) => userBusyMap[p.id]?.busy).length;
                  return (
                    <>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          color: 'var(--text-3)',
                          marginBottom: 6,
                        }}
                      >
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <span>参与者 ({selectedContacts.length})</span>
                          <button
                            type="button"
                            onClick={() => void handlePickDepartment()}
                            style={{
                              border: 'none',
                              background: 'transparent',
                              color: 'var(--primary)',
                              cursor: 'pointer',
                              fontSize: 11,
                              padding: 0,
                              fontWeight: 500,
                            }}
                          >
                            + 按部门添加
                          </button>
                        </div>
                        {busyCount > 0 && (
                          <span style={{ color: '#e66a00', fontSize: 11, fontWeight: 500 }}>
                            {busyCount} 人该时段已有日程安排
                          </span>
                        )}
                      </div>
                      <div className="attendee-list-scroll">
                        {selectedContacts.map((p) => {
                          const isChat = p.kind === 'chat';
                          const isExternal = p.kind === 'external';
                          const busyInfo = isChat || isExternal ? undefined : userBusyMap[p.id];
                          const isSelf = p.id === selfOpenId;
                          return (
                            <div key={p.id} className="attendee-row">
                              {isChat && !p.avatar ? (
                                <span
                                  className="contact-avatar"
                                  style={{
                                    width: 26,
                                    height: 26,
                                    background: pickAvatarColor(`chat-${p.name}`),
                                  }}
                                >
                                  <Users size={13} color="#ffffff" />
                                </span>
                              ) : (
                                <ContactAvatar
                                  name={p.name}
                                  avatar={p.avatar}
                                  size={26}
                                  showSelfCheck={isSelf}
                                />
                              )}
                              <span
                                style={{
                                  fontSize: 13,
                                  color: 'var(--text-1)',
                                  fontWeight: 500,
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {formatContactLabel(p)}
                              </span>
                              {isChat && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    color: '#3370ff',
                                    background: '#e8f0ff',
                                    borderRadius: 4,
                                    padding: '1px 6px',
                                    lineHeight: '15px',
                                    flexShrink: 0,
                                    fontWeight: 500,
                                  }}
                                  title="创建日程时整群成员将自动收到飞书日程邀请"
                                >
                                  飞书群
                                </span>
                              )}
                              {isExternal && (
                                <span
                                  style={{
                                    fontSize: 10,
                                    color: '#3370ff',
                                    background: '#eef4ff',
                                    borderRadius: 4,
                                    padding: '1px 6px',
                                    lineHeight: '15px',
                                    flexShrink: 0,
                                    fontWeight: 500,
                                  }}
                                  title="外部联系人"
                                >
                                  外部
                                </span>
                              )}
                              {busyInfo?.busy && (
                                <span className="busy-badge-wrap">
                                  <span
                                    style={{
                                      width: 16,
                                      height: 16,
                                      borderRadius: '50%',
                                      background: '#ff7d00',
                                      color: '#ffffff',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                    }}
                                  >
                                    <Clock size={10} strokeWidth={2.5} />
                                  </span>
                                  <span className="busy-tooltip">
                                    该时段已有日程安排
                                    {busyInfo.conflictRange ? `（${busyInfo.conflictRange}）` : ''}
                                  </span>
                                </span>
                              )}
                              <span style={{ flex: 1 }} />
                              {!isSelf && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedContacts((prev) => prev.filter((x) => x.id !== p.id))
                                  }
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--text-3)',
                                    cursor: 'pointer',
                                    padding: 2,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                  }}
                                  title="移除参与者"
                                >
                                  <X size={14} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* 3. 时间 + 点击「更多」展开全天/时区/重复 */}
            <div className="quick-row">
              <Clock size={15} className="quick-row-icon" />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{selectedDate}</span>
                  {!formAllDay ? (
                    <>
                      <input
                        type="time"
                        step={60}
                        className="input"
                        style={{ height: 28, padding: '0 8px', fontSize: 13, width: 104 }}
                        value={formatHour(formStart)}
                        onChange={(e) => {
                          const ns = parseTimeToHour(e.target.value);
                          if (ns === null) return;
                          const prevDur = Math.max(1 / 60, formEnd - formStart);
                          setFormStart(ns);
                          const nextEnd = Math.min(ns + prevDur, 23 + 59 / 60);
                          setFormEnd(nextEnd > ns ? nextEnd : Math.min(ns + 0.5, 23 + 59 / 60));
                        }}
                      />
                      <span>—</span>
                      <input
                        type="time"
                        step={60}
                        className="input"
                        style={{ height: 28, padding: '0 8px', fontSize: 13, width: 104 }}
                        value={formatHour(formEnd)}
                        onChange={(e) => {
                          const ne = parseTimeToHour(e.target.value);
                          if (ne === null) return;
                          setFormEnd(ne);
                        }}
                      />
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        ({formatDurationCN(formStart, formEnd)})
                      </span>
                    </>
                  ) : (
                    <span className="tag tag-blue" style={{ fontSize: 11 }}>全天</span>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowTimeMore((v) => !v)}
                    style={{
                      marginLeft: 'auto',
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--primary)',
                      cursor: 'pointer',
                      fontSize: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 2,
                      padding: '2px 4px',
                    }}
                  >
                    <span>更多</span>
                    {showTimeMore ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                </div>
                {showTimeMore && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 14,
                      flexWrap: 'wrap',
                      fontSize: 12,
                      marginTop: 8,
                      paddingTop: 8,
                      borderTop: '1px dashed var(--border-light)',
                    }}
                  >
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={formAllDay}
                        onChange={(e) => setFormAllDay(e.target.checked)}
                      />
                      全天
                    </label>
                    <span style={{ color: 'var(--text-3)' }}>时区：GMT+8（上海）</span>
                  </div>
                )}
              </div>
            </div>

            {/* 4. 会议室 */}
            {bookingMode === 'room' && (
              <div className="quick-row">
                <DoorOpen size={15} className="quick-row-icon" />
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {selectedRoomObj && (
                      <span className={`room-chip ${livePopoverErrors.length > 0 ? 'invalid' : ''}`}>
                        {selectedRoomObj.name} ({selectedRoomObj.capacity})
                        <X
                          size={13}
                          style={{ cursor: 'pointer' }}
                          onClick={() => setBookingMode('online')}
                        />
                      </span>
                    )}
                  </div>
                  {livePopoverErrors.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      {livePopoverErrors.map((err, i) => (
                        <div key={i} className="error-text" style={{ marginTop: 2 }}>
                          {err}
                        </div>
                      ))}
                      {altSlots.length > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>推荐可用：</span>
                          {altSlots.map((t) => (
                            <button
                              key={t}
                              type="button"
                              className="btn btn-sm"
                              style={{ height: 22, fontSize: 11, padding: '0 7px' }}
                              onClick={() => {
                                const dur = Math.min(
                                  Math.max(0.5, formEnd - formStart),
                                  selectedRoomObj?.maxDurationHours ?? 2
                                );
                                setFormStart(t);
                                setFormEnd(Math.min(t + dur, END_HOUR));
                              }}
                            >
                              <Sparkles size={10} /> {formatHour(t)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 5. 关联文档（飞书客户端内直接唤起原生云文档选择器 tt.docsPicker，外部浏览器支持手动贴链接） */}
            <div className="quick-row">
              <FileText size={15} className="quick-row-icon" />
              <div style={{ flex: 1, minWidth: 0 }}>
                {inFeishuClient ? (
                  <button
                    type="button"
                    className="input"
                    disabled={feishuPickerBusy}
                    onClick={() => void handlePickFeishuDocs()}
                    style={{
                      width: '100%',
                      height: 30,
                      padding: '0 10px',
                      fontSize: 12,
                      textAlign: 'left',
                      color: 'var(--text-3)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      background: '#ffffff',
                    }}
                  >
                    关联飞书云文档作为会议参考材料（选填）
                  </button>
                ) : (
                  <input
                    className="input"
                    style={{ width: '100%', height: 30, fontSize: 12 }}
                    placeholder="关联飞书文档链接作为会议参考材料（选填）"
                    value={formDocLink}
                    onChange={(e) => setFormDocLink(e.target.value)}
                  />
                )}
                {formLinkedDocs.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 6 }}>
                    {formLinkedDocs.map((doc) => (
                      <div
                        key={doc.url}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          padding: '5px 9px',
                          borderRadius: 7,
                          background: '#f5f7fb',
                          border: '1px solid #e4eaf5',
                          fontSize: 12,
                        }}
                      >
                        <FileText size={13} color="#3370ff" style={{ flexShrink: 0 }} />
                        <a
                          href={doc.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            flex: 1,
                            minWidth: 0,
                            color: 'var(--text-1)',
                            textDecoration: 'none',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                          title={doc.name}
                        >
                          {doc.name}
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            setFormLinkedDocs((prev) => prev.filter((x) => x.url !== doc.url))
                          }
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--text-3)',
                            cursor: 'pointer',
                            padding: 2,
                            display: 'inline-flex',
                          }}
                          title="移除关联文档"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="quick-row">
              <AlignLeft size={15} className="quick-row-icon" />
              <textarea
                rows={2}
                className="textarea"
                style={{ flex: 1, fontSize: 13 }}
                placeholder="添加会议议程与描述（选填）"
                value={formDesc}
                onChange={(e) => setFormDesc(e.target.value)}
              />
            </div>

            {/* 6. 添加附件 */}
            <div className="quick-row">
              <Paperclip size={15} className="quick-row-icon" />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <label className="btn btn-sm" style={{ cursor: 'pointer' }}>
                    {uploadingFile ? '上传至飞书中...' : '+ 添加附件（≤20MB）'}
                    <input
                      type="file"
                      disabled={uploadingFile}
                      onChange={handleFileUpload}
                      style={{ display: 'none' }}
                    />
                  </label>
                  {formAttachments.map((att, idx) => (
                    <span key={att.fileToken} className="tag tag-blue">
                      {att.fileName}
                      <X
                        size={11}
                        style={{ cursor: 'pointer', marginLeft: 4 }}
                        onClick={() => setFormAttachments((p) => p.filter((_, i) => i !== idx))}
                      />
                    </span>
                  ))}
                </div>
                {uploadError && (
                  <div className="error-text" style={{ marginTop: 4 }}>
                    <AlertCircle size={12} /> {uploadError}
                  </div>
                )}
              </div>
            </div>

            {/* 7. 多条提醒配置 */}
            <div className="quick-row">
              <Bell size={15} className="quick-row-icon" />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {formReminders.map((mins, idx) => (
                    <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <select
                        className="select"
                        style={{ height: 28, fontSize: 12 }}
                        value={mins}
                        onChange={(e) => {
                          const nv = Number(e.target.value);
                          setFormReminders((prev) => prev.map((v, i) => (i === idx ? nv : v)));
                        }}
                      >
                        {REMINDER_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>飞书日程提醒</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ border: 'none', padding: '0 4px', color: 'var(--text-3)' }}
                        onClick={() => setFormReminders((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  {formReminders.length < 5 && (
                    <button
                      type="button"
                      style={{
                        alignSelf: 'flex-start',
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--primary)',
                        cursor: 'pointer',
                        fontSize: 12,
                        padding: 0,
                      }}
                      onClick={() => setFormReminders((prev) => [...prev, 15])}
                    >
                      + 添加提醒
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* 8. 高级设置折叠区（参与者权限 / 视频录制与质检 / 地点 / 沟通群 / 公开范围与飞书一级部门统计归属） */}
            <div
              style={{
                marginTop: 6,
                paddingTop: 8,
                borderTop: '1px solid var(--border-light)',
              }}
            >
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border-light)',
                  background: showAdvanced ? '#f5f8ff' : '#fafbfc',
                  cursor: 'pointer',
                  fontSize: 12,
                  color: 'var(--text-2)',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500 }}>
                  <Settings size={13} color="var(--primary)" />
                  <span>高级设置</span>
                  <span style={{ fontWeight: 400, fontSize: 11, color: 'var(--text-3)' }}>
                    归属：{formDept} · {formMinutesOn ? '纳入 AI 质检' : '不质检'}
                    {formSensitive ? ' · 敏感豁免' : ''}
                  </span>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--primary)', fontSize: 12 }}>
                  {showAdvanced ? '收起' : '展开'}
                  {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </span>
              </button>

              {showAdvanced && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {/* 参与者权限 */}
                  <div className="quick-row">
                    <Users size={15} className="quick-row-icon" />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-2)' }}>
                      <span>参与者权限：</span>
                      <select
                        className="select"
                        style={{ height: 26, fontSize: 12 }}
                        value={formAttendeeAbility}
                        onChange={(e) => setFormAttendeeAbility(e.target.value)}
                      >
                        <option value="can_invite_others">邀请参与者、查看参与者</option>
                        <option value="can_modify_event">修改日程、邀请参与者</option>
                        <option value="can_see_others">仅查看参与者列表</option>
                        <option value="none">无额外权限</option>
                      </select>
                    </div>
                  </div>

                  {/* 飞书视频会议 + 允许参与人发起会议 + 质检与敏感开关 */}
                  <div className="quick-row">
                    <Video size={15} className="quick-row-icon" />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>飞书视频会议（自动云录制）</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={formAllowStart}
                            onChange={(e) => setFormAllowStart(e.target.checked)}
                          />
                          允许日程参与人发起会议
                        </label>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={formMinutesOn}
                            onChange={(e) => {
                              setFormMinutesOn(e.target.checked);
                              setConfirmNoMinutes(false);
                            }}
                          />
                          纳入 AI 质检
                        </label>
                        <label
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            cursor: 'pointer',
                            color: formSensitive ? 'var(--warning)' : 'var(--text-2)',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={formSensitive}
                            onChange={(e) => setFormSensitive(e.target.checked)}
                          />
                          <ShieldAlert size={12} /> 敏感豁免
                        </label>
                      </div>
                    </div>
                  </div>

                  {/* 添加地点 */}
                  <div className="quick-row">
                    <MapPin size={15} className="quick-row-icon" />
                    <input
                      className="input"
                      style={{ flex: 1, height: 30, fontSize: 13 }}
                      placeholder="添加地点（选填，写入飞书日程地点）"
                      value={formLocation}
                      onChange={(e) => setFormLocation(e.target.value)}
                    />
                  </div>

                  {/* 同步创建飞书会议沟通群 */}
                  <div className="quick-row">
                    <MessageSquarePlus size={15} className="quick-row-icon" />
                    <div style={{ flex: 1 }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={formCreateGroup}
                          onChange={(e) => setFormCreateGroup(e.target.checked)}
                        />
                        <span>同步创建飞书会议沟通群（拉入全部参会人）</span>
                      </label>
                    </div>
                  </div>

                  {/* 公开范围 + 忙碌/空闲 + 飞书一级部门统计归属 */}
                  <div className="quick-row" style={{ marginBottom: 4 }}>
                    <Eye size={15} className="quick-row-icon" />
                    <div style={{ flex: 1, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <select
                        className="select"
                        style={{ height: 28, fontSize: 12 }}
                        value={formVisibility}
                        onChange={(e) => setFormVisibility(e.target.value)}
                      >
                        <option value="default">默认的公开范围</option>
                        <option value="public">公开（他人可见详情）</option>
                        <option value="private">私密（仅参与者可见）</option>
                      </select>

                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Briefcase size={13} color="var(--text-3)" />
                        <select
                          className="select"
                          style={{ height: 28, fontSize: 12 }}
                          value={formFreeBusy}
                          onChange={(e) => setFormFreeBusy(e.target.value)}
                        >
                          <option value="busy">忙碌</option>
                          <option value="free">空闲</option>
                        </select>
                      </span>

                      <select
                        className="select"
                        style={{ height: 28, fontSize: 12 }}
                        title="归属统计一级部门（默认自动匹配发起人所在飞书一级部门）"
                        value={formDept}
                        onChange={(e) => setFormDept(e.target.value)}
                      >
                        {(topDeptOptions.length > 0 ? topDeptOptions : [formDept || '未分配部门']).map((d) => (
                          <option key={d} value={d}>
                            统计归属：{d}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {submitError && (
              <div className="alert alert-danger" style={{ padding: '7px 10px', fontSize: 12, marginTop: 10 }}>
                <AlertCircle size={14} />
                <span>{submitError}</span>
              </div>
            )}

            {confirmNoMinutes && (
              <div className="alert alert-warn" style={{ padding: '7px 10px', fontSize: 12, marginTop: 10 }}>
                <AlertCircle size={14} />
                <span>关闭 AI 质检后将不会触发会后纪要质检，再次点击「保存」以确认。</span>
              </div>
            )}
          </div>

          <div className="quick-footer">
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
              发起人：{roleMeta.userName} · 将由会议精灵写入全体参会人飞书日程
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-sm" onClick={() => setPopoverOpen(false)}>
                取消
              </button>
              <button
                className="btn btn-primary btn-sm"
                disabled={
                  !formTitle.trim() ||
                  !formTopicLabel.trim() ||
                  livePopoverErrors.length > 0 ||
                  submitting
                }
                title={
                  !formTitle.trim()
                    ? '请先填写会议主题'
                    : !formTopicLabel.trim()
                    ? '请先填写关联事项（无关联可填「无」）'
                    : undefined
                }
                onClick={handleSaveBooking}
              >
                {submitting ? '正在写入飞书...' : confirmNoMinutes ? '确认保存' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 点击已约横条弹出的飞书原生风格详情卡片（头像 + 预定者标签 + 发起单聊按钮 + 普通员工隐私脱敏） */}
      {inspectBooking && (() => {
        const b = inspectBooking.booking;
        const isMine =
          Boolean(b.isMine) ||
          (Boolean(selfOpenId) && b.organizerId === selfOpenId) ||
          (Boolean(roleMeta.userName) && b.organizer === roleMeta.userName);
        const hideTitle = b.isSensitive || (!isAdmin && !isMine);
        const [, mmStr, ddStr] = b.date.split('-');
        const monthDay = `${Number(mmStr)}月${Number(ddStr)}日`;
        const dayHint =
          b.date === todayStr
            ? '今天'
            : b.date === shiftDate(todayStr, 1)
            ? '明天'
            : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][
                new Date(`${b.date}T00:00:00+08:00`).getDay()
              ];
        const orgDisplay =
          b.organizerNick &&
          b.organizerNick.toLowerCase() !== (b.organizer || '').toLowerCase()
            ? `${b.organizer} (${b.organizerNick})`
            : b.organizer || '飞书用户';
        const canOpenChat = Boolean(b.organizerId && b.organizerId !== selfOpenId);
        const handleOpenFeishuChat = () => {
          if (!b.organizerId) {
            onToast('暂未关联该预定者的飞书账号，无法发起单聊');
            return;
          }
          const url = `https://applink.feishu.cn/client/chat/open?openId=${encodeURIComponent(b.organizerId)}`;
          window.open(url, '_blank', 'noopener,noreferrer');
        };
        return (
          <div
            className="quick-popover"
            style={{
              top: inspectBooking.top,
              left: inspectBooking.left,
              width: 368,
              borderRadius: 12,
              padding: '18px 20px 20px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0, flex: 1 }}>
                <span
                  style={{
                    width: 14,
                    height: 14,
                    borderRadius: 4,
                    background: isMine ? '#3370ff' : '#8f959e',
                    marginTop: 5,
                    flexShrink: 0,
                  }}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 18,
                      fontWeight: 600,
                      color: 'var(--text-1)',
                      lineHeight: '24px',
                      wordBreak: 'break-word',
                    }}
                  >
                    {hideTitle ? '已预定' : b.title}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-2)', marginTop: 4 }}>
                    {monthDay} ({dayHint}) {formatHour(b.startHour)} -{' '}
                    {formatHour(b.startHour + b.durationHours)} (GMT+8)
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                style={{ border: 'none', padding: 4, color: 'var(--text-2)', flexShrink: 0 }}
                onClick={() => setInspectBooking(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 18 }}>
              {/* 预定者：头像 + 姓名(昵称) + 预定者徽章 + 右侧蓝色对话按钮 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <User size={16} color="#86909c" style={{ flexShrink: 0 }} />
                <ContactAvatar name={b.organizer || '飞书用户'} avatar={b.organizerAvatar} size={30} />
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 500,
                    color: 'var(--text-1)',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {orgDisplay}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 500,
                    color: '#3370ff',
                    background: '#e8f0ff',
                    borderRadius: 4,
                    padding: '1px 6px',
                    lineHeight: '17px',
                    flexShrink: 0,
                  }}
                >
                  预定者
                </span>
                <span style={{ flex: 1 }} />
                {canOpenChat && (
                  <button
                    type="button"
                    className="inspect-chat-btn"
                    title={`与 ${b.organizer} 发起飞书对话`}
                    onClick={handleOpenFeishuChat}
                  >
                    <MessageCircle size={15} fill="#ffffff" strokeWidth={1.8} />
                  </button>
                )}
              </div>

              {/* 会议室 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: 'var(--text-1)' }}>
                <Calendar size={16} color="#86909c" style={{ flexShrink: 0 }} />
                <span>
                  {b.roomName}
                  {b.roomCapacity ? ` (${b.roomCapacity})` : ''}
                </span>
              </div>

              {/* 仅本人会议或管理员展示会议 ID */}
              {!hideTitle && b.meetingNo && (
                <div style={{ paddingLeft: 26, fontSize: 12, color: 'var(--text-3)' }}>
                  会议 ID：{b.meetingNo}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
};
