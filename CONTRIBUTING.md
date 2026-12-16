# Contributing to dbt-pulse

Thank you for your interest in contributing to **dbt-pulse**!

## Development Setup

1. Start PostgreSQL locally:
   ```bash
   POSTGRES_PASSWORD=localdev docker compose up -d db
   ```
2. Set up the backend virtualenv:
   ```bash
   cd backend
   python -m venv .venv
   # Activate venv, then:
   pip install -r requirements.txt
   ```
3. Set up the frontend:
   ```bash
   cd frontend
   npm ci
   ```

## Running Checks Before Opening a PR

### Backend Tests
```bash
python -m unittest backend/test_security.py -v
```

### Frontend Lint & Build
```bash
cd frontend
npm run lint
npm run build
```

## Guidelines

- Keep pull requests focused and small.
- Add or update unit tests for any backend parser, API, or security changes.
- Never commit `.env` files, real API keys, or real Slack webhook URLs.
