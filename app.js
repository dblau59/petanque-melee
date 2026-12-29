const STORAGE_KEY = "melee_petanque_gh_v3";
const BACKUPS_KEY = "melee_petanque_gh_backups_v3";
const PUBLIC_DATA_URL = "./data/club-public.json";
const LOCAL_ADMIN_CODE = "1234";
const MAX_BACKUPS = 30;

// Stockage gratuit en ligne (sans repasser par GitHub à chaque score)
const JSONBIN_BIN_ID = "6b339f7d20bef432c74ba290";
const JSONBIN_MASTER_KEY = "$2a$10$r3qc5VFCocsSCsNYYsk1d.qSp3p4/1LkyP4Nr.NcEH/ndUoibFkOa";
const JSONBIN_URL = JSONBIN_BIN_ID !== "TON_BIN_ID"
  ? `https://api.jsonbin.io/v3/b/${JSONBIN_BIN_ID}`
  : "";

const defaultState = () => ({
  activeTab: "challenge",
  updatedAt: null,
  clubMembers: [
    { id: "m_1", name: "Jean" },
    { id: "m_2", name: "Marc" },
    { id: "m_3", name: "Luc" },
    { id: "m_4", name: "Paul" },
    { id: "m_5", name: "Sophie" },
    { id: "m_6", name: "Claire" },
    { id: "m_7", name: "Antoine" },
    { id: "m_8", name: "Michel" }
  ],
  challengeAdjustments: {},
  challengeEvents: [
    {
      id: "ch_1",
      date: "2026-04-18",
      title: "Challenge Mêlée #1",
      mode: "melee",
      roundsCount: 3,
      participantIds: [],
      rounds: [],
      conflicts: { teammates: 0, opponents: 0 },
      importedToFinal: false,
      importedStandings: []
    }
  ],
  activeChallengeId: "ch_1",
  championshipDates: [
    { id: "cp_1", date: "2026-04-12", label: "Journée 1", teams: [] }
  ],
  activeChampionshipId: "cp_1",
  contests: [
    { id: "ct_1", date: "2026-04-25", title: "Concours du samedi", format: "melee" }
  ]
});

let state = loadLocalState();
let draftTeamMemberIds = [];
let isAdminUnlocked = false;
let lastAutoBackupAt = 0;
let publishTimer = null;
const PUBLIC_RELOAD_COOLDOWN_MS = 60000;
let lastPublicLoadAt = 0;

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeState(rawObj) {
  const d = defaultState();
  const p = rawObj && typeof rawObj === "object" ? rawObj : {};
  const championshipDates = Array.isArray(p.championshipDates)
    ? p.championshipDates.map(cp => ({
        id: cp.id || uid("cp"),
        date: cp.date || "",
        label: cp.label || "Journée",
        teams: Array.isArray(cp.teams)
          ? cp.teams
          : (Array.isArray(cp.participantIds) && cp.participantIds.length
              ? [{ id: uid("tm"), name: "Équipe 1", memberIds: cp.participantIds.slice(0, 3) }]
              : [])
      }))
    : d.championshipDates;

  return {
    ...d,
    ...p,
    updatedAt: p.updatedAt || null,
    clubMembers: Array.isArray(p.clubMembers) ? p.clubMembers : d.clubMembers,
    challengeAdjustments: p.challengeAdjustments && typeof p.challengeAdjustments === "object" ? p.challengeAdjustments : {},
    challengeEvents: Array.isArray(p.challengeEvents) ? p.challengeEvents : d.challengeEvents,
    championshipDates,
    contests: Array.isArray(p.contests) ? p.contests : d.contests
  };
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return normalizeState(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

function loadBackups() {
  try {
    const raw = localStorage.getItem(BACKUPS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBackups(list) {
  try { localStorage.setItem(BACKUPS_KEY, JSON.stringify(list.slice(0, MAX_BACKUPS))); } catch {}
}

function setSyncStatus(text) {
  const el = document.getElementById("syncStatus");
  if (el) el.textContent = text;
}

function setBackupAuthMessage(text, status = "") {
  const el = document.getElementById("backupAuthStatus");
  if (!el) return;
  el.textContent = text;
  el.className = status ? `auth-status ${status}` : "muted";
}

function applyViewerModeUI() {
  document.body.classList.toggle("viewer-mode", !isAdminUnlocked);
  const statusEl = document.getElementById("adminModeStatus");
  const toggleBtn = document.getElementById("toggleViewModeBtn");
  if (statusEl) {
    statusEl.textContent = isAdminUnlocked ? "Mode organisateur (édition)" : "Lecture seule";
    statusEl.className = `auth-status ${isAdminUnlocked ? "ok" : "err"}`;
  }
  if (toggleBtn) {
    toggleBtn.textContent = isAdminUnlocked ? "Mode visiteur" : "Mode admin (code)";
  }
  if (!isAdminUnlocked) {
    document.getElementById("backupDrawer").hidden = true;
  }
}

function buildPublicPayloadObj() {
  return {
    updatedAt: state.updatedAt || new Date().toISOString(),
    state
  };
}

function buildPublicJsonPayload() {
  return JSON.stringify(buildPublicPayloadObj(), null, 2);
}

function downloadPublicJson() {
  const blob = new Blob([buildPublicJsonPayload()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "club-public.json";
  a.click();
  URL.revokeObjectURL(url);
}

async function copyPublicJsonToClipboard() {
  const text = buildPublicJsonPayload();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function createBackup(type = "manual") {
  const backups = loadBackups();
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const entry = {
    id: uid("bk"),
    file: `backup_${stamp}_${type}.json`,
    createdAt: now.toLocaleString("fr-FR"),
    type,
    state: JSON.parse(JSON.stringify(state))
  };
  backups.unshift(entry);
  saveBackups(backups);
  return entry;
}

function hasRemoteBin() {
  return Boolean(JSONBIN_URL && JSONBIN_MASTER_KEY && JSONBIN_MASTER_KEY !== "TA_CLE_API");
}

async function publishRemoteState(force = false) {
  if (!hasRemoteBin()) return false;
  if (!isAdminUnlocked && !force) return false;
  try {
    setSyncStatus("Publication en direct en cours...");
    const res = await fetch(JSONBIN_URL, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Master-Key": JSONBIN_MASTER_KEY
      },
      body: JSON.stringify(buildPublicPayloadObj())
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    setSyncStatus(`En ligne (JSONBin) : publié à ${new Date().toLocaleTimeString("fr-FR")}`);
    return true;
  } catch {
    setSyncStatus("Hors ligne : enregistré en local (publication à réessayer)");
    return false;
  }
}

function scheduleRemotePublish() {
  if (!hasRemoteBin() || !isAdminUnlocked) return;
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishRemoteState(false);
  }, 400);
}

function saveState(opts = {}) {
  state.updatedAt = new Date().toISOString();
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}

  if (isAdminUnlocked && opts.autoBackup !== false) {
    const now = Date.now();
    if (now - lastAutoBackupAt > 15000) {
      createBackup("auto");
      lastAutoBackupAt = now;
    }
  }

  render();
  if (opts.publish !== false && hasRemoteBin() && isAdminUnlocked) {
    scheduleRemotePublish();
  } else {
    setSyncStatus(`Local à jour (${new Date(state.updatedAt).toLocaleTimeString("fr-FR")})`);
  }
}

function applyIncomingPayload(raw) {
  const record = raw && typeof raw === "object" && raw.record ? raw.record : raw;
  const docState = record && typeof record === "object" && record.state ? record.state : record;
  if (!docState || typeof docState !== "object") return false;
  const keepTab = state.activeTab;
  state = normalizeState(docState);
  state.activeTab = keepTab;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
  render();
  return true;
}

async function loadPublicJson(showMessage = false, force = false) {
  const now = Date.now();
  if (!force && lastPublicLoadAt && (now - lastPublicLoadAt) < PUBLIC_RELOAD_COOLDOWN_MS) {
    const remainingSec = Math.ceil((PUBLIC_RELOAD_COOLDOWN_MS - (now - lastPublicLoadAt)) / 1000);
    setSyncStatus(`Cache récent : prochain contrôle auto dans ${remainingSec} s`);
    return;
  }

  if (hasRemoteBin()) {
    try {
      const res = await fetch(`${JSONBIN_URL}/latest?t=${Date.now()}`, {
        cache: "no-store",
        headers: { "X-Master-Key": JSONBIN_MASTER_KEY }
      });
      if (res.ok) {
        const raw = await res.json();
        if (applyIncomingPayload(raw)) {
          lastPublicLoadAt = Date.now();
          const stamp = state.updatedAt ? ` (${new Date(state.updatedAt).toLocaleString("fr-FR")})` : "";
          setSyncStatus(`En ligne (JSONBin) : à jour${stamp}`);
          if (showMessage) alert("Données en ligne rechargées.");
          return;
        }
      }
    } catch {
      // Repli vers le JSON GitHub si JSONBin est inaccessible
    }
  }

  try {
    const res = await fetch(`${PUBLIC_DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      setSyncStatus("Mode GitHub Pages : pas de data/club-public.json (cache local)");
      return;
    }
    const raw = await res.json();
    if (applyIncomingPayload(raw)) {
      lastPublicLoadAt = Date.now();
      const stamp = state.updatedAt ? ` (${new Date(state.updatedAt).toLocaleString("fr-FR")})` : "";
      setSyncStatus(`Mode GitHub Pages : données publiées à jour${stamp}`);
      if (showMessage) alert("Données publiques rechargées.");
    }
  } catch {
    setSyncStatus("Mode GitHub Pages : stockage local (appareil)");
    if (showMessage) alert("Impossible de charger les données distantes.");
  }
}
    } catch {
      // Repli vers le JSON GitHub si JSONBin est inaccessible
    }
  }

  try {
    const res = await fetch(`${PUBLIC_DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      setSyncStatus("Mode GitHub Pages : pas de data/club-public.json (cache local)");
      return;
    }
    const raw = await res.json();
    if (applyIncomingPayload(raw)) {
      const stamp = state.updatedAt ? ` (${new Date(state.updatedAt).toLocaleString("fr-FR")})` : "";
      setSyncStatus(`Mode GitHub Pages : données publiées à jour${stamp}`);
      if (showMessage) alert("Données publiques rechargées.");
    }
  } catch {
    setSyncStatus("Mode GitHub Pages : stockage local (appareil)");
    if (showMessage) alert("Impossible de charger les données distantes.");
  }
}

function memberById(id) { return state.clubMembers.find(m => m.id === id); }
function memberName(id) { return memberById(id)?.name || "Joueur inconnu"; }

function playerPalette(id) {
  const str = String(id);
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) % 360;
  return {
    dot: `hsl(${hash}, 68%, 42%)`,
    bg: `hsl(${hash}, 68%, 93%)`,
    border: `hsl(${hash}, 68%, 72%)`,
    ink: `hsl(${hash}, 52%, 22%)`
  };
}

function playerChip(memberId) {
  const c = playerPalette(memberId);
  return `<span class="player-chip" style="--p-dot:${c.dot};--p-bg:${c.bg};--p-border:${c.border};--p-ink:${c.ink};"><span class="player-dot"></span>${escapeHtml(memberName(memberId))}</span>`;
}

function formatLabel(fmt) {
  if (fmt === "1v1") return "1v1";
  if (fmt === "2v2") return "2v2";
  if (fmt === "3v3") return "3v3";
  return "Mêlée";
}

function setActiveTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll(".tab").forEach(btn => {
    const isActive = btn.dataset.tab === tab;
    btn.classList.toggle("active", isActive);
    btn.classList.toggle("secondary", !isActive);
  });
  document.querySelectorAll(".panel").forEach(panel => {
    panel.classList.toggle("active", panel.id === `panel-${tab}`);
  });
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
}

/* ---------------- TIRAGE MÊLÉE (0 EXEMPT, 2v2 -> 2v3 -> 3v3 regroupés) ---------------- */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pairKey(a, b) { return a < b ? `${a}|${b}` : `${b}|${a}`; }

function pairThreesAgainstEachOther(sizes) {
  const fours = [];
  const fives = [];
  const threes = [];

  for (const raw of sizes) {
    const pair = raw.slice().sort((a, b) => a - b);
    const count3 = (pair[0] === 3 ? 1 : 0) + (pair[1] === 3 ? 1 : 0);
    if (count3 === 2) threes.push([3, 3]);
    else if (count3 === 1) fives.push([2, 3]);
    else fours.push([2, 2]);
  }

  while (fives.length >= 2) {
    fives.pop();
    fives.pop();
    threes.push([3, 3]);
    fours.push([2, 2]);
  }

  return [...fours, ...threes, ...fives];
}

function buildMeleeSizes(n) {
  if (n < 4) return { sizes: [], byeCount: 0 };

  for (let fours = Math.floor(n / 4); fours >= 0; fours--) {
    const remAfter4 = n - fours * 4;
    if (remAfter4 % 5 === 0) {
      const fives = remAfter4 / 5;
      const sizes = [
        ...Array.from({ length: fours }, () => [2, 2]),
        ...Array.from({ length: fives }, () => [2, 3])
      ];
      return { sizes: pairThreesAgainstEachOther(sizes), byeCount: 0 };
    }
  }

  let best = null;
  for (let fours = Math.floor(n / 4); fours >= 0; fours--) {
    for (let fives = 0; fives <= Math.floor((n - fours * 4) / 5); fives++) {
      const rem = n - fours * 4 - fives * 5;
      if (rem < 0 || rem % 6 !== 0) continue;
      const sixes = rem / 6;
      const score = -fours * 100000 + fives * 5000 + sixes * 20000;
      if (!best || score < best.score) best = { score, fours, fives, sixes };
    }
  }

  if (best) {
    const sizes = [
      ...Array.from({ length: best.fours }, () => [2, 2]),
      ...Array.from({ length: best.fives }, () => [2, 3]),
      ...Array.from({ length: best.sixes }, () => [3, 3])
    ];
    return { sizes: pairThreesAgainstEachOther(sizes), byeCount: 0 };
  }

  return { sizes: n >= 5 ? [[2, 3]] : [], byeCount: 0 };
}

function planRound(ids, mode, byeCounts) {
  const n = ids.length;
  if (mode === "1v1") {
    const ord = shuffle(ids).sort((a, b) => byeCounts[a] - byeCounts[b]);
    const byes = n % 2 === 1 ? [ord[0]] : [];
    const act = shuffle(n % 2 === 1 ? ord.slice(1) : ord);
    const matches = [];
    for (let i = 0; i + 1 < act.length; i += 2) matches.push({ teamA: [act[i]], teamB: [act[i + 1]] });
    return { matches, byes };
  }
  if (mode === "2v2" || mode === "3v3") {
    const size = mode === "3v3" ? 3 : 2;
    const groupSize = size * 2;
    const byeCount = n % groupSize;
    const byes = shuffle(ids).sort((a, b) => byeCounts[a] - byeCounts[b]).slice(0, byeCount);
    const byeSet = new Set(byes);
    const pool = shuffle(ids.filter(id => !byeSet.has(id)));
    const matches = [];
    for (let i = 0; i + groupSize <= pool.length; i += groupSize) {
      matches.push({ teamA: pool.slice(i, i + size), teamB: pool.slice(i + size, i + groupSize) });
    }
    return { matches, byes };
  }
  const { sizes } = buildMeleeSizes(n);
  const pool = shuffle(ids);
  const matches = [];
  let cur = 0;
  for (const [sa, sb] of sizes) {
    matches.push({ teamA: pool.slice(cur, cur + sa), teamB: pool.slice(cur + sa, cur + sa + sb) });
    cur += sa + sb;
  }
  return { matches, byes: [] };
}

function getActiveChallenge() {
  return state.challengeEvents.find(e => e.id === state.activeChallengeId) || state.challengeEvents[0] || null;
}

function generateChallengeTournament(attempts = 600) {
  if (!isAdminUnlocked) return;
  const ev = getActiveChallenge();
  if (!ev) return;
  const ids = ev.participantIds.filter(id => Boolean(memberById(id)));
  if (ids.length < 2) { ev.rounds = []; saveState(); return; }
  let best = null;
  for (let a = 0; a < attempts; a++) {
    const mateHist = {}, oppHist = {}, byeCounts = Object.fromEntries(ids.map(id => [id, 0]));
    let mateConflicts = 0, oppConflicts = 0;
    const rounds = [];
    for (let r = 0; r < ev.roundsCount; r++) {
      const { matches: raw, byes } = planRound(ids, ev.mode, byeCounts);
      byes.forEach(id => { byeCounts[id] += 1; });
      const matches = raw.map((rm, idx) => {
        for (const team of [rm.teamA, rm.teamB]) {
          for (let i = 0; i < team.length; i++) for (let j = i + 1; j < team.length; j++) {
            const k = pairKey(team[i], team[j]);
            if (mateHist[k]) mateConflicts += mateHist[k];
            mateHist[k] = (mateHist[k] || 0) + 1;
          }
        }
        for (const x of rm.teamA) for (const y of rm.teamB) {
          const k = pairKey(x, y);
          if (oppHist[k]) oppConflicts += oppHist[k];
          oppHist[k] = (oppHist[k] || 0) + 1;
        }
        return { id: `r${r + 1}_m${idx + 1}`, terrain: 1 + idx * 2, teamA: rm.teamA, teamB: rm.teamB, scoreA: "", scoreB: "", recorded: false };
      });
      rounds.push({ number: r + 1, byes, matches });
    }
    const score = mateConflicts * 10 + oppConflicts;
    if (!best || score < best.score) { best = { score, rounds, conflicts: { teammates: mateConflicts, opponents: oppConflicts } }; if (score === 0) break; }
  }
  ev.rounds = best.rounds;
  ev.conflicts = best.conflicts;
  saveState();
}

function computeChallengeStandings(ev) {
  if (!ev) return [];
  const stats = new Map();
  for (const id of ev.participantIds) {
    if (!memberById(id)) continue;
    stats.set(id, { memberId: id, played: 0, wins: 0, ptsFor: 0, ptsAgainst: 0, byes: 0 });
  }
  for (const r of (ev.rounds || [])) {
    for (const id of (r.byes || [])) {
      const s = stats.get(id);
      if (s) { s.byes++; s.played++; s.wins++; s.ptsFor += 13; s.ptsAgainst += 7; }
    }
    for (const m of (r.matches || [])) {
      if (!m.recorded) continue;
      const sA = Number(m.scoreA), sB = Number(m.scoreB);
      m.teamA.forEach(id => { const s = stats.get(id); if (s) { s.played++; s.ptsFor += sA; s.ptsAgainst += sB; if (sA > sB) s.wins++; } });
      m.teamB.forEach(id => { const s = stats.get(id); if (s) { s.played++; s.ptsFor += sB; s.ptsAgainst += sA; if (sB > sA) s.wins++; } });
    }
  }
  const sorted = Array.from(stats.values()).sort((a, b) =>
    (b.wins - a.wins) || ((b.ptsFor - b.ptsAgainst) - (a.ptsFor - a.ptsAgainst)) || (b.ptsFor - a.ptsFor)
  );
  const n = sorted.length;
  return sorted.map((row, idx) => ({ ...row, rank: idx + 1, points: n - idx }));
}

function getActiveChampionship() {
  return state.championshipDates.find(c => c.id === state.activeChampionshipId) || state.championshipDates[0] || null;
}

/* ---------------- RENDU ---------------- */
function renderClubRoster() {
  const el = document.getElementById("clubRosterList");
  el.innerHTML = state.clubMembers.length
    ? state.clubMembers.map(m => isAdminUnlocked
        ? `
          <div class="roster-card">
            <input type="text" data-rename-member="${m.id}" value="${escapeHtml(m.name)}" />
            <button type="button" class="danger small" data-delete-member="${m.id}">×</button>
          </div>
        `
        : `<div class="roster-card">${playerChip(m.id)}</div>`
      ).join("")
    : `<p class="muted">Aucun joueur enregistré.</p>`;
}

function renderChallenge() {
  const datesEl = document.getElementById("challengeDatesList");
  const sorted = state.challengeEvents.slice().sort((a, b) => b.date.localeCompare(a.date));
  datesEl.innerHTML = sorted.length
    ? sorted.map(ev => `
        <div class="date-item ${ev.id === state.activeChallengeId ? "active" : ""}" data-select-challenge="${ev.id}">
          <div>
            <strong>${escapeHtml(ev.date)}</strong> — ${escapeHtml(ev.title)}<br />
            <span class="badge ${ev.importedToFinal ? "imported" : ""}">${ev.importedToFinal ? "Importé au final" : "Non importé"}</span>
            <span class="muted">${ev.participantIds.length} j.</span>
          </div>
          <button type="button" class="danger small admin-only" data-delete-challenge="${ev.id}">×</button>
        </div>
      `).join("")
    : `<p class="muted">Aucune date de challenge.</p>`;

  const ev = getActiveChallenge();
  const titleEl = document.getElementById("challengeActiveTitle");
  const badgesEl = document.getElementById("challengeStatusBadges");
  const pickerEl = document.getElementById("challengePicker");
  const summaryEl = document.getElementById("challengeSummary");
  const roundsEl = document.getElementById("challengeRoundsContainer");
  const contestRankEl = document.getElementById("challengeContestRankingBody");
  const importedEditorEl = document.getElementById("challengeImportedEditor");

  if (!ev) {
    titleEl.textContent = "Sélectionne une date";
    badgesEl.innerHTML = ""; pickerEl.innerHTML = ""; summaryEl.textContent = "";
    roundsEl.textContent = "Aucune date sélectionnée."; contestRankEl.innerHTML = "";
    importedEditorEl.textContent = "Aucun résultat importé pour cette date.";
  } else {
    state.activeChallengeId = ev.id;
    titleEl.textContent = `${ev.date} — ${ev.title}`;
    badgesEl.innerHTML =
      `<span class="badge">${formatLabel(ev.mode)}</span> ` +
      `<span class="badge ${ev.importedToFinal ? "imported" : ""}">${ev.importedToFinal ? "Résultats importés au classement final" : "Non importé au classement final"}</span>`;
    document.getElementById("challengeModeSelect").value = ev.mode;
    document.getElementById("challengeRoundsSelect").value = String(ev.roundsCount);

    const selectedSet = new Set(ev.participantIds);
    pickerEl.innerHTML = state.clubMembers.map(m => `
      <button type="button" class="pick-chip ${selectedSet.has(m.id) ? "selected" : ""}" data-toggle-challenge-member="${m.id}">${escapeHtml(m.name)}</button>
    `).join("");

    summaryEl.textContent = `${ev.participantIds.length} joueur(s) · Doublons coéquipiers : ${ev.conflicts?.teammates || 0} · Doublons adversaires : ${ev.conflicts?.opponents || 0}`;

    roundsEl.innerHTML = (ev.rounds && ev.rounds.length)
      ? ev.rounds.map((r, rIdx) => `
          <div class="round-block">
            <h3>Partie ${r.number} ${r.byes.length ? `<span class="muted">— Exempt(s) : ${r.byes.map(playerChip).join(" ")}</span>` : ""}</h3>
            ${r.matches.map(m => `
              <div class="match">
                <div class="muted">Terrain ${m.terrain} (${m.teamA.length}v${m.teamB.length}) ${m.recorded ? "(validé)" : ""}</div>
                <div class="teams">
                  <div class="team-list"><strong>A :</strong> ${m.teamA.map(playerChip).join(" ")}</div>
                  <div class="score-box">
                    ${isAdminUnlocked
                      ? `
                        <input id="sA_${m.id}" type="number" min="0" max="13" value="${m.scoreA}" />
                        <span>-</span>
                        <input id="sB_${m.id}" type="number" min="0" max="13" value="${m.scoreB}" />
                        <button type="button" data-validate-round="${rIdx}" data-validate-match="${m.id}">OK</button>
                      `
                      : `<strong>${m.recorded ? `${m.scoreA} - ${m.scoreB}` : "À jouer"}</strong>`
                    }
                  </div>
                  <div class="team-list"><strong>B :</strong> ${m.teamB.map(playerChip).join(" ")}</div>
                </div>
              </div>
            `).join("")}
          </div>
        `).join("")
      : "Aucune partie tirée pour cette date.";

    const standings = computeChallengeStandings(ev);
    contestRankEl.innerHTML = standings.length
      ? standings.map(s => `
          <tr>
            <td>${s.rank}</td><td>${playerChip(s.memberId)}</td><td>${s.played}</td>
            <td>${s.wins}</td><td>${s.ptsFor - s.ptsAgainst}</td><td><strong>${s.points}</strong></td>
          </tr>
        `).join("")
      : `<tr><td colspan="6" class="muted">Aucun joueur inscrit.</td></tr>`;

    if (ev.importedToFinal && Array.isArray(ev.importedStandings) && ev.importedStandings.length) {
      importedEditorEl.innerHTML = `
        <table>
          <thead><tr><th>Joueur</th><th>Rang</th><th>Points importés</th></tr></thead>
          <tbody>
            ${ev.importedStandings.map(row => `
              <tr>
                <td>${playerChip(row.memberId)}</td>
                <td>#${row.rank}</td>
                <td><input class="pts-input" type="number" data-imported-pts="${row.memberId}" value="${row.points}" /></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;
    } else {
      importedEditorEl.textContent = "Aucun résultat importé pour cette date.";
    }
  }

  const totals = new Map();
  for (const item of state.challengeEvents) {
    if (!item.importedToFinal || !Array.isArray(item.importedStandings)) continue;
    for (const row of item.importedStandings) {
      if (!memberById(row.memberId)) continue;
      const cur = totals.get(row.memberId) || { memberId: row.memberId, challengesCount: 0, contestPoints: 0 };
      cur.challengesCount += 1;
      cur.contestPoints += Number(row.points) || 0;
      totals.set(row.memberId, cur);
    }
  }
  for (const [memberId, adj] of Object.entries(state.challengeAdjustments)) {
    if (!memberById(memberId) || !Number(adj)) continue;
    if (!totals.has(memberId)) totals.set(memberId, { memberId, challengesCount: 0, contestPoints: 0 });
  }

  const finalRows = Array.from(totals.values())
    .map(r => {
      const adj = Number(state.challengeAdjustments[r.memberId] || 0);
      return { ...r, adj, total: r.contestPoints + adj };
    })
    .sort((a, b) => b.total - a.total || b.challengesCount - a.challengesCount);

  document.getElementById("challengeFinalBody").innerHTML = finalRows.length
    ? finalRows.map((r, i) => `
        <tr>
          <td>${i + 1}</td><td>${playerChip(r.memberId)}</td><td>${r.challengesCount}</td>
          <td>${r.contestPoints}</td>
          <td class="admin-only"><input class="adj-input" type="number" data-adj-member="${r.memberId}" value="${r.adj}" /></td>
          <td><strong>${r.total}</strong></td>
        </tr>
      `).join("")
    : `<tr><td colspan="6" class="muted">Aucun résultat importé au classement final.</td></tr>`;
}

function renderChampionship() {
  const listEl = document.getElementById("championshipDatesList");
  const sorted = state.championshipDates.slice().sort((a, b) => b.date.localeCompare(a.date));
  listEl.innerHTML = sorted.length
    ? sorted.map(cp => `
        <div class="date-item ${cp.id === state.activeChampionshipId ? "active" : ""}" data-select-championship="${cp.id}">
          <div>
            <strong>${escapeHtml(cp.date)}</strong> — ${escapeHtml(cp.label)}<br />
            <span class="muted">${(cp.teams || []).length} équipe(s)</span>
          </div>
          <button type="button" class="danger small admin-only" data-delete-championship="${cp.id}">×</button>
        </div>
      `).join("")
    : `<p class="muted">Aucune date de championnat.</p>`;

  const cp = getActiveChampionship();
  const titleEl = document.getElementById("championshipActiveTitle");
  const pickerEl = document.getElementById("championshipPicker");
  const teamsEl = document.getElementById("championshipTeamsList");
  const summaryEl = document.getElementById("championshipMembersSummary");

  if (!cp) {
    titleEl.textContent = "Sélectionne une journée";
    pickerEl.innerHTML = ""; teamsEl.innerHTML = ""; summaryEl.innerHTML = "";
    return;
  }
  state.activeChampionshipId = cp.id;
  titleEl.textContent = `${cp.date} — ${cp.label}`;

  const teams = cp.teams || [];
  const registeredIds = Array.from(new Set(teams.flatMap(t => t.memberIds || []).filter(id => Boolean(memberById(id)))));
  const alreadyInTeam = new Set(registeredIds);
  const draftSet = new Set(draftTeamMemberIds);

  pickerEl.innerHTML = state.clubMembers.map(m => {
    const isDraft = draftSet.has(m.id);
    const isAssigned = alreadyInTeam.has(m.id);
    const disabled = !isDraft && (isAssigned || draftTeamMemberIds.length >= 3);
    return `
      <button type="button" class="pick-chip ${isDraft ? "selected" : ""}" data-toggle-draft-member="${m.id}" ${disabled ? "disabled" : ""}>
        ${escapeHtml(m.name)}${isAssigned ? " ✓" : ""}
      </button>
    `;
  }).join("");

  document.getElementById("draftTeamCount").textContent = `${draftTeamMemberIds.length} / 3 joueur(s)`;

  teamsEl.innerHTML = teams.length
    ? teams.map((t, i) => `
        <div class="team-card">
          <div class="team-list">
            <span class="badge">Équipe ${i + 1} (${t.memberIds.length}j)</span>
            <strong>${escapeHtml(t.name)}</strong>
            ${t.memberIds.map(playerChip).join(" ")}
          </div>
          <button type="button" class="danger small admin-only" data-delete-team="${t.id}">Supprimer</button>
        </div>
      `).join("")
    : `<p class="muted">Aucune équipe inscrite pour cette journée.</p>`;

  summaryEl.innerHTML = registeredIds.length
    ? registeredIds.map(playerChip).join(" ")
    : `<span class="muted">Aucun membre inscrit pour l'instant.</span>`;
}

function renderContests() {
  const el = document.getElementById("contestsList");
  const sorted = state.contests.slice().sort((a, b) => b.date.localeCompare(a.date));
  el.innerHTML = sorted.length
    ? sorted.map(c => `
        <div class="contest-card">
          <div class="row">
            ${isAdminUnlocked
              ? `
                <input type="date" data-contest-date="${c.id}" value="${escapeHtml(c.date)}" />
                <input type="text" data-contest-title="${c.id}" value="${escapeHtml(c.title)}" />
              `
              : `<strong>${escapeHtml(c.date)}</strong> — <span>${escapeHtml(c.title)}</span>`
            }
            <span class="badge">${formatLabel(c.format)}</span>
          </div>
          <button type="button" class="danger small admin-only" data-delete-contest="${c.id}">Supprimer</button>
        </div>
      `).join("")
    : `<p class="muted">Aucun concours ajouté.</p>`;
}

function renderBackupsList() {
  const listEl = document.getElementById("backupsList");
  if (!isAdminUnlocked) {
    listEl.innerHTML = "";
    return;
  }
  const backups = loadBackups();
  listEl.innerHTML = backups.length
    ? backups.map(b => `
        <div class="backup-item">
          <div>
            <strong>${escapeHtml(b.file)}</strong>
            <span class="badge">${b.type === "auto" ? "Auto" : "Manuel"}</span>
            <span class="muted">${escapeHtml(b.createdAt)}</span>
          </div>
          <div class="row">
            <button type="button" class="danger small" data-restore-backup="${escapeHtml(b.id)}">Restaurer</button>
            <button type="button" class="secondary small" data-delete-backup="${escapeHtml(b.id)}">Suppr.</button>
          </div>
        </div>
      `).join("")
    : `<p class="muted">Aucune sauvegarde locale enregistrée.</p>`;
}

function render() {
  applyViewerModeUI();
  renderClubRoster();
  renderChallenge();
  renderChampionship();
  renderContests();
  renderBackupsList();
  setActiveTab(state.activeTab);
}

/* ---------------- ADMIN / EXPORT / IMPORT ---------------- */
document.getElementById("toggleViewModeBtn").onclick = () => {
  const bar = document.getElementById("adminAuthBar");
  if (isAdminUnlocked) {
    isAdminUnlocked = false;
    bar.hidden = true;
    render();
  } else {
    bar.hidden = !bar.hidden;
  }
};

document.getElementById("unlockAdminBtn").onclick = () => {
  const code = document.getElementById("adminCodeInput").value.trim();
  if (code === LOCAL_ADMIN_CODE) {
    isAdminUnlocked = true;
    document.getElementById("adminAuthBar").hidden = true;
    setBackupAuthMessage("Mode organisateur actif", "ok");
    render();
  } else {
    isAdminUnlocked = false;
    setBackupAuthMessage("Code faux", "err");
    render();
    alert("Code administrateur incorrect.");
  }
};

document.getElementById("lockAdminBtn").onclick = () => {
  isAdminUnlocked = false;
  document.getElementById("adminCodeInput").value = "";
  document.getElementById("adminAuthBar").hidden = true;
  render();
};

document.getElementById("reloadPublicJsonBtn").onclick = () => loadPublicJson(true, true);

document.getElementById("exportJsonBtn").onclick = () => downloadPublicJson();

document.getElementById("copyPublicJsonBtn").onclick = async () => {
  if (!isAdminUnlocked) return;
  const ok = await copyPublicJsonToClipboard();
  if (ok) {
    setBackupAuthMessage("JSON public copié — colle-le dans data/club-public.json", "ok");
  } else {
    downloadPublicJson();
    setBackupAuthMessage("Presse-papiers indisponible : club-public.json téléchargé", "ok");
  }
};

document.getElementById("importJsonInput").onchange = async (e) => {
  if (!isAdminUnlocked) return;
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const docState = parsed && typeof parsed === "object" && parsed.state ? parsed.state : parsed;
    state = normalizeState(docState);
    draftTeamMemberIds = [];
    saveState({ autoBackup: true });
  } catch {
    alert("Fichier JSON invalide.");
  }
  e.target.value = "";
};

document.getElementById("toggleBackupDrawerBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  const drawer = document.getElementById("backupDrawer");
  drawer.hidden = !drawer.hidden;
  renderBackupsList();
};

document.getElementById("unlockBackupsBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  setBackupAuthMessage("Accès autorisé", "ok");
  renderBackupsList();
};

document.getElementById("createManualBackupBtn").onclick = async () => {
  if (!isAdminUnlocked) return;
  state.updatedAt = new Date().toISOString();
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
  const entry = createBackup("manual");
  lastAutoBackupAt = Date.now();
  const published = await publishRemoteState(true);
  const autoDl = document.getElementById("autoDownloadOnSaveCheckbox")?.checked;
  if (autoDl) downloadPublicJson();
  setBackupAuthMessage(
    published
      ? `Sauvegardé (${entry.file}) + publié en ligne`
      : `Sauvegardé (${entry.file}) en local`,
    "ok"
  );
  render();
};

document.getElementById("backupsList").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const restoreId = e.target.dataset.restoreBackup;
  if (restoreId) {
    const bk = loadBackups().find(x => x.id === restoreId);
    if (!bk) return;
    if (!confirm(`Restaurer ${bk.file} ?`)) return;
    state = normalizeState(bk.state);
    draftTeamMemberIds = [];
    saveState({ autoBackup: false });
    setBackupAuthMessage(`Sauvegarde restaurée (${bk.file})`, "ok");
    return;
  }
  const delId = e.target.dataset.deleteBackup;
  if (delId) {
    saveBackups(loadBackups().filter(x => x.id !== delId));
    renderBackupsList();
  }
});

/* ---------------- ÉVÉNEMENTS ---------------- */
document.querySelectorAll(".tab").forEach(btn => { btn.onclick = () => setActiveTab(btn.dataset.tab); });

document.getElementById("clubAddForm").onsubmit = (e) => {
  e.preventDefault();
  if (!isAdminUnlocked) return;
  const input = document.getElementById("clubNameInput");
  const name = input.value.trim();
  if (!name) return;
  state.clubMembers.push({ id: uid("m"), name });
  input.value = "";
  saveState();
};

document.getElementById("clubRosterList").addEventListener("change", (e) => {
  if (!isAdminUnlocked) return;
  const id = e.target.dataset.renameMember;
  if (!id) return;
  const m = memberById(id);
  if (m) { m.name = e.target.value.trim() || m.name; saveState(); }
});

document.getElementById("clubRosterList").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const id = e.target.dataset.deleteMember;
  if (!id) return;
  state.clubMembers = state.clubMembers.filter(m => m.id !== id);
  state.challengeEvents.forEach(ev => {
    ev.participantIds = ev.participantIds.filter(pid => pid !== id);
    ev.importedStandings = ev.importedStandings.filter(row => row.memberId !== id);
  });
  state.championshipDates.forEach(cp => {
    cp.teams = (cp.teams || [])
      .map(t => ({ ...t, memberIds: t.memberIds.filter(pid => pid !== id) }))
      .filter(t => t.memberIds.length > 0);
  });
  draftTeamMemberIds = draftTeamMemberIds.filter(pid => pid !== id);
  delete state.challengeAdjustments[id];
  saveState();
});

document.getElementById("challengeAddForm").onsubmit = (e) => {
  e.preventDefault();
  if (!isAdminUnlocked) return;
  const date = document.getElementById("challengeDateInput").value;
  const title = document.getElementById("challengeTitleInput").value.trim();
  if (!date || !title) return;
  const id = uid("ch");
  state.challengeEvents.unshift({
    id, date, title, mode: "melee", roundsCount: 3,
    participantIds: [], rounds: [], conflicts: { teammates: 0, opponents: 0 },
    importedToFinal: false, importedStandings: []
  });
  state.activeChallengeId = id;
  e.target.reset();
  saveState();
};

document.getElementById("challengeDatesList").addEventListener("click", (e) => {
  const delId = e.target.dataset.deleteChallenge;
  if (delId) {
    if (!isAdminUnlocked) return;
    state.challengeEvents = state.challengeEvents.filter(ev => ev.id !== delId);
    state.activeChallengeId = state.challengeEvents[0]?.id || null;
    saveState(); return;
  }
  const card = e.target.closest("[data-select-challenge]");
  if (card) { state.activeChallengeId = card.dataset.selectChallenge; saveState({ publish: false }); }
});

document.getElementById("challengeModeSelect").onchange = (e) => { if (!isAdminUnlocked) return; const ev = getActiveChallenge(); if (ev) { ev.mode = e.target.value; saveState(); } };
document.getElementById("challengeRoundsSelect").onchange = (e) => { if (!isAdminUnlocked) return; const ev = getActiveChallenge(); if (ev) { ev.roundsCount = Number(e.target.value); saveState(); } };

document.getElementById("challengePicker").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const memberId = e.target.dataset.toggleChallengeMember;
  const ev = getActiveChallenge();
  if (!memberId || !ev) return;
  const idx = ev.participantIds.indexOf(memberId);
  if (idx >= 0) ev.participantIds.splice(idx, 1); else ev.participantIds.push(memberId);
  saveState();
});

document.getElementById("challengeGenerateBtn").onclick = () => generateChallengeTournament(600);
document.getElementById("challengeOptimizeBtn").onclick = () => generateChallengeTournament(2000);

document.getElementById("challengeRoundsContainer").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const btn = e.target.closest("button[data-validate-match]");
  const ev = getActiveChallenge();
  if (!btn || !ev) return;
  const m = ev.rounds[Number(btn.dataset.validateRound)]?.matches.find(x => x.id === btn.dataset.validateMatch);
  if (!m) return;
  const sA = parseInt(document.getElementById(`sA_${m.id}`).value, 10);
  const sB = parseInt(document.getElementById(`sB_${m.id}`).value, 10);
  if (Number.isNaN(sA) || Number.isNaN(sB)) return;
  m.scoreA = sA; m.scoreB = sB; m.recorded = true;
  saveState();
});

document.getElementById("challengeImportBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  const ev = getActiveChallenge();
  if (!ev) return;
  const standings = computeChallengeStandings(ev);
  if (!standings.length) return;
  ev.importedStandings = standings.map(s => ({ memberId: s.memberId, rank: s.rank, points: s.points }));
  ev.importedToFinal = true;
  saveState();
};

document.getElementById("challengeUnimportBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  const ev = getActiveChallenge();
  if (!ev) return;
  ev.importedToFinal = false; ev.importedStandings = [];
  saveState();
};

document.getElementById("challengeImportedEditor").addEventListener("change", (e) => {
  if (!isAdminUnlocked) return;
  const memberId = e.target.dataset.importedPts;
  const ev = getActiveChallenge();
  const row = ev?.importedStandings.find(r => r.memberId === memberId);
  if (row) { row.points = parseInt(e.target.value, 10) || 0; saveState(); }
});

document.getElementById("challengeFinalBody").addEventListener("change", (e) => {
  if (!isAdminUnlocked) return;
  const memberId = e.target.dataset.adjMember;
  if (!memberId) return;
  state.challengeAdjustments[memberId] = parseInt(e.target.value, 10) || 0;
  saveState();
});

document.getElementById("championshipAddForm").onsubmit = (e) => {
  e.preventDefault();
  if (!isAdminUnlocked) return;
  const date = document.getElementById("championshipDateInput").value;
  const label = document.getElementById("championshipLabelInput").value.trim();
  if (!date || !label) return;
  const id = uid("cp");
  state.championshipDates.unshift({ id, date, label, teams: [] });
  state.activeChampionshipId = id;
  draftTeamMemberIds = [];
  e.target.reset();
  saveState();
};

document.getElementById("championshipDatesList").addEventListener("click", (e) => {
  const delId = e.target.dataset.deleteChampionship;
  if (delId) {
    if (!isAdminUnlocked) return;
    state.championshipDates = state.championshipDates.filter(cp => cp.id !== delId);
    state.activeChampionshipId = state.championshipDates[0]?.id || null;
    draftTeamMemberIds = [];
    saveState(); return;
  }
  const card = e.target.closest("[data-select-championship]");
  if (card) { state.activeChampionshipId = card.dataset.selectChampionship; draftTeamMemberIds = []; saveState({ publish: false }); }
});

document.getElementById("championshipPicker").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const memberId = e.target.dataset.toggleDraftMember;
  if (!memberId) return;
  const idx = draftTeamMemberIds.indexOf(memberId);
  if (idx >= 0) draftTeamMemberIds.splice(idx, 1);
  else if (draftTeamMemberIds.length < 3) draftTeamMemberIds.push(memberId);
  renderChampionship();
});

document.getElementById("clearDraftTeamBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  draftTeamMemberIds = [];
  document.getElementById("teamNameInput").value = "";
  renderChampionship();
};

document.getElementById("validateTeamBtn").onclick = () => {
  if (!isAdminUnlocked) return;
  const cp = getActiveChampionship();
  if (!cp || draftTeamMemberIds.length < 1 || draftTeamMemberIds.length > 3) return;
  const input = document.getElementById("teamNameInput");
  const name = input.value.trim() || `Équipe ${(cp.teams?.length || 0) + 1}`;
  cp.teams = cp.teams || [];
  cp.teams.push({ id: uid("tm"), name, memberIds: draftTeamMemberIds.slice() });
  draftTeamMemberIds = [];
  input.value = "";
  saveState();
};

document.getElementById("championshipTeamsList").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const teamId = e.target.dataset.deleteTeam;
  const cp = getActiveChampionship();
  if (!teamId || !cp) return;
  cp.teams = (cp.teams || []).filter(t => t.id !== teamId);
  saveState();
});

document.getElementById("contestAddForm").onsubmit = (e) => {
  e.preventDefault();
  if (!isAdminUnlocked) return;
  const date = document.getElementById("contestDateInput").value;
  const title = document.getElementById("contestTitleInput").value.trim();
  const format = document.getElementById("contestFormatSelect").value;
  if (!date || !title) return;
  state.contests.unshift({ id: uid("ct"), date, title, format });
  e.target.reset();
  saveState();
};

document.getElementById("contestsList").addEventListener("change", (e) => {
  if (!isAdminUnlocked) return;
  const dateId = e.target.dataset.contestDate, titleId = e.target.dataset.contestTitle;
  const c = state.contests.find(x => x.id === (dateId || titleId));
  if (!c) return;
  if (dateId) c.date = e.target.value;
  if (titleId) c.title = e.target.value.trim() || c.title;
  saveState();
});

document.getElementById("contestsList").addEventListener("click", (e) => {
  if (!isAdminUnlocked) return;
  const id = e.target.dataset.deleteContest;
  if (!id) return;
  state.contests = state.contests.filter(x => x.id !== id);
  saveState();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !isAdminUnlocked) {
    loadPublicJson(false, false);
  }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.unregister())).catch(() => {});
}

render();
loadPublicJson(false);
