/**
 * Office Break Arcade — Google Apps Script Backend & Lifecycle Router
 *
 * Files required in your Google Apps Script project:
 *   1. code.gs          (this file)
 *   2. index.html       (Theme 1: The Great January Meltdown)
 *   3. index2.html      (Theme 2: The Resolution Wrecking Ball)
 *   4. construction.html (Post-Event Closed State, locks Feb 1, 2028)
 */

var THEMES = {
  meltdown: {
    storageKey: 'ARCADE_STATE_MELTDOWN',
    goalTarget: 1000000 // 1,000,000 office warmth points = 75°F Tropical Mode
  },
  wreckingball: {
    storageKey: 'ARCADE_STATE_WRECKINGBALL',
    goalTarget: 1000000 // 1,000,000 office wrecking points = 100% Resolutions Wrecked
  }
};

// Hard lock date: February 1, 2028 (month is 0-indexed, so 1 = February)
var LOCK_YEAR = 2028;
var LOCK_MONTH = 1;
var LOCK_DAY = 1;

/**
 * Web App entry point.
 * Serves index.html, index2.html, or construction.html based on:
 *   1. URL parameter override (?page=index1 | index2 | construction)
 *   2. Manual ScriptProperties kill-switch (APP_CLOSED === 'true')
 *   3. Date-based lifecycle schedule (locks Feb 1, 2028)
 */
function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var requestedPage = params.page ? String(params.page).toLowerCase().trim() : '';

  var fileName = '';
  var pageTitle = 'Office Break Arcade';

  // 1. On-demand preview override via URL query string (?page=index1|index2|construction)
  if (requestedPage === 'index1' || requestedPage === 'meltdown') {
    fileName = 'index';
    pageTitle = 'The Great January Meltdown';
  } else if (requestedPage === 'index2' || requestedPage === 'wreckingball') {
    fileName = 'index2';
    pageTitle = 'The Resolution Wrecking Ball';
  } else if (requestedPage === 'construction' || requestedPage === 'closed') {
    fileName = 'construction';
    pageTitle = 'See You Next Season!';
  } else {
    // 2. Manual close switch via ScriptProperties
    var props = PropertiesService.getScriptProperties();
    var isClosed = props.getProperty('APP_CLOSED') === 'true';

    if (isClosed) {
      fileName = 'construction';
      pageTitle = 'See You Next Season!';
    } else {
      // 3. Open-First Date Routing
      var route = resolveRouteForDate_(new Date());
      fileName = route.fileName;
      pageTitle = route.pageTitle;
    }
  }

  return HtmlService.createHtmlOutputFromFile(fileName)
    .setTitle(pageTitle)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Resolves which HTML file to serve for a given Date.
 * - On or after Feb 1, 2028: construction.html
 * - Jan 17 through Jan 31: index2.html (The Resolution Wrecking Ball)
 * - Before Jan 17 (including pre-launch & testing): index.html (The Great January Meltdown)
 */
function resolveRouteForDate_(now) {
  var lockDate = new Date(LOCK_YEAR, LOCK_MONTH, LOCK_DAY, 0, 0, 0);
  if (now.getTime() >= lockDate.getTime()) {
    return {
      fileName: 'construction',
      pageTitle: 'See You Next Season!'
    };
  }

  var month = now.getMonth(); // 0 = January
  var day = now.getDate();

  if (month === 0 && day >= 17 && day <= 31) {
    return {
      fileName: 'index2',
      pageTitle: 'The Resolution Wrecking Ball'
    };
  }

  return {
    fileName: 'index',
    pageTitle: 'The Great January Meltdown'
  };
}

/**
 * Returns the shared community progress and top 10 leaderboard for a theme.
 * @param {string} themeKey - 'meltdown' or 'wreckingball'
 */
function getAppState(themeKey) {
  var config = THEMES[themeKey];
  if (!config) {
    throw new Error('Unknown themeKey: ' + themeKey);
  }

  var props = PropertiesService.getScriptProperties();
  var state = readThemeState_(props, config.storageKey);

  return formatClientState_(themeKey, config.goalTarget, state, null);
}

/**
 * Safely adds points to a player's cumulative score and the shared office meter.
 * Uses LockService to prevent concurrent coworker updates from overwriting each other.
 * @param {string} themeKey - 'meltdown' or 'wreckingball'
 * @param {string} playerName - Display name from localStorage
 * @param {number} pointsToAdd - Points earned in this mini-game or bonus click
 */
function submitScore(themeKey, playerName, pointsToAdd) {
  var config = THEMES[themeKey];
  if (!config) {
    throw new Error('Unknown themeKey: ' + themeKey);
  }

  var cleanName = sanitizePlayerName_(playerName);
  var pts = Math.round(Number(pointsToAdd) || 0);
  if (pts < 0) pts = 0;
  if (pts > 5000) pts = 5000;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    var props = PropertiesService.getScriptProperties();
    var state = readThemeState_(props, config.storageKey);

    var playerKey = cleanName.toLowerCase();
    if (!state.players[playerKey]) {
      state.players[playerKey] = {
        name: cleanName,
        score: 0,
        plays: 0,
        updatedAt: Date.now()
      };
    }

    // Keep latest capitalization chosen by the player
    state.players[playerKey].name = cleanName;
    state.players[playerKey].score += pts;
    state.players[playerKey].plays += 1;
    state.players[playerKey].updatedAt = Date.now();
    state.communityProgress += pts;

    props.setProperty(config.storageKey, JSON.stringify(state));

    return formatClientState_(
      themeKey,
      config.goalTarget,
      state,
      state.players[playerKey].score
    );
  } finally {
    lock.releaseLock();
  }
}

/**
 * Renames an existing player's leaderboard entry when they update their display name.
 * Preserves cumulative communityProgress and merges cleanly if the target name exists.
 * @param {string} themeKey - 'meltdown' or 'wreckingball'
 * @param {string} oldName - Previous display name
 * @param {string} newName - New display name
 */
function renamePlayer(themeKey, oldName, newName) {
  var config = THEMES[themeKey];
  if (!config) {
    throw new Error('Unknown themeKey: ' + themeKey);
  }

  var cleanOld = String(oldName || '').trim();
  var cleanNew = sanitizePlayerName_(newName);
  if (!cleanOld) {
    return getAppState(themeKey);
  }

  var oldKey = sanitizePlayerName_(cleanOld).toLowerCase();
  var newKey = cleanNew.toLowerCase();

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    var props = PropertiesService.getScriptProperties();
    var state = readThemeState_(props, config.storageKey);

    if (state.players[oldKey]) {
      var oldEntry = state.players[oldKey];
      if (oldKey === newKey) {
        oldEntry.name = cleanNew;
        oldEntry.updatedAt = Date.now();
      } else if (!state.players[newKey]) {
        state.players[newKey] = {
          name: cleanNew,
          score: Number(oldEntry.score) || 0,
          plays: Number(oldEntry.plays) || 0,
          updatedAt: Date.now()
        };
        delete state.players[oldKey];
      } else {
        state.players[newKey].name = cleanNew;
        state.players[newKey].score = (Number(state.players[newKey].score) || 0) + (Number(oldEntry.score) || 0);
        state.players[newKey].plays = (Number(state.players[newKey].plays) || 0) + (Number(oldEntry.plays) || 0);
        state.players[newKey].updatedAt = Date.now();
        delete state.players[oldKey];
      }
      props.setProperty(config.storageKey, JSON.stringify(state));
    }

    var total = state.players[newKey] ? state.players[newKey].score : null;
    return formatClientState_(themeKey, config.goalTarget, state, total);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Reads and normalizes stored JSON state from ScriptProperties.
 */
function readThemeState_(props, storageKey) {
  var raw = props.getProperty(storageKey);
  if (!raw) {
    return { communityProgress: 0, players: {} };
  }
  try {
    var parsed = JSON.parse(raw);
    return {
      communityProgress: Number(parsed.communityProgress) || 0,
      players: (parsed.players && typeof parsed.players === 'object') ? parsed.players : {}
    };
  } catch (err) {
    return { communityProgress: 0, players: {} };
  }
}

/**
 * Formats state for the frontend with a sorted top-10 leaderboard.
 */
function formatClientState_(themeKey, goalTarget, state, playerTotal) {
  var entries = [];
  var keys = Object.keys(state.players);
  for (var i = 0; i < keys.length; i++) {
    var p = state.players[keys[i]];
    entries.push({
      name: p.name,
      score: Number(p.score) || 0,
      plays: Number(p.plays) || 0,
      updatedAt: Number(p.updatedAt) || 0
    });
  }

  entries.sort(function(a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return a.updatedAt - b.updatedAt;
  });

  return {
    themeKey: themeKey,
    communityProgress: state.communityProgress,
    goalTarget: goalTarget,
    totalPlayers: entries.length,
    leaderboard: entries.slice(0, 10),
    fullLeaderboard: entries,
    playerTotal: playerTotal
  };
}

/**
 * Normalizes a coworker display name.
 */
function sanitizePlayerName_(name) {
  var cleaned = String(name || '')
    .replace(/[\r\n\t<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Office Guest';
  if (cleaned.length > 24) cleaned = cleaned.slice(0, 24).trim();
  return cleaned;
}

/* ============================================================================
 * Admin Utilities (Run directly from the Apps Script Editor if needed)
 * ============================================================================ */

/** Manually lock the web app to construction.html immediately. */
function closeApp() {
  PropertiesService.getScriptProperties().setProperty('APP_CLOSED', 'true');
}

/** Re-open the web app to automatic date-based routing. */
function reopenApp() {
  PropertiesService.getScriptProperties().deleteProperty('APP_CLOSED');
}

/** Clear leaderboard and progress for a specific theme ('meltdown' or 'wreckingball'). */
function resetThemeData(themeKey) {
  var config = THEMES[themeKey];
  if (!config) throw new Error('Unknown themeKey: ' + themeKey);
  PropertiesService.getScriptProperties().deleteProperty(config.storageKey);
}
