from __future__ import annotations

import re
from typing import Dict, List, Optional, Tuple
from rapidfuzz import fuzz

from .models import (
    DeterministicResultOut,
    DimensionKey,
    DimensionScoreOut,
    Grade,
    MeetingType,
    TranscriptParagraph,
    TypeWeightConfig,
)

DIMENSION_LABELS: Dict[DimensionKey, str] = {
    "goal": "目标与议程",
    "discussion": "讨论质量",
    "decision": "决议结论",
    "action": "行动项责任",
    "efficiency": "效率纪律",
    "role": "参会角色",
}

DEFAULT_TYPE_WEIGHTS: Dict[MeetingType, TypeWeightConfig] = {
    "评审会": TypeWeightConfig(
        weights={"goal": 4, "discussion": 5, "decision": 6, "action": 6, "efficiency": 4, "role": 5},
        exempt_action_hard_flaw=False,
        exempt_key_threshold=False,
    ),
    "经营分析会": TypeWeightConfig(
        weights={"goal": 5, "discussion": 6, "decision": 6, "action": 5, "efficiency": 4, "role": 4},
        exempt_action_hard_flaw=False,
        exempt_key_threshold=False,
    ),
    "周会": TypeWeightConfig(
        weights={"goal": 5, "discussion": 5, "decision": 5, "action": 5, "efficiency": 5, "role": 5},
        exempt_action_hard_flaw=False,
        exempt_key_threshold=False,
    ),
    "例会": TypeWeightConfig(
        weights={"goal": 5, "discussion": 5, "decision": 5, "action": 5, "efficiency": 5, "role": 5},
        exempt_action_hard_flaw=False,
        exempt_key_threshold=False,
    ),
    "专题会": TypeWeightConfig(
        weights={"goal": 5, "discussion": 6, "decision": 5, "action": 6, "efficiency": 4, "role": 4},
        exempt_action_hard_flaw=False,
        exempt_key_threshold=False,
    ),
    "全员会": TypeWeightConfig(
        weights={"goal": 7, "discussion": 4, "decision": 4, "action": 3, "efficiency": 6, "role": 6},
        exempt_action_hard_flaw=True,
        exempt_key_threshold=True,
    ),
}


_REAL_SPEAKER_CN_RE = re.compile(r"^[\u4e00-\u9fff]{2,4}(?:[（(][^）)]{1,10}[）)])?$")
_REAL_SPEAKER_LATIN_RE = re.compile(r"^(?:说话人\s*\d+|[A-Za-z][A-Za-z0-9 _.-]{1,18})$")
_NON_SPEAKER_SUFFIX_RE = re.compile(
    r"(?:方式|说明|步骤|规则|内容|操作|处理|要求|配置|逻辑|示例|调整|位置|路径|细节|技巧|结论|背景|目标|议程|方案|情况|问题|建议|风险|阶段|时间|主题|链接|记录|摘要|渠道|信息|流转|排期|审批|名称|金额|重量|比例|指标|总结)$"
)
_QUOTE_PREFIX_TAG_RE = re.compile(r"^(?:\[(?:[PSV]\d+|\d{1,2}:\d{2}(?::\d{2})?)\]\s*)+")


def _looks_like_speaker(prefix: str) -> bool:
    p = (prefix or "").strip()
    if not p or _NON_SPEAKER_SUFFIX_RE.search(p):
        return False
    return bool(_REAL_SPEAKER_CN_RE.match(p) or _REAL_SPEAKER_LATIN_RE.match(p))


def parse_paragraphs(
    raw_text: str,
    provided: List[TranscriptParagraph],
    verbatim_text: str = "",
) -> List[TranscriptParagraph]:
    if provided:
        return provided
    result: List[TranscriptParagraph] = []
    idx = 1

    def _append_lines(text: str, source: str) -> None:
        nonlocal idx
        lines = [line.strip() for line in re.split(r"\n+", text or "") if line.strip()]
        for line in lines:
            clean = re.sub(r"^[#*\-\s]+", "", line).strip()
            if not clean:
                continue
            time_str = ""
            tm = re.match(r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.+)$", clean)
            if tm:
                time_str = tm.group(1)
                clean = tm.group(2).strip()
            m = re.match(r"^([^：:]{1,24})[：:]\s*(.+)$", clean)
            if m and _looks_like_speaker(m.group(1)):
                result.append(
                    TranscriptParagraph(
                        index=idx,
                        source=source,
                        speaker=m.group(1).strip(),
                        time=time_str,
                        text=m.group(2).strip(),
                    )
                )
            else:
                result.append(
                    TranscriptParagraph(
                        index=idx,
                        source=source,
                        speaker="",
                        time=time_str,
                        text=clean,
                    )
                )
            idx += 1

    _append_lines(raw_text, "summary")
    if verbatim_text and verbatim_text.strip():
        _append_lines(verbatim_text, "verbatim")
    return result


def check_quality_gate(
    raw_text: str,
    paragraphs: List[TranscriptParagraph],
    min_chars: int = 150,
    verbatim_text: str = "",
) -> Optional[str]:
    """纪要质量前置门控 (Garbage-in Gate)：拦截极短文本或明显转写噪声，避免误判低分。"""
    para_compact = "".join(re.sub(r"\s+", "", p.text) for p in paragraphs)
    raw_compact = re.sub(r"\s+", "", (raw_text or "") + (verbatim_text or ""))
    compact = para_compact if para_compact else raw_compact
    issues: List[str] = []
    if len(compact) < min_chars:
        issues.append(f"有效正文仅 {len(compact)} 字（低于 {min_chars} 字质量门控阈值）")
    if re.search(r"(嗯嗯嗯嗯|啊啊啊啊|无法识别|杂音过大)", compact):
        issues.append("检测到高频 ASR 转写噪声/无法识别片段")
    if len(paragraphs) == 0:
        issues.append("纪要未能解析出有效段落")
    if issues:
        return "；".join(issues) + "。为防止将转写或记录问题误判为低分「待改进」，暂不评级。"
    return None


def verify_quote_grounding(
    quote: str, paragraphs: List[TranscriptParagraph]
) -> Tuple[bool, Optional[TranscriptParagraph]]:
    """使用 rapidfuzz 对模型引用的 quote 做跨源（原话 + 摘要）程序化原文锚点校验，拦截幻觉编造。"""
    q = (quote or "").strip().strip("“”\"'")
    q = _QUOTE_PREFIX_TAG_RE.sub("", q).strip()
    if len(q) < 4:
        return False, None

    # 1. 精确子串优先（同时兼容带「发言人：」前缀与纯正文，优先命中 verbatim 原话）
    ordered = sorted(paragraphs, key=lambda p: 0 if p.source == "verbatim" else 1)
    for p in ordered:
        full_line = f"{p.speaker}：{p.text}" if p.speaker else p.text
        if q in p.text or q in full_line:
            return True, p

    # 2. rapidfuzz 局部相似度容忍轻微标点/停用词差异
    best_score = 0.0
    best_para: Optional[TranscriptParagraph] = None
    for p in ordered:
        if not p.text:
            continue
        full_line = f"{p.speaker}：{p.text}" if p.speaker else p.text
        score = max(fuzz.partial_ratio(q, p.text), fuzz.partial_ratio(q, full_line))
        if score > best_score:
            best_score = score
            best_para = p
    if best_score >= 78.0 and best_para is not None:
        return True, best_para
    return False, None


def compute_deterministic_result(
    scores: List[DimensionScoreOut],
    meeting_type: MeetingType,
    custom_matrix: Optional[Dict[str, TypeWeightConfig]] = None,
) -> Tuple[DeterministicResultOut, bool]:
    """
    确定性算分与规则门槛引擎（绝不交由 LLM 做算术和判级）：
    - 总分严格落于 6–30 分
    - 存疑项按有效满分等比折算；存疑 >= 3 维转「信息不足」
    - 硬伤降级（非豁免维 = 1 → 待改进）
    - 关键维度门槛（非豁免时 决议/行动项 <= 2 → 最高评良）
    """
    rule = (
        (custom_matrix or {}).get(meeting_type)
        or DEFAULT_TYPE_WEIGHTS.get(meeting_type)
        or DEFAULT_TYPE_WEIGHTS["周会"]
    )
    rule_triggers: List[str] = []

    doubtful = [s for s in scores if s.is_doubtful or s.score is None]
    if len(doubtful) >= 3:
        note = f"存疑维度达 {len(doubtful)} 项（≥3 项），自动降级为「信息不足」，暂不评级"
        return (
            DeterministicResultOut(
                total_score=None,
                grade=None,
                doubtful_count=len(doubtful),
                conversion_note=note,
                rule_triggers=[note],
            ),
            True,
        )

    weighted_sum = 0.0
    valid_max_weight = 0
    for dim in scores:
        w = rule.weights.get(dim.key, 5)
        dim.weight = w
        if not dim.is_doubtful and dim.score is not None:
            clamped = max(1, min(5, int(dim.score)))
            dim.score = clamped
            weighted_sum += (clamped / 5.0) * w
            valid_max_weight += w

    raw_total = round((weighted_sum / valid_max_weight) * 30) if valid_max_weight > 0 else 6
    total = max(6, min(30, raw_total))

    conversion_note: Optional[str] = None
    if doubtful:
        names = "、".join(d.label for d in doubtful)
        conversion_note = (
            f"存在 {len(doubtful)} 项存疑维度（{names}），未计扣分，"
            f"已按有效满分 {valid_max_weight} 分等比折算至 30 分制"
        )

    grade: Grade = "优秀" if total >= 24 else ("良好" if total >= 18 else "待改进")

    # 硬伤降级
    hard_flaws = [
        s
        for s in scores
        if not s.is_doubtful
        and s.score == 1
        and not (s.key == "action" and rule.exempt_action_hard_flaw)
    ]
    if hard_flaws:
        grade = "待改进"
        flaw_str = "、".join(f"{f.label} 1 分" for f in hard_flaws)
        rule_triggers.append(f"硬伤降级生效：{flaw_str}，直接判为「待改进」")

    # 关键维度门槛
    decision_dim = next((s for s in scores if s.key == "decision"), None)
    action_dim = next((s for s in scores if s.key == "action"), None)
    if rule.exempt_key_threshold:
        if (action_dim and action_dim.score is not None and action_dim.score <= 2) or (
            decision_dim and decision_dim.score is not None and decision_dim.score <= 2
        ):
            rule_triggers.append(
                f"类型豁免生效：本场识别为「{meeting_type}」，已按模板豁免行动项/决议关键门槛限制"
            )
    else:
        low_keys = [
            d
            for d in (decision_dim, action_dim)
            if d is not None and not d.is_doubtful and d.score is not None and d.score <= 2
        ]
        if low_keys and grade == "优秀":
            grade = "良好"
            low_str = "、".join(f"{d.label} {d.score} 分" for d in low_keys)
            rule_triggers.append(f"关键维度门槛生效：{low_str}（≤2 分），本场最高评「良好」")

    if not rule_triggers:
        rule_triggers.append(f"已应用「{meeting_type}」权重模板，按标准总分区间判定为「{grade}」")

    return (
        DeterministicResultOut(
            total_score=total,
            grade=grade,
            doubtful_count=len(doubtful),
            conversion_note=conversion_note,
            rule_triggers=rule_triggers,
        ),
        False,
    )
