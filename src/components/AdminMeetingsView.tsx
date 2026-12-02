import React, { useMemo, useState } from 'react';
import {
  Activity,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Download,
  History,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { QCRecord, RoleMeta, RoomSlotBooking } from '../types';
import { DEPARTMENTS } from '../data/mockData';

interface AdminMeetingsViewProps {
  bookings: RoomSlotBooking[];
  qcRecords: QCRecord[];
  roleMeta: RoleMeta;
  onToast: (msg: string) => void;
}

function formatHourClock(hourVal: number): string {
  const totalMins = Math.round(hourVal * 60);
  const hh = Math.floor(totalMins / 60);
  const mm = ((totalMins % 60) + 60) % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const AdminMeetingsView: React.FC<AdminMeetingsViewProps> = ({
  bookings,
  qcRecords,
  roleMeta,
  onToast,
}) => {
  const [tab, setTab] = useState<'进行中' | '待开始' | '今日已结束' | '已完成'>('已完成');
  const [deptFilter, setDeptFilter] = useState<string>('全部部门');
  const [keyword, setKeyword] = useState('');
  const [detailRecord, setDetailRecord] = useState<QCRecord | null>(null);

  const isDeptScoped = roleMeta.id === 'dept_head';

  const scopedBookings = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return bookings.filter((b) => {
      if (isDeptScoped && b.department !== roleMeta.department) return false;
      if (deptFilter !== '全部部门' && b.department !== deptFilter) return false;
      if (
        q &&
        !b.title.toLowerCase().includes(q) &&
        !b.organizer.toLowerCase().includes(q) &&
        !b.roomName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [bookings, isDeptScoped, roleMeta.department, deptFilter, keyword]);

  const scopedQc = useMemo(() => {
    return qcRecords.filter((r) => {
      if (isDeptScoped && r.deptSnapshot !== roleMeta.department) return false;
      if (deptFilter !== '全部部门' && r.deptSnapshot !== deptFilter) return false;
      if (keyword.trim() && !r.title.toLowerCase().includes(keyword.trim().toLowerCase())) {
        return false;
      }
      return true;
    });
  }, [qcRecords, isDeptScoped, roleMeta.department, deptFilter, keyword]);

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
        <button
          className="btn"
          onClick={() =>
            onToast('已导出当前筛选结果的脱敏 CSV（不含未授权原文与妙记链接，已写入审计日志）')
          }
        >
          <Download size={14} /> 导出脱敏台账
        </button>
      </div>

      {/* 顶部 KPI */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">
            <span>今日会议总数</span>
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
              今日已结束 <span className="tag tag-gray">{endedRoomList.length}</span>
            </button>
            <button
              className={`tab-btn ${tab === '已完成' ? 'active' : ''}`}
              onClick={() => setTab('已完成')}
            >
              已完成（含质检） <span className="tag tag-gray">{scopedQc.length}</span>
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!isDeptScoped && (
              <select
                className="select"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
              >
                <option value="全部部门">全部部门</option>
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
            <div style={{ position: 'relative', minWidth: 190 }}>
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: 9, color: 'var(--text-3)' }}
              />
              <input
                className="input"
                style={{ paddingLeft: 30, width: '100%' }}
                placeholder="搜索会议主题..."
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="table-wrap">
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
                <col style={{ width: '27%' }} />
                <col style={{ width: '17%' }} />
                <col style={{ width: '19%' }} />
                <col style={{ width: '19%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '9%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>会议主题</th>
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
                  <tr key={b.id}>
                    <td style={{ fontWeight: 500 }} title={b.isSensitive ? '已预订（隐私保护）' : b.title}>
                      {b.isSensitive ? '已预订（隐私保护）' : b.title}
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
