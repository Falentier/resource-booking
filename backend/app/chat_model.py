"""OpenAI-compatible transport for the booking assistant."""

import json
import logging
import os
import re
import unicodedata
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

__all__ = ["ModelUnavailable", "complete", "redact"]

_LOGGER = logging.getLogger("booking.chat_model")
_DEFAULT_MODEL = "typhoon-ai/typhoon2.5-qwen3-4b"
_TIMEOUT_SECONDS = 30
_REDACTED = "[REDACTED]"
_NATIONAL_ID = re.compile(r"(?<!\d)\d[- ]?\d{4}[- ]?\d{5}[- ]?\d{2}[- ]?\d(?!\d)")
_EMAIL = re.compile(r"[\w\u0300-\u036f\u0e31-\u0e4e.!#$%&'*+/=?^_\x60{|}~-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(
    r"(?<!\d)(?:(?:\([0๐]\d{1,2}\)|[0๐]\d{1,2})"
    r"(?:[ .-]?\d){7}|"
    r"(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}|"
    r"\+(?:66|๖๖)[ .-]?(?:\([0๐]\)[ .-]?)?(?:\d[ .-]?){7,8}\d|"
    r"\+(?!66|๖๖)[1-9๑-๙](?:[ .()-]*\d){7,14})(?!\d)"
)
_CREDENTIAL_LABEL = (
    r"(?:api[-_ ]?key|access[-_ ]?token|auth[-_ ]?token|authorization|client[-_ ]?secret|password"
    r"|รหัสผ่าน|คีย์\s*api|โทเคน)"
)
_CREDENTIAL_FIELD = re.compile(_CREDENTIAL_LABEL, re.I)
_CREDENTIAL = re.compile(
    rf"(?:\b{_CREDENTIAL_LABEL}\\?[\"']?\s*[:=]\s*(?:(?:Bearer|Basic)[ \t]+)?|\bBearer[ \t]+)"
    r"(?P<value>(?!(?:\\?[\"'])?\[REDACTED\]|(?:Bearer|Basic)[ \t]+)"
    r"(?:\\?\"[^\"\r\n]*\\?\"|\\?'[^'\r\n]*\\?'|[^\s\"',;\\\]}]+))"
    r"|(?<![a-z0-9_])(?:sk[-_][a-z0-9_-]{8,}|"
    r"(?:gh[pousr]_|github_pat_|AIza|hf_|xox[baprs]-)[a-z0-9_-]{12,}|"
    r"(?:AKIA|ASIA)[a-z0-9]{16}|eyJ[a-z0-9_-]{6,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{8,})(?![a-z0-9_])"
    r"|-----BEGIN (?:[a-z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[a-z0-9]+ )*PRIVATE KEY-----",
    re.I,
)
_PUNCTUATION = {
    **dict.fromkeys("‐‑‒–—−－", "-"),
    **dict.fromkeys("   ", " "),
    **dict.fromkeys("“”「」＂", '"'),
    **dict.fromkeys("‘’＇", "'"),
    "＠": "@", "．": ".", "·": ".", "＋": "+", "：": ":", "＝": "=", "（": "(", "）": ")",
}
_IGNORABLE = frozenset("\u200b\u200c\u200d\u2060\ufeff")


class ModelUnavailable(RuntimeError):
    """The booking model could not produce a usable reply."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = build_opener(_NoRedirect())


def _inspection_view(text: str) -> tuple[str, list[int] | range]:
    if text.isascii():
        return text, range(len(text))
    characters, indices = [], []
    for index, char in enumerate(text):
        if char in _IGNORABLE:
            continue
        digit = unicodedata.decimal(char, None)
        characters.append(str(digit) if digit is not None else _PUNCTUATION.get(char, char))
        indices.append(index)
    return "".join(characters), indices


def redact(text: str) -> str:
    """Mask matched spans while preserving the spelling and spacing of other text."""
    view, indices = _inspection_view(text)
    spans = []
    for pattern in (_CREDENTIAL, _EMAIL, _NATIONAL_ID, _PHONE):
        for match in pattern.finditer(view):
            start, end = match.span("value") if pattern is _CREDENTIAL and match["value"] else match.span()
            spans.append((indices[start], indices[end - 1] + 1))
    if not spans:
        return text
    parts = []
    cursor = 0
    for start, end in sorted(spans):
        if start >= cursor:
            parts.extend((text[cursor:start], _REDACTED))
        cursor = max(cursor, end)
    return "".join(parts) + text[cursor:]


def _sanitize(value, api_key: str):
    if isinstance(value, str):
        if api_key:
            value = value.replace(api_key, _REDACTED)
        return redact(value)
    if isinstance(value, dict):
        return {
            _sanitize(key, api_key): _REDACTED
            if isinstance(key, str) and _CREDENTIAL_FIELD.fullmatch(_inspection_view(key)[0])
            else _sanitize(item, api_key)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_sanitize(item, api_key) for item in value]
    if type(value) is int and _NATIONAL_ID.fullmatch(str(value)):
        return _REDACTED
    return value


def _has_credential(value, api_key: str) -> bool:
    if isinstance(value, str):
        return bool((api_key and api_key in value) or _CREDENTIAL.search(_inspection_view(value)[0]))
    if isinstance(value, dict):
        return any(
            (_CREDENTIAL_FIELD.fullmatch(_inspection_view(key)[0]) and item not in (None, "", _REDACTED))
            or _has_credential(key, api_key)
            or _has_credential(item, api_key)
            for key, item in value.items()
        )
    if isinstance(value, list):
        return any(_has_credential(item, api_key) for item in value)
    return False


def _read_response(response, api_key: str, log_body: bool) -> bytes:
    raw = response.read()
    if not log_body:
        return raw
    try:
        body = raw.decode("utf-8")
    except UnicodeDecodeError:
        _LOGGER.info("Booking model response body omitted because it is not UTF-8")
        return raw
    try:
        decoded = json.loads(body)
    except ValueError:
        decoded = None
    except RecursionError:
        _LOGGER.info("Booking model response body omitted because it could not be inspected safely")
        return raw
    try:
        escaped_key = json.dumps(api_key)[1:-1]
        has_credential = ((api_key and escaped_key in body)
                          or _has_credential(body, api_key) or _has_credential(decoded, api_key))
    except RecursionError:
        _LOGGER.info("Booking model response body omitted because it could not be inspected safely")
        return raw
    if has_credential:
        _LOGGER.info("Booking model response body omitted because it contains a credential")
    else:
        _LOGGER.info("Booking model response body: %s", body)
    return raw


def _assistant_message(payload: dict) -> dict:
    message = payload["choices"][0]["message"]
    if not isinstance(message, dict) or message.get("role", "assistant") != "assistant":
        raise ValueError("Expected an assistant message")

    content = message.get("content")
    if content is not None and not isinstance(content, str):
        raise ValueError("Expected text content")

    result = {"role": "assistant", "content": content}
    calls = message.get("tool_calls")
    if calls is not None:
        if not isinstance(calls, list):
            raise ValueError("Expected a list of tool calls")
        result["tool_calls"] = []
        for call in calls:
            function = call["function"]
            call_id = call["id"]
            name = function["name"]
            arguments = function["arguments"]
            if call.get("type", "function") != "function":
                raise ValueError("Expected a function tool call")
            if not isinstance(call_id, str) or not call_id or not isinstance(name, str) or not name:
                raise ValueError("Expected a tool call ID and function name")
            if isinstance(arguments, dict):
                arguments = json.dumps(arguments, ensure_ascii=False, allow_nan=False)
            if not isinstance(arguments, str):
                raise ValueError("Expected JSON text for tool arguments")
            result["tool_calls"].append({
                "id": call_id,
                "type": "function",
                "function": {"name": name, "arguments": arguments},
            })
    if content is None and not calls:
        raise ValueError("Expected text or tool calls")
    return result


def complete(messages: list[dict], tools: list[dict]) -> dict:
    """Send a sanitized completion request and return its first assistant message."""
    url = os.getenv("BOOKING_LLM_URL", "").strip()
    api_key = os.getenv("BOOKING_LLM_API_KEY", "").strip()
    log_body = os.getenv("BOOKING_LLM_LOG_BODY") == "1"
    model = os.getenv("BOOKING_LLM_MODEL", "").strip() or _DEFAULT_MODEL
    if not url:
        raise ModelUnavailable("BOOKING_LLM_URL is not configured")
    try:
        endpoint = urlsplit(url)
        if endpoint.scheme not in {"http", "https"} or not endpoint.hostname:
            raise ValueError("Expected an HTTP or HTTPS endpoint")
        if not isinstance(messages, list) or not all(isinstance(message, dict) for message in messages):
            raise ValueError("Expected a list of message objects")
        if not isinstance(tools, list) or not all(isinstance(tool, dict) for tool in tools):
            raise ValueError("Expected a list of tool objects")
        data = {"model": model, "messages": messages, "temperature": 0.1, "max_tokens": 600}
        if tools:
            data["tools"] = tools
            data["tool_choice"] = "auto"
        body = json.dumps(_sanitize(data, api_key), ensure_ascii=False, allow_nan=False)
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        request = Request(url, data=body.encode("utf-8"), headers=headers, method="POST")
    except (TypeError, ValueError, RecursionError):
        raise ModelUnavailable("Invalid booking model request") from None

    if log_body:
        _LOGGER.info("Booking model request body: %s", body)
    try:
        with _OPENER.open(request, timeout=_TIMEOUT_SECONDS) as response:
            raw = _read_response(response, api_key, log_body)
    except HTTPError as error:
        with error:
            try:
                _read_response(error, api_key, log_body)
            except (OSError, HTTPException):
                pass
        raise ModelUnavailable(f"Booking model returned HTTP {error.code}") from None
    except (OSError, HTTPException, ValueError):
        raise ModelUnavailable("Booking model request failed") from None

    try:
        return _assistant_message(json.loads(raw))
    except (KeyError, IndexError, TypeError, ValueError, RecursionError):
        raise ModelUnavailable("Invalid booking model response") from None
