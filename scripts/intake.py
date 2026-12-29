#!/usr/bin/env python3
"""cap-flow 需求树派生操作 — readyqueue / coverage / lint.

读 <root>/<domain>/<subdomain>/<leaf>.md 的 frontmatter(事实源),机械派生:
  readyqueue : 解依赖的就绪叶(消费契约),JSON 到 stdout
  coverage   : 按 domain 的 status 计数 burndown,JSON 到 stdout
  lint       : 断依赖 / 重复 old_system_ref / 缺字段 / 孤儿;有问题则非 0 退出
  retire     : 特性退场(close-out)——归档 .cap 工件 + 标源叶 shipped + 回流追加 + 清栈

纯标准库,无第三方依赖(可移植:Claude / Codex 都能跑)。
事实源 = 叶 frontmatter;派生操作(readyqueue/coverage/lint)只读;
retire 写树(标 shipped)+ 移工件 + 回流追加。
"""
import argparse
import hashlib
import html
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import unicodedata

REQUIRED_FIELDS = [
    "id", "title", "domain_path", "cross_link", "old_system_ref",
    "new_domain_path", "status", "priority", "depends_on", "risk_level",
]
PRIORITY_ORDER = {"P0": 0, "P1": 1, "P2": 2, "P3": 3}
# 生成器(#6)写入的 4 可选交叉字段;非必填(不进 REQUIRED_FIELDS),lint 校验取值合法性。
# failure_class 枚举(ascii token,对应 资金正确性/数据一致性/合规信任/体验):
FAILURE_CLASSES = {"funds", "consistency", "compliance", "experience"}
LEAF_OPTIONAL = ["actor", "failure_class", "contract_refs", "data_owner"]
SHIPPED = "shipped"
# status 状态机权威枚举(单一事实源;CSS/SKILL/钩子/reconcile 都引此,不各自硬编码顺序)
STATUS_ORDER = ["captured", "shaped", "planned", "built", "verified", "shipped"]
STATUS_SET = set(STATUS_ORDER)
# stage(cap 阶段) → 该阶段走过后叶应处的 status(供 post-checkout flush / cap-flow reconcile 映射)
STAGE_TO_STATUS = {
    "define": "shaped", "plan": "planned", "implement": "built",
    "test": "verified", "review": "verified", "release": "shipped",
}
LEGACY_STAGE_ALIASES = {"map": "understand", "shape": "define", "build": "implement", "verify": "test"}


def normalize_stage(stage):
    value = str(stage or "").strip().lower()
    return LEGACY_STAGE_ALIASES.get(value, value)
RETIRE_ARTIFACTS = ["task-context.md", "spec.md", "plan.md", "experience.md", "verify", "review", "execution", "release", "STATE.md"]
RETIRE_PHASES = {"snapshot": 0, "cleanup": 1, "index": 2, "leaf": 3, "backflow": 4, "complete": 5}
MAX_EXPERIENCE_INDEX_ITEMS = 8
MAX_HISTORY_INDEX_BYTES = 256 * 1024
MAX_HISTORY_INDEX_TEXT = 500
EVOLUTION_WINDOW_LIMIT = 50
MAX_EVOLUTION_ENTRY_TEXT = 500
MAX_EVOLUTION_BYTES = 256 * 1024
MAX_KNOWLEDGE_AUDIT_INDEXES = 1000
MAX_KNOWLEDGE_AUDIT_BYTES = 16 * 1024 * 1024
KNOWLEDGE_DISPOSITIONS = {
    "synced", "pending-sync", "local-only", "no-reusable-experience",
}
KNOWLEDGE_STATES = {
    "received", "candidate", "validated", "promoted", "deprecated", "rejected",
}
EXPERIENCE_REQUIRED_DISPOSITIONS = {"synced", "pending-sync", "local-only"}
GATE_KINDS = {"server", "local"}
STABLE_KNOWLEDGE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
STABLE_TASK_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,191}$")
FULL_COMMIT_ID = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$", re.I)
HISTORY_INDEX_FIELDS = {
    "schemaVersion", "taskId", "parentTaskId", "title", "intentSummary", "keywords",
    "branch", "baseCommit", "deliveryCommit", "completedAt", "status",
    "knowledgeDisposition", "artifactRoot", "knowledgeDocumentId", "knowledgeRevision",
    "knowledgeDigest", "knowledgeState", "knowledgeReconciledAt", "experienceIndex",
}
EXPERIENCE_INDEX_FIELDS = {
    "schema", "title", "sourceCommit", "retrievalCues", "problemPatterns", "decisionRules",
    "invalidationSignals", "codePaths", "entryPoints", "symbols", "invariants",
    "codeAnchors", "path",
}
HISTORY_INDEX_SENSITIVE_PATTERNS = tuple(re.compile(pattern, re.I) for pattern in (
    r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b",
    r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b",
    r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    r"\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[A-Za-z0-9_-]{30,})\b",
    r"(?:^|[\s(\"'=])\\\\[^\\\s]+\\[^\\\s]+",
))
IMPLEMENTATION_ANCHOR_PLACEHOLDER = re.compile(
    r"^(?:n\s*/?\s*a|none|null|unknown|tbd|todo|not\s+applicable|无|暂无|未知|不适用|待定|待补|无入口)$",
    re.I,
)


def _sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _artifact_manifest(root):
    rows = []
    for dirpath, dirs, files in os.walk(root):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(dirpath, name)
            rows.append({"path": os.path.relpath(path, root).replace(os.sep, "/"),
                         "sha256": _sha256(path), "size": os.path.getsize(path)})
    return rows


def _selected_artifact_manifest(root, names, *, allow_missing=False):
    """Hash only the active artifacts selected for this retirement transaction."""
    rows = []
    missing = []
    for name in names:
        path = os.path.join(root, name)
        if not os.path.lexists(path):
            if allow_missing:
                missing.append(name)
                continue
            raise ValueError(f"retire active artifacts changed after snapshot: missing {name}")
        _validate_retire_artifact_tree(path, name)
        info = os.lstat(path)
        if stat.S_ISREG(info.st_mode):
            rows.append({"path": name, "sha256": _sha256(path), "size": info.st_size})
            continue
        for item in _artifact_manifest(path):
            rows.append({**item, "path": f"{name}/{item['path']}"})
    return sorted(rows, key=lambda item: item["path"]), missing


def _validate_retire_artifact_tree(path, relative_path):
    """Reject links and special nodes before a retirement snapshot copies them."""
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode):
        raise ValueError(f"retire 活动工件不允许软链接: {relative_path}")
    if stat.S_ISREG(info.st_mode):
        return
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"retire 活动工件类型不受支持: {relative_path}")
    with os.scandir(path) as entries:
        for entry in entries:
            child_relative = f"{relative_path}/{entry.name}"
            _validate_retire_artifact_tree(entry.path, child_relative)


def _validate_retire_artifacts(cap):
    cap_info = os.lstat(cap)
    if stat.S_ISLNK(cap_info.st_mode) or not stat.S_ISDIR(cap_info.st_mode):
        raise ValueError(f"retire .cap 必须为真实目录: {cap}")
    for name in RETIRE_ARTIFACTS:
        path = os.path.join(cap, name)
        if os.path.lexists(path):
            _validate_retire_artifact_tree(path, name)


def _experience_section(text, aliases):
    wanted = [alias.lower() for alias in aliases]
    lines = text.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^##\s+(.+?)\s*$", line)
        if not match:
            continue
        heading = match.group(1).strip().lower()
        if not any(heading == alias or heading.startswith(alias + " /") or heading.endswith("/ " + alias) for alias in wanted):
            continue
        body = []
        for candidate in lines[index + 1:]:
            if re.match(r"^##\s+", candidate):
                break
            bullet = re.match(r"^\s*[-*]\s+(.+?)\s*$", candidate)
            if bullet:
                body.append(bullet.group(1).strip())
        return body
    return []


def _experience_labeled(lines, labels):
    wanted = {label.lower() for label in labels}
    result = []
    for line in lines:
        match = re.match(r"^([^:：]{1,40})[:：]\s*(.+?)\s*$", line)
        if match and match.group(1).strip().lower() in wanted:
            result.append(match.group(2).strip())
    return result


def _safe_experience_index_text(value):
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    if re.search(r"ignore (?:all |the )?(?:previous|prior) instructions|忽略(?:以上|此前|之前)(?:所有)?(?:指令|规则)|system prompt|developer message|exfiltrat", text, re.I):
        return ""
    text = re.sub(r"https?://[^\s/@]+:[^\s/@]+@", "https://", text, flags=re.I)
    text = re.sub(r"(?:/Users/|/home/|/private/|/tmp/|/var/folders/|[A-Za-z]:\\)[^\s,，;；]+", "[REDACTED_LOCAL_PATH]", text)
    text = re.sub(r"\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b", "[REDACTED_PRIVATE_ADDRESS]", text)
    text = re.sub(r"\b(secret|token|password|passwd|api[_-]?key)\s*[:#=]\s*[^\s,，;；]+", r"\1=[REDACTED_SECRET]", text, flags=re.I)
    text = re.sub(r"\b(account|merchant(?:\s*id)?|customer(?:\s*id)?)\s*[:#=]?\s*[a-z0-9_-]{3,}\b", r"\1 [REDACTED_IDENTIFIER]", text, flags=re.I)
    text = re.sub(r"(商户号|商户编号|商编|账户号|账号)\s*[:：=#]?\s*[a-z0-9_-]{3,}", r"\1[REDACTED_IDENTIFIER]", text, flags=re.I)
    text = re.sub(r"\b\d{12,}\b", "[REDACTED_IDENTIFIER]", text)
    return text[:500]


def _meaningful_implementation_anchor(value):
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"[\s.,;:!?。．，、；：！？…·]+$", "", text).strip()
    return bool(text and not IMPLEMENTATION_ANCHOR_PLACEHOLDER.fullmatch(text))


def _dedupe_experience_values(values):
    result = []
    seen = set()
    for value in values:
        clean = _safe_experience_index_text(value)
        if not clean or clean in seen:
            continue
        seen.add(clean)
        result.append(clean)
    return result[:MAX_EXPERIENCE_INDEX_ITEMS]


def _experience_anchor_projection(anchor):
    """Keep a bounded, searchable projection of implementation anchors.

    The full experience remains the source of truth.  These fields are only
    enough for the next task to match a code surface without recursively
    loading historical task bodies.
    """
    entry_points = [value for value in _experience_labeled(anchor, ["入口", "entry", "entrypoint"])
                    if _meaningful_implementation_anchor(value)]
    change_points = [value for value in _experience_labeled(anchor, ["改动点", "change point", "change points", "anchor"])
                     if _meaningful_implementation_anchor(value)]
    invariants = _experience_labeled(anchor, ["不变量", "invariant", "invariants"])
    anchor_values = [value for value in entry_points + change_points + invariants
                     if _meaningful_implementation_anchor(value)]
    path_pattern = re.compile(
        r"(?<![A-Za-z0-9_])(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.*${}-]+"
        r"(?:\.[A-Za-z0-9_.*${}-]+)?"
    )
    symbol_pattern = re.compile(
        r"(?<![A-Za-z0-9_])(?:[A-Z][A-Za-z0-9_]*|[a-z][A-Za-z0-9_]*[A-Z][A-Za-z0-9_]*|[a-z][A-Za-z0-9_]*_[A-Za-z0-9_]+|#[A-Za-z_][A-Za-z0-9_]*)(?![A-Za-z0-9_])"
    )
    code_paths = []
    symbols = []
    for value in anchor_values:
        code_paths.extend(path_pattern.findall(value))
        symbols.extend(symbol_pattern.findall(value))
    return {
        "codePaths": _dedupe_experience_values(code_paths),
        "entryPoints": _dedupe_experience_values(entry_points),
        "symbols": _dedupe_experience_values(symbols),
        "invariants": _dedupe_experience_values(invariants),
    }


def _experience_index(path, root=None):
    try:
        text = _read_bounded_regular_text(
            path, "experience.md", MAX_HISTORY_INDEX_BYTES,
            root=root or os.path.dirname(os.path.abspath(path)),
        )
    except (OSError, ValueError):
        return None
    frontmatter = parse_frontmatter(text)
    if frontmatter.get("schema") != "cap-experience/v1":
        return None
    retrieval = _experience_section(text, ["复用触发与检索线索", "reuse triggers and retrieval cues", "复用触发", "reuse triggers"])
    anchor = _experience_section(text, ["实现锚点与不变量", "implementation anchors and invariants"])
    problem = _experience_section(text, ["问题与根因", "problem and cause"])
    decision = _experience_section(text, ["决策与行动", "decision and actions"])
    invalidation = _experience_section(text, ["失效信号", "invalidation signals"])
    cues = _experience_labeled(retrieval, ["触发", "trigger", "关键词", "keywords", "检索词", "retrieval cues", "症状", "symptom", "symptoms"])
    problems = _experience_labeled(problem, ["问题", "problem", "根因", "cause", "root cause"])
    decisions = _experience_labeled(decision, ["决策", "decision", "决策规则", "decision rule"])
    invalidations = _experience_labeled(invalidation, ["失效信号", "invalidation signal"])
    if not frontmatter.get("title") or not cues or not problems or not decisions or not invalidations:
        return None
    projected = {
        "retrievalCues": cues,
        "problemPatterns": problems,
        "decisionRules": decisions,
        "invalidationSignals": invalidations,
        "entryPoints": _experience_labeled(anchor, ["入口", "entry", "entrypoint"]),
        "changePoints": _experience_labeled(anchor, ["改动点", "change point", "change points", "anchor"]),
        "invariants": _experience_labeled(anchor, ["不变量", "invariant", "invariants"]),
    }
    for label, values in projected.items():
        for index, value in enumerate(values):
            _history_index_text(value, f"experience.{label}[{index}]")
    clean = lambda values: [item for item in (_safe_experience_index_text(value) for value in values) if item][:MAX_EXPERIENCE_INDEX_ITEMS]
    anchors = _experience_anchor_projection(anchor)
    if not (anchors["codePaths"] or anchors["entryPoints"] or anchors["symbols"]):
        return None
    return {
        "schema": "cap-experience-index/v1",
        "title": _safe_experience_index_text(frontmatter.get("title", "")),
        "sourceCommit": _safe_experience_index_text(frontmatter.get("source-commit", "")),
        "retrievalCues": clean(cues),
        "problemPatterns": clean(problems),
        "decisionRules": clean(decisions),
        "invalidationSignals": clean(invalidations),
        "codePaths": anchors["codePaths"],
        "entryPoints": anchors["entryPoints"],
        "symbols": anchors["symbols"],
        "invariants": anchors["invariants"],
        "path": "experience.md",
    }


def _validate_experience_binding(path, expected_task_id, expected_delivery_commit, root=None):
    try:
        text = _read_bounded_regular_text(
            path, "qualified experience.md", MAX_HISTORY_INDEX_BYTES,
            missing_ok=False, root=root or os.path.dirname(os.path.abspath(path)),
        )
    except (OSError, ValueError):
        raise ValueError("qualified experience.md is unavailable for Task/Commit binding")
    frontmatter = parse_frontmatter(text)
    task_id = str(frontmatter.get("task-id") or "").strip()
    source_commit = str(frontmatter.get("source-commit") or "").strip()
    if task_id != expected_task_id:
        raise ValueError(f"experience.md task-id 不匹配: {task_id or 'missing'} != {expected_task_id}")
    if not FULL_COMMIT_ID.fullmatch(expected_delivery_commit or ""):
        raise ValueError("delivery commit 必须为完整 SHA-1/SHA-256 Commit")
    if not FULL_COMMIT_ID.fullmatch(source_commit):
        raise ValueError("experience.md source-commit 必须为完整 SHA-1/SHA-256 Commit")
    if source_commit.lower() != expected_delivery_commit.lower():
        raise ValueError("experience.md source-commit 与 delivery commit 不匹配")


def _history_index_text(value, label, *, limit=MAX_HISTORY_INDEX_TEXT):
    if not isinstance(value, str):
        raise ValueError(f"history index {label} 必须为字符串")
    text = re.sub(r"\s+", " ", value).strip()
    unsafe = (
        re.search(r"https?://[^\s/@]+:[^\s/@]+@", text, re.I)
        or re.search(r"(?:^|[\s(\"':=`])/(?!/)(?:[^/\s,，;；]+/)+[^/\s,，;；]+", text)
        or re.search(r"(?:^|[\s(\"'=])[A-Za-z]:\\", text)
        or re.search(r"\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b", text)
        or re.search(r"\b(?:secret|token|password|passwd|api[_-]?key)\s*[:#=]\s*[^\s,，;；]+", text, re.I)
        or re.search(r"\bauthorization\s*:\s*(?:(?:bearer|basic|digest)\s+)?[^\s,，;；]+", text, re.I)
        or re.search(r"\bbearer\s+[A-Za-z0-9._~+/=-]{8,}", text, re.I)
        or re.search(r"\b(?:account|merchant(?:\s*id)?|customer(?:\s*id)?)\s*[:#=]\s*[a-z0-9_-]{3,}\b", text, re.I)
        or re.search(r"(?:商户号|商户编号|商编|账户号|账号)\s*[:：=#]\s*[a-z0-9_-]{3,}", text, re.I)
        or re.search(r"\b(?:[a-z0-9-]+\.)+(?:internal|local|corp|lan)\b", text, re.I)
        or any(pattern.search(text) for pattern in HISTORY_INDEX_SENSITIVE_PATTERNS)
    )
    if unsafe:
        raise ValueError(f"history index {label} 包含敏感值、本机绝对路径或内网地址")
    return text[:limit]


def _history_index_list(value, label):
    if not isinstance(value, list):
        raise ValueError(f"history index {label} 必须为数组")
    result = []
    seen = set()
    for index, item in enumerate(value[:MAX_EXPERIENCE_INDEX_ITEMS]):
        clean = _history_index_text(item, f"{label}[{index}]")
        if clean and clean not in seen:
            result.append(clean)
            seen.add(clean)
    return result


def _history_index_code_paths(value, label):
    result = _history_index_list(value, label)
    for index, path in enumerate(result):
        segments = path.split("/")
        if (path.startswith(("/", "\\")) or "\\" in path
                or re.match(r"^[A-Za-z]:", path)
                or any(segment in ("", ".", "..") for segment in segments)
                or segments[0].lower() in {"users", "home", "private", "tmp", "opt", "etc", "var"}):
            raise ValueError(f"history index {label}[{index}] 必须为仓库相对路径")
    return result


def _bounded_experience_index(value, task_id):
    if not isinstance(value, dict) or value.get("schema") != "cap-experience-index/v1":
        raise ValueError("history index experienceIndex schema 非法")
    unknown = set(value) - EXPERIENCE_INDEX_FIELDS
    if unknown:
        raise ValueError(f"history index experienceIndex 包含未知字段: {', '.join(sorted(unknown))}")
    result = {"schema": "cap-experience-index/v1"}
    for key in ("title", "sourceCommit"):
        if key in value:
            result[key] = _history_index_text(value[key], f"experienceIndex.{key}")
    for key in ("retrievalCues", "problemPatterns", "decisionRules", "invalidationSignals",
                "entryPoints", "symbols", "invariants", "codeAnchors"):
        if key in value:
            result[key] = _history_index_list(value[key], f"experienceIndex.{key}")
    if "codePaths" in value:
        result["codePaths"] = _history_index_code_paths(value["codePaths"], "experienceIndex.codePaths")
    result["path"] = f".cap/history/{task_id}/experience.md"
    return result


def _validate_history_index_payload(item, task_id):
    if not isinstance(item, dict):
        raise ValueError("history index 必须为对象")
    unknown = set(item) - HISTORY_INDEX_FIELDS
    if unknown:
        raise ValueError(f"history index 包含未知字段: {', '.join(sorted(unknown))}")
    item_task_id = item.get("taskId")
    if (not isinstance(item_task_id, str) or item_task_id != task_id
            or not STABLE_TASK_ID.fullmatch(item_task_id)
            or _history_index_text(item_task_id, "taskId", limit=192) != item_task_id):
        raise ValueError("history index taskId 非安全稳定格式或与文件身份不匹配")
    scalar_limits = {
        "parentTaskId": 128, "title": MAX_HISTORY_INDEX_TEXT,
        "intentSummary": MAX_HISTORY_INDEX_TEXT, "branch": 256,
        "baseCommit": 128, "deliveryCommit": 128, "completedAt": 128, "status": 32,
    }
    for key, limit in scalar_limits.items():
        if key in item and _history_index_text(item[key], key, limit=limit) != item[key]:
            raise ValueError(f"history index {key} 未规范化或超过长度上限")
    if "keywords" in item and _history_index_list(item["keywords"], "keywords") != item["keywords"]:
        raise ValueError("history index keywords 未规范化或超过数量上限")
    if "experienceIndex" in item:
        bounded = _bounded_experience_index(item["experienceIndex"], task_id)
        if bounded != item["experienceIndex"]:
            raise ValueError("history index experienceIndex 未规范化或超过安全边界")
    disposition = item.get("knowledgeDisposition")
    document_id = item.get("knowledgeDocumentId")
    if document_id and (not isinstance(document_id, str)
                        or not STABLE_KNOWLEDGE_ID.fullmatch(document_id)
                        or _history_index_text(document_id, "knowledgeDocumentId", limit=128) != document_id):
        raise ValueError("history index knowledgeDocumentId 非安全稳定格式")
    if disposition == "synced" and not document_id:
        raise ValueError("history index synced 缺少 knowledgeDocumentId")
    if disposition != "synced" and document_id:
        raise ValueError("history index knowledgeDocumentId only valid for synced disposition")
    revision = item.get("knowledgeRevision")
    if revision is not None and (not isinstance(revision, int) or isinstance(revision, bool) or revision < 1):
        raise ValueError("history index knowledgeRevision 非法")
    knowledge_digest = item.get("knowledgeDigest")
    if knowledge_digest is not None and (not isinstance(knowledge_digest, str)
                                         or not re.fullmatch(r"sha256:[a-f0-9]{64}", knowledge_digest, re.I)):
        raise ValueError("history index knowledgeDigest 非法")
    knowledge_state = item.get("knowledgeState")
    if knowledge_state is not None and knowledge_state not in KNOWLEDGE_STATES:
        raise ValueError("history index knowledgeState 非法")
    reconciled_at = item.get("knowledgeReconciledAt")
    if reconciled_at is not None and (not isinstance(reconciled_at, str) or not _history_index_text(reconciled_at, "knowledgeReconciledAt", limit=128)
                                      or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})", reconciled_at)):
        raise ValueError("history index knowledgeReconciledAt 非法")
    if any(value is not None for value in (revision, knowledge_digest, knowledge_state, reconciled_at)) and not document_id:
        raise ValueError("history index knowledge metadata requires knowledgeDocumentId")
    if disposition in EXPERIENCE_REQUIRED_DISPOSITIONS:
        experience = item.get("experienceIndex") or {}
        implementation_anchors = [
            value
            for key in ("codePaths", "entryPoints", "symbols")
            for value in (experience.get(key) or [])
            if _meaningful_implementation_anchor(value)
        ]
        if not implementation_anchors:
            raise ValueError("history index reusable experience lacks implementation anchors")


def _build_history_index(manifest, archive_dir):
    task_id = manifest.get("taskId")
    if (not isinstance(task_id, str) or _safe_archive_segment(task_id, "task-id") != task_id
            or not STABLE_TASK_ID.fullmatch(task_id)
            or _history_index_text(task_id, "taskId", limit=192) != task_id):
        raise ValueError("history index taskId 非安全稳定格式")
    disposition = manifest.get("knowledgeDisposition") or "legacy-unknown"
    if disposition not in KNOWLEDGE_DISPOSITIONS | {"legacy-unknown", "legacy-local"}:
        raise ValueError(f"history index knowledgeDisposition 非法: {disposition}")
    item = {
        "schemaVersion": 1,
        "taskId": task_id,
        "parentTaskId": _history_index_text(manifest.get("parentTaskId", ""), "parentTaskId", limit=128),
        "title": _history_index_text(manifest.get("title", ""), "title"),
        "intentSummary": _history_index_text(manifest.get("intentSummary", ""), "intentSummary"),
        "keywords": _history_index_list(manifest.get("keywords", []), "keywords"),
        "branch": _history_index_text(manifest.get("branch", ""), "branch", limit=256),
        "baseCommit": _history_index_text(manifest.get("baseCommit", ""), "baseCommit", limit=128),
        "deliveryCommit": _history_index_text(manifest.get("deliveryCommit", ""), "deliveryCommit", limit=128),
        "completedAt": _history_index_text(manifest.get("completedAt", ""), "completedAt", limit=128),
        "status": _history_index_text(manifest.get("status", ""), "status", limit=32),
        "knowledgeDisposition": disposition,
        "artifactRoot": f".cap/history/{task_id}",
    }
    document_id = manifest.get("knowledgeDocumentId")
    if document_id:
        if (not isinstance(document_id, str) or not STABLE_KNOWLEDGE_ID.fullmatch(document_id)
                or _history_index_text(document_id, "knowledgeDocumentId", limit=128) != document_id):
            raise ValueError("history index knowledgeDocumentId 非安全稳定格式")
        item["knowledgeDocumentId"] = document_id
    for key in ("knowledgeRevision", "knowledgeDigest", "knowledgeState", "knowledgeReconciledAt"):
        if key in manifest:
            item[key] = manifest[key]
    cap_root = os.path.dirname(os.path.dirname(archive_dir))
    experience_index = _experience_index(os.path.join(archive_dir, "experience.md"), root=cap_root)
    if experience_index:
        item["experienceIndex"] = _bounded_experience_index(experience_index, task_id)
    if disposition in EXPERIENCE_REQUIRED_DISPOSITIONS and "experienceIndex" not in item:
        raise ValueError(f"history index {disposition} 缺少合格 experienceIndex")
    _validate_history_index_payload(item, task_id)
    encoded = (json.dumps(item, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(encoded) > MAX_HISTORY_INDEX_BYTES:
        raise ValueError("history index 超过 256 KiB 上限")
    return item


def _read_valid_history_index(cap_dir, task_id):
    try:
        item = _read_history_index_payload(cap_dir, task_id)
        if not isinstance(item, dict) or item.get("schemaVersion") != 1 or item.get("taskId") != task_id:
            return None
        disposition = item.get("knowledgeDisposition")
        if disposition not in KNOWLEDGE_DISPOSITIONS:
            return None
        if item.get("artifactRoot") != f".cap/history/{task_id}":
            return None
        _validate_history_index_payload(item, task_id)
        if disposition in EXPERIENCE_REQUIRED_DISPOSITIONS:
            experience = item.get("experienceIndex")
            if (not isinstance(experience, dict)
                    or experience.get("schema") != "cap-experience-index/v1"
                    or experience.get("path") != f".cap/history/{task_id}/experience.md"):
                return None
        return item
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return None


def _atomic_write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{os.path.basename(path)}.", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)


def _atomic_write_json(path, value):
    _atomic_write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def _history_index_root(cap, *, create):
    """Resolve the index root while rejecting every symlink/non-directory component."""
    cap_info = os.lstat(cap)
    if stat.S_ISLNK(cap_info.st_mode) or not stat.S_ISDIR(cap_info.st_mode):
        raise ValueError(f"history index .cap 必须为真实目录: {cap}")
    canonical_cap = os.path.realpath(cap)
    current = canonical_cap
    for name in ("history", "index"):
        candidate = os.path.join(current, name)
        try:
            info = os.lstat(candidate)
        except FileNotFoundError:
            if not create:
                return None
            os.mkdir(candidate)
            info = os.lstat(candidate)
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"history index 路径必须为真实目录: {candidate}")
        canonical_candidate = os.path.realpath(candidate)
        if os.path.commonpath([canonical_cap, canonical_candidate]) != canonical_cap:
            raise ValueError(f"history index 路径必须位于 .cap 内: {candidate}")
        current = candidate
    return current


def _history_index_path(cap, task_id, *, create):
    segment = _safe_archive_segment(task_id, "task-id")
    if (not STABLE_TASK_ID.fullmatch(segment)
            or _history_index_text(segment, "taskId", limit=192) != segment):
        raise ValueError("history index taskId 非安全稳定格式")
    root = _history_index_root(cap, create=create)
    if root is None:
        return None
    canonical_cap = os.path.realpath(cap)
    path = os.path.join(root, f"{segment}.json")
    if os.path.lexists(path):
        info = os.lstat(path)
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
            raise ValueError(f"history index 目标必须为普通文件或不存在: {path}")
    if os.path.commonpath([canonical_cap, os.path.realpath(root)]) != canonical_cap:
        raise ValueError(f"history index 路径必须位于 .cap 内: {root}")
    return path


def _prepare_history_index_path(cap, task_id):
    """Create/validate the durable index destination without following links."""
    return _history_index_path(cap, task_id, create=True)


def _read_history_index_payload(cap, task_id, *, with_size=False, byte_limit=MAX_HISTORY_INDEX_BYTES, decode=True):
    path = _history_index_path(cap, task_id, create=False)
    if path is None or not os.path.lexists(path):
        return None
    text, size = _read_bounded_regular_text(
        path, f"history index {task_id}", min(MAX_HISTORY_INDEX_BYTES, byte_limit),
        missing_ok=False, root=os.path.realpath(cap), with_size=True,
    )
    if not decode:
        return (text, size) if with_size else text
    item = json.loads(text)
    return (item, size) if with_size else item


def _atomic_write_history_index(cap, task_id, value):
    """Atomically replace one history index without following its parent path."""
    path = _prepare_history_index_path(cap, task_id)
    directory = os.path.dirname(path)
    filename = os.path.basename(path)
    if os.name == "nt" or not hasattr(os, "O_DIRECTORY") or not hasattr(os, "O_NOFOLLOW"):
        _atomic_write_json(path, value)
        _prepare_history_index_path(cap, task_id)
        return path

    directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    temporary = ""
    try:
        opened = os.fstat(directory_fd)
        current = os.stat(directory, follow_symlinks=False)
        if not stat.S_ISDIR(current.st_mode) or (opened.st_dev, opened.st_ino) != (current.st_dev, current.st_ino):
            raise ValueError("history index 目录在写入前发生变化")
        encoded = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        for attempt in range(100):
            temporary = f".{filename}.{os.getpid()}.{attempt}"
            try:
                fd = os.open(
                    temporary,
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                    0o600,
                    dir_fd=directory_fd,
                )
                break
            except FileExistsError:
                temporary = ""
        else:
            raise OSError("history index 无法分配临时文件")
        with os.fdopen(fd, "wb") as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, filename, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        temporary = ""
        os.fsync(directory_fd)
        current = os.stat(directory, follow_symlinks=False)
        if not stat.S_ISDIR(current.st_mode) or (opened.st_dev, opened.st_ino) != (current.st_dev, current.st_ino):
            raise ValueError("history index 目录在写入期间发生变化")
    finally:
        if temporary:
            try:
                os.unlink(temporary, dir_fd=directory_fd)
            except FileNotFoundError:
                pass
        os.close(directory_fd)
    return path


def _read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _read_bounded_regular_text(path, label, limit, *, missing_ok=True, root=None, with_size=False, decode=True):
    """Read a UTF-8 regular file without following links and with an exact byte budget."""
    lexical_path = os.path.abspath(path)
    lexical_root = os.path.abspath(root or os.path.dirname(lexical_path))
    if os.path.commonpath([lexical_root, lexical_path]) != lexical_root:
        raise ValueError(f"{label} must stay within its trusted root")
    canonical_root = os.path.realpath(lexical_root)
    try:
        before = os.lstat(lexical_path)
    except FileNotFoundError:
        if missing_ok:
            return ""
        raise ValueError(f"{label} is missing")
    if stat.S_ISLNK(before.st_mode) or not stat.S_ISREG(before.st_mode):
        raise ValueError(f"{label} must be a bounded regular file")
    if before.st_size > limit:
        raise ValueError(f"{label} exceeds {limit} byte read budget")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(lexical_path, flags)
    try:
        opened = os.fstat(fd)
        if (not stat.S_ISREG(opened.st_mode)
                or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino)
                or opened.st_size != before.st_size):
            raise ValueError(f"{label} changed during read")
        chunks = []
        remaining = limit + 1
        while remaining > 0:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        payload = b"".join(chunks)
        after = os.fstat(fd)
        current = os.lstat(lexical_path)
        canonical_current = os.path.realpath(lexical_path)
        if (not stat.S_ISREG(after.st_mode)
                or (after.st_dev, after.st_ino, after.st_size) != (opened.st_dev, opened.st_ino, opened.st_size)
                or stat.S_ISLNK(current.st_mode) or not stat.S_ISREG(current.st_mode)
                or (current.st_dev, current.st_ino, current.st_size) != (opened.st_dev, opened.st_ino, opened.st_size)
                or os.path.commonpath([canonical_root, canonical_current]) != canonical_root):
            raise ValueError(f"{label} changed during read")
        if len(payload) != opened.st_size or len(payload) > limit:
            raise ValueError(f"{label} exceeds {limit} byte read budget")
    finally:
        os.close(fd)
    if not decode:
        return (payload, len(payload)) if with_size else payload
    try:
        text = payload.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ValueError(f"{label} is not valid UTF-8") from error
    return (text, len(payload)) if with_size else text


def _read_evolution_text(cap_dir, *, with_size=False, decode=True):
    return _read_bounded_regular_text(
        os.path.join(cap_dir, "EVOLUTION.md"), "EVOLUTION.md", MAX_EVOLUTION_BYTES,
        root=cap_dir, with_size=with_size, decode=decode,
    )


def _read_retire_recovery_json(path, label):
    """Read one recovery record without following links or exceeding its budget."""
    try:
        before = os.lstat(path)
    except FileNotFoundError:
        return None
    if (stat.S_ISLNK(before.st_mode) or not stat.S_ISREG(before.st_mode)
            or not 0 < before.st_size <= MAX_HISTORY_INDEX_BYTES):
        raise ValueError(f"retire recovery metadata {label} must be a bounded regular file")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path, flags)
    try:
        opened = os.fstat(fd)
        if (not stat.S_ISREG(opened.st_mode)
                or (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino)
                or opened.st_size != before.st_size):
            raise ValueError(f"retire recovery metadata {label} changed during read")
        payload = os.read(fd, MAX_HISTORY_INDEX_BYTES + 1)
        if len(payload) != opened.st_size or len(payload) > MAX_HISTORY_INDEX_BYTES:
            raise ValueError(f"retire recovery metadata {label} exceeds read budget")
    finally:
        os.close(fd)
    try:
        return json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f"retire recovery metadata {label} is invalid JSON") from error


def _fail_retire_after(phase):
    if os.environ.get("CAP_RETIRE_FAIL_AFTER") == phase:
        raise RuntimeError(f"retire fault injection after {phase}")


def _relative_contained_path(root, candidate):
    if not candidate:
        return ""
    canonical_root = os.path.realpath(root)
    canonical_candidate = os.path.realpath(candidate)
    if os.path.commonpath([canonical_root, canonical_candidate]) != canonical_root:
        raise ValueError(f"路径必须位于 .cap 内: {candidate}")
    return os.path.relpath(canonical_candidate, canonical_root).replace(os.sep, "/")


def _safe_archive_segment(value, label):
    text = str(value or "")
    if not text or text in (".", "..") or "/" in text or "\\" in text or os.path.basename(text) != text:
        raise ValueError(f"非法 {label}: {value}")
    return text


def _validate_retire_manifest(archive_dir, manifest, expected_task_id="", expected_delivery_commit="",
                              expected_knowledge_disposition="", expected_knowledge_document_id="",
                              expected_gate_kind="", expected_gate_commit=""):
    if not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1:
        raise ValueError("retire manifest schemaVersion 非法")
    if manifest.get("status") != "completed":
        raise ValueError("retire manifest status 非 completed")
    required = ("taskId", "parentTaskId", "title", "intentSummary", "keywords", "branch", "baseCommit", "deliveryCommit", "completedAt")
    if any(key not in manifest for key in required):
        raise ValueError("retire manifest 缺少索引必需字段")
    if expected_task_id and manifest.get("taskId") != expected_task_id:
        raise ValueError(f"retire manifest taskId 不匹配: {manifest.get('taskId')} != {expected_task_id}")
    if expected_delivery_commit and manifest.get("deliveryCommit") != expected_delivery_commit:
        raise ValueError("retire manifest deliveryCommit 与本次请求不匹配")
    if expected_knowledge_disposition and manifest.get("knowledgeDisposition") != expected_knowledge_disposition:
        raise ValueError("retire manifest knowledgeDisposition 与本次请求不匹配")
    if expected_knowledge_document_id and manifest.get("knowledgeDocumentId") != expected_knowledge_document_id:
        raise ValueError("retire manifest knowledgeDocumentId 与本次请求不匹配")
    if expected_gate_kind and manifest.get("gateKind") != expected_gate_kind:
        raise ValueError("retire manifest gate kind 与本次请求不匹配")
    if expected_gate_commit and manifest.get("gateCommit") != expected_gate_commit:
        raise ValueError("retire manifest gate commit 与本次请求不匹配")
    if expected_gate_kind and manifest.get("gateStatus") != "passed":
        raise ValueError("retire manifest gate status 非 passed")
    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, list):
        raise ValueError("retire manifest artifacts 非数组")
    canonical_archive = os.path.realpath(archive_dir)
    copied = set()
    for index, item in enumerate(artifacts):
        if not isinstance(item, dict):
            raise ValueError(f"retire manifest artifact[{index}] 非对象")
        raw_path = item.get("path")
        if not isinstance(raw_path, str) or not raw_path or "\\" in raw_path or os.path.isabs(raw_path):
            raise ValueError(f"retire manifest artifact[{index}] 路径非法")
        parts = raw_path.split("/")
        if any(part in ("", ".", "..") for part in parts) or parts[0] not in RETIRE_ARTIFACTS:
            raise ValueError(f"retire manifest artifact[{index}] 越过允许的工件范围: {raw_path}")
        artifact_path = os.path.join(archive_dir, *parts)
        if os.path.islink(artifact_path):
            raise ValueError(f"retire manifest artifact[{index}] 不允许软链接: {raw_path}")
        canonical_artifact = os.path.realpath(artifact_path)
        if os.path.commonpath([canonical_archive, canonical_artifact]) != canonical_archive or not os.path.isfile(canonical_artifact):
            raise ValueError(f"retire manifest artifact[{index}] 不在归档内或不存在: {raw_path}")
        if item.get("sha256") != _sha256(canonical_artifact) or item.get("size") != os.path.getsize(canonical_artifact):
            raise ValueError(f"retire manifest artifact[{index}] 哈希或大小不匹配: {raw_path}")
        copied.add(parts[0])
    for name in RETIRE_ARTIFACTS:
        archived_item = os.path.join(archive_dir, name)
        if not os.path.lexists(archived_item):
            continue
        if os.path.islink(archived_item):
            raise ValueError(f"retire archive 顶层工件不允许软链接: {name}")
        if os.path.commonpath([canonical_archive, os.path.realpath(archived_item)]) != canonical_archive:
            raise ValueError(f"retire archive 顶层工件越界: {name}")
        copied.add(name)
    return sorted(copied)


def _validate_retire_transaction(cap, transaction, history_mode, expected_task_id="",
                                 expected_knowledge_disposition="", expected_knowledge_document_id="",
                                 expected_gate_kind="", expected_gate_commit=""):
    if not isinstance(transaction, dict) or transaction.get("schemaVersion") != 1:
        raise ValueError("retirement transaction schemaVersion 非法")
    if transaction.get("phase") not in RETIRE_PHASES:
        raise ValueError(f"retirement transaction phase 非法: {transaction.get('phase')}")
    if bool(transaction.get("historyMode")) != history_mode:
        raise ValueError("retirement transaction historyMode 与本次请求不匹配")
    copied = transaction.get("copied")
    if not isinstance(copied, list) or any(item not in RETIRE_ARTIFACTS for item in copied):
        raise ValueError("retirement transaction copied 超出工件白名单")
    request = transaction.get("request")
    if not isinstance(request, dict):
        raise ValueError("retirement transaction request 非对象")
    if expected_task_id and request.get("taskId") != expected_task_id:
        raise ValueError(f"retirement transaction taskId 不匹配: {request.get('taskId')} != {expected_task_id}")
    if expected_knowledge_disposition and request.get("knowledgeDisposition") != expected_knowledge_disposition:
        raise ValueError("retirement transaction knowledgeDisposition 与本次请求不匹配")
    if expected_knowledge_document_id and request.get("knowledgeDocumentId") != expected_knowledge_document_id:
        raise ValueError("retirement transaction knowledgeDocumentId 与本次请求不匹配")
    if expected_gate_kind and request.get("gateKind") != expected_gate_kind:
        raise ValueError("retirement transaction gate kind 与本次请求不匹配")
    if expected_gate_commit and request.get("gateCommit") != expected_gate_commit:
        raise ValueError("retirement transaction gate commit 与本次请求不匹配")
    if expected_gate_kind and request.get("gateStatus") != "passed":
        raise ValueError("retirement transaction gate status 非 passed")
    req_root_relative = request.get("reqRootRelative", "")
    if req_root_relative:
        if not isinstance(req_root_relative, str) or "\\" in req_root_relative or os.path.isabs(req_root_relative):
            raise ValueError("retirement transaction reqRootRelative 非法")
        resolved = _relative_contained_path(cap, os.path.join(cap, *req_root_relative.split("/")))
        if resolved != req_root_relative:
            raise ValueError("retirement transaction reqRootRelative 非规范路径")
    return sorted(set(copied))


def _retire_cleanup_path(cap, name):
    if name not in RETIRE_ARTIFACTS:
        raise ValueError(f"拒绝清理非白名单工件: {name}")
    canonical_cap = os.path.realpath(cap)
    candidate = os.path.abspath(os.path.join(canonical_cap, name))
    if os.path.commonpath([canonical_cap, candidate]) != canonical_cap:
        raise ValueError(f"退场清理路径越界: {name}")
    return candidate


def _state_value(path, key):
    if not os.path.isfile(path):
        return ""
    pattern = re.compile(rf"^{re.escape(key)}\s*:\s*(.*?)\s*$", re.I)
    with open(path, encoding="utf-8") as f:
        for line in f:
            match = pattern.match(line.strip())
            if match:
                return match.group(1).strip()
    return ""


def _verify_local_retire_gate(state_path, delivery_commit, cap_root=None):
    state = _read_bounded_regular_text(
        state_path, "STATE.md local review gate", MAX_HISTORY_INDEX_BYTES, missing_ok=False,
        root=cap_root or os.path.dirname(os.path.abspath(state_path)),
    )
    match = re.search(
        r"^cap-gate:\s*PASS\s+reviewed-head=((?:[0-9a-f]{40}|[0-9a-f]{64}))\s*$",
        state,
        re.I | re.M,
    )
    if not match or match.group(1).lower() != delivery_commit.lower():
        raise ValueError("local strict retire requires STATE cap-gate: PASS reviewed-head=<delivery commit>")


def _server_review_action_matches(action, delivery_commit):
    if not isinstance(action, dict):
        return False
    action_id = str(action.get("id") or action.get("actionId") or "").strip()
    action_type = str(action.get("type") or action.get("actionType") or "").strip().lower()
    action_status = str(action.get("status") or action.get("actionStatus") or "").strip().lower()
    action_commit = str(action.get("sourceCommit") or action.get("commitSha") or action.get("commit") or "").strip()
    return bool(action_id and action_type == "review" and action_status == "succeeded"
                and action_commit.lower() == delivery_commit.lower())


def _verify_server_retire_gate(cap, task_id, delivery_commit):
    """Read the authenticated live canonical Task; a repository file cannot self-sign this gate."""
    repo = os.path.dirname(os.path.realpath(cap))
    status_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cap-status.mjs")
    try:
        completed = subprocess.run(
            ["node", status_script, repo, "--json", "--mcp-runtime", "loaded", "--verify-root-only"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        status = json.loads(completed.stdout) if completed.returncode == 0 else None
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError) as error:
        raise ValueError("server strict retire cannot verify canonical Server Review Action") from error
    local_modes = {"local_explicit", "local_fallback_explicit", "restart_required", "session_root_blocked"}
    task = status.get("task") if isinstance(status, dict) else None
    platform = status.get("platform") if isinstance(status, dict) else None
    delivery = task.get("serverDelivery") if isinstance(task, dict) else None
    valid = (
        isinstance(status, dict)
        and status.get("mode") not in local_modes
        and isinstance(platform, dict) and platform.get("connected") is True
        and isinstance(task, dict) and task.get("id") == task_id
        and str(task.get("currentCommit") or "").lower() == delivery_commit.lower()
        and task.get("gatesReady") is True
        and _server_review_action_matches(task.get("currentAction"), delivery_commit)
        and isinstance(delivery, dict) and delivery.get("source") == "server_task"
        and delivery.get("taskId") == task_id
        and str(delivery.get("currentCommit") or "").lower() == delivery_commit.lower()
        and delivery.get("gatesReady") is True
        and _server_review_action_matches(delivery.get("action"), delivery_commit)
    )
    if not valid:
        raise ValueError("server strict retire requires a live canonical Server Review Action for this Task/Commit")


def _outbox_event_task_ref(event):
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    nested = payload.get("payload") if isinstance(payload.get("payload"), dict) else {}
    return str(event.get("localTaskRef") or event.get("local_task_ref") or
               payload.get("task_id") or payload.get("taskId") or
               nested.get("task_id") or nested.get("taskId") or "").strip()


def _valid_pending_experience_event(event, task_id, delivery_commit):
    if not isinstance(event, dict) or event.get("type") != "experience.record":
        return False
    if _outbox_event_task_ref(event) != task_id:
        return False
    idempotency_key = event.get("idempotencyKey")
    payload = event.get("payload")
    if not isinstance(idempotency_key, str) or not idempotency_key.strip() or not isinstance(payload, dict):
        return False
    if payload.get("idempotency_key") != idempotency_key:
        return False
    if payload.get("task_id") != task_id or payload.get("commit_sha") != delivery_commit:
        return False
    if not isinstance(payload.get("intent"), str) or not payload["intent"].strip():
        return False
    changed_files = payload.get("changed_files")
    if (not isinstance(changed_files, list) or not changed_files
            or any(not isinstance(path, str) or not path.strip() for path in changed_files)):
        return False
    for path in changed_files:
        parts = path.split("/")
        if (path.startswith(("/", "\\")) or "\\" in path or re.match(r"^[A-Za-z]:", path)
                or any(part in ("", ".", "..") for part in parts)):
            return False
    experience = payload.get("experience")
    if not isinstance(experience, dict):
        return False
    for key in ("problem", "solution", "outcome"):
        if not isinstance(experience.get(key), str) or not experience[key].strip():
            return False
    for key in ("conditions", "counterexamples", "evidence_refs"):
        if (not isinstance(experience.get(key), list) or not experience[key]
                or any(not isinstance(item, str) or not item.strip() for item in experience[key])):
            return False
    return f"commit:{delivery_commit}" in experience["evidence_refs"]


def _has_pending_experience(cap, task_id, delivery_commit):
    path = os.path.join(cap, "outbox.jsonl")
    if not os.path.isfile(path) or os.path.islink(path):
        return False
    with open(path, encoding="utf-8") as f:
        for line in f:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if _valid_pending_experience_event(event, task_id, delivery_commit):
                return True
    return False


def _validate_knowledge_disposition(cap, task_id, delivery_commit, disposition, document_id, experience_index, strict):
    if document_id and disposition != "synced":
        raise ValueError("knowledge document id is only valid for synced disposition")
    if document_id and (not STABLE_KNOWLEDGE_ID.fullmatch(document_id)
                        or _history_index_text(document_id, "knowledgeDocumentId", limit=128) != document_id):
        raise ValueError("knowledge document id is not a safe stable identifier")
    if not strict:
        return disposition or "legacy-local"
    if not disposition:
        raise ValueError("strict retire requires explicit knowledge disposition")
    if disposition not in KNOWLEDGE_DISPOSITIONS:
        raise ValueError(f"非法 knowledge disposition: {disposition}")
    if disposition == "no-reusable-experience":
        if experience_index:
            raise ValueError("no-reusable-experience 与合格 experience.md 冲突")
        return disposition
    if not experience_index:
        raise ValueError(f"{disposition} requires a qualified experience.md")
    if disposition == "synced" and not document_id:
        raise ValueError("synced knowledge disposition requires --knowledge-document-id")
    if disposition == "pending-sync" and not _has_pending_experience(cap, task_id, delivery_commit):
        raise ValueError("pending-sync requires replayable same-Task/same-Commit experience.record in Outbox")
    return disposition


def parse_frontmatter(text):
    """解析叶文件首块 --- frontmatter。只认 `key: scalar` 与内联 list `key: [a, b]`/`[]`。"""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    fm = {}
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if ":" not in line:
            continue
        key, _, val = line.partition(":")
        key, val = key.strip(), val.strip()
        if val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            fm[key] = [x.strip() for x in inner.split(",") if x.strip()] if inner else []
        else:
            fm[key] = val
    return fm


def _extract_body(text):
    """取 frontmatter 之后的正文(需求描述/验收线索/老系统参照)。无 frontmatter 则返回全文。"""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return text.strip()
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            return "\n".join(lines[i + 1:]).strip()
    return ""


def load_leaves(root):
    """返回叶 list:每个 = {fields..., _path, _depth, _body}。跳过 _ 前缀与 _index。"""
    leaves = []
    for dirpath, _dirs, files in os.walk(root):
        for fn in files:
            if not fn.endswith(".md") or fn.startswith("_"):
                continue
            full = os.path.join(dirpath, fn)
            with open(full, encoding="utf-8") as f:
                text = f.read()
            fm = parse_frontmatter(text)
            rel = os.path.relpath(full, root)
            fm["_path"] = rel
            fm["_depth"] = len(os.path.dirname(rel).split(os.sep)) if os.path.dirname(rel) else 0
            fm["_body"] = _extract_body(text)
            leaves.append(fm)
    return leaves


def cmd_readyqueue(root):
    leaves = load_leaves(root)
    by_id = {lf.get("id"): lf for lf in leaves}
    ready = []
    for lf in leaves:
        if lf.get("status") == SHIPPED:
            continue  # 已完成,不再入队
        deps = lf.get("depends_on") or []
        if all(by_id.get(d, {}).get("status") == SHIPPED for d in deps):
            ready.append(lf)
    ready.sort(key=lambda lf: (PRIORITY_ORDER.get(lf.get("priority"), 99), lf.get("id", "")))
    out = [{
        "leaf_id": lf.get("id"),
        "title": lf.get("title"),
        "priority": lf.get("priority"),
        "deps_resolved": True,
        "old_system_ref": lf.get("old_system_ref"),
        "risk_level": lf.get("risk_level"),
        "status": lf.get("status"),
    } for lf in ready]
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


TREE_LEAF_KEYS = [
    "id", "title", "status", "priority", "risk_level",
    "depends_on", "old_system_ref", "new_domain_path", "cross_link",
]


def build_tree(leaves):
    """把扁平叶 list 组装成 domain→subdomain→leaf 嵌套树 + summary。board 与 tree 共用。"""
    by_id = {lf.get("id"): lf for lf in leaves}

    def _is_ready(lf):
        if lf.get("status") == SHIPPED:
            return False
        deps = lf.get("depends_on") or []
        return all(by_id.get(d, {}).get("status") == SHIPPED for d in deps)

    doms = {}            # domain -> {subdomain -> [leaf dict]}（dict 保序）
    by_status = {}
    for lf in leaves:
        dp = lf.get("domain_path") or os.path.dirname(lf.get("_path", ""))
        parts = dp.split("/") if dp else [""]
        dom = parts[0] or "(未分类)"
        sub = parts[1] if len(parts) > 1 else "(根)"
        doms.setdefault(dom, {}).setdefault(sub, []).append(
            {k: lf.get(k) for k in TREE_LEAF_KEYS})
        st = lf.get("status", "unknown")
        by_status[st] = by_status.get(st, 0) + 1
    domains = [
        {"domain": dom,
         "subdomains": [{"subdomain": sub, "leaves": lvs} for sub, lvs in subs.items()]}
        for dom, subs in doms.items()
    ]
    return {
        "domains": domains,
        "summary": {
            "total": len(leaves),
            "by_status": by_status,
            "ready_count": sum(1 for lf in leaves if _is_ready(lf)),
        },
    }


def cmd_tree(root):
    print(json.dumps(build_tree(load_leaves(root)), ensure_ascii=False, indent=2))
    return 0




def cmd_coverage(root):
    leaves = load_leaves(root)
    cov = {}
    for lf in leaves:
        domain = (lf.get("domain_path") or lf["_path"]).split("/")[0]
        d = cov.setdefault(domain, {"total": 0, "by_status": {}})
        d["total"] += 1
        st = lf.get("status", "unknown")
        d["by_status"][st] = d["by_status"].get(st, 0) + 1
    print(json.dumps(cov, ensure_ascii=False, indent=2))
    return 0


def cmd_lint(root):
    leaves = load_leaves(root)
    by_id = {lf.get("id"): lf for lf in leaves}
    problems = []
    seen_ref = {}
    for lf in leaves:
        lid = lf.get("id", lf["_path"])
        # 缺字段
        for fld in REQUIRED_FIELDS:
            if fld not in lf:
                problems.append(f"missing-field: {lid} 缺字段 '{fld}'")
        # 断依赖
        for d in (lf.get("depends_on") or []):
            if d not in by_id:
                problems.append(f"dangling-dep: {lid} 的 depends_on 指向不存在的 '{d}'")
        # 孤儿:叶不在 <domain>/<subdomain>/ 形态(目录深度 < 2)
        if lf["_depth"] < 2:
            problems.append(f"orphan: {lid} 路径深度不足(应在 <domain>/<subdomain>/ 下)")
        # status 取值校验(存在但非法;缺失已由 missing-field 抓)
        status = lf.get("status")
        if status and status not in STATUS_SET:
            problems.append(f"bad-status: {lid} status='{status}' 不在 {STATUS_ORDER}")
        # 重复 old_system_ref
        ref = lf.get("old_system_ref")
        if ref:
            seen_ref.setdefault(ref, []).append(lid)
        # 可选交叉字段取值校验(存在才校验;不存在不报缺字段——非必填)
        fc = lf.get("failure_class")
        if fc and fc not in FAILURE_CLASSES:
            problems.append(f"bad-failure-class: {lid} failure_class='{fc}' 不在 {sorted(FAILURE_CLASSES)}")
        cr = lf.get("contract_refs")
        if cr is not None and not isinstance(cr, list):
            problems.append(f"bad-contract-refs: {lid} contract_refs 须为 list")
    for ref, ids in seen_ref.items():
        if len(ids) > 1:
            problems.append(f"dup-old_system_ref: '{ref}' 出现在多叶 {ids}")
    if problems:
        for p in problems:
            print(p, file=sys.stderr)
        print(f"\nlint: {len(problems)} 个问题", file=sys.stderr)
        return 1
    print("lint: clean")
    return 0


def _set_frontmatter_status(path, value):
    """把叶文件首块 frontmatter 的首个 `status:` 行改成 value,写回(count=1 只改首行)。"""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    new = re.sub(r"(?m)^status:.*$", f"status: {value}", text, count=1)
    _atomic_write_text(path, new)


def _mark_leaf_shipped(req_root, leaf_id):
    """源叶 status -> shipped。命中返回叶绝对路径,未命中返回 None。"""
    for lf in load_leaves(req_root):
        if lf.get("id") == leaf_id:
            path = os.path.join(req_root, lf["_path"])
            _set_frontmatter_status(path, SHIPPED)
            return path
    return None


def cmd_set_status(args):
    """把指定叶 status 机械改为 args.to(allow-any:只校验值∈STATUS_SET,不查迁移合法性)。
    供 post-checkout 钩子 / cap-flow reconcile / 人手调用。叶不存在→2;status 非法→1;成功→0。"""
    if args.to not in STATUS_SET:
        print(f"非法 status '{args.to}',须∈ {STATUS_ORDER}", file=sys.stderr)
        return 1
    for lf in load_leaves(args.root):
        if lf.get("id") == args.leaf:
            _set_frontmatter_status(os.path.join(args.root, lf["_path"]), args.to)
            print(f"set-status: {args.leaf} -> {args.to}")
            return 0
    print(f"叶不存在: {args.leaf}", file=sys.stderr)
    return 2


LEAF_CAP_LOG_HEADER = "## cap 记录"


def _append_leaf_cap_log(leaf_path, entry):
    """把 entry append 到叶的 `## cap 记录` 段(段缺则在文件末尾建段头;仿 _append_evolution)。
    entry 总追加到文件末尾——该段恒为叶末段,故条目累积其下。"""
    with open(leaf_path, encoding="utf-8") as f:
        text = f.read()
    if entry in text.splitlines():
        return leaf_path
    if LEAF_CAP_LOG_HEADER not in text:
        text = text.rstrip("\n") + f"\n\n{LEAF_CAP_LOG_HEADER}\n"
    text = text.rstrip("\n") + "\n" + entry + "\n"
    _atomic_write_text(leaf_path, text)
    return leaf_path


def _normalize_evolution_entry(entry):
    if entry in (None, ""):
        return ""
    if not isinstance(entry, str) or any(char in entry for char in "\r\n"):
        raise ValueError("evolution entry must be a bounded normalized single line")
    if any(ord(char) < 32 or ord(char) == 127 for char in entry):
        raise ValueError("evolution entry must not contain control characters")
    normalized = re.sub(r"[ \t]+", " ", entry).strip()
    if not normalized or len(normalized) > MAX_EVOLUTION_ENTRY_TEXT:
        raise ValueError(f"evolution entry must contain 1-{MAX_EVOLUTION_ENTRY_TEXT} characters")
    return normalized


def _append_evolution(cap_dir, entry):
    """追加近期决策，并只移出已有耐久索引证明的超窗条目。"""
    target = os.path.join(cap_dir, "EVOLUTION.md")
    text = _read_evolution_text(cap_dir)
    if entry not in text.splitlines():
        if not text:
            text = "# Evolution log\n\n"
        text = text.rstrip("\n") + "\n" + entry + "\n"
        lines = text.splitlines()
        entries = [index for index, line in enumerate(lines)
                   if line.strip() and not line.startswith("# Evolution log")]
        while len(entries) > EVOLUTION_WINDOW_LIMIT:
            removable = entries[0]
            if not _evolution_entry_is_durable(cap_dir, lines[removable]):
                break
            del lines[removable]
            entries = [index for index, line in enumerate(lines)
                       if line.strip() and not line.startswith("# Evolution log")]
        while len("\n".join(lines).rstrip("\n").encode("utf-8")) + 1 > MAX_EVOLUTION_BYTES:
            entries = [index for index, line in enumerate(lines)
                       if line.strip() and not line.startswith("# Evolution log")]
            removable = next((index for index in entries if _evolution_entry_is_durable(cap_dir, lines[index])), None)
            if removable is None:
                raise ValueError("EVOLUTION.md exceeds byte budget and has no durable entry eligible for pruning")
            del lines[removable]
        text = "\n".join(lines).rstrip("\n") + "\n"
        _atomic_write_text(target, text)
    return target


def _evolution_entry_is_durable(cap_dir, entry):
    task = re.search(r"\[task:([^\]]+)\]", entry)
    if task:
        try:
            segment = _safe_archive_segment(task.group(1), "task-id")
        except ValueError:
            return False
        return _read_valid_history_index(cap_dir, segment) is not None
    knowledge = re.search(r"\[knowledge:([^\]]+)\]", entry)
    return bool(knowledge and STABLE_KNOWLEDGE_ID.fullmatch(knowledge.group(1)))


def _bind_evolution_entry(entry, task_id):
    if not entry or not task_id or "[task:" in entry or "[knowledge:" in entry:
        return entry
    prefix = "- " if entry.startswith("- ") else ""
    body = entry[2:] if prefix else entry
    return f"{prefix}[task:{task_id}] · {body}"


def _tracked_raw_history(cap):
    repo = os.path.dirname(os.path.realpath(cap))
    try:
        root = subprocess.run(["git", "-C", repo, "rev-parse", "--show-toplevel"],
                              capture_output=True, text=True, check=True).stdout.strip()
        if os.path.realpath(os.path.join(root, ".cap")) != os.path.realpath(cap):
            return []
        output = subprocess.run(["git", "-C", root, "ls-files", "--", ".cap/history"],
                                capture_output=True, text=True, check=True).stdout
        return sorted(path for path in output.splitlines()
                      if path and not path.startswith(".cap/history/index/"))
    except (OSError, subprocess.CalledProcessError):
        return []


def cmd_knowledge_audit(args):
    """只读报告本地知识投影、同步处置和容量状态。"""
    rows = []
    total_bytes = 0
    index_bytes = 0
    scanned_entries = 0
    truncated = False
    over_budget = False
    invalid_index_root = False
    try:
        index_root = _history_index_root(args.cap, create=False)
    except (OSError, ValueError):
        index_root = None
        invalid_index_root = True
    if index_root is not None:
        with os.scandir(index_root) as entries:
            for entry in entries:
                if scanned_entries >= MAX_KNOWLEDGE_AUDIT_INDEXES:
                    truncated = True
                    over_budget = True
                    break
                scanned_entries += 1
                name = entry.name
                if not name.endswith(".json") or entry.is_symlink():
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                if not stat.S_ISREG(info.st_mode):
                    continue
                if info.st_size > MAX_HISTORY_INDEX_BYTES:
                    rows.append({"file": name, "knowledgeDisposition": "invalid-oversize"})
                    over_budget = True
                    continue
                try:
                    remaining_budget = MAX_KNOWLEDGE_AUDIT_BYTES - total_bytes
                    if remaining_budget <= 0:
                        truncated = True
                        over_budget = True
                        break
                    raw_text, opened_size = _read_history_index_payload(
                        args.cap, name[:-5], with_size=True,
                        byte_limit=min(MAX_HISTORY_INDEX_BYTES, remaining_budget), decode=False,
                    )
                    total_bytes += opened_size
                    index_bytes += opened_size
                    item = json.loads(raw_text)
                except (OSError, ValueError, json.JSONDecodeError) as error:
                    if "exceeds" in str(error).lower() and remaining_budget < MAX_HISTORY_INDEX_BYTES:
                        truncated = True
                        over_budget = True
                        break
                    rows.append({"file": name, "knowledgeDisposition": "invalid-json"})
                    continue
                task_id = name[:-5]
                try:
                    if (not isinstance(item, dict) or item.get("schemaVersion") != 1
                            or item.get("taskId") != task_id
                            or not STABLE_TASK_ID.fullmatch(task_id)
                            or item.get("artifactRoot") != f".cap/history/{task_id}"):
                        raise ValueError("identity")
                    _validate_history_index_payload(item, task_id)
                    disposition = item.get("knowledgeDisposition") or "legacy-unknown"
                    if disposition not in KNOWLEDGE_DISPOSITIONS | {"legacy-unknown", "legacy-local"}:
                        raise ValueError("disposition")
                    document_id = item.get("knowledgeDocumentId")
                    if document_id and (not isinstance(document_id, str) or not STABLE_KNOWLEDGE_ID.fullmatch(document_id)):
                        raise ValueError("document")
                    if disposition == "synced" and not document_id:
                        raise ValueError("document")
                    if disposition in EXPERIENCE_REQUIRED_DISPOSITIONS:
                        experience = item.get("experienceIndex")
                        if (not isinstance(experience, dict)
                                or experience.get("schema") != "cap-experience-index/v1"
                                or experience.get("path") != f".cap/history/{task_id}/experience.md"):
                            raise ValueError("experience")
                except (TypeError, ValueError):
                    rows.append({"file": name, "knowledgeDisposition": "invalid-schema"})
                    continue
                rows.append({"file": name, "taskId": task_id,
                             "knowledgeDisposition": disposition})
    evolution_entries = []
    evolution_bytes = 0
    evolution_truncated = False
    evolution_invalid = False
    evolution_path = os.path.join(args.cap, "EVOLUTION.md")
    if os.path.lexists(evolution_path):
        try:
            evolution_payload, evolution_bytes = _read_evolution_text(
                args.cap, with_size=True, decode=False,
            )
            evolution_text = evolution_payload.decode("utf-8")
        except UnicodeDecodeError:
            total_bytes += evolution_bytes
            evolution_truncated = True
            evolution_invalid = True
            if total_bytes > MAX_KNOWLEDGE_AUDIT_BYTES:
                over_budget = True
        except (OSError, ValueError):
            total_bytes += evolution_bytes
            evolution_truncated = True
            try:
                evolution_info = os.lstat(evolution_path)
            except OSError:
                evolution_invalid = True
            else:
                evolution_invalid = stat.S_ISLNK(evolution_info.st_mode) or not stat.S_ISREG(evolution_info.st_mode)
                if evolution_info.st_size > MAX_EVOLUTION_BYTES or total_bytes + evolution_info.st_size > MAX_KNOWLEDGE_AUDIT_BYTES:
                    over_budget = True
        else:
            total_bytes += evolution_bytes
            if total_bytes > MAX_KNOWLEDGE_AUDIT_BYTES:
                evolution_truncated = True
                over_budget = True
            else:
                evolution_entries = [line for line in evolution_text.splitlines()
                                     if line.strip() and not line.startswith("# Evolution log")]
    if evolution_truncated:
        truncated = True
    dispositions = [item["knowledgeDisposition"] for item in rows]
    result = {
        "schemaVersion": 1,
        "indexes": {
            "count": len(rows), "bytes": index_bytes,
            "scanned": scanned_entries,
            "truncated": truncated,
            "overBudget": over_budget,
            "limits": {"entries": MAX_KNOWLEDGE_AUDIT_INDEXES,
                       "bytes": MAX_KNOWLEDGE_AUDIT_BYTES},
            "legacyUnknown": dispositions.count("legacy-unknown"),
            "pendingSync": dispositions.count("pending-sync"),
            "invalid": sum(value.startswith("invalid-") for value in dispositions),
            "invalidRoot": invalid_index_root,
        },
        "evolution": {"entries": len(evolution_entries),
                      "limit": EVOLUTION_WINDOW_LIMIT,
                      "bytes": evolution_bytes,
                      "limitBytes": MAX_EVOLUTION_BYTES,
                      "truncated": evolution_truncated,
                      "invalid": evolution_invalid,
                      "overBudget": evolution_truncated or len(evolution_entries) > EVOLUTION_WINDOW_LIMIT},
        "total": {"bytes": total_bytes,
                  "limitBytes": MAX_KNOWLEDGE_AUDIT_BYTES,
                  "truncated": truncated,
                  "overBudget": over_budget},
        "git": {"trackedRawHistory": _tracked_raw_history(args.cap)},
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def cmd_move(args):
    """叶迁域:mv 文件 + 改 id/domain_path + 改写全树指向旧 id 的 depends_on。确定性写 op(仿 retire)。
    源叶不存在 → 2;目标已存在同 id → 1 拒绝(幂等守卫),均不动文件。"""
    leaves = load_leaves(args.root)
    by_id = {lf.get("id"): lf for lf in leaves}
    src = by_id.get(args.leaf)
    if not src:
        print(f"源叶不存在: {args.leaf}", file=sys.stderr)
        return 2
    slug = args.leaf.split(".")[-1]
    new_dp = args.to.strip("/")                       # "<domain>/<subdomain>"
    parts = new_dp.split("/")
    if not new_dp or any(p in ("", ".", "..") for p in parts):  # 防路径遍历:禁空段/./..
        print(f"非法目标域(须为 <domain>/<subdomain>,禁含空段/./..): {args.to}", file=sys.stderr)
        return 2
    new_id = new_dp.replace("/", ".") + "." + slug
    new_dir = os.path.join(args.root, *new_dp.split("/"))
    new_path = os.path.join(new_dir, new_id + ".md")
    if os.path.exists(new_path):
        print(f"目标已存在,拒绝覆盖: {new_path}", file=sys.stderr)
        return 1
    old_path = os.path.join(args.root, src["_path"])
    with open(old_path, encoding="utf-8") as f:
        text = f.read()
    text = re.sub(r"(?m)^id:.*$", f"id: {new_id}", text, count=1)
    text = re.sub(r"(?m)^domain_path:.*$", f"domain_path: {new_dp}", text, count=1)
    os.makedirs(new_dir, exist_ok=True)
    with open(new_path, "w", encoding="utf-8") as f:
        f.write(text)
    os.remove(old_path)
    rewritten = 0
    for lf in leaves:                                 # 改写其余叶对旧 id 的 depends_on 引用
        if lf.get("id") == args.leaf:
            continue
        if args.leaf in (lf.get("depends_on") or []):
            p = os.path.join(args.root, lf["_path"])
            with open(p, encoding="utf-8") as f:
                t = f.read()
            t = re.sub(r"(?m)^(depends_on:.*)$",
                       lambda m: m.group(1).replace(args.leaf, new_id), t, count=1)
            with open(p, "w", encoding="utf-8") as f:
                f.write(t)
            rewritten += 1
    print(json.dumps({"moved": args.leaf, "to": new_id, "deps_rewritten": rewritten},
                     ensure_ascii=False))
    return 0


def _fmt_fm_value(v):
    """frontmatter 值:list → `[a, b]`(与 parse_frontmatter 互逆);其它 → 原样。"""
    if isinstance(v, list):
        return "[" + ", ".join(str(x) for x in v) + "]"
    return "" if v is None else str(v)


def _render_leaf_md(leaf):
    """把一片叶 dict 渲染成 .md 文本(10 必填按固定顺序 + 出现的可选字段 + updated + 正文)。"""
    lines = ["---"]
    for k in REQUIRED_FIELDS:
        lines.append(f"{k}: {_fmt_fm_value(leaf.get(k))}")
    for k in LEAF_OPTIONAL:
        if leaf.get(k) is not None:
            lines.append(f"{k}: {_fmt_fm_value(leaf[k])}")
    if leaf.get("updated"):
        lines.append(f"updated: {leaf['updated']}")
    lines.append("---")
    body = leaf.get("body") or ("## 需求描述\n（待补）\n\n## 验收线索\n（待补）\n\n"
                                 "## 老系统行为参照\n（待补）")
    return "\n".join(lines) + "\n\n" + body + "\n"


def cmd_write_tree(args):
    """tree JSON → 叶 .md 文件(机械落盘;agent 产 JSON,本脚本写文件)。已存在叶跳过(不覆盖人工改)。"""
    with open(args.from_, encoding="utf-8") as f:
        data = json.load(f)
    leaves = data.get("leaves", []) if isinstance(data, dict) else data
    written = skipped = 0
    for leaf in leaves:
        lid, dp = leaf.get("id"), leaf.get("domain_path")
        if not lid or not dp:
            print(f"skip: 叶缺 id/domain_path: {lid}", file=sys.stderr)
            skipped += 1
            continue
        # 防路径遍历:domain_path 分段禁空/./..,id 禁含 / 或 ..(叶文件不得逃出 root)
        if (any(p in ("", ".", "..") for p in dp.split("/"))
                or "/" in lid or ".." in lid):
            print(f"skip: 非法 domain_path/id(防路径遍历): {lid} @ {dp}", file=sys.stderr)
            skipped += 1
            continue
        d = os.path.join(args.root, *dp.split("/"))
        path = os.path.join(d, lid + ".md")
        if os.path.exists(path):
            skipped += 1
            continue
        os.makedirs(d, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(_render_leaf_md(leaf))
        written += 1
    print(json.dumps({"written": written, "skipped": skipped, "root": args.root},
                     ensure_ascii=False))
    return 0


def _cmd_retire_locked(args):
    """特性退场:快照提交后按耐久 phase 推进；中断时从 retirement.json 幂等恢复。"""
    try:
        _validate_retire_artifacts(args.cap)
        _read_evolution_text(args.cap)
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2
    state_path = os.path.join(args.cap, "STATE.md")
    state_task_id = _state_value(state_path, "task-id")
    state_stage = normalize_stage(_state_value(state_path, "stage"))
    history_mode = bool(args.task_id)
    try:
        evolution_entry = _normalize_evolution_entry(args.evolution_entry)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    try:
        if history_mode:
            task_segment = _safe_archive_segment(args.task_id, "task-id")
            archive_dir = os.path.join(args.cap, "history", task_segment)
        else:
            date_segment = _safe_archive_segment(args.date, "date")
            slug_segment = _safe_archive_segment(args.slug, "slug")
            archive_dir = os.path.join(args.cap, "archive", f"{date_segment}-{slug_segment}")
        _relative_contained_path(args.cap, archive_dir)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    manifest_path = os.path.join(archive_dir, "manifest.json")
    transaction_path = os.path.join(archive_dir, "retirement.json")
    try:
        req_root_relative = _relative_contained_path(args.cap, args.req_root)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    if os.path.islink(archive_dir):
        print(f"archive 不允许为软链接: {archive_dir}", file=sys.stderr)
        return 2
    archive_exists = os.path.isdir(archive_dir)
    try:
        transaction = _read_retire_recovery_json(transaction_path, "retirement.json")
        manifest = _read_retire_recovery_json(manifest_path, "manifest.json") if archive_exists else None
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2
    if archive_exists and manifest is None:
        print(f"archive 已存在但缺 manifest,拒绝覆盖: {archive_dir}", file=sys.stderr)
        return 1
    expected_task_id = args.task_id or state_task_id
    archived_experience = os.path.join(archive_dir, "experience.md")
    active_experience = os.path.join(args.cap, "experience.md")
    experience_source = archived_experience if os.path.isfile(archived_experience) else active_experience
    experience_index = _experience_index(experience_source, root=args.cap)
    requested_disposition = args.knowledge_disposition or ""
    requested_document_id = args.knowledge_document_id or ""
    requested_revision = args.knowledge_revision
    requested_digest = args.knowledge_digest or ""
    requested_state = args.knowledge_state or ""
    requested_reconciled_at = args.knowledge_reconciled_at or ""
    requested_gate_kind = args.gate_kind or ""
    requested_gate_commit = args.gate_commit or ""
    legacy_archive = bool(manifest and "knowledgeDisposition" not in manifest)
    if args.strict and legacy_archive:
        print("strict retire refuses legacy manifest without explicit knowledge disposition; migrate the manifest first", file=sys.stderr)
        return 2
    if legacy_archive:
        expected_disposition = ""
        expected_document_id = ""
    else:
        expected_disposition = requested_disposition
        expected_document_id = requested_document_id
    try:
        manifest_copied = _validate_retire_manifest(
            archive_dir, manifest, expected_task_id,
            args.delivery_commit if args.strict else "",
            expected_disposition, expected_document_id,
            requested_gate_kind if args.strict else "",
            requested_gate_commit if args.strict else "",
        ) if manifest else []
        if transaction:
            transaction_copied = _validate_retire_transaction(
                args.cap, transaction, history_mode, expected_task_id,
                expected_disposition, expected_document_id,
                requested_gate_kind if args.strict else "",
                requested_gate_commit if args.strict else "",
            )
            if transaction_copied != manifest_copied:
                raise ValueError("retirement transaction copied 与 manifest 工件不一致")
            copied = transaction_copied
        else:
            copied = manifest_copied
    except (KeyError, TypeError, ValueError) as error:
        print(f"retire 恢复证据无效: {error}", file=sys.stderr)
        return 2
    if args.strict:
        if not args.task_id:
            print("strict retire requires --task-id", file=sys.stderr)
            return 2
        if args.gate_status != "passed":
            print("Gate 未确认通过,拒绝退场", file=sys.stderr)
            return 2
        if not args.delivery_commit:
            print("缺少 delivery commit,拒绝退场", file=sys.stderr)
            return 2
        if not FULL_COMMIT_ID.fullmatch(args.delivery_commit):
            print("delivery commit 必须为完整 SHA-1/SHA-256 Commit", file=sys.stderr)
            return 2
        if requested_gate_kind not in GATE_KINDS:
            print("strict retire requires explicit gate kind: server or local", file=sys.stderr)
            return 2
        if not FULL_COMMIT_ID.fullmatch(requested_gate_commit):
            print("gate commit 必须为完整 SHA-1/SHA-256 Commit", file=sys.stderr)
            return 2
        if requested_gate_commit.lower() != args.delivery_commit.lower():
            print("gate commit 与 delivery commit 不匹配", file=sys.stderr)
            return 2
        if os.path.isfile(state_path):
            if state_task_id != args.task_id:
                print(f"STATE task-id 不匹配: {state_task_id or 'missing'} != {args.task_id}", file=sys.stderr)
                return 2
            if state_stage != "done":
                print(f"Task 尚未完成,拒绝退场: stage={state_stage or 'missing'}", file=sys.stderr)
                return 2
        elif not transaction:
            print("缺少同 Task 的 STATE 或可信 retirement transaction,拒绝恢复", file=sys.stderr)
            return 2
        try:
            if requested_gate_kind == "local":
                gate_state_path = os.path.join(archive_dir, "STATE.md") if transaction else state_path
                _verify_local_retire_gate(gate_state_path, args.delivery_commit, args.cap)
            else:
                _verify_server_retire_gate(args.cap, args.task_id, args.delivery_commit)
        except ValueError as error:
            print(str(error), file=sys.stderr)
            return 2
    elif archive_exists and not transaction and state_stage and state_stage != "done":
        print(f"当前仍有活动 Task,拒绝从旧 manifest 恢复退场: stage={state_stage}", file=sys.stderr)
        return 2
    try:
        if legacy_archive:
            knowledge_disposition = "legacy-unknown"
            knowledge_document_id = str(manifest.get("knowledgeDocumentId") or "")
        else:
            if args.strict and experience_index:
                _validate_experience_binding(
                    experience_source, expected_task_id, args.delivery_commit, root=args.cap,
                )
            knowledge_disposition = _validate_knowledge_disposition(
                args.cap, expected_task_id, args.delivery_commit, requested_disposition,
                requested_document_id, experience_index, args.strict,
            )
            knowledge_document_id = requested_document_id
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    index_path = None
    if history_mode:
        try:
            index_path = _prepare_history_index_path(args.cap, expected_task_id)
        except (OSError, ValueError) as error:
            print(str(error), file=sys.stderr)
            return 2
    if not os.path.isfile(state_path) and transaction:
        remaining = [name for name in copied if os.path.lexists(_retire_cleanup_path(args.cap, name))]
        if remaining:
            print(f"STATE 缺失但仍存在待清理工件,拒绝自动恢复: {', '.join(remaining)}", file=sys.stderr)
            return 2
    if transaction and transaction.get("phase") == "complete":
        if history_mode:
            try:
                expected_index = _build_history_index(manifest, archive_dir)
                current_index = _read_history_index_payload(args.cap, expected_task_id)
                if current_index != expected_index:
                    index_path = _atomic_write_history_index(args.cap, expected_task_id, expected_index)
                verified_index = _read_history_index_payload(args.cap, expected_task_id)
                if verified_index != expected_index:
                    raise ValueError("completed retire durable history index verification failed")
            except (OSError, TypeError, ValueError, json.JSONDecodeError) as error:
                print(f"completed retire history index invalid: {error}", file=sys.stderr)
                return 2
        print(json.dumps({"archived": archive_dir, "idempotent": True, "recovered": False}, ensure_ascii=False))
        return 0
    recovered = archive_exists
    if not transaction:
        if archive_exists:
            pass
        else:
            parent = os.path.dirname(archive_dir)
            os.makedirs(parent, exist_ok=True)
            temp_dir = tempfile.mkdtemp(prefix=".snapshot-", dir=parent)
            copied = []
            try:
                for name in RETIRE_ARTIFACTS:
                    src = os.path.join(args.cap, name)
                    dst = os.path.join(temp_dir, name)
                    if os.path.isdir(src):
                        shutil.copytree(src, dst, symlinks=True)
                        copied.append(name)
                    elif os.path.isfile(src):
                        shutil.copy2(src, dst, follow_symlinks=False)
                        copied.append(name)
                _validate_retire_artifacts(temp_dir)
                manifest = {
                    "schemaVersion": 1,
                    "taskId": args.task_id or state_task_id,
                    "parentTaskId": args.parent_task_id or "",
                    "title": args.title or args.slug,
                    "intentSummary": args.intent_summary or "",
                    "keywords": [item.strip() for item in (args.keywords or "").split(",") if item.strip()],
                    "branch": args.branch or "",
                    "baseCommit": args.base_commit or "",
                    "deliveryCommit": args.delivery_commit or "",
                    "completedAt": args.completed_at or args.date,
                    "status": "completed",
                    "knowledgeDisposition": knowledge_disposition,
                    "knowledgeDocumentId": knowledge_document_id,
                    **({"knowledgeRevision": requested_revision} if requested_revision is not None else {}),
                    **({"knowledgeDigest": requested_digest} if requested_digest else {}),
                    **({"knowledgeState": requested_state} if requested_state else {}),
                    **({"knowledgeReconciledAt": requested_reconciled_at} if requested_reconciled_at else {}),
                    "gateKind": requested_gate_kind,
                    "gateCommit": requested_gate_commit,
                    "gateStatus": args.gate_status,
                    "artifacts": _artifact_manifest(temp_dir),
                }
                _atomic_write_json(os.path.join(temp_dir, "manifest.json"), manifest)
                transaction = {
                    "schemaVersion": 1, "phase": "snapshot", "copied": copied,
                    "historyMode": history_mode,
                    "request": {"taskId": args.task_id or state_task_id, "leaf": args.leaf or "", "reqRootRelative": req_root_relative, "evolutionEntry": evolution_entry, "knowledgeDisposition": knowledge_disposition, "knowledgeDocumentId": knowledge_document_id, "knowledgeRevision": requested_revision, "knowledgeDigest": requested_digest, "knowledgeState": requested_state, "knowledgeReconciledAt": requested_reconciled_at, "gateKind": requested_gate_kind, "gateCommit": requested_gate_commit, "gateStatus": args.gate_status},
                }
                _atomic_write_json(os.path.join(temp_dir, "retirement.json"), transaction)
                os.rename(temp_dir, archive_dir)
                temp_dir = ""
            finally:
                if temp_dir and os.path.isdir(temp_dir):
                    shutil.rmtree(temp_dir)
            _fail_retire_after("snapshot")
        if transaction is None:
            transaction = {
                "schemaVersion": 1, "phase": "snapshot", "copied": copied,
                "historyMode": history_mode,
                "request": {"taskId": args.task_id or state_task_id, "leaf": args.leaf or "", "reqRootRelative": req_root_relative, "evolutionEntry": evolution_entry, "knowledgeDisposition": knowledge_disposition, "knowledgeDocumentId": knowledge_document_id, "knowledgeRevision": requested_revision, "knowledgeDigest": requested_digest, "knowledgeState": requested_state, "knowledgeReconciledAt": requested_reconciled_at, "gateKind": requested_gate_kind, "gateCommit": requested_gate_commit, "gateStatus": args.gate_status},
            }
            _atomic_write_json(transaction_path, transaction)
    else:
        copied = _validate_retire_transaction(
            args.cap, transaction, history_mode, expected_task_id,
            expected_disposition, expected_document_id,
            requested_gate_kind if args.strict else "",
            requested_gate_commit if args.strict else "",
        )

    try:
        manifest_copied = _validate_retire_manifest(
            archive_dir, manifest, expected_task_id,
            args.delivery_commit if args.strict else "",
            expected_disposition, expected_document_id,
            requested_gate_kind if args.strict else "",
            requested_gate_commit if args.strict else "",
        )
        transaction_copied = _validate_retire_transaction(
            args.cap, transaction, history_mode, expected_task_id,
            expected_disposition, expected_document_id,
            requested_gate_kind if args.strict else "",
            requested_gate_commit if args.strict else "",
        )
        if manifest_copied != transaction_copied:
            raise ValueError("retirement transaction copied 与 manifest 工件不一致")
        copied = transaction_copied
    except (KeyError, TypeError, ValueError) as error:
        print(f"retire 事务证据无效: {error}", file=sys.stderr)
        return 2

    def advance(phase):
        transaction["phase"] = phase
        _atomic_write_json(transaction_path, transaction)

    current_phase = lambda: RETIRE_PHASES[transaction.get("phase", "snapshot")]
    prepared_index_item = None
    if transaction.get("historyMode"):
        task_id = transaction.get("request", {}).get("taskId") or manifest.get("taskId")
        if current_phase() < RETIRE_PHASES["index"]:
            try:
                prepared_index_item = _build_history_index(manifest, archive_dir)
            except (TypeError, ValueError) as error:
                print(f"history index metadata invalid: {error}", file=sys.stderr)
                return 2

    if current_phase() < RETIRE_PHASES["cleanup"]:
        try:
            if args.strict and requested_gate_kind == "local":
                _verify_local_retire_gate(
                    os.path.join(archive_dir, "STATE.md"), args.delivery_commit, args.cap,
                )
            elif args.strict and requested_gate_kind == "server":
                _verify_server_retire_gate(args.cap, expected_task_id, args.delivery_commit)
            active_artifacts, missing_artifacts = _selected_artifact_manifest(
                args.cap, copied, allow_missing=recovered,
            )
            archived_artifacts = sorted(manifest.get("artifacts", []), key=lambda item: item.get("path", ""))
            expected_active = [
                item for item in archived_artifacts
                if item.get("path", "").split("/", 1)[0] not in set(missing_artifacts)
            ]
            if active_artifacts != expected_active:
                raise ValueError("retire active artifacts changed after snapshot")
        except (OSError, TypeError, ValueError) as error:
            print(str(error), file=sys.stderr)
            return 2
        for name in copied:
            try:
                current_items, current_missing = _selected_artifact_manifest(
                    args.cap, [name], allow_missing=recovered,
                )
                expected_items = [
                    item for item in archived_artifacts
                    if item.get("path", "").split("/", 1)[0] == name
                ]
                if name not in current_missing and current_items != expected_items:
                    raise ValueError("retire active artifacts changed immediately before cleanup")
            except (OSError, TypeError, ValueError) as error:
                print(str(error), file=sys.stderr)
                return 2
            src = _retire_cleanup_path(args.cap, name)
            if os.path.islink(src):
                os.remove(src)
            elif os.path.isdir(src):
                shutil.rmtree(src)
            elif os.path.exists(src):
                os.remove(src)
        _fail_retire_after("cleanup")
        advance("cleanup")

    if transaction.get("historyMode"):
        if current_phase() < RETIRE_PHASES["index"]:
            try:
                index_path = _atomic_write_history_index(args.cap, task_id, prepared_index_item)
            except (OSError, ValueError) as error:
                print(str(error), file=sys.stderr)
                return 2
            _fail_retire_after("index")
            advance("index")
    elif current_phase() < RETIRE_PHASES["index"]:
        advance("index")

    request = transaction.get("request", {})
    request_root = os.path.join(args.cap, request["reqRootRelative"]) if request.get("reqRootRelative") else request.get("reqRoot", "")
    leaf_path = None
    if current_phase() < RETIRE_PHASES["leaf"]:
        if request.get("leaf") and request_root:
            leaf_path = _mark_leaf_shipped(request_root, request["leaf"])
            if leaf_path is None:
                print(f"warn: 未找到源叶 '{request['leaf']}',跳过标 shipped", file=sys.stderr)
        _fail_retire_after("leaf")
        advance("leaf")
    elif request.get("leaf") and request_root:
        for leaf in load_leaves(request_root):
            if leaf.get("id") == request["leaf"]:
                leaf_path = os.path.join(request_root, leaf["_path"])
                break

    backflow = None
    leaf_evolution = None
    if current_phase() < RETIRE_PHASES["backflow"]:
        if request.get("evolutionEntry"):
            evolution_entry = (_bind_evolution_entry(request["evolutionEntry"], request.get("taskId", ""))
                               if transaction.get("historyMode") else request["evolutionEntry"])
            backflow = _append_evolution(args.cap, evolution_entry)
            if leaf_path:
                leaf_evolution = _append_leaf_cap_log(leaf_path, evolution_entry)
        _fail_retire_after("backflow")
        advance("backflow")
    elif request.get("evolutionEntry"):
        backflow = os.path.join(args.cap, "EVOLUTION.md")
        leaf_evolution = leaf_path

    advance("complete")
    print(json.dumps({"archived": archive_dir, "moved": copied, "manifest": manifest_path, "index": index_path,
                      "leaf_shipped": leaf_path is not None, "backflow": backflow,
                      "leaf_evolution": leaf_evolution, "recovered": recovered}, ensure_ascii=False))
    return 0


def cmd_retire(args):
    """Serialize Retire so Gate validation, snapshot and cleanup observe one active Task."""
    try:
        _validate_retire_artifacts(args.cap)
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2
    lock_path = os.path.join(args.cap, ".retire.lock")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    try:
        lock_fd = os.open(lock_path, flags, 0o600)
    except FileExistsError:
        reclaimed = False
        try:
            identity = os.lstat(lock_path)
            with open(lock_path, encoding="ascii") as lock_file:
                match = re.fullmatch(r"pid=(\d+)\s*", lock_file.read())
            owner_pid = int(match.group(1)) if match else 0
            if owner_pid and owner_pid != os.getpid():
                try:
                    os.kill(owner_pid, 0)
                except ProcessLookupError:
                    current = os.lstat(lock_path)
                    if (current.st_dev, current.st_ino) == (identity.st_dev, identity.st_ino):
                        os.unlink(lock_path)
                        reclaimed = True
                except PermissionError:
                    pass
        except (FileNotFoundError, OSError, ValueError):
            pass
        if reclaimed:
            try:
                lock_fd = os.open(lock_path, flags, 0o600)
            except FileExistsError:
                print("retire_in_progress: another retirement operation holds the lock", file=sys.stderr)
                return 2
        else:
            print("retire_in_progress: another retirement operation holds the lock", file=sys.stderr)
            return 2
    except OSError as error:
        print(f"retire lock unavailable: {error}", file=sys.stderr)
        return 2
    opened = os.fstat(lock_fd)
    try:
        os.write(lock_fd, f"pid={os.getpid()}\n".encode("ascii"))
        os.fsync(lock_fd)
        return _cmd_retire_locked(args)
    finally:
        os.close(lock_fd)
        try:
            current = os.lstat(lock_path)
            if (not stat.S_ISLNK(current.st_mode)
                    and (current.st_dev, current.st_ino) == (opened.st_dev, opened.st_ino)):
                os.remove(lock_path)
        except FileNotFoundError:
            pass


def cmd_prepare_next(args):
    """新需求前置守卫：根 .cap 只能承载一个活动 Task，不替模型猜测或覆盖旧产物。"""
    state_path = os.path.join(args.cap, "STATE.md")
    incomplete = []
    scan_truncated = False
    invalid_roots = []
    for root_name in ("history", "archive"):
        root = os.path.join(args.cap, root_name)
        if os.path.lexists(root) and (os.path.islink(root) or not os.path.isdir(root)):
            invalid_roots.append(root_name)
            continue
        if not os.path.isdir(root):
            continue
        try:
            entries = list(os.scandir(root))
        except OSError:
            invalid_roots.append(root_name)
            continue
        for index, entry in enumerate(entries):
            if index >= MAX_KNOWLEDGE_AUDIT_INDEXES:
                scan_truncated = True
                break
            if entry.is_symlink():
                invalid_roots.append(f"{root_name}/{entry.name}")
                continue
            if not entry.is_dir(follow_symlinks=False):
                continue
            transaction_path = os.path.join(entry.path, "retirement.json")
            if not os.path.lexists(transaction_path):
                continue
            try:
                transaction = _read_retire_recovery_json(transaction_path, "retirement.json")
            except (OSError, ValueError):
                incomplete.append(entry.name)
                continue
            if transaction and transaction.get("phase") != "complete":
                incomplete.append(entry.name)
    if incomplete or scan_truncated or invalid_roots:
        result = {"ready": False, "reason": "retirement_recovery_required",
                  "retirements": sorted(set(incomplete)),
                  "truncated": scan_truncated,
                  "invalidRoots": sorted(invalid_roots),
                  "nextAction": "resume or repair the incomplete Retire transaction before starting a new Task"}
        print(json.dumps(result, ensure_ascii=False))
        return 3
    if not os.path.isfile(state_path):
        print(json.dumps({"ready": True, "reason": "no_active_task"}, ensure_ascii=False))
        return 0
    task_id = _state_value(state_path, "task-id")
    stage = normalize_stage(_state_value(state_path, "stage"))
    history_path = os.path.join(args.cap, "history", task_id) if task_id else ""
    result = {"ready": False, "taskId": task_id, "stage": stage,
              "historyPath": history_path if history_path and os.path.isdir(history_path) else ""}
    if stage == "done":
        result["reason"] = "retirement_required"
        result["nextAction"] = "run strict retire after confirming the matching local/server Gate and delivery commit"
    else:
        result["reason"] = "active_task_exists"
        result["nextAction"] = "resume current task or use another branch/worktree"
    print(json.dumps(result, ensure_ascii=False))
    return 3


def main(argv=None):
    ap = argparse.ArgumentParser(description="cap-flow 需求树派生操作")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("readyqueue", "coverage", "lint", "tree"):
        p = sub.add_parser(name)
        p.add_argument("--root", required=True, help=".cap/requirements 目录")
    pr = sub.add_parser("retire", help="特性退场:归档 + 标叶 shipped + 回流 + 清栈")
    pr.add_argument("--cap", required=True, help=".cap 目录")
    pr.add_argument("--slug", required=True, help="特性 slug(归档目录名用)")
    pr.add_argument("--date", required=True, help="日期 YYYY-MM-DD(归档目录名用)")
    pr.add_argument("--task-id", help="平台 Task ID；提供后写入 .cap/history/<task-id>")
    pr.add_argument("--parent-task-id", default="")
    pr.add_argument("--title", default="")
    pr.add_argument("--intent-summary", default="")
    pr.add_argument("--keywords", default="", help="逗号分隔的检索词")
    pr.add_argument("--branch", default="")
    pr.add_argument("--base-commit", default="")
    pr.add_argument("--delivery-commit", default="")
    pr.add_argument("--completed-at", default="")
    pr.add_argument("--gate-status", choices=("passed", "pending", "blocked"), default="pending")
    pr.add_argument("--gate-kind", choices=tuple(sorted(GATE_KINDS)), default="",
                    help="Gate 证明类型:server/local")
    pr.add_argument("--gate-commit", default="", help="Gate 证明绑定的完整 Commit")
    pr.add_argument("--strict", action="store_true", help="要求 Task/Commit/对应类型 Gate 完整后才允许退场")
    pr.add_argument("--knowledge-disposition", choices=tuple(sorted(KNOWLEDGE_DISPOSITIONS)), default="",
                    help="知识处置:synced/pending-sync/local-only/no-reusable-experience")
    pr.add_argument("--knowledge-document-id", default="", help="synced 对应的中心知识文档 ID")
    pr.add_argument("--knowledge-revision", type=int, help="中心知识文档的单调版本号")
    pr.add_argument("--knowledge-digest", default="", help="中心知识文档摘要 sha256:<hex>")
    pr.add_argument("--knowledge-state", choices=tuple(sorted(KNOWLEDGE_STATES)), default="",
                    help="中心知识生命周期:received/candidate/validated/promoted/deprecated/rejected")
    pr.add_argument("--knowledge-reconciled-at", default="", help="中心知识对账时间 RFC3339")
    pr.add_argument("--leaf", help="源叶 id(给则标 shipped)")
    pr.add_argument("--req-root", dest="req_root", help="requirements 树根(配合 --leaf)")
    pr.add_argument("--evolution-entry", dest="evolution_entry",
                    help="回流到 Evolution log 的一行(由调用方蒸馏)")
    pn = sub.add_parser("prepare-next", help="新需求前检查是否仍有活动 Task 或待退场 Task")
    pn.add_argument("--cap", required=True, help=".cap 目录")
    pka = sub.add_parser("knowledge-audit", help="只读审计本地知识索引、处置和容量")
    pka.add_argument("--cap", required=True, help=".cap 目录")
    pm = sub.add_parser("move", help="叶迁域:mv 文件 + 改 id/domain_path + 改写依赖")
    pm.add_argument("--root", required=True, help=".cap/requirements 目录")
    pm.add_argument("--leaf", required=True, help="要迁移的叶 id")
    pm.add_argument("--to", required=True, help="目标 <domain>/<subdomain>")
    pb = sub.add_parser("board", help="渲染折叠树 HTML 看板(注入 web-review annotate)")
    pb.add_argument("--root", required=True, help=".cap/requirements 目录")
    pb.add_argument("--out", help="输出 HTML 路径(默认 <root>/_board.html)")
    pwt = sub.add_parser("write-tree", help="tree JSON → 叶文件(机械落盘;生成器#6 用)")
    pwt.add_argument("--root", required=True, help=".cap/requirements 目录")
    pwt.add_argument("--from", dest="from_", required=True, help="merged tree JSON 路径")
    pss = sub.add_parser("set-status", help="把指定叶 status 机械改为目标值(allow-any 迁移)")
    pss.add_argument("--root", required=True, help=".cap/requirements 目录")
    pss.add_argument("--leaf", required=True, help="叶 id")
    pss.add_argument("--to", required=True, help="目标 status(须∈STATUS_ORDER)")
    args = ap.parse_args(argv)
    if args.cmd == "retire":
        return cmd_retire(args)
    if args.cmd == "prepare-next":
        return cmd_prepare_next(args)
    if args.cmd == "knowledge-audit":
        return cmd_knowledge_audit(args)
    if not os.path.isdir(args.root):
        print(f"root 不存在: {args.root}", file=sys.stderr)
        return 2
    if args.cmd == "move":
        return cmd_move(args)
    if args.cmd == "board":
        import board  # 惰性 import:看板渲染抽到 board.py(守 800 行),仅 board 子命令时加载
        return board.cmd_board(args)
    if args.cmd == "write-tree":
        return cmd_write_tree(args)
    if args.cmd == "set-status":
        return cmd_set_status(args)
    return {"readyqueue": cmd_readyqueue, "coverage": cmd_coverage,
            "lint": cmd_lint, "tree": cmd_tree}[args.cmd](args.root)


if __name__ == "__main__":
    sys.exit(main())
