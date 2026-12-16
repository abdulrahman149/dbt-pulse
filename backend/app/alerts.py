import json
import logging
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from app.security import assert_public_destination, validate_slack_webhook_url

logger = logging.getLogger("dbt_pulse.alerts")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block HTTP redirects to prevent SSRF bypass via open redirects."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(
            req.full_url,
            code,
            "Redirects are disallowed for webhook requests.",
            headers,
            fp,
        )


def _escape_slack_mrkdwn(text: str, max_len: int = 240) -> str:
    """Escape Slack mrkdwn control characters and truncate safely."""
    cleaned = (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace("`", "'")
    )
    cleaned = " ".join(cleaned.splitlines()).strip()
    if len(cleaned) > max_len:
        return cleaned[: max_len - 1] + "…"
    return cleaned


def _clean_plain_text(text: str, max_len: int = 100) -> str:
    cleaned = " ".join(text.splitlines()).strip()
    if len(cleaned) > max_len:
        return cleaned[: max_len - 1] + "…"
    return cleaned


def send_slack_failure_alert(
    webhook_url: str,
    project_name: str,
    run_summary: dict,
    failed_nodes: list[dict],
) -> None:
    """Send a Slack Block Kit alert when a dbt run has failures."""
    if not webhook_url or not failed_nodes:
        return

    try:
        safe_url = validate_slack_webhook_url(webhook_url)
        if not safe_url:
            return
        parsed = urlsplit(safe_url)
        assert_public_destination(parsed.hostname or "", parsed.port or 443)
    except ValueError as exc:
        logger.warning("Blocked unsafe Slack webhook URL: %s", exc)
        return

    lines = []
    for node in failed_nodes[:5]:
        raw_msg = (node.get("message") or "").strip()
        first_line = raw_msg.splitlines()[0] if raw_msg else "No error message"
        safe_uid = _escape_slack_mrkdwn(str(node.get("unique_id") or "unknown"), max_len=120)
        safe_msg = _escape_slack_mrkdwn(first_line, max_len=200)
        lines.append(f"• `{safe_uid}` — _{safe_msg}_")

    if len(failed_nodes) > 5:
        lines.append(f"_...and {len(failed_nodes) - 5} more failed nodes._")

    safe_project = _clean_plain_text(str(project_name or "unknown"), max_len=90)
    safe_cmd = _escape_slack_mrkdwn(str(run_summary.get("command") or "run"), max_len=60)
    safe_inv = _escape_slack_mrkdwn(str(run_summary.get("invocation_id") or "unknown"), max_len=80)
    elapsed = run_summary.get("elapsed_time")
    duration_str = f"{float(elapsed):.2f}s" if isinstance(elapsed, (int, float)) else "0.00s"

    payload = {
        "blocks": [
            {
                "type": "header",
                "text": {
                    "type": "plain_text",
                    "text": f"🚨 dbt-pulse: {safe_project} run failed",
                },
            },
            {
                "type": "section",
                "fields": [
                    {"type": "mrkdwn", "text": f"*Command:*\n`dbt {safe_cmd}`"},
                    {"type": "mrkdwn", "text": f"*Failed Nodes:*\n{len(failed_nodes)}"},
                    {"type": "mrkdwn", "text": f"*Invocation:*\n`{safe_inv}`"},
                    {"type": "mrkdwn", "text": f"*Duration:*\n{duration_str}"},
                ],
            },
            {
                "type": "section",
                "text": {
                    "type": "mrkdwn",
                    "text": "*Failures:*\n" + "\n".join(lines),
                },
            },
        ]
    }

    req = urllib.request.Request(
        safe_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    opener = urllib.request.build_opener(_NoRedirectHandler())
    try:
        with opener.open(req, timeout=5):
            pass
    except Exception as exc:
        # Never block ingestion if Slack is unreachable
        logger.warning("Slack webhook delivery failed: %s", exc)
