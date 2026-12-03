// =========================================================================
// AUDIO-ENGINE.JS — Web Audio API 10-Band EQ, Visualizer, Sleep Timer & Media Session
// =========================================================================

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS = {
    flat:       { label: 'Flat (Original)', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass:       { label: 'Bass Boost',      bands: [6, 5, 4, 2, 0, 0, 0, 1, 2, 2] },
    rock:       { label: 'Rock',            bands: [4, 3, 2, 0, -1, 0, 2, 3, 4, 4] },
    pop:        { label: 'Pop',             bands: [-1, 1, 3, 4, 3, 0, -1, 1, 2, 2] },
    jazz:       { label: 'Jazz',            bands: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3] },
    electronic: { label: 'Eletrônica',      bands: [5, 4, 2, 0, -2, 1, 2, 3, 4, 5] },
    vocal:      { label: 'Vocal / Podcast', bands: [-3, -2, 0, 2, 4, 4, 3, 1, -1, -2] },
    acoustic:   { label: 'Acústico',        bands: [3, 2, 1, 1, 2, 1, 2, 3, 2, 1] },
    classical:  { label: 'Clássica',        bands: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4] }
};

export class AudioEngine {
    constructor(audioElement) {
        this.audio = audioElement;
        this.ctx = null;
        this.sourceNode = null;
        this.filters = [];
        this.analyser = null;
        this.freqData = null;

        this.eqEnabled = true;
        this.bands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

        // Visualizer
        this.visualizerCanvas = null;
        this.visualizerRaf = null;
        this.accentRgb = { r: 29, g: 185, b: 84 };

        // Sleep Timer
        this.sleepEndTime = null;
        this.sleepOnTrackEnd = false;
        this.sleepInterval = null;
        this.onSleepTick = null;
        this.onSleepTrigger = null;
    }

    initAudioGraph() {
        if (this.ctx) {
            if (this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }
            return;
        }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;

        try {
            this.ctx = new AudioCtx();
            this.sourceNode = this.ctx.createMediaElementSource(this.audio);

            this.filters = EQ_FREQUENCIES.map((freq, idx) => {
                const filter = this.ctx.createBiquadFilter();
                if (idx === 0) filter.type = 'lowshelf';
                else if (idx === EQ_FREQUENCIES.length - 1) filter.type = 'highshelf';
                else filter.type = 'peaking';

                filter.frequency.value = freq;
                filter.Q.value = 1.4;
                filter.gain.value = this.eqEnabled ? (this.bands[idx] || 0) : 0;
                return filter;
            });

            this.analyser = this.ctx.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.82;
            this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

            let prev = this.sourceNode;
            for (const filter of this.filters) {
                prev.connect(filter);
                prev = filter;
            }
            prev.connect(this.analyser);
            this.analyser.connect(this.ctx.destination);
        } catch {
            // Fallback seguro caso o navegador bloqueie Web Audio
            this.ctx = null;
        }
    }

    setEqEnabled(enabled) {
        this.eqEnabled = Boolean(enabled);
        this.applyBands();
    }

    setBandGain(index, db) {
        const clamped = Math.max(-12, Math.min(12, Number(db) || 0));
        this.bands[index] = clamped;
        if (this.filters[index]) {
            this.filters[index].gain.setTargetAtTime(
                this.eqEnabled ? clamped : 0,
                this.ctx ? this.ctx.currentTime : 0,
                0.02
            );
        }
    }

    setAllBands(gains) {
        if (!Array.isArray(gains) || gains.length !== EQ_FREQUENCIES.length) return;
        this.bands = gains.map((g) => Math.max(-12, Math.min(12, Number(g) || 0)));
        this.applyBands();
    }

    applyBands() {
        if (!this.filters.length) return;
        const now = this.ctx ? this.ctx.currentTime : 0;
        this.filters.forEach((filter, idx) => {
            filter.gain.setTargetAtTime(this.eqEnabled ? (this.bands[idx] || 0) : 0, now, 0.02);
        });
    }

    setVolume(value) {
        const clamped = Math.max(0, Math.min(1, Number(value)));
        this.audio.volume = clamped;
    }

    setMuted(muted) {
        this.audio.muted = Boolean(muted);
    }

    setPlaybackRate(rate) {
        const clamped = Math.max(0.5, Math.min(2.0, Number(rate) || 1.0));
        this.audio.playbackRate = clamped;
        this.updateMediaSessionPosition();
    }

    setAccentColor(rgb) {
        if (rgb && typeof rgb.r === 'number') {
            this.accentRgb = rgb;
        }
    }

    // --- Visualizador de Espectro em Tempo Real (Canvas) ---
    attachVisualizer(canvas) {
        this.visualizerCanvas = canvas;
    }

    startVisualizer() {
        if (!this.visualizerCanvas || this.visualizerRaf) return;
        const canvas = this.visualizerCanvas;
        const ctx2d = canvas.getContext('2d');

        const draw = () => {
            this.visualizerRaf = requestAnimationFrame(draw);

            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            if (width === 0 || height === 0) return;

            if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
                canvas.width = width * dpr;
                canvas.height = height * dpr;
            }

            ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx2d.clearRect(0, 0, width, height);

            const barCount = 48;
            const gap = 4;
            const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);
            const { r, g, b } = this.accentRgb;

            if (this.analyser && this.freqData && !this.audio.paused) {
                this.analyser.getByteFrequencyData(this.freqData);
            }

            const grad = ctx2d.createLinearGradient(0, height, 0, 0);
            grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.25)`);
            grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.85)`);
            grad.addColorStop(1, '#ffffff');
            ctx2d.fillStyle = grad;

            for (let i = 0; i < barCount; i++) {
                // Mapeamento logarítmico suave para cobrir graves e agudos de forma musical
                const binIndex = Math.min(
                    (this.freqData ? this.freqData.length - 1 : 63),
                    Math.floor(Math.pow(i / barCount, 1.45) * 85)
                );
                const rawVal = (this.freqData && !this.audio.paused) ? this.freqData[binIndex] / 255 : 0.04;
                const barHeight = Math.max(4, rawVal * height * 0.92);
                const x = i * (barWidth + gap);
                const y = height - barHeight;

                ctx2d.beginPath();
                if (ctx2d.roundRect) {
                    ctx2d.roundRect(x, y, barWidth, barHeight, [barWidth / 2, barWidth / 2, 2, 2]);
                } else {
                    ctx2d.rect(x, y, barWidth, barHeight);
                }
                ctx2d.fill();
            }
        };

        this.visualizerRaf = requestAnimationFrame(draw);
    }

    stopVisualizer() {
        if (this.visualizerRaf) {
            cancelAnimationFrame(this.visualizerRaf);
            this.visualizerRaf = null;
        }
    }

    // --- Sleep Timer ---
    setSleepTimer(mode, onTick, onTrigger) {
        this.clearSleepTimer();
        this.onSleepTick = onTick;
        this.onSleepTrigger = onTrigger;

        if (!mode || mode === 'off') {
            if (onTick) onTick(null);
            return;
        }

        if (mode === 'track') {
            this.sleepOnTrackEnd = true;
            if (onTick) onTick({ mode: 'track', label: 'Fim da faixa' });
            return;
        }

        const minutes = Number(mode);
        if (minutes > 0) {
            this.sleepEndTime = Date.now() + minutes * 60 * 1000;
            const update = () => {
                const remainingMs = this.sleepEndTime - Date.now();
                if (remainingMs <= 0) {
                    this.audio.pause();
                    this.clearSleepTimer();
                    if (this.onSleepTrigger) this.onSleepTrigger();
                } else if (this.onSleepTick) {
                    const totalSec = Math.ceil(remainingMs / 1000);
                    const m = Math.floor(totalSec / 60);
                    const s = totalSec % 60;
                    this.onSleepTick({
                        mode: 'minutes',
                        remainingMs,
                        label: `${m}:${s < 10 ? '0' : ''}${s}`
                    });
                }
            };
            update();
            this.sleepInterval = setInterval(update, 1000);
        }
    }

    consumeTrackEndSleep() {
        if (!this.sleepOnTrackEnd) return false;
        this.sleepOnTrackEnd = false;
        this.clearSleepTimer();
        if (this.onSleepTrigger) this.onSleepTrigger();
        return true;
    }

    clearSleepTimer() {
        this.sleepEndTime = null;
        this.sleepOnTrackEnd = false;
        if (this.sleepInterval) {
            clearInterval(this.sleepInterval);
            this.sleepInterval = null;
        }
        if (this.onSleepTick) this.onSleepTick(null);
    }

    // --- Media Session API (Tela de bloqueio, Bluetooth, Fones, Multimídia) ---
    setupMediaSessionHandlers({ onPlay, onPause, onPrev, onNext, onSeekTo }) {
        if (!('mediaSession' in navigator)) return;

        const safeSet = (action, fn) => {
            try {
                navigator.mediaSession.setActionHandler(action, fn);
            } catch {
                // Alguns navegadores não suportam todas as ações
            }
        };

        safeSet('play', () => onPlay && onPlay());
        safeSet('pause', () => onPause && onPause());
        safeSet('previoustrack', () => onPrev && onPrev());
        safeSet('nexttrack', () => onNext && onNext());
        safeSet('seekbackward', (details) => {
            const offset = details.seekOffset || 10;
            this.audio.currentTime = Math.max(0, this.audio.currentTime - offset);
            this.updateMediaSessionPosition();
        });
        safeSet('seekforward', (details) => {
            const offset = details.seekOffset || 10;
            if (!isNaN(this.audio.duration)) {
                this.audio.currentTime = Math.min(this.audio.duration, this.audio.currentTime + offset);
                this.updateMediaSessionPosition();
            }
        });
        safeSet('seekto', (details) => {
            if (typeof details.seekTime === 'number' && !isNaN(this.audio.duration)) {
                if (onSeekTo) onSeekTo(details.seekTime);
                else this.audio.currentTime = details.seekTime;
                this.updateMediaSessionPosition();
            }
        });
    }

    updateMediaSessionMetadata({ title, artist, album, artworkUrl }) {
        if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;

        const artwork = [];
        if (artworkUrl) {
            artwork.push({ src: artworkUrl, sizes: '512x512', type: 'image/jpeg' });
        } else {
            artwork.push({ src: './icon.svg', sizes: '512x512', type: 'image/svg+xml' });
        }

        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: title || 'Drive Music',
                artist: artist || 'Google Drive',
                album: album || 'Drive Music',
                artwork
            });
        } catch {
            // Ignora se navegador rejeitar formato de imagem
        }
    }

    updateMediaSessionPlaybackState(isPlaying) {
        if (!('mediaSession' in navigator)) return;
        navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
        this.updateMediaSessionPosition();
    }

    updateMediaSessionPosition() {
        if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
        const duration = this.audio.duration;
        if (!duration || isNaN(duration) || !isFinite(duration)) return;

        try {
            navigator.mediaSession.setPositionState({
                duration,
                playbackRate: this.audio.playbackRate || 1,
                position: Math.min(duration, Math.max(0, this.audio.currentTime || 0))
            });
        } catch {
            // Ignora inconsistência transitória durante troca de faixa
        }
    }
}
