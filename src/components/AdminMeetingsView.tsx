import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  History,
  MapPin,
  Mic,
  Monitor,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Video,
  X,
} from 'lucide-react';
import { QCRecord, RoleMeta, RoomSlotBooking } from '../types';
import { DEPARTMENTS } from '../data/mockData';
import { api, VCMeetingDetailResp } from '../services/api';

interface AdminMeetingsViewProps {
  bookings: RoomSlotBooking[];
  qcRecords: QCRecord[];
  roleMeta: RoleMeta;
  selectedDate: string;
  loadingRooms: boolean;
  onChangeDate: (date: string) => void;
  onRefreshRooms: () => void;
  onToast: (msg: string) => void;
}

function getTodayShanghai(): string {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const sh = new Date(utc + 8 * 3600000);
  return `${sh.getFullYear()}-${String(sh.getMonth() + 1).padStart(2, '0')}-${String(
    sh.getDate()
  ).padStart(2, '0')}`;
}

function shiftDateYMD(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

function formatDateCN(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = weekdays[dt.getUTCDay()] || '';
  return `${y}年${String(m).padStart(2, '0')}月${String(d).padStart(2, '0')}日 (${wd})`;
}

function formatHourClock(hourVal: number): string {
  const totalMins = Math.round(hourVal * 60);
  const hh = Math.floor(totalMins / 60);
  const mm = ((totalMins % 60) + 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatDurationSec(sec: number): string {
  if (!sec || sec <= 0) return '0 分钟';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

export const AdminMeetingsView: React.FC<AdminMeetingsViewProps> = ({
  bookings,
  qcRecords,
  roleMeta,
  selectedDate,
  loadingRooms,
  onChangeDate,
  onRefreshRooms,
  onToast,
}) => {
  const todayStr = useMemo(() => getTodayShanghai(), []);
  const isToday = selectedDate === todayStr;

  const [tab, setTab] = useState<'进行中' | '待开始' | '今日已结束' | '已完成'>('已完成');
  const [deptFilter, setDeptFilter] = useState<string>('全部部门');
  const [onlySelectedDateQc, setOnlySelectedDateQc] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [detailRecord, setDetailRecord] = useState<QCRecord | null>(null);
  const [selectedBooking, setSelectedBooking] = useState<RoomSlotBooking | null>(null);
  const [vcDetail, setVcDetail] = useState<VCMeetingDetailResp | null>(null);
  const [vcLoading, setVcLoading] = useState(false);
  const [vcError, setVcError] = useState('');
  const [activeSessionIdx, setActiveSessionIdx] = useState(0);
  const vcReqSeqRef = useRef(0);

  // 切换日期时关闭已打开的详情抽屉，并智能切换有数据的 Tab（不打断「已完成（含质检）」Tab）
  useEffect(() => {
    setSelectedBooking(null);
    setTab((prev) => {
      if (prev === '已完成') return prev;
      if (selectedDate < todayStr && (prev === '进行中' || prev === '待开始')) {
        return '今日已结束';
      }
      if (selectedDate > todayStr && (prev === '进行中' || prev === '今日已结束')) {
        return '待开始';
      }
      return prev;
    });
  }, [selectedDate, todayStr]);

  const openBookingDetail = async (b: RoomSlotBooking) => {
    setSelectedBooking(b);
    setVcDetail(null);
    setVcError('');
    setActiveSessionIdx(0);
    setVcLoading(true);
    const reqId = ++vcReqSeqRef.current;
    try {
      const res = await api.getMeetingVCDetail({
        meetingNo: b.meetingNo || '',
        date: b.date,
        roomId: b.roomId,
      });
      if (reqId !== vcReqSeqRef.current) return;
      setVcDetail(res);
      if (res.vcError) {
        setVcError(res.vcError);
      }
    } catch (err) {
      if (reqId !== vcReqSeqRef.current) return;
      setVcError(err instanceof Error ? err.message : String(err));
    } finally {
      if (reqId === vcReqSeqRef.current) {
        setVcLoading(false);
      }
    }
  };

  const isDeptScoped = roleMeta.id === 'dept_head';

  const departmentOptions = useMemo(() => {
    const set = new Set<string>();
    bookings.forEach((b) => {
      const d = (b.department || '').trim();
      if (d) set.add(d);
    });
    qcRecords.forEach((r) => {
      const d = (r.deptSnapshot || '').trim();
      if (d) set.add(d);
    });
    if (set.size === 0) {
      DEPARTMENTS.forEach((d) => set.add(d));
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [bookings, qcRecords]);

  const scopedBookings = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return bookings.filter((b) => {
      if (b.date !== selectedDate) return false;
      if (isDeptScoped && b.department !== roleMeta.department) return false;
      if (deptFilter !== '全部部门' && b.department !== deptFilter) return false;
      if (
        q &&
        !b.title.toLowerCase().includes(q) &&
        !b.organizer.toLowerCase().includes(q) &&
        !b.department.toLowerCase().includes(q) &&
        !b.roomName.toLowerCase().includes(q) &&
        !(b.meetingNo || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [bookings, selectedDate, isDeptScoped, roleMeta.department, deptFilter, keyword]);

  const scopedQc = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return qcRecords.filter((r) => {
      if (onlySelectedDateQc && r.date !== selectedDate) return false;
      if (isDeptScoped && r.deptSnapshot !== roleMeta.department) return false;
      if (deptFilter !== '全部部门' && r.deptSnapshot !== deptFilter) return false;
      if (
        q &&
        !r.title.toLowerCase().includes(q) &&
        !r.organizer.toLowerCase().includes(q) &&
        !r.deptSnapshot.toLowerCase().includes(q) &&
        !r.meetingId.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [qcRecords, onlySelectedDateQc, selectedDate, isDeptScoped, roleMeta.department, deptFilter, keyword]);

  const ongoingList = scopedBookings.filter((b) => b.status === '进行中');
  const upcomingList = scopedBookings.filter(
    (b) => b.status === '待开始' || b.status === '审批中'
  );
  const endedRoomList = scopedBookings.filter((b) => b.status === '已完成');

  const improveCount = scopedQc.filter((r) => r.includedInStats && r.finalGrade === '待改进').length;
  const coveredCount = scopedQc.filter(
    (r) => r.status !== '不质检' && r.status !== '已撤回'
  ).length;

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">
            管理端 · 会议管理
            {isDeptScoped && (
              <span className="tag tag-blue" style={{ marginLeft: 10 }}>
                仅限本部门：{roleMeta.department}
              </span>
            )}
          </div>
          <div className="page-sub">
            全公司或本部门「待开始 / 进行中 / 已完成」会议全景台账，所有敏感访问与操作不可删留痕
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className={`btn btn-sm ${isToday ? 'btn-primary' : ''}`}
              onClick={() => onChangeDate(todayStr)}
            >
              今天
            </button>
            <button
              className="btn btn-sm"
              style={{ padding: '0 7px' }}
              title="前一天"
              onClick={() => onChangeDate(shiftDateYMD(selectedDate, -1))}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              className="btn btn-sm"
              style={{ padding: '0 7px' }}
              title="后一天"
              onClick={() => onChangeDate(shiftDateYMD(selectedDate, 1))}
            >
              <ChevronRight size={14} />
            </button>
            <label
              className="date-pill-box"
              style={{ cursor: 'pointer', position: 'relative' }}
              title="选择查看日期"
            >
              <span>{formatDateCN(selectedDate)}</span>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && onChangeDate(e.target.value)}
                style={{ position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer' }}
              />
              <Calendar size={14} color="var(--text-3)" />
            </label>
            <button
              className="btn btn-sm"
              style={{ padding: '0 8px' }}
              disabled={loadingRooms}
              title="强制刷新所选日期的飞书日程"
              onClick={onRefreshRooms}
            >
              <RefreshCw size={13} className={loadingRooms ? 'ai-sparkle-icon' : ''} />
            </button>
          </div>
          <button
            className="btn"
            onClick={() =>
              onToast('已导出当前筛选结果的脱敏 CSV（不含未授权原文与妙记链接，已写入审计日志）')
            }
          >
            <Download size={14} /> 导出脱敏台账
          </button>
        </div>
      </div>

      {/* 顶部 KPI */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>{isToday ? '今日会议总数' : `${selectedDate} 会议总数`}</span>
            <CalendarClock size={15} color="var(--primary)" />
          </div>
          <div className="kpi-value">{scopedBookings.length}</div>
          <div className="kpi-trend">含会议室预约与飞书同步日程</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>当前进行中</span>
            <Activity size={15} color="var(--success)" />
          </div>
          <div className="kpi-value" style={{ color: 'var(--success)' }}>
            {ongoingList.length}
          </div>
          <div className="kpi-trend">支持提前释放空闲会议室</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>本周待改进场次</span>
            <ClipboardList size={15} color="var(--danger)" />
          </div>
          <div className="kpi-value" style={{ color: 'var(--danger)' }}>
            {improveCount}
          </div>
          <div className="kpi-trend">不含「信息不足」门控拦截</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>质检覆盖率（纳管口径）</span>
            <CheckCircle2 size={15} color="var(--primary)" />
          </div>
          <div className="kpi-value">96.8%</div>
          <div className="kpi-trend">已覆盖 {coveredCount} 场示例会议 · 目标 ≥95%</div>
        </div>
      </div>

      {/* 筛选与三分类 Tab */}
      <div className="card card-pad">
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
          <div className="tabs" style={{ marginBottom: 0, borderBottom: 'none' }}>
            <button
              className={`tab-btn ${tab === '进行中' ? 'active' : ''}`}
              onClick={() => setTab('进行中')}
            >
              进行中 <span className="tag tag-green">{ongoingList.length}</span>
            </button>
            <button
              className={`tab-btn ${tab === '待开始' ? 'active' : ''}`}
              onClick={() => setTab('待开始')}
            >
              待开始 / 审批中 <span className="tag tag-blue">{upcomingList.length}</span>
            </button>
            <button
              className={`tab-btn ${tab === '今日已结束' ? 'active' : ''}`}
              onClick={() => setTab('今日已结束')}
            >
              {isToday ? '今日已结束' : '当日已结束'}{' '}
              <span className="tag tag-gray">{endedRoomList.length}</span>
            </button>
            <button
              className={`tab-btn ${tab === '已完成' ? 'active' : ''}`}
              onClick={() => setTab('已完成')}
            >
              已完成（含质检） <span className="tag tag-gray">{scopedQc.length}</span>
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {tab === '已完成' && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  fontSize: 12,
                  color: 'var(--text-2)',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={onlySelectedDateQc}
                  onChange={(e) => setOnlySelectedDateQc(e.target.checked)}
                />
                仅看 {selectedDate}
              </label>
            )}
            {!isDeptScoped && (
              <select
                className="select"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
              >
                <option value="全部部门">全部部门</option>
                {departmentOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            <div style={{ position: 'relative', minWidth: 210 }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
              />
              <input
                className="input"
                style={{ paddingLeft: 30, width: '100%' }}
                placeholder="搜索主题 / 会议 ID / 发起人..."
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="table-wrap" style={{ position: 'relative' }}>
          {tab !== '已完成' && loadingRooms && (
            <div
              style={{
                padding: '10px 14px',
                marginBottom: 10,
                borderRadius: 8,
                background: '#f5f8ff',
                border: '1px solid #d9e6ff',
                color: 'var(--primary)',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 7,
              }}
            >
              <RefreshCw size={13} className="ai-sparkle-icon" />
              <span>正在同步 {selectedDate} 飞书会议室日程…</span>
            </div>
          )}
          {tab === '已完成' ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>会议主题</th>
                  <th>类型</th>
                  <th>发起人 / 部门快照</th>
                  <th>参会口径</th>
                  <th>质检状态</th>
                  <th>最终等级 / 分数</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {scopedQc.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{r.title}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        {r.date} {r.startTime}–{r.endTime} · {r.location}
                        {r.meetingId ? ` · 会议 ID: ${r.meetingId}` : ''}
                      </div>
                    </td>
                    <td>
                      <span className="tag tag-gray">{r.meetingType}</span>
                    </td>
                    <td>
                      <div>{r.organizer}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                        {r.deptSnapshot}
                        {r.bookedByProxy ? ' (代约覆盖)' : ''}
                      </div>
                    </td>
                    <td>
                      <div>
                        {r.attendedOrRsvpCount}/{r.invitedCount}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {r.attendanceMode === 'VC_ACTUAL' ? 'VC 实到' : '纯线下 RSVP'}
                      </div>
                    </td>
                    <td>
                      <span className="tag tag-blue">{r.status}</span>
                    </td>
                    <td>
                      {r.finalGrade ? (
                        <span
                          className={`tag ${
                            r.finalGrade === '优秀'
                              ? 'tag-green'
                              : r.finalGrade === '良好'
                              ? 'tag-orange'
                              : 'tag-red'
                          }`}
                        >
                          {r.finalGrade} {r.finalTotal}/30
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-3)' }}>—</span>
                      )}
                    </td>
                    <td>
                      <button className="btn btn-sm" onClick={() => setDetailRecord(r)}>
                        台账与审计
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="data-table fixed-cols">
              <colgroup>
                <col style={{ width: '24%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '8%' }} />
                <col style={{ width: '8%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>会议主题</th>
                  <th>会议 ID</th>
                  <th>时间</th>
                  <th>地点 / 会议室</th>
                  <th>发起人 / 归属部门</th>
                  <th>来源</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {(tab === '进行中'
                  ? ongoingList
                  : tab === '待开始'
                  ? upcomingList
                  : endedRoomList
                ).map((b) => (
                  <tr
                    key={b.id}
                    onClick={() => void openBookingDetail(b)}
                    style={{ cursor: 'pointer' }}
                    title="点击查看会议实时运行详情与参会人明细"
                  >
                    <td style={{ fontWeight: 500, color: 'var(--primary)' }} title={b.isSensitive ? '已预订（隐私保护）' : b.title}>
                      {b.isSensitive ? '已预订（隐私保护）' : b.title}
                    </td>
                    <td
                      style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, color: b.meetingNo ? 'var(--text-2)' : 'var(--text-3)' }}
                      title={b.meetingNo || '无会议 ID'}
                    >
                      {b.meetingNo || '—'}
                    </td>
                    <td>
                      {b.date} {formatHourClock(b.startHour)}–
                      {formatHourClock(b.startHour + b.durationHours)}
                    </td>
                    <td title={`${b.campus} · ${b.roomName}`}>
                      {b.campus} · {b.roomName}
                    </td>
                    <td title={`${b.organizer} / ${b.department}`}>
                      {b.organizer} / {b.department}
                    </td>
                    <td>
                      <span className="tag tag-gray">
                        {b.source === 'lark_app' ? '飞书同步' : '会议精灵'}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`tag ${
                          b.status === '进行中'
                            ? 'tag-green'
                            : b.status === '审批中'
                            ? 'tag-orange'
                            : b.status === '已完成'
                            ? 'tag-gray'
                            : 'tag-blue'
                        }`}
                      >
                        {b.status === '已完成' ? '已结束' : b.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* 点击预约会议行弹出的飞书实时详情抽屉 */}
      {selectedBooking && (() => {
        const sessions = vcDetail?.sessions || [];
        const activeSess = sessions[activeSessionIdx] || sessions[0] || null;
        const plannedMins = Math.round(selectedBooking.durationHours * 60);
        const plannedEndUnix = (() => {
          const base = new Date(`${selectedBooking.date}T00:00:00+08:00`).getTime() / 1000;
          return base + Math.round((selectedBooking.startHour + selectedBooking.durationHours) * 3600);
        })();
        const diffEndMins =
          activeSess && activeSess.status === 3 && activeSess.endTime > 0
            ? Math.round((activeSess.endTime - plannedEndUnix) / 60)
            : null;
        return (
          <div className="modal-backdrop" onClick={() => setSelectedBooking(null)}>
            <div
              className="drawer-panel"
              style={{ width: 560, maxWidth: '94vw' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="panel-header">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 600, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>
                      {selectedBooking.isSensitive ? '已预订（隐私保护）' : selectedBooking.title}
                    </span>
                    <span className="tag tag-gray">
                      {selectedBooking.source === 'lark_app' ? '飞书同步' : '会议精灵'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    {selectedBooking.meetingNo ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          cursor: 'pointer',
                          color: 'var(--text-2)',
                        }}
                        title="点击复制会议 ID"
                        onClick={() => {
                          if (selectedBooking.meetingNo) {
                            navigator.clipboard?.writeText(selectedBooking.meetingNo).catch(() => {});
                            onToast(`已复制会议 ID：${selectedBooking.meetingNo}`);
                          }
                        }}
                      >
                        会议 ID：{selectedBooking.meetingNo} <Copy size={11} />
                      </span>
                    ) : (
                      <span>无视频会议 ID</span>
                    )}
                    <span>·</span>
                    <span>
                      发起人：{selectedBooking.organizer} / {selectedBooking.department}
                    </span>
                  </div>
                </div>
                <button className="btn btn-sm" onClick={() => setSelectedBooking(null)}>
                  <X size={14} />
                </button>
              </div>

              <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* 基础预约卡片 */}
                <div
                  style={{
                    padding: 12,
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    background: '#fafbfc',
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '10px 14px',
                    fontSize: 13,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>预约排期</div>
                    <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}>
                      <Clock size={13} color="var(--primary)" />
                      <span>
                        {selectedBooking.date} {formatHourClock(selectedBooking.startHour)}–
                        {formatHourClock(selectedBooking.startHour + selectedBooking.durationHours)}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-3)' }}>（{plannedMins} 分钟）</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>地点 / 会议室</div>
                    <div style={{ fontWeight: 500, display: 'flex', alignItems: 'center', gap: 5 }}>
                      <MapPin size={13} color="var(--primary)" />
                      <span>
                        {selectedBooking.campus} · {selectedBooking.roomName}
                      </span>
                    </div>
                    {vcDetail?.roomMeta && (
                      <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                        容纳 {vcDetail.roomMeta.capacity || '-'} 人
                        {vcDetail.roomMeta.devices && vcDetail.roomMeta.devices.length > 0
                          ? ` · ${vcDetail.roomMeta.devices.join(' / ')}`
                          : ''}
                      </div>
                    )}
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>预约发起人</div>
                    <div style={{ fontWeight: 500 }}>{selectedBooking.organizer}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 2 }}>归属部门</div>
                    <div style={{ fontWeight: 500 }}>{selectedBooking.department}</div>
                  </div>
                </div>

                {/* 会议精灵本地预约补充信息 */}
                {vcDetail?.localMeta && (
                  <div
                    style={{
                      padding: 12,
                      border: '1px solid #d9e6ff',
                      borderRadius: 8,
                      background: '#f5f8ff',
                      fontSize: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                    }}
                  >
                    <div style={{ fontWeight: 600, color: 'var(--primary)', fontSize: 13 }}>
                      会议精灵预约元数据
                    </div>
                    <div>
                      <strong>关联事项：</strong>
                      {vcDetail.localMeta.topicLabel || '无'} · <strong>计划参会：</strong>
                      {vcDetail.localMeta.invitedCount} 人 · <strong>自动录制质检：</strong>
                      {vcDetail.localMeta.enableMinutes ? '已开启' : '未开启'}
                    </div>
                    {vcDetail.localMeta.description && (
                      <div style={{ color: 'var(--text-2)', whiteSpace: 'pre-wrap' }}>
                        <strong>议程描述：</strong>
                        {vcDetail.localMeta.description}
                      </div>
                    )}
                  </div>
                )}

                {/* 飞书 VC 实时运行数据 */}
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Video size={15} color="var(--primary)" /> 飞书视频会议实况数据
                    </div>
                    <button
                      className="btn btn-sm"
                      disabled={vcLoading}
                      onClick={() => void openBookingDetail(selectedBooking)}
                    >
                      <RefreshCw size={12} className={vcLoading ? 'ai-sparkle-icon' : ''} /> 刷新
                    </button>
                  </div>

                  {vcLoading ? (
                    <div
                      style={{
                        padding: 28,
                        border: '1px dashed var(--border)',
                        borderRadius: 8,
                        textAlign: 'center',
                        color: 'var(--text-3)',
                        fontSize: 13,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                      }}
                    >
                      <RefreshCw size={14} className="ai-sparkle-icon" />
                      <span>正在从飞书拉取会议实况与参会人明细…</span>
                    </div>
                  ) : vcError ? (
                    <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                      <span>拉取飞书会议实况失败：{vcError}</span>
                    </div>
                  ) : !activeSess ? (
                    <div
                      style={{
                        padding: 18,
                        border: '1px dashed var(--border)',
                        borderRadius: 8,
                        background: '#fafbfc',
                        color: 'var(--text-3)',
                        fontSize: 13,
                        lineHeight: 1.6,
                      }}
                    >
                      暂无飞书线上视频会议记录。可能原因：
                      <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                        <li>会议尚未开始（处于「待开始」状态）</li>
                        <li>参会人全程仅在会议室线下讨论，未点击飞书视频入会</li>
                      </ul>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {/* 多场次切换 */}
                      {sessions.length > 1 && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {sessions.map((s, idx) => (
                            <button
                              key={s.vcMeetingId}
                              className={`chip ${idx === activeSessionIdx ? 'active' : ''}`}
                              onClick={() => setActiveSessionIdx(idx)}
                            >
                              场次 {idx + 1} · {s.startTimeText || '--'}–{s.endTimeText || '进行中'}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* 真实运行指标 */}
                      <div
                        style={{
                          padding: 12,
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          display: 'grid',
                          gridTemplateColumns: 'repeat(2, 1fr)',
                          gap: '10px 14px',
                          fontSize: 13,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3 }}>VC 真实状态</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <span
                              className={`tag ${
                                activeSess.status === 2
                                  ? 'tag-green'
                                  : activeSess.status === 3
                                  ? 'tag-gray'
                                  : 'tag-blue'
                              }`}
                            >
                              {activeSess.statusLabel}
                            </span>
                            {diffEndMins !== null && diffEndMins <= -5 && (
                              <span className="tag tag-green">提前 {Math.abs(diffEndMins)} 分钟结束</span>
                            )}
                            {diffEndMins !== null && diffEndMins >= 5 && (
                              <span className="tag tag-orange">拖堂 {diffEndMins} 分钟</span>
                            )}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3 }}>实际起止 & 时长</div>
                          <div style={{ fontWeight: 500 }}>
                            {activeSess.startTimeText || '—'} –{' '}
                            {activeSess.status === 2 ? '进行中' : activeSess.endTimeText || '—'}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                            实际时长：{formatDurationSec(activeSess.durationSec)}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3 }}>线上实到人数</div>
                          <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <Users size={13} color="var(--primary)" />
                            <span>
                              {activeSess.participantCount} 人
                              {activeSess.participantCountAccumulated > activeSess.participantCount
                                ? `（累计 ${activeSess.participantCountAccumulated} 人次）`
                                : ''}
                            </span>
                            {activeSess.isExternal && <span className="tag tag-orange">含外部</span>}
                          </div>
                        </div>
                        <div>
                          <div style={{ fontSize: 11, color: 'var(--text-3)', marginBottom: 3 }}>录制与智能纪要</div>
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            <span className={`tag ${activeSess.useRecording ? 'tag-blue' : 'tag-gray'}`}>
                              {activeSess.useRecording
                                ? `已录制${
                                    activeSess.recordingDurationMs
                                      ? ` · ${formatDurationSec(Math.round(activeSess.recordingDurationMs / 1000))}`
                                      : ''
                                  }`
                                : '未录制'}
                            </span>
                            <span className={`tag ${activeSess.hasNote ? 'tag-green' : 'tag-gray'}`}>
                              {activeSess.hasNote ? '已生成纪要' : '无智能纪要'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 会议能力标签 */}
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>会议能力：</span>
                        <span className={`tag ${activeSess.useAudio ? 'tag-blue' : 'tag-gray'}`}>
                          <Mic size={11} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                          音频{activeSess.useAudio ? '已用' : '未用'}
                        </span>
                        <span className={`tag ${activeSess.useVideo ? 'tag-blue' : 'tag-gray'}`}>
                          <Video size={11} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                          摄像头{activeSess.useVideo ? '已开' : '未开'}
                        </span>
                        <span className={`tag ${activeSess.useShareScreen ? 'tag-blue' : 'tag-gray'}`}>
                          <Monitor size={11} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                          共享屏幕{activeSess.useShareScreen ? '已用' : '未用'}
                        </span>
                        {activeSess.usePstn && <span className="tag tag-blue">电话入会</span>}
                      </div>

                      {/* 快捷外链 */}
                      {(activeSess.appLink || activeSess.recordingUrl) && (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {activeSess.appLink && (
                            <a
                              href={activeSess.appLink}
                              target="_blank"
                              rel="noreferrer"
                              className="btn btn-sm"
                              style={{ textDecoration: 'none' }}
                            >
                              <ExternalLink size={12} /> 在飞书打开会议详情
                            </a>
                          )}
                          {activeSess.recordingUrl && (
                            <a
                              href={activeSess.recordingUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="btn btn-primary btn-sm"
                              style={{ textDecoration: 'none' }}
                            >
                              <FileText size={12} /> 打开飞书妙记
                            </a>
                          )}
                        </div>
                      )}

                      {/* 线上实到参会人清单 */}
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <span>线上实到参会人明细（{activeSess.participants.length}）</span>
                          <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--text-3)' }}>
                            不含未点视频入会的纯线下成员
                          </span>
                        </div>
                        {activeSess.participants.length === 0 ? (
                          <div style={{ fontSize: 12, color: 'var(--text-3)', padding: '8px 0' }}>
                            暂无参会人明细
                          </div>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {activeSess.participants.map((p, idx) => (
                              <div
                                key={`${p.openId || p.name}-${idx}`}
                                style={{
                                  padding: '9px 12px',
                                  border: '1px solid var(--border)',
                                  borderRadius: 8,
                                  fontSize: 12,
                                  background: '#ffffff',
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <strong style={{ fontSize: 13 }}>{p.name}</strong>
                                    {p.department && <span className="tag tag-gray">{p.department}</span>}
                                    {p.isHost && <span className="tag tag-blue">主持人</span>}
                                    {p.isCohost && <span className="tag tag-blue">联席主持人</span>}
                                    {p.isExternal && <span className="tag tag-orange">外部</span>}
                                  </div>
                                  <span style={{ fontWeight: 500, color: 'var(--text-2)' }}>
                                    在会 {p.durationText || formatDurationSec(p.durationSec)}
                                  </span>
                                </div>
                                <div
                                  style={{
                                    marginTop: 5,
                                    color: 'var(--text-3)',
                                    display: 'flex',
                                    gap: 10,
                                    flexWrap: 'wrap',
                                    fontSize: 11,
                                  }}
                                >
                                  {(p.joinTime || p.leaveTime) && (
                                    <span>
                                      时段：{p.joinTime || '—'} → {p.leaveTime || '仍在会'}
                                    </span>
                                  )}
                                  {p.device && <span>设备：{p.device}</span>}
                                  {p.location && <span>地点：{p.location}</span>}
                                  {p.leaveReason && <span>离会：{p.leaveReason}</span>}
                                  {p.sharing && <span style={{ color: 'var(--primary)' }}>曾共享屏幕</span>}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="panel-footer">
                <button className="btn" onClick={() => setSelectedBooking(null)}>
                  关闭
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 会议详情与审计日志抽屉 */}
      {detailRecord && (
        <div className="modal-backdrop" onClick={() => setDetailRecord(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>{detailRecord.title}</div>
                <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                  会议 ID：{detailRecord.meetingId} · 部门快照：{detailRecord.deptSnapshot}
                </div>
              </div>
              <button className="btn btn-sm" onClick={() => setDetailRecord(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="panel-body">
              <div className="alert alert-info">
                <ShieldCheck size={15} />
                <span>
                  运行 Trace：模型 {detailRecord.modelName} · 耗时 {detailRecord.latencySec}s ·
                  消耗 {detailRecord.tokensUsed} tokens · 标准 {detailRecord.standardVersion}
                </span>
              </div>

              <div style={{ fontWeight: 600, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                <History size={15} /> 不可删除操作审计日志（保留 ≥180 天）
              </div>
              {detailRecord.auditLogs.map((log) => (
                <div
                  key={log.id}
                  style={{
                    padding: 10,
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    marginBottom: 8,
                    fontSize: 13,
                  }}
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
                    <span>
                      <strong>{log.actor}</strong>（{log.role}）· {log.action}
                    </span>
                    <span>{log.time}</span>
                  </div>
                  <div style={{ color: 'var(--text-2)' }}>{log.detail}</div>
                </div>
              ))}
            </div>
            <div className="panel-footer">
              <button className="btn" onClick={() => setDetailRecord(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
