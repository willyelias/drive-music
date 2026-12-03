// =========================================================================
// AUDIO-ENGINE.JS — Web Audio API 10-Band Graphic EQ + Preamp + Limiter + Visualizer
// =========================================================================

export const EQ_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS = {
    flat:       { label: 'Flat (Original)', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    bass:       { label: 'Bass Boost',      bands: [9, 8, 6, 3, 0, -1, -1, 0, 2, 3] },
    rock:       { label: 'Rock',            bands: [6, 5, 3, 0, -2, -1, 3, 5, 6, 5] },
    pop:        { label: 'Pop',             bands: [-2, 1, 4, 6, 4, 0, -2, 2, 4, 3] },
    jazz:       { label: 'Jazz',            bands: [4, 3, 1, 3, -2, -2, 0, 2, 4, 5] },
    electronic: { label: 'Eletrônica',      bands: [8, 7, 3, 0, -3, 1, 3, 5, 6, 7] },
    vocal:      { label: 'Vocal / Podcast', bands: [-6, -5, -3, 2, 6, 7, 5, 2, -2, -4] },
    acoustic:   { label: 'Acústico',        bands: [4, 3, 2, 1, 3, 2, 3, 4, 3, 2] },
    classical:  { label: 'Clássica',        bands: [5, 4, 2, 1, -2, -2, 0, 3, 5, 6] }
};

export class AudioEngine {
    constructor(audioElement) {
        this.audio = audioElement;
        this.audio.crossOrigin = 'anonymous';

        this.ctx = null;
        this.sourceNode = null;
        this.preampNode = null;
        this.filters = [];
        this.limiterNode = null;
        this.masterGainNode = null;
        this.analyser = null;
        this.freqData = null;

        this.eqEnabled = true;
        this.preampDb = 0;
        this.bands = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        this.volume = 0.9;
        this.muted = false;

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

    isGraphActive() {
        return Boolean(this.ctx && this.filters.length === EQ_FREQUENCIES.length);
    }

    getStatusLabel() {
        if (!this.ctx) return 'Aguardando reprodução...';
        const khz = (this.ctx.sampleRate / 1000).toFixed(1);
        if (this.ctx.state === 'running') {
            return this.eqEnabled ? `DSP Ativo (${khz} kHz)` : `Bypass / Desativado (${khz} kHz)`;
        }
        return `Motor pausado (${this.ctx.state})`;
    }

    initAudioGraph() {
        if (this.ctx) {
            if (this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }
            return true;
        }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return false;

        try {
            // Buffer explícito (~120ms) evita chiados/travamentos ao abrir apps recentes ou trocar de janela no Android
            try {
                this.ctx = new AudioCtx({ latencyHint: 0.12 });
            } catch {
                this.ctx = new AudioCtx({ latencyHint: 'playback' });
            }
            this.sourceNode = this.ctx.createMediaElementSource(this.audio);

            // Pré-amplificador com compensação automática de headroom
            this.preampNode = this.ctx.createGain();

            // Cadeia de 10 bandas ISO com Q musical (0.9) para resposta audível e suave
            this.filters = EQ_FREQUENCIES.map((freq, idx) => {
                const filter = this.ctx.createBiquadFilter();
                if (idx === 0) {
                    filter.type = 'lowshelf';
                    filter.frequency.value = 60;
                } else if (idx === EQ_FREQUENCIES.length - 1) {
                    filter.type = 'highshelf';
                    filter.frequency.value = 12000;
                } else {
                    filter.type = 'peaking';
                    filter.frequency.value = freq;
                    filter.Q.value = 0.9;
                }
                filter.gain.value = this.eqEnabled ? (this.bands[idx] || 0) : 0;
                return filter;
            });

            // Soft Limiter para impedir distorção/clipping quando o usuário sobe muito os graves
            this.limiterNode = this.ctx.createDynamicsCompressor();
            this.limiterNode.threshold.value = -2;
            this.limiterNode.knee.value = 12;
            this.limiterNode.ratio.value = 8;
            this.limiterNode.attack.value = 0.003;
            this.limiterNode.release.value = 0.15;

            // Master Volume dentro do grafo Web Audio
            this.masterGainNode = this.ctx.createGain();
            this.audio.volume = 1;

            // Analyser para o visualizador em tempo real
            this.analyser = this.ctx.createAnalyser();
            this.analyser.fftSize = 256;
            this.analyser.smoothingTimeConstant = 0.8;
            this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

            // Conecta toda a cadeia: source -> preamp -> 10 filters -> limiter -> masterGain -> analyser -> destination
            let prev = this.sourceNode;
            prev.connect(this.preampNode);
            prev = this.preampNode;

            for (const filter of this.filters) {
                prev.connect(filter);
                prev = filter;
            }

            prev.connect(this.limiterNode);
            this.limiterNode.connect(this.masterGainNode);
            this.masterGainNode.connect(this.analyser);
            this.analyser.connect(this.ctx.destination);

            this.applyBands();
            this.applyMasterVolume();

            if (this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }
            return true;
        } catch (err) {
            console.warn('Falha ao inicializar Web Audio EQ:', err);
            this.ctx = null;
            this.filters = [];
            return false;
        }
    }

    setEqEnabled(enabled) {
        this.eqEnabled = Boolean(enabled);
        this.applyBands();
    }

    setPreamp(db) {
        this.preampDb = Math.max(-12, Math.min(6, Number(db) || 0));
        this.applyPreamp();
    }

    applyPreamp() {
        if (!this.preampNode || !this.ctx) return;
        let effectiveDb = 0;
        if (this.eqEnabled) {
            // Compensação automática sutil de headroom quando bandas sobem muito, evitando que o limiter do celular anule o EQ
            const maxBoost = Math.max(0, ...this.bands);
            const autoHeadroom = maxBoost > 3 ? -Math.min(6, (maxBoost - 3) * 0.45) : 0;
            effectiveDb = this.preampDb + autoHeadroom;
        }
        const linearGain = Math.pow(10, effectiveDb / 20);
        const now = this.ctx.currentTime;
        this.preampNode.gain.cancelScheduledValues(now);
        this.preampNode.gain.setValueAtTime(linearGain, now);
        this.preampNode.gain.value = linearGain;
    }

    setBandGain(index, db) {
        const clamped = Math.max(-15, Math.min(15, Number(db) || 0));
        this.bands[index] = clamped;
        if (this.ctx && this.ctx.state === 'suspended') {
            this.ctx.resume().catch(() => {});
        }
        if (this.filters[index] && this.ctx) {
            const target = this.eqEnabled ? clamped : 0;
            const now = this.ctx.currentTime;
            this.filters[index].gain.cancelScheduledValues(now);
            this.filters[index].gain.setValueAtTime(target, now);
            this.filters[index].gain.value = target;
        }
        this.applyPreamp();
    }

    setAllBands(gains) {
        if (!Array.isArray(gains) || gains.length !== EQ_FREQUENCIES.length) return;
        this.bands = gains.map((g) => Math.max(-15, Math.min(15, Number(g) || 0)));
        this.applyBands();
    }

    applyBands() {
        if (!this.filters.length || !this.ctx) return;
        if (this.ctx.state === 'suspended') {
            this.ctx.resume().catch(() => {});
        }
        const now = this.ctx.currentTime;
        this.filters.forEach((filter, idx) => {
            const target = this.eqEnabled ? (this.bands[idx] || 0) : 0;
            filter.gain.cancelScheduledValues(now);
            filter.gain.setValueAtTime(target, now);
            filter.gain.value = target;
        });
        this.applyPreamp();
    }

    applyMasterVolume() {
        const effective = this.muted ? 0 : this.volume;
        if (this.masterGainNode && this.ctx) {
            const now = this.ctx.currentTime;
            this.masterGainNode.gain.cancelScheduledValues(now);
            this.masterGainNode.gain.setValueAtTime(effective, now);
            this.masterGainNode.gain.value = effective;
        } else {
            this.audio.volume = effective;
        }
    }

    setVolume(value) {
        this.volume = Math.max(0, Math.min(1, Number(value)));
        this.applyMasterVolume();
    }

    setMuted(muted) {
        this.muted = Boolean(muted);
        this.audio.muted = this.muted;
        this.applyMasterVolume();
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

        let cachedGrad = null;
        let cachedGradKey = '';

        const draw = () => {
            this.visualizerRaf = requestAnimationFrame(draw);
            if (document.hidden) return;

            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            if (width === 0 || height === 0) return;

            if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
                canvas.width = width * dpr;
                canvas.height = height * dpr;
                cachedGrad = null;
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

            const gradKey = `${r},${g},${b},${height}`;
            if (!cachedGrad || cachedGradKey !== gradKey) {
                cachedGrad = ctx2d.createLinearGradient(0, height, 0, 0);
                cachedGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.25)`);
                cachedGrad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.85)`);
                cachedGrad.addColorStop(1, '#ffffff');
                cachedGradKey = gradKey;
            }
            ctx2d.fillStyle = cachedGrad;

            for (let i = 0; i < barCount; i++) {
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

    // --- Media Session API ---
    setupMediaSessionHandlers({ onPlay, onPause, onPrev, onNext, onSeekTo }) {
        if (!('mediaSession' in navigator)) return;

        const safeSet = (action, fn) => {
            try {
                navigator.mediaSession.setActionHandler(action, fn);
            } catch {
                // Ignora ações não suportadas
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
            artwork.push({ src: './icon-512.png', sizes: '512x512', type: 'image/png' });
        }

        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: title || 'Drive Music',
                artist: artist || 'Google Drive',
                album: album || 'Drive Music',
                artwork
            });
        } catch {
            // Ignora erro de metadados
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
            // Ignora inconsistência transitória
        }
    }
}
