// =========================================================================
// DRIVE-API.JS — OAuth GIS + Cliente Google Drive API v3 + Prefetch Cache
// Hardening Cloudflare:
// - Token em sessionStorage (nunca localStorage)
// - Revogação real no logout
// - Validação estrita de IDs (/^[a-zA-Z0-9_\-]+$/) e sanitização de queries
// =========================================================================

const CLIENT_ID = '166684093679-3gqdk86oi4ov7gq12a18si557s2bnscn.apps.googleusercontent.com';
const SCOPES = 'https://www.googleapis.com/auth/drive.readonly';

export const SUPPORTED_AUDIO_TYPES = [
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/mp4',
    'audio/x-m4a',
    'audio/aac',
    'audio/ogg',
    'audio/opus',
    'application/ogg',
    'audio/flac',
    'audio/x-flac',
    'audio/webm'
];

const DRIVE_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
const COVER_NAME_REGEX = /^(cover|folder|front|album|artwork|thumb)\.(jpg|jpeg|png|webp)$/i;
const MAX_BLOB_CACHE = 4;

let tokenClient = null;
let accessToken = null;
let onUnauthorizedCallback = null;

// Cache LRU em memória para áudios baixados e pré-carregados (Map mantém ordem de inserção)
const audioCache = new Map(); // fileId -> { blob, url, meta }
const folderCoverCache = new Map(); // folderId -> objectUrl | null

function isValidDriveId(id) {
    return typeof id === 'string' && DRIVE_ID_REGEX.test(id);
}

function escapeDriveQueryString(str) {
    return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function enforceAudioCacheLimit() {
    while (audioCache.size > MAX_BLOB_CACHE) {
        const oldestKey = audioCache.keys().next().value;
        const entry = audioCache.get(oldestKey);
        if (entry) {
            if (entry.url && entry.url.startsWith('blob:')) URL.revokeObjectURL(entry.url);
            if (entry.meta && entry.meta.coverUrl && entry.meta.coverUrl.startsWith('blob:')) {
                URL.revokeObjectURL(entry.meta.coverUrl);
            }
        }
        audioCache.delete(oldestKey);
    }
}

export const DriveAPI = {
    isAuthenticated() {
        return Boolean(accessToken);
    },

    init({ onReady, onSignedIn, onError, onUnauthorized }) {
        onUnauthorizedCallback = onUnauthorized || null;

        const boot = () => {
            if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) {
                setTimeout(boot, 500);
                return;
            }

            try {
                tokenClient = google.accounts.oauth2.initTokenClient({
                    client_id: CLIENT_ID,
                    scope: SCOPES,
                    callback: (tokenResponse) => {
                        if (!tokenResponse || tokenResponse.error) {
                            if (onError) onError('Falha na autenticação com o Google.');
                            return;
                        }

                        const expiresIn = Number(tokenResponse.expires_in) || 3600;
                        const expiryTime = Date.now() + expiresIn * 1000;

                        // CF-SEC-04: Token exclusivamente em sessionStorage
                        sessionStorage.setItem('driveMusicToken', tokenResponse.access_token);
                        sessionStorage.setItem('driveMusicTokenExpiry', String(expiryTime));

                        // Limpeza preventiva de chaves antigas em localStorage
                        localStorage.removeItem('driveMusicToken');
                        localStorage.removeItem('driveMusicTokenExpiry');

                        accessToken = tokenResponse.access_token;

                        if (window.AndroidBridge && typeof window.AndroidBridge.onLoginSuccess === 'function') {
                            window.AndroidBridge.onLoginSuccess();
                        } else if (onSignedIn) {
                            onSignedIn();
                        }
                    }
                });
            } catch {
                if (onError) onError('Não foi possível inicializar o login do Google.');
                return;
            }

            // Verifica sessão ativa válida
            const savedToken = sessionStorage.getItem('driveMusicToken');
            const savedExpiry = sessionStorage.getItem('driveMusicTokenExpiry');

            if (savedToken && savedExpiry && Date.now() < parseInt(savedExpiry, 10)) {
                accessToken = savedToken;
                if (onSignedIn) onSignedIn();
            } else {
                sessionStorage.removeItem('driveMusicToken');
                sessionStorage.removeItem('driveMusicTokenExpiry');
                if (onReady) onReady();
            }
        };

        boot();
    },

    requestLogin() {
        if (!tokenClient) return false;
        tokenClient.requestAccessToken({ prompt: 'consent' });
        return true;
    },

    // CF-SEC-03: Revogação assíncrona real do token no Google
    signOut() {
        const tokenToRevoke = accessToken || sessionStorage.getItem('driveMusicToken');

        sessionStorage.removeItem('driveMusicToken');
        sessionStorage.removeItem('driveMusicTokenExpiry');
        localStorage.removeItem('driveMusicToken');
        localStorage.removeItem('driveMusicTokenExpiry');
        accessToken = null;

        this.clearCaches();

        if (tokenToRevoke && typeof google !== 'undefined' && google.accounts && google.accounts.oauth2) {
            try {
                let done = false;
                const finish = () => {
                    if (!done) {
                        done = true;
                        window.location.reload();
                    }
                };
                google.accounts.oauth2.revoke(tokenToRevoke, finish);
                setTimeout(finish, 1200);
                return;
            } catch {
                // Fallback recarrega mesmo se revogação remota falhar
            }
        }
        window.location.reload();
    },

    clearCaches() {
        audioCache.forEach((entry) => {
            if (entry.url && entry.url.startsWith('blob:')) URL.revokeObjectURL(entry.url);
            if (entry.meta && entry.meta.coverUrl && entry.meta.coverUrl.startsWith('blob:')) {
                URL.revokeObjectURL(entry.meta.coverUrl);
            }
        });
        audioCache.clear();
        folderCoverCache.forEach((url) => {
            if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
        });
        folderCoverCache.clear();
    },

    async authorizedFetch(url, signal) {
        if (!accessToken) {
            if (onUnauthorizedCallback) onUnauthorizedCallback();
            throw new Error('Sessão expirada');
        }

        const response = await fetch(url, {
            headers: { Authorization: `Bearer ${accessToken}` },
            signal
        });

        if (response.status === 401) {
            if (onUnauthorizedCallback) onUnauthorizedCallback();
            throw new Error('Token expirado');
        }

        if (!response.ok) {
            throw new Error(`Erro da API (${response.status})`);
        }
        return response;
    },

    // Lista pastas, arquivos de áudio e detecta imagem de capa na pasta
    async listFolder(folderId, signal) {
        if (!isValidDriveId(folderId)) {
            throw new Error('Identificador de pasta inválido');
        }

        const safeId = escapeDriveQueryString(folderId);
        const query = `'${safeId}' in parents and (mimeType='application/vnd.google-apps.folder' or mimeType contains 'audio/' or mimeType contains 'image/') and trashed=false`;
        const fields = 'files(id,name,mimeType,size)';
        const url = `https://www.googleapis.com/drive/v3/files?pageSize=300&fields=${encodeURIComponent(fields)}&q=${encodeURIComponent(query)}&orderBy=folder,name`;

        const response = await this.authorizedFetch(url, signal);
        const data = await response.json();
        const files = data.files || [];

        const folders = [];
        const audios = [];
        let coverFile = null;

        for (const item of files) {
            if (!item.id || !isValidDriveId(item.id)) continue;
            if (item.mimeType === 'application/vnd.google-apps.folder') {
                folders.push(item);
            } else if (item.mimeType && item.mimeType.includes('audio/')) {
                audios.push(item);
            } else if (!coverFile && item.mimeType && item.mimeType.startsWith('image/') && COVER_NAME_REGEX.test(item.name || '')) {
                coverFile = item;
            }
        }

        return { folders, audios, coverFile };
    },

    // Busca global segura em todos os áudios do Drive
    async searchAudio(term, signal) {
        const cleanTerm = String(term || '').trim().slice(0, 120);
        if (cleanTerm.length < 2) return [];

        const escaped = escapeDriveQueryString(cleanTerm);
        const query = `name contains '${escaped}' and mimeType contains 'audio/' and trashed=false`;
        const fields = 'files(id,name,mimeType,size)';
        const url = `https://www.googleapis.com/drive/v3/files?pageSize=80&fields=${encodeURIComponent(fields)}&q=${encodeURIComponent(query)}&orderBy=name`;

        const response = await this.authorizedFetch(url, signal);
        const data = await response.json();
        return (data.files || []).filter((item) => item.id && isValidDriveId(item.id));
    },

    async fetchFolderCover(folderId, coverFile) {
        if (!coverFile || !isValidDriveId(coverFile.id)) return null;
        if (folderCoverCache.has(folderId)) return folderCoverCache.get(folderId);

        try {
            const url = `https://www.googleapis.com/drive/v3/files/${coverFile.id}?alt=media`;
            const response = await this.authorizedFetch(url);
            const blob = await response.blob();
            const objUrl = URL.createObjectURL(blob);
            folderCoverCache.set(folderId, objUrl);
            return objUrl;
        } catch {
            folderCoverCache.set(folderId, null);
            return null;
        }
    },

    getCachedAudio(fileId) {
        if (!audioCache.has(fileId)) return null;
        const entry = audioCache.get(fileId);
        // Move para mais recente (LRU)
        audioCache.delete(fileId);
        audioCache.set(fileId, entry);
        return entry;
    },

    setCachedMetadata(fileId, meta) {
        const entry = audioCache.get(fileId);
        if (entry) entry.meta = meta;
    },

    async fetchAudioBlob(fileId, signal) {
        if (!isValidDriveId(fileId)) {
            throw new Error('Identificador de arquivo inválido');
        }

        const cached = this.getCachedAudio(fileId);
        if (cached) return cached;

        const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
        const response = await this.authorizedFetch(url, signal);
        const blob = await response.blob();
        const objUrl = URL.createObjectURL(blob);

        const entry = { blob, url: objUrl, meta: null };
        audioCache.set(fileId, entry);
        enforceAudioCacheLimit();
        return entry;
    },

    // Pré-carrega silenciosamente a próxima faixa para troca instantânea
    prefetchAudio(fileId) {
        if (!fileId || !isValidDriveId(fileId) || audioCache.has(fileId) || !accessToken) return;
        this.fetchAudioBlob(fileId).catch(() => {
            // Falha silenciosa em prefetch não deve interromper reprodução atual
        });
    }
};
