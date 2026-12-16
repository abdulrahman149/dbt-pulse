# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately via GitHub's **Private Vulnerability Reporting** (Security tab -> *Report a vulnerability*) or contact the maintainers directly. Please include:

- A clear description of the issue and its impact
- Steps to reproduce or a proof-of-concept
- Affected file paths or endpoints

We will acknowledge your report within 72 hours and work with you on a coordinated fix.

## Deployment Security Checklist

When self-hosting `dbt-pulse` in production:

1. **Always terminate TLS (HTTPS)** in front of both the backend API and frontend, and set `ENABLE_HSTS=true`.
2. **Use separate API keys:** Provide the `dbtp_...` ingest key only to CI/CD secrets and share only `dbtp_ro_...` read-only keys with dashboard viewers.
3. **Keep `ADMIN_API_KEY` private:** Generate a high-entropy secret (`openssl rand -hex 32`) and restrict admin API access to trusted networks.
4. **Set `API_KEY_PEPPER`** before creating projects to enable server-side HMAC-SHA256 key hashing.
5. **Configure `CORS_ORIGINS`** strictly to your frontend origin(s) and keep `ENABLE_DOCS=false`.
6. **Rotate keys immediately** via `POST /v1/projects/{project_id}/rotate-keys` if a key is ever exposed in CI logs.
