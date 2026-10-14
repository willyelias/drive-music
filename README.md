# Drive Music 🎵

Aplicação web para ouvir músicas armazenadas diretamente no seu Google Drive, com interface moderna e reprodutor de áudio integrado.

## ✨ Recursos

- 🔐 **Autenticação Segura**: Conexão com Google Drive usando Google Identity Services (OAuth 2.0).
- 📁 **Navegação em Pastas**: Navegue pelas pastas do seu Google Drive com facilidade.
- 🎧 **Player de Música Completo**:
  - Reprodução contínua e suporte a fila de faixas.
  - Modo Aleatório (*Shuffle*) e Repetição (*Repeat*).
  - Visualização em Mini Player fixo e Player em Tela Cheia (*Fullscreen*).
- 📱 **Design Responsivo**: Interface escura construída com Tailwind CSS, adaptável para celulares e computadores.
- 🎼 **Formatos Suportados**: MP3, WAV, M4A, AAC, OGG, FLAC.

## 🚀 Como Executar

Como se trata de uma aplicação estática (*Single Page Application*), não é necessário backend:

1. Abra o arquivo `index.html` em qualquer navegador ou utilize um servidor local (ex: Live Server do VS Code ou `python -m http.server 8000`).
2. Conecte sua conta do Google com permissão somente leitura para acessar os arquivos de áudio do Drive.

## ⚙️ Configuração do Google Cloud (OAuth)

O aplicativo utiliza um Client ID do Google Cloud Console para acessar a API do Google Drive em modo somente leitura (`https://www.googleapis.com/auth/drive.readonly`).

Caso você queira utilizar seu próprio Client ID:
1. Acesse o [Google Cloud Console](https://console.cloud.google.com/).
2. Crie um projeto e ative a **Google Drive API**.
3. Em **Credenciais**, crie um **ID do cliente OAuth 2.0** (Aplicativo Web) e adicione o domínio ou localhost nas *Origens JavaScript autorizadas*.
4. Atualize a constante `CLIENT_ID` dentro de `index.html`.

## 🌐 Deploy

Pode ser hospedado gratuitamente no:
- [Netlify](https://www.netlify.com/) (arrastando a pasta ou conectando ao GitHub)
- [GitHub Pages](https://pages.github.com/)
- [Vercel](https://vercel.com/)
