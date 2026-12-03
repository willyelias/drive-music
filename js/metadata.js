// =========================================================================
// METADATA.JS — Leitor nativo de ID3v2 / M4A + Extrator de Cor Dominante
// Zero dependências externas. Seguro contra payloads malformados.
// =========================================================================

const AUDIO_EXT_REGEX = /\.(mp3|wav|m4a|aac|ogg|flac|wma|opus|webm)$/i;

export function getAudioFormatLabel(name = '', mimeType = '') {
    const extMatch = String(name).match(/\.([a-z0-9]+)$/i);
    if (extMatch) return extMatch[1].toUpperCase();
    if (mimeType.includes('flac')) return 'FLAC';
    if (mimeType.includes('wav')) return 'WAV';
    if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'M4A';
    if (mimeType.includes('aac')) return 'AAC';
    if (mimeType.includes('ogg')) return 'OGG';
    return 'MP3';
}

export function formatFileSize(bytes) {
    if (!bytes || isNaN(bytes)) return '';
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Heurística inteligente para extrair Artista e Título do nome do arquivo
export function parseFilenameMetadata(filename = '', fallbackAlbum = '') {
    const base = String(filename).replace(AUDIO_EXT_REGEX, '').trim();
    // Remove prefixo numérico comum: "01 - ", "01. ", "01 "
    const cleaned = base.replace(/^\d{1,3}\s*[-._)]\s*/, '').trim();

    const separatorMatch = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (separatorMatch) {
        return {
            artist: separatorMatch[1].trim(),
            title: separatorMatch[2].trim(),
            album: fallbackAlbum || 'Google Drive'
        };
    }

    return {
        artist: fallbackAlbum || 'Artista desconhecido',
        title: cleaned || base || 'Faixa sem título',
        album: fallbackAlbum || 'Google Drive'
    };
}

function decodeTextFrame(bytes, encoding) {
    if (!bytes || bytes.length === 0) return '';
    try {
        if (encoding === 0) {
            return new TextDecoder('iso-8859-1').decode(bytes).replace(/\0/g, '').trim();
        }
        if (encoding === 1) {
            // UTF-16 com BOM
            if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
                return new TextDecoder('utf-16be').decode(bytes.subarray(2)).replace(/\0/g, '').trim();
            }
            if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
                return new TextDecoder('utf-16le').decode(bytes.subarray(2)).replace(/\0/g, '').trim();
            }
            return new TextDecoder('utf-16le').decode(bytes).replace(/\0/g, '').trim();
        }
        if (encoding === 2) {
            return new TextDecoder('utf-16be').decode(bytes).replace(/\0/g, '').trim();
        }
        return new TextDecoder('utf-8').decode(bytes).replace(/\0/g, '').trim();
    } catch {
        return '';
    }
}

function readSynchsafeInt(view, offset) {
    return (
        ((view.getUint8(offset) & 0x7f) << 21) |
        ((view.getUint8(offset + 1) & 0x7f) << 14) |
        ((view.getUint8(offset + 2) & 0x7f) << 7) |
        (view.getUint8(offset + 3) & 0x7f)
    );
}

function parseID3v2(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 10) return null;

    // Assinatura "ID3"
    if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null;

    const majorVersion = bytes[3];
    const flags = bytes[5];
    const tagSize = readSynchsafeInt(view, 6);
    const limit = Math.min(bytes.length, 10 + tagSize);

    let offset = 10;
    // Extended header (bit 6)
    if (flags & 0x40 && offset + 4 <= limit) {
        const extSize = majorVersion === 4 ? readSynchsafeInt(view, offset) : view.getUint32(offset);
        offset += majorVersion === 4 ? extSize : extSize + 4;
    }

    const result = { title: '', artist: '', album: '', coverBlob: null };

    while (offset + 10 <= limit) {
        if (bytes[offset] === 0) break;

        let frameId = '';
        let frameSize = 0;
        let headerLen = 10;

        if (majorVersion === 2) {
            headerLen = 6;
            frameId = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2]);
            frameSize = (bytes[offset + 3] << 16) | (bytes[offset + 4] << 8) | bytes[offset + 5];
        } else {
            frameId = String.fromCharCode(
                bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]
            );
            frameSize = majorVersion === 4
                ? readSynchsafeInt(view, offset + 4)
                : view.getUint32(offset + 4);
        }

        if (frameSize <= 0 || offset + headerLen + frameSize > limit) break;

        const payloadStart = offset + headerLen;
        const payload = bytes.subarray(payloadStart, payloadStart + frameSize);

        if ((frameId === 'TIT2' || frameId === 'TT2') && payload.length > 1) {
            result.title = decodeTextFrame(payload.subarray(1), payload[0]);
        } else if ((frameId === 'TPE1' || frameId === 'TP1') && payload.length > 1) {
            result.artist = decodeTextFrame(payload.subarray(1), payload[0]);
        } else if ((frameId === 'TALB' || frameId === 'TAL') && payload.length > 1) {
            result.album = decodeTextFrame(payload.subarray(1), payload[0]);
        } else if (frameId === 'APIC' && payload.length > 4 && !result.coverBlob) {
            const encoding = payload[0];
            let cursor = 1;
            let mimeEnd = cursor;
            while (mimeEnd < payload.length && payload[mimeEnd] !== 0) mimeEnd++;
            let mime = new TextDecoder('iso-8859-1').decode(payload.subarray(cursor, mimeEnd)) || 'image/jpeg';
            if (!mime.startsWith('image/')) mime = 'image/jpeg';
            cursor = mimeEnd + 1;
            cursor += 1; // picture type byte

            // Pula descrição (terminada por 0x00 ou 0x00 0x00 em UTF-16)
            if (encoding === 1 || encoding === 2) {
                while (cursor + 1 < payload.length && !(payload[cursor] === 0 && payload[cursor + 1] === 0)) {
                    cursor += 2;
                }
                cursor += 2;
            } else {
                while (cursor < payload.length && payload[cursor] !== 0) cursor++;
                cursor += 1;
            }

            if (cursor < payload.length) {
                const imgBytes = payload.subarray(cursor);
                if (imgBytes.length > 128) {
                    result.coverBlob = new Blob([imgBytes], { type: mime });
                }
            }
        } else if (frameId === 'PIC' && payload.length > 6 && !result.coverBlob) {
            const fmt = String.fromCharCode(payload[1], payload[2], payload[3]).toLowerCase();
            const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
            let cursor = 5;
            while (cursor < payload.length && payload[cursor] !== 0) cursor++;
            cursor += 1;
            if (cursor < payload.length) {
                result.coverBlob = new Blob([payload.subarray(cursor)], { type: mime });
            }
        }

        offset += headerLen + frameSize;
    }

    return result;
}

// Leitor leve de átomos MP4/M4A (moov -> udta -> meta -> ilst)
function parseMP4Tags(buffer) {
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    if (bytes.length < 16) return null;

    const ftyp = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (ftyp !== 'ftyp') return null;

    const result = { title: '', artist: '', album: '', coverBlob: null };
    const decoder = new TextDecoder('utf-8');

    function findAtom(start, end, target) {
        let pos = start;
        while (pos + 8 <= end) {
            let size = view.getUint32(pos);
            const name = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
            if (size === 0) size = end - pos;
            if (size < 8 || pos + size > end) break;
            if (name === target) return { start: pos + 8, end: pos + size };
            pos += size;
        }
        return null;
    }

    const moov = findAtom(0, bytes.length, 'moov');
    if (!moov) return null;
    const udta = findAtom(moov.start, moov.end, 'udta');
    if (!udta) return null;
    const meta = findAtom(udta.start, udta.end, 'meta');
    if (!meta || meta.start + 4 >= meta.end) return null;
    // 'meta' é FullBox (4 bytes version/flags)
    const ilst = findAtom(meta.start + 4, meta.end, 'ilst');
    if (!ilst) return null;

    let pos = ilst.start;
    while (pos + 8 <= ilst.end) {
        const size = view.getUint32(pos);
        if (size < 8 || pos + size > ilst.end) break;
        const atomName = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        const dataAtom = findAtom(pos + 8, pos + size, 'data');
        if (dataAtom && dataAtom.start + 8 <= dataAtom.end) {
            const typeFlag = view.getUint32(dataAtom.start);
            const payload = bytes.subarray(dataAtom.start + 8, dataAtom.end);
            if (atomName === '\xA9nam') result.title = decoder.decode(payload).trim();
            else if (atomName === '\xA9ART') result.artist = decoder.decode(payload).trim();
            else if (atomName === '\xA9alb') result.album = decoder.decode(payload).trim();
            else if (atomName === 'covr' && !result.coverBlob) {
                const mime = typeFlag === 14 ? 'image/png' : 'image/jpeg';
                result.coverBlob = new Blob([payload], { type: mime });
            }
        }
        pos += size;
    }

    return result;
}

export async function extractAudioMetadata(blob, filename, fallbackAlbum = '') {
    const fallback = parseFilenameMetadata(filename, fallbackAlbum);
    if (!blob || !(blob instanceof Blob)) {
        return { ...fallback, coverUrl: null };
    }

    try {
        // Lê até 1.5MB para capturar capas embutidas de alta qualidade sem travar memória
        const sliceSize = Math.min(blob.size, 1536 * 1024);
        const headBuffer = await blob.slice(0, sliceSize).arrayBuffer();

        let parsed = parseID3v2(headBuffer);
        if (!parsed) {
            parsed = parseMP4Tags(headBuffer);
        }

        if (!parsed) {
            return { ...fallback, coverUrl: null };
        }

        return {
            title: parsed.title || fallback.title,
            artist: parsed.artist || fallback.artist,
            album: parsed.album || fallback.album,
            coverUrl: parsed.coverBlob ? URL.createObjectURL(parsed.coverBlob) : null
        };
    } catch {
        return { ...fallback, coverUrl: null };
    }
}

// Extrai a cor dominante/vibrante de uma capa para o degradê estilo Plexamp/Spotify
export function extractDominantColor(imageUrl) {
    return new Promise((resolve) => {
        const defaultColor = { r: 29, g: 185, b: 84 }; // Spotify Emerald padrão
        if (!imageUrl) {
            resolve(defaultColor);
            return;
        }

        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                const size = 24;
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0, size, size);
                const data = ctx.getImageData(0, 0, size, size).data;

                let rSum = 0, gSum = 0, bSum = 0, weightSum = 0;

                for (let i = 0; i < data.length; i += 4) {
                    const r = data[i];
                    const g = data[i + 1];
                    const b = data[i + 2];
                    const max = Math.max(r, g, b);
                    const min = Math.min(r, g, b);
                    const sat = max === 0 ? 0 : (max - min) / max;
                    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

                    // Ignora pixels quase pretos ou quase brancos; favorece cores vibrantes
                    if (lum > 0.12 && lum < 0.88) {
                        const weight = 0.25 + sat * 2.5;
                        rSum += r * weight;
                        gSum += g * weight;
                        bSum += b * weight;
                        weightSum += weight;
                    }
                }

                if (weightSum > 0) {
                    resolve({
                        r: Math.round(rSum / weightSum),
                        g: Math.round(gSum / weightSum),
                        b: Math.round(bSum / weightSum)
                    });
                } else {
                    resolve(defaultColor);
                }
            } catch {
                resolve(defaultColor);
            }
        };
        img.onerror = () => resolve(defaultColor);
        img.src = imageUrl;
    });
}
