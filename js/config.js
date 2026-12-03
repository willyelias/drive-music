// =========================================================================
// CONFIG.JS — Configuração pública do cliente OAuth (sem segredos privados)
// Pode ser sobrescrito em tempo de deploy via window.__DRIVE_MUSIC_CONFIG__
// =========================================================================

const runtimeConfig = (typeof window !== 'undefined' && window.__DRIVE_MUSIC_CONFIG__) || {};

// Em OAuth 2.0 para SPAs (fluxo público GIS), o Client ID é público e protegido
// pela allowlist de "Origens JavaScript autorizadas" no Google Cloud Console.
export const GOOGLE_CLIENT_ID = typeof runtimeConfig.clientId === 'string' && runtimeConfig.clientId.trim()
    ? runtimeConfig.clientId.trim()
    : '166684093679-3gqdk86oi4ov7gq12a18si557s2bnscn.apps.googleusercontent.com';

export const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/drive.readonly';
