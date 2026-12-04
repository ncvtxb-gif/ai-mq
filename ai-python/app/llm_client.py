from __future__ import annotations

import asyncio
import json
import os
import random
import re
from typing import Any, Dict, List, Optional, Tuple
import httpx

_HTTP_CLIENT: Optional[httpx.AsyncClient] = None
_LLM_SEM: Optional[asyncio.Semaphore] = None


def _get_http_client(timeout_s: float) -> httpx.AsyncClient:
    global _HTTP_CLIENT
    if _HTTP_CLIENT is None or _HTTP_CLIENT.is_closed:
        _HTTP_CLIENT = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=10.0),
            limits=httpx.Limits(
                max_connections=100,
                max_keepalive_connections=50,
                keepalive_expiry=60.0,
            ),
        )
    return _HTTP_CLIENT


def _get_llm_semaphore() -> asyncio.Semaphore:
    global _LLM_SEM
    if _LLM_SEM is None:
        max_c = int(os.getenv("LLM_MAX_CONCURRENCY", "20") or 20)
        _LLM_SEM = asyncio.Semaphore(max(1, max_c))
    return _LLM_SEM

from .models import (
    DimensionKey,
    DimensionScoreOut,
    EvaluateRequest,
    MeetingType,
    NextSummaryOut,
    SuggestionOut,
    TranscriptParagraph,
)
from .scoring import DIMENSION_LABELS

SYSTEM_PROMPT = """你是「会议精灵」企业级 AI 会议质检专家，服务于一家集家居家具研发生产、国内电商、跨境电商（Amazon/Wayfair/Shopify 等）与海外工厂于一体的制造+品牌出海企业。

你的核心任务：
1. 判断本场会议类型（六选一：评审会 / 经营分析会 / 周会 / 例会 / 专题会 / 全员会）。注意：若发言人统计显示单人主导宣讲/培训/演示（如单人发言占比 ≥85%），请结合议题性质合理区分「全员会（宣贯/培训）」与「专题会」。
2. 核心评估「本场会议讨论是否紧扣会议主题与关联事项、质量是否到位」，并给出六维评分（各 1-5 整数，或依据不足时标 is_doubtful=true 且 score=null）：
   - goal（目标与议程）：是否围绕会议主题与关联事项展开，议题聚焦、不跑题。
   - discussion（讨论质量）：是否有具体数据/产销/物料/排期/操作步骤/风险等事实支撑，观点有建设性碰撞。
   - decision（决议结论）：核心议题是否达成明确拍板、定论或标准流程结论，而非不了了之。
   - action（行动项责任）：后续事项是否具备三要素（具体事项 + 明确责任人/岗位 + 截止时间）。
   - efficiency（效率纪律）：节奏紧凑，无大段无效寒暄、重复卡顿或发散拖堂。
   - role（参会角色）：结合「参会名单」「发言人占比统计」与真实发言记录判断关键角色是否到位发言；**若已提供逐字稿与发言人统计，请据此客观评分，不要盲目标存疑**；仅在无逐字稿且纪要完全未体现发言角色时标 is_doubtful=true、score=null。

硬性纪律（必须严格遵守）：
1. 【双源事实优先原则】：当同时提供「一、飞书 AI 智能纪要摘要（[S#]）」与「二、会议真实发言文字记录（[V#]）」时：
   - 评估 discussion / decision / action / efficiency / role 时，**必须以 [V#] 真实发言记录中的客观事实为准**，不被 AI 摘要的“事后美颜”误导；
   - **quote 优先从 [V#] 真实发言中逐字摘录**（不超过 60 字），其次才从 [S#] 摘要摘录；严禁改写、拼接或编造原文，严禁在 quote 中带上 [S1]/[V1] 编号前缀；找不到原文依据就标记 is_doubtful=true, score=null。
2. 【历史前序会议只作只读背景参考】：如果提供了同「关联事项」的前序会议摘要，仅用于帮助你理解业务前因后果与专有名词，**绝不能因为本次会议未提及上次某条待办就扣本场分**；仅在发现相同未决争议反复空转时，在 continuity_notes 中温和提示。
3. 【不作个人绩效考核】：建议中的 owner_role 只写岗位/角色（如“会议主持人”“供应链负责人”“运营负责人”），禁止点名批评个人；禁止输出“加强沟通”“提升意识”等空泛套话。
4. 【只输出合法 JSON】：不要输出任何 Markdown 代码块以外的解释文字。

输出 JSON 结构如下：
{
  "thinking_process": [
    "第一步：梳理会议主题、参会人发言分布与核心讨论脉络...",
    "第二步：核对本场是否产出明确拍板决议及带责任人/截止时间的行动项...",
    "第三步：对照原文证据逐维评估强项与扣分点..."
  ],
  "meeting_type": "评审会|经营分析会|周会|例会|专题会|全员会",
  "meeting_type_reason": "一句话说明归类依据",
  "topic_alignment_note": "一句话评价本场讨论对会议主题与关联事项的贴合度",
  "continuity_notes": ["结合前序背景的温和提示（若无可为空数组）"],
  "scores": [
    {"key": "goal", "score": 4, "is_doubtful": false, "reason": "一句话理由", "quote": "逐字摘录原文片段（不含编号前缀）"},
    {"key": "discussion", "score": 4, "is_doubtful": false, "reason": "...", "quote": "..."},
    {"key": "decision", "score": 3, "is_doubtful": false, "reason": "...", "quote": "..."},
    {"key": "action", "score": 4, "is_doubtful": false, "reason": "...", "quote": "..."},
    {"key": "efficiency", "score": 4, "is_doubtful": false, "reason": "...", "quote": "..."},
    {"key": "role", "score": 4, "is_doubtful": false, "reason": "...", "quote": "..."}
  ],
  "suggestions": [
    {
      "issue": "具体问题（引原文）",
      "quote_ref": "逐字摘录原文",
      "action": "具体可执行动作",
      "owner_role": "建议责任角色",
      "verification": "下次会议如何验收"
    }
  ],
  "summary_line": "不超过 50 字的一句话质检总结",
  "summary_for_next_meeting": {
    "summary_text": "不超过 120 字的本场精炼结论摘要，供同关联事项下次会议作为背景参考",
    "key_decisions": ["决议1"],
    "key_open_issues": ["未决争议1（若有）"]
  }
}"""

_HIGH_SIGNAL_RE = re.compile(
    r"(决定|拍板|确认|同意|通过|结论|定下来|方案|负责|跟进|截止|本周|下周|明天|之前|排期|数据|成本|预算|美元|风险|问题|异议|为什么|怎么|建议|目标|议程|总结)"
)


def _select_verbatim_window(
    verbatim_paras: List[TranscriptParagraph], max_chars: int = 10000
) -> Tuple[List[TranscriptParagraph], int]:
    """超长会议 Token 熔断保护：<=10,000 字全量送入；超出则保留开场10% + 结尾15% + 高信号决策/行动项/数据片段。"""
    total = sum(len(p.text) for p in verbatim_paras)
    if total <= max_chars or len(verbatim_paras) <= 12:
        return verbatim_paras, 0

    n = len(verbatim_paras)
    keep = set()
    head_n = max(3, int(n * 0.12))
    tail_n = max(4, int(n * 0.18))
    for i in range(min(head_n, n)):
        keep.add(i)
    for i in range(max(0, n - tail_n), n):
        keep.add(i)
    for i, p in enumerate(verbatim_paras):
        if _HIGH_SIGNAL_RE.search(p.text):
            keep.add(i)
            if i - 1 >= 0:
                keep.add(i - 1)
            if i + 1 < n:
                keep.add(i + 1)

    selected: List[TranscriptParagraph] = []
    acc = 0
    for i in sorted(keep):
        p = verbatim_paras[i]
        if acc + len(p.text) > max_chars and selected:
            continue
        selected.append(p)
        acc += len(p.text)
    omitted = n - len(selected)
    return selected, omitted


def build_user_prompt(req: EvaluateRequest, paragraphs: List[TranscriptParagraph]) -> str:
    lines = [
        f"【会议标题】{req.meeting.title}",
        f"【关联事项】{req.meeting.topic_label}",
        f"【归属部门】{req.meeting.dept_name or '未知'}",
        f"【时长】计划 {req.meeting.planned_minutes or '未知'} 分钟 / 实际 {req.meeting.actual_minutes} 分钟",
        f"【参会】应到 {req.meeting.human_invited_count} 人 / 实到或接受 {req.meeting.human_attended_count} 人（{req.meeting.attendance_mode}）",
        f"【数据源模式】{req.transcript.source_mode or 'summary_only'}",
    ]
    if req.transcript.attendee_names:
        lines.append(f"【参会人名单】{'、'.join(req.transcript.attendee_names)}")
    if req.transcript.speaker_stats:
        stat_parts = [
            f"{st.speaker}（{st.turn_count}段 / {st.char_count}字 / 占{st.share_pct:.1f}%）"
            for st in req.transcript.speaker_stats[:10]
        ]
        lines.append(f"【逐字稿发言人客观统计】{'；'.join(stat_parts)}")

    if req.prior_context.enabled and req.prior_context.recent_summaries:
        lines.append("\n【同关联事项前序会议只读背景（仅辅助理解上下文，不作为硬扣分依据）】")
        for s in req.prior_context.recent_summaries[:3]:
            decs = "；".join(s.key_decisions) if s.key_decisions else "无"
            lines.append(f"- {s.date}《{s.title}》：{s.summary_text}（历史决议：{decs}）")

    if req.memories:
        kind_labels = {
            "rule": "口径规则",
            "preference": "治理偏好",
            "fact": "业务事实/黑话",
            "episode": "历史共识/未决事项",
        }
        scope_labels = {"global": "全企业", "dept": "本部门", "topic": "同议题"}
        lines.append("\n【Agent 长期记忆库命中（口径规则请严格遵循；业务事实与黑话用于准确理解上下文）】")
        for idx_m, mem in enumerate(req.memories[:8], start=1):
            k_lbl = kind_labels.get(mem.kind, mem.kind)
            sc_lbl = scope_labels.get(mem.scope, mem.scope)
            pin_tag = " [置顶]" if mem.pinned else ""
            lines.append(f"{idx_m}. [{k_lbl} · {sc_lbl}{pin_tag}] 《{mem.title}》：{mem.content}")
            if mem.why:
                lines.append(f"   依据：{mem.why[:120]}")

    if req.related_meetings:
        lines.append("\n【语义召回的相关历史会议（只读跨会参考，帮助理解业务脉络与历史决议，绝不因本次未提及旧待办而硬扣分）】")
        budget = 1500
        used = 0
        for idx_r, rm in enumerate(req.related_meetings[:4], start=1):
            decs = "；".join(rm.keyDecisions[:3]) if rm.keyDecisions else "无"
            entry = f"{idx_r}. {rm.meetingDate}《{rm.title}》（{rm.deptName or '未知部门'} · {rm.matchReason or rm.sourceEngine}）：{rm.summaryText[:160]}（决议：{decs[:140]}）"
            if rm.matchedSnippets:
                snip = " / ".join(s[:140] for s in rm.matchedSnippets[:2])
                entry += f"\n   相关历史原话片段：{snip}"
            if used > 0 and used + len(entry) > budget:
                break
            lines.append(entry)
            used += len(entry)

    if req.training_samples:
        lines.append("\n【企业历史标杆与错题本训练经验（Few-Shot 校准参考，请充分吸取本公司真实口径与改判经验）】")
        for idx_s, ts in enumerate(req.training_samples[:4], start=1):
            kind = "人工改判错题" if ts.sample_type == "correction" else "企业标杆范例"
            score_hint = ""
            if ts.expected_total is not None:
                score_hint = f"参考总分 {ts.expected_total}/30"
                if ts.expected_grade:
                    score_hint += f"（{ts.expected_grade}）"
            dim_parts = [f"{DIMENSION_LABELS.get(k, k)}={v}" for k, v in (ts.expected_scores or {}).items()]
            dim_str = f"；维度参考：{', '.join(dim_parts)}" if dim_parts else ""
            lines.append(
                f"{idx_s}. [{kind}] 《{ts.title}》（{ts.meeting_type or '通用'}）{score_hint}{dim_str}"
            )
            if ts.transcript_excerpt:
                lines.append(f"   片段特征：{ts.transcript_excerpt[:220]}")
            if ts.lesson:
                lines.append(f"   核心校准口径：{ts.lesson}")

    sum_paras = [p for p in paragraphs if p.source != "verbatim"]
    verb_paras = [p for p in paragraphs if p.source == "verbatim"]

    if sum_paras:
        lines.append("\n【一、飞书 AI 智能纪要结构化摘要（已去除免责声明与尾部链接）】")
        last_sec = ""
        for p in sum_paras:
            if p.section and p.section != last_sec:
                lines.append(f"## {p.section}")
                last_sec = p.section
            prefix = f"[S{p.index}] {p.speaker}：" if p.speaker else f"[S{p.index}] "
            lines.append(f"{prefix}{p.text}")

    if verb_paras:
        chosen_verb, omitted = _select_verbatim_window(verb_paras, max_chars=10000)
        header = "\n【二、会议真实发言文字记录（带发言人与时间戳，请优先据此核实事实并逐字摘录 quote）】"
        if omitted > 0:
            header += f"（超长会已智能保留开场/结尾与高信号片段，省略 {omitted} 段常规过程发言）"
        lines.append(header)
        prev_idx = None
        for p in chosen_verb:
            if prev_idx is not None and p.index > prev_idx + 1:
                lines.append(f"...（中间省略 {p.index - prev_idx - 1} 段过程发言）...")
            ts = f" {p.time}" if p.time else ""
            sp = f"{p.speaker}：" if p.speaker else ""
            lines.append(f"[V{p.index}{ts}] {sp}{p.text}")
            prev_idx = p.index

    return "\n".join(lines)


async def call_openai_compatible(
    req: EvaluateRequest, paragraphs: List[TranscriptParagraph]
) -> Tuple[Dict[str, Any], str, int, int, str, str]:
    ov = req.llm_override
    api_key = (ov.api_key.strip() if ov and ov.api_key and ov.api_key.strip() else os.getenv("OPENAI_API_KEY", "").strip())
    raw_base = (ov.base_url.strip() if ov and ov.base_url and ov.base_url.strip() else os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").strip())
    base_url = raw_base.rstrip("/")
    if base_url.endswith("/chat/completions"):
        base_url = base_url[: -len("/chat/completions")]
    model = (ov.model.strip() if ov and ov.model and ov.model.strip() else os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip())

    if not api_key:
        data = heuristic_evaluate(req, paragraphs)
        raw = json.dumps(data, ensure_ascii=False)
        return data, "heuristic-fallback (未配置 OPENAI_API_KEY)", 0, 0, raw, ""

    user_prompt = build_user_prompt(req, paragraphs)
    sys_prompt = SYSTEM_PROMPT
    if ov and ov.persona_prompt and ov.persona_prompt.strip():
        agent_title = ov.agent_name.strip() or "质检 Agent"
        sys_prompt += f"\n\n【{agent_title} 专属审查指令】：{ov.persona_prompt.strip()}"
    else:
        perspective = os.getenv("JUDGE_PERSPECTIVE", "").strip().lower()
        if perspective == "execution":
            sys_prompt += "\n\n【裁判 Agent 1 · 执行严审席视角】：作为独立交叉校验裁判，请重点严审「决议结论」是否真正拍板定论、「行动项责任」是否具备清晰事项+责任人/岗位+截止时间三要素，对流于形式或含糊其辞的表态严格打分。"
        elif perspective == "efficiency":
            sys_prompt += "\n\n【裁判 Agent 2 · 效率事实席视角】：作为独立交叉校验裁判，请重点核查「目标与议程」是否紧扣主题、「讨论质量」是否有充分数据与业务事实支撑、「效率纪律」是否紧凑无无效发散拖堂。"
        elif perspective == "balance":
            sys_prompt += "\n\n【裁判 Agent 3 · 客观平衡席视角】：作为独立交叉校验裁判，请从全局客观公允视角出发，重点核查「参会角色」关键干系人是否到位发言、各维度打分是否与原文客观事实相符，避免过度严苛或过度宽松。"

    payload: Dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if "kimi-k3" not in model.lower():
        if ov and ov.temperature is not None:
            payload["temperature"] = max(0.0, min(1.5, float(ov.temperature)))
        else:
            temp_env = os.getenv("LLM_TEMPERATURE", "").strip().lower()
            if temp_env not in ("none", "auto"):
                try:
                    payload["temperature"] = float(temp_env) if temp_env else 0.1
                except ValueError:
                    payload["temperature"] = 0.1
    # Agent 网关（如 Hermes）不一定支持 response_format，可通过环境变量关闭
    if os.getenv("LLM_JSON_RESPONSE_FORMAT", "true").strip().lower() != "false":
        payload["response_format"] = {"type": "json_object"}

    timeout_s = float(ov.timeout_seconds) if (ov and ov.timeout_seconds and ov.timeout_seconds > 0) else float(os.getenv("LLM_TIMEOUT_SECONDS", "90") or 90)
    client = _get_http_client(timeout_s)
    sem = _get_llm_semaphore()
    last_exc: Optional[Exception] = None
    body: Dict[str, Any] = {}

    async with sem:
        for attempt in range(3):
            try:
                resp = await client.post(
                    f"{base_url}/chat/completions",
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                    },
                    json=payload,
                    timeout=httpx.Timeout(timeout_s, connect=10.0),
                )
                if resp.status_code in (429, 502, 503, 504) and attempt < 2:
                    await asyncio.sleep(1.2 * (attempt + 1) + random.uniform(0.1, 0.6))
                    continue
                resp.raise_for_status()
                body = resp.json()
                last_exc = None
                break
            except (httpx.TimeoutException, httpx.TransportError, httpx.HTTPStatusError) as exc:
                last_exc = exc
                if attempt < 2:
                    await asyncio.sleep(1.2 * (attempt + 1) + random.uniform(0.1, 0.6))
                    continue
                raise

    if last_exc is not None:
        raise last_exc

    msg_obj = body["choices"][0]["message"]
    content = msg_obj.get("content") or ""
    reasoning = msg_obj.get("reasoning_content") or ""
    usage = body.get("usage") or {}
    parsed = extract_json_object(content)
    return (
        parsed,
        model,
        int(usage.get("prompt_tokens") or 0),
        int(usage.get("completion_tokens") or 0),
        content,
        str(reasoning),
    )


def extract_json_object(content: str) -> Dict[str, Any]:
    """从模型/Agent 输出中提取 JSON 对象：兼容 ```json 包裹、前后夹带说明文字或工具进度文本。"""
    text = (content or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.S)
    try:
        obj = json.loads(cleaned)
        if isinstance(obj, dict):
            return obj
    except json.JSONDecodeError:
        pass
    # 逐个 '{' 起点尝试解码，取最后一个包含 scores 的合法对象（Agent 最终答案通常在末尾）
    decoder = json.JSONDecoder()
    found: Dict[str, Any] | None = None
    for m in re.finditer(r"\{", text):
        try:
            obj, _ = decoder.raw_decode(text, m.start())
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and "scores" in obj:
            found = obj
    if found is None:
        raise ValueError("模型输出中未找到包含 scores 的 JSON 对象")
    return found


def heuristic_evaluate(req: EvaluateRequest, paragraphs: List[TranscriptParagraph]) -> Dict[str, Any]:
    """当未配置 OPENAI_API_KEY 时的本地确定性启发式降级引擎，确保全栈链路随时可测。"""
    full_text = "\n".join(p.text for p in paragraphs)
    title = req.meeting.title
    mtype: MeetingType = "专题会"
    if re.search(r"全员|宣贯|大会|通报", title):
        mtype = "全员会"
    elif re.search(r"评审|架构|方案|打样", title):
        mtype = "评审会"
    elif re.search(r"经营|财务|营收|复盘|黑五|大促", title):
        mtype = "经营分析会"
    elif re.search(r"周会|周例会", title):
        mtype = "周会"
    elif re.search(r"例会|晨会|站会", title):
        mtype = "例会"

    def pick(pattern: str, fallback_idx: int = 0) -> str:
        for p in paragraphs:
            if re.search(pattern, p.text):
                return p.text[:48]
        return paragraphs[min(fallback_idx, len(paragraphs) - 1)].text[:48] if paragraphs else ""

    has_goal = bool(re.search(r"目标|议程|今天|本次|主题|对齐|处理", full_text))
    has_dec = bool(re.search(r"决议|确定|拍板|同意|通过|结论|方案|定论", full_text))
    has_owner = bool(re.search(r"负责|跟进|牵头|安排|由", full_text))
    has_due = bool(re.search(r"周[一二三四五六日]|明天|本周|月底|\d+月\d+日|前完成|截止", full_text))
    has_overtime = bool(re.search(r"超时|拖堂|跑题|下次再聊", full_text))

    action_score = 5 if (has_owner and has_due) else (3 if has_owner else (2 if mtype == "全员会" else 1))
    scores = [
        {
            "key": "goal",
            "score": 4 if has_goal else 2,
            "is_doubtful": False,
            "reason": "开场围绕会议主题与关联事项展开" if has_goal else "纪要中缺少清晰议程目标描述",
            "quote": pick(r"目标|议程|今天|本次|对齐|处理", 0),
        },
        {
            "key": "discussion",
            "score": 4 if len(paragraphs) >= 3 else 3,
            "is_doubtful": False,
            "reason": "围绕核心业务问题展开了多段落具体讨论" if len(paragraphs) >= 3 else "讨论内容相对简略",
            "quote": pick(r"数据|方案|库存|物料|产线|问题|建议|风险", min(1, len(paragraphs) - 1)),
        },
        {
            "key": "decision",
            "score": 4 if has_dec else 2,
            "is_doubtful": False,
            "reason": "对核心议题形成了明确结论" if has_dec else "讨论较多但未见清晰拍板结论",
            "quote": pick(r"决议|确定|拍板|同意|通过|结论", len(paragraphs) - 1),
        },
        {
            "key": "action",
            "score": action_score,
            "is_doubtful": False,
            "reason": (
                "行动项责任人与时间节点完整"
                if action_score >= 4
                else ("指明了责任方但缺少精确截止时间" if action_score == 3 else "未明确后续行动项责任人与截止时间")
            ),
            "quote": pick(r"负责|跟进|牵头|周|前|完成", len(paragraphs) - 1),
        },
        {
            "key": "efficiency",
            "score": 2 if has_overtime else 4,
            "is_doubtful": False,
            "reason": "纪要显示存在拖堂或议题发散迹象" if has_overtime else "会议节奏较为紧凑，未见明显跑题",
            "quote": pick(r"超时|拖堂|跑题|结束|散会", len(paragraphs) - 1),
        },
        {
            "key": "role",
            "score": None,
            "is_doubtful": True,
            "reason": "仅凭纪要文本无法判定全部参会角色是否冗余，标记为存疑项未扣分",
            "quote": "",
        },
    ]

    suggestions = []
    if not has_dec:
        suggestions.append(
            {
                "issue": "会议纪要未沉淀明确的最终决议结论",
                "quote_ref": pick(r"讨论|问题|后续", len(paragraphs) - 1),
                "action": "散会前 5 分钟由主持人复述并敲定本场的核心决议清单",
                "owner_role": "会议主持人",
                "verification": "下次同事项会议纪要明确列出「核心决议」小节",
            }
        )
    if action_score <= 3 and mtype != "全员会":
        suggestions.append(
            {
                "issue": "行动项缺少完整的责任人与精确截止时间",
                "quote_ref": pick(r"负责|跟进|后续", len(paragraphs) - 1),
                "action": "按「具体事项 + 唯一责任角色 + 精确日期」格式补充待办表",
                "owner_role": "会议记录人 / 主持人",
                "verification": "下次会议纪要全部待办具备三要素",
            }
        )

    continuity = []
    if req.prior_context.enabled and req.prior_context.recent_summaries:
        prev = req.prior_context.recent_summaries[0]
        continuity.append(f"已参考同关联事项前序会议（{prev.date}《{prev.title}》）背景摘要，未作为硬扣分依据。")

    return {
        "meeting_type": mtype,
        "meeting_type_reason": f"结合标题「{title}」与讨论内容归类为「{mtype}」",
        "topic_alignment_note": f"本场会议围绕「{title}」（关联事项：{req.meeting.topic_label}）展开。",
        "continuity_notes": continuity,
        "scores": scores,
        "suggestions": suggestions,
        "summary_line": f"围绕「{req.meeting.topic_label}」完成评估（当前为离线启发式模式，配置 OPENAI_API_KEY 即切真实大模型）。",
        "summary_for_next_meeting": {
            "summary_text": (paragraphs[0].text[:110] if paragraphs else title),
            "key_decisions": [pick(r"决议|确定|拍板|同意", 0)] if has_dec else [],
            "key_open_issues": [],
        },
    }


def normalize_scores(raw_scores: List[Dict[str, Any]]) -> List[DimensionScoreOut]:
    by_key = {item.get("key"): item for item in raw_scores if isinstance(item, dict)}
    ordered: List[DimensionScoreOut] = []
    for key in ("goal", "discussion", "decision", "action", "efficiency", "role"):
        k: DimensionKey = key  # type: ignore
        item = by_key.get(k) or {}
        is_doubtful = bool(item.get("is_doubtful")) or item.get("score") is None
        ordered.append(
            DimensionScoreOut(
                key=k,
                label=DIMENSION_LABELS[k],
                weight=5,
                score=None if is_doubtful else int(item.get("score")),
                reason=str(item.get("reason") or "未提供理由"),
                quote=str(item.get("quote") or ""),
                paragraph_index=None,
                quote_verified=False,
                is_doubtful=is_doubtful,
            )
        )
    return ordered
