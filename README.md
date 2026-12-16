# RepoLens

> A dependency-free browser analytics dashboard for public GitHub repositories powered directly by the GitHub REST API.

**Live Site:** https://bidarx.github.io/repolens/

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e.svg)](LICENSE)
[![Deploy to GitHub Pages](https://github.com/bidarx/repolens/actions/workflows/pages.yml/badge.svg)](https://github.com/bidarx/repolens/actions/workflows/pages.yml)

---

## Overview

**RepoLens** is a lightweight, static web application built with vanilla HTML, CSS, and JavaScript. Enter any public repository (`owner/repository` or full GitHub URL) to inspect live metadata, language distribution, community health signals, recent releases, recent commits, and open pull requests directly from `https://api.github.com`.

## Features

- **Live GitHub REST API Integration:** Queries `/repos/{owner}/{repo}`, `/languages`, `/commits`, `/pulls`, `/releases`, and `/community/profile` using `X-GitHub-Api-Version: 2022-11-28`.
- **Rate-Limit Awareness & In-Memory Caching:** Displays real-time `x-ratelimit-remaining` / `x-ratelimit-limit` status, reset countdown on HTTP 403/429 throttling, and caches responses for 2 minutes in memory to conserve API quota.
- **Optional Session-Only Token Support:** Unauthenticated usage works out of the box (60 requests/hour per IP). Developers may optionally enter a Personal Access Token in memory for 5,000 requests/hour—tokens are never stored in `localStorage`, cookies, or source code.
- **Shareable URLs & JSON Export:** Supports `?repo=owner/name` deep links and one-click JSON summary export.
- **Responsive Dark Analytics UI:** High-contrast black and green interface designed for both desktop and mobile viewports with zero external frameworks or tracking scripts.

## Local Usage

No build step or package installation is required:

```bash
git clone https://github.com/bidarx/repolens.git
cd repolens
# Open index.html directly in your browser, or serve locally:
python -m http.server 8000
```

## Security & Privacy Model

- Runs 100% client-side in the browser; no backend server and no analytics/telemetry.
- Only accesses public GitHub repository endpoints unless the user supplies a session-only token.
- All rendered repository strings use `textContent` (no unsanitized `innerHTML`) to prevent XSS from untrusted repository names, descriptions, or commit messages.

## Known Limitations

- Private repositories cannot be inspected without supplying a Personal Access Token that has read access.
- GitHub's `/community/profile` endpoint is only available for public non-fork repositories; RepoLens degrades gracefully when unavailable.

## License

MIT License — see [LICENSE](LICENSE).
