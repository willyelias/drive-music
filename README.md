# Drive Music 🎵

Reprodutor de áudio web moderno (inspirado em **Spotify** e **Plexamp**) conectado diretamente ao seu **Google Drive**, 100% estático, instalável como PWA e blindado com cabeçalhos de segurança CSP.

## ✨ Recursos

### Interface & Experiência Nativa
- 🎨 **Visual Spotify / Plexamp**: Tema escuro moderno com barra lateral no desktop, navegação inferior no mobile e **degradê ambiente dinâmico** extraído automaticamente da capa do álbum.
- 📱 **PWA Instalável**: Manifesto e Service Worker configurados para instalação no Android, iOS e Desktop.
- 🎧 **Media Session API**: Controle de reprodução na tela de bloqueio, notificações do sistema, fones Bluetooth e multimídia automotiva (com capa e barra de progresso).
- ⌨️ **Atalhos de Teclado**: `Espaço` (Play/Pause), `←/→` (±5s), `Shift+←/→` (Anterior/Próxima), `↑/↓` (Volume), `M` (Mudo), `S` (Aleatório), `R` (Repetir), `E` (Equalizador), `F` (Tela Cheia), `/` (Buscar) e `?` (Ajuda).

### Áudio Avançado (Web Audio API)
- 🎛️ **Equalizador Gráfico de 10 Bandas** (`32Hz` a `16kHz`) com 9 presets (*Flat, Bass Boost, Rock, Pop, Jazz, Eletrônica, Vocal/Podcast, Acústico, Clássica*) e ajuste manual persistido.
- 📊 **Visualizador de Espectro em Tempo Real** em Canvas no modo Tela Cheia.
- ⏱️ **Sleep Timer** (10 a 60 min ou *Fim da faixa atual*) e **Controle de Velocidade** (`0.5x` a `2x`).
- ⚡ **Pré-carregamento da Próxima Faixa** (*Prefetch*) com gerenciamento de memória LRU para troca rápida.

### Biblioteca Inteligente
- 🖼️ **Leitor Nativo de Metadados (ID3v2 & M4A)**: Extrai título, artista, álbum e capa embutida diretamente do arquivo, além de detectar `cover.jpg` / `folder.jpg` na pasta.
- 🔍 **Busca Global no Drive** e filtro/ordenação instantânea dentro da pasta atual.
- ❤️ **Favoritos**, **Playlists Personalizadas** (criar, renomear, excluir, salvar fila como playlist), **Histórico Recente** e **Continuar Ouvindo** (retomada automática de onde parou).
- 📋 **Fila Completa**: Arrastar e soltar (*Drag & Drop*) ou setas para reordenar, remover faixas, *Tocar a seguir*, *Repetir Todas* e *Repetir 1*.

## 🛡️ Segurança

- **Zero scripts inline** — `Content-Security-Policy` estrita (`script-src 'self' https://accounts.google.com https://apis.google.com`).
- **Blindagem DOM-XSS** — renderização segura com `textContent` e `createElement`.
- **Token OAuth efêmero** — armazenado apenas em `sessionStorage` com revogação assíncrona real ao sair.
- **Validação de parâmetros** — sanitização estrita de IDs e queries enviadas à API do Google Drive.

## 📁 Estrutura do Projeto

```text
drive-music/
├── index.html          # Interface semântica SPA
├── manifest.json       # Manifesto PWA
├── sw.js               # Service Worker (cache apenas do App Shell)
├── icon.svg            # Ícone vetorial
├── css/styles.css      # Design system responsivo (Spotify / Plexamp)
├── js/
│   ├── app.js          # Controlador de UI, Fila, Modais e Atalhos
│   ├── audio-engine.js # Equalizador 10 bandas, Visualizador, Sleep Timer e Media Session
│   ├── drive-api.js    # OAuth GIS + Cliente Drive API v3 + Prefetch LRU
│   ├── metadata.js     # Parser ID3v2/M4A + Extrator de cor dominante
│   └── store.js        # Persistência de Favoritos, Playlists e Preferências
├── _headers            # Cabeçalhos HTTP de segurança (Netlify / Cloudflare Pages)
└── netlify.toml        # Configuração de headers no Netlify
```

## 🚀 Como Executar Localmente

Por usar ES Modules e Service Worker, execute com qualquer servidor HTTP estático:

```bash
python -m http.server 8080
```

Depois acesse `http://localhost:8080` *(lembre-se de autorizar `http://localhost:8080` nas Origens JavaScript do seu Client ID OAuth no Google Cloud Console)*.
