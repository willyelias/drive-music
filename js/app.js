// =========================================================================
// APP.JS — Controlador Principal do Drive Music (Spotify / Plexamp Grade)
// Segurança: 100% DOM seguro (textContent / createElement — zero innerHTML com dados)
// =========================================================================

import { Store } from './store.js';
import { DriveAPI, SUPPORTED_AUDIO_TYPES } from './drive-api.js';
import {
    extractAudioMetadata,
    extractDominantColor,
    formatFileSize,
    getAudioFormatLabel,
    parseFilenameMetadata
} from './metadata.js';
import { AudioEngine, EQ_FREQUENCIES, EQ_PRESETS } from './audio-engine.js';

const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const SLEEP_OPTIONS = [
    { value: 'off', label: 'Desligado' },
    { value: '10', label: '10 min' },
    { value: '15', label: '15 min' },
    { value: '30', label: '30 min' },
    { value: '45', label: '45 min' },
    { value: '60', label: '60 min' },
    { value: 'track', label: 'Fim da faixa' }
];

// Estado reativo da aplicação
const state = {
    view: 'home',
    activePlaylistId: null,
    folderPath: [],
    currentFolders: [],
    currentAudios: [],
    currentFolderCoverUrl: null,
    folderFilter: '',
    folderSort: 'name-asc',

    // Biblioteca local do celular (separada do Drive)
    deviceTracks: [],
    deviceFilter: '',
    deviceSort: 'title-asc',
    deviceFolder: 'all',
    deviceLoaded: false,

    // Fila e Reprodução
    originalQueue: [],
    queue: [],
    currentIndex: -1,
    isShuffle: false,
    repeatMode: 'off', // 'off' | 'all' | 'one'
    speed: 1,
    sleepMode: 'off',

    // Controle assíncrono para evitar race condition em trocas rápidas de música/pasta
    trackLoadSeq: 0,
    folderAbortCtrl: null,
    searchAbortCtrl: null,
    searchDebounceTimer: null,
    lastResumeSaveAt: 0,

    // Modal de playlist
    pendingTrackForPlaylist: null,
    pendingQueueSave: false,
    deferredInstallPrompt: null,
    currentArtworkBase64: ''
};

const dom = {};
let engine = null;

// --- Helpers seguros de SVG estático (sem interpolação de dados externos) ---
const ICONS = {
    heartOutline: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    heartSolid: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>',
    playlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    grip: '<svg viewBox="0 0 24 24" fill="currentColor" width="15" height="15"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><polyline points="18 15 12 9 6 15"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><polyline points="6 9 12 15 18 9"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="15" height="15"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
};

function formatTime(seconds) {
    if (!seconds || isNaN(seconds) || !isFinite(seconds)) return '0:00';
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hrs > 0) {
        return `${hrs}:${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'app-toast';
    toast.textContent = message;
    dom.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 2600);
}

function setAmbientColor(rgb) {
    const r = rgb?.r ?? 29;
    const g = rgb?.g ?? 185;
    const b = rgb?.b ?? 84;
    document.documentElement.style.setProperty('--ambient-r', String(r));
    document.documentElement.style.setProperty('--ambient-g', String(g));
    document.documentElement.style.setProperty('--ambient-b', String(b));
    if (engine) engine.setAccentColor({ r, g, b });
}

function getCurrentTrack() {
    return state.currentIndex >= 0 && state.currentIndex < state.queue.length
        ? state.queue[state.currentIndex]
        : null;
}

function getDisplayMeta(track) {
    if (!track) return { title: 'Nenhuma música', artist: 'Google Drive', album: 'Drive Music' };
    const parsed = parseFilenameMetadata(track.name, track.folderName || '');
    return {
        title: track.title || parsed.title,
        artist: track.artist || parsed.artist,
        album: track.album || parsed.album
    };
}

function isLocalNativeUrl(url) {
    return typeof url === 'string' && (url.startsWith('/__local_audio__/') || url.startsWith('/__device_audio__/'));
}

function isSupportedAudio(item) {
    if (!item) return false;
    if (isLocalNativeUrl(item.localUrl)) {
        return true;
    }
    return Boolean(item.mimeType && SUPPORTED_AUDIO_TYPES.includes(item.mimeType));
}

function shuffleCopy(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

// =========================================================================
// NAVEGAÇÃO & VIEWS
// =========================================================================
function setGreeting() {
    const hour = new Date().getHours();
    let text = 'Boa noite';
    if (hour >= 5 && hour < 12) text = 'Bom dia';
    else if (hour >= 12 && hour < 18) text = 'Boa tarde';
    dom.homeGreeting.textContent = text;
}

function navigateTo(view, playlistId = null) {
    if ((view === 'browser' || view === 'search') && !DriveAPI.isAuthenticated()) {
        showToast('Conecte sua conta Google para acessar o Drive.');
        dom.loginScreen.classList.remove('hidden');
        return;
    }

    state.view = view;
    state.activePlaylistId = playlistId;

    const views = ['home', 'browser', 'device', 'search', 'favorites', 'playlist', 'queue'];
    views.forEach((v) => {
        const el = document.getElementById(`view-${v}`);
        if (el) el.classList.toggle('hidden', v !== view);
    });

    document.querySelectorAll('.nav-btn[data-view], .mobile-nav-btn[data-view]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.view === view && !playlistId);
    });

    document.querySelectorAll('.nav-btn[data-playlist-id]').forEach((btn) => {
        btn.classList.toggle('active', view === 'playlist' && btn.dataset.playlistId === playlistId);
    });

    const titles = {
        home: 'Início',
        browser: state.folderPath.length ? state.folderPath[state.folderPath.length - 1].name : 'Explorar Drive',
        device: 'Músicas no Celular',
        search: 'Buscar no Drive',
        favorites: 'Músicas Curtidas',
        queue: 'Fila de Reprodução',
        playlist: playlistId ? (Store.getPlaylist(playlistId)?.name || 'Playlist') : 'Playlist'
    };
    dom.topbarTitle.textContent = titles[view] || 'Drive Music';

    if (view === 'home') renderHomeView();
    else if (view === 'browser' && state.folderPath.length === 0) loadDriveFolder('root', 'Meu Drive');
    else if (view === 'device') loadDeviceMusic();
    else if (view === 'favorites') renderFavoritesView();
    else if (view === 'playlist' && playlistId) renderPlaylistDetail(playlistId);
    else if (view === 'queue') renderAllQueues();
    else if (view === 'search') setTimeout(() => dom.globalSearchInput.focus(), 50);
}

function updateSidebarCounts() {
    const favCount = Store.getFavorites().length;
    const plCount = Store.getPlaylists().length;
    dom.navFavoritesCount.textContent = String(favCount);
    dom.navQueueCount.textContent = String(state.queue.length);
    dom.homeFavSub.textContent = `${favCount} ${favCount === 1 ? 'faixa' : 'faixas'}`;
    dom.homePlSub.textContent = `${plCount} ${plCount === 1 ? 'playlist criada' : 'playlists criadas'}`;
    renderSidebarPlaylists();
}

function renderSidebarPlaylists() {
    const playlists = Store.getPlaylists();
    dom.sidebarPlaylistsList.innerHTML = '';

    if (playlists.length === 0) {
        const p = document.createElement('p');
        p.className = 'sidebar-playlist-empty';
        p.textContent = 'Crie playlists personalizadas com suas músicas do Drive.';
        dom.sidebarPlaylistsList.appendChild(p);
        return;
    }

    playlists.forEach((pl) => {
        const btn = document.createElement('button');
        btn.className = 'nav-btn';
        btn.dataset.playlistId = pl.id;
        if (state.view === 'playlist' && state.activePlaylistId === pl.id) {
            btn.classList.add('active');
        }
        btn.innerHTML = ICONS.playlist;
        const nameSpan = document.createElement('span');
        nameSpan.style.overflow = 'hidden';
        nameSpan.style.textOverflow = 'ellipsis';
        nameSpan.style.whiteSpace = 'nowrap';
        nameSpan.textContent = pl.name;
        btn.appendChild(nameSpan);

        const countSpan = document.createElement('span');
        countSpan.className = 'nav-badge';
        countSpan.textContent = String(pl.tracks.length);
        btn.appendChild(countSpan);

        btn.addEventListener('click', () => navigateTo('playlist', pl.id));
        dom.sidebarPlaylistsList.appendChild(btn);
    });
}

// =========================================================================
// RENDERIZADOR SEGURO DE LINHAS DE FAIXAS (ZERO XSS)
// =========================================================================
function buildTrackRow(track, index, trackListContext, options = {}) {
    const li = document.createElement('li');
    const supported = isSupportedAudio(track);
    const activeTrack = getCurrentTrack();
    const isPlayingThis = Boolean(activeTrack && activeTrack.id === track.id);

    li.className = `track-row ${isPlayingThis ? 'playing' : ''} ${supported ? '' : 'unsupported'}`;

    // Coluna 1: Índice ou animação de reprodução
    const idxCell = document.createElement('div');
    idxCell.className = 'track-index-cell';
    if (isPlayingThis && !dom.audioPlayer.paused) {
        const eq = document.createElement('div');
        eq.className = 'eq-bars-mini';
        eq.innerHTML = '<span></span><span></span><span></span>';
        idxCell.appendChild(eq);
    } else {
        idxCell.textContent = String(index + 1);
    }
    li.appendChild(idxCell);

    // Coluna 2: Título e subtítulo clicável
    const meta = getDisplayMeta(track);
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'track-play-trigger';

    const titleEl = document.createElement('span');
    titleEl.className = 'track-title';
    titleEl.textContent = meta.title;
    playBtn.appendChild(titleEl);

    const subEl = document.createElement('span');
    subEl.className = 'track-sub';
    const sizeText = formatFileSize(track.size);
    subEl.textContent = sizeText ? `${meta.artist} • ${sizeText}` : meta.artist;
    playBtn.appendChild(subEl);

    playBtn.addEventListener('click', () => {
        if (!supported) {
            const ext = (track.name || '').split('.').pop() || 'desconhecido';
            showToast(`Formato ".${ext}" não é suportado pelo navegador.`);
            return;
        }
        const playableList = trackListContext.filter(isSupportedAudio);
        const startIdx = playableList.findIndex((t) => t.id === track.id);
        startQueuePlayback(playableList, Math.max(0, startIdx), false);
    });
    li.appendChild(playBtn);

    // Coluna 3: Badge de formato (MP3, FLAC, WAV...)
    const badge = document.createElement('span');
    const fmt = getAudioFormatLabel(track.name, track.mimeType);
    if (!supported) {
        badge.className = 'format-badge unsupported-tag';
        badge.textContent = 'Não suportado';
    } else {
        const isHiRes = fmt === 'FLAC' || fmt === 'WAV';
        badge.className = `format-badge ${isHiRes ? 'hi-res' : ''}`;
        badge.textContent = fmt;
    }
    li.appendChild(badge);

    // Coluna 4: Favoritar
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    const isFav = Store.isFavorite(track.id);
    favBtn.className = `track-action-btn ${isFav ? 'favorited' : ''}`;
    favBtn.title = isFav ? 'Remover dos favoritos' : 'Curtir faixa';
    favBtn.innerHTML = isFav ? ICONS.heartSolid : ICONS.heartOutline;
    favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavoriteTrack(track);
    });
    li.appendChild(favBtn);

    // Coluna 5: Menu de opções (•••)
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'track-action-btn more-options-btn';
    moreBtn.title = 'Mais opções';
    moreBtn.innerHTML = ICONS.more;
    moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showTrackContextMenu(track, moreBtn, options);
    });
    li.appendChild(moreBtn);

    return li;
}

function toggleFavoriteTrack(track) {
    const added = Store.toggleFavorite(track);
    showToast(added ? 'Adicionado às Músicas Curtidas' : 'Removido das Músicas Curtidas');
    updateSidebarCounts();
    syncPlayerFavoriteButton();
    refreshCurrentViewList();
}

function syncPlayerFavoriteButton() {
    const current = getCurrentTrack();
    const isFav = current ? Store.isFavorite(current.id) : false;
    dom.playerFavBtn.classList.toggle('favorited', isFav);
    dom.playerFavBtn.innerHTML = isFav ? ICONS.heartSolid : ICONS.heartOutline;
    dom.fsFavBtn.textContent = isFav ? '♥ Curtida' : '♡ Curtir';
}

function refreshCurrentViewList() {
    if (state.view === 'home') renderHomeView();
    else if (state.view === 'browser') renderBrowserContents();
    else if (state.view === 'device') renderDeviceMusic();
    else if (state.view === 'favorites') renderFavoritesView();
    else if (state.view === 'playlist' && state.activePlaylistId) renderPlaylistDetail(state.activePlaylistId);
    else if (state.view === 'queue') renderAllQueues();
}

// =========================================================================
// MÚSICAS NO CELULAR (MEDIASTORE ANDROID — SEPARADO DO GOOGLE DRIVE)
// =========================================================================
function hasNativeDeviceAudioSupport() {
    return Boolean(
        window.DriveMusicNative
        && typeof window.DriveMusicNative.hasDeviceAudioPermission === 'function'
        && typeof window.DriveMusicNative.listDeviceAudio === 'function'
    );
}

function enableDeviceAudioEntryPoints() {
    if (!hasNativeDeviceAudioSupport()) return;
    dom.loginDeviceOnlyBtn.classList.remove('hidden');
    dom.navDeviceBtn.classList.remove('hidden');
    dom.mobileNavDeviceBtn.classList.remove('hidden');
    dom.homeDeviceCard.classList.remove('hidden');
}

function loadDeviceMusic(forceReload = false) {
    if (!hasNativeDeviceAudioSupport()) {
        dom.deviceStats.textContent = 'Disponível no aplicativo Android.';
        dom.deviceEmpty.classList.remove('hidden');
        return;
    }

    const granted = window.DriveMusicNative.hasDeviceAudioPermission();
    if (!granted) {
        dom.devicePermissionBox.classList.remove('hidden');
        dom.deviceActions.classList.add('hidden');
        dom.deviceToolbar.classList.add('hidden');
        dom.deviceFoldersChips.classList.add('hidden');
        dom.deviceTracksList.innerHTML = '';
        dom.deviceEmpty.classList.add('hidden');
        dom.deviceStats.textContent = 'Permissão necessária para listar músicas do aparelho';
        return;
    }

    dom.devicePermissionBox.classList.add('hidden');

    if (!state.deviceLoaded || forceReload) {
        try {
            const raw = window.DriveMusicNative.listDeviceAudio();
            const parsed = JSON.parse(raw || '[]');
            state.deviceTracks = Array.isArray(parsed) ? parsed : [];
            state.deviceLoaded = true;
        } catch {
            state.deviceTracks = [];
            showToast('Erro ao ler músicas do aparelho.');
        }
    }

    dom.navDeviceCount.textContent = String(state.deviceTracks.length);
    dom.homeDeviceSub.textContent = `${state.deviceTracks.length} ${state.deviceTracks.length === 1 ? 'música no aparelho' : 'músicas no aparelho'}`;
    renderDeviceMusic();
}

function getFilteredDeviceTracks() {
    const term = state.deviceFilter.trim().toLowerCase();
    let list = state.deviceTracks.filter((t) => {
        if (state.deviceFolder !== 'all' && (t.folderName || 'Armazenamento') !== state.deviceFolder) {
            return false;
        }
        if (!term) return true;
        const hay = `${t.title || ''} ${t.artist || ''} ${t.album || ''} ${t.name || ''} ${t.folderName || ''}`.toLowerCase();
        return hay.includes(term);
    });

    if (state.deviceSort === 'title-asc') {
        list.sort((a, b) => getDisplayMeta(a).title.localeCompare(getDisplayMeta(b).title, 'pt-BR', { numeric: true }));
    } else if (state.deviceSort === 'artist-asc') {
        list.sort((a, b) => getDisplayMeta(a).artist.localeCompare(getDisplayMeta(b).artist, 'pt-BR', { numeric: true }));
    } else if (state.deviceSort === 'recent-desc') {
        list.sort((a, b) => (Number(b.dateAdded) || 0) - (Number(a.dateAdded) || 0));
    }
    return list;
}

function renderDeviceMusic() {
    const total = state.deviceTracks.length;
    dom.deviceActions.classList.toggle('hidden', total === 0);
    dom.deviceToolbar.classList.toggle('hidden', total === 0);

    // Pastas do aparelho em chips filtráveis
    const folderCounts = new Map();
    state.deviceTracks.forEach((t) => {
        const f = t.folderName || 'Armazenamento';
        folderCounts.set(f, (folderCounts.get(f) || 0) + 1);
    });

    dom.deviceFoldersChips.innerHTML = '';
    if (folderCounts.size > 1) {
        dom.deviceFoldersChips.classList.remove('hidden');
        const addChip = (key, label) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `chip-btn ${state.deviceFolder === key ? 'active' : ''}`;
            btn.textContent = label;
            btn.addEventListener('click', () => {
                state.deviceFolder = key;
                renderDeviceMusic();
            });
            dom.deviceFoldersChips.appendChild(btn);
        };
        addChip('all', `Todas (${total})`);
        [...folderCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .forEach(([folder, count]) => addChip(folder, `${folder} (${count})`));
    } else {
        dom.deviceFoldersChips.classList.add('hidden');
    }

    const filtered = getFilteredDeviceTracks();
    dom.deviceStats.textContent = `${filtered.length} ${filtered.length === 1 ? 'música' : 'músicas'} no armazenamento local`;

    dom.deviceTracksList.innerHTML = '';
    dom.deviceEmpty.classList.toggle('hidden', filtered.length > 0);
    filtered.forEach((track, idx) => {
        dom.deviceTracksList.appendChild(buildTrackRow(track, idx, filtered));
    });
}

// =========================================================================
// HOME, EXPLORER, SEARCH, FAVORITES, PLAYLISTS
// =========================================================================
function renderHomeView() {
    setGreeting();
    const resume = Store.getResume();
    if (resume && resume.track && resume.track.id) {
        const meta = getDisplayMeta(resume.track);
        dom.resumeTrackTitle.textContent = `${meta.title} — ${meta.artist}`;
        dom.resumeTrackTime.textContent = `Parou em ${formatTime(resume.currentTime)} de ${formatTime(resume.duration)}`;
        dom.resumeBanner.classList.remove('hidden');
    } else {
        dom.resumeBanner.classList.add('hidden');
    }

    const recent = Store.getRecent();
    dom.recentTracksList.innerHTML = '';
    dom.playRecentBtn.classList.toggle('hidden', recent.length === 0);
    dom.recentEmpty.classList.toggle('hidden', recent.length > 0);

    recent.forEach((track, i) => {
        dom.recentTracksList.appendChild(buildTrackRow(track, i, recent));
    });
}

function renderBreadcrumb() {
    dom.breadcrumbNav.innerHTML = '';
    state.folderPath.forEach((folder, idx) => {
        const isLast = idx === state.folderPath.length - 1;
        const btn = document.createElement(isLast ? 'span' : 'button');
        btn.className = `breadcrumb-item ${isLast ? 'current' : 'clickable'}`;
        btn.textContent = folder.name;
        if (!isLast) {
            btn.type = 'button';
            btn.addEventListener('click', () => {
                state.folderPath = state.folderPath.slice(0, idx + 1);
                loadDriveFolder(folder.id, folder.name, false);
            });
        }
        dom.breadcrumbNav.appendChild(btn);

        if (!isLast) {
            const sep = document.createElement('span');
            sep.textContent = '/';
            dom.breadcrumbNav.appendChild(sep);
        }
    });
}

async function loadDriveFolder(folderId, folderName, addToPath = true) {
    if (state.folderAbortCtrl) state.folderAbortCtrl.abort();
    state.folderAbortCtrl = new AbortController();

    if (addToPath) {
        state.folderPath.push({ id: folderId, name: folderName });
    }
    state.folderFilter = '';
    dom.folderFilterInput.value = '';

    renderBreadcrumb();
    dom.browserFolderTitle.textContent = folderName;
    dom.topbarTitle.textContent = folderName;
    dom.browserFolderStats.textContent = 'Carregando...';
    dom.browserLoader.classList.remove('hidden');
    dom.foldersSection.classList.add('hidden');
    dom.tracksSection.classList.add('hidden');
    dom.emptyFolder.classList.add('hidden');
    dom.folderActions.classList.add('hidden');
    dom.browserToolbar.classList.add('hidden');
    setBrowserHeroArtwork(null);

    try {
        const { folders, audios, coverFile } = await DriveAPI.listFolder(
            folderId,
            state.folderAbortCtrl.signal
        );

        state.currentFolders = folders;
        state.currentAudios = audios.map((a) => ({ ...a, folderName }));
        state.currentFolderCoverUrl = null;

        dom.browserLoader.classList.add('hidden');
        renderBrowserContents();

        // Carrega capa da pasta (ex: cover.jpg / folder.jpg) em segundo plano
        if (coverFile) {
            const coverUrl = await DriveAPI.fetchFolderCover(folderId, coverFile);
            if (coverUrl && state.folderPath[state.folderPath.length - 1]?.id === folderId) {
                state.currentFolderCoverUrl = coverUrl;
                setBrowserHeroArtwork(coverUrl);
            }
        }
    } catch (err) {
        if (err.name === 'AbortError') return;
        dom.browserLoader.classList.add('hidden');
        dom.browserFolderStats.textContent = 'Erro ao carregar pasta.';
        showToast('Erro ao buscar arquivos no Google Drive.');
    }
}

function setBrowserHeroArtwork(url) {
    dom.browserHeroArt.innerHTML = '';
    if (url) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = 'Capa da pasta';
        dom.browserHeroArt.appendChild(img);
    } else {
        dom.browserHeroArt.innerHTML = ICONS.folder;
    }
}

function renderBrowserContents() {
    const filterTerm = state.folderFilter.trim().toLowerCase();

    const filteredFolders = state.currentFolders.filter((f) =>
        !filterTerm || (f.name || '').toLowerCase().includes(filterTerm)
    );

    let filteredAudios = state.currentAudios.filter((a) =>
        !filterTerm || (a.name || '').toLowerCase().includes(filterTerm)
    );

    if (state.folderSort === 'name-asc') {
        filteredAudios.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR', { numeric: true }));
    } else if (state.folderSort === 'name-desc') {
        filteredAudios.sort((a, b) => (b.name || '').localeCompare(a.name || '', 'pt-BR', { numeric: true }));
    } else if (state.folderSort === 'size-desc') {
        filteredAudios.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
    }

    const totalSupported = state.currentAudios.filter(isSupportedAudio).length;
    dom.browserFolderStats.textContent = `${state.currentFolders.length} pastas • ${totalSupported} músicas reproduzíveis`;
    dom.folderActions.classList.toggle('hidden', totalSupported === 0);
    dom.browserToolbar.classList.toggle('hidden', state.currentFolders.length === 0 && state.currentAudios.length === 0);

    // Pastas
    dom.foldersGrid.innerHTML = '';
    if (filteredFolders.length > 0) {
        dom.foldersSection.classList.remove('hidden');
        filteredFolders.forEach((folder) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'folder-card';
            btn.innerHTML = ICONS.folder;
            const span = document.createElement('span');
            span.className = 'folder-card-name';
            span.textContent = folder.name;
            btn.appendChild(span);
            btn.addEventListener('click', () => loadDriveFolder(folder.id, folder.name, true));
            dom.foldersGrid.appendChild(btn);
        });
    } else {
        dom.foldersSection.classList.add('hidden');
    }

    // Músicas
    dom.fileList.innerHTML = '';
    if (filteredAudios.length > 0) {
        dom.tracksSection.classList.remove('hidden');
        filteredAudios.forEach((track, i) => {
            dom.fileList.appendChild(buildTrackRow(track, i, filteredAudios));
        });
    } else {
        dom.tracksSection.classList.add('hidden');
    }

    const isEmpty = filteredFolders.length === 0 && filteredAudios.length === 0;
    dom.emptyFolder.classList.toggle('hidden', !isEmpty);
}

function handleGlobalSearchInput() {
    const term = dom.globalSearchInput.value.trim();
    clearTimeout(state.searchDebounceTimer);

    if (term.length < 2) {
        dom.searchResultsList.innerHTML = '';
        dom.searchLoader.classList.add('hidden');
        dom.searchEmpty.classList.remove('hidden');
        return;
    }

    dom.searchEmpty.classList.add('hidden');
    dom.searchLoader.classList.remove('hidden');

    state.searchDebounceTimer = setTimeout(async () => {
        if (state.searchAbortCtrl) state.searchAbortCtrl.abort();
        state.searchAbortCtrl = new AbortController();

        try {
            const results = await DriveAPI.searchAudio(term, state.searchAbortCtrl.signal);
            dom.searchLoader.classList.add('hidden');
            dom.searchResultsList.innerHTML = '';

            if (results.length === 0) {
                dom.searchEmpty.classList.remove('hidden');
                dom.searchEmpty.querySelector('h3').textContent = 'Nenhum resultado encontrado';
                dom.searchEmpty.querySelector('p').textContent = `Não encontramos áudios com "${term}" no seu Google Drive.`;
                return;
            }

            results.forEach((track, i) => {
                dom.searchResultsList.appendChild(buildTrackRow(track, i, results));
            });
        } catch (err) {
            if (err.name === 'AbortError') return;
            dom.searchLoader.classList.add('hidden');
            showToast('Erro ao pesquisar no Google Drive.');
        }
    }, 380);
}

function renderFavoritesView() {
    const favs = Store.getFavorites();
    dom.favoritesStats.textContent = `${favs.length} ${favs.length === 1 ? 'faixa' : 'faixas'}`;
    dom.favoritesActions.classList.toggle('hidden', favs.length === 0);
    dom.favoritesEmpty.classList.toggle('hidden', favs.length > 0);
    dom.favoritesList.innerHTML = '';
    favs.forEach((track, i) => {
        dom.favoritesList.appendChild(buildTrackRow(track, i, favs));
    });
}

function renderPlaylistDetail(playlistId) {
    const playlist = Store.getPlaylist(playlistId);
    if (!playlist) {
        navigateTo('home');
        return;
    }
    dom.playlistDetailTitle.textContent = playlist.name;
    dom.topbarTitle.textContent = playlist.name;
    dom.playlistDetailStats.textContent = `${playlist.tracks.length} ${playlist.tracks.length === 1 ? 'faixa' : 'faixas'}`;
    dom.playlistEmpty.classList.toggle('hidden', playlist.tracks.length > 0);
    dom.playlistTracksList.innerHTML = '';

    playlist.tracks.forEach((track, i) => {
        dom.playlistTracksList.appendChild(
            buildTrackRow(track, i, playlist.tracks, { playlistId: playlist.id })
        );
    });
}

// =========================================================================
// MOTOR DE REPRODUÇÃO & FILA
// =========================================================================
function startQueuePlayback(tracks, startIndex = 0, shuffled = false) {
    if (!tracks || tracks.length === 0) return;

    state.originalQueue = [...tracks];
    state.isShuffle = shuffled;

    if (shuffled) {
        state.queue = shuffleCopy(tracks);
        state.currentIndex = 0;
    } else {
        state.queue = [...tracks];
        state.currentIndex = Math.max(0, Math.min(startIndex, tracks.length - 1));
    }

    syncShuffleUI();
    updateSidebarCounts();
    playTrackAtIndex(state.currentIndex);
}

function addToQueue(track) {
    if (!isSupportedAudio(track)) return;
    state.originalQueue.push(track);
    state.queue.push(track);
    updateSidebarCounts();
    if (state.currentIndex === -1) {
        playTrackAtIndex(0);
    } else {
        renderAllQueues();
        prefetchNextTrack();
    }
    showToast('Adicionado ao final da fila');
}

function playNextInQueue(track) {
    if (!isSupportedAudio(track)) return;
    if (state.queue.length === 0 || state.currentIndex === -1) {
        startQueuePlayback([track], 0, false);
    } else {
        state.queue.splice(state.currentIndex + 1, 0, track);
        state.originalQueue.push(track);
        updateSidebarCounts();
        renderAllQueues();
        prefetchNextTrack();
    }
    showToast('Tocará a seguir');
}

function toggleShuffle() {
    state.isShuffle = !state.isShuffle;
    const current = getCurrentTrack();

    if (state.isShuffle && state.queue.length > 1 && current) {
        const others = state.queue.filter((t, idx) => idx !== state.currentIndex);
        state.queue = [current, ...shuffleCopy(others)];
        state.currentIndex = 0;
    } else if (!state.isShuffle && state.originalQueue.length > 0 && current) {
        state.queue = [...state.originalQueue];
        const idx = state.queue.findIndex((t) => t.id === current.id);
        state.currentIndex = idx >= 0 ? idx : 0;
    }

    syncShuffleUI();
    renderAllQueues();
    prefetchNextTrack();
    showToast(`Modo aleatório ${state.isShuffle ? 'ativado' : 'desativado'}`);
}

function syncShuffleUI() {
    dom.shuffleButton.classList.toggle('active', state.isShuffle);
    dom.fullscreenShuffleButton.classList.toggle('active', state.isShuffle);
}

function cycleRepeatMode() {
    const order = ['off', 'all', 'one'];
    const nextIdx = (order.indexOf(state.repeatMode) + 1) % order.length;
    state.repeatMode = order[nextIdx];
    Store.savePrefs({ repeatMode: state.repeatMode });
    syncRepeatUI();
    const labels = { off: 'Repetir desativado', all: 'Repetir toda a fila', one: 'Repetir música atual' };
    showToast(labels[state.repeatMode]);
}

function syncRepeatUI() {
    const isActive = state.repeatMode !== 'off';
    const isOne = state.repeatMode === 'one';
    dom.repeatButton.classList.toggle('active', isActive);
    dom.fullscreenRepeatButton.classList.toggle('active', isActive);
    dom.repeatOneBadge.classList.toggle('hidden', !isOne);
    dom.fsRepeatOneBadge.classList.toggle('hidden', !isOne);
}

function getNextIndex() {
    if (state.queue.length === 0) return -1;
    if (state.repeatMode === 'one') return state.currentIndex;
    const next = state.currentIndex + 1;
    if (next < state.queue.length) return next;
    if (state.repeatMode === 'all') return 0;
    return -1;
}

function prefetchNextTrack() {
    if (state.queue.length <= 1) return;
    const nextIdx = state.currentIndex + 1 < state.queue.length
        ? state.currentIndex + 1
        : (state.repeatMode === 'all' ? 0 : -1);
    if (nextIdx >= 0 && nextIdx !== state.currentIndex) {
        const nextTrack = state.queue[nextIdx];
        if (nextTrack && nextTrack.id) DriveAPI.prefetchAudio(nextTrack.id);
    }
}

async function playTrackAtIndex(index, seekToSeconds = 0) {
    if (index < 0 || index >= state.queue.length) return;

    state.currentIndex = index;
    const track = state.queue[index];
    const loadId = ++state.trackLoadSeq;

    // Inicializa Web Audio graph na interação do usuário
    engine.initAudioGraph();

    // Mostra a barra do player
    dom.playerControls.classList.remove('hidden');
    dom.appShell.classList.add('has-player');

    const fallbackMeta = getDisplayMeta(track);
    updateNowPlayingUI({
        title: 'Carregando...',
        artist: fallbackMeta.artist,
        album: fallbackMeta.album,
        artworkUrl: state.currentFolderCoverUrl
    });
    updatePlayPauseIcons(false);
    syncPlayerFavoriteButton();
    renderAllQueues();
    refreshCurrentViewList();

    try {
        const isLocalTrack = isLocalNativeUrl(track.localUrl);
        const isVolatileShare = Boolean(track.localUrl && track.localUrl.startsWith('/__local_audio__/'));
        let cached;
        if (isLocalTrack) {
            const resp = await fetch(track.localUrl);
            if (!resp.ok) throw new Error('Falha ao ler áudio local');
            const blob = await resp.blob();
            if (dom.audioPlayer.src && dom.audioPlayer.src.startsWith('blob:') && !DriveAPI.getCachedAudio(track.id)) {
                URL.revokeObjectURL(dom.audioPlayer.src);
            }
            cached = { blob, url: URL.createObjectURL(blob), meta: null };
        } else {
            cached = await DriveAPI.fetchAudioBlob(track.id);
        }
        if (loadId !== state.trackLoadSeq) return; // Usuário trocou de faixa durante o download

        dom.audioPlayer.src = cached.url;
        dom.audioPlayer.playbackRate = state.speed;

        if (seekToSeconds > 0) {
            const onMeta = () => {
                if (!isNaN(dom.audioPlayer.duration)) {
                    dom.audioPlayer.currentTime = Math.min(seekToSeconds, Math.max(0, dom.audioPlayer.duration - 2));
                }
                dom.audioPlayer.removeEventListener('loadedmetadata', onMeta);
            };
            dom.audioPlayer.addEventListener('loadedmetadata', onMeta);
        }

        await dom.audioPlayer.play().catch(() => {});

        // Extrai metadados ID3v2 / M4A (usa cache se já extraído antes)
        let meta = cached.meta;
        if (!meta) {
            meta = await extractAudioMetadata(cached.blob, track.name, track.folderName || '');
            if (!isLocalTrack) DriveAPI.setCachedMetadata(track.id, meta);
        }
        if (loadId !== state.trackLoadSeq) return;

        // Enriquece objeto da faixa na fila (mantém título/artista do MediaStore se o ID3 estiver vazio)
        track.title = meta.title || track.title;
        track.artist = meta.artist || track.artist;
        track.album = meta.album || track.album;

        const finalArtwork = meta.coverUrl || (!isLocalTrack ? state.currentFolderCoverUrl : null) || null;
        updateNowPlayingUI({
            title: track.title,
            artist: track.artist,
            album: track.album,
            artworkUrl: finalArtwork
        });

        // Cor ambiente dinâmica estilo Plexamp/Spotify
        const dominantRgb = await extractDominantColor(finalArtwork);
        if (loadId === state.trackLoadSeq) {
            setAmbientColor(dominantRgb);
        }

        // Media Session API (Tela de bloqueio, fone Bluetooth, notificações)
        engine.updateMediaSessionMetadata({
            title: track.title,
            artist: track.artist,
            album: track.album,
            artworkUrl: finalArtwork
        });

        // Sincroniza capa + metadados com a notificação nativa do Android (barra superior)
        state.currentArtworkBase64 = finalArtwork ? await encodeArtworkThumbnail(finalArtwork) : '';
        if (loadId === state.trackLoadSeq) {
            syncNativeMediaBar(true);
        }

        // Histórico recente + Prefetch silencioso da próxima faixa
        if (!isVolatileShare) {
            Store.addRecent(track);
        }
        if (!isLocalTrack) {
            prefetchNextTrack();
        }
        renderAllQueues();
        refreshCurrentViewList();
    } catch {
        if (loadId !== state.trackLoadSeq) return;
        updateNowPlayingUI({
            title: 'Erro ao carregar faixa',
            artist: fallbackMeta.artist,
            album: fallbackMeta.album,
            artworkUrl: null
        });
        showToast('Não foi possível reproduzir esta faixa.');
    }
}

function encodeArtworkThumbnail(imageUrl) {
    return new Promise((resolve) => {
        if (!imageUrl) {
            resolve('');
            return;
        }
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                const size = 256;
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, size, size);
                resolve(canvas.toDataURL('image/jpeg', 0.82));
            } catch {
                resolve('');
            }
        };
        img.onerror = () => resolve('');
        img.src = imageUrl;
    });
}

function syncNativeMediaBar(includeArtwork = false) {
    if (!window.DriveMusicNative || typeof window.DriveMusicNative.updateMediaState !== 'function') {
        return;
    }
    const track = getCurrentTrack();
    if (!track) return;
    const meta = getDisplayMeta(track);
    const isPlaying = Boolean(dom.audioPlayer && !dom.audioPlayer.paused && !dom.audioPlayer.ended);
    const pos = Number(dom.audioPlayer?.currentTime) || 0;
    const dur = Number(dom.audioPlayer?.duration) || 0;
    const safeDur = isFinite(dur) ? dur : 0;

    try {
        window.DriveMusicNative.updateMediaState(
            meta.title,
            meta.artist,
            meta.album,
            isPlaying,
            pos,
            safeDur,
            state.speed || 1,
            includeArtwork ? state.currentArtworkBase64 : null
        );
    } catch {
        // Ignora erro caso bridge não esteja disponível
    }
}

function handleNativeMediaAction(action, value) {
    if (typeof action !== 'string') return;
    if (action === 'play') {
        if (dom.audioPlayer.src) {
            engine.initAudioGraph();
            dom.audioPlayer.play().catch(() => {});
        }
    } else if (action === 'pause') {
        dom.audioPlayer.pause();
    } else if (action === 'toggle') {
        togglePlayPause();
    } else if (action === 'prev') {
        playPreviousTrack();
    } else if (action === 'next') {
        playNextTrack();
    } else if (action === 'seek') {
        const numericVal = Number(value);
        if (!Number.isFinite(numericVal) || numericVal < 0) return;
        const sec = numericVal / 1000;
        if (!isNaN(dom.audioPlayer.duration) && isFinite(dom.audioPlayer.duration)) {
            dom.audioPlayer.currentTime = Math.max(0, Math.min(dom.audioPlayer.duration, sec));
            engine.updateMediaSessionPosition();
            syncNativeMediaBar(false);
        }
    } else if (action === 'close') {
        dom.audioPlayer.pause();
        dom.audioPlayer.currentTime = 0;
        updatePlayPauseIcons(false);
        toggleFullscreenPlayer(false);
        dom.playerControls.classList.add('hidden');
        dom.appShell.classList.remove('has-player');
    }
}

function updateNowPlayingUI({ title, artist, album, artworkUrl }) {
    dom.currentTrackTitle.textContent = title;
    dom.currentTrackArtist.textContent = artist;
    dom.fullscreenTrackTitle.textContent = title;
    dom.fullscreenTrackArtist.textContent = `${artist}${album && album !== artist ? ` • ${album}` : ''}`;
    dom.fsAlbumLabel.textContent = album ? `Tocando de ${album}` : 'Tocando do Google Drive';
    document.title = title && title !== 'Carregando...' ? `${title} • Drive Music` : 'Drive Music';

    const setArt = (imgEl, placeholderEl) => {
        if (artworkUrl) {
            imgEl.src = artworkUrl;
            imgEl.classList.remove('hidden');
            placeholderEl.classList.add('hidden');
        } else {
            imgEl.removeAttribute('src');
            imgEl.classList.add('hidden');
            placeholderEl.classList.remove('hidden');
        }
    };
    setArt(dom.miniArtworkImg, dom.miniArtworkPlaceholder);
    setArt(dom.fsArtworkImg, dom.fsArtworkPlaceholder);
}

function updatePlayPauseIcons(isPlaying) {
    dom.playIcon.classList.toggle('hidden', isPlaying);
    dom.pauseIcon.classList.toggle('hidden', !isPlaying);
    dom.fullscreenPlayIcon.classList.toggle('hidden', isPlaying);
    dom.fullscreenPauseIcon.classList.toggle('hidden', !isPlaying);
}

function togglePlayPause() {
    if (!dom.audioPlayer.src) return;
    engine.initAudioGraph();
    if (dom.audioPlayer.paused) {
        dom.audioPlayer.play().catch(() => {});
    } else {
        dom.audioPlayer.pause();
    }
}

function playPreviousTrack() {
    if (state.queue.length === 0) return;
    // Comportamento Spotify: se passou de 3 segundos, reinicia a faixa atual
    if (dom.audioPlayer.currentTime > 3) {
        dom.audioPlayer.currentTime = 0;
        engine.updateMediaSessionPosition();
        return;
    }
    const prevIdx = (state.currentIndex - 1 + state.queue.length) % state.queue.length;
    playTrackAtIndex(prevIdx);
}

function playNextTrack() {
    if (state.queue.length === 0) return;
    const nextIdx = state.currentIndex + 1 < state.queue.length
        ? state.currentIndex + 1
        : 0;
    playTrackAtIndex(nextIdx);
}

function handleTrackEnded() {
    // Se Sleep Timer estiver configurado para "Fim da faixa", pausa agora
    if (engine.consumeTrackEndSleep()) {
        updatePlayPauseIcons(false);
        return;
    }

    if (state.repeatMode === 'one') {
        dom.audioPlayer.currentTime = 0;
        dom.audioPlayer.play().catch(() => {});
        return;
    }

    const nextIdx = getNextIndex();
    if (nextIdx >= 0) {
        playTrackAtIndex(nextIdx);
    } else {
        updatePlayPauseIcons(false);
        Store.clearResume();
    }
}

// =========================================================================
// FILA INTERATIVA (REORDENAÇÃO DRAG & DROP + BOTÕES + REMOVER)
// =========================================================================
function moveQueueItem(fromIndex, toIndex) {
    if (fromIndex === toIndex || toIndex <= state.currentIndex || toIndex >= state.queue.length) return;
    const [moved] = state.queue.splice(fromIndex, 1);
    state.queue.splice(toIndex, 0, moved);
    renderAllQueues();
    prefetchNextTrack();
}

function removeQueueItem(index) {
    if (index < 0 || index >= state.queue.length || index === state.currentIndex) return;
    state.queue.splice(index, 1);
    if (index < state.currentIndex) state.currentIndex--;
    updateSidebarCounts();
    renderAllQueues();
    prefetchNextTrack();
}

function renderAllQueues() {
    dom.fsQueueCount.textContent = `${state.queue.length} ${state.queue.length === 1 ? 'faixa' : 'faixas'}`;
    if (dom.fsTabQueueCount) dom.fsTabQueueCount.textContent = String(state.queue.length);
    renderQueueContainer(
        dom.nowPlayingList,
        dom.upNextList,
        dom.prevInQueueList,
        dom.queuePrevHeader,
        dom.queueContent,
        dom.emptyQueue
    );
    renderQueueContainer(
        dom.fullscreenNowPlayingList,
        dom.fullscreenUpNextList,
        dom.fullscreenPrevInQueueList,
        dom.fsQueuePrevHeader,
        null,
        null
    );

    const hasItems = state.queue.length > 0;
    dom.clearQueueBtn.classList.toggle('hidden', !hasItems);
    dom.saveQueuePlaylistBtn.classList.toggle('hidden', !hasItems);
}

function renderQueueContainer(nowEl, nextEl, prevEl, prevHeaderEl, contentWrapper, emptyEl) {
    nowEl.innerHTML = '';
    nextEl.innerHTML = '';
    if (prevEl) prevEl.innerHTML = '';

    const isEmpty = state.queue.length === 0;
    if (contentWrapper && emptyEl) {
        contentWrapper.classList.toggle('hidden', isEmpty);
        emptyEl.classList.toggle('hidden', !isEmpty);
    }
    if (prevHeaderEl) prevHeaderEl.classList.add('hidden');
    if (isEmpty) return;

    let draggedIndex = null;
    let hasPrevItems = false;

    state.queue.forEach((track, idx) => {
        const isNow = idx === state.currentIndex;
        const isPrev = idx < state.currentIndex;
        const isNext = idx > state.currentIndex;
        const meta = getDisplayMeta(track);

        const li = document.createElement('li');
        li.className = `queue-row ${isNow ? 'playing' : ''}`;

        // Drag handle (somente para próximas faixas)
        const handle = document.createElement('div');
        handle.className = 'drag-handle';
        if (isNext) {
            li.draggable = true;
            handle.innerHTML = ICONS.grip;
            li.addEventListener('dragstart', () => { draggedIndex = idx; });
            li.addEventListener('dragover', (e) => {
                e.preventDefault();
                li.classList.add('drag-over');
            });
            li.addEventListener('dragleave', () => li.classList.remove('drag-over'));
            li.addEventListener('drop', (e) => {
                e.preventDefault();
                li.classList.remove('drag-over');
                if (draggedIndex !== null && draggedIndex !== idx) {
                    moveQueueItem(draggedIndex, idx);
                }
                draggedIndex = null;
            });
        } else if (isNow) {
            const eq = document.createElement('div');
            eq.className = 'eq-bars-mini';
            eq.innerHTML = '<span></span><span></span><span></span>';
            handle.appendChild(eq);
        } else {
            handle.textContent = String(idx + 1);
            handle.style.fontSize = '11px';
        }
        li.appendChild(handle);

        // Info clicável para pular para qualquer música da lista
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'track-play-trigger';
        const titleEl = document.createElement('span');
        titleEl.className = 'track-title';
        titleEl.textContent = meta.title;
        const artistEl = document.createElement('span');
        artistEl.className = 'track-sub';
        artistEl.textContent = meta.artist;
        btn.appendChild(titleEl);
        btn.appendChild(artistEl);
        btn.addEventListener('click', () => {
            if (!isNow) playTrackAtIndex(idx);
        });
        li.appendChild(btn);

        // Controles de reordenação e remoção
        const actions = document.createElement('div');
        actions.className = 'queue-row-actions';
        if (isNext) {
            if (idx > state.currentIndex + 1) {
                const upBtn = document.createElement('button');
                upBtn.type = 'button';
                upBtn.className = 'icon-btn-sm';
                upBtn.title = 'Subir na fila';
                upBtn.innerHTML = ICONS.up;
                upBtn.addEventListener('click', () => moveQueueItem(idx, idx - 1));
                actions.appendChild(upBtn);
            }
            if (idx < state.queue.length - 1) {
                const downBtn = document.createElement('button');
                downBtn.type = 'button';
                downBtn.className = 'icon-btn-sm';
                downBtn.title = 'Descer na fila';
                downBtn.innerHTML = ICONS.down;
                downBtn.addEventListener('click', () => moveQueueItem(idx, idx + 1));
                actions.appendChild(downBtn);
            }
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'icon-btn-sm';
            rmBtn.title = 'Remover da fila';
            rmBtn.innerHTML = ICONS.close;
            rmBtn.addEventListener('click', () => removeQueueItem(idx));
            actions.appendChild(rmBtn);
        } else if (isPrev) {
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'icon-btn-sm';
            rmBtn.title = 'Remover da lista';
            rmBtn.innerHTML = ICONS.close;
            rmBtn.addEventListener('click', () => removeQueueItem(idx));
            actions.appendChild(rmBtn);
        }
        li.appendChild(actions);

        if (isNow) {
            nowEl.appendChild(li);
        } else if (isNext) {
            nextEl.appendChild(li);
        } else if (isPrev && prevEl) {
            hasPrevItems = true;
            prevEl.appendChild(li);
        }
    });

    if (prevHeaderEl) {
        prevHeaderEl.classList.toggle('hidden', !hasPrevItems);
    }
}

// =========================================================================
// MENU DE CONTEXTO & MODAIS (EQ, SLEEP TIMER, PLAYLISTS, ATALHOS)
// =========================================================================
function closeContextMenu() {
    dom.contextMenuContainer.innerHTML = '';
}

function showTrackContextMenu(track, anchorEl, options = {}) {
    closeContextMenu();
    const supported = isSupportedAudio(track);
    const rect = anchorEl.getBoundingClientRect();

    const menu = document.createElement('div');
    menu.className = 'context-menu';

    const addItem = (label, onClick, { disabled = false, danger = false } = {}) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `context-menu-item ${disabled ? 'disabled' : ''} ${danger ? 'danger' : ''}`;
        btn.textContent = label;
        btn.addEventListener('click', () => {
            if (!disabled) onClick();
            closeContextMenu();
        });
        menu.appendChild(btn);
    };

    addItem('Tocar a seguir', () => playNextInQueue(track), { disabled: !supported });
    addItem('Adicionar à fila', () => addToQueue(track), { disabled: !supported });
    addItem(
        Store.isFavorite(track.id) ? 'Remover dos Favoritos' : 'Adicionar aos Favoritos',
        () => toggleFavoriteTrack(track)
    );
    addItem('Adicionar a uma Playlist...', () => openPlaylistModalForTrack(track), { disabled: !supported });

    if (options.playlistId) {
        addItem('Remover desta playlist', () => {
            Store.removeTrackFromPlaylist(options.playlistId, track.id);
            updateSidebarCounts();
            renderPlaylistDetail(options.playlistId);
            showToast('Faixa removida da playlist');
        }, { danger: true });
    }

    dom.contextMenuContainer.appendChild(menu);

    // Posicionamento inteligente para nunca sair da tela
    const menuRect = menu.getBoundingClientRect();
    const top = Math.min(window.innerHeight - menuRect.height - 12, rect.bottom + 6);
    const left = Math.max(12, Math.min(window.innerWidth - menuRect.width - 12, rect.right - menuRect.width));
    menu.style.top = `${Math.max(12, top)}px`;
    menu.style.left = `${left}px`;
}

function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove('hidden');
}

function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('hidden');
}

function closeAllModals() {
    ['eq-modal', 'sleep-modal', 'playlist-modal', 'shortcuts-modal'].forEach(closeModal);
}

// --- Equalizer UI ---
function buildEqualizerUI() {
    const prefs = Store.getPrefs();
    dom.eqEnabledToggle.checked = prefs.eqEnabled;
    engine.setEqEnabled(prefs.eqEnabled);
    engine.setAllBands(prefs.eqBands);

    // Presets
    dom.eqPresetsContainer.innerHTML = '';
    Object.entries(EQ_PRESETS).forEach(([key, preset]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chip-btn ${prefs.eqPreset === key ? 'active' : ''}`;
        btn.dataset.preset = key;
        btn.textContent = preset.label;
        btn.addEventListener('click', () => applyEqPreset(key));
        dom.eqPresetsContainer.appendChild(btn);
    });

    // 10 Sliders
    dom.eqSlidersGrid.innerHTML = '';
    EQ_FREQUENCIES.forEach((freq, idx) => {
        const col = document.createElement('div');
        col.className = 'eq-band-col';

        const dbVal = document.createElement('span');
        dbVal.className = 'eq-db-val';
        dbVal.id = `eq-db-${idx}`;
        const val = prefs.eqBands[idx] || 0;
        dbVal.textContent = `${val > 0 ? '+' : ''}${val}dB`;

        const wrap = document.createElement('div');
        wrap.className = 'eq-slider-wrap';

        const input = document.createElement('input');
        input.type = 'range';
        input.min = '-15';
        input.max = '15';
        input.step = '0.5';
        input.value = String(val);
        input.className = 'eq-vertical-slider';
        input.id = `eq-band-${idx}`;
        input.setAttribute('aria-label', `${freq} Hz`);

        const onBandChange = () => {
            engine.initAudioGraph();
            const db = parseFloat(input.value);
            engine.setBandGain(idx, db);
            dbVal.textContent = `${db > 0 ? '+' : ''}${db}dB`;
            Store.savePrefs({ eqPreset: 'custom', eqBands: [...engine.bands] });
            highlightEqPreset('custom');
            syncEqIndicator();
        };

        input.addEventListener('input', onBandChange);
        input.addEventListener('change', onBandChange);

        wrap.appendChild(input);

        const label = document.createElement('span');
        label.className = 'eq-freq-label';
        label.textContent = freq >= 1000 ? `${freq / 1000}k` : String(freq);

        col.appendChild(dbVal);
        col.appendChild(wrap);
        col.appendChild(label);
        dom.eqSlidersGrid.appendChild(col);
    });

    syncEqIndicator();
}

function applyEqPreset(presetKey) {
    const preset = EQ_PRESETS[presetKey];
    if (!preset) return;
    engine.initAudioGraph();
    engine.setAllBands(preset.bands);

    preset.bands.forEach((db, idx) => {
        const slider = document.getElementById(`eq-band-${idx}`);
        const readout = document.getElementById(`eq-db-${idx}`);
        if (slider) slider.value = String(db);
        if (readout) readout.textContent = `${db > 0 ? '+' : ''}${db}dB`;
    });

    Store.savePrefs({ eqPreset: presetKey, eqBands: [...preset.bands] });
    highlightEqPreset(presetKey);
    syncEqIndicator();
}

function highlightEqPreset(activeKey) {
    dom.eqPresetsContainer.querySelectorAll('.chip-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.preset === activeKey);
    });
}

function syncEqIndicator() {
    const isModified = engine.eqEnabled && engine.bands.some((b) => Math.abs(b) > 0.1);
    dom.eqButton.classList.toggle('active', isModified);
    if (dom.eqEngineStatus) {
        dom.eqEngineStatus.textContent = engine.getStatusLabel();
    }
}

// --- Sleep Timer UI ---
function buildSleepTimerUI() {
    dom.sleepOptionsContainer.innerHTML = '';
    SLEEP_OPTIONS.forEach((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `chip-btn ${state.sleepMode === opt.value ? 'active' : ''}`;
        btn.dataset.sleep = opt.value;
        btn.textContent = opt.label;
        btn.addEventListener('click', () => {
            state.sleepMode = opt.value;
            engine.setSleepTimer(
                opt.value,
                (tick) => {
                    if (tick) {
                        dom.sleepStatusPill.classList.remove('hidden');
                        dom.sleepStatusText.textContent = tick.label;
                        dom.sleepButton.classList.add('active');
                    } else {
                        dom.sleepStatusPill.classList.add('hidden');
                        dom.sleepButton.classList.remove('active');
                        state.sleepMode = 'off';
                    }
                    syncSleepChips();
                },
                () => {
                    showToast('Sleep Timer encerrado: música pausada.');
                }
            );
            syncSleepChips();
            closeModal('sleep-modal');
            showToast(opt.value === 'off' ? 'Sleep Timer desativado' : `Sleep Timer: ${opt.label}`);
        });
        dom.sleepOptionsContainer.appendChild(btn);
    });
}

function syncSleepChips() {
    dom.sleepOptionsContainer.querySelectorAll('.chip-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.sleep === state.sleepMode);
    });
}

// --- Playlist Modal ---
function openPlaylistModalForTrack(track) {
    state.pendingTrackForPlaylist = track;
    state.pendingQueueSave = false;
    dom.playlistModalTitle.textContent = 'Adicionar à Playlist';
    renderPlaylistModalExisting();
    openModal('playlist-modal');
}

function openCreatePlaylistModal(fromQueue = false) {
    state.pendingTrackForPlaylist = null;
    state.pendingQueueSave = fromQueue;
    dom.playlistModalTitle.textContent = fromQueue ? 'Salvar Fila como Playlist' : 'Nova Playlist';
    dom.playlistModalExisting.innerHTML = '';
    openModal('playlist-modal');
    setTimeout(() => dom.newPlaylistNameInput.focus(), 50);
}

function renderPlaylistModalExisting() {
    const playlists = Store.getPlaylists();
    dom.playlistModalExisting.innerHTML = '';

    if (!state.pendingTrackForPlaylist || playlists.length === 0) return;

    playlists.forEach((pl) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-secondary';
        btn.style.justifyContent = 'space-between';
        btn.style.width = '100%';
        const nameSpan = document.createElement('span');
        nameSpan.textContent = pl.name;
        const countSpan = document.createElement('span');
        countSpan.className = 'nav-badge';
        countSpan.textContent = `${pl.tracks.length} faixas`;
        btn.appendChild(nameSpan);
        btn.appendChild(countSpan);

        btn.addEventListener('click', () => {
            const res = Store.addTrackToPlaylist(pl.id, state.pendingTrackForPlaylist);
            updateSidebarCounts();
            if (state.view === 'playlist' && state.activePlaylistId === pl.id) {
                renderPlaylistDetail(pl.id);
            }
            closeModal('playlist-modal');
            showToast(res === 'exists' ? 'Esta faixa já está na playlist' : `Adicionada em "${pl.name}"`);
        });

        dom.playlistModalExisting.appendChild(btn);
    });
}

// --- Volume & Speed ---
function syncVolumeUI() {
    const vol = engine.muted ? 0 : engine.volume;
    dom.volumeSlider.value = String(vol);
    dom.volIconOn.classList.toggle('hidden', vol === 0);
    dom.volIconMute.classList.toggle('hidden', vol > 0);
}

function cyclePlaybackSpeed() {
    const idx = SPEED_STEPS.indexOf(state.speed);
    state.speed = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    engine.setPlaybackRate(state.speed);
    Store.savePrefs({ speed: state.speed });
    syncSpeedUI();
    syncNativeMediaBar(false);
    showToast(`Velocidade: ${state.speed}x`);
}

function syncSpeedUI() {
    const label = `${state.speed}x`;
    dom.speedButton.textContent = label;
    dom.fsSpeedBtn.textContent = label;
    dom.speedButton.classList.toggle('active', state.speed !== 1);
}

// --- Fullscreen & Visualizer ---
function setFullscreenTab(tab) {
    const showQueue = tab === 'queue';
    if (dom.fsBody) dom.fsBody.classList.toggle('show-queue', showQueue);
    if (dom.fsTabPlayer) {
        dom.fsTabPlayer.classList.toggle('active', !showQueue);
        dom.fsTabPlayer.setAttribute('aria-selected', String(!showQueue));
    }
    if (dom.fsTabQueue) {
        dom.fsTabQueue.classList.toggle('active', showQueue);
        dom.fsTabQueue.setAttribute('aria-selected', String(showQueue));
    }
    if (showQueue) {
        renderAllQueues();
    } else if (!dom.fullscreenPlayerView.classList.contains('hidden')) {
        engine.startVisualizer();
    }
}

function toggleFullscreenPlayer(forceState) {
    const shouldOpen = typeof forceState === 'boolean'
        ? forceState
        : dom.fullscreenPlayerView.classList.contains('hidden');

    dom.fullscreenPlayerView.classList.toggle('hidden', !shouldOpen);
    if (shouldOpen) {
        setFullscreenTab('player');
        renderAllQueues();
        engine.startVisualizer();
    } else {
        engine.stopVisualizer();
    }
}

// =========================================================================
// ATALHOS DE TECLADO GLOBAIS
// =========================================================================
function handleGlobalKeydown(e) {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (e.key === 'Escape') {
        closeAllModals();
        closeContextMenu();
        if (!dom.fullscreenPlayerView.classList.contains('hidden')) {
            toggleFullscreenPlayer(false);
        }
        return;
    }

    if (isTyping || !DriveAPI.isAuthenticated()) return;

    if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) playNextTrack();
        else if (!isNaN(dom.audioPlayer.duration)) {
            dom.audioPlayer.currentTime = Math.min(dom.audioPlayer.duration, dom.audioPlayer.currentTime + 5);
        }
    } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) playPreviousTrack();
        else dom.audioPlayer.currentTime = Math.max(0, dom.audioPlayer.currentTime - 5);
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const v = Math.min(1, engine.volume + 0.1);
        engine.setMuted(false);
        engine.setVolume(v);
        Store.savePrefs({ volume: v, muted: false });
        syncVolumeUI();
    } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const v = Math.max(0, engine.volume - 0.1);
        engine.setVolume(v);
        Store.savePrefs({ volume: v });
        syncVolumeUI();
    } else if (e.key.toLowerCase() === 'm') {
        engine.setMuted(!engine.muted);
        Store.savePrefs({ muted: engine.muted });
        syncVolumeUI();
    } else if (e.key.toLowerCase() === 's') {
        toggleShuffle();
    } else if (e.key.toLowerCase() === 'r') {
        cycleRepeatMode();
    } else if (e.key.toLowerCase() === 'e') {
        openModal('eq-modal');
    } else if (e.key.toLowerCase() === 'f') {
        if (state.queue.length > 0) toggleFullscreenPlayer();
    } else if (e.key === '/') {
        e.preventDefault();
        navigateTo('search');
    } else if (e.key === '?') {
        openModal('shortcuts-modal');
    }
}

// =========================================================================
// BOOTSTRAP E EVENTOS DO DOM
// =========================================================================
function bindDOM() {
    const g = (id) => document.getElementById(id);
    Object.assign(dom, {
        loginScreen: g('login-screen'),
        authorizeButton: g('authorize-button'),
        loginDeviceOnlyBtn: g('login-device-only-btn'),
        buttonSpinner: g('button-spinner'),
        buttonText: g('button-text'),
        appShell: g('app-shell'),
        mobileNav: g('mobile-nav'),
        mobileNavDeviceBtn: g('mobile-nav-device-btn'),
        topbarTitle: g('topbar-title'),
        signOutButton: g('sign-out-button'),
        topbarQueueBtn: g('topbar-queue-btn'),
        topbarEqBtn: g('topbar-eq-btn'),
        installPwaBtn: g('install-pwa-btn'),
        openShortcutsBtn: g('open-shortcuts-btn'),
        sleepStatusPill: g('sleep-status-pill'),
        sleepStatusText: g('sleep-status-text'),

        // Sidebar
        navDeviceBtn: g('nav-device-btn'),
        navDeviceCount: g('nav-device-count'),
        navFavoritesCount: g('nav-favorites-count'),
        navQueueCount: g('nav-queue-count'),
        sidebarCreatePlaylistBtn: g('sidebar-create-playlist-btn'),
        sidebarPlaylistsList: g('sidebar-playlists-list'),

        // Home
        homeGreeting: g('home-greeting'),
        homeDeviceCard: g('home-device-card'),
        homeDeviceSub: g('home-device-sub'),
        homeFavSub: g('home-fav-sub'),
        homePlSub: g('home-pl-sub'),
        homeNewPlaylistCard: g('home-new-playlist-card'),
        resumeBanner: g('resume-banner'),
        resumeTrackTitle: g('resume-track-title'),
        resumeTrackTime: g('resume-track-time'),
        resumePlayBtn: g('resume-play-btn'),
        playRecentBtn: g('play-recent-btn'),
        recentTracksList: g('recent-tracks-list'),
        recentEmpty: g('recent-empty'),

        // Explorer
        breadcrumbNav: g('breadcrumb-nav'),
        browserHeroArt: g('browser-hero-art'),
        browserFolderTitle: g('browser-folder-title'),
        browserFolderStats: g('browser-folder-stats'),
        folderActions: g('folder-actions'),
        playAllFolderBtn: g('play-all-folder-btn'),
        playAllShuffledBtn: g('play-all-shuffled-btn'),
        browserToolbar: g('browser-toolbar'),
        folderFilterInput: g('folder-filter-input'),
        folderSortSelect: g('folder-sort-select'),
        browserLoader: g('browser-loader'),
        foldersSection: g('folders-section'),
        foldersGrid: g('folders-grid'),
        tracksSection: g('tracks-section'),
        fileList: g('file-list'),
        emptyFolder: g('empty-folder'),

        // Device Audio (Celular)
        deviceStats: g('device-stats'),
        deviceActions: g('device-actions'),
        playDeviceAllBtn: g('play-device-all-btn'),
        shuffleDeviceBtn: g('shuffle-device-btn'),
        refreshDeviceBtn: g('refresh-device-btn'),
        devicePermissionBox: g('device-permission-box'),
        grantDeviceAudioBtn: g('grant-device-audio-btn'),
        deviceToolbar: g('device-toolbar'),
        deviceFilterInput: g('device-filter-input'),
        deviceSortSelect: g('device-sort-select'),
        deviceFoldersChips: g('device-folders-chips'),
        deviceTracksList: g('device-tracks-list'),
        deviceEmpty: g('device-empty'),

        // Search
        globalSearchInput: g('global-search-input'),
        searchLoader: g('search-loader'),
        searchResultsList: g('search-results-list'),
        searchEmpty: g('search-empty'),

        // Favorites & Playlist Detail
        favoritesStats: g('favorites-stats'),
        favoritesActions: g('favorites-actions'),
        playFavoritesBtn: g('play-favorites-btn'),
        shuffleFavoritesBtn: g('shuffle-favorites-btn'),
        favoritesList: g('favorites-list'),
        favoritesEmpty: g('favorites-empty'),

        playlistDetailTitle: g('playlist-detail-title'),
        playlistDetailStats: g('playlist-detail-stats'),
        playPlaylistBtn: g('play-playlist-btn'),
        shufflePlaylistBtn: g('shuffle-playlist-btn'),
        renamePlaylistBtn: g('rename-playlist-btn'),
        deletePlaylistBtn: g('delete-playlist-btn'),
        playlistTracksList: g('playlist-tracks-list'),
        playlistEmpty: g('playlist-empty'),

        // Queue
        saveQueuePlaylistBtn: g('save-queue-playlist-btn'),
        clearQueueBtn: g('clear-queue-btn'),
        queueContent: g('queue-content'),
        nowPlayingList: g('now-playing-list'),
        upNextList: g('up-next-list'),
        queuePrevHeader: g('queue-prev-header'),
        prevInQueueList: g('prev-in-queue-list'),
        emptyQueue: g('empty-queue'),

        // Bottom Player
        audioPlayer: g('audio-player'),
        playerControls: g('player-controls'),
        expandPlayerButton: g('expand-player-button'),
        expandPlayerIconBtn: g('expand-player-icon-btn'),
        miniArtworkImg: g('mini-artwork-img'),
        miniArtworkPlaceholder: g('mini-artwork-placeholder'),
        currentTrackTitle: g('current-track-title'),
        currentTrackArtist: g('current-track-artist'),
        playerFavBtn: g('player-fav-btn'),
        shuffleButton: g('shuffle-button'),
        prevButton: g('prev-button'),
        playPauseButton: g('play-pause-button'),
        playIcon: g('play-icon'),
        pauseIcon: g('pause-icon'),
        nextButton: g('next-button'),
        repeatButton: g('repeat-button'),
        repeatOneBadge: g('repeat-one-badge'),
        currentTime: g('current-time'),
        progressBar: g('progress-bar'),
        totalTime: g('total-time'),
        speedButton: g('speed-button'),
        sleepButton: g('sleep-button'),
        eqButton: g('eq-button'),
        playerQueueBtn: g('player-queue-btn'),
        muteButton: g('mute-button'),
        volIconOn: g('vol-icon-on'),
        volIconMute: g('vol-icon-mute'),
        volumeSlider: g('volume-slider'),

        // Fullscreen
        fullscreenPlayerView: g('fullscreen-player-view'),
        fsBody: g('fs-body'),
        fsTabPlayer: g('fs-tab-player'),
        fsTabQueue: g('fs-tab-queue'),
        fsTabQueueCount: g('fs-tab-queue-count'),
        collapsePlayerButton: g('collapse-player-button'),
        fsAlbumLabel: g('fs-album-label'),
        fsArtworkImg: g('fs-artwork-img'),
        fsArtworkPlaceholder: g('fs-artwork-placeholder'),
        audioVisualizer: g('audio-visualizer'),
        fullscreenTrackTitle: g('fullscreen-track-title'),
        fullscreenTrackArtist: g('fullscreen-track-artist'),
        fullscreenCurrentTime: g('fullscreen-current-time'),
        fullscreenProgressBar: g('fullscreen-progress-bar'),
        fullscreenTotalTime: g('fullscreen-total-time'),
        fullscreenShuffleButton: g('fullscreen-shuffle-button'),
        fullscreenPrevButton: g('fullscreen-prev-button'),
        fullscreenPlayPauseButton: g('fullscreen-play-pause-button'),
        fullscreenPlayIcon: g('fullscreen-play-icon'),
        fullscreenPauseIcon: g('fullscreen-pause-icon'),
        fullscreenNextButton: g('fullscreen-next-button'),
        fullscreenRepeatButton: g('fullscreen-repeat-button'),
        fsRepeatOneBadge: g('fs-repeat-one-badge'),
        fsFavBtn: g('fs-fav-btn'),
        fsEqBtn: g('fs-eq-btn'),
        fsSleepBtn: g('fs-sleep-btn'),
        fsSpeedBtn: g('fs-speed-btn'),
        fsQueueCount: g('fs-queue-count'),
        fullscreenNowPlayingList: g('fullscreen-now-playing-list'),
        fullscreenUpNextList: g('fullscreen-up-next-list'),
        fsQueuePrevHeader: g('fs-queue-prev-header'),
        fullscreenPrevInQueueList: g('fullscreen-prev-in-queue-list'),

        // Modals
        eqEnabledToggle: g('eq-enabled-toggle'),
        eqEngineStatus: g('eq-engine-status'),
        eqResetBtn: g('eq-reset-btn'),
        eqPresetsContainer: g('eq-presets-container'),
        eqSlidersGrid: g('eq-sliders-grid'),
        sleepOptionsContainer: g('sleep-options-container'),
        playlistModalTitle: g('playlist-modal-title'),
        playlistModalExisting: g('playlist-modal-existing'),
        createPlaylistForm: g('create-playlist-form'),
        newPlaylistNameInput: g('new-playlist-name-input'),

        contextMenuContainer: g('context-menu-container'),
        toastContainer: g('toast-container')
    });
}

function attachListeners() {
    // Login & Sign Out
    dom.authorizeButton.addEventListener('click', () => {
        if (!DriveAPI.requestLogin()) {
            showToast('Aguarde o carregamento do Google Login.');
        }
    });
    dom.signOutButton.addEventListener('click', () => {
        if (!DriveAPI.isAuthenticated()) {
            dom.loginScreen.classList.remove('hidden');
            return;
        }
        DriveAPI.signOut();
    });

    // Entrar direto no modo Músicas do Celular (offline)
    dom.loginDeviceOnlyBtn.addEventListener('click', () => {
        dom.loginScreen.classList.add('hidden');
        dom.appShell.classList.remove('hidden');
        dom.mobileNav.classList.remove('hidden');
        dom.signOutButton.textContent = 'Login Drive';
        updateSidebarCounts();
        navigateTo('device');
    });

    dom.topbarQueueBtn.addEventListener('click', () => navigateTo('queue'));
    dom.fsTabPlayer.addEventListener('click', () => setFullscreenTab('player'));
    dom.fsTabQueue.addEventListener('click', () => setFullscreenTab('queue'));

    // Músicas do Celular (MediaStore)
    dom.grantDeviceAudioBtn.addEventListener('click', () => {
        if (hasNativeDeviceAudioSupport()) {
            window.DriveMusicNative.requestDeviceAudioPermission();
        }
    });
    dom.playDeviceAllBtn.addEventListener('click', () => {
        const list = getFilteredDeviceTracks();
        if (list.length) startQueuePlayback(list, 0, false);
    });
    dom.shuffleDeviceBtn.addEventListener('click', () => {
        const list = getFilteredDeviceTracks();
        if (list.length) {
            startQueuePlayback(list, 0, true);
            showToast('Tocando músicas do celular em modo aleatório');
        }
    });
    dom.refreshDeviceBtn.addEventListener('click', () => {
        loadDeviceMusic(true);
        showToast('Biblioteca do celular atualizada');
    });
    dom.deviceFilterInput.addEventListener('input', () => {
        state.deviceFilter = dom.deviceFilterInput.value;
        renderDeviceMusic();
    });
    dom.deviceSortSelect.addEventListener('change', () => {
        state.deviceSort = dom.deviceSortSelect.value;
        renderDeviceMusic();
    });

    // Navegação Sidebar e Mobile
    document.querySelectorAll('.nav-btn[data-view], .mobile-nav-btn[data-view]').forEach((btn) => {
        btn.addEventListener('click', () => navigateTo(btn.dataset.view));
    });
    document.querySelectorAll('.quick-card[data-jump]').forEach((card) => {
        card.addEventListener('click', () => navigateTo(card.dataset.jump));
    });

    // Home
    dom.homeNewPlaylistCard.addEventListener('click', () => openCreatePlaylistModal(false));
    dom.sidebarCreatePlaylistBtn.addEventListener('click', () => openCreatePlaylistModal(false));
    dom.resumePlayBtn.addEventListener('click', () => {
        const resume = Store.getResume();
        if (resume && resume.track) {
            state.originalQueue = [resume.track];
            state.queue = [resume.track];
            state.isShuffle = false;
            syncShuffleUI();
            updateSidebarCounts();
            playTrackAtIndex(0, resume.currentTime || 0);
        }
    });
    dom.playRecentBtn.addEventListener('click', () => {
        const recent = Store.getRecent().filter(isSupportedAudio);
        if (recent.length) startQueuePlayback(recent, 0, false);
    });

    // Explorer
    dom.playAllFolderBtn.addEventListener('click', () => {
        const supported = state.currentAudios.filter(isSupportedAudio);
        startQueuePlayback(supported, 0, false);
    });
    dom.playAllShuffledBtn.addEventListener('click', () => {
        const supported = state.currentAudios.filter(isSupportedAudio);
        startQueuePlayback(supported, 0, true);
        showToast('Tocando pasta em modo aleatório');
    });
    dom.folderFilterInput.addEventListener('input', () => {
        state.folderFilter = dom.folderFilterInput.value;
        renderBrowserContents();
    });
    dom.folderSortSelect.addEventListener('change', () => {
        state.folderSort = dom.folderSortSelect.value;
        renderBrowserContents();
    });

    // Search
    dom.globalSearchInput.addEventListener('input', handleGlobalSearchInput);

    // Favorites
    dom.playFavoritesBtn.addEventListener('click', () => startQueuePlayback(Store.getFavorites(), 0, false));
    dom.shuffleFavoritesBtn.addEventListener('click', () => startQueuePlayback(Store.getFavorites(), 0, true));

    // Playlist Detail
    dom.playPlaylistBtn.addEventListener('click', () => {
        const pl = Store.getPlaylist(state.activePlaylistId);
        if (pl && pl.tracks.length) startQueuePlayback(pl.tracks, 0, false);
    });
    dom.shufflePlaylistBtn.addEventListener('click', () => {
        const pl = Store.getPlaylist(state.activePlaylistId);
        if (pl && pl.tracks.length) startQueuePlayback(pl.tracks, 0, true);
    });
    dom.renamePlaylistBtn.addEventListener('click', () => {
        const pl = Store.getPlaylist(state.activePlaylistId);
        if (!pl) return;
        const newName = window.prompt('Novo nome da playlist:', pl.name);
        if (newName && Store.renamePlaylist(pl.id, newName)) {
            updateSidebarCounts();
            renderPlaylistDetail(pl.id);
            showToast('Playlist renomeada');
        }
    });
    dom.deletePlaylistBtn.addEventListener('click', () => {
        const pl = Store.getPlaylist(state.activePlaylistId);
        if (!pl) return;
        if (window.confirm(`Deseja excluir a playlist "${pl.name}"?`)) {
            Store.deletePlaylist(pl.id);
            updateSidebarCounts();
            navigateTo('home');
            showToast('Playlist excluída');
        }
    });

    // Queue actions
    dom.clearQueueBtn.addEventListener('click', () => {
        const current = getCurrentTrack();
        if (current) {
            state.queue = [current];
            state.originalQueue = [current];
            state.currentIndex = 0;
        } else {
            state.queue = [];
            state.originalQueue = [];
            state.currentIndex = -1;
        }
        updateSidebarCounts();
        renderAllQueues();
        showToast('Próximas faixas removidas da fila');
    });
    dom.saveQueuePlaylistBtn.addEventListener('click', () => openCreatePlaylistModal(true));

    // Player Controls (Mini + Fullscreen)
    [dom.playPauseButton, dom.fullscreenPlayPauseButton].forEach((b) => b.addEventListener('click', togglePlayPause));
    [dom.prevButton, dom.fullscreenPrevButton].forEach((b) => b.addEventListener('click', playPreviousTrack));
    [dom.nextButton, dom.fullscreenNextButton].forEach((b) => b.addEventListener('click', playNextTrack));
    [dom.shuffleButton, dom.fullscreenShuffleButton].forEach((b) => b.addEventListener('click', toggleShuffle));
    [dom.repeatButton, dom.fullscreenRepeatButton].forEach((b) => b.addEventListener('click', cycleRepeatMode));
    [dom.expandPlayerButton, dom.expandPlayerIconBtn, dom.currentTrackTitle].forEach((el) =>
        el.addEventListener('click', () => toggleFullscreenPlayer(true))
    );
    dom.collapsePlayerButton.addEventListener('click', () => toggleFullscreenPlayer(false));
    dom.playerQueueBtn.addEventListener('click', () => navigateTo('queue'));

    [dom.playerFavBtn, dom.fsFavBtn].forEach((b) => b.addEventListener('click', () => {
        const current = getCurrentTrack();
        if (current) toggleFavoriteTrack(current);
    }));

    // Seek Bars
    const onSeek = (e) => {
        if (!isNaN(dom.audioPlayer.duration)) {
            dom.audioPlayer.currentTime = (parseFloat(e.target.value) / 100) * dom.audioPlayer.duration;
            engine.updateMediaSessionPosition();
            syncNativeMediaBar(false);
        }
    };
    dom.progressBar.addEventListener('input', onSeek);
    dom.fullscreenProgressBar.addEventListener('input', onSeek);

    // Volume & Speed
    dom.volumeSlider.addEventListener('input', () => {
        const v = parseFloat(dom.volumeSlider.value);
        engine.setMuted(false);
        engine.setVolume(v);
        Store.savePrefs({ volume: v, muted: false });
        syncVolumeUI();
    });
    dom.muteButton.addEventListener('click', () => {
        engine.setMuted(!engine.muted);
        Store.savePrefs({ muted: engine.muted });
        syncVolumeUI();
    });
    [dom.speedButton, dom.fsSpeedBtn].forEach((b) => b.addEventListener('click', cyclePlaybackSpeed));

    // Audio Element Events
    dom.audioPlayer.addEventListener('timeupdate', () => {
        const dur = dom.audioPlayer.duration;
        const cur = dom.audioPlayer.currentTime;
        if (!dur || isNaN(dur)) return;

        const pct = (cur / dur) * 100;
        dom.progressBar.value = String(pct);
        dom.fullscreenProgressBar.value = String(pct);
        const curStr = formatTime(cur);
        dom.currentTime.textContent = curStr;
        dom.fullscreenCurrentTime.textContent = curStr;

        // Persiste ponto de retomada a cada 5s (somente faixas do Drive)
        const now = Date.now();
        if (now - state.lastResumeSaveAt > 5000 && cur > 3) {
            state.lastResumeSaveAt = now;
            const current = getCurrentTrack();
            if (current && !current.localUrl) Store.saveResume(current, cur, dur);
        }
    });

    dom.audioPlayer.addEventListener('loadedmetadata', () => {
        const totalStr = formatTime(dom.audioPlayer.duration);
        dom.totalTime.textContent = totalStr;
        dom.fullscreenTotalTime.textContent = totalStr;
        engine.updateMediaSessionPosition();
        syncNativeMediaBar(false);
    });

    dom.audioPlayer.addEventListener('play', () => {
        engine.initAudioGraph();
        updatePlayPauseIcons(true);
        engine.updateMediaSessionPlaybackState(true);
        syncNativeMediaBar(false);
        syncEqIndicator();
        refreshCurrentViewList();
    });

    dom.audioPlayer.addEventListener('pause', () => {
        updatePlayPauseIcons(false);
        engine.updateMediaSessionPlaybackState(false);
        syncNativeMediaBar(false);
        refreshCurrentViewList();
    });

    dom.audioPlayer.addEventListener('ended', handleTrackEnded);

    // Modals triggers
    [dom.eqButton, dom.topbarEqBtn, dom.fsEqBtn].forEach((b) => b.addEventListener('click', () => {
        engine.initAudioGraph();
        syncEqIndicator();
        openModal('eq-modal');
    }));
    [dom.sleepButton, dom.sleepStatusPill, dom.fsSleepBtn].forEach((b) => b.addEventListener('click', () => openModal('sleep-modal')));
    dom.openShortcutsBtn.addEventListener('click', () => openModal('shortcuts-modal'));

    dom.eqEnabledToggle.addEventListener('change', () => {
        engine.initAudioGraph();
        engine.setEqEnabled(dom.eqEnabledToggle.checked);
        Store.savePrefs({ eqEnabled: dom.eqEnabledToggle.checked });
        syncEqIndicator();
    });
    dom.eqResetBtn.addEventListener('click', () => applyEqPreset('flat'));

    // Create Playlist Form
    dom.createPlaylistForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = dom.newPlaylistNameInput.value.trim();
        if (!name) return;

        let initialTracks = [];
        if (state.pendingQueueSave) initialTracks = [...state.queue];
        else if (state.pendingTrackForPlaylist) initialTracks = [state.pendingTrackForPlaylist];

        const created = Store.createPlaylist(name, initialTracks);
        dom.newPlaylistNameInput.value = '';
        closeModal('playlist-modal');
        updateSidebarCounts();

        if (created) {
            showToast(`Playlist "${created.name}" criada!`);
            if (!state.pendingTrackForPlaylist) navigateTo('playlist', created.id);
        }
    });

    // Fechar modais ao clicar no X ou fora
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) backdrop.classList.add('hidden');
        });
    });

    // Fechar menu de contexto ao clicar fora
    document.body.addEventListener('click', (e) => {
        if (!e.target.closest('.context-menu') && !e.target.closest('.more-options-btn')) {
            closeContextMenu();
        }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', handleGlobalKeydown);

    // Pausa visualizador ao trocar de janela/apps recentes para evitar chiado de áudio no Android
    const pauseVisualsForBackground = () => engine.stopVisualizer();
    const resumeVisualsIfVisible = () => {
        if (!document.hidden && !dom.fullscreenPlayerView.classList.contains('hidden')) {
            engine.startVisualizer();
        }
    };
    window.addEventListener('blur', pauseVisualsForBackground);
    window.addEventListener('focus', resumeVisualsIfVisible);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) pauseVisualsForBackground();
        else resumeVisualsIfVisible();
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        state.deferredInstallPrompt = e;
        dom.installPwaBtn.classList.remove('hidden');
    });

    dom.installPwaBtn.addEventListener('click', async () => {
        if (!state.deferredInstallPrompt) return;
        state.deferredInstallPrompt.prompt();
        await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
        dom.installPwaBtn.classList.add('hidden');
    });
}

function onAuthenticated() {
    dom.loginScreen.classList.add('hidden');
    dom.appShell.classList.remove('hidden');
    dom.mobileNav.classList.remove('hidden');
    dom.signOutButton.textContent = 'Sair';
    updateSidebarCounts();
    navigateTo('home');
}

// Reprodução direta de arquivos recebidos do WhatsApp / Android ("Abrir com")
function checkPendingLocalTrack() {
    if (!window.DriveMusicNative || typeof window.DriveMusicNative.consumePendingLocalTrack !== 'function') {
        return;
    }
    const raw = window.DriveMusicNative.consumePendingLocalTrack();
    if (!raw) return;

    try {
        const track = JSON.parse(raw);
        if (!track || !track.localUrl || !track.localUrl.startsWith('/__local_audio__/')) return;

        // Abre a interface imediatamente mesmo sem login no Google Drive
        dom.loginScreen.classList.add('hidden');
        dom.appShell.classList.remove('hidden');
        dom.mobileNav.classList.remove('hidden');
        if (!DriveAPI.isAuthenticated()) {
            dom.signOutButton.textContent = 'Login Drive';
        }
        updateSidebarCounts();
        startQueuePlayback([track], 0, false);
        toggleFullscreenPlayer(true);
    } catch {
        showToast('Não foi possível abrir o áudio selecionado.');
    }
}

function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
}

document.addEventListener('DOMContentLoaded', () => {
    bindDOM();

    // Inicializa motor de áudio + preferências salvas
    engine = new AudioEngine(dom.audioPlayer);
    engine.attachVisualizer(dom.audioVisualizer);

    const prefs = Store.getPrefs();
    state.repeatMode = prefs.repeatMode || 'off';
    state.speed = prefs.speed || 1;
    engine.setVolume(prefs.volume);
    engine.setMuted(prefs.muted);
    engine.setPlaybackRate(state.speed);

    engine.setupMediaSessionHandlers({
        onPlay: () => dom.audioPlayer.play().catch(() => {}),
        onPause: () => dom.audioPlayer.pause(),
        onPrev: playPreviousTrack,
        onNext: playNextTrack
    });

    buildEqualizerUI();
    buildSleepTimerUI();
    syncRepeatUI();
    syncVolumeUI();
    syncSpeedUI();
    attachListeners();
    registerServiceWorker();

    // Escuta áudios abertos do WhatsApp / arquivos do celular e ações da barra de notificações
    window.__driveMusicMediaAction = handleNativeMediaAction;
    enableDeviceAudioEntryPoints();
    window.addEventListener('drivemusic:device-permission', (e) => {
        if (e.detail && e.detail.granted) {
            loadDeviceMusic(true);
            showToast('Acesso às músicas do celular liberado!');
        } else {
            showToast('Permissão de áudio negada no aparelho.');
        }
    });
    window.addEventListener('drivemusic:local-audio', checkPendingLocalTrack);
    checkPendingLocalTrack();

    // Inicializa Google Identity Services
    DriveAPI.init({
        onReady: () => {
            dom.authorizeButton.disabled = false;
            dom.buttonSpinner.classList.add('hidden');
            dom.buttonText.textContent = 'Conectar com Google Drive';
        },
        onSignedIn: onAuthenticated,
        onError: (msg) => {
            dom.authorizeButton.disabled = false;
            dom.buttonSpinner.classList.add('hidden');
            dom.buttonText.textContent = 'Conectar com Google Drive';
            showToast(msg);
        },
        onUnauthorized: () => {
            showToast('Sua sessão expirou. Faça login novamente.');
            DriveAPI.signOut();
        }
    });
});
