import {
  DimensionKey,
  DimensionScore,
  Grade,
  MeetingType,
  TranscriptParagraph,
  TypeWeightRule,
} from '../types';

export const DIMENSION_LABELS: Record<DimensionKey, string> = {
  goal: '目标与议程',
  discussion: '讨论质量',
  decision: '决议结论',
  action: '行动项责任',
  efficiency: '效率纪律',
  role: '参会角色',
};

export const TYPE_WEIGHT_RULES: TypeWeightRule[] = [
  {
    meetingType: '评审会',
    weights: { goal: 4, discussion: 5, decision: 6, action: 6, efficiency: 4, role: 5 },
    exemptActionHardFlaw: false,
    exemptKeyThreshold: false,
    note: '强化决议与行动项权重，严格执行硬伤降级与关键维度门槛',
  },
  {
    meetingType: '经营分析会',
    weights: { goal: 5, discussion: 6, decision: 6, action: 5, efficiency: 4, role: 4 },
    exemptActionHardFlaw: false,
    exemptKeyThreshold: false,
    note: '侧重数据讨论质量与经营决议，严格执行门槛',
  },
  {
    meetingType: '周会',
    weights: { goal: 5, discussion: 5, decision: 5, action: 5, efficiency: 5, role: 5 },
    exemptActionHardFlaw: false,
    exemptKeyThreshold: false,
    note: '六维均衡权重，标准门槛生效',
  },
  {
    meetingType: '例会',
    weights: { goal: 5, discussion: 5, decision: 5, action: 5, efficiency: 5, role: 5 },
    exemptActionHardFlaw: false,
    exemptKeyThreshold: false,
    note: '六维均衡权重，标准门槛生效',
  },
  {
    meetingType: '专题会',
    weights: { goal: 5, discussion: 6, decision: 5, action: 6, efficiency: 4, role: 4 },
    exemptActionHardFlaw: false,
    exemptKeyThreshold: false,
    note: '关注问题深挖与落地行动项',
  },
  {
    meetingType: '全员会',
    weights: { goal: 7, discussion: 4, decision: 4, action: 3, efficiency: 6, role: 6 },
    exemptActionHardFlaw: true,
    exemptKeyThreshold: true,
    note: '宣贯/同步型会议：豁免行动项硬伤降级与关键维度≤2限制，避免误判',
  },
];

export const DEFAULT_SENSITIVE_KEYWORDS = [
  '薪酬',
  '绩效沟通',
  '裁员',
  '面谈',
  '面试',
  '法务',
  '审计',
  '并购',
  '投诉处理',
  '来访',
];

export interface PipelineInput {
  title: string;
  attendeeCount: number;
  startHour: number;
  durationMinutes: number;
  manualSensitive: boolean;
  transcriptText: string;
  sensitiveKeywords?: string[];
}

export interface PipelineStepResult {
  step: string;
  status: 'pass' | 'blocked' | 'warn';
  detail: string;
  ms: number;
}

export interface PipelineSimulationOutput {
  finalStatus: '已质检' | '不质检' | '信息不足';
  meetingType?: MeetingType;
  steps: PipelineStepResult[];
  excludeReason?: string;
  insufficientReason?: string;
  scores?: DimensionScore[];
  totalScore?: number;
  grade?: Grade;
  conversionNote?: string | null;
  ruleTriggers: string[];
  paragraphs: TranscriptParagraph[];
}

/**
 * 确定性算分与门槛判定引擎（严格按 PRD v0.93 7.2.2 & 7.4.2：绝不交由 LLM 算术与判级）
 */
export function computeDeterministicGrade(
  scores: DimensionScore[],
  meetingType: MeetingType
): {
  total: number | null;
  grade: Grade | null;
  isInsufficient: boolean;
  conversionNote: string | null;
  ruleTriggers: string[];
} {
  const rule =
    TYPE_WEIGHT_RULES.find((r) => r.meetingType === meetingType) ?? TYPE_WEIGHT_RULES[2];
  const ruleTriggers: string[] = [];

  const doubtfulDims = scores.filter((s) => s.isDoubtful || s.score === null);
  if (doubtfulDims.length >= 3) {
    return {
      total: null,
      grade: null,
      isInsufficient: true,
      conversionNote: `存疑维度达 ${doubtfulDims.length} 项（≥3 项），自动降级为「信息不足」，暂不评级`,
      ruleTriggers: ['存疑项 ≥ 3 维，转入「信息不足（无法客观质检）」'],
    };
  }

  let weightedSum = 0;
  let validMaxWeight = 0;
  for (const dim of scores) {
    const w = rule.weights[dim.key] ?? 5;
    if (!dim.isDoubtful && dim.score !== null) {
      weightedSum += (dim.score / 5) * w;
      validMaxWeight += w;
    }
  }

  const rawTotal = validMaxWeight > 0 ? Math.round((weightedSum / validMaxWeight) * 30) : 6;
  const total = Math.max(6, Math.min(30, rawTotal));

  let conversionNote: string | null = null;
  if (doubtfulDims.length > 0) {
    conversionNote = `存在 ${doubtfulDims.length} 项存疑维度（${doubtfulDims
      .map((d) => d.label)
      .join('、')}），未计扣分，已按有效满分 ${validMaxWeight} 分等比折算至 30 分制`;
  }

  let grade: Grade = total >= 24 ? '优秀' : total >= 18 ? '良好' : '待改进';

  // 硬伤降级检测（任一有效非豁免维度 = 1 直接判待改进）
  const hardFlaws = scores.filter((s) => {
    if (s.isDoubtful || s.score === null) return false;
    if (s.key === 'action' && rule.exemptActionHardFlaw) return false;
    return s.score === 1;
  });

  if (hardFlaws.length > 0) {
    grade = '待改进';
    ruleTriggers.push(
      `硬伤降级生效：${hardFlaws.map((f) => `${f.label} 1 分`).join('、')}，直接判为「待改进」`
    );
  }

  // 关键维度门槛检测（决议结论或行动项 ≤ 2 最高评良，可按会议类型豁免）
  const decisionDim = scores.find((s) => s.key === 'decision');
  const actionDim = scores.find((s) => s.key === 'action');

  if (rule.exemptKeyThreshold) {
    if (
      (actionDim && actionDim.score !== null && actionDim.score <= 2) ||
      (decisionDim && decisionDim.score !== null && decisionDim.score <= 2)
    ) {
      ruleTriggers.push(
        `类型豁免生效：本场识别为「${meetingType}」，已按权重模板豁免行动项/决议关键门槛限制`
      );
    }
  } else {
    const lowKeyDims = [decisionDim, actionDim].filter(
      (d): d is DimensionScore => Boolean(d && !d.isDoubtful && d.score !== null && d.score <= 2)
    );
    if (lowKeyDims.length > 0 && grade === '优秀') {
      grade = '良好';
      ruleTriggers.push(
        `关键维度门槛生效：${lowKeyDims
          .map((d) => `${d.label} ${d.score} 分`)
          .join('、')}（≤2 分），本场最高评「良好」`
      );
    }
  }

  if (ruleTriggers.length === 0) {
    ruleTriggers.push(`已应用「${meetingType}」权重模板，按标准总分区间判定为「${grade}」`);
  }

  return { total, grade, isInsufficient: false, conversionNote, ruleTriggers };
}

/**
 * 程序化原文引用校验器：检验 LLM 摘录的 quote 是否真实存在于纪要原文
 */
export function verifyQuoteInTranscript(
  quote: string,
  paragraphs: TranscriptParagraph[]
): { verified: boolean; paragraphIndex: number | null } {
  const cleanQuote = quote.trim();
  if (!cleanQuote) return { verified: false, paragraphIndex: null };
  for (const p of paragraphs) {
    if (p.text.includes(cleanQuote)) {
      return { verified: true, paragraphIndex: p.index };
    }
  }
  // 容忍轻度标点差异的子串模糊校验（前 10 字）
  const prefix = cleanQuote.slice(0, Math.min(10, cleanQuote.length));
  for (const p of paragraphs) {
    if (prefix.length >= 6 && p.text.includes(prefix)) {
      return { verified: true, paragraphIndex: p.index };
    }
  }
  return { verified: false, paragraphIndex: null };
}

/**
 * 端到端流水线交互模拟器（供管理端 Live Sandbox 演示）
 */
export function runQcPipelineSimulation(input: PipelineInput): PipelineSimulationOutput {
  const steps: PipelineStepResult[] = [];
  const keywords = input.sensitiveKeywords ?? DEFAULT_SENSITIVE_KEYWORDS;

  // Step 1: 硬过滤排除规则（数据层优先）
  const hitReasons: string[] = [];
  if (input.manualSensitive) hitReasons.push('发起人开启「敏感会议手动豁免」');
  if (input.attendeeCount > 0 && input.attendeeCount < 2)
    hitReasons.push(`真实人类参会数 < 2（仅 ${input.attendeeCount} 人，不参与质检）`);
  if (input.startHour < 8 || input.startHour >= 20)
    hitReasons.push(`非工作时间会议（开始时间 ${input.startHour}:00，超出 08:00–20:00）`);
  if (input.durationMinutes < 3)
    hitReasons.push(`无效短会（实际时长 ${input.durationMinutes} 分钟 < 3 分钟）`);

  const combinedText = `${input.title} ${input.transcriptText}`;
  const hitWords = keywords.filter((kw) => combinedText.includes(kw));
  if (hitWords.length > 0) {
    hitReasons.push(`命中敏感词库：${hitWords.join('、')}`);
  }

  if (hitReasons.length > 0) {
    const reason = hitReasons.join('；');
    steps.push({
      step: '1. 硬过滤排除引擎',
      status: 'blocked',
      detail: `命中排除规则（${reason}），已中止后续 LLM 调用，仅归口可见原因`,
      ms: 14,
    });
    return {
      finalStatus: '不质检',
      steps,
      excludeReason: reason,
      ruleTriggers: ['数据层硬过滤拦截，未调用大模型，用户端仅显示「按规则不参与质检」'],
      paragraphs: [],
    };
  }

  steps.push({
    step: '1. 硬过滤排除引擎',
    status: 'pass',
    detail: '通过人数、时段、敏感词与豁免清单校验',
    ms: 12,
  });

  // 解析段落
  const lines = input.transcriptText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const paragraphs: TranscriptParagraph[] = lines.map((line, idx) => {
    const match = line.match(/^([^：:]{1,12})[：:]\s*(.+)$/);
    return {
      index: idx + 1,
      speaker: match ? match[1] : '未识别发言人',
      time: `00:${String(idx * 4 + 1).padStart(2, '0')}`,
      text: match ? match[2] : line,
    };
  });

  // Step 2: 纪要质量前置门控 (Garbage-in Gate)
  const plainLen = input.transcriptText.replace(/\s+/g, '').length;
  const identifiedSpeakers = new Set(
    paragraphs.filter((p) => p.speaker !== '未识别发言人').map((p) => p.speaker)
  );
  const gateIssues: string[] = [];
  if (plainLen < 150) gateIssues.push(`有效正文仅 ${plainLen} 字（低于 150 字门槛）`);
  if (identifiedSpeakers.size === 0) gateIssues.push('缺少发言人角色区分（ASR 未分离说话人）');
  if (/(嗯嗯嗯|啊啊啊|杂音|无法识别)/.test(input.transcriptText))
    gateIssues.push('检测到高频 ASR 转写噪声/乱码');

  if (gateIssues.length > 0) {
    const reason = gateIssues.join('；');
    steps.push({
      step: '2. 纪要质量前置门控 (Garbage-in Gate)',
      status: 'warn',
      detail: `质量拦截：${reason}。避免误判为低分「待改进」，输出「信息不足」`,
      ms: 19,
    });
    return {
      finalStatus: '信息不足',
      steps,
      insufficientReason: reason,
      ruleTriggers: ['纪要质量门控生效：暂不评级，已向发起人展示补充纪要重跑入口'],
      paragraphs,
    };
  }

  steps.push({
    step: '2. 纪要质量前置门控 (Garbage-in Gate)',
    status: 'pass',
    detail: `正文 ${plainLen} 字，识别到 ${identifiedSpeakers.size} 位发言人，转写质量合格`,
    ms: 18,
  });

  // Step 3: 会议类型识别 + 六维打分（启发式仿真，模拟结构化 LLM 输出）
  let meetingType: MeetingType = '专题会';
  if (/全员|宣贯|大会|通报/.test(input.title)) meetingType = '全员会';
  else if (/评审|架构|方案/.test(input.title)) meetingType = '评审会';
  else if (/经营|财务|营收|复盘/.test(input.title)) meetingType = '经营分析会';
  else if (/周会|周例会/.test(input.title)) meetingType = '周会';

  const rule =
    TYPE_WEIGHT_RULES.find((r) => r.meetingType === meetingType) ?? TYPE_WEIGHT_RULES[2];

  const hasGoal = /议程|目标|今天主要|本次会议/.test(input.transcriptText);
  const hasDecision = /决议|拍板|确定|通过|一致同意|定论/.test(input.transcriptText);
  const hasActionOwner = /(负责|牵头|跟进)/.test(input.transcriptText);
  const hasDeadline = /(周[一二三四五六日]|月底|\d+月\d+日|明天|本周|周五前)/.test(
    input.transcriptText
  );
  const hasOffTopic = /跑题|先不说|下次再聊|超时/.test(input.transcriptText);

  const pickParagraph = (regex: RegExp, fallbackIdx = 0) => {
    const found = paragraphs.find((p) => regex.test(p.text));
    return found ?? paragraphs[Math.min(fallbackIdx, paragraphs.length - 1)];
  };

  const pGoal = pickParagraph(/议程|目标|今天|本次/, 0);
  const pDisc = pickParagraph(/建议|方案|风险|数据|观点|问题/, 1);
  const pDec = pickParagraph(/决议|拍板|确定|同意|结论/, Math.min(2, paragraphs.length - 1));
  const pAct = pickParagraph(/负责|跟进|截止|周五|前完成/, paragraphs.length - 1);

  const rawScores: DimensionScore[] = [
    {
      key: 'goal',
      label: DIMENSION_LABELS.goal,
      weight: rule.weights.goal,
      score: hasGoal ? 4 : 2,
      reason: hasGoal ? '开场明确陈述了会议目标与议题边界' : '纪要中未见清晰议程与目标说明',
      quote: pGoal ? pGoal.text.slice(0, 42) : '',
      paragraphIndex: pGoal?.index ?? null,
      quoteVerified: false,
      isDoubtful: false,
    },
    {
      key: 'discussion',
      label: DIMENSION_LABELS.discussion,
      weight: rule.weights.discussion,
      score: identifiedSpeakers.size >= 3 ? 4 : 3,
      reason:
        identifiedSpeakers.size >= 3
          ? '多角色参与充分讨论并呈现不同视角'
          : '发言集中于少数人，观点碰撞一般',
      quote: pDisc ? pDisc.text.slice(0, 42) : '',
      paragraphIndex: pDisc?.index ?? null,
      quoteVerified: false,
      isDoubtful: false,
    },
    {
      key: 'decision',
      label: DIMENSION_LABELS.decision,
      weight: rule.weights.decision,
      score: hasDecision ? 4 : 2,
      reason: hasDecision ? '对核心议题形成了明确结论与拍板' : '讨论较多但缺少明确的最终决议结论',
      quote: pDec ? pDec.text.slice(0, 42) : '',
      paragraphIndex: pDec?.index ?? null,
      quoteVerified: false,
      isDoubtful: false,
    },
    {
      key: 'action',
      label: DIMENSION_LABELS.action,
      weight: rule.weights.action,
      score: hasActionOwner && hasDeadline ? 5 : hasActionOwner ? 3 : meetingType === '全员会' ? 2 : 1,
      reason:
        hasActionOwner && hasDeadline
          ? '行动项三要素（事项/责任人/截止时间）完整'
          : hasActionOwner
          ? '指明了责任人但缺少明确截止时间'
          : '未形成可追踪的行动项与明确责任人',
      quote: pAct ? pAct.text.slice(0, 42) : '',
      paragraphIndex: pAct?.index ?? null,
      quoteVerified: false,
      isDoubtful: false,
    },
    {
      key: 'efficiency',
      label: DIMENSION_LABELS.efficiency,
      weight: rule.weights.efficiency,
      score: hasOffTopic ? 2 : 4,
      reason: hasOffTopic ? '过程中出现议题发散或时间控制不足迹象' : '整体节奏紧凑，未见明显跑题',
      quote: hasOffTopic
        ? pickParagraph(/跑题|先不说|下次再聊|超时/).text.slice(0, 42)
        : pGoal?.text.slice(0, 42) ?? '',
      paragraphIndex: null,
      quoteVerified: false,
      isDoubtful: false,
    },
    {
      key: 'role',
      label: DIMENSION_LABELS.role,
      weight: rule.weights.role,
      score: null, // 模拟：仅凭纪要文本无法判定是否有无关旁听人员 -> 存疑项
      reason: '仅从文字纪要无法判断参会人中是否存在冗余旁听角色，标记为存疑项不扣分',
      quote: '',
      paragraphIndex: null,
      quoteVerified: false,
      isDoubtful: true,
    },
  ];

  steps.push({
    step: '3. 结构化 LLM 分析（单次 JSON Schema 调用）',
    status: 'pass',
    detail: `识别类型「${meetingType}」，输出 6 维分、原文摘录与 1 项存疑标记（约 1,420 tokens）`,
    ms: 1850,
  });

  // Step 4: 程序化原文引用校验器
  let verifiedCount = 0;
  let checkedCount = 0;
  const verifiedScores = rawScores.map((dim) => {
    if (dim.isDoubtful) return dim;
    checkedCount += 1;
    const check = verifyQuoteInTranscript(dim.quote, paragraphs);
    if (check.verified) {
      verifiedCount += 1;
      return { ...dim, quoteVerified: true, paragraphIndex: check.paragraphIndex };
    }
    return {
      ...dim,
      score: null,
      isDoubtful: true,
      quoteVerified: false,
      reason: `${dim.reason}（原文引用未通过校验，自动降级为存疑不扣分）`,
    };
  });

  steps.push({
    step: '4. 程序化原文校验器 (Grounding Check)',
    status: 'pass',
    detail: `校验 ${checkedCount} 条证据引用，${verifiedCount}/${checkedCount} 条精确锚定纪要原文段落`,
    ms: 8,
  });

  // Step 5: 确定性算分与规则判定引擎
  const calc = computeDeterministicGrade(verifiedScores, meetingType);
  steps.push({
    step: '5. 确定性算分与规则门槛引擎',
    status: calc.isInsufficient ? 'warn' : 'pass',
    detail: calc.isInsufficient
      ? calc.conversionNote ?? '存疑项过多'
      : `应用「${meetingType}」权重模板，总分 ${calc.total}/30，最终等级「${calc.grade}」`,
    ms: 5,
  });

  return {
    finalStatus: calc.isInsufficient ? '信息不足' : '已质检',
    meetingType,
    steps,
    scores: verifiedScores,
    totalScore: calc.total ?? undefined,
    grade: calc.grade ?? undefined,
    conversionNote: calc.conversionNote,
    ruleTriggers: calc.ruleTriggers,
    paragraphs,
  };
}
