# Crypto Bros Site — Claude Code Knowledge Base

## Idioma de Comunicação (OBRIGATÓRIO)

**Comunicação com o usuário**: Sempre em **Português (BR)**.
**Código e commits**: Sempre em **inglês** (variáveis, funções, comentários, commits, nomes de arquivo, strings de log).

---

## O que é este repo

Site estático de **crypto-bros.com**. Feed, biblioteca e ferramentas são públicos. O Curso exige login com Google. Paridade visual com o Feed do app.

**Sem build step.** HTML/CSS/JS vanilla servido direto pelo GitHub Pages (`.github/workflows/deploy-site.yml` publica a raiz do repo a cada push na `main`).

Repo é **público** porque o GitHub Pages no plano Free exige repo público — o do app é privado.

## Ecossistema Crypto Bros — onde aplicar cada mudança (OBRIGATÓRIO)

> **Regra**: antes de editar, confirme que está no repo certo. Mudança de **API/backend nunca vai neste repo** — aqui só vive o cliente web.

| Repo                    | O que é                                                              | Onde mexer                                                       |
| ----------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **crypto-bros-site**    | ⬅️ **este repo**. Site crypto-bros.com — estático, GitHub Pages       | HTML/CSS/JS, Feed web, i18n do site, PWA/service worker          |
| **crypto-bros-api**     | Cloudflare Worker — API deste site **e** do app (privado)             | Endpoint, auth/sessão, `/web/*`, schema D1, KV, webhook Notion (Web Push) |
| **crypto-bros-app**     | App iOS/Android — Expo + React Native (privado)                      | UI do app. **Fonte de verdade do design system**                  |
| **crypto-bros-legal**   | Privacy Policy + Terms — GitHub Pages (público)                      | Textos legais (URLs do OAuth consent screen)                     |
| **crypto-bros-content** | Conteúdo estático app-native via `raw.githubusercontent` (público)   | Migração Notion → formato estático                                |

**Este site não tem backend próprio.** Todo dado vem do Worker (`crypto-bros-api`) via HTTP:

| Rota                        | O que traz                                          |
| --------------------------- | --------------------------------------------------- |
| `GET /web/feed`             | Feed **público** (`?lang=` + opcional `?tag=` filtra no Notion) |
| `GET /web/post`             | Detalhe do post (público; só Published na DB de posts) |
| `GET /web/lessons`          | Estudos: módulos agrupados + progresso do usuário    |
| `GET /web/lesson`           | Detalhe da aula (blocos completos)                  |
| `GET/POST/DELETE /web/progress` | Aula concluída, por conta OAuth (D1)            |
| `GET /web/link-preview`     | og: metadata do bookmark (o browser não raspa cross-origin) |
| `GET /web/glossary`         | Glossário (termos + alt + definição; por idioma)     |
| `GET /web/mvrv`             | MVRV Z-Score (proxy CoinMetrics — CORS)             |
| `GET /web/fng`              | Fear & Greed (proxy alternative.me — CORS)          |
| `GET /web/poly`             | Polymarket (`?slug=` / `?url=`) — séries por outcome |

O Glossário público usa a exportação bilíngue em `data/glossary/`. O site pode consultar a versão do Worker quando há uma sessão.

**Precisa de um dado novo, ou mudar o shape de um existente?** A mudança é em **`crypto-bros-api`** primeiro (`wrangler deploy`), e só depois aqui. Não tente contornar no cliente.

## Design system

Os tokens são **espelhados à mão** de `crypto-bros-app/src/theme/*`. **O app é a fonte de verdade** — ao divergir, ajuste o site para bater com o app, nunca o contrário.

## Arquivos

| Arquivo                  | Responsabilidade                                        |
| ------------------------ | ------------------------------------------------------- |
| `index.html`             | Estrutura: marquee, widgets, tag filter, feed, modal    |
| `styles.css`             | Design system espelhado do app (light/dark)             |
| `app.js`                 | Lógica: login, feed, filtros, modal, renderer de blocos |
| `i18n.js`                | Strings PT/EN + toggle + datas relativas                |
| `sw.js`                  | Service worker (cache/offline)                          |
| `data/books.json`        | Biblioteca: livros indicados + tag de afiliado da Amazon |
| `scripts/books.mjs`      | CLI da Biblioteca (`add` / `check` / `tag`)             |
| `scripts/gen-share.mjs`  | Geração das páginas `/p/<id>` (OG + capa + JSON-LD)     |
| `robots.txt`             | Permite crawlers e aponta o sitemap                     |
| `CNAME`                  | crypto-bros.com                                         |
| `.nojekyll`              | Desliga o Jekyll no Pages                               |

## Preview local

```bash
python3 -m http.server 5173   # → http://localhost:5173
```

Em localhost, `dev-config.js` pode trocar um secret por sessão via `/auth/dev` para abrir o Curso. Sem sessão, o Curso abre o overlay de login.

## Biblioteca (`?view=library`)

View **pública** (como o Feed), com dados estáticos em `data/books.json` — não passa pelo Worker.

```bash
node scripts/books.mjs tag <sua-tag-20>              # uma vez: tag de afiliado da Amazon
node scripts/books.mjs add <url-amazon> --ml <link>  # adiciona um livro
node scripts/books.mjs check                         # confere ASIN, link do ML, capa, sinopse
```

- **Amazon é derivada, não armazenada.** O link é montado em `amazonAffiliateUrl()` a partir do
  ASIN + `affiliate.amazonTag`. Trocar a tag é editar **um** campo, nunca os livros um a um.
- **Mercado Livre é colado por livro.** Não existe API pública de afiliados do ML; o painel
  (afiliados.mercadolivre.com.br → Ferramentas → Gerador de link) devolve links curtos opacos.
  Sem `links.ml.url`, o botão simplesmente não aparece.
  Hosts aceitos: `meli.la`, `mercadolivre.com/sec/…`, `mercadolivre.com.br/social/…`. Um
  `meli.la/<code>` resolve para `/social/<user>?matt_word=<user>&matt_tool=<id>&ref=<blob>` —
  o produto vive nesse `ref` opaco, que não dá para montar na mão. É por isso que o link é
  colado e não derivado. `links.ml.productId` é só o ID do painel (não é endereçável por URL).
- **Não existe API de produto em jogo.** A PA-API 5.0 da Amazon foi aposentada em 2026; a
  sucessora (Creators API) exige 10 vendas qualificadas em 30 dias + OAuth. E credencial
  nenhuma caberia aqui: o repo é público e o site não tem backend próprio.
- **Status HTTP da Amazon não valida ASIN** — um ASIN inexistente responde 200 com outro
  produto. Quem valida é o `<meta name="title">` da página, que é o que o `check` compara.
- Links de compra levam `rel="sponsored nofollow noopener noreferrer"` e a página mostra o
  aviso de afiliado em `library.disclosure`. Não remover nenhum dos dois.
- Capa: `cover` aceita caminho local (`./assets/books/<id>.jpg`) ou URL remota. Quando falha
  ou está vazia, o card cai na lombada tipográfica — não precisa de placeholder.

## Gotchas

- **Google login exige origem HTTPS.** Em `http://` dá `origin_mismatch` — por isso o preview local tem bypass.
- **Assets são cacheados agressivamente pelo Pages.** Ao mudar `styles.css`/`app.js`, bumpar o `?v=N` no `index.html`.
- **Share URL precisa de trailing slash** em `/p/<id>/` — sem ele o Pages responde 301 e o crawler de preview perde o OG.
- **Nunca usar `<meta http-equiv="refresh">` nas páginas `/p/<id>`.** Facebook/WhatsApp tratam delay 0 como redirect e raspam a homepage (OG genérico, `og.png`). Humanos entram no app via `location.replace` em JS; crawlers de preview não executam JS.
- **og:image tem que ser same-origin.** A capa é baixada no deploy para `/p/<id>/cover.{png,jpg,…}`. URL do Worker (`/web/cover?id=`) com query string falha no unfurl do WhatsApp/iMessage.
- Páginas `/p/<id>` (e `sitemap.xml`) são geradas em `scripts/gen-share.mjs` no workflow do Pages — `p/` é gitignored. Post recém-publicado só ganha preview depois desse job.

---

## Histórico

Este repo viveu por engano num scratchpad temporário do Claude Code (`/private/tmp/...`) até jul/2026, quando foi movido para `~/Documents/Apps/crypto-bros-site`. Nunca mais trabalhe nele a partir de `/tmp` — o diretório é descartável.
