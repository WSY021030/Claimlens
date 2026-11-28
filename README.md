# ClaimLens

ClaimLens is a locally hosted research-paper reading and analysis application. The repository contains the integrated Python backend and React/Vite frontend. Only runtime source code is committed; local maintenance CLIs are omitted.

## Requirements

- Python 3.11+ and `uv`
- Node.js 22+ and npm
- An OpenAI API key to run model-backed analysis

## Start the backend

```powershell
cd backend
uv sync
uv run python -m app.reader_server --port 8010
```

## Start the frontend

In a second terminal:

```powershell
cd frontend
npm ci
npm run dev
```

Open <http://localhost:5173>.

Set `OPENAI_API_KEY` in your local environment terminal with command "$env:OPENAI_API_KEY =" before using model-backed functionality. Do not commit API keys or `.env` files.

## Data policy

No paper HTML uploads, associated `_files` resources, standardized papers, generated Claims/Evidence/Mappings, task runs, caches, local logs, or patch/install scripts are included in this repository. These are created locally when you use the application.

The old frontend `mockAnalysis.js` fixture is not published. The release staging process removes its obsolete imports from the staged copies of `App.jsx` and `LandingPage.jsx` without editing the working directory.

The development API server and Vite proxy are intended for local use; do not expose them publicly without adding authentication and appropriate deployment security controls.
