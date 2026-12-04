from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field, field_validator

DimensionKey = Literal["goal", "discussion", "decision", "action", "efficiency", "role"]
MeetingType = Literal["评审会", "经营分析会", "周会", "例会", "专题会", "全员会"]
Grade = Literal["优秀", "良好", "待改进"]


class TranscriptParagraph(BaseModel):
    index: int
    source: str = "summary"  # "summary" | "verbatim"
    section: str = ""
    speaker: str = ""
    time: str = ""
    block_id: str = ""
    text: str


class SpeakerStat(BaseModel):
    speaker: str
    turn_count: int = 0
    char_count: int = 0
    share_pct: float = 0.0


class MeetingInfo(BaseModel):
    meeting_id: int = 0
    title: str
    topic_label: str = "无"
    planned_minutes: Optional[int] = None
    actual_minutes: int = 30
    attendance_mode: Literal["VC_ACTUAL", "RSVP_ONLY"] = "VC_ACTUAL"
    human_invited_count: int = 4
    human_attended_count: int = 4
    organizer_name: str = ""
    dept_name: str = ""


class TranscriptPayload(BaseModel):
    content_hash: str = ""
    source_mode: str = "summary_only"  # "dual_source" | "summary_only" | "verbatim_only"
    raw_text: str = ""
    verbatim_text: str = ""
    paragraphs: List[TranscriptParagraph] = Field(default_factory=list)
    speaker_stats: List[SpeakerStat] = Field(default_factory=list)
    attendee_names: List[str] = Field(default_factory=list)

    @field_validator("paragraphs", "speaker_stats", "attendee_names", mode="before")
    @classmethod
    def _coerce_lists(cls, v: Any) -> Any:
        return [] if v is None else v


class PriorMeetingSummary(BaseModel):
    meeting_id: int
    date: str
    title: str
    summary_text: str
    key_decisions: List[str] = Field(default_factory=list)

    @field_validator("key_decisions", mode="before")
    @classmethod
    def _coerce_key_decisions(cls, v: Any) -> Any:
        return [] if v is None else v


class PriorContextPayload(BaseModel):
    enabled: bool = False
    note: str = ""
    recent_summaries: List[PriorMeetingSummary] = Field(default_factory=list)

    @field_validator("recent_summaries", mode="before")
    @classmethod
    def _coerce_recent_summaries(cls, v: Any) -> Any:
        return [] if v is None else v


class TypeWeightConfig(BaseModel):
    weights: Dict[DimensionKey, int]
    exempt_action_hard_flaw: bool = False
    exempt_key_threshold: bool = False


class StandardPayload(BaseModel):
    version: str = "v2.1"
    gate_min_chars: int = 150
    type_weight_matrix: Optional[Dict[str, TypeWeightConfig]] = None


class LLMOverride(BaseModel):
    base_url: str = ""
    api_key: str = ""
    model: str = ""
    temperature: Optional[float] = None
    agent_name: str = ""
    persona_prompt: str = ""
    timeout_seconds: Optional[float] = None


class TrainingSampleIn(BaseModel):
    id: str = ""
    sample_type: str = "benchmark"  # "benchmark" | "correction"
    title: str = ""
    meeting_type: str = ""
    transcript_excerpt: str = ""
    expected_scores: Dict[str, int] = Field(default_factory=dict)
    expected_total: Optional[int] = None
    expected_grade: str = ""
    lesson: str = ""


class MemoryItemIn(BaseModel):
    id: str = ""
    kind: str = "fact"  # "rule" | "preference" | "fact" | "episode"
    scope: str = "global"  # "global" | "dept" | "topic"
    dept_name: str = ""
    topic_label: str = ""
    title: str = ""
    content: str = ""
    why: str = ""
    tags: List[str] = Field(default_factory=list)
    pinned: bool = False
    score: float = 0.0
    match_mode: str = "lexical"

    @field_validator("tags", mode="before")
    @classmethod
    def _coerce_tags(cls, v: Any) -> Any:
        return [] if v is None else v


class RelatedMeetingIn(BaseModel):
    meetingId: int = 0
    meetingNo: str = ""
    title: str = ""
    deptName: str = ""
    topicLabel: str = ""
    meetingDate: str = ""
    score: float = 0.0
    summaryText: str = ""
    keyDecisions: List[str] = Field(default_factory=list)
    matchedSnippets: List[str] = Field(default_factory=list)
    sourceEngine: str = ""
    matchReason: str = ""

    @field_validator("keyDecisions", "matchedSnippets", mode="before")
    @classmethod
    def _coerce_rel_lists(cls, v: Any) -> Any:
        return [] if v is None else v


class EvaluateRequest(BaseModel):
    request_id: str = ""
    idempotency_key: str = ""
    meeting: MeetingInfo
    transcript: TranscriptPayload
    prior_context: PriorContextPayload = Field(default_factory=PriorContextPayload)
    standard: StandardPayload = Field(default_factory=StandardPayload)
    llm_override: Optional[LLMOverride] = None
    training_samples: List[TrainingSampleIn] = Field(default_factory=list)
    memories: List[MemoryItemIn] = Field(default_factory=list)
    related_meetings: List[RelatedMeetingIn] = Field(default_factory=list)

    @field_validator("prior_context", mode="before")
    @classmethod
    def _coerce_prior_context(cls, v: Any) -> Any:
        return {} if v is None else v

    @field_validator("standard", mode="before")
    @classmethod
    def _coerce_standard(cls, v: Any) -> Any:
        return {} if v is None else v

    @field_validator("training_samples", "memories", "related_meetings", mode="before")
    @classmethod
    def _coerce_training_samples(cls, v: Any) -> Any:
        return [] if v is None else v


class DimensionScoreOut(BaseModel):
    key: DimensionKey
    label: str
    weight: int
    score: Optional[int] = None  # None => 存疑 N/A
    reason: str
    quote: str = ""
    paragraph_index: Optional[int] = None
    quote_verified: bool = False
    quote_source: str = ""
    quote_speaker: str = ""
    quote_time: str = ""
    quote_block_id: str = ""
    is_doubtful: bool = False


class DeterministicResultOut(BaseModel):
    total_score: Optional[int] = None
    grade: Optional[Grade] = None
    doubtful_count: int = 0
    conversion_note: Optional[str] = None
    rule_triggers: List[str] = Field(default_factory=list)


class SuggestionOut(BaseModel):
    issue: str
    quote_ref: str = ""
    paragraph_index: Optional[int] = None
    action: str
    owner_role: str
    verification: str


class NextSummaryOut(BaseModel):
    summary_text: str
    key_decisions: List[str] = Field(default_factory=list)
    key_open_issues: List[str] = Field(default_factory=list)


class TraceStepOut(BaseModel):
    step: int
    title: str
    status: Literal["passed", "blocked", "warning", "error"] = "passed"
    elapsed_ms: int = 0
    summary: str = ""
    details: List[str] = Field(default_factory=list)


class TelemetryOut(BaseModel):
    model_name: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    latency_ms: int = 0
    quote_verified_rate: float = 1.0
    raw_llm_output: str = ""
    reasoning_content: str = ""
    perspective_label: str = ""
    pod_name: str = ""


class EvaluateResponse(BaseModel):
    request_id: str
    status: Literal["EVALUATED", "INSUFFICIENT", "FAILED"]
    insufficient_reason: Optional[str] = None
    meeting_type: Optional[MeetingType] = None
    meeting_type_reason: str = ""
    weight_template_name: str = ""
    scores: List[DimensionScoreOut] = Field(default_factory=list)
    deterministic_result: DeterministicResultOut = Field(default_factory=DeterministicResultOut)
    topic_alignment_note: str = ""
    continuity_notes: List[str] = Field(default_factory=list)
    suggestions: List[SuggestionOut] = Field(default_factory=list)
    summary_line: str = ""
    summary_for_next_meeting: Optional[NextSummaryOut] = None
    trace_steps: List[TraceStepOut] = Field(default_factory=list)
    recalled_memories: List[MemoryItemIn] = Field(default_factory=list)
    recalled_meetings: List[RelatedMeetingIn] = Field(default_factory=list)
    telemetry: TelemetryOut
