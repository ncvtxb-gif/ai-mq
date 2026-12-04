from __future__ import annotations

import os
import socket
import time
from typing import List
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import httpx

from .llm_client import call_openai_compatible, normalize_scores, _get_http_client
from .models import (
    EvaluateRequest,
    EvaluateResponse,
    MeetingType,
    NextSummaryOut,
    SuggestionOut,
    TelemetryOut,
    TraceStepOut,
    TranscriptParagraph,
)
from .scoring import (
    check_quality_gate,
    compute_deterministic_result,
    parse_paragraphs,
    verify_quote_grounding,
)

app = FastAPI(title="Meeting Elf AI QC Engine", version="1.0.0")

VALID_TYPES = {"评审会", "经营分析会", "周会", "例会", "专题会", "全员会"}


@app.get("/healthz")
async def healthz():
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    return {
        "ok": True,
        "service": "meeting-elf-ai",
        "abGroup": os.getenv("AB_GROUP", "baseline"),
        "llmConfigured": bool(api_key),
        "llmModel": os.getenv("OPENAI_MODEL", "gpt-4o-mini") if api_key else "未配置（启发式降级）",
    }


class VerifyQuotesReq(BaseModel):
    quotes: List[str]
    paragraphs: List[TranscriptParagraph]


@app.post("/internal/v1/qc/verify-quotes")
async def verify_quotes_api(req: VerifyQuotesReq):
    results = []
    for q in req.quotes:
        ok, matched = verify_quote_grounding(q, req.paragraphs)
        results.append({
            "quote": q,
            "verified": ok,
            "paragraph_index": matched.index if matched else None,
            "quote_source": matched.source if matched else "",
            "quote_speaker": matched.speaker if matched else "",
            "quote_time": matched.time if matched else "",
            "quote_block_id": matched.block_id if matched else "",
        })
    return {"results": results}


_PERSPECTIVE_MAP = {
    "execution": "裁判 Agent 1 · 执行严审席（侧重决议拍板与行动项三要素）",
    "efficiency": "裁判 Agent 2 · 效率事实席（侧重主题聚焦、数据事实与效率）",
    "balance": "裁判 Agent 3 · 客观平衡席（侧重角色到位与全局公允性）",
}


@app.post("/internal/v1/qc/evaluate", response_model=EvaluateResponse)
async def evaluate_meeting(req: EvaluateRequest) -> EvaluateResponse:
    started = time.perf_counter()
    pod_name = os.getenv("HOSTNAME", socket.gethostname())
    persp_key = os.getenv("JUDGE_PERSPECTIVE", "").strip().lower()
    perspective_label = (
        req.llm_override.agent_name.strip()
        if (req.llm_override and req.llm_override.agent_name and req.llm_override.agent_name.strip())
        else _PERSPECTIVE_MAP.get(persp_key, "主检 Agent · 全面综合质检席")
    )
    trace_steps: List[TraceStepOut] = []

    paragraphs = parse_paragraphs(
        req.transcript.raw_text,
        req.transcript.paragraphs,
        verbatim_text=req.transcript.verbatim_text,
    )
    sum_cnt = sum(1 for p in paragraphs if p.source == "summary")
    verb_cnt = sum(1 for p in paragraphs if p.source == "verbatim")
    total_chars = max(len(req.transcript.raw_text or ""), len(req.transcript.verbatim_text or ""))
    trace_steps.append(
        TraceStepOut(
            step=1,
            title="纪要解析与双源段落切片",
            status="passed",
            elapsed_ms=int((time.perf_counter() - started) * 1000),
            summary=f"切分完成：共 {len(paragraphs)} 段（智能纪要 {sum_cnt} 段 + 逐字发言 {verb_cnt} 段，约 {total_chars} 字）",
            details=[
                f"执行节点：{pod_name}（{perspective_label}）",
                f"数据源模式：{req.transcript.source_mode or 'summary_only'} · 会议主题：{req.meeting.title}",
            ],
        )
    )

    # 1. 纪要质量前置门控 (Garbage-in Gate)
    gate_reason = check_quality_gate(
        req.transcript.raw_text,
        paragraphs,
        min_chars=req.standard.gate_min_chars,
        verbatim_text=req.transcript.verbatim_text,
    )
    if gate_reason:
        trace_steps.append(
            TraceStepOut(
                step=2,
                title="纪要质量门控拦截（0 Token）",
                status="blocked",
                elapsed_ms=int((time.perf_counter() - started) * 1000),
                summary=gate_reason,
                details=["未调用大模型，0 Token 消耗，已拦截并返回信息不足状态。"],
            )
        )
        return EvaluateResponse(
            request_id=req.request_id,
            status="INSUFFICIENT",
            insufficient_reason=gate_reason,
            summary_line="纪要有效信息不足，门控已拦截并提示补充纪要后重跑（不计入待改进）。",
            trace_steps=trace_steps,
            telemetry=TelemetryOut(
                model_name="Garbage-in Gate",
                latency_ms=int((time.perf_counter() - started) * 1000),
                perspective_label=perspective_label,
                pod_name=pod_name,
            ),
        )
    trace_steps.append(
        TraceStepOut(
            step=2,
            title="纪要质量门控放行",
            status="passed",
            elapsed_ms=int((time.perf_counter() - started) * 1000),
            summary=f"满足最少字数（≥{req.standard.gate_min_chars} 字）与有效信息密度要求，放行进入大模型推理",
            details=[],
        )
    )

    # 2. 调用 OpenAI 兼容大模型（或未配 Key 时降级启发式）
    llm_t0 = time.perf_counter()
    try:
        parsed, model_name, p_tok, c_tok, raw_out, reasoning_text = await call_openai_compatible(req, paragraphs)
    except Exception as exc:
        trace_steps.append(
            TraceStepOut(
                step=3,
                title="大模型推理异常",
                status="error",
                elapsed_ms=int((time.perf_counter() - started) * 1000),
                summary=str(exc),
                details=[],
            )
        )
        return EvaluateResponse(
            request_id=req.request_id,
            status="FAILED",
            insufficient_reason=f"LLM 调用或解析失败: {exc}",
            trace_steps=trace_steps,
            telemetry=TelemetryOut(
                model_name="error",
                latency_ms=int((time.perf_counter() - started) * 1000),
                perspective_label=perspective_label,
                pod_name=pod_name,
            ),
        )
    llm_ms = int((time.perf_counter() - llm_t0) * 1000)

    raw_type = str(parsed.get("meeting_type") or "专题会")
    meeting_type: MeetingType = raw_type if raw_type in VALID_TYPES else "专题会"  # type: ignore
    thinking_items = [str(x).strip() for x in (parsed.get("thinking_process") or []) if str(x).strip()]
    llm_details: List[str] = [
        f"场景识别：{meeting_type} — {str(parsed.get('meeting_type_reason') or '按议题特征归类')}",
        f"主题贴合度：{str(parsed.get('topic_alignment_note') or '已核对会议主题与关联事项')}",
    ]
    if req.training_samples:
        sample_tags = [
            f"[{'错题校准' if s.sample_type == 'correction' else '标杆范例'}] {s.title}"
            for s in req.training_samples[:4]
        ]
        llm_details.append(f"命中企业训练样本（{len(req.training_samples)} 条）：{' · '.join(sample_tags)}")
    if req.memories:
        mem_tags = [
            f"[{m.kind}/{m.scope}] {m.title}（{m.score:.2f}）"
            for m in req.memories[:6]
        ]
        llm_details.append(f"召回 Agent 长期记忆（{len(req.memories)} 条）：{' · '.join(mem_tags)}")
    if req.related_meetings:
        rm_tags = [
            f"{rm.meetingDate}《{rm.title}》({rm.sourceEngine or 'hybrid'})"
            for rm in req.related_meetings[:3]
        ]
        llm_details.append(f"语义召回相关历史会议（{len(req.related_meetings)} 场）：{' · '.join(rm_tags)}")
    for idx_t, thought in enumerate(thinking_items[:6], start=1):
        llm_details.append(f"思考 {idx_t}：{thought}")
    trace_steps.append(
        TraceStepOut(
            step=3,
            title=f"大模型深度推理（{model_name}）",
            status="passed",
            elapsed_ms=int((time.perf_counter() - started) * 1000),
            summary=f"推理耗时 {llm_ms / 1000:.1f}s · 输入 {p_tok} / 输出 {c_tok} Tokens · 判定为「{meeting_type}」",
            details=llm_details,
        )
    )

    # 3. 程序化原文锚点校验 (rapidfuzz Grounding Check)
    scores = normalize_scores(parsed.get("scores") or [])
    checked = 0
    verified = 0
    verify_details: List[str] = []
    for dim in scores:
        if dim.is_doubtful or dim.score is None:
            verify_details.append(f"⚪ {dim.label}：模型主动标为存疑（不计扣分）")
            continue
        checked += 1
        ok, matched = verify_quote_grounding(dim.quote, paragraphs)
        if ok and matched is not None:
            dim.quote_verified = True
            dim.paragraph_index = matched.index
            dim.quote_source = matched.source
            dim.quote_speaker = matched.speaker
            dim.quote_time = matched.time
            dim.quote_block_id = matched.block_id
            verified += 1
            verify_details.append(
                f"✅ {dim.label}（{dim.score}/5）→ 命中原文第 #{matched.index} 段：「{dim.quote[:36]}」"
            )
        else:
            # 拦截模型编造引用 -> 自动降级为存疑不扣分
            dim.quote_verified = False
            dim.is_doubtful = True
            dim.score = None
            dim.paragraph_index = None
            dim.reason = f"{dim.reason}（原文引用未通过校验，自动降级为存疑项未扣分）"
            verify_details.append(f"⚠️ {dim.label}：引用未命中原文，程序自动降级为存疑不扣分")

    verified_rate = round(verified / checked, 4) if checked > 0 else 1.0
    trace_steps.append(
        TraceStepOut(
            step=4,
            title="程序化原文锚点核验（防模型幻觉）",
            status="passed" if verified_rate >= 0.8 else "warning",
            elapsed_ms=int((time.perf_counter() - started) * 1000),
            summary=f"原文逐字校验命中 {verified}/{checked} 维（命中率 {verified_rate * 100:.0f}%）",
            details=verify_details,
        )
    )

    # 4. 确定性算分与规则门槛引擎（绝不由 LLM 算术与判级）
    det_result, downgraded_insufficient = compute_deterministic_result(
        scores, meeting_type, req.standard.type_weight_matrix
    )
    score_details: List[str] = [f"应用模板：{meeting_type}权重模板（总分 30 分制，由确定性代码精确计算）"]
    if det_result.conversion_note:
        score_details.append(f"折算说明：{det_result.conversion_note}")
    for rt in det_result.rule_triggers:
        score_details.append(f"规则触发：{rt}")
    trace_steps.append(
        TraceStepOut(
            step=5,
            title="确定性权重算分与规则判级",
            status="warning" if downgraded_insufficient else "passed",
            elapsed_ms=int((time.perf_counter() - started) * 1000),
            summary=(
                "存疑维度 ≥3 项，自动降级为信息不足（不评级）"
                if downgraded_insufficient
                else f"最终计算得分：{det_result.total_score} / 30 分 → 评级「{det_result.grade}」"
            ),
            details=score_details,
        )
    )

    suggestions: List[SuggestionOut] = []
    for s in (parsed.get("suggestions") or [])[:3]:
        if not isinstance(s, dict):
            continue
        qref = str(s.get("quote_ref") or "")
        _, matched_s = verify_quote_grounding(qref, paragraphs)
        suggestions.append(
            SuggestionOut(
                issue=str(s.get("issue") or ""),
                quote_ref=qref,
                paragraph_index=matched_s.index if matched_s else None,
                action=str(s.get("action") or ""),
                owner_role=str(s.get("owner_role") or "会议主持人"),
                verification=str(s.get("verification") or "下次同事项会议核验改进结果"),
            )
        )

    next_sum_raw = parsed.get("summary_for_next_meeting") or {}
    next_summary = NextSummaryOut(
        summary_text=str(next_sum_raw.get("summary_text") or parsed.get("summary_line") or ""),
        key_decisions=[str(x) for x in (next_sum_raw.get("key_decisions") or [])[:5]],
        key_open_issues=[str(x) for x in (next_sum_raw.get("key_open_issues") or [])[:5]],
    )

    latency_ms = int((time.perf_counter() - started) * 1000)

    if downgraded_insufficient:
        return EvaluateResponse(
            request_id=req.request_id,
            status="INSUFFICIENT",
            insufficient_reason=det_result.conversion_note,
            meeting_type=meeting_type,
            meeting_type_reason=str(parsed.get("meeting_type_reason") or ""),
            weight_template_name=f"{meeting_type}权重模板",
            scores=scores,
            deterministic_result=det_result,
            topic_alignment_note=str(parsed.get("topic_alignment_note") or ""),
            continuity_notes=[str(x) for x in (parsed.get("continuity_notes") or [])],
            suggestions=suggestions,
            summary_line="存疑维度过多（≥3 项），暂不评级。",
            summary_for_next_meeting=next_summary,
            trace_steps=trace_steps,
            telemetry=TelemetryOut(
                model_name=model_name,
                prompt_tokens=p_tok,
                completion_tokens=c_tok,
                latency_ms=latency_ms,
                quote_verified_rate=verified_rate,
                raw_llm_output=raw_out,
                reasoning_content=reasoning_text,
                perspective_label=perspective_label,
                pod_name=pod_name,
            ),
        )

    return EvaluateResponse(
        request_id=req.request_id,
        status="EVALUATED",
        meeting_type=meeting_type,
        meeting_type_reason=str(parsed.get("meeting_type_reason") or ""),
        weight_template_name=f"{meeting_type}权重模板",
        scores=scores,
        deterministic_result=det_result,
        topic_alignment_note=str(parsed.get("topic_alignment_note") or ""),
        continuity_notes=[str(x) for x in (parsed.get("continuity_notes") or [])],
        suggestions=suggestions,
        summary_line=str(parsed.get("summary_line") or ""),
        summary_for_next_meeting=next_summary,
        trace_steps=trace_steps,
        recalled_memories=req.memories,
        recalled_meetings=req.related_meetings,
        telemetry=TelemetryOut(
            model_name=model_name,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
            latency_ms=latency_ms,
            quote_verified_rate=verified_rate,
            raw_llm_output=raw_out,
            reasoning_content=reasoning_text,
            perspective_label=perspective_label,
            pod_name=pod_name,
        ),
    )


class MemoryChatJSONReq(BaseModel):
    model: str = ""
    system_prompt: str
    user_prompt: str


class MemoryEmbedReq(BaseModel):
    model: str = "text-embedding-v3"
    inputs: List[str]


@app.post("/v1/memory/chat-json")
async def memory_chat_json_proxy(req: MemoryChatJSONReq):
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").strip().rstrip("/")
    if base_url.endswith("/chat/completions"):
        base_url = base_url[: -len("/chat/completions")]
    model = req.model.strip() or os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="集群未配置 OPENAI_API_KEY")
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": req.system_prompt},
            {"role": "user", "content": req.user_prompt},
        ],
    }
    if "kimi-k3" not in model.lower():
        payload["temperature"] = 0.1
    client = _get_http_client(45.0)
    resp = await client.post(
        f"{base_url}/chat/completions",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json=payload,
    )
    if resp.status_code >= 300:
        raise HTTPException(status_code=resp.status_code, detail=resp.text[:240])
    data = resp.json()
    content = (((data.get("choices") or [{}])[0].get("message") or {}).get("content")) or ""
    return {"content": content, "model": model}


@app.post("/v1/memory/embed")
async def memory_embed_proxy(req: MemoryEmbedReq):
    api_key = os.getenv("OPENAI_API_KEY", "").strip()
    base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").strip().rstrip("/")
    if base_url.endswith("/chat/completions"):
        base_url = base_url[: -len("/chat/completions")]
    if not api_key:
        raise HTTPException(status_code=503, detail="集群未配置 OPENAI_API_KEY")
    model = req.model.strip() or "text-embedding-v3"
    client = _get_http_client(30.0)
    resp = await client.post(
        f"{base_url}/embeddings",
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        json={"model": model, "input": req.inputs},
    )
    if resp.status_code >= 300:
        raise HTTPException(status_code=resp.status_code, detail=resp.text[:240])
    data = resp.json()
    items = sorted(data.get("data") or [], key=lambda x: int(x.get("index", 0)))
    return {"embeddings": [it.get("embedding") or [] for it in items], "model": model}
