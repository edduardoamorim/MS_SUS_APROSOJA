# 06. Deploy, CI/CD e Publicação Online (GitHub → Vercel → Supabase Cloud)

Este guia documenta minuciosamente **como o código sai da máquina local, sobe para o GitHub e é publicado online na Vercel**, conectando-se ao backend em nuvem do **Supabase Cloud**.

---

## 1. Visão Geral da Pipeline de Publicação

```mermaid
flowchart LR
    Dev["Máquina Local\n(c:/.../MS_SUS/_atualizado)"] -->|"1. npm --prefix frontend run build\n(tsc + vite + Workbox PWA)"| Check["Validação Local\n(0 erros TS + dist/)"]
    Check -->|"2. git add / commit / push\n(branch main)"| GH["GitHub\nedduardoamorim/MS_SUS_APROSOJA"]

    GH -->|"3. Webhook Automático\n(Push em main)"| Vercel["Vercel Build Pipeline\nRoot Directory: frontend\nOutput: dist/"]
    GH -.->|"Workflow Legado Opcional\n(.github/workflows/deploy.yml)"| GHPages["GitHub Pages\n(Secundário / Desativável)"]

    Vercel -->|"4. Deploy Atômico HTTPS"| CDN["Vercel Edge Network\n(SPA + Rewrites + PWA)"]
    CDN <-->|"5. HTTPS REST / Auth / Storage\n/ Edge Functions"| Supa["Supabase Cloud\n(PostgreSQL 17 + PostGIS +\nRLS + GoTrue + Deno)"]

    Dev -.->|"Migrations SQL & Edge Functions\n(via CLI / MCP)"| Supa
```

### Papéis de cada Peça na Infraestrutura
1. **GitHub (`edduardoamorim/MS_SUS_APROSOJA`, branch `main`)**: Repositório oficial de código-fonte e histórico Git. É o gatilho de deploy automático.
2. **Vercel (Hospedagem Principal do Frontend)**: Compila o aplicativo React/Vite contido na subpasta `frontend/` e entrega os arquivos estáticos + Service Worker PWA globalmente em HTTPS com CDN e rewrites de SPA.
3. **Supabase Cloud (Backend Gerenciado)**: Fornece o banco PostgreSQL 17 + PostGIS, autenticação (GoTrue), API REST (PostgREST), Storage de arquivos e Edge Functions Deno (`send-reset-password`). **A Vercel hospeda apenas o frontend estático; o banco e a API vivem integralmente no Supabase Cloud.**

---

## 2. Anatomia do Monorepo e Por Que o `Root Directory` da Vercel é Crítico

A estrutura do repositório possui **dois `package.json` distintos**:

| Arquivo | Função Real | Pode compilar o site? |
|---------|-------------|-----------------------|
| `/package.json` *(raiz)* | Apenas utilitários auxiliares de scripts de dados (`pdfkit`, `pg`, `shapefile`). **Não possui script `build`.** | **NÃO** |
| `/frontend/package.json` | Aplicativo React 19 + TypeScript + Vite 8 + Tailwind v4 + PWA. Possui `build: "tsc -p tsconfig.app.json --noEmit && vite build"`. | **SIM** |

> [!IMPORTANT]
> **Regra Crítica na Vercel:** Nas configurações do projeto na Vercel (*Settings → General → Root Directory*), o diretório raiz **DEVE** estar definido como **`frontend`**. Se ficar vazio (raiz do repositório), o build falhará por não encontrar o script `build` nem o `vite.config.ts`.

### Roteamento SPA (`vercel.json`)
Tanto a raiz ([`vercel.json`](../vercel.json)) quanto a pasta do aplicativo ([`frontend/vercel.json`](../frontend/vercel.json)) contêm a regra de rewrite obrigatória para o React Router DOM:

```json
{
  "rewrites": [
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

Sem essa regra, recarregar a página (`F5`) ou abrir links diretos como `/login`, `/redefinir-senha` ou `/app/gestor/auditorias` retornaria **404 Not Found** na CDN da Vercel.

### Comportamento do PWA (Workbox) em Produção
No arquivo [`frontend/vite.config.ts`](../frontend/vite.config.ts), o plugin `vite-plugin-pwa` está configurado para produção segura:
- `registerType: 'autoUpdate'`, `cleanupOutdatedCaches: true`, `clientsClaim: true`, `skipWaiting: true` — garante que dispositivos móveis atualizem rapidamente para a nova versão após cada deploy na Vercel.
- `navigateFallback: '/index.html'` com `navigateFallbackDenylist: [/^\/(rest|auth|storage|realtime)\//]`.
- Cache do Service Worker restrito a assets estáticos, Google Fonts, tiles de mapa Carto e apenas o catálogo estático `perguntas_rtrs` (`NetworkFirst`). Tabelas operacionais dinâmicas **nunca** ficam presas no cache HTTP do SW — são gerenciadas de forma transacional pelo Dexie/IndexedDB (`offlineDb.ts`).

---

## 3. Passo a Passo: Subindo Alterações para o GitHub

> [!WARNING]
> **Higiene Obrigatória Antes do `git add`:**
> - **Nunca** adicione arquivos `.env*` ou `mcp_config.json` (já protegidos pelo [`.gitignore`](../.gitignore), mas sempre confira o `git status`).
> - **Nunca** versione arquivos temporários/de trava do Microsoft Office gerados localmente (como `~$te_corrections.docx`, `~WRL*.tmp` ou `base_doc_RTRS/~$Certificação RTRS.xlsx`). Remova-os ou mantenha-os fora do `git add`.

### Sequência Recomendada (PowerShell na raiz do repositório)

```powershell
# 1. Conferir o remote e a branch ativa (deve apontar para edduardoamorim/MS_SUS_APROSOJA na main)
git remote -v
git branch --show-current

# 2. Garantir que o build de produção compila com 0 erros de TypeScript/Vite
npm.cmd --prefix frontend run build

# 3. Inspecionar todos os arquivos alterados/novos antes de preparar o commit
git status --short

# 4. Adicionar apenas os arquivos desejados (evite "git add ." cego se houver arquivos temporários ~$* ou ~WRL*)
git add frontend/ supabase/ contexto/ README.md CONTEXTO_COMPLETO_SISTEMA_E_HISTORICO.md

# 5. Conferir o que entrou no staging (garantir 0 arquivos .env e 0 arquivos ~$* / ~WRL*)
git status

# 6. Criar commit descritivo
git commit -m "docs: atualiza documentacao completa de arquitetura, supabase e deploy vercel"

# 7. Enviar para o GitHub (dispara automaticamente o deploy de produção na Vercel)
git push origin main
```

---

## 4. Passo a Passo: Configuração e Deploy na Vercel

### 4.1. Criação ou Conferência do Projeto na Vercel
1. Acesse [vercel.com](https://vercel.com) → **Add New… → Project** (ou abra o projeto existente `ms-sus-aprosoja`).
2. Selecione o repositório GitHub **`edduardoamorim/MS_SUS_APROSOJA`**.
3. Configure os parâmetros de Build & Output:

| Configuração na Vercel | Valor Obrigatório |
|------------------------|-------------------|
| **Framework Preset** | `Vite` |
| **Root Directory** | `frontend` |
| **Build Command** | `npm run build` *(executa `tsc -p tsconfig.app.json --noEmit && vite build`)* |
| **Output Directory** | `dist` |
| **Install Command** | `npm install` *(padrão)* |
| **Node.js Version** | `20.x` |
| **Production Branch** | `main` |

### 4.2. Variáveis de Ambiente na Vercel (*Settings → Environment Variables*)

Configure estas variáveis nos escopos **Production** e **Preview** *(nunca copie valores secretos para o Git — insira os valores apenas no painel seguro da Vercel)*:

| Variável | Obrigatória? | Escopo | Finalidade |
|----------|--------------|--------|------------|
| `VITE_SUPABASE_URL` | **Sim (Recomendado)** | Production / Preview | URL do projeto no Supabase Cloud (`https://<project-ref>.supabase.co`). |
| `VITE_SUPABASE_ANON_KEY` | **Sim (Obrigatória)** | Production / Preview | Chave pública `anon` do Supabase Cloud. Sem ela, `supabase.ts` cai em fallback para `http://127.0.0.1:54321` e o site online não consegue autenticar! |
| `VITE_GEMINI_API_KEY` | Opcional | Production / Preview | Habilita a geração de briefings e planos de ação com IA Gemini (`aiService.ts`). *(Recomendação de segurança: migrar futuramente para Edge Function).* |
| `VITE_CARTO_BASEMAPS_KEY` *(ou `CARTO_BASEMAPS_KEY`)* | Opcional | Production / Preview | Chave de mapas Carto injetada pelo `vite.config.ts` (`envPrefix: ['VITE_', 'CARTO_']`). |
| `VITE_BASE_URL` | Opcional | Production / Preview | Prefixo de base da aplicação. Na Vercel, deixar ausente ou `/`. |

> [!CAUTION]
> **Jamais** cadastre `SUPABASE_SERVICE_ROLE_KEY` com prefixo `VITE_` ou em variáveis do frontend da Vercel! A chave `service_role` bypassa integralmente o RLS e deve existir **exclusivamente** nos *Secrets* do Supabase Cloud (Edge Functions).

### 4.3. Fluxo de Preview vs. Production e Rollback Instantâneo
- **Push na `main`**: gera automaticamente um **Production Deployment** no domínio oficial (ex.: `https://ms-sus-aprosoja.vercel.app` ou domínio customizado da APROSOJA/MS).
- **Pull Request / Branch secundária**: a Vercel gera automaticamente uma **Preview URL** isolada para homologação sem impactar os usuários finais.
- **Rollback em 1 clique**: em *Deployments* no painel da Vercel, qualquer versão anterior pode ser promovida novamente para produção instantaneamente (**Instant Rollback**) sem necessidade de `git revert`.

---

## 5. Configuração Obrigatória no Supabase Cloud Pós-Deploy

Após o site ficar online na URL da Vercel (ou ao configurar um domínio próprio, como `https://app.mssustentavel.org.br`), **verifique obrigatoriamente estes 3 pontos no painel do Supabase Cloud**:

### 5.1. Authentication → URL Configuration
Sem isso, os e-mails de confirmação de cadastro e **Recuperação de Senha (`/redefinir-senha`)** falham ou redirecionam para `localhost`:
- **Site URL**: `https://<seu-dominio-vercel>` *(ex.: `https://ms-sus-aprosoja.vercel.app`)*
- **Redirect URLs** *(adicionar todas as origens válidas)*:
  - `https://<seu-dominio-vercel>/redefinir-senha`
  - `https://<seu-dominio-vercel>/**`
  - `https://*.vercel.app/redefinir-senha` *(útil para Preview Deployments)*
  - `http://localhost:5173/**` *(mantém o ambiente local funcional)*

### 5.2. Edge Function `send-reset-password`
- Confirmar no painel do Supabase (*Edge Functions*) que `send-reset-password` está com status **`ACTIVE`**.
- Note que, em [`supabase/functions/send-reset-password/index.ts`](../supabase/functions/send-reset-password/index.ts), o fallback padrão de redirecionamento usa o cabeçalho `Origin` da requisição (e, se ausente, `https://ms-sus-aprosoja.vercel.app/redefinir-senha`). Caso o domínio definitivo da Vercel mude, atualize essa constante de fallback e republique a função.
- Verificar que os secrets nativos (`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`) estão injetados automaticamente pelo runtime do Supabase.

### 5.3. Migrations & Schema Cache
- Sempre que uma nova migration SQL alterar colunas ou RPCs no Supabase Cloud, aguarde/verifique o recarregamento do schema cache do PostgREST (`NOTIFY pgrst, 'reload schema';`) antes de liberar o novo frontend na Vercel.

### 5.4. Storage → Files → Settings (Plano PRO)
- **Enable image transformation:** mantido **ON** (otimização de imagens).
- **Global file size limit:** configurado em **`10 MB`** no painel do Supabase Storage.
- **Alinhamento no código:** a constante `MAX_UPLOAD_FILE_SIZE_MB` em [`frontend/src/lib/evidenceService.ts`](../frontend/src/lib/evidenceService.ts) está sincronizada em **`10` MB** para avisar o usuário antes do envio e evitar erros `413 EntityTooLarge` na fila offline. Se o limite global for aumentado no painel (ex.: para `25 MB` ou `50 MB`), atualize essa constante no frontend.

---

## 6. Nota Sobre o Workflow do GitHub Pages

O repositório contém o arquivo [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) para publicação secundária opcional no **GitHub Pages**.

**Estado atual:**
- Como a **Vercel** é a hospedagem principal em produção, o gatilho foi ajustado para **`workflow_dispatch` (manual apenas)**, evitando execuções e alertas redundantes a cada `push` na `main`.
- O workflow está dividido em dois jobs (`build` com Node `22` + `upload-pages-artifact@v3` → `deploy` com `needs: build` + `deploy-pages@v4`), evitando falha de metadados de artefato quando acionado manualmente. Caso deseje build completo do GitHub Pages apontando para o Cloud, configure `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` nos *GitHub Repository Secrets*.

---

## 7. Checklist de Verificação Pós-Deploy Online

Após a Vercel marcar o deployment como **Ready**:
- [ ] Abrir a URL de produção em aba anônima e validar carregamento sem erros no console (`F12`).
- [ ] Recarregar (`F5`) diretamente nas rotas `/login`, `/esqueci-a-senha` e `/app/gestor/auditorias` — deve abrir o SPA sem erro 404.
- [ ] Fazer login real com contas ativas (`gestor`, `tecnico`, `produtor`) e confirmar carregamento dos dados do Supabase Cloud.
- [ ] Testar o fluxo `/esqueci-a-senha` e a geração de link administrativo em `GestorUsuarios` — o link gerado deve apontar para `https://<dominio-vercel>/redefinir-senha`.
- [ ] Abrir uma auditoria e testar **Exportar PDF** e visualização de evidência (`EvidencePreviewModal`).
- [ ] Testar abertura do mapa geográfico (CAR/SIGEF/Propriedades) e carregamento de tiles Carto/Esri.
- [ ] Validar instalação PWA / carregamento offline em celular (ou DevTools → Application → Service Workers).

---

## 8. Troubleshooting de Produção (Erros Comuns)

| Sintoma em Produção | Causa Mais Provável | Solução |
|---------------------|---------------------|---------|
| **Build na Vercel falha dizendo que não existe script `build`** | `Root Directory` configurado como raiz (`/`) em vez de `frontend`. | Alterar *Settings → General → Root Directory* para `frontend` e fazer Redeploy. |
| **Site abre, mas login falha com erro de rede / tenta acessar `127.0.0.1:54321`** | `VITE_SUPABASE_ANON_KEY` não foi configurada (ou tem espaço/aspas inválidas) nas Environment Variables da Vercel. | Configurar `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` em *Settings → Environment Variables* e fazer **Redeploy** *(variáveis `VITE_*` são injetadas em tempo de build)*. |
| **Erro 404 ao apertar F5 em `/login` ou `/app/...`** | `frontend/vercel.json` ausente ou ignorado. | Confirmar existência de `frontend/vercel.json` com rewrite para `/index.html`. |
| **Link de "Esqueci a senha" redireciona para `localhost` ou dá erro de redirect** | URL de produção da Vercel não está cadastrada em *Supabase → Auth → URL Configuration → Redirect URLs*. | Adicionar `https://<dominio-vercel>/redefinir-senha` e `https://<dominio-vercel>/**` no painel do Supabase. |
| **Usuário no celular continua vendo versão antiga após deploy** | Service Worker PWA antigo ainda ativo na aba aberta. | Fechar todas as abas do PWA e reabrir (o Workbox usa `skipWaiting: true` + `autoUpdate`) ou limpar dados do site em *Application → Storage*. |
| **Erro `403` ao gerar link de redefinição no Gestor** | Perfil do usuário logado não possui `role = 'gestor'` ou está `Inativo` na tabela `public.perfis`. | Conferir `role` e `status` do gestor em `public.perfis` no Supabase Cloud. |
| **Mapa abre sem camada base** | Bloqueio de rede corporativa ou falta de `VITE_CARTO_BASEMAPS_KEY` (quando aplicável). | Verificar rede/console e configurar `VITE_CARTO_BASEMAPS_KEY` na Vercel se usar camadas autenticadas. |
| **Upload rejeitado (`413 EntityTooLarge`) ou aviso de limite de 10 MB** | Arquivo (especialmente PDF sem compressão) maior que o *Global file size limit* (`10 MB`) em *Supabase → Storage → Settings*. | Comprimir o PDF/arquivo para <= `10 MB` ou aumentar o *Global file size limit* no painel do Supabase e atualizar `MAX_UPLOAD_FILE_SIZE_MB` em `evidenceService.ts`. |
| **Alerta de `Disk IO Budget` no Supabase** | Consultas `ILIKE` sem índice trigram em `imoveis_car` (316 MB) / `imoveis_sigef` (111 MB). | Garantir aplicação da migration `052_optimize_gis_trgm_indexes.sql` (`pg_trgm` + índices GIN) e uso de `.eq` exato no fallback de geometrias. |
