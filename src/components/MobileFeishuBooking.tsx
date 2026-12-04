import React, { useMemo, useState } from 'react';
import {
  Building2,
  Calendar as CalendarIcon,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Info,
  Monitor,
  Plus,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { MeetingRoom, RoomSlotBooking } from '../types';
import { MyBookingItem } from './BookingView';

interface MobileFeishuBookingProps {
  rooms: MeetingRoom[];
  allRooms: MeetingRoom[];
  bookings: RoomSlotBooking[];
  myBookings: MyBookingItem[];
  selectedDate: string;
  todayStr: string;
  nowHour: number;
  loadingRooms: boolean;
  campuses: string[];
  campusFilter: string;
  onChangeCampus: (v: string) => void;
  floors: string[];
  floorFilter: string;
  onChangeFloor: (v: string) => void;
  allDevices: string[];
  deviceFilters: string[];
  onToggleDevice: (d: string) => void;
  onClearDevices: () => void;
  minCapacity: number;
  onChangeMinCapacity: (n: number) => void;
  onChangeDate: (dateStr: string) => void;
  onRefreshRooms: () => void;
  onOpenCreate: (mode: 'room' | 'online', roomId?: string, startHour?: number) => void;
  onInspectBooking: (booking: RoomSlotBooking, ev: React.MouseEvent) => void;
  onSwitchToMine: () => void;
  onSwitchToMatrix: () => void;
  subTab: 'matrix' | 'mine';
  mineContent: React.ReactNode;
}

const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六'];
const MINI_START = 9;
const MINI_END = 23;
const MINI_SPAN = MINI_END - MINI_START;
const MINI_MARKS = [10, 12, 14, 16, 18, 20, 22];
const DETAIL_HOURS = Array.from({ length: 16 }, (_, i) => 9 + i); // 9..24
const HOUR_HEIGHT = 52;

function parseYMD(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function toYMD(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDaysYMD(ymd: string, delta: number): string {
  const d = parseYMD(ymd);
  d.setDate(d.getDate() + delta);
  return toYMD(d);
}

function getWeekDates(anchorYMD: string): Date[] {
  const d = parseYMD(anchorYMD);
  const dow = d.getDay(); // 0=Sun..6=Sat
  const start = new Date(d);
  start.setDate(d.getDate() - dow);
  return Array.from({ length: 7 }, (_, i) => {
    const x = new Date(start);
    x.setDate(start.getDate() + i);
    return x;
  });
}

function getMonthGrid(anchorYMD: string): { date: Date; inMonth: boolean }[] {
  const d = parseYMD(anchorYMD);
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const startOffset = first.getDay();
  const start = new Date(first);
  start.setDate(1 - startOffset);
  return Array.from({ length: 35 }, (_, i) => {
    const x = new Date(start);
    x.setDate(start.getDate() + i);
    return { date: x, inMonth: x.getMonth() === d.getMonth() };
  });
}

function fmtClock(h: number): string {
  const mins = Math.round(h * 60);
  const hh = Math.floor(mins / 60);
  const mm = ((mins % 60) + 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const MobileFeishuBooking: React.FC<MobileFeishuBookingProps> = ({
  rooms,
  bookings,
  myBookings,
  selectedDate,
  todayStr,
  nowHour,
  loadingRooms,
  campuses,
  campusFilter,
  onChangeCampus,
  floors,
  floorFilter,
  onChangeFloor,
  allDevices,
  deviceFilters,
  onToggleDevice,
  onClearDevices,
  minCapacity,
  onChangeMinCapacity,
  onChangeDate,
  onRefreshRooms,
  onOpenCreate,
  onInspectBooking,
  onSwitchToMine,
  onSwitchToMatrix,
  subTab,
  mineContent,
}) => {
  const [monthExpanded, setMonthExpanded] = useState(false);
  const [filterSheet, setFilterSheet] = useState<'none' | 'level' | 'device' | 'capacity'>('none');
  const [capDraft, setCapDraft] = useState(String(minCapacity || ''));

  // 单会议室纵向详情视图（对齐飞书图 4/5/6）
  const [detailRoomId, setDetailRoomId] = useState<string | null>(null);
  const [detailMonthOpen, setDetailMonthOpen] = useState(false);
  const [detailInfoExpanded, setDetailInfoExpanded] = useState(false);

  const selectedObj = useMemo(() => parseYMD(selectedDate), [selectedDate]);
  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);
  const monthGrid = useMemo(() => getMonthGrid(selectedDate), [selectedDate]);

  const detailRoom = useMemo(
    () => (detailRoomId ? rooms.find((r) => r.id === detailRoomId) || null : null),
    [detailRoomId, rooms]
  );

  const detailRoomBookings = useMemo(() => {
    if (!detailRoom) return [];
    return bookings
      .filter(
        (b) =>
          !b.isOnlineOnly &&
          b.status !== '已取消' &&
          b.roomId === detailRoom.id &&
          b.date === selectedDate
      )
      .sort((a, b) => a.startHour - b.startHour);
  }, [detailRoom, bookings, selectedDate]);

  const dateTitleText = useMemo(() => {
    const m = selectedObj.getMonth() + 1;
    const day = selectedObj.getDate();
    if (selectedDate === todayStr) return `${m}月${day}日 (今天)`;
    return `${m}月${day}日 (周${WEEKDAY_CN[selectedObj.getDay()]})`;
  }, [selectedObj, selectedDate, todayStr]);

  const levelActive = campusFilter !== 'ALL' || floorFilter !== 'ALL';
  const levelLabel =
    floorFilter !== 'ALL'
      ? floorFilter
      : campusFilter !== 'ALL'
      ? campusFilter
      : '所属层级';

  const nowLineMiniPct =
    selectedDate === todayStr && nowHour >= MINI_START && nowHour <= MINI_END
      ? ((nowHour - MINI_START) / MINI_SPAN) * 100
      : null;

  // ==================== 单会议室纵向时间轴详情页（对齐图 4 / 图 5 / 图 6） ====================
  if (detailRoom) {
    const nowTopPx =
      selectedDate === todayStr && nowHour >= 9 && nowHour <= 24
        ? (nowHour - 9) * HOUR_HEIGHT
        : null;

    return (
      <div className="fs-room-detail-overlay">
        {/* 顶栏 */}
        <div className="fs-room-detail-header">
          <button
            className="fs-icon-btn"
            onClick={() => {
              setDetailRoomId(null);
              setDetailMonthOpen(false);
              setDetailInfoExpanded(false);
            }}
          >
            <X size={18} />
          </button>
          <button
            className="fs-date-toggle-btn"
            onClick={() => setDetailMonthOpen((v) => !v)}
          >
            <span>{dateTitleText}</span>
            {detailMonthOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          <button
            className="btn btn-sm btn-primary"
            style={{ height: 28, fontSize: 12, padding: '0 10px' }}
            disabled={detailRoom.status !== 'active'}
            onClick={() => onOpenCreate('room', detailRoom.id)}
          >
            预约
          </button>
        </div>

        {/* 展开整月日历（图 6） */}
        {detailMonthOpen && (
          <div className="fs-month-panel">
            <div className="fs-month-nav">
              <button
                className="fs-icon-btn"
                onClick={() => onChangeDate(addDaysYMD(selectedDate, -30))}
              >
                <ChevronLeft size={16} />
              </button>
              <span style={{ fontWeight: 600, fontSize: 14 }}>
                {selectedObj.getFullYear()}年{selectedObj.getMonth() + 1}月
              </span>
              <button
                className="fs-icon-btn"
                onClick={() => onChangeDate(addDaysYMD(selectedDate, 30))}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="fs-week-header">
              {WEEKDAY_CN.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>
            <div className="fs-month-grid">
              {monthGrid.map((cell) => {
                const ymd = toYMD(cell.date);
                const isSel = ymd === selectedDate;
                const isToday = ymd === todayStr;
                return (
                  <button
                    key={ymd}
                    className={`fs-day-cell ${isSel ? 'selected' : ''} ${
                      isToday ? 'today' : ''
                    } ${cell.inMonth ? '' : 'muted'}`}
                    onClick={() => {
                      onChangeDate(ymd);
                      setDetailMonthOpen(false);
                    }}
                  >
                    <span>{cell.date.getDate()}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 纵向 09:00-24:00 时间轴（点击空白时段直接预约！） */}
        <div className="fs-vtimeline-scroll">
          <div
            className="fs-vtimeline-canvas"
            style={{ height: (DETAIL_HOURS.length - 1) * HOUR_HEIGHT + 28 }}
          >
            {DETAIL_HOURS.map((h, idx) => (
              <div
                key={h}
                className="fs-vtimeline-row"
                style={{ top: idx * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                onClick={() => {
                  if (selectedDate < todayStr) return;
                  if (selectedDate === todayStr && h + 1 <= nowHour) return;
                  if (h < 23 && detailRoom.status === 'active') {
                    onOpenCreate('room', detailRoom.id, h);
                  }
                }}
              >
                <span className="fs-vtimeline-hour">
                  {String(h).padStart(2, '0')}:00
                </span>
                <div className="fs-vtimeline-line" />
              </div>
            ))}

            {/* 已占用日程块 */}
            {detailRoomBookings.map((b) => {
              const clampedStart = Math.max(9, b.startHour);
              const clampedEnd = Math.min(24, b.startHour + b.durationHours);
              if (clampedEnd <= clampedStart) return null;
              const topPx = (clampedStart - 9) * HOUR_HEIGHT + 1;
              const heightPx = Math.max(24, (clampedEnd - clampedStart) * HOUR_HEIGHT - 2);
              return (
                <div
                  key={b.id}
                  className={`fs-vtimeline-event ${
                    b.source === 'meeting_elf' ? 'is-local' : ''
                  }`}
                  style={{ top: topPx, height: heightPx }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    onInspectBooking(b, ev);
                  }}
                >
                  <div className="fs-vtimeline-event-title">
                    {b.isSensitive ? '已预订（隐私保护）' : b.title}
                  </div>
                  {heightPx >= 36 && (
                    <div className="fs-vtimeline-event-sub">
                      {b.organizer} 已预定 · {fmtClock(b.startHour)}–
                      {fmtClock(b.startHour + b.durationHours)}
                    </div>
                  )}
                </div>
              );
            })}

            {/* 当前时刻红线 */}
            {nowTopPx !== null && (
              <div className="fs-vtimeline-now" style={{ top: nowTopPx }}>
                <span className="fs-vtimeline-now-dot" />
              </div>
            )}
          </div>
        </div>

        {/* 底部可展开/收起的会议室信息面板（对齐图 4 / 图 5） */}
        <div
          className={`fs-room-bottom-sheet ${detailInfoExpanded ? 'expanded' : ''}`}
        >
          <button
            className="fs-room-bottom-handle-btn"
            onClick={() => setDetailInfoExpanded((v) => !v)}
          >
            <span className="fs-sheet-grabber" />
            <div className="fs-room-bottom-title-row">
              <span style={{ fontWeight: 600, fontSize: 15 }}>{detailRoom.name}</span>
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {detailInfoExpanded ? '收起详情' : '点击空白时段可预约 · 查看详情'}
              </span>
            </div>
          </button>

          {detailInfoExpanded && (
            <div className="fs-room-bottom-details">
              <div className="fs-room-meta-line">
                <Users size={15} color="var(--text-3)" />
                <span>可容纳 {detailRoom.capacity || '-'} 人</span>
              </div>
              <div className="fs-room-meta-line">
                <Info size={15} color="var(--text-3)" />
                <span>
                  {detailRoom.devices.length > 0
                    ? detailRoom.devices.join(' · ')
                    : '标准配置'}
                </span>
              </div>
              <div className="fs-room-meta-line">
                <Building2 size={15} color="var(--text-3)" />
                <span>
                  {detailRoom.campus} · {detailRoom.floor}
                </span>
              </div>
              <div className="fs-room-meta-line">
                <Clock size={15} color="var(--text-3)" />
                <span>单次最长可预定 {detailRoom.maxDurationHours || 2} 小时</span>
              </div>
              <button
                className="btn btn-primary"
                style={{ width: '100%', justifyContent: 'center', marginTop: 8 }}
                disabled={detailRoom.status !== 'active'}
                onClick={() => onOpenCreate('room', detailRoom.id)}
              >
                <Plus size={15} /> 立即预约此会议室
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ==================== 飞书移动端主列表页（对齐图 1 / 图 2 / 图 3） ====================
  return (
    <div className="fs-mobile-booking">
      {/* 顶部年月 + 会议室 / 我的预约 Tab */}
      <div className="fs-cal-top">
        <button
          className="fs-month-trigger"
          onClick={() => setMonthExpanded((v) => !v)}
        >
          <span>
            {selectedObj.getFullYear()}年{selectedObj.getMonth() + 1}月
          </span>
          {monthExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>

        <div className="fs-top-subtabs">
          <button
            className={`fs-subtab-btn ${subTab === 'matrix' ? 'active' : ''}`}
            onClick={onSwitchToMatrix}
          >
            会议室
          </button>
          <button
            className={`fs-subtab-btn ${subTab === 'mine' ? 'active' : ''}`}
            onClick={onSwitchToMine}
          >
            我的日程 ({myBookings.length})
          </button>
        </div>
      </div>

      {subTab === 'mine' ? (
        <div style={{ marginTop: 8 }}>{mineContent}</div>
      ) : (
        <>
          {/* 7 天周日历条 / 展开整月日历 */}
          <div className="fs-calendar-strip">
            <div className="fs-week-header">
              {WEEKDAY_CN.map((w) => (
                <span key={w}>{w}</span>
              ))}
            </div>

            {monthExpanded ? (
              <div className="fs-month-grid">
                {monthGrid.map((cell) => {
                  const ymd = toYMD(cell.date);
                  const isSel = ymd === selectedDate;
                  const isToday = ymd === todayStr;
                  return (
                    <button
                      key={ymd}
                      className={`fs-day-cell ${isSel ? 'selected' : ''} ${
                        isToday ? 'today' : ''
                      } ${cell.inMonth ? '' : 'muted'}`}
                      onClick={() => {
                        onChangeDate(ymd);
                        setMonthExpanded(false);
                      }}
                    >
                      <span>{cell.date.getDate()}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="fs-week-row">
                <button
                  className="fs-week-arrow"
                  onClick={() => onChangeDate(addDaysYMD(selectedDate, -7))}
                  title="上一周"
                >
                  <ChevronLeft size={14} />
                </button>
                <div className="fs-week-days">
                  {weekDates.map((d) => {
                    const ymd = toYMD(d);
                    const isSel = ymd === selectedDate;
                    const isToday = ymd === todayStr;
                    return (
                      <button
                        key={ymd}
                        className={`fs-day-cell ${isSel ? 'selected' : ''} ${
                          isToday ? 'today' : ''
                        }`}
                        onClick={() => onChangeDate(ymd)}
                      >
                        <span className="fs-day-num">{d.getDate()}</span>
                        {isToday && <span className="fs-day-sub">今</span>}
                      </button>
                    );
                  })}
                </div>
                <button
                  className="fs-week-arrow"
                  onClick={() => onChangeDate(addDaysYMD(selectedDate, 7))}
                  title="下一周"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>

          {/* 飞书风格 3 项筛选胶囊 + 刷新按钮（图 1） */}
          <div className="fs-filter-bar">
            <div className="fs-filter-pills">
              <button
                className={`fs-filter-pill ${levelActive ? 'active' : ''}`}
                onClick={() => setFilterSheet('level')}
              >
                {levelLabel}
              </button>
              <button
                className={`fs-filter-pill ${deviceFilters.length > 0 ? 'active' : ''}`}
                onClick={() => setFilterSheet('device')}
              >
                设备{deviceFilters.length > 0 ? ` (${deviceFilters.length})` : ''}
              </button>
              <button
                className={`fs-filter-pill ${minCapacity > 0 ? 'active' : ''}`}
                onClick={() => {
                  setCapDraft(minCapacity > 0 ? String(minCapacity) : '');
                  setFilterSheet('capacity');
                }}
              >
                {minCapacity > 0 ? `≥${minCapacity}人` : '容纳人数'}
              </button>
            </div>
            <button
              className="fs-icon-btn"
              onClick={onRefreshRooms}
              disabled={loadingRooms}
              title="刷新会议室状态"
            >
              <RefreshCw size={15} className={loadingRooms ? 'ai-sparkle-icon' : ''} />
            </button>
          </div>

          {/* 会议室列表（带迷你横向忙闲条，对齐图 1） */}
          <div className="fs-room-list">
            {loadingRooms && rooms.length === 0 ? (
              <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text-3)' }}>
                正在加载会议室...
              </div>
            ) : rooms.length === 0 ? (
              <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text-3)' }}>
                暂无符合筛选条件的会议室
              </div>
            ) : (
              rooms.map((room) => {
                const roomBookings = bookings.filter(
                  (b) =>
                    !b.isOnlineOnly &&
                    b.status !== '已取消' &&
                    b.roomId === room.id &&
                    b.date === selectedDate
                );
                return (
                  <div
                    key={room.id}
                    className={`fs-room-item ${room.status !== 'active' ? 'disabled' : ''}`}
                    onClick={() => setDetailRoomId(room.id)}
                  >
                    <div className="fs-room-item-head">
                      <div style={{ minWidth: 0 }}>
                        <div className="fs-room-item-name">
                          <span>{room.name}</span>
                          {room.status !== 'active' && (
                            <span className="tag tag-gray" style={{ fontSize: 10 }}>
                              停用
                            </span>
                          )}
                        </div>
                        <div className="fs-room-item-meta">
                          <Users size={12} />
                          <span>{room.capacity || '-'}</span>
                          {room.devices.length > 0 && (
                            <>
                              <span style={{ opacity: 0.4 }}>|</span>
                              <span>{room.devices.join(' · ')}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <ChevronRight size={16} color="var(--text-3)" style={{ flexShrink: 0 }} />
                    </div>

                    {/* 迷你全天忙闲进度条（对齐图 1） */}
                    <div className="fs-mini-timeline">
                      <div className="fs-mini-track">
                        {Array.from({ length: MINI_SPAN }, (_, idx) => (
                          <div key={idx} className="fs-mini-grid-cell" />
                        ))}
                        {roomBookings.map((b) => {
                          const s = Math.max(MINI_START, b.startHour);
                          const e = Math.min(MINI_END, b.startHour + b.durationHours);
                          if (e <= s) return null;
                          const leftPct = ((s - MINI_START) / MINI_SPAN) * 100;
                          const widthPct = ((e - s) / MINI_SPAN) * 100;
                          return (
                            <div
                              key={b.id}
                              className={`fs-mini-busy-bar ${
                                b.source === 'meeting_elf' ? 'is-local' : ''
                              }`}
                              style={{ left: `${leftPct}%`, width: `${Math.max(widthPct, 1.5)}%` }}
                            />
                          );
                        })}
                        {nowLineMiniPct !== null && (
                          <div
                            className="fs-mini-now-line"
                            style={{ left: `${nowLineMiniPct}%` }}
                          />
                        )}
                      </div>
                      <div className="fs-mini-axis">
                        {MINI_MARKS.map((hr) => (
                          <span
                            key={hr}
                            style={{
                              left: `${((hr - MINI_START) / MINI_SPAN) * 100}%`,
                            }}
                          >
                            {hr}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* 右下角蓝色悬浮 + 按钮（对齐图 1） */}
          <button
            className="fs-fab-add"
            title="创建日程"
            onClick={() => onOpenCreate('room')}
          >
            <Plus size={24} />
          </button>
        </>
      )}

      {/* ==================== 底部筛选抽屉（对齐图 2 / 图 3） ==================== */}
      {filterSheet !== 'none' && (
        <div
          className="fs-bottom-backdrop"
          onClick={() => setFilterSheet('none')}
        >
          <div className="fs-bottom-sheet" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
              <span className="fs-sheet-grabber" />
            </div>

            {filterSheet === 'level' && (
              <div>
                <div className="fs-sheet-bar">
                  <button
                    className="fs-sheet-link"
                    onClick={() => {
                      onChangeCampus('ALL');
                      onChangeFloor('ALL');
                    }}
                  >
                    重置
                  </button>
                  <span style={{ fontWeight: 600, fontSize: 14 }}>所属层级（职场与楼层）</span>
                  <button
                    className="fs-sheet-link primary"
                    onClick={() => setFilterSheet('none')}
                  >
                    完成
                  </button>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>职场</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      className={`fs-filter-pill ${campusFilter === 'ALL' ? 'active' : ''}`}
                      onClick={() => {
                        onChangeCampus('ALL');
                        onChangeFloor('ALL');
                      }}
                    >
                      全部职场
                    </button>
                    {campuses.map((c) => (
                      <button
                        key={c}
                        className={`fs-filter-pill ${campusFilter === c ? 'active' : ''}`}
                        onClick={() => {
                          onChangeCampus(c);
                          onChangeFloor('ALL');
                        }}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-3)', marginBottom: 6 }}>楼层</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      className={`fs-filter-pill ${floorFilter === 'ALL' ? 'active' : ''}`}
                      onClick={() => onChangeFloor('ALL')}
                    >
                      全部楼层
                    </button>
                    {floors.map((f) => (
                      <button
                        key={f}
                        className={`fs-filter-pill ${floorFilter === f ? 'active' : ''}`}
                        onClick={() => onChangeFloor(f)}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {filterSheet === 'device' && (
              <div>
                <div className="fs-sheet-bar">
                  <button className="fs-sheet-link" onClick={onClearDevices}>
                    重置
                  </button>
                  <span style={{ fontWeight: 600, fontSize: 14 }}>设备筛选</span>
                  <button
                    className="fs-sheet-link primary"
                    onClick={() => setFilterSheet('none')}
                  >
                    确定
                  </button>
                </div>
                <div className="fs-device-list">
                  {allDevices.map((dev) => {
                    const checked = deviceFilters.includes(dev);
                    return (
                      <button
                        key={dev}
                        className="fs-device-row"
                        onClick={() => onToggleDevice(dev)}
                      >
                        <span className={`fs-radio-circle ${checked ? 'checked' : ''}`}>
                          {checked && <Check size={12} color="#fff" />}
                        </span>
                        <Monitor size={14} color="var(--text-3)" />
                        <span>{dev}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {filterSheet === 'capacity' && (
              <div>
                <div className="fs-sheet-bar">
                  <button
                    className="fs-sheet-link"
                    onClick={() => setFilterSheet('none')}
                  >
                    取消
                  </button>
                  <span style={{ fontWeight: 600, fontSize: 14 }}>最少需容纳人数</span>
                  <button
                    className="fs-sheet-link primary"
                    onClick={() => {
                      onChangeMinCapacity(Math.max(0, Number(capDraft) || 0));
                      setFilterSheet('none');
                    }}
                  >
                    确定
                  </button>
                </div>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={200}
                  className="input"
                  style={{ width: '100%', height: 42, fontSize: 16, marginBottom: 12 }}
                  placeholder="输入最少容纳人数，0 为不限"
                  value={capDraft}
                  onChange={(e) => setCapDraft(e.target.value)}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {[0, 4, 6, 10, 20, 30, 50].map((n) => (
                    <button
                      key={n}
                      className={`fs-filter-pill ${Number(capDraft || 0) === n ? 'active' : ''}`}
                      onClick={() => {
                        setCapDraft(n === 0 ? '' : String(n));
                        onChangeMinCapacity(n);
                        setFilterSheet('none');
                      }}
                    >
                      {n === 0 ? '不限' : `${n}人+`}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// 备用图标导出防止未使用警告
export const _unusedCal = CalendarIcon;
