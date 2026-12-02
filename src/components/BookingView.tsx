import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlignLeft,
  Bell,
  Briefcase,
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  DoorOpen,
  Eye,
  FileText,
  FolderTree,
  Lock,
  MapPin,
  MessageSquarePlus,
  Paperclip,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { MeetingRoom, RoleMeta, RoomSlotBooking } from '../types';
import { DEPARTMENTS } from '../data/mockData';
import { api, FeishuContact } from '../services/api';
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
  quickContacts: FeishuContact[];
  isMobile?: boolean;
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
const QUICK_DURATIONS_MIN = [15, 30, 45, 60, 90, 120];

const REMINDER_OPTIONS = [
  { value: 0, label: '日程开始时' },
  { value: 5, label: '提前 5 分钟' },
  { value: 15, label: '提前 15 分钟' },
  { value: 30, label: '提前 30 分钟' },
  { value: 60, label: '提前 1 小时' },
  { value: 1440, label: '提前 1 天' },
];

const RECURRENCE_OPTIONS = [
  { value: '', label: '不重复' },
  { value: 'FREQ=DAILY', label: '每天' },
  { value: 'FREQ=WEEKLY', label: '每周' },
  { value: 'FREQ=WEEKLY;INTERVAL=2', label: '每两周' },
  { value: 'FREQ=MONTHLY', label: '每月' },
];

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
  quickContacts,
  isMobile = false,
  onChangeDate,
  onRefreshRooms,
  onBookingCreated,
  onReleaseBooking,
  onCancelBooking,
  onTriggerFetchQC,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<'matrix' | 'mine'>('matrix');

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
  const [searchingContacts, setSearchingContacts] = useState(false);
  const [orgPickerOpen, setOrgPickerOpen] = useState(false);
  const [orgPath, setOrgPath] = useState<{ id: string; name: string }[]>([{ id: '0', name: '全公司组织架构' }]);
  const [orgDepts, setOrgDepts] = useState<{ id: string; name: string; memberCount: number }[]>([]);
  const [orgPeople, setOrgPeople] = useState<FeishuContact[]>([]);
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgError, setOrgError] = useState('');
  const [formAttendeeAbility, setFormAttendeeAbility] = useState('can_invite_others');

  // 时间 / 全天 / 重复
  const [formStart, setFormStart] = useState<number>(14);
  const [formEnd, setFormEnd] = useState<number>(14.5);
  const [formAllDay, setFormAllDay] = useState(false);
  const [formRecurrence, setFormRecurrence] = useState('');

  // 视频 / 会议室 / 地点 / 签到 / 群 / 纪要 / 附件 / 提醒 / 可见性 / 忙闲
  const [formAllowStart, setFormAllowStart] = useState(true);
  const [formMinutesOn, setFormMinutesOn] = useState(true);
  const [formSensitive, setFormSensitive] = useState(false);
  const [formLocation, setFormLocation] = useState('');
  const [formNoCheckin, setFormNoCheckin] = useState(false);
  const [formCreateGroup, setFormCreateGroup] = useState(false);
  const [formDocLink, setFormDocLink] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formAttachments, setFormAttachments] = useState<{ fileToken: string; fileName: string; size: number }[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [formReminders, setFormReminders] = useState<number[]>([5]); // 默认提前 5 分钟，支持多条！
  const [formVisibility, setFormVisibility] = useState('default');
  const [formFreeBusy, setFormFreeBusy] = useState('busy');
  const [formDept, setFormDept] = useState(roleMeta.department || '产研中心');

  const [confirmNoMinutes, setConfirmNoMinutes] = useState(false);
  const [titleError, setTitleError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [fetchingId, setFetchingId] = useState<string | number | null>(null);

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

  // 实时搜索全公司通讯录
  useEffect(() => {
    if (!popoverOpen) return;
    const q = contactQuery.trim();
    if (!q) {
      setContactResults(quickContacts);
      return;
    }
    const timer = setTimeout(() => {
      setSearchingContacts(true);
      api
        .searchContacts(q)
        .then((res) => setContactResults(res.people || []))
        .catch(() => setContactResults([]))
        .finally(() => setSearchingContacts(false));
    }, 220);
    return () => clearTimeout(timer);
  }, [popoverOpen, contactQuery, quickContacts]);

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

  const resetFormDefaults = useCallback(() => {
    setFormTitle('');
    setFormTopicLabel('');
    setFormDesc('');
    setFormDocLink('');
    setFormLocation('');
    setFormAllDay(false);
    setFormRecurrence('');
    setFormAttendeeAbility('can_invite_others');
    setFormAllowStart(true);
    setFormMinutesOn(true);
    setFormSensitive(false);
    setFormNoCheckin(false);
    setFormCreateGroup(false);
    setFormAttachments([]);
    setUploadError('');
    setFormReminders([5]);
    setFormVisibility('default');
    setFormFreeBusy('busy');
    setFormDept(roleMeta.department || '产研中心');
    setConfirmNoMinutes(false);
    setTitleError('');
    setTopicError('');
    setSubmitError('');
    setOrgPickerOpen(false);
    setContactQuery('');
    setContactResults(quickContacts);
    if (selfOpenId) {
      setSelectedContacts([{ id: selfOpenId, name: roleMeta.userName }]);
    } else {
      setSelectedContacts([]);
    }
  }, [selfOpenId, roleMeta.userName, roleMeta.department, quickContacts]);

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

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = clamp(e.clientX - rect.left, 0, rect.width);
    const rawHour = START_HOUR + (relX / rect.width) * TOTAL_HOURS;
    const anchor = clamp(Math.floor(rawHour * 2) / 2, START_HOUR, END_HOUR - 0.5);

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
        start = clamp(Math.floor(pointerHour * 2) / 2, START_HOUR, cur.anchor);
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

      // 单击 30 分钟保持 30 分钟（0.5h）；若落在当前正在进行的 30 分钟格内（如 12:36 点 12:30 格），自动顺延到下一个 5 分钟刻度（12:40）方便立即预约
      let finalStart = cur.start;
      let finalEnd = cur.moved ? cur.end : Math.min(cur.start + 0.5, END_HOUR);
      if (!cur.moved && selectedDate === todayStr && Math.round(finalStart * 60) < nowMinutes && finalEnd * 60 > nowMinutes) {
        finalStart = nextFiveMinuteHour(nowShanghai);
        finalEnd = Math.min(finalStart + 0.5, 23 + 59 / 60);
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
  }, [drag, resetFormDefaults, selectedDate, todayStr, nowMinutes, nowShanghai]);

  const openQuickCreate = (
    mode: 'room' | 'online',
    preselectRoomId?: string,
    preselectStartHour?: number
  ) => {
    const defaultStart =
      typeof preselectStartHour === 'number'
        ? preselectStartHour
        : selectedDate === todayStr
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
    const attendeeIds = selectedContacts.map((c) => c.id);
    if (selfOpenId && !attendeeIds.includes(selfOpenId)) {
      attendeeIds.unshift(selfOpenId);
    }

    const combinedDesc = [
      formDesc.trim(),
      formDocLink.trim() ? `关联会议文档：${formDocLink.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    setSubmitting(true);
    try {
      const res = await api.createBooking({
        title: formTitle.trim(),
        topicLabel: formTopicLabel.trim(),
        bookingType: bookingMode,
        start: startUnix,
        end: endUnix,
        isAllDay: formAllDay,
        recurrence: formRecurrence,
        roomId: bookingMode === 'room' ? formRoomId : '',
        roomName: bookingMode === 'room' ? room?.name ?? '' : '线上视频会议',
        campus: bookingMode === 'room' ? room?.campus ?? '' : '线上',
        location: formLocation.trim(),
        attendeeIds,
        attendeeAbility: formAttendeeAbility,
        allowAttendeesStart: formAllowStart,
        attendeeCount: attendeeIds.length,
        statDeptName: formDept,
        enableMinutes: formMinutesOn,
        isManualSensitive: formSensitive,
        isRecurring: Boolean(formRecurrence),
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
  const showNowLine = selectedDate === todayStr && nowHour >= START_HOUR && nowHour <= END_HOUR;
  const nowPct = clamp(((nowHour - START_HOUR) / TOTAL_HOURS) * 100, 0, 100);

  return (
    <div>
      {/* 顶部子标签与主操作按钮 */}
      {!isMobile && (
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

            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
              单击选 30 分钟 · <strong style={{ color: 'var(--primary)' }}>按住横向滑动</strong>选任意时长
            </div>
          </div>

          {/* 二维时间轴矩阵 */}
          <div className="matrix-shell" onClick={() => setDeviceMenuOpen(false)}>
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

                <div className="matrix-body">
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
                            className={`matrix-track ${room.status !== 'active' ? 'maintenance' : ''}`}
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
                                  const cls = b.isSensitive
                                    ? 'sensitive'
                                    : b.status === '审批中'
                                    ? 'approval'
                                    : 'normal';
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
                                          booking: b,
                                          top: clamp(rect.bottom + 8, 68, window.innerHeight - 220),
                                          left: clamp(rect.left, 16, window.innerWidth - 340),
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
                                            已预订
                                          </>
                                        ) : (
                                          b.title
                                        )}
                                      </div>
                                      <div
                                        style={{
                                          fontSize: 11,
                                          opacity: 0.8,
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap',
                                        }}
                                      >
                                        {b.organizer}
                                        {b.source === 'lark_app' ? ' · 飞书' : ''}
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
          {myBookings.length === 0 ? (
            <div style={{ padding: 48, textAlign: 'center', color: 'var(--text-3)' }}>
              暂无通过会议精灵创建的预约记录，回到时间轴按住拖动即可创建真实飞书日程。
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>会议主题 / 关联事项</th>
                    <th>时间与会议号</th>
                    <th>会议室 / 来源</th>
                    <th>发起人 / 部门</th>
                    <th>状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {myBookings.map((b) => (
                    <tr key={String(b.id)}>
                      <td>
                        <div style={{ fontWeight: 500 }}>
                          {b.title}
                          {b.isSensitive && (
                            <span className="tag tag-gray" style={{ marginLeft: 6 }}>
                              敏感豁免
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                          关联事项：{b.topicLabel || '无'}
                        </div>
                      </td>
                      <td>
                        <div>{formatUnixRange(b.start, b.end)}</div>
                        {b.meetingNo && (
                          <div style={{ fontSize: 12, color: 'var(--primary)' }}>
                            会议号：{b.meetingNo}
                          </div>
                        )}
                      </td>
                      <td>
                        <div>{b.roomName}</div>
                        <span className="tag tag-gray">
                          {b.source === 'feishu_calendar' ? '飞书历史日程' : '会议精灵'}
                        </span>
                      </td>
                      <td>
                        {b.organizer} · {b.department}
                      </td>
                      <td>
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
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {b.meetingNo && !b.isSensitive && (
                            <button
                              className="btn btn-primary btn-sm"
                              disabled={fetchingId === b.id}
                              onClick={async () => {
                                setFetchingId(b.id);
                                try {
                                  await onTriggerFetchQC(b);
                                } finally {
                                  setFetchingId(null);
                                }
                              }}
                            >
                              <Play size={12} />
                              {fetchingId === b.id ? '拉取质检中...' : '拉取纪要并质检'}
                            </button>
                          )}
                          {typeof b.id === 'number' && b.status === '进行中' && (
                            <button className="btn btn-sm" onClick={() => onReleaseBooking(b.id)}>
                              提前释放
                            </button>
                          )}
                          {typeof b.id === 'number' &&
                            (b.status === '待开始' || b.status === '审批中') && (
                              <button
                                className="btn btn-danger btn-sm"
                                onClick={() => onCancelBooking(b.id)}
                              >
                                取消日程
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 创建日程浮窗：移动端采用飞书原生全屏 Sheet（彻底修复偏右弹出的 iOS 定位 bug），桌面端居中 560px */}
      {popoverOpen && (
        <div
          className={`quick-popover ${isMobile ? 'quick-popover-mobile' : ''}`}
          style={
            isMobile
              ? undefined
              : {
                  top: 56,
                  left: '50%',
                  transform: 'translateX(-50%)',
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
                  disabled={submitting || livePopoverErrors.length > 0}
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
            {/* 1. 添加主题 */}
            <div style={{ marginBottom: 10 }}>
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
              {titleError && (
                <div className="error-text">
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

            {/* 2. 参与者：全公司通讯录搜索 + 按部门组织树选人 + 参与者权限 */}
            <div className="quick-row">
              <Users size={15} className="quick-row-icon" />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                  <div style={{ position: 'relative', flex: 1 }}>
                    <Search
                      size={13}
                      style={{ position: 'absolute', left: 9, top: 8, color: 'var(--text-3)' }}
                    />
                    <input
                      className="input"
                      style={{ width: '100%', height: 30, paddingLeft: 28, fontSize: 12 }}
                      placeholder="搜索全公司联系人姓名或英文名..."
                      value={contactQuery}
                      onChange={(e) => setContactQuery(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm ${orgPickerOpen ? 'btn-primary' : ''}`}
                    style={{ height: 30 }}
                    onClick={() => {
                      const next = !orgPickerOpen;
                      setOrgPickerOpen(next);
                      if (next) {
                        setOrgPath([{ id: '0', name: '全公司组织架构' }]);
                        void loadOrgNode('0');
                      }
                    }}
                  >
                    <FolderTree size={13} /> 按部门选人
                  </button>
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
                                  style={{ height: 24, fontSize: 12 }}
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
                                  {picked ? '✓ ' : '+ '}
                                  {p.name}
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

                {/* 搜索候选结果（输入姓名后自动展示） */}
                {contactQuery.trim() && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                    {searchingContacts ? (
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>正在搜索飞书全员...</span>
                    ) : contactResults.length === 0 ? (
                      <span style={{ fontSize: 12, color: 'var(--text-3)' }}>未找到匹配同事，试试「按部门选人」</span>
                    ) : (
                      contactResults
                        .filter((c) => !selectedContacts.some((s) => s.id === c.id))
                        .slice(0, 10)
                        .map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className="chip"
                            style={{ height: 24, fontSize: 12 }}
                            onClick={() => {
                              setSelectedContacts((prev) => [...prev, c]);
                              setContactQuery('');
                            }}
                          >
                            + {c.name}
                            {c.department ? ` · ${c.department}` : ''}
                          </button>
                        ))
                    )}
                  </div>
                )}

                {/* 已选参与者列表 */}
                <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 4 }}>
                  参与者（{selectedContacts.length}）
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 6 }}>
                  {selectedContacts.map((p) => (
                    <span
                      key={p.id}
                      className="tag tag-blue"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      {p.name}
                      {p.id !== selfOpenId && (
                        <X
                          size={11}
                          style={{ cursor: 'pointer' }}
                          onClick={() =>
                            setSelectedContacts((prev) => prev.filter((x) => x.id !== p.id))
                          }
                        />
                      )}
                    </span>
                  ))}
                </div>

                {/* 参与者权限（对齐图5） */}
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
            </div>

            {/* 3. 时间 + 全天 + 时区 + 重复（对齐图5） */}
            <div className="quick-row">
              <Clock size={15} className="quick-row-icon" />
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{selectedDate}</span>
                  {!formAllDay && (
                    <>
                      <input
                        type="time"
                        step={60}
                        className="input"
                        style={{ height: 28, padding: '0 8px', fontSize: 13, width: 108 }}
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
                        style={{ height: 28, padding: '0 8px', fontSize: 13, width: 108 }}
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
                  )}
                </div>
                {!formAllDay && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginBottom: 6 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-3)' }}>快捷时长：</span>
                    {QUICK_DURATIONS_MIN.map((mins) => {
                      const active = Math.round((formEnd - formStart) * 60) === mins;
                      return (
                        <button
                          key={mins}
                          type="button"
                          className={`chip ${active ? 'active' : ''}`}
                          style={{ height: 22, fontSize: 11, padding: '0 8px' }}
                          onClick={() => {
                            const nextEnd = Math.min(formStart + mins / 60, 23 + 59 / 60);
                            setFormEnd(nextEnd);
                          }}
                        >
                          {mins < 60 ? `${mins}分` : mins % 60 === 0 ? `${mins / 60}小时` : `${mins / 60}小时`}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={formAllDay}
                      onChange={(e) => setFormAllDay(e.target.checked)}
                    />
                    全天
                  </label>
                  <span style={{ color: 'var(--text-3)' }}>时区：GMT+8（上海）</span>
                  <select
                    className="select"
                    style={{ height: 26, fontSize: 12 }}
                    value={formRecurrence}
                    onChange={(e) => setFormRecurrence(e.target.value)}
                  >
                    {RECURRENCE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* 4. 飞书视频会议 + 允许参与人发起会议 + 质检与敏感开关 */}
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

            {/* 5. 会议室 */}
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
                    <select
                      className="select"
                      style={{ height: 28, fontSize: 12, maxWidth: 210 }}
                      value={formRoomId}
                      onChange={(e) => setFormRoomId(e.target.value)}
                    >
                      {rooms
                        .filter((r) => r.status === 'active')
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            换：{r.campus} · {r.name}
                          </option>
                        ))}
                    </select>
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

            {/* 6. 添加地点 & 无需签到 */}
            <div className="quick-row">
              <MapPin size={15} className="quick-row-icon" />
              <div style={{ flex: 1, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180, height: 30, fontSize: 13 }}
                  placeholder="添加地点（选填，写入飞书日程地点）"
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, color: 'var(--text-2)' }}>
                  <input
                    type="checkbox"
                    checked={formNoCheckin}
                    onChange={(e) => setFormNoCheckin(e.target.checked)}
                  />
                  无需签到
                </label>
              </div>
            </div>

            {/* 7. 允许创建会议群（图5红框1） */}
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

            {/* 8. 关联文档 + 添加描述 */}
            <div className="quick-row">
              <FileText size={15} className="quick-row-icon" />
              <input
                className="input"
                style={{ flex: 1, height: 30, fontSize: 12 }}
                placeholder="关联飞书文档链接作为会议参考材料（选填）"
                value={formDocLink}
                onChange={(e) => setFormDocLink(e.target.value)}
              />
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

            {/* 9. 添加附件（图5红框2） */}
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

            {/* 10. 多条提醒配置（图5红框3：提前5分钟 / 添加提醒） */}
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

            {/* 11. 公开范围 + 忙碌/空闲 + 归属统计部门（对齐图5底栏） */}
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
                  title="归属统计部门（行政/PMO代约可覆盖）"
                  value={formDept}
                  onChange={(e) => setFormDept(e.target.value)}
                >
                  {DEPARTMENTS.map((d) => (
                    <option key={d} value={d}>
                      统计归属：{d}
                    </option>
                  ))}
                </select>
              </div>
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
                disabled={livePopoverErrors.length > 0 || submitting}
                onClick={handleSaveBooking}
              >
                {submitting ? '正在写入飞书...' : confirmNoMinutes ? '确认保存' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 点击已约横条弹出的轻量详情浮窗 */}
      {inspectBooking && (
        <div
          className="quick-popover"
          style={{ top: inspectBooking.top, left: inspectBooking.left, width: 320 }}
        >
          <div className="panel-header" style={{ padding: '10px 14px' }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>
              {inspectBooking.booking.isSensitive ? '已预订（隐私保护）' : inspectBooking.booking.title}
            </span>
            <button
              className="btn btn-sm"
              style={{ border: 'none', padding: '0 4px' }}
              onClick={() => setInspectBooking(null)}
            >
              <X size={14} />
            </button>
          </div>
          <div style={{ padding: '10px 14px', fontSize: 12, color: 'var(--text-2)', lineHeight: '22px' }}>
            <div>
              时段：{inspectBooking.booking.date} {formatHour(inspectBooking.booking.startHour)} –{' '}
              {formatHour(inspectBooking.booking.startHour + inspectBooking.booking.durationHours)}
            </div>
            <div>会议室：{inspectBooking.booking.roomName}</div>
            <div>
              发起人：{inspectBooking.booking.organizer}（{inspectBooking.booking.department}）
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
