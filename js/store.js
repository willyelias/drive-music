// =========================================================================
// STORE.JS — Persistência local de Biblioteca, Playlists e Preferências
// Nota de segurança: Tokens OAuth NÃO são armazenados aqui (usam sessionStorage)
// =========================================================================

const STORAGE_KEYS = {
    FAVORITES: 'dm_v2_favorites',
    PLAYLISTS: 'dm_v2_playlists',
    RECENT: 'dm_v2_recent',
    RESUME: 'dm_v2_resume',
    PREFS: 'dm_v2_prefs'
};

const DEFAULT_PREFS = {
    volume: 0.9,
    muted: false,
    speed: 1.0,
    repeatMode: 'off', // 'off' | 'all' | 'one'
    eqEnabled: true,
    eqPreset: 'flat',
    eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
};

function readJSON(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw);
    } catch {
        return fallback;
    }
}

function writeJSON(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Ignora erro de cota em modo anônimo restrito
    }
}

// Sanitiza metadados mínimos de uma faixa antes de persistir
function serializeTrack(track) {
    const serialized = {
        id: String(track.id || ''),
        name: String(track.name || 'Faixa desconhecida'),
        mimeType: String(track.mimeType || 'audio/mpeg'),
        size: track.size ? Number(track.size) : null,
        folderName: track.folderName ? String(track.folderName) : '',
        title: track.title ? String(track.title) : '',
        artist: track.artist ? String(track.artist) : '',
        album: track.album ? String(track.album) : ''
    };
    if (track.localUrl && typeof track.localUrl === 'string' && track.localUrl.startsWith('/__device_audio__/')) {
        serialized.localUrl = track.localUrl;
    }
    return serialized;
}

export const Store = {
    // --- Preferências de Áudio ---
    getPrefs() {
        const saved = readJSON(STORAGE_KEYS.PREFS, {});
        return {
            ...DEFAULT_PREFS,
            ...saved,
            eqBands: Array.isArray(saved.eqBands) && saved.eqBands.length === 10
                ? saved.eqBands.map(Number)
                : [...DEFAULT_PREFS.eqBands]
        };
    },

    savePrefs(partial) {
        const next = { ...this.getPrefs(), ...partial };
        writeJSON(STORAGE_KEYS.PREFS, next);
        return next;
    },

    // --- Favoritos ---
    getFavorites() {
        const list = readJSON(STORAGE_KEYS.FAVORITES, []);
        return Array.isArray(list) ? list : [];
    },

    isFavorite(trackId) {
        return this.getFavorites().some((t) => t.id === trackId);
    },

    toggleFavorite(track) {
        const list = this.getFavorites();
        const idx = list.findIndex((t) => t.id === track.id);
        let added = false;
        if (idx >= 0) {
            list.splice(idx, 1);
        } else {
            list.unshift(serializeTrack(track));
            added = true;
        }
        writeJSON(STORAGE_KEYS.FAVORITES, list);
        return added;
    },

    // --- Tocadas Recentemente ---
    getRecent() {
        const list = readJSON(STORAGE_KEYS.RECENT, []);
        return Array.isArray(list) ? list : [];
    },

    addRecent(track) {
        if (!track || !track.id) return;
        const list = this.getRecent().filter((t) => t.id !== track.id);
        list.unshift({ ...serializeTrack(track), playedAt: Date.now() });
        writeJSON(STORAGE_KEYS.RECENT, list.slice(0, 30));
    },

    // --- Continuar Ouvindo (Resume) ---
    getResume() {
        return readJSON(STORAGE_KEYS.RESUME, null);
    },

    saveResume(track, currentTime, duration) {
        if (!track || !track.id) return;
        writeJSON(STORAGE_KEYS.RESUME, {
            track: serializeTrack(track),
            currentTime: Math.max(0, Number(currentTime) || 0),
            duration: Math.max(0, Number(duration) || 0),
            updatedAt: Date.now()
        });
    },

    clearResume() {
        localStorage.removeItem(STORAGE_KEYS.RESUME);
    },

    // --- Playlists Personalizadas ---
    getPlaylists() {
        const list = readJSON(STORAGE_KEYS.PLAYLISTS, []);
        return Array.isArray(list) ? list : [];
    },

    getPlaylist(playlistId) {
        return this.getPlaylists().find((p) => p.id === playlistId) || null;
    },

    createPlaylist(name, initialTracks = []) {
        const cleanName = String(name || '').trim().slice(0, 80);
        if (!cleanName) return null;
        const playlists = this.getPlaylists();
        const playlist = {
            id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: cleanName,
            createdAt: Date.now(),
            tracks: initialTracks.map(serializeTrack)
        };
        playlists.unshift(playlist);
        writeJSON(STORAGE_KEYS.PLAYLISTS, playlists);
        return playlist;
    },

    renamePlaylist(playlistId, newName) {
        const cleanName = String(newName || '').trim().slice(0, 80);
        if (!cleanName) return false;
        const playlists = this.getPlaylists();
        const target = playlists.find((p) => p.id === playlistId);
        if (!target) return false;
        target.name = cleanName;
        writeJSON(STORAGE_KEYS.PLAYLISTS, playlists);
        return true;
    },

    deletePlaylist(playlistId) {
        const playlists = this.getPlaylists().filter((p) => p.id !== playlistId);
        writeJSON(STORAGE_KEYS.PLAYLISTS, playlists);
    },

    addTrackToPlaylist(playlistId, track) {
        const playlists = this.getPlaylists();
        const target = playlists.find((p) => p.id === playlistId);
        if (!target) return false;
        if (target.tracks.some((t) => t.id === track.id)) return 'exists';
        target.tracks.push(serializeTrack(track));
        writeJSON(STORAGE_KEYS.PLAYLISTS, playlists);
        return true;
    },

    removeTrackFromPlaylist(playlistId, trackId) {
        const playlists = this.getPlaylists();
        const target = playlists.find((p) => p.id === playlistId);
        if (!target) return;
        target.tracks = target.tracks.filter((t) => t.id !== trackId);
        writeJSON(STORAGE_KEYS.PLAYLISTS, playlists);
    }
};
