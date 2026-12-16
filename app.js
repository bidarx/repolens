(() => {
  "use strict";

  const API_BASE = "https://api.github.com";
  const CACHE_TTL_MS = 120_000; // 2 minutes in-memory cache to protect rate limit
  const LANG_PALETTE = [
    "#22c55e",
    "#4ade80",
    "#10b981",
    "#86efac",
    "#14b8a6",
    "#84cc16",
    "#38bdf8",
    "#a3e635",
  ];

  const $ = (id) => document.getElementById(id);
  const cache = new Map();
  let activeRun = 0;
  let lastSnapshot = null;

  function el(tag, text, parent, className) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null && text !== "") {
      node.textContent = String(text);
    }
    if (className) {
      node.className = className;
    }
    if (parent) {
      parent.appendChild(node);
    }
    return node;
  }

  function normalizeRepoInput(raw) {
    let cleaned = raw.trim();
    cleaned = cleaned.replace(/[?#].*$/, "");
    cleaned = cleaned.replace(/^https?:\/\/(www\.)?github\.com\//i, "");
    cleaned = cleaned.replace(/^github\.com\//i, "");
    cleaned = cleaned.replace(/\.git$/i, "");
    cleaned = cleaned.replace(/^\/+|\/+$/g, "");
    const parts = cleaned.split("/").filter(Boolean);
    if (parts.length < 2) {
      return null;
    }
    const owner = parts[0];
    const repo = parts[1];
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
      return null;
    }
    return { owner, repo, slug: `${owner}/${repo}` };
  }

  function formatNumber(n) {
    if (typeof n !== "number" || Number.isNaN(n)) return "—";
    return n.toLocaleString("en-US");
  }

  function formatSizeKB(kb) {
    if (typeof kb !== "number") return "—";
    if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
    return `${kb.toLocaleString("en-US")} KB`;
  }

  function formatDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function formatRelative(iso) {
    if (!iso) return "—";
    const diffSec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
    if (Number.isNaN(diffSec)) return "—";
    if (diffSec < 60) return "just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    const days = Math.floor(diffSec / 86400);
    if (days < 30) return `${days}d ago`;
    return formatDate(iso);
  }

  function formatResetTime(epochSec) {
    if (!epochSec) return "";
    const resetDate = new Date(Number(epochSec) * 1000);
    if (Number.isNaN(resetDate.getTime())) return "";
    const mins = Math.max(1, Math.ceil((resetDate.getTime() - Date.now()) / 60000));
    return `resets in ~${mins}m (${resetDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})`;
  }

  function updateRatePill(rate) {
    if (!rate || rate.remaining === null) return;
    const badge = $("rateBadge");
    const txt = $("rateText");
    const rem = Number(rate.remaining);
    const lim = rate.limit ? Number(rate.limit) : null;
    badge.classList.remove("low", "empty");
    if (rem === 0) {
      badge.classList.add("empty");
    } else if (rem <= 10) {
      badge.classList.add("low");
    }
    const resetNote = rem <= 10 && rate.reset ? ` · ${formatResetTime(rate.reset)}` : "";
    txt.textContent = lim ? `API: ${rem}/${lim} left${resetNote}` : `API: ${rem} left${resetNote}`;
  }

  function setStatus(message, kind = "") {
    const bar = $("statusBar");
    bar.className = "status-bar" + (kind ? ` ${kind}` : "");
    bar.textContent = message;
  }

  async function githubGet(endpoint, token) {
    const cacheKey = `${token ? "auth" : "anon"}:${endpoint}`;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return { data: hit.data, rate: hit.rate, cached: true };
    }

    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    let resp;
    try {
      resp = await fetch(`${API_BASE}${endpoint}`, { headers });
    } catch {
      throw new Error("Network error: could not reach api.github.com. Check your internet connection.");
    }

    const rate = {
      remaining: resp.headers.get("x-ratelimit-remaining"),
      limit: resp.headers.get("x-ratelimit-limit"),
      reset: resp.headers.get("x-ratelimit-reset"),
    };
    updateRatePill(rate);

    if (!resp.ok) {
      let apiMsg = "";
      try {
        const errJson = await resp.json();
        apiMsg = errJson && errJson.message ? errJson.message : "";
      } catch {
        apiMsg = "";
      }

      if (resp.status === 404) {
        throw new Error("Repository not found or private (HTTP 404). RepoLens inspects public repositories.");
      }
      if (resp.status === 401) {
        throw new Error("Authentication failed (HTTP 401). Clear or verify your personal access token.");
      }
      if (resp.status === 403 && rate.remaining === "0") {
        const when = formatResetTime(rate.reset);
        throw new Error(
          `GitHub API rate limit exceeded (HTTP 403, ${when || "try again later"}). You can optionally provide a personal access token above to raise the limit to 5,000 req/hr.`
        );
      }
      if (resp.status === 403 || resp.status === 429) {
        throw new Error(`GitHub API request throttled (HTTP ${resp.status}): ${apiMsg || "rate limit reached."}`);
      }
      throw new Error(`GitHub API error (HTTP ${resp.status}): ${apiMsg || resp.statusText}`);
    }

    const data = await resp.json();
    cache.set(cacheKey, { data, rate, ts: Date.now() });
    return { data, rate, cached: false };
  }

  function renderDashboard(bundle) {
    const { repo, languages, commits, pulls, releases, community } = bundle;
    const dash = $("dashboard");
    dash.replaceChildren();
    dash.classList.remove("hidden");

    // 1. Repository Header Panel
    const headPanel = el("section", "", dash, "panel");
    const header = el("div", "", headPanel, "repo-header");
    const ident = el("div", "", header, "repo-identity");

    if (repo.owner && repo.owner.avatar_url) {
      const img = el("img", "", ident, "avatar");
      img.src = repo.owner.avatar_url;
      img.alt = `${repo.owner.login} avatar`;
      img.loading = "lazy";
    }

    const titleWrap = el("div", "", ident);
    const h2 = el("h2", "", titleWrap, "repo-title");
    const repoLink = el("a", repo.full_name, h2);
    repoLink.href = repo.html_url;
    repoLink.target = "_blank";
    repoLink.rel = "noopener noreferrer";
    el("p", repo.description || "No repository description provided.", titleWrap, "repo-desc");

    const actions = el("div", "", header, "repo-actions");
    const openBtn = el("a", "Open on GitHub", actions, "btn-secondary");
    openBtn.href = repo.html_url;
    openBtn.target = "_blank";
    openBtn.rel = "noopener noreferrer";

    if (repo.homepage) {
      const homeUrl = /^https?:\/\//i.test(repo.homepage) ? repo.homepage : `https://${repo.homepage}`;
      const homeBtn = el("a", "Website", actions, "btn-secondary");
      homeBtn.href = homeUrl;
      homeBtn.target = "_blank";
      homeBtn.rel = "noopener noreferrer";
    }

    const exportBtn = el("button", "Export JSON", actions, "btn-secondary");
    exportBtn.type = "button";
    exportBtn.onclick = () => {
      if (!lastSnapshot) return;
      const blob = new Blob([JSON.stringify(lastSnapshot, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${repo.name}-repolens.json`;
      a.click();
      URL.revokeObjectURL(url);
    };

    if (Array.isArray(repo.topics) && repo.topics.length > 0) {
      const topicRow = el("div", "", headPanel, "topics");
      for (const t of repo.topics) {
        el("span", t, topicRow, "topic");
      }
    }

    // 2. KPI Metrics Grid
    const kpiGrid = el("div", "", dash, "kpi-grid");
    const latestRel = releases.status === "fulfilled" && releases.value.data.length > 0 ? releases.value.data[0] : null;
    const kpis = [
      ["Stars", formatNumber(repo.stargazers_count), "Stargazers"],
      ["Forks", formatNumber(repo.forks_count), "Public forks"],
      ["Open Issues", formatNumber(repo.open_issues_count), "Issues + open PRs"],
      ["Watchers", formatNumber(repo.subscribers_count), "Active subscribers"],
      ["Latest Release", latestRel ? latestRel.tag_name : "None", latestRel ? formatDate(latestRel.published_at) : "No tagged releases"],
    ];
    for (const [label, value, sub] of kpis) {
      const card = el("div", "", kpiGrid, "kpi");
      el("div", label, card, "kpi-label");
      el("div", value, card, "kpi-value");
      el("div", sub, card, "kpi-sub");
    }

    // 3. Repository Metadata + Community Health
    const metaTwo = el("div", "", dash, "two-col");

    const metaPanel = el("section", "", metaTwo, "panel");
    el("h3", "Repository Metadata", metaPanel);
    const metaList = el("div", "", metaPanel, "meta-list");
    const metaEntries = [
      ["Default Branch", repo.default_branch || "—"],
      ["License", repo.license && repo.license.spdx_id && repo.license.spdx_id !== "NOASSERTION" ? repo.license.spdx_id : "Not specified"],
      ["Primary Language", repo.language || "—"],
      ["Repository Size", formatSizeKB(repo.size)],
      ["Last Push", formatRelative(repo.pushed_at)],
      ["Created", formatDate(repo.created_at)],
      ["Archived", repo.archived ? "Yes (Read-only)" : "No"],
      ["Issues Enabled", repo.has_issues ? "Yes" : "No"],
    ];
    for (const [k, v] of metaEntries) {
      const item = el("div", "", metaList, "meta-item");
      el("div", k, item, "meta-k");
      el("div", v, item, "meta-v");
    }

    const healthPanel = el("section", "", metaTwo, "panel");
    el("h3", "Open-Source Community Signals", healthPanel);
    if (community.status === "fulfilled" && community.value.data) {
      const cp = community.value.data;
      const files = cp.files || {};
      const score = typeof cp.health_percentage === "number" ? `${cp.health_percentage}%` : "—";
      el("p", `GitHub community profile completeness: ${score}`, healthPanel, "repo-desc");
      const hGrid = el("div", "", healthPanel, "health-grid");
      hGrid.style.marginTop = "12px";
      const checks = [
        ["Description", Boolean(cp.description)],
        ["README", Boolean(files.readme)],
        ["License", Boolean(files.license)],
        ["Contributing", Boolean(files.contributing)],
        ["Code of Conduct", Boolean(files.code_of_conduct)],
        ["Issue Template", Boolean(files.issue_template)],
      ];
      for (const [label, ok] of checks) {
        const row = el("div", "", hGrid, "health-item");
        el("span", label, row);
        el("span", ok ? "YES" : "NO", row, `health-badge ${ok ? "yes" : "no"}`);
      }
    } else {
      el("p", "Community profile metrics are unavailable for this repository.", healthPanel, "empty-note");
    }

    // 4. Language Breakdown + Latest Releases
    const langRelTwo = el("div", "", dash, "two-col");

    const langPanel = el("section", "", langRelTwo, "panel");
    el("h3", "Language Breakdown", langPanel);
    if (languages.status === "fulfilled") {
      const entries = Object.entries(languages.value.data).sort((a, b) => b[1] - a[1]);
      const totalBytes = entries.reduce((sum, [, bytes]) => sum + bytes, 0);
      if (totalBytes > 0) {
        const bar = el("div", "", langPanel, "lang-bar");
        const list = el("div", "", langPanel, "lang-list");
        entries.slice(0, 8).forEach(([langName, bytes], idx) => {
          const pct = (100 * bytes) / totalBytes;
          const color = LANG_PALETTE[idx % LANG_PALETTE.length];
          const seg = el("div", "", bar);
          seg.style.width = `${pct.toFixed(2)}%`;
          seg.style.background = color;
          seg.title = `${langName}: ${pct.toFixed(1)}%`;

          const row = el("div", "", list, "lang-row");
          const left = el("span", "", row, "lang-left");
          const swatch = el("span", "", left, "lang-swatch");
          swatch.style.background = color;
          el("span", langName, left);
          el("span", `${pct.toFixed(1)}% (${formatSizeKB(Math.max(1, Math.round(bytes / 1024)))})`, row, "lang-pct");
        });
      } else {
        el("p", "No language bytes reported by GitHub.", langPanel, "empty-note");
      }
    } else {
      el("p", languages.reason.message, langPanel, "empty-note");
    }

    const relPanel = el("section", "", langRelTwo, "panel");
    el("h3", "Recent Releases", relPanel);
    if (releases.status === "fulfilled") {
      const relList = releases.value.data;
      if (relList.length > 0) {
        const ul = el("ul", "", relPanel, "feed");
        for (const r of relList) {
          const li = el("li", "", ul, "feed-item");
          const a = el("a", `${r.tag_name}${r.name && r.name !== r.tag_name ? " — " + r.name : ""}`, li, "feed-title");
          a.href = r.html_url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          const assetCount = Array.isArray(r.assets) ? r.assets.length : 0;
          el("div", `Published ${formatDate(r.published_at)} · ${assetCount} asset(s)`, li, "feed-meta");
        }
      } else {
        el("p", "No published releases found.", relPanel, "empty-note");
      }
    } else {
      el("p", releases.reason.message, relPanel, "empty-note");
    }

    // 5. Recent Commits + Recent Open Pull Requests
    const feedTwo = el("div", "", dash, "two-col");

    const commitPanel = el("section", "", feedTwo, "panel");
    el("h3", "Recent Commits", commitPanel);
    if (commits.status === "fulfilled") {
      const items = commits.value.data;
      if (items.length > 0) {
        const ul = el("ul", "", commitPanel, "feed");
        for (const c of items) {
          const li = el("li", "", ul, "feed-item");
          const msg = (c.commit && c.commit.message ? c.commit.message.split("\n")[0] : "(no commit message)");
          const a = el("a", msg, li, "feed-title");
          a.href = c.html_url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          const author = (c.author && c.author.login) || (c.commit && c.commit.author && c.commit.author.name) || "unknown";
          const when = c.commit && c.commit.author ? formatRelative(c.commit.author.date) : "—";
          el("div", `${c.sha.slice(0, 7)} · ${author} · ${when}`, li, "feed-meta");
        }
      } else {
        el("p", "No commits found.", commitPanel, "empty-note");
      }
    } else {
      el("p", commits.reason.message, commitPanel, "empty-note");
    }

    const prPanel = el("section", "", feedTwo, "panel");
    el("h3", "Open Pull Requests", prPanel);
    if (pulls.status === "fulfilled") {
      const items = pulls.value.data;
      if (items.length > 0) {
        const ul = el("ul", "", prPanel, "feed");
        for (const pr of items) {
          const li = el("li", "", ul, "feed-item");
          const a = el("a", `#${pr.number} · ${pr.title}`, li, "feed-title");
          a.href = pr.html_url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          const user = pr.user ? pr.user.login : "unknown";
          const draftTag = pr.draft ? " · draft" : "";
          el("div", `${user} · updated ${formatRelative(pr.updated_at)}${draftTag}`, li, "feed-meta");
        }
      } else {
        el("p", "No open pull requests.", prPanel, "empty-note");
      }
    } else {
      el("p", pulls.reason.message, prPanel, "empty-note");
    }
  }

  async function analyzeRepository(rawInput) {
    const parsed = normalizeRepoInput(rawInput);
    const dash = $("dashboard");
    if (!parsed) {
      dash.classList.add("hidden");
      setStatus("Enter a valid public GitHub repository as owner/repository or a github.com URL.", "error");
      return;
    }

    const runId = ++activeRun;
    const btn = $("analyzeBtn");
    const token = $("tokenInput").value.trim();
    const encodedPath = `${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;

    $("repoInput").value = parsed.slug;
    btn.disabled = true;
    btn.textContent = "Loading…";
    setStatus(`Fetching live GitHub REST API data for ${parsed.slug}…`);

    // Update URL query param cleanly without reloading
    try {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set("repo", parsed.slug);
      window.history.replaceState(null, "", nextUrl.toString());
    } catch {
      // Ignore history API restrictions on file:// URLs
    }

    try {
      const base = await githubGet(`/repos/${encodedPath}`, token);
      if (runId !== activeRun) return;

      const [languages, commits, pulls, releases, community] = await Promise.allSettled([
        githubGet(`/repos/${encodedPath}/languages`, token),
        githubGet(`/repos/${encodedPath}/commits?per_page=5`, token),
        githubGet(`/repos/${encodedPath}/pulls?state=open&per_page=5`, token),
        githubGet(`/repos/${encodedPath}/releases?per_page=5`, token),
        githubGet(`/repos/${encodedPath}/community/profile`, token),
      ]);
      if (runId !== activeRun) return;

      lastSnapshot = {
        fetched_at: new Date().toISOString(),
        repository: base.data.full_name,
        stars: base.data.stargazers_count,
        forks: base.data.forks_count,
        open_issues: base.data.open_issues_count,
        watchers: base.data.subscribers_count,
        default_branch: base.data.default_branch,
        license: base.data.license ? base.data.license.spdx_id : null,
        languages: languages.status === "fulfilled" ? languages.value.data : null,
        latest_release:
          releases.status === "fulfilled" && releases.value.data.length > 0
            ? releases.value.data[0].tag_name
            : null,
      };

      renderDashboard({
        repo: base.data,
        languages,
        commits,
        pulls,
        releases,
        community,
      });

      const cacheNote = base.cached ? " (cached 2m)" : "";
      setStatus(`Live data loaded for ${base.data.full_name}${cacheNote}.`, "ok");
    } catch (err) {
      if (runId !== activeRun) return;
      dash.classList.add("hidden");
      setStatus(err instanceof Error ? err.message : "Unexpected error fetching repository data.", "error");
    } finally {
      if (runId === activeRun) {
        btn.disabled = false;
        btn.textContent = "Analyze";
      }
    }
  }

  // Event wiring
  $("searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    analyzeRepository($("repoInput").value);
  });

  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const target = chip.getAttribute("data-repo");
      if (target) {
        $("repoInput").value = target;
        analyzeRepository(target);
      }
    });
  });

  $("tokenInput").addEventListener("change", () => {
    cache.clear();
  });

  $("clearTokenBtn").addEventListener("click", () => {
    $("tokenInput").value = "";
    cache.clear();
    setStatus("Session token cleared from memory.");
  });

  // Auto-load from ?repo= query param or default example on initial visit
  const params = new URLSearchParams(window.location.search);
  const initialRepo = params.get("repo") || $("repoInput").value;
  if (initialRepo) {
    $("repoInput").value = initialRepo;
    analyzeRepository(initialRepo);
  }
})();
