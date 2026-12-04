export type Role =
  | 'employee'
  | 'organizer'
  | 'dept_head'
  | 'executive'
  | 'governance_admin'
  | 'ops';

export interface RoleMeta {
  id: Role;
  name: string;
  userName: string;
  department: string;
  badge: string;
  desc: string;
}

export type MeetingType = '评审会' | '经营分析会' | '周会' | '例会' | '专题会' | '全员会';
export type AttendanceMode = 'VC_ACTUAL' | 'RSVP_ONLY';
export type RoomStatus = 'active' | 'maintenance' | 'disabled';
export type BookingStatus = '审批中' | '待开始' | '进行中' | '已完成' | '已取消';

export type QCStatus =
  | '待质检'
  | '质检中'
  | '已质检'
  | '信息不足'
  | '质检失败'
  | '不质检'
  | '复核中'
  | '已改判'
  | '已作废'
  | '已撤回';

export type Grade = '优秀' | '良好' | '待改进';

export type DimensionKey =
  | 'goal'
  | 'discussion'
  | 'decision'
  | 'action'
  | 'efficiency'
  | 'role';

export interface DimensionScore {
  key: DimensionKey;
  label: string;
  score: number | null; // null = 存疑项 (N/A)
  weight: number;
  reason: string;
  quote: string;
  paragraphIndex: number | null;
  quoteVerified: boolean;
  isDoubtful: boolean;
}

export interface AISuggestion {
  id: string;
  issue: string;
  quoteRef: string;
  paragraphIndex: number | null;
  action: string;
  ownerRole: string;
  verification: string;
}

export interface TranscriptParagraph {
  index: number;
  speaker: string;
  time: string;
  text: string;
}

export interface AuditEntry {
  id: string;
  time: string;
  actor: string;
  role: string;
  action: string;
  detail: string;
}

export interface QCRecord {
  id: string;
  meetingId: string;
  title: string;
  meetingType: MeetingType;
  typeReason: string;
  date: string;
  startTime: string;
  endTime: string;
  plannedMinutes: number | null;
  actualMinutes: number;
  location: string; // room name or '线上视频会议'
  isOnline: boolean;
  organizer: string;
  isCurrentUserOrganizer?: boolean;
  isCurrentUserParticipant?: boolean;
  bookedByProxy?: string; // e.g. PMO代约
  deptSnapshot: string;
  attendanceMode: AttendanceMode;
  invitedCount: number;
  attendedOrRsvpCount: number;
  absentNames: string[]; // empty for RSVP_ONLY
  minutesPublishedAt: string;
  isMinutesOnTime: boolean;
  minutesUrl: string; // 高敏妙记链接
  transcript: TranscriptParagraph[];
  // 双轨评分：AI 原始分只读，Final 生效分可被人工复核更新
  aiScores: DimensionScore[];
  aiTotal: number | null;
  aiGrade: Grade | null;
  finalScores: DimensionScore[];
  finalTotal: number | null;
  finalGrade: Grade | null;
  conversionNote: string | null;
  ruleTriggers: string[];
  suggestions: AISuggestion[];
  standardVersion: string;
  weightTemplate: string;
  modelName: string;
  tokensUsed: number;
  latencySec: number;
  rerunCount: number; // 24h内限1次
  status: QCStatus;
  insufficientReason?: string;
  excludeReason?: string; // 仅归口可见
  reviewInfo?: {
    reviewer: string;
    reviewedAt: string;
    conclusion: '驳回' | '部分成立改判' | '完全成立作废';
    reason: string;
  };
  includedInStats: boolean;
  summaryLine: string;
  auditLogs: AuditEntry[];
}

export interface RoomSlotBooking {
  id: string;
  roomId: string;
  date: string; // YYYY-MM-DD
  startHour: number; // 9..18
  durationHours: number; // 0.5, 1, 2...
  title: string;
  organizer: string;
  organizerId?: string;
  organizerAvatar?: string;
  organizerNick?: string;
  department: string;
  meetingNo?: string;
  attendeeCount: number;
  source: 'meeting_elf' | 'lark_app';
  isSensitive: boolean;
  isMine?: boolean;
  isRecurring: boolean;
  status: BookingStatus;
  hasMinutes: boolean;
  isOnlineOnly?: boolean;
  campus: string;
  roomName: string;
  roomCapacity?: number;
}

export interface MeetingRoom {
  id: string;
  name: string;
  campus: string;
  floor: string;
  capacity: number;
  devices: string[];
  maxDurationHours: number;
  requiresApproval: boolean;
  status: RoomStatus;
  statusNote?: string;
  purpose: string;
}

export interface AppealTicket {
  id: string;
  qcId: string;
  meetingTitle: string;
  meetingDate: string;
  department: string;
  applicant: string;
  disputedDimensions: DimensionKey[];
  reason: string;
  submittedAt: string;
  slaDueAt: string;
  slaRemainingDays: number;
  status: '待受理' | '已驳回' | '部分成立改判' | '完全成立作废';
  handler?: string;
  resolution?: string;
}

export interface TypeWeightRule {
  meetingType: MeetingType;
  weights: Record<DimensionKey, number>;
  exemptActionHardFlaw: boolean;
  exemptKeyThreshold: boolean;
  note: string;
}
