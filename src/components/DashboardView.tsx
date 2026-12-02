import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Eye,
  EyeOff,
  Lock,
  TrendingUp,
} from 'lucide-react';
import { QCRecord, RoleMeta } from '../types';

interface DashboardViewProps {
  mode: 'executive' | 'department';
  records: QCRecord[];
  roleMeta: RoleMeta;
  onToast: (msg: string) => void;
}

const MONTHLY_TREND = [
  { month: '07月', score: 20.4, version: 'v2.0' },
  { month: '08月', score: 21.2, version: 'v2.0' },
  { month: '09月', score: 21.8, version: 'v2.0' },
  { month: '10月', score: 22.9, version: 'v2.1' },
  { month: '11月', score: 24.1, version: 'v2.1' },
];

export const DashboardView: React.FC<DashboardViewProps> = ({
  mode,
  records,
  roleMeta,
  onToast,
}) => {
  const [revealOrganizerNames, setRevealOrganizerNames] = useState(false);

  const validRecords = useMemo(() => {
    return records.filter((r) => {
      if (!r.includedInStats || r.finalTotal === null) return false;
      if (mode === 'department' && roleMeta.id === 'dept_head') {
        return r.deptSnapshot === roleMeta.department;
      }
      return true;
    });
  }, [records, mode, roleMeta]);

  const avgScore = useMemo(() => {
    if (validRecords.length === 0) return 0;
    const sum = validRecords.reduce((acc, r) => acc + (r.finalTotal ?? 0), 0);
    return Number((sum / validRecords.length).toFixed(1));
  }, [validRecords]);

  const deptStats = useMemo(() => {
    const map = new Map<string, { sum: number; count: number; improve: number }>();
    validRecords.forEach((r) => {
      const cur = map.get(r.deptSnapshot) ?? { sum: 0, count: 0, improve: 0 };
      cur.sum += r.finalTotal ?? 0;
      cur.count += 1;
      if (r.finalGrade === '待改进') cur.improve += 1;
      map.set(r.deptSnapshot, cur);
    });
    return Array.from(map.entries())
      .map(([dept, v]) => ({
        dept,
        avg: Number((v.sum / v.count).toFixed(1)),
        count: v.count,
        improve: v.improve,
      }))
      .sort((a, b) => b.avg - a.avg);
  }, [validRecords]);

  const typeStats = useMemo(() => {
    const map = new Map<string, { sum: number; count: number }>();
    validRecords.forEach((r) => {
      const cur = map.get(r.meetingType) ?? { sum: 0, count: 0 };
      cur.sum += r.finalTotal ?? 0;
      cur.count += 1;
      map.set(r.meetingType, cur);
    });
    return Array.from(map.entries()).map(([type, v]) => ({
      type,
      avg: Number((v.sum / v.count).toFixed(1)),
      count: v.count,
    }));
  }, [validRecords]);

  const organizerStats = useMemo(() => {
    const map = new Map<string, { sum: number; count: number; dept: string }>();
    validRecords.forEach((r) => {
      const cur = map.get(r.organizer) ?? { sum: 0, count: 0, dept: r.deptSnapshot };
      cur.sum += r.finalTotal ?? 0;
      cur.count += 1;
      map.set(r.organizer, cur);
    });
    return Array.from(map.entries()).map(([name, v], idx) => ({
      anonName: `发起人 #${String(idx + 1).padStart(2, '0')}`,
      realName: name,
      dept: v.dept,
      avg: Number((v.sum / v.count).toFixed(1)),
      count: v.count,
    }));
  }, [validRecords]);

  const canRevealNames = roleMeta.id === 'governance_admin';

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">
            {mode === 'executive'
              ? '管理层看板（全公司视图）'
              : `部门看板 · ${roleMeta.department}`}
          </div>
          <div className="page-sub">
            当前生效标准：v2.1（2026-10-01 生效）· 跨版本分段呈现不做直接对比 · 含人工复核生效口径（final_*）
          </div>
        </div>
        <span className="tag tag-purple">
          不作个人绩效考核 · 部门归属按质检快照固化
        </span>
      </div>

      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-label">综合平均分（6–30分制）</div>
          <div className="kpi-value" style={{ color: 'var(--primary)' }}>
            {avgScore}
          </div>
          <div className="kpi-trend">有效纳入统计 {validRecords.length} 场</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">优秀场次占比</div>
          <div className="kpi-value" style={{ color: 'var(--success)' }}>
            {validRecords.length
              ? Math.round(
                  (validRecords.filter((r) => r.finalGrade === '优秀').length /
                    validRecords.length) *
                    100
                )
              : 0}
            %
          </div>
          <div className="kpi-trend">含全员会类型豁免生效场次</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">纪要按时发布率（≤24h）</div>
          <div className="kpi-value">94.2%</div>
          <div className="kpi-trend">环比上月 +3.1%</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">待办三要素完整率</div>
          <div className="kpi-value">81.5%</div>
          <div className="kpi-trend">事项 + 责任人 + 截止时间</div>
        </div>
      </div>

      <div className="qc-detail-grid" style={{ marginBottom: 16 }}>
        {/* 月度趋势（含版本切换分段标注） */}
        <div className="card card-pad">
          <div
            style={{
              fontWeight: 600,
              marginBottom: 14,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <TrendingUp size={16} color="var(--primary)" /> 月度综合得分趋势（跨版本分段）
            </span>
            <span className="tag tag-orange">10月起切换 v2.1 标准</span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-end',
              gap: 14,
              height: 170,
              padding: '12px 8px 4px',
              borderBottom: '1px solid var(--border)',
            }}
          >
            {MONTHLY_TREND.map((m, idx) => {
              const heightPct = Math.round((m.score / 30) * 100);
              const isNewVer = m.version === 'v2.1';
              return (
                <React.Fragment key={m.month}>
                  {idx === 3 && (
                    <div
                      style={{
                        borderLeft: '2px dashed var(--warning)',
                        height: '100%',
                        position: 'relative',
                      }}
                      title="v2.0 -> v2.1 评价标准版本切换线（分段展示，不做直接对比）"
                    />
                  )}
                  <div
                    style={{
                      flex: 1,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 6,
                      height: '100%',
                      justifyContent: 'flex-end',
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600 }}>{m.score}</span>
                    <div
                      style={{
                        width: '70%',
                        height: `${heightPct}%`,
                        background: isNewVer ? 'var(--primary)' : '#a9aeb8',
                        borderRadius: '6px 6px 0 0',
                      }}
                    />
                    <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {m.month} ({m.version})
                    </span>
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {/* 部门得分排名 / 会议类型对比 */}
        <div className="card card-pad">
          <div
            style={{
              fontWeight: 600,
              marginBottom: 14,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <BarChart3 size={16} color="var(--primary)" />
            {mode === 'executive' ? '各部门会议质量得分（快照口径）' : '本部门各会议类型得分明细'}
          </div>
          {mode === 'executive'
            ? deptStats.map((d) => (
                <div key={d.dept} className="bar-row">
                  <span className="bar-label">{d.dept}</span>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${(d.avg / 30) * 100}%`,
                        background:
                          d.avg >= 24
                            ? 'var(--success)'
                            : d.avg >= 18
                            ? 'var(--primary)'
                            : 'var(--danger)',
                      }}
                    />
                  </div>
                  <span style={{ minWidth: 85, textAlign: 'right', fontSize: 12 }}>
                    <strong>{d.avg}</strong> 分（{d.count} 场）
                  </span>
                </div>
              ))
            : typeStats.map((t) => (
                <div key={t.type} className="bar-row">
                  <span className="bar-label">{t.type}</span>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${(t.avg / 30) * 100}%`,
                        background: 'var(--primary)',
                      }}
                    />
                  </div>
                  <span style={{ minWidth: 85, textAlign: 'right', fontSize: 12 }}>
                    <strong>{t.avg}</strong> 分（{t.count} 场）
                  </span>
                </div>
              ))}
        </div>
      </div>

      {/* 管理层视图：发起人得分分布（默认匿名，仅归口可解密） */}
      {mode === 'executive' && (
        <div className="card card-pad">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 12,
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div>
              <div style={{ fontWeight: 600 }}>发起人会议得分分布（反个人排名保护）</div>
              <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
                依据制度约束：管理层视角默认匿名展示，防止变相绩效排名；仅归口部门管理员经授权可查看实名
              </div>
            </div>
            {canRevealNames ? (
              <button
                className="btn btn-sm"
                onClick={() => {
                  setRevealOrganizerNames((v) => !v);
                  onToast(
                    !revealOrganizerNames
                      ? '已以归口管理员身份解密发起人姓名（已写入审计日志）'
                      : '已切回匿名保护模式'
                  );
                }}
              >
                {revealOrganizerNames ? <EyeOff size={13} /> : <Eye size={13} />}
                {revealOrganizerNames ? '恢复匿名显示' : '归口授权解密实名'}
              </button>
            ) : (
              <span className="tag tag-gray">
                <Lock size={12} /> 默认匿名（仅归口可解密）
              </span>
            )}
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>发起人标识</th>
                  <th>所属部门</th>
                  <th>有效质检场次</th>
                  <th>平均得分</th>
                </tr>
              </thead>
              <tbody>
                {organizerStats.map((o) => (
                  <tr key={o.anonName}>
                    <td style={{ fontWeight: 500 }}>
                      {revealOrganizerNames && canRevealNames ? o.realName : o.anonName}
                    </td>
                    <td>{o.dept}</td>
                    <td>{o.count} 场</td>
                    <td>
                      <span
                        className={`tag ${
                          o.avg >= 24 ? 'tag-green' : o.avg >= 18 ? 'tag-orange' : 'tag-red'
                        }`}
                      >
                        {o.avg} / 30
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
